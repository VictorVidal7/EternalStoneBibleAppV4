/**
 * 💾 BACKUP SERVICE
 *
 * Builds a JSON snapshot of every piece of user-owned data the app has
 * persisted, and can restore that snapshot back onto a device (import).
 *
 * v1 (original) covered: favorites, notes, highlights, bookmarks,
 * reading-plan progress, search history, and ONE reader preference
 * (`sideBySide`) — plus a `bible.readingProgress` field that had a real bug:
 * it read `bibleDB.getReadingProgress()` (the SQLite `reading_progress`
 * table, a single "last position" pointer), while the actually-granular
 * per-chapter progress map lives in AsyncStorage under the key
 * `'readingProgress'` (written by `ReadingProgressContext`, shape
 * `{[bookNameEn]: {[chapter]: percentage}}`) and was never backed up at all.
 *
 * v2 (this tanda) fixes that bug and adds full coverage:
 *   - `bible.lastReadPosition` — the SQLite pointer v1 called `readingProgress`
 *     (renamed for clarity now that the real map exists alongside it).
 *   - `bible.chapterProgressMap` — the REAL granular AsyncStorage map (the fix).
 *   - `achievements` — stats/streaks/level/points + every ledger table backing
 *     them (SQLite, `AchievementService`). Device-local, never synced.
 *   - `user.readerPreferencesFull` — the complete `ReaderPreferences` object
 *     (fontFamily, fontSize, theme, `sepiaGrandfathered`, etc.), not just
 *     `sideBySide`.
 *   - `user.appTheme` — the app-wide light/dark mode + selected color theme.
 *   - `memory` — the memorization deck + full review-event history. These ARE
 *     synced to Firestore for a signed-in Google user, but a signed-out user
 *     (or an extra local safety net) had zero backup of them before.
 *   - `prep` — "Mesa de preparación" notes + series planner (and, R9-30,
 *     the illustration bank + the self-review checklist). Deliberately
 *     NEVER synced to the cloud (unfinished-sermon privacy) — export/import
 *     is the ONLY way to move this between devices.
 *
 * All v1 field names are kept where the data they described didn't change
 * meaning (favorites/notes/highlights/searchHistory/reading-plan progress/
 * `readerPreferences.sideBySide`). The one deliberate exception is
 * `bible.readingProgress`, split into `lastReadPosition` + `chapterProgressMap`
 * (see above) — `importBackup` still understands a v1 file's old field name.
 *
 * `user.bookmarks` — the "Marcadores" feature — was removed from the CURRENT
 * export/import shape when the Bookmarks feature itself was retired
 * (redundant with the richer Favorites feature). An OLD backup file that
 * still carries a `user.bookmarks` array is simply never read by
 * `importBackup` — it silently no-ops rather than failing validation, and
 * every other section in that same file still restores normally. Existing
 * bookmarks (local AND already-synced) are handled by a dedicated one-time
 * migration into Favoritos, NOT by this file — see
 * `src/lib/migrations/retiredBookmarksMigration.ts`.
 *
 * Exported via expo-sharing; imported via `pickBackupFileUri` (expo-document-
 * picker) + `readBackupFileFromUri` at the bottom. The on-disk JSON stays
 * human-readable.
 */

import {File, Paths} from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import bibleDB, {type NotesFold} from '../lib/database';
import {logger} from '../lib/utils/logger';
import {prepKey, prepMultiSet} from '../features/study/prepAccount';
import {getTranslations} from '../i18n/languageUtils';
import type {Note} from '../types/bible';
import {BIBLE_VERSIONS} from '../constants/bible';
import type {Favorite} from '../context/FavoritesContext';
import type {ReaderPreferences} from '../context/ReaderPreferencesContext';
import {isColorTheme} from '../hooks/useTheme';
import {isMembershipMapText} from '../context/TogetherContext';
import {isCustomPlanListText} from '../context/CustomPlansContext';
import {
  AchievementService,
  type AchievementBackupData,
  type RawUserStatsRow,
} from '../lib/achievements/AchievementService';
import {getAchievementServiceInstance} from '../lib/achievements/instance';
import type {Achievement} from '../lib/achievements/types';
import type {BookReadingEntry} from '../lib/reading/bookReadingLog';
import {
  canonicalizeProgressMap,
  type ChapterProgressMap,
} from '../lib/progress/progressKeys';
import {
  type MemoryCard,
  type ReviewGrade,
  normalizeEase,
} from '../lib/memory/srs';
import {type ReviewEvent} from '../lib/memory/reviewEvents';
import {getAllReviewEvents} from '../lib/memory/reviewEventStore';
import {
  type PrepNotesMap,
  parsePrepNotesMap,
  serializePrepNotesMap,
} from '../features/study/prepNotes';
import {
  type PrepSeriesMap,
  parsePrepSeriesMap,
  serializePrepSeriesMap,
} from '../features/study/prepSeries';
import {
  type PrepIllustrationsMap,
  parsePrepIllustrationsMap,
  serializePrepIllustrationsMap,
} from '../features/study/prepIllustrations';
import {
  type PrepSelfReviewMap,
  parsePrepSelfReviewMap,
  serializePrepSelfReviewMap,
} from '../features/study/prepSelfReview';
import {getSyncEngine, nullifyUndefined} from '../lib/sync';
import type {QueuedRestore} from '../lib/sync/SyncEngine';
import {
  emitBackupRestored,
  emitBackupRestoring,
} from '../lib/backup/restoreSignal';
import {buildNoteRemotePayload} from '../lib/sync/adapters/notes';
import {buildHighlightRemotePayload} from '../lib/sync/adapters/highlights';
import {toMillis} from '../lib/sync/timeUtils';
import {verseNoteId} from '../lib/notes/verseNoteKey';
import type {HighlightColor, HighlightCategory} from '../lib/highlights';

// Storage keys mirrored from the various contexts/screens so the
// service stays decoupled from the React tree.
const KEYS = {
  readingProgress: 'readingProgress',
  readingPlanProgress: '@reading_plan_progress',
  readingPlanReadChapters: '@reading_plan_read_chapters',
  searchHistory: '@bible_search_history',
  sideBySide: '@reader_side_by_side',
  readerPreferences: '@reader_preferences',
  appThemeMode: '@app_theme_mode',
  appColorTheme: '@app_color_theme',
  memoryDeck: '@memory_deck',
  prepNotes: '@prep_notes',
  prepSeries: '@prep_series',
  prepIllustrations: '@prep_illustrations',
  prepSelfReview: '@prep_self_review',
} as const;

/**
 * R9-60 / R9-30 — device-local keys the backup carries VERBATIM, as raw
 * strings, in `payload.local`. The sections above were each enumerated by
 * hand, and a key nobody remembered simply never travelled (the daily goal,
 * the weekly target and the celebrated milestones; and, for R9-30, most of
 * the user's own writing). `__tests__/backupKeyCoverage.test.ts` sweeps every
 * AsyncStorage key literal in `src/` and `app/`: a new key fails it until it
 * is listed here, covered by a section above, or excluded there with its
 * reason. A key goes here only when nothing mounted rewrites it from memory
 * after a restore (or that writer listens to `subscribeBackupRestored`).
 */
export const LOCAL_BACKUP_KEYS: readonly string[] = [
  '@memory_daily_goal',
  '@memory_weekly_target',
  '@memory_celebrated_milestones',
  // R9-30, S161 — every writer of these re-reads the disk before it writes.
  '@fact_favorites_v1',
  '@journey_favorites_v1',
  '@journey_progress_v1',
  '@prophecy_favorites_v1',
  '@prophecy_progress_v1',
  '@quiz_stats_v1',
  '@kids_progress_v1',
  '@prayer_requests_v1',
  '@prayer_log',
  '@feelings_log',
  '@devotion_log',
  // These two have a mounted screen that re-reads on `subscribeBackupRestored`.
  '@faith_testimony',
  '@devotional_saved',
  // R9-30, S163 — their root providers re-read on `subscribeBackupRestored`.
  '@custom_plans',
  '@together_groups',
  // R9-30, S164 — one key per device for every account (free tier, no
  // `prepKey`): `payload.local` is per device too. Their mounted screens
  // re-read on `subscribeBackupRestored`.
  '@sermon_notes',
  '@devotional_draft',
  // R9-30, S164 — the audio and share stores re-read the disk before each
  // write; the one screen that writes a held list (the queue sheet's pins)
  // re-reads on `subscribeBackupRestored`.
  '@audio_bookmarks',
  '@audio_listening_stats',
  '@share_style_presets',
  '@share_style_presets_compact',
  // R9-30, S164 — the daily reading goal (Ajustes > Metas re-reads it on the
  // signal) and the Home "Ver también en…" toggle (`useHomeAlsoVersions`).
  '@reading_daily_goal',
  '@home_also_versions',
  // R9-30, S165 — the app language, high contrast and "Reducir animaciones":
  // their root providers re-read them on `subscribeBackupRestored`.
  '@app_language',
  '@app_high_contrast',
  '@app_reduce_motion_override',
  // R9-30, S165 — the Bible version (`BibleVersionProvider`) and the reader's
  // dual mode and Focus (`useReaderDualPrefs`) re-read on
  // `subscribeBackupRestored`. A version this device lacks falls back as on a
  // cold start; the id stays as the user's choice.
  '@bible_version',
  '@reader_dual_layout',
  '@reader_focus_mode',
  '@reader_secondary_version',
  // R9-30, S165 — the player's speed, audio language and toggles; the player
  // re-reads them on `subscribeBackupRestored`. Its voice id is only pinned
  // where that TTS voice exists.
  '@audio_preferences',
];

/**
 * R9-608, R9-611 — the `local` keys whose value only means something if this
 * build knows it: the same test their reader applies (`useLanguage`,
 * `BibleVersionProvider`). A catalog version this device has not downloaded
 * passes: live and cold fall back alike, and the choice is kept. A value
 * that fails is left out quietly (a preference, nothing breaks).
 */
const LOCAL_VALUE_USABLE: Readonly<Record<string, (v: string) => boolean>> = {
  '@app_language': v => v === 'es' || v === 'en',
  '@bible_version': v => BIBLE_VERSIONS.some(b => b.id === v),
};

/**
 * R9-742 — the `local` keys whose value must have the shape this app writes,
 * or a screen breaks: a value the file brings without it fails its section
 * and the device keeps its own (one rule with R9-410, R9-411, R9-650). The
 * import checks the whole value; the reader is more lenient (it drops only
 * the entries a screen cannot show), for a disk written before this check.
 */
const LOCAL_VALUE_SHAPE: Readonly<Record<string, (v: string) => boolean>> = {
  // R9-742 — a `null` here made every reader of the groups throw (Home on
  // every launch); a map with one entry of another shape is not this app's.
  '@together_groups': isMembershipMapText,
  // R9-754 — a `[null]` or a plan without `days` here made Home throw on
  // every launch; a list with one entry of another shape is not this app's.
  '@custom_plans': isCustomPlanListText,
};

/** Every AsyncStorage key the backup carries, for the coverage test. */
export const BACKUP_COVERED_KEYS: readonly string[] = [
  ...Object.values(KEYS),
  ...LOCAL_BACKUP_KEYS,
];

/**
 * v1 → v2: fixes the `readingProgress` bug and adds achievements, full
 * reader preferences + app theme, memoryDeck/reviewEvents, and the whole
 * "Mesa de preparación" — see the file-level docstring for the full list.
 */
export const BACKUP_FORMAT_VERSION = 2;

/** Raw `highlights` SQLite row shape — kept snake_case (byte-identical to
 *  the table + to what v1 already exported) so import is a direct 1:1
 *  INSERT with zero remapping. */
export interface RawHighlightRow {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category?: string | null;
  note?: string | null;
  created_at: number;
  updated_at: number;
}

export interface BackupPayload {
  formatVersion: number;
  generatedAt: string; // ISO-8601
  app: {
    name: string;
    package: string;
  };
  bible: {
    favorites: Favorite[];
    notes: Note[];
    highlights: RawHighlightRow[];
    /** SQLite `reading_progress` singleton — the single "last position"
     *  pointer. v1 called this field `readingProgress`; renamed here now
     *  that the real granular map exists alongside it as
     *  `chapterProgressMap`. `importBackup` still reads a v1 file's old
     *  `readingProgress` field under this same meaning. */
    lastReadPosition: {
      book: string;
      chapter: number;
      verse: number;
      timestamp: string;
    } | null;
    /** AsyncStorage `'readingProgress'` — the REAL per-book/per-chapter %
     *  map `ReadingProgressContext` writes. Absent from v1 (the bug). */
    chapterProgressMap: ChapterProgressMap | null;
  };
  user: {
    readingPlanProgress: unknown;
    readingPlanReadChapters: unknown;
    searchHistory: unknown;
    readerPreferences: {
      /** R9-610 — absent when the source device never set it, so the import
       *  leaves this device's as it is. Older builds wrote `false` then. */
      sideBySide?: boolean;
    };
    /** v2 — the FULL reader typography/layout preferences object, not just
     *  `sideBySide`. Preserves `sepiaGrandfathered`. */
    readerPreferencesFull: ReaderPreferences | null;
    /** v2 — app-wide light/dark mode + selected color theme (`useTheme`). */
    appTheme: {mode: string | null; colorTheme: string | null};
  };
  /** v2 — device-local achievement/stat/streak snapshot. Never synced. */
  achievements: {
    stats: RawUserStatsRow;
    achievements: Achievement[];
    streakLog: Array<{date: string; versesRead: number; timeSpent: number}>;
    completedBooks: Array<{bookName: string; completedAt: number}>;
    bookReadingLog: BookReadingEntry[];
    chaptersReadLog: Array<{
      bookName: string;
      chapter: number;
      firstReadAt: number;
    }>;
  };
  /** v2 — local copies of the two Firestore-synced datasets that have no
   *  backup today for a signed-out user (or extra safety net for a
   *  signed-in one): the memorization deck and its review history. */
  memory: {
    memoryDeck: Record<string, MemoryCard> | null;
    reviewEvents: ReviewEvent[];
  };
  /** v2 — "Mesa de preparación", deliberately never synced to the cloud
   *  (unfinished-sermon privacy) — export/import is the only way to move
   *  this between devices. */
  prep: {
    notes: PrepNotesMap | null;
    series: PrepSeriesMap | null;
    /**
     * R9-30 — the Banco de ilustraciones and the autorrevisión, by account
     * like the two above. Additive within format v2: a file without them
     * (older builds) restores neither, and leaves this device's as they are.
     */
    illustrations?: PrepIllustrationsMap | null;
    selfReview?: PrepSelfReviewMap | null;
  };
  /**
   * R9-60 — the raw value of each `LOCAL_BACKUP_KEYS` key that was set on
   * the source device. Additive within format v2, like `meta`: an older
   * build ignores it, and a file without it restores none of these keys.
   */
  local?: Record<string, string>;
  /**
   * Which sections this file does NOT actually contain because their read
   * threw at export time (R9-27). Additive within format v2 — an older build
   * simply ignores it, and a v1/v2 file written before this existed has no
   * `meta`, which reads as "nothing degraded", exactly as before.
   *
   * `importBackup` treats a listed section as UNKNOWN rather than empty: it
   * skips that section's destructive DELETE-then-insert and reports it in
   * `failedSections`. Without this the restore could not tell "the user
   * genuinely has zero of these" from "the export never managed to read
   * them", and it resolved that ambiguity by deleting.
   */
  meta?: {
    degradedSections?: string[];
  };
}

/**
 * What `buildBackup`/`exportBackup` actually managed to read. `safeQuery`/
 * `readJSON`/`readRaw` fall back to an empty/default value for ANY section
 * whose underlying read throws, so the export never aborts outright — but
 * that means a transient SQLite/AsyncStorage error can silently produce a
 * backup file that LOOKS complete (valid JSON, every field present) while
 * actually missing real data, normally only discovered much later when the
 * user tries to restore from it. `degradedSections` closes that visibility
 * gap: it lists every section whose read actually threw (never a section
 * that's just legitimately empty — see the doc on `readJSON`).
 *
 * R9-27 — the list is ALSO written into the payload
 * (`BackupPayload.meta.degradedSections`). Returning it only as a sibling of
 * the payload meant it died in the export toast: the file itself stayed
 * indistinguishable from a complete one, and the import months later resolved
 * that ambiguity by deleting the device's real data. */
export interface BuildBackupResult {
  payload: BackupPayload;
  degradedSections: string[];
}

/** What `exportBackup` actually wrote — human/log/test friendly. */
export interface ExportResult {
  /** Absolute `file://` URI of the written backup JSON. */
  uri: string;
  /** See `BuildBackupResult.degradedSections` — forwarded unchanged, and
   *  ALSO written into the file itself as `payload.meta.degradedSections`
   *  (R9-27) so the eventual import can honor it. Empty when every section
   *  read cleanly. */
  degradedSections: string[];
}

/** What `importBackup` actually wrote — human/log/test friendly. */
export interface ImportResult {
  formatVersion: number;
  /** Sections that were ACTUALLY restored. For SQLite-backed sections this
   *  means the shared transaction that wrote them committed; for
   *  AsyncStorage-backed sections it means the `multiSet` call that wrote
   *  them actually succeeded (see `asyncStorageWriteFailed`). */
  restoredSections: string[];
  /** Sections the restore deliberately did not write. Three distinct causes
   *  land here:
   *   0. (R9-27) The EXPORT flagged the section as degraded — its read threw
   *      on the source device, so the file carries a default/empty value that
   *      was never really read. Treated as UNKNOWN rather than empty: the
   *      destructive write is skipped and this device keeps what it had.
   *  The other two are about sections that DO carry real source data:
   *   1. Every row/entry in the section failed per-row validation (a
   *      structurally-valid-but-garbled backup) — the destructive
   *      DELETE-then-insert for that section was skipped entirely and the
   *      device's existing local data was deliberately left untouched,
   *      rather than being silently wiped and replaced with zero rows.
   *   2. (`asyncStorageWriteFailed` case) The section's data validated and
   *      serialized fine, but the single real `AsyncStorage.multiSet` call
   *      failed outright after the SQLite portion had already committed.
   *  A section legitimately absent from the file, or present as a genuinely
   *  empty array/map (a real "I have zero of these" backup), is NOT listed
   *  here — that is ordinary REPLACE-with-empty behavior, not a failure. */
  failedSections: string[];
  /** True only for the one scenario where SQLite already committed but the
   *  AsyncStorage write step then failed (e.g. device storage full, a
   *  serialization edge case the pre-flight build didn't catch). When true,
   *  `restoredSections` reflects ONLY what actually persisted (the SQLite
   *  sections); the AsyncStorage-backed sections that were supposed to be
   *  written are listed in `failedSections` instead. This is the one case
   *  where `importBackup` resolves instead of rejecting on a write failure,
   *  specifically so a caller can tell the user "part of your data was
   *  restored" instead of a flat, inaccurate "import failed" — by this
   *  point failing the promise would hide that SQLite data is already
   *  overwritten. See the atomicity note on `importBackup` itself. */
  asyncStorageWriteFailed: boolean;
  /** R9-949 (S234) — present, and true, only when the restore went to an
   *  account and the cloud could not tell this phone what it holds first
   *  (no session, or `RESTORE_SERVER_WAIT_MS` passed): restored all the
   *  same, but a newer copy of some item on another device, which this
   *  phone never heard of, may replace what was restored. */
  cloudUnconfirmed?: boolean;
}

/** R9-949 (S234) — what `importBackup` is doing, for its caller's screen. */
export type ImportPhase = 'awaitingCloud' | 'restoring';

export interface ImportOptions {
  /** Told `'awaitingCloud'` when the restore starts waiting for the cloud
   *  (see `RESTORE_SERVER_WAIT_MS`), and `'restoring'` once it stops. */
  onPhase?: (phase: ImportPhase) => void;
}

const EMPTY_RAW_STATS: RawUserStatsRow = {
  totalVersesRead: 0,
  totalChaptersRead: 0,
  totalBooksCompleted: 0,
  totalReadingTime: 0,
  currentStreak: 0,
  longestStreak: 0,
  lastReadDate: null,
  totalHighlights: 0,
  totalNotes: 0,
  totalBookmarks: 0,
  totalSearches: 0,
  totalShares: 0,
  level: 1,
  totalPoints: 0,
};

// Prefer the app-wide `AchievementService` instance ServicesContext creates
// (mirrored via `setAchievementServiceInstance` — see
// lib/achievements/instance.ts) so `restoreBackup()`'s cache invalidation
// lands on the SAME instance the Achievements tab reads from
// (`useAchievements` → `useServices()`). Falls back to a lazily-created,
// module-local instance — same pattern as the sync adapters
// (src/lib/sync/adapters/highlights.ts's `_service`) — for callers that run
// before ServicesProvider has mounted (e.g. this file's own unit tests).
let fallbackAchievementService: AchievementService | null = null;
function resolveAchievementService(): AchievementService {
  return (
    getAchievementServiceInstance() ??
    (fallbackAchievementService ??= new AchievementService(bibleDB))
  );
}

/**
 * Reads one AsyncStorage key as JSON. `null` is returned BOTH when the key
 * legitimately isn't set (a normal, healthy state for a new user or a
 * section they've never touched) AND when the read itself throws — those
 * two cases must never be confused. The optional `label`/`degraded` pair
 * lets a caller (`buildBackup`) distinguish them: `degraded` is only ever
 * pushed to inside the `catch` block, i.e. only for an ACTUAL read failure,
 * never for a legitimately-empty key.
 */
async function readJSON<T = unknown>(
  key: string,
  label?: string,
  degraded?: string[],
): Promise<T | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw == null) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      // The reader-progress key is stored as a raw number on some
      // builds; fall back to the raw string instead of choking.
      return raw as unknown as T;
    }
  } catch (error) {
    logger.warn('Backup: AsyncStorage read failed', {key});
    void error;
    if (label) degraded?.push(label);
    return null;
  }
}

/** Same `null`-is-ambiguous caveat as `readJSON` (see its doc), for the raw
 *  (non-JSON) AsyncStorage keys `buildBackup` reads directly. */
async function readRaw(
  key: string,
  label?: string,
  degraded?: string[],
): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(key);
  } catch (error) {
    logger.warn('Backup: AsyncStorage read failed', {key});
    void error;
    if (label) degraded?.push(label);
    return null;
  }
}

/**
 * Runs a SQLite read with a safe fallback on failure. Same distinction as
 * `readJSON`: `degraded` is only pushed to when `fn` actually throws, never
 * just because the result happens to equal `fallback`.
 */
async function safeQuery<T>(
  fn: () => Promise<T>,
  fallback: T,
  label?: string,
  degraded?: string[],
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    logger.warn('Backup: SQLite read failed', {
      message: (error as Error)?.message,
    });
    if (label) degraded?.push(label);
    return fallback;
  }
}

/**
 * Read every user-owned dataset and assemble the backup payload.
 * Each source falls back to an empty value on failure so a partial
 * read still produces a usable file rather than aborting the whole
 * export. `degradedSections` (see `BuildBackupResult`) is how a caller
 * finds out that fallback actually happened for a given section, instead
 * of the file silently looking complete when it isn't.
 */
export async function buildBackup(): Promise<BuildBackupResult> {
  const achievementService = resolveAchievementService();
  const degradedSections: string[] = [];
  await bibleDB.initialize();
  // Idempotent schema bootstrap (CREATE TABLE IF NOT EXISTS + INSERT OR
  // IGNORE) — safe to call even though the app already ran it at boot.
  // Non-fatal on failure: a missing achievements table just yields empty
  // reads below via `safeQuery`, same as every other source here.
  await safeQuery(() => achievementService.initialize(), undefined);

  const [favorites, notes, highlightsResult, lastReadPosition] =
    await Promise.all([
      safeQuery(
        () => bibleDB.getFavorites(),
        [] as Favorite[],
        'favorites',
        degradedSections,
      ),
      safeQuery(
        () => bibleDB.getNotes(),
        [] as Note[],
        'notes',
        degradedSections,
      ),
      safeQuery(
        async () => {
          const result = await bibleDB.executeSql(
            'SELECT * FROM highlights ORDER BY created_at DESC',
          );
          return (result?.rows?._array ?? []) as RawHighlightRow[];
        },
        [] as RawHighlightRow[],
        'highlights',
        degradedSections,
      ),
      safeQuery(
        () => bibleDB.getReadingProgress(),
        null,
        'lastReadPosition',
        degradedSections,
      ),
    ]);

  const chapterProgressMapRaw = await readJSON<ChapterProgressMap>(
    KEYS.readingProgress,
    'chapterProgressMap',
    degradedSections,
  );
  const chapterProgressMap = chapterProgressMapRaw
    ? canonicalizeProgressMap(chapterProgressMapRaw)
    : null;

  // R9-59 — the Mesa of the account signed in, not every account's: a backup
  // made by one account no longer carries another's (see `prepAccount`).
  const [prepNotesKey, prepSeriesKey, prepIllustrationsKey, prepSelfReviewKey] =
    await Promise.all([
      prepKey(KEYS.prepNotes),
      prepKey(KEYS.prepSeries),
      prepKey(KEYS.prepIllustrations),
      prepKey(KEYS.prepSelfReview),
    ]);
  const [
    planProgress,
    planReadChapters,
    searchHistory,
    sideBySide,
    readerPreferencesFull,
    appThemeMode,
    appColorTheme,
    memoryDeck,
    prepNotesRaw,
    prepSeriesRaw,
    prepIllustrationsRaw,
    prepSelfReviewRaw,
  ] = await Promise.all([
    readJSON(KEYS.readingPlanProgress, 'readingPlanProgress', degradedSections),
    readJSON(
      KEYS.readingPlanReadChapters,
      'readingPlanReadChapters',
      degradedSections,
    ),
    readJSON(KEYS.searchHistory, 'searchHistory', degradedSections),
    readRaw(KEYS.sideBySide, 'readerPreferences', degradedSections),
    readJSON<ReaderPreferences>(
      KEYS.readerPreferences,
      'readerPreferencesFull',
      degradedSections,
    ),
    readRaw(KEYS.appThemeMode, 'appTheme', degradedSections),
    readRaw(KEYS.appColorTheme, 'appTheme', degradedSections),
    readJSON<Record<string, MemoryCard>>(
      KEYS.memoryDeck,
      'memoryDeck',
      degradedSections,
    ),
    readRaw(prepNotesKey, 'prepNotes', degradedSections),
    readRaw(prepSeriesKey, 'prepSeries', degradedSections),
    readRaw(prepIllustrationsKey, 'prepIllustrations', degradedSections),
    readRaw(prepSelfReviewKey, 'prepSelfReview', degradedSections),
  ]);

  // R9-49 — `{strict: true}` on the four reading-history ledgers. Those
  // getters swallow their own exception and return `[]` for their UI callers
  // (a fresh install has no table yet and "Tu camino" must not crash over
  // it), which made `degradedSections` PHYSICALLY UNREACHABLE for exactly the
  // four sections holding the whole reading history — `safeQuery` can only
  // mark a section from its own `catch`. Strict makes the throw reach us, so
  // a transient SQLite error is recorded instead of being exported as a
  // credible "this user has never read anything". R9-129 — the review log
  // is the fifth getter of that shape: same opt-in.
  const [
    rawStats,
    achievementsAll,
    streakLog,
    completedBooks,
    bookReadingLog,
    chaptersReadLog,
    reviewEvents,
  ] = await Promise.all([
    safeQuery(
      () => achievementService.getRawUserStats(),
      EMPTY_RAW_STATS,
      'achievements.stats',
      degradedSections,
    ),
    safeQuery(
      () => achievementService.getAllAchievements(),
      [] as Achievement[],
      'achievements.list',
      degradedSections,
    ),
    safeQuery(
      () => achievementService.getReadingLog({strict: true}),
      [],
      'achievements.streakLog',
      degradedSections,
    ),
    safeQuery(
      () => achievementService.getCompletedBooks({strict: true}),
      [],
      'achievements.completedBooks',
      degradedSections,
    ),
    safeQuery(
      () => achievementService.getBookReadingLog({strict: true}),
      [],
      'achievements.bookReadingLog',
      degradedSections,
    ),
    safeQuery(
      () => achievementService.getChaptersReadLog({strict: true}),
      [],
      'achievements.chaptersReadLog',
      degradedSections,
    ),
    safeQuery(
      () => getAllReviewEvents({strict: true}),
      [] as ReviewEvent[],
      'reviewEvents',
      degradedSections,
    ),
  ]);

  const payload: BackupPayload = {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: new Date().toISOString(),
    app: {
      name: 'Eternal Stone Bible',
      package: 'com.eternalstonebible.app',
    },
    bible: {
      favorites: favorites ?? [],
      notes: notes ?? [],
      highlights: highlightsResult ?? [],
      lastReadPosition,
      chapterProgressMap,
    },
    user: {
      readingPlanProgress: planProgress ?? {},
      readingPlanReadChapters: planReadChapters ?? {},
      searchHistory: searchHistory ?? [],
      readerPreferences:
        sideBySide == null ? {} : {sideBySide: sideBySide === '1'},
      readerPreferencesFull: readerPreferencesFull ?? null,
      appTheme: {
        mode: appThemeMode ?? null,
        colorTheme: appColorTheme ?? null,
      },
    },
    achievements: {
      stats: rawStats,
      achievements: achievementsAll,
      streakLog,
      completedBooks,
      bookReadingLog,
      chaptersReadLog,
    },
    memory: {
      memoryDeck: memoryDeck ?? null,
      reviewEvents,
    },
    prep: {
      notes: prepNotesRaw ? parsePrepNotesMap(prepNotesRaw) : null,
      series: prepSeriesRaw ? parsePrepSeriesMap(prepSeriesRaw) : null,
      illustrations: prepIllustrationsRaw
        ? parsePrepIllustrationsMap(prepIllustrationsRaw)
        : null,
      selfReview: prepSelfReviewRaw
        ? parsePrepSelfReviewMap(prepSelfReviewRaw)
        : null,
    },
  };

  // R9-60 — the verbatim keys. A failed read marks `local:<key>`, so the
  // import leaves that key alone instead of treating it as unset.
  const local: Record<string, string> = {};
  for (const key of LOCAL_BACKUP_KEYS) {
    const value = await readRaw(key, `local:${key}`, degradedSections);
    if (value != null) local[key] = value;
  }
  payload.local = local;

  // A handful of sections (appTheme, readerPreferences) are read from more
  // than one AsyncStorage key and would otherwise appear twice.
  const degraded = Array.from(new Set(degradedSections));
  // R9-27 — the marker has to travel WITH the file. It used to be returned
  // only as a sibling of the payload, so it reached a warning toast and died
  // there: months later `importBackup` saw `favorites: []` and could not tell
  // a failed read from a user with no favorites, so it ran the destructive
  // DELETE and reported success. `meta` is additive within format v2 on
  // purpose — an older build ignores an unknown key, so a file written here
  // still imports there (bumping formatVersion would have made it refuse).
  payload.meta = {degradedSections: degraded};
  return {payload, degradedSections: degraded};
}

/**
 * Build the backup, dump it to a JSON file in the cache directory, and
 * hand it to expo-sharing. Returns the absolute URI of the written file
 * (plus `degradedSections`, see `ExportResult`) so the caller can show it
 * in a toast or log it. Throws if the device can't share — Settings can
 * then surface an error message. Does NOT throw just because some
 * sections degraded — the file is still written and shareable; a caller
 * that cares can inspect `degradedSections` instead.
 */
const BACKUP_FILE_RE = /^eternalstone-backup-.*.json$/;

/**
 * R9-32 — every export used to leave a full copy of the user's data in the
 * cache, forever: N exports, N copies. The previous ones go before a new one
 * is written. The file just written stays: `shareAsync` resolves when the
 * sheet closes, not when the receiving app has finished reading it.
 * Best-effort: a cleanup failure never blocks the export.
 */
function removePreviousBackupFiles(): void {
  try {
    for (const entry of Paths.cache.list()) {
      if (BACKUP_FILE_RE.test(entry.name)) entry.delete();
    }
  } catch (error) {
    logger.warn('Could not clear previous backup files from the cache', {
      component: 'BackupService',
      action: 'removePreviousBackupFiles',
      error: String(error),
    });
  }
}

export async function exportBackup(): Promise<ExportResult> {
  // Checked BEFORE anything is written: a device that cannot share used to
  // be left with a file nobody would ever see (R9-32).
  const canShare = await Sharing.isAvailableAsync();
  if (!canShare) {
    throw new Error('Sharing is not available on this device');
  }
  const {payload, degradedSections} = await buildBackup();
  removePreviousBackupFiles();
  // Stable, sortable filename so multiple backups stack chronologically.
  const stamp = payload.generatedAt.replace(/[:.]/g, '-');
  const fileName = `eternalstone-backup-${stamp}.json`;
  const target = new File(Paths.cache, fileName);
  // Replace any previous backup with the same name — overwriting is the
  // expected behavior since the timestamp is per-second.
  if (target.exists) target.delete();
  target.create();
  target.write(JSON.stringify(payload, null, 2));

  const t = await getTranslations();
  await Sharing.shareAsync(target.uri, {
    mimeType: 'application/json',
    dialogTitle: t.settings.backupDialogTitle,
    UTI: 'public.json',
  });

  return {uri: target.uri, degradedSections};
}

// ============================================================================
// IMPORT
// ============================================================================

function assertSupportedFormatVersion(formatVersion: unknown): number {
  const v = typeof formatVersion === 'number' ? formatVersion : NaN;
  if (!Number.isFinite(v) || v < 1) {
    throw new Error('Invalid backup: missing or invalid formatVersion.');
  }
  if (v > BACKUP_FORMAT_VERSION) {
    throw new Error(
      `This backup was created by a newer app version (format v${v}). ` +
        'Update the app before importing it.',
    );
  }
  return v;
}

/**
 * Parse + validate a raw backup file's text content. Throws a clear,
 * user-presentable error for: invalid JSON, no readable content, a
 * missing/invalid formatVersion, or a formatVersion from a NEWER app
 * version than this one understands. An older v1 file passes through —
 * `importBackup` fills in the gaps for fields v1 never had.
 */
export function parseBackupPayload(raw: string): BackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid backup: the file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid backup: the file has no readable content.');
  }
  assertSupportedFormatVersion(
    (parsed as Record<string, unknown>).formatVersion,
  );
  return parsed as BackupPayload;
}

function getLegacyField(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  return (obj as Record<string, unknown>)[key];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampBox(n: unknown): 1 | 2 | 3 | 4 | 5 {
  const v = typeof n === 'number' ? n : 1;
  if (v <= 1) return 1;
  if (v >= 5) return 5;
  return v as 1 | 2 | 3 | 4 | 5;
}

// ---- defensive per-row coercion — never trust the file blindly ----

function coerceFavorite(raw: unknown): Favorite | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || typeof raw.book !== 'string') return null;
  if (typeof raw.chapter !== 'number' || typeof raw.verse !== 'number') {
    return null;
  }
  const rating = Math.min(5, Math.max(1, Math.round(num(raw.rating, 5))));
  return {
    id: raw.id,
    verseId:
      typeof raw.verseId === 'string'
        ? raw.verseId
        : `${raw.book}_${raw.chapter}_${raw.verse}`,
    book: raw.book,
    chapter: raw.chapter,
    verse: raw.verse,
    text: typeof raw.text === 'string' ? raw.text : '',
    category: (typeof raw.category === 'string'
      ? raw.category
      : 'other') as Favorite['category'],
    rating: rating as Favorite['rating'],
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((t): t is string => typeof t === 'string')
      : [],
    note: typeof raw.note === 'string' ? raw.note : undefined,
    createdAt: num(raw.createdAt, Date.now()),
    updatedAt: num(raw.updatedAt, Date.now()),
  };
}

function coerceNote(raw: unknown): Note | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || typeof raw.book !== 'string') return null;
  if (typeof raw.chapter !== 'number' || typeof raw.verse !== 'number') {
    return null;
  }
  const nowIso = new Date().toISOString();
  // R9-56 — the version of the quote and where it ends. A file from before
  // them has neither: NULL, «not known» (the start's `fillNoteVersions` looks
  // at those rows). The range is only read beside a version, and only when
  // it is one (a whole number past the note's verse).
  const version =
    typeof raw.version === 'string' && raw.version !== '' ? raw.version : null;
  const verseEnd =
    version !== null &&
    typeof raw.verseEnd === 'number' &&
    Number.isInteger(raw.verseEnd) &&
    raw.verseEnd > raw.verse
      ? raw.verseEnd
      : null;
  return {
    id: raw.id,
    book: raw.book,
    chapter: raw.chapter,
    verse: raw.verse,
    text: typeof raw.text === 'string' ? raw.text : '',
    note: typeof raw.note === 'string' ? raw.note : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso,
    version,
    verseEnd,
  };
}

function coerceHighlightRow(raw: unknown): RawHighlightRow | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    typeof raw.verse_id !== 'string' ||
    typeof raw.book_id !== 'string' ||
    typeof raw.chapter !== 'number' ||
    typeof raw.verse !== 'number' ||
    typeof raw.color !== 'string'
  ) {
    return null;
  }
  return {
    id: raw.id,
    verse_id: raw.verse_id,
    book_id: raw.book_id,
    chapter: raw.chapter,
    verse: raw.verse,
    color: raw.color,
    category: typeof raw.category === 'string' ? raw.category : null,
    note: typeof raw.note === 'string' ? raw.note : null,
    created_at: num(raw.created_at, Date.now()),
    updated_at: num(raw.updated_at, Date.now()),
  };
}

function coerceLastReadPosition(
  raw: unknown,
): {book: string; chapter: number; verse: number; timestamp: string} | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.book !== 'string' ||
    typeof raw.chapter !== 'number' ||
    typeof raw.verse !== 'number'
  ) {
    return null;
  }
  return {
    book: raw.book,
    chapter: raw.chapter,
    verse: raw.verse,
    timestamp:
      typeof raw.timestamp === 'string'
        ? raw.timestamp
        : new Date().toISOString(),
  };
}

function coerceMemoryCard(raw: unknown): MemoryCard | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.verseKey !== 'string' || typeof raw.box !== 'number') {
    return null;
  }
  const nowIso = new Date().toISOString();
  return {
    verseKey: raw.verseKey,
    bookName: typeof raw.bookName === 'string' ? raw.bookName : '',
    chapter: num(raw.chapter, 0),
    verse: num(raw.verse, 0),
    text: typeof raw.text === 'string' ? raw.text : '',
    version: typeof raw.version === 'string' ? raw.version : 'RVR1960',
    box: clampBox(raw.box),
    dueAt: typeof raw.dueAt === 'string' ? raw.dueAt : nowIso,
    addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : nowIso,
    lastReviewedAt:
      typeof raw.lastReviewedAt === 'string' ? raw.lastReviewedAt : null,
    reviewCount: num(raw.reviewCount, 0),
    lapseCount: num(raw.lapseCount, 0),
    ease: normalizeEase(typeof raw.ease === 'number' ? raw.ease : undefined),
    updatedAt: num(raw.updatedAt, Date.now()),
  };
}

function coerceMemoryDeck(raw: unknown): Record<string, MemoryCard> {
  const out: Record<string, MemoryCard> = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const card = coerceMemoryCard(value);
    if (card) out[key] = card;
  }
  return out;
}

const REVIEW_GRADES: ReviewGrade[] = ['again', 'hard', 'good', 'easy'];

function coerceReviewEvent(raw: unknown): ReviewEvent | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    typeof raw.verseKey !== 'string' ||
    typeof raw.reviewedAt !== 'number'
  ) {
    return null;
  }
  const grade = REVIEW_GRADES.includes(raw.grade as ReviewGrade)
    ? (raw.grade as ReviewGrade)
    : 'good';
  return {
    id: raw.id,
    verseKey: raw.verseKey,
    bookName: typeof raw.bookName === 'string' ? raw.bookName : '',
    grade,
    boxBefore: clampBox(raw.boxBefore),
    boxAfter: clampBox(raw.boxAfter),
    intervalDays:
      typeof raw.intervalDays === 'number' ? raw.intervalDays : null,
    reviewedAt: raw.reviewedAt,
  };
}

function coerceRawStats(raw: unknown): RawUserStatsRow | null {
  if (!isPlainObject(raw)) return null;
  return {
    totalVersesRead: num(raw.totalVersesRead),
    totalChaptersRead: num(raw.totalChaptersRead),
    totalBooksCompleted: num(raw.totalBooksCompleted),
    totalReadingTime: num(raw.totalReadingTime),
    currentStreak: num(raw.currentStreak),
    longestStreak: num(raw.longestStreak),
    lastReadDate:
      typeof raw.lastReadDate === 'string' ? raw.lastReadDate : null,
    totalHighlights: num(raw.totalHighlights),
    totalNotes: num(raw.totalNotes),
    totalBookmarks: num(raw.totalBookmarks),
    totalSearches: num(raw.totalSearches),
    totalShares: num(raw.totalShares),
    level: num(raw.level, 1),
    totalPoints: num(raw.totalPoints),
  };
}

function coerceAchievementRow(raw: unknown): {
  id: string;
  currentProgress: number;
  isUnlocked: boolean;
  unlockedAt: number | null;
} | null {
  if (!isPlainObject(raw) || typeof raw.id !== 'string') return null;
  return {
    id: raw.id,
    currentProgress: num(raw.currentProgress, 0),
    isUnlocked: raw.isUnlocked === true,
    unlockedAt: typeof raw.unlockedAt === 'number' ? raw.unlockedAt : null,
  };
}

function coerceStreakEntry(
  raw: unknown,
): {date: string; versesRead: number; timeSpent: number} | null {
  if (!isPlainObject(raw) || typeof raw.date !== 'string') return null;
  return {
    date: raw.date,
    versesRead: num(raw.versesRead),
    timeSpent: num(raw.timeSpent),
  };
}

function coerceCompletedBookEntry(
  raw: unknown,
): {bookName: string; completedAt: number} | null {
  if (!isPlainObject(raw) || typeof raw.bookName !== 'string') return null;
  return {
    bookName: raw.bookName,
    completedAt: num(raw.completedAt, Date.now()),
  };
}

function coerceBookReadingEntry(raw: unknown): BookReadingEntry | null {
  if (!isPlainObject(raw) || typeof raw.book !== 'string') return null;
  return {
    book: raw.book,
    versesRead: num(raw.versesRead),
    timeSpent: num(raw.timeSpent),
    lastReadAt: num(raw.lastReadAt),
  };
}

function coerceChapterReadEntry(
  raw: unknown,
): {bookName: string; chapter: number; firstReadAt: number} | null {
  if (!isPlainObject(raw) || typeof raw.bookName !== 'string') return null;
  if (typeof raw.chapter !== 'number') return null;
  return {
    bookName: raw.bookName,
    chapter: raw.chapter,
    firstReadAt: num(raw.firstReadAt),
  };
}

function coerceArray<T>(raw: unknown, coerce: (v: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const item of raw) {
    const c = coerce(item);
    if (c != null) out.push(c);
  }
  return out;
}

/** How many raw entries a section's source data actually had, for arrays. */
function sourceArrayLength(raw: unknown): number {
  return Array.isArray(raw) ? raw.length : 0;
}

/** How many raw entries a section's source data actually had, for the one
 *  object-map-shaped section (`memoryDeck`, keyed by `verseKey`). */
function sourceObjectLength(raw: unknown): number {
  return isPlainObject(raw) ? Object.keys(raw).length : 0;
}

/**
 * R9-411 — a reading-plan progress map as every build has written it: each
 * entry a plain object whose `completedDays` is an array of whole numbers.
 * One level down from «is it a map»: an entry with `completedDays: "1,2"`
 * was restored «correctly», and `planPace` threw on it in Home on every
 * launch. A file with ONE entry of another shape is not this app's map: the
 * whole section fails, and the device keeps its own.
 */
function isPlanProgressMap(raw: unknown): raw is Record<string, unknown> {
  return (
    isPlainObject(raw) &&
    Object.values(raw).every(
      entry =>
        isPlainObject(entry) &&
        Array.isArray(entry.completedDays) &&
        entry.completedDays.every(day => Number.isInteger(day)),
    )
  );
}

/**
 * Distinguishes "corrupted-but-structurally-valid backup where every row
 * failed per-row coercion" from "the backup legitimately has zero entries
 * for this section" (restore=replace's normal empty case). Only the former
 * should block the destructive DELETE-then-insert/overwrite and be reported
 * as failed rather than silently restored-as-empty.
 */
function allRowsFailedValidation(
  sourceLen: number,
  survivedLen: number,
): boolean {
  return sourceLen > 0 && survivedLen === 0;
}

/**
 * R9-126 (option B) — restoring a backup takes what it restores to the
 * ACCOUNT (decided: `CONTINUAR.md` §7). Each restored row gets the clock of
 * the restore, the same one in the local store and in the sync queue. With
 * the file's clock the push put the old version in the cloud over a newer one
 * (the `set` is unconditional) and below the floor of every other device's
 * listener: they never heard of it, a new phone downloaded it, and this phone
 * and the others stayed apart for good.
 *
 * The rows keep their ORDER: the newest of a section takes `top`, and each
 * older clock one millisecond less (equal clocks stay equal): the notes list
 * and the collections sort by this clock, and the notes' fold picks a verse's
 * newest row by it. Never further back than `spread` (the oldest rows share
 * that floor), well inside the engine's 30 s conflict window: where the
 * collection has material fields, an edit another device made in that stretch
 * meets the restored copy as a conflict, not as a silent loss. The memory
 * deck has none: there the later clock wins, with no conflict.
 */
const RESTORE_CLOCK_SPREAD_MS = 10_000;

/** The newest clock the last restore of this process gave. */
let lastRestoreTop = 0;

/**
 * The clocks of a restore whose largest section holds `distinct` different
 * clocks: the newest is now, and the rest reach back `spread` ms at most.
 * Never as far back as the previous restore of this process: every clock of
 * this one is past every clock of that one, so the second restore wins doc by
 * doc. And never ahead of the phone's clock, but for the one millisecond past
 * the previous restore when that clock stood still or went back.
 */
function nextRestoreClocks(distinct: number): {top: number; spread: number} {
  const top = Math.max(Date.now(), lastRestoreTop + 1);
  const spread = Math.min(
    Math.max(distinct - 1, 0),
    RESTORE_CLOCK_SPREAD_MS,
    top - lastRestoreTop - 1,
  );
  lastRestoreTop = top;
  return {top, spread};
}

/** The restore's clock for each of `clocks`, in the same order (see above). */
function restoreClocks(
  clocks: readonly number[],
  top: number,
  spread: number,
): number[] {
  const distinct = [...new Set(clocks)].sort((a, b) => a - b);
  const rank = new Map(distinct.map((c, i) => [c, i]));
  const last = distinct.length - 1;
  return clocks.map(c => top - Math.min(last - (rank.get(c) ?? last), spread));
}

/**
 * R9-949 (S234) — «the backup wins all the same» (Victor, S233). The clock of
 * the restore (above) is this phone's «now»: a copy of another device whose
 * clock ran ahead stayed above it. With LWW in the rules the server denied
 * the restored doc and the copy came back here (in silence when the copy was
 * already in the store, with a notice after eight denials when the engine
 * had applied it); with today's rules the restore went up below the copy and
 * the other device ignored it. In the four collections alike (S234 M3).
 *
 * So each doc is stamped one past the newest clock this phone knows of it,
 * when that is past the restore's (`pastFloor`): what the engine knows
 * (`newestKnownClock`: the copy it applied, its queue and acks, a conflict,
 * a tombstone ahead) and the row the restore replaces (a copy written before
 * this engine started, or one whose mark it no longer keeps). Neither alone
 * covers what was measured (S234 M1). Read with the cloud's changes held and
 * before the entries are queued (queueing clears the doc's mark). Only the
 * doc that needs it moves: the order and the spread of the rest stay.
 *
 * And what nobody here knows yet (just signed in, started offline, the
 * listener back in the cache) is waited for first: up to this long for each
 * collection's listener to apply the server's snapshot, which costs no read
 * the listener would not make anyway (S234 M4, measured with 1 001 notes).
 * Long enough for a first snapshot on a slow connection, short enough for a
 * person looking at «connecting to your account». Past it, or with no
 * session, the restore goes on with what is known, and says so
 * (`ImportResult.cloudUnconfirmed`).
 */
const RESTORE_SERVER_WAIT_MS = 15_000;
let restoreServerWaitMs = RESTORE_SERVER_WAIT_MS;

/** Tests only: a shorter wait (`null`: back to `RESTORE_SERVER_WAIT_MS`). */
export function __setRestoreServerWaitForTests(ms: number | null): void {
  restoreServerWaitMs = ms ?? RESTORE_SERVER_WAIT_MS;
}

/** R9-949 — the collections a restore for an account queues (see
 *  `restoredSyncWrites`). */
const RESTORE_SYNCED_COLLECTIONS = [
  'favorites',
  'notes',
  'highlights',
  'memoryCards',
] as const;

/** The rules' `saneClock`: the server takes no clock at or past this. */
const SANE_CLOCK_LIMIT = 1e14;

/**
 * R9-949 — `floor` as a floor to stamp over, or 0 when it is none. One that
 * is not a sane clock (not finite, or so high that one past it is no longer
 * sane, R9-946) is not used: that doc keeps the restore's clock, as before
 * (the family of R9-946, for the production audit).
 */
function usableFloor(floor: number): number {
  return Number.isFinite(floor) && floor > 0 && floor + 1 < SANE_CLOCK_LIMIT
    ? floor
    : 0;
}

/** R9-949 — the restore's `clock`, or one past `floor` if that is later. */
function pastFloor(clock: number, floor: number): number {
  const usable = usableFloor(floor);
  return usable > 0 ? Math.max(clock, usable + 1) : clock;
}

/** R9-949 — each row's clock in milliseconds, by `id`, as `sql` reads them
 *  (`id` and `updated_at` columns). */
async function localRowClocks(sql: string): Promise<Map<string, number>> {
  const result = (await bibleDB.executeSql(sql)) as
    {rows?: {_array?: Array<{id?: unknown; updated_at?: unknown}>}} | undefined;
  const clocks = new Map<string, number>();
  for (const row of result?.rows?._array ?? []) {
    if (typeof row.id === 'string') {
      clocks.set(row.id, toMillis(row.updated_at));
    }
  }
  return clocks;
}

/** R9-949 — each card's clock in the memory deck on disk, by its key. A
 *  deck that cannot be read gives none: the engine's floor still counts. */
async function localDeckClocks(): Promise<Map<string, number>> {
  const clocks = new Map<string, number>();
  let deck: unknown = null;
  try {
    const raw = await AsyncStorage.getItem(KEYS.memoryDeck);
    deck = raw ? JSON.parse(raw) : null;
  } catch (error) {
    logger.warn('Backup: the memory deck could not be read for its clocks', {
      component: 'BackupService',
      action: 'importBackup',
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (isPlainObject(deck)) {
    for (const [key, card] of Object.entries(deck)) {
      if (isPlainObject(card)) clocks.set(key, toMillis(card.updatedAt));
    }
  }
  return clocks;
}

/**
 * The Firestore-synced collections' restored entities, as the writes the
 * EXISTING sync engine queues: the batch form of the `queueWrite` every
 * Context already makes on a normal add/edit (see e.g.
 * `FavoritesContext.addFavorite`). This is deliberately NOT a new sync
 * mechanism. With nobody signed in, the writes are queued for the account the
 * local store belongs to, which takes them up when it signs in again, as with
 * any edit made signed out (R9-38).
 *
 * R9-126 (option B) — built only from rows this restore WRITES, under the
 * clocks it writes them with (`restoreClocks`), and queued for the account
 * those clocks were given for (`SyncEngine.queueRestored`). With no account
 * at all `importBackup` does not call this: the rows keep the file's clocks,
 * and the first sign-in's bulk push takes them.
 *
 * Why not rely SOLELY on the engine's one-time "initial bulk push" (which
 * reads local storage via `pullAllLocal` on first sign-in)? That mechanism
 * is gated by a PER-DEVICE, per-uid flag that only fires once — a device
 * that already completed its bulk push before this import would otherwise
 * never re-upload the newly-restored rows until the user happened to edit
 * each one by hand. Queueing every entity here covers BOTH cases (fresh
 * device/first sign-in — where the bulk push would have caught it anyway —
 * and an already-synced device doing a same-account restore).
 *
 * R9-29 — in ONE `queueWrites`, not a `queueWrite` per entity: each of those
 * wrote the whole queue to disk (O(N²) on the JS thread). And the review log
 * is NOT pushed at all: since the local-first change nothing reads the cloud
 * `reviewEvents` (the adapter drops every remote event, `pullAllLocal` returns
 * nothing, and `reviewCard` no longer writes there); cross-device continuity
 * is the `memoryStats` summary. This was the collection's last writer: up to
 * one billed write per event of the last 12 months (~7 300 for a long-lived
 * account, over a third of the shared daily quota), plus a billed read of each
 * on every device that attaches from scratch. The events are restored to
 * local SQLite above all the same.
 */
function restoredSyncWrites(data: {
  favorites: Favorite[];
  notes: Note[];
  highlights: RawHighlightRow[];
  memoryDeck: MemoryCard[];
  notesFold?: NotesFold | null;
  /** R9-949 — the floor of an old id the fold removed (see `pastFloor`). */
  removedFloor?: (id: string) => number;
}): Array<{
  collection: string;
  id: string;
  data: object;
  deleted?: boolean;
}> {
  const writes: Array<{
    collection: string;
    id: string;
    data: object;
    deleted?: boolean;
  }> = [];

  for (const f of data.favorites) {
    writes.push({
      collection: 'favorites',
      id: f.id,
      data: nullifyUndefined({
        id: f.id,
        verseId: f.verseId,
        book: f.book,
        chapter: f.chapter,
        verse: f.verse,
        text: f.text,
        category: f.category,
        rating: f.rating,
        tags: f.tags,
        note: f.note,
        createdAt: f.createdAt,
        updatedAt: f.updatedAt,
      }),
    });
  }

  // R9-51 — the notes as the fold left them: each verse's one row (the
  // fold's copy replaces the file's under the same id), and a delete of each
  // old id it replaced, so those docs do not come back to the other devices.
  const fold = data.notesFold;
  const removed = new Set(fold?.removedIds ?? []);
  const written = new Map((fold?.written ?? []).map(n => [n.id, n]));
  const notesOut = [
    ...data.notes.filter(n => !removed.has(n.id) && !written.has(n.id)),
    ...written.values(),
  ];
  for (const n of notesOut) {
    writes.push({
      collection: 'notes',
      id: n.id,
      data: buildNoteRemotePayload(n),
    });
  }
  // R9-949 (S234) — its tombstone over the floor the restored rows were
  // stamped over (D11-F1: the whole backup wins, or none of it):
  // `batchEntity` takes the newest of this and what the engine holds, and
  // goes one past it. The fold's own clocks (`removedClocks`) are no floor
  // here: the rows were stamped with the restore's before the fold (S234 M2).
  for (const id of removed) {
    const floor = usableFloor(data.removedFloor?.(id) ?? 0);
    writes.push({
      collection: 'notes',
      id,
      data: floor > 0 ? {updatedAt: floor} : {},
      deleted: true,
    });
  }

  for (const h of data.highlights) {
    writes.push({
      collection: 'highlights',
      id: h.verse_id,
      data: buildHighlightRemotePayload({
        id: h.id,
        verseId: h.verse_id,
        bookId: h.book_id,
        chapter: h.chapter,
        verse: h.verse,
        color: h.color as HighlightColor,
        category: (h.category ?? undefined) as HighlightCategory | undefined,
        note: h.note ?? undefined,
        createdAt: h.created_at,
        updatedAt: h.updated_at,
      }),
    });
  }

  for (const c of data.memoryDeck) {
    writes.push({
      collection: 'memoryCards',
      id: c.verseKey,
      data: nullifyUndefined({...c}),
    });
  }

  return writes;
}

/**
 * Restore = REPLACE. Every section present in `payload` overwrites whatever
 * this device currently has for that section; a section ABSENT from the file
 * (only possible for a v1 file missing a v2-only field) is left untouched —
 * importing an old backup must never wipe data it never knew about. A
 * section that's PRESENT with real data but where every row/entry fails
 * per-row validation is treated the same as absent (see `failedSections` on
 * `ImportResult`) — a garbled-but-parseable backup must never silently wipe
 * real local data down to zero rows either.
 *
 * Atomicity — what's actually guaranteed vs. what is NOT:
 *   - Every SQLite write (favorites/notes/highlights/reviewEvents/
 *     lastReadPosition/achievements) happens inside ONE transaction
 *     (`db.withTransactionAsync`), so a failure partway through THAT
 *     transaction rolls back to the pre-import state for those sections —
 *     never a half-restored SQLite DB.
 *   - ALL data for BOTH engines — including the exact AsyncStorage
 *     key/value pairs — is validated, coerced, and serialized BEFORE the
 *     SQLite transaction even opens. This means a `JSON.stringify`/shape
 *     problem is caught up front (nothing written anywhere), and by the
 *     time the SQLite transaction is about to commit, the AsyncStorage
 *     payload is already known-buildable.
 *   - SQLite and AsyncStorage can NEVER share one real transaction — they're
 *     different storage engines with no shared commit protocol — so this is
 *     NOT true cross-engine atomicity, and the docstring previously
 *     overclaimed it. There is a real (small) window between "the SQLite
 *     transaction commits" and "the `AsyncStorage.multiSet` call returns"
 *     where the device can be left with SQLite sections restored but
 *     AsyncStorage sections not, e.g. if `multiSet` itself throws (storage
 *     full, a native-module error). That call is wrapped in try/catch: on
 *     failure, `importBackup` does NOT reject — it RESOLVES with
 *     `asyncStorageWriteFailed: true` and `restoredSections`/
 *     `failedSections` that honestly reflect the split outcome, so a caller
 *     can tell the user "part of your data was restored" instead of a flat,
 *     inaccurate "import failed" that would hide the fact SQLite data is
 *     already overwritten. Pre-building the payload before the transaction
 *     minimizes how often this window is ever actually hit, but cannot
 *     eliminate it — a true rollback of the already-committed SQLite portion
 *     if `multiSet` fails is not attempted (it would mean re-deriving and
 *     re-writing the PREVIOUS state, which importBackup never captured, and
 *     is out of scope for this fix).
 *   - R9-668 — the sync queue is a third store. What the restore stamps for
 *     an account (R9-126) joins the queue ON DISK inside the SQLite
 *     transaction, before the commit (`SyncEngine.queueRestored`): a row
 *     with the restore's clock is never committed without its entry. The
 *     other order of that window is the harmless one: a process that ends
 *     between the two leaves the entries queued and the rows not written;
 *     they go up on the next start and come down to this device like any
 *     newer copy.
 *
 * Does NOT reload ALL in-memory app state, and there is no programmatic app
 * reload available in this project. Two things cover the gap, and the split
 * between them is deliberate (R9-28):
 *   - `emitBackupRestored()` fires once both storage engines are done (or
 *     something threw after `emitBackupRestoring()`, R9-278), and
 *     the providers that PERSIST ON EVERY CHANGE re-read their store
 *     (memory deck, both reading-progress stores, reader preferences).
 *     Those are not a cosmetic staleness problem: holding pre-import state
 *     in `useState` and writing the whole blob back on the next interaction
 *     actively DESTROYS what was just restored, silently, right after the
 *     success toast. This is the part that had to be fixed in code.
 *   - Settings then shows a blocking "close and reopen the app" notice for
 *     everything else (already-mounted screens, app theme, favorites lists)
 *     — the same fallback this project's own `performResetData` pattern
 *     documents as acceptable when a safe universal hot-reload isn't
 *     reasonably achievable. This docstring claimed that notice existed long
 *     before it did; it exists now (`DataSettings.performImport`).
 *
 * `achievements` is the one exception: `resolveAchievementService()` reaches
 * the SAME `AchievementService` instance the Achievements tab reads from
 * (via `useAchievements` → `useServices()`, mirrored into
 * `lib/achievements/instance.ts` by `ServicesContext`), so `restoreBackup()`'s
 * existing in-memory cache invalidation (`this.stats = null`) lands on that
 * shared instance — the tab reflects the restore on its next read (e.g. on
 * screen focus), no app restart required.
 */
export async function importBackup(
  payload: BackupPayload,
  options?: ImportOptions,
): Promise<ImportResult> {
  assertSupportedFormatVersion(payload?.formatVersion);
  const achievementService = resolveAchievementService();
  await bibleDB.initialize();
  await achievementService.initialize();

  const restoredSections: string[] = [];
  const failedSections: string[] = [];
  let notesFold: NotesFold | null = null;

  // ---- R9-27/R9-49 — sections the EXPORT could not read. A listed section
  // is UNKNOWN, not empty: its destructive DELETE-then-insert is skipped and
  // it is reported as failed, because "the user has zero of these" and "the
  // export's read threw" produce a byte-identical empty section and only one
  // of them may legitimately wipe what this device already holds. A file
  // written before `meta` existed has none, which reads as "nothing
  // degraded" — identical to the previous behavior. ----
  const degradedIn = new Set<string>(
    isPlainObject(payload.meta) && Array.isArray(payload.meta.degradedSections)
      ? payload.meta.degradedSections.filter(
          (x): x is string => typeof x === 'string',
        )
      : [],
  );
  const wasDegraded = (label: string): boolean => degradedIn.has(label);

  const bible: Record<string, unknown> = isPlainObject(payload.bible)
    ? payload.bible
    : {};
  const user: Record<string, unknown> = isPlainObject(payload.user)
    ? payload.user
    : {};

  // ---- pre-validate + coerce every present section BEFORE writing anything.
  // Each `*AllFailed` flag distinguishes "this section is legitimately empty
  // in the backup" (0 source rows — a normal REPLACE-with-empty) from "this
  // section had real data but every row failed per-row coercion" (a
  // corrupted-but-structurally-valid file) — only the latter should block
  // the destructive write and get reported via `failedSections`. ----
  const favoritesPresent = Array.isArray(bible.favorites);
  const favoritesIn = coerceArray(bible.favorites, coerceFavorite);
  const favoritesAllFailed =
    allRowsFailedValidation(
      sourceArrayLength(bible.favorites),
      favoritesIn.length,
    ) || wasDegraded('favorites');

  const notesPresent = Array.isArray(bible.notes);
  const notesIn = coerceArray(bible.notes, coerceNote);
  const notesAllFailed =
    allRowsFailedValidation(sourceArrayLength(bible.notes), notesIn.length) ||
    wasDegraded('notes');

  const highlightsPresent = Array.isArray(bible.highlights);
  const highlightsIn = coerceArray(bible.highlights, coerceHighlightRow);
  const highlightsAllFailed =
    allRowsFailedValidation(
      sourceArrayLength(bible.highlights),
      highlightsIn.length,
    ) || wasDegraded('highlights');

  // v1 compat: the SQLite pointer was called `readingProgress` back then.
  const legacyPointer = getLegacyField(bible, 'readingProgress');
  const lastReadPositionIn = wasDegraded('lastReadPosition')
    ? null
    : coerceLastReadPosition(bible.lastReadPosition ?? legacyPointer);
  if (wasDegraded('lastReadPosition')) failedSections.push('lastReadPosition');

  const chapterProgressMapPresent = bible.chapterProgressMap !== undefined;
  const chapterProgressMapIn = chapterProgressMapPresent
    ? canonicalizeProgressMap(
        bible.chapterProgressMap as ChapterProgressMap | null,
      )
    : null;

  const readingPlanProgressPresent = user.readingPlanProgress !== undefined;
  const readingPlanReadChaptersPresent =
    user.readingPlanReadChapters !== undefined;
  const searchHistoryPresent = user.searchHistory !== undefined;

  const sideBySideIn =
    isPlainObject(user.readerPreferences) &&
    typeof user.readerPreferences.sideBySide === 'boolean'
      ? user.readerPreferences.sideBySide
      : null;

  const readerPreferencesFullPresent = isPlainObject(
    user.readerPreferencesFull,
  );

  const appThemeModeIn =
    isPlainObject(user.appTheme) && typeof user.appTheme.mode === 'string'
      ? user.appTheme.mode
      : null;
  const appColorThemeIn =
    isPlainObject(user.appTheme) && typeof user.appTheme.colorTheme === 'string'
      ? user.appTheme.colorTheme
      : null;

  const achievementsSection = isPlainObject(payload.achievements)
    ? payload.achievements
    : null;
  const rawStatsIn = achievementsSection
    ? coerceRawStats(achievementsSection.stats)
    : null;

  const memorySection: Record<string, unknown> = isPlainObject(payload.memory)
    ? payload.memory
    : {};
  const memoryDeckPresent = memorySection.memoryDeck !== undefined;
  const memoryDeckIn = coerceMemoryDeck(memorySection.memoryDeck);
  const memoryDeckAllFailed =
    allRowsFailedValidation(
      sourceObjectLength(memorySection.memoryDeck),
      Object.keys(memoryDeckIn).length,
    ) || wasDegraded('memoryDeck');

  const reviewEventsPresent = Array.isArray(memorySection.reviewEvents);
  const reviewEventsIn = coerceArray(
    memorySection.reviewEvents,
    coerceReviewEvent,
  );
  const reviewEventsAllFailed =
    allRowsFailedValidation(
      sourceArrayLength(memorySection.reviewEvents),
      reviewEventsIn.length,
    ) || wasDegraded('reviewEvents');

  // ---- R9-126 (option B) — see `restoreClocks`. Only when the restore goes
  // to an account: the engine says which one its queue would take the rows
  // for. With none (never signed in here, or that account was deleted)
  // nothing is queued, and the rows keep the file's clocks: the first
  // sign-in's bulk push compares them with the cloud's as they are (option
  // E), and the notes keep their dates. R9-664 — with an owner that cannot be
  // known the engine answers `'(unknown)'`, no account's uid: the rows are
  // stamped all the same, and their entries are held for the answer of the
  // next sign-in. Before any section is written or serialized: the local
  // copy and the queued one carry the same clock. ----
  const syncEngine = getSyncEngine();
  const syncAccount = (await syncEngine?.queueAccount()) ?? null;

  // ---- R9-949 (S234) — see `RESTORE_SERVER_WAIT_MS`. Before the hold
  // below: the hold keeps out what the listener delivers, and the wait is
  // for that to be applied. ----
  let cloudUnconfirmed = false;
  if (syncEngine && syncAccount) {
    options?.onPhase?.('awaitingCloud');
    // Only the collections this restore queues rows for: a section that is
    // absent, empty or failed sends nothing up, and the cloud's copies of it
    // meet no restored row (S234, after the sync reviewer).
    const queues: Record<(typeof RESTORE_SYNCED_COLLECTIONS)[number], boolean> =
      {
        favorites:
          favoritesPresent && !favoritesAllFailed && favoritesIn.length > 0,
        notes: notesPresent && !notesAllFailed && notesIn.length > 0,
        highlights:
          highlightsPresent && !highlightsAllFailed && highlightsIn.length > 0,
        memoryCards:
          memoryDeckPresent &&
          !memoryDeckAllFailed &&
          Object.keys(memoryDeckIn).length > 0,
      };
    cloudUnconfirmed = !(await syncEngine.awaitServerCaughtUp(
      RESTORE_SYNCED_COLLECTIONS.filter(c => queues[c]),
      restoreServerWaitMs,
    ));
    options?.onPhase?.('restoring');
  }

  // R9-669 — from here until both stores are written the engine applies no
  // change from the cloud to them (`holdRemoteChanges`): one that landed
  // inside the transaction, between the `DELETE` and the `INSERT` of a doc
  // the file brings, failed the whole import on its `UNIQUE` constraint, and
  // was itself rolled back with the engine's cursor already past it. With an
  // engine and no session too: one can start while this writes. R9-949 —
  // held from before the floors are read and the rows stamped over them (the
  // memory deck is serialized with its stamps below): a copy applied between
  // the read and the queue moved the floor, and the restore lost that doc
  // again (S234 M3). Let go if anything throws before the transaction. (Not
  // before `queueAccount`: the wait above needs it, and must come before the
  // hold; `queueRestored` refuses an account that changed meanwhile.)
  const releaseRemoteChanges = (await syncEngine?.holdRemoteChanges()) ?? null;
  let restoredAt: number | null = null;
  let removedFloor: ((id: string) => number) | undefined;
  // ---- AsyncStorage portion: fully built (validated + serialized into the
  // exact key/value pairs) BEFORE the SQLite transaction even opens. This is
  // the Bug-1 mitigation: proving every AsyncStorage value serializes
  // cleanly up front means a `JSON.stringify` problem is caught before
  // ANYTHING has been written, instead of after SQLite has already
  // committed. `pendingAsyncStorageSections` mirrors `pairs` 1:1 — section
  // names only move into `restoredSections`/`failedSections` AFTER the real
  // `multiSet` call below is known to have succeeded or failed. ----
  const pairs: [string, string][] = [];
  const pendingAsyncStorageSections: string[] = [];
  let db: Awaited<ReturnType<typeof bibleDB.getDatabase>>;
  try {
    if (syncAccount) {
      const cardsIn = Object.values(memoryDeckIn);
      const fileClocks = [
        favoritesIn.map(f => f.updatedAt),
        notesIn.map(n => Date.parse(n.updatedAt) || 0),
        highlightsIn.map(h => h.updated_at),
        cardsIn.map(c => c.updatedAt),
      ];
      const {top, spread} = nextRestoreClocks(
        Math.max(...fileClocks.map(clocks => new Set(clocks).size)),
      );
      const [favoriteClocks, noteClocks, highlightClocks, cardClocks] =
        fileClocks.map(clocks => restoreClocks(clocks, top, spread));
      // R9-949 — the rows each written section replaces, read before any is
      // (a section the import does not write keeps its rows, and needs none).
      const writes = (present: boolean, allFailed: boolean, n: number) =>
        present && !allFailed && n > 0;
      const none = new Map<string, number>();
      const rowClocks: Record<string, Map<string, number>> = {
        favorites: writes(
          favoritesPresent,
          favoritesAllFailed,
          favoritesIn.length,
        )
          ? await localRowClocks('SELECT id, updated_at FROM favorites')
          : none,
        notes: writes(notesPresent, notesAllFailed, notesIn.length)
          ? await localRowClocks('SELECT id, updated_at FROM notes')
          : none,
        highlights: writes(
          highlightsPresent,
          highlightsAllFailed,
          highlightsIn.length,
        )
          ? await localRowClocks(
              'SELECT verse_id AS id, updated_at FROM highlights',
            )
          : none,
        memoryCards: writes(
          memoryDeckPresent,
          memoryDeckAllFailed,
          cardsIn.length,
        )
          ? await localDeckClocks()
          : none,
      };
      const floorOf = (collection: string, id: string): number =>
        Math.max(
          syncEngine?.newestKnownClock(collection, id) ?? 0,
          rowClocks[collection]?.get(id) ?? 0,
        );
      // A note's floor is also its verse's row (`vnote:`): the fold writes
      // that row whatever ids the file brings, and takes the newest clock of
      // the verse's rows (`foldClock`), so it lands past that floor too.
      const noteFloor = (n: Note): number =>
        Math.max(
          floorOf('notes', n.id),
          floorOf('notes', verseNoteId(n.book, n.chapter, n.verse)),
        );
      favoritesIn.forEach((f, i) => {
        f.updatedAt = pastFloor(favoriteClocks[i], floorOf('favorites', f.id));
      });
      notesIn.forEach((n, i) => {
        n.updatedAt = new Date(
          pastFloor(noteClocks[i], noteFloor(n)),
        ).toISOString();
      });
      highlightsIn.forEach((h, i) => {
        h.updated_at = pastFloor(
          highlightClocks[i],
          floorOf('highlights', h.verse_id),
        );
      });
      cardsIn.forEach((c, i) => {
        c.updatedAt = pastFloor(
          cardClocks[i],
          floorOf('memoryCards', c.verseKey),
        );
      });
      restoredAt = top;
      removedFloor = id => floorOf('notes', id);
    }

    const prepSection: Record<string, unknown> = isPlainObject(payload.prep)
      ? payload.prep
      : {};
    const prepNotesPresent = prepSection.notes !== undefined;
    const prepNotesIn = prepNotesPresent
      ? parsePrepNotesMap(JSON.stringify(prepSection.notes ?? {}))
      : null;
    const prepSeriesPresent = prepSection.series !== undefined;
    const prepSeriesIn = prepSeriesPresent
      ? parsePrepSeriesMap(JSON.stringify(prepSection.series ?? {}))
      : null;
    // R9-30 — absent in a file from an older build: this device's stay.
    const prepIllustrationsPresent = prepSection.illustrations !== undefined;
    const prepIllustrationsIn = prepIllustrationsPresent
      ? parsePrepIllustrationsMap(
          JSON.stringify(prepSection.illustrations ?? {}),
        )
      : null;
    const prepSelfReviewPresent = prepSection.selfReview !== undefined;
    const prepSelfReviewIn = prepSelfReviewPresent
      ? parsePrepSelfReviewMap(JSON.stringify(prepSection.selfReview ?? {}))
      : null;

    /**
     * Queue one AsyncStorage key for the single `multiSet` below, unless the
     * EXPORT flagged its section as degraded (R9-27) — in which case the file
     * holds a default/empty value that was never actually read off the source
     * device, and writing it would overwrite this device's real data with a
     * placeholder. `exportLabel` is the label `buildBackup` uses (it doesn't
     * always match the import-side section name); `section` is what the user-
     * facing result reports. `section: null` marks a key with no section of
     * its own (sideBySide rides along with the reader preferences).
     */
    const queuePair = (
      key: string,
      value: string,
      exportLabel: string,
      section: string | null,
    ): void => {
      if (wasDegraded(exportLabel)) {
        if (section) failedSections.push(section);
        return;
      }
      pairs.push([key, value]);
      if (section) pendingAsyncStorageSections.push(section);
    };

    // R9-411 — present is not valid: a `null`, a number or an array was
    // written as the map and restored «correctly», and a `null` then threw in
    // every reader of it (Home first, on every launch). Only a plain object is
    // a map; anything else fails its section and leaves the device's own. And
    // of the progress, only a map of entries (`isPlanProgressMap`).
    if (readingPlanProgressPresent) {
      if (isPlanProgressMap(user.readingPlanProgress)) {
        queuePair(
          KEYS.readingPlanProgress,
          JSON.stringify(user.readingPlanProgress),
          'readingPlanProgress',
          'readingPlanProgress',
        );
      } else {
        failedSections.push('readingPlanProgress');
      }
    }
    if (readingPlanReadChaptersPresent) {
      if (isPlainObject(user.readingPlanReadChapters)) {
        queuePair(
          KEYS.readingPlanReadChapters,
          JSON.stringify(user.readingPlanReadChapters),
          'readingPlanReadChapters',
          'readingPlanReadChapters',
        );
      } else {
        failedSections.push('readingPlanReadChapters');
      }
    }
    if (searchHistoryPresent) {
      queuePair(
        KEYS.searchHistory,
        JSON.stringify(user.searchHistory),
        'searchHistory',
        'searchHistory',
      );
    }
    // R9-650 — the reader preferences and the theme. What a degraded export
    // leaves of them is «absent» (`{}`, `null`), so none of the keys below
    // reached `queuePair` and nothing reported them: the import called
    // restored a file whose preferences the export could not read. Reported
    // here, once each, under the names a restore gives them (the two keys of
    // the reader preferences are one section; the theme's share one label).
    const readerPreferencesUnread =
      wasDegraded('readerPreferences') || wasDegraded('readerPreferencesFull');
    if (readerPreferencesUnread) failedSections.push('readerPreferences');
    const appThemeUnread = wasDegraded('appTheme');
    if (appThemeUnread) failedSections.push('appThemeMode', 'appColorTheme');

    if (sideBySideIn !== null) {
      // `buildBackup` labels the sideBySide key 'readerPreferences'.
      queuePair(
        KEYS.sideBySide,
        sideBySideIn ? '1' : '0',
        'readerPreferences',
        null,
      );
    }
    if (readerPreferencesFullPresent) {
      queuePair(
        KEYS.readerPreferences,
        JSON.stringify(user.readerPreferencesFull),
        'readerPreferencesFull',
        // A section with a key unread is not «restored», whatever this writes.
        readerPreferencesUnread ? null : 'readerPreferences',
      );
    }
    if (appThemeModeIn && !appThemeUnread) {
      queuePair(KEYS.appThemeMode, appThemeModeIn, 'appTheme', 'appThemeMode');
    }
    // R9-410 — a string is not a color theme: `constructor` (a hand-edited or
    // foreign file) was written as it came, and `ThemeProvider` threw in its
    // render, above the ErrorBoundary, at the restore and on every launch
    // after it. A name this build does not have (also a newer build's theme)
    // fails its section and leaves the device's own.
    if (appColorThemeIn && !appThemeUnread) {
      if (isColorTheme(appColorThemeIn)) {
        queuePair(
          KEYS.appColorTheme,
          appColorThemeIn,
          'appTheme',
          'appColorTheme',
        );
      } else {
        failedSections.push('appColorTheme');
      }
    }
    if (chapterProgressMapPresent) {
      queuePair(
        KEYS.readingProgress,
        JSON.stringify(chapterProgressMapIn),
        'chapterProgressMap',
        'chapterProgressMap',
      );
    }
    if (memoryDeckPresent) {
      if (memoryDeckAllFailed) {
        failedSections.push('memoryDeck');
      } else {
        queuePair(
          KEYS.memoryDeck,
          JSON.stringify(memoryDeckIn),
          'memoryDeck',
          'memoryDeck',
        );
      }
    }
    // R9-59 — restored into the Mesa of the account signed in.
    if (prepNotesPresent && prepNotesIn) {
      queuePair(
        await prepKey(KEYS.prepNotes),
        serializePrepNotesMap(prepNotesIn),
        'prepNotes',
        'prepNotes',
      );
    }
    if (prepSeriesPresent && prepSeriesIn) {
      queuePair(
        await prepKey(KEYS.prepSeries),
        serializePrepSeriesMap(prepSeriesIn),
        'prepSeries',
        'prepSeries',
      );
    }
    if (prepIllustrationsPresent && prepIllustrationsIn) {
      queuePair(
        await prepKey(KEYS.prepIllustrations),
        serializePrepIllustrationsMap(prepIllustrationsIn),
        'prepIllustrations',
        'prepIllustrations',
      );
    }
    if (prepSelfReviewPresent && prepSelfReviewIn) {
      queuePair(
        await prepKey(KEYS.prepSelfReview),
        serializePrepSelfReviewMap(prepSelfReviewIn),
        'prepSelfReview',
        'prepSelfReview',
      );
    }
    // R9-60 — the verbatim keys, each its own section. Only a key the file
    // carries is written: one the source device never set stays as it is here.
    // R9-608, R9-611 — nor one this build cannot use (a newer build's language
    // or version, a hand-edited file): its reader ignores it live, and the next
    // cold start would find this device's own choice gone.
    // R9-742 — a value without the shape a screen needs fails its section.
    const localIn = isPlainObject(payload.local) ? payload.local : {};
    for (const key of LOCAL_BACKUP_KEYS) {
      const value = localIn[key];
      const label = `local:${key}`;
      const shape = LOCAL_VALUE_SHAPE[key];
      if (
        shape &&
        value !== undefined &&
        !wasDegraded(label) &&
        !(typeof value === 'string' && shape(value))
      ) {
        failedSections.push(label);
        continue;
      }
      const usable =
        typeof value === 'string' && (LOCAL_VALUE_USABLE[key]?.(value) ?? true);
      if (usable || wasDegraded(label)) {
        queuePair(key, usable ? (value as string) : '', label, label);
      }
    }

    db = await bibleDB.getDatabase();
  } catch (error) {
    // R9-949 — nothing was written: the cloud's changes go on as before.
    releaseRemoteChanges?.();
    throw error;
  }

  // ---- SQLite portion: ONE transaction, all-or-nothing ----
  let queued = null as QueuedRestore | null;
  const sqliteWritten = db.withTransactionAsync(async () => {
    if (favoritesPresent) {
      if (favoritesAllFailed) {
        failedSections.push('favorites');
      } else {
        await bibleDB.executeSql('DELETE FROM favorites');
        for (const f of favoritesIn) {
          await bibleDB.executeSql(
            `INSERT INTO favorites (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              f.id,
              f.verseId,
              f.book,
              f.chapter,
              f.verse,
              f.text,
              f.category,
              f.rating,
              JSON.stringify(f.tags),
              f.note ?? null,
              f.createdAt,
              f.updatedAt,
            ],
          );
        }
        restoredSections.push('favorites');
      }
    }

    if (notesPresent) {
      if (notesAllFailed) {
        failedSections.push('notes');
      } else {
        await bibleDB.executeSql('DELETE FROM notes');
        for (const n of notesIn) {
          await bibleDB.executeSql(
            `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at, version, verse_end)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              n.id,
              n.book,
              n.chapter,
              n.verse,
              n.text,
              n.note,
              n.createdAt,
              n.updatedAt,
              // R9-56 — after the eight a file from before had, in its order.
              n.version ?? null,
              n.verseEnd ?? null,
            ],
          );
        }
        // R9-51 — the file's notes carry the ids of the device that wrote it
        // (old ids, or two notes for one verse): the same fold as the start's,
        // in this transaction, and pushed with the rest below. R9-126 — a
        // fold that joins texts takes the newest clock of this restore.
        notesFold = await bibleDB.foldVerseNotesInTransaction(
          new Date(restoredAt ?? Date.now()).toISOString(),
        );
        restoredSections.push('notes');
      }
    }

    if (highlightsPresent) {
      if (highlightsAllFailed) {
        failedSections.push('highlights');
      } else {
        await bibleDB.executeSql('DELETE FROM highlights');
        for (const h of highlightsIn) {
          await bibleDB.executeSql(
            `INSERT INTO highlights (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              h.id,
              h.verse_id,
              h.book_id,
              h.chapter,
              h.verse,
              h.color,
              h.category ?? null,
              h.note ?? null,
              h.created_at,
              h.updated_at,
            ],
          );
        }
        restoredSections.push('highlights');
      }
    }

    if (lastReadPositionIn) {
      await bibleDB.executeSql(
        'UPDATE reading_progress SET book_name = ?, chapter = ?, verse = ?, timestamp = ? WHERE id = 1',
        [
          lastReadPositionIn.book,
          lastReadPositionIn.chapter,
          lastReadPositionIn.verse,
          lastReadPositionIn.timestamp,
        ],
      );
      restoredSections.push('lastReadPosition');
    }

    if (reviewEventsPresent) {
      if (reviewEventsAllFailed) {
        failedSections.push('reviewEvents');
      } else {
        await bibleDB.executeSql('DELETE FROM review_events');
        for (const e of reviewEventsIn) {
          await bibleDB.executeSql(
            `INSERT OR REPLACE INTO review_events (id, verse_key, book_name, grade, box_before, box_after, interval_days, reviewed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              e.id,
              e.verseKey,
              e.bookName,
              e.grade,
              e.boxBefore,
              e.boxAfter,
              e.intervalDays,
              e.reviewedAt,
            ],
          );
        }
        restoredSections.push('reviewEvents');
      }
    }

    if (achievementsSection && rawStatsIn) {
      const streakLogIn = coerceArray(
        achievementsSection.streakLog,
        coerceStreakEntry,
      );
      const completedBooksIn = coerceArray(
        achievementsSection.completedBooks,
        coerceCompletedBookEntry,
      );
      const bookReadingLogIn = coerceArray(
        achievementsSection.bookReadingLog,
        coerceBookReadingEntry,
      );
      const chaptersReadLogIn = coerceArray(
        achievementsSection.chaptersReadLog,
        coerceChapterReadEntry,
      );
      // Same "every row failed validation" check as the outer sections
      // (favorites/notes/highlights/memoryDeck) above — computed
      // here because `AchievementService.restoreBackup` only ever receives
      // the already-coerced arrays and has no way to tell "the backup
      // legitimately has zero entries" apart from "every entry was garbage"
      // on its own. See `AchievementBackupData.allFailed`.
      const data: AchievementBackupData = {
        stats: rawStatsIn,
        achievements: coerceArray(
          achievementsSection.achievements,
          coerceAchievementRow,
        ),
        streakLog: streakLogIn,
        completedBooks: completedBooksIn,
        bookReadingLog: bookReadingLogIn,
        chaptersReadLog: chaptersReadLogIn,
        allFailed: {
          streakLog: allRowsFailedValidation(
            sourceArrayLength(achievementsSection.streakLog),
            streakLogIn.length,
          ),
          completedBooks: allRowsFailedValidation(
            sourceArrayLength(achievementsSection.completedBooks),
            completedBooksIn.length,
          ),
          bookReadingLog: allRowsFailedValidation(
            sourceArrayLength(achievementsSection.bookReadingLog),
            bookReadingLogIn.length,
          ),
          chaptersReadLog: allRowsFailedValidation(
            sourceArrayLength(achievementsSection.chaptersReadLog),
            chaptersReadLogIn.length,
          ),
        },
        // R9-49 — the other half of the same protection, for the channel the
        // per-row check structurally cannot see: these four ledgers hold the
        // ENTIRE reading history and have no cloud copy, so a section the
        // export never managed to read must not be allowed to look like a
        // user who has never read a verse.
        degraded: {
          stats: wasDegraded('achievements.stats'),
          achievements: wasDegraded('achievements.list'),
          streakLog: wasDegraded('achievements.streakLog'),
          completedBooks: wasDegraded('achievements.completedBooks'),
          bookReadingLog: wasDegraded('achievements.bookReadingLog'),
          chaptersReadLog: wasDegraded('achievements.chaptersReadLog'),
        },
      };
      await achievementService.restoreBackup(data);
      const achievementsDegraded = [
        'achievements.stats',
        'achievements.list',
        'achievements.streakLog',
        'achievements.completedBooks',
        'achievements.bookReadingLog',
        'achievements.chaptersReadLog',
      ].filter(wasDegraded);
      if (achievementsDegraded.length > 0) {
        failedSections.push(...achievementsDegraded);
      }
      if (achievementsDegraded.length < 6) {
        restoredSections.push('achievements');
      }
    }

    // ---- Hand off the Firestore-synced collections to the normal sync path
    // (reviewEvents stay local: R9-29, see `restoredSyncWrites`). R9-668 —
    // here, the last thing BEFORE the commit, and awaited until the entries
    // are in the queue on disk: a row that carries the clock of the restore
    // is never committed without them. Queued after the commit, a restore
    // whose entries did not get there (the process ended in between, the
    // engine threw, the session changed meanwhile) left its rows local with
    // the clock of now: they never went up, and every earlier edit of the
    // other device lost to them by LWW. If the engine cannot take them, or
    // its queue is another account's by now, this throws: the transaction
    // rolls back and nothing was restored. R9-126 (option B) — only the
    // sections this restore writes (the others, which the export could not
    // read, R9-27, came back by LWW over the rows the device kept); the
    // memory deck among them, which the `multiSet` below still has to write.
    // The engine pushes none of it until `release()`. ----
    if (syncEngine && syncAccount) {
      const written = (section: string): boolean =>
        restoredSections.includes(section);
      queued = await syncEngine.queueRestored(
        syncAccount,
        restoredSyncWrites({
          favorites: written('favorites') ? favoritesIn : [],
          notes: written('notes') ? notesIn : [],
          notesFold,
          removedFloor,
          highlights: written('highlights') ? highlightsIn : [],
          memoryDeck: pendingAsyncStorageSections.includes('memoryDeck')
            ? Object.values(memoryDeckIn)
            : [],
        }),
      );
    }
  });
  try {
    await sqliteWritten;
  } catch (error) {
    // R9-668 — the commit failed after the queue took the rows: taken back,
    // none went up, and each doc's write that waited there is back.
    await queued?.withdraw();
    queued?.release();
    releaseRemoteChanges?.();
    throw error;
  }

  // ---- AsyncStorage portion: one multiSet call. Wrapped in try/catch so a
  // real write failure here (device storage full, a native-module error) —
  // which can only happen AFTER the SQLite transaction above has already
  // committed — is distinguished from every earlier, pre-write validation
  // failure. On failure this function RESOLVES with
  // `asyncStorageWriteFailed: true` instead of rejecting, specifically so
  // the caller can tell the user their data was PARTIALLY restored instead
  // of a flat, inaccurate "import failed" (see the docstring above
  // `importBackup`). ----
  let asyncStorageWriteFailed = false;
  // R9-278 — the memory deck holds its writes from here, and since R9-284
  // reading progress, reading plan progress, the reader preferences, the
  // audio player's preferences, the audio bookmarks, the recent searches and
  // the devotional composer (the other stores that reload on the signal below
  // do not; the full list is in `subscribeBackupRestoring`). If this `multiSet` was
  // already asked for, a write asked for now runs after it, and its reload
  // would read it back over what was restored; if not (the Mesa has the turn,
  // see `prepMultiSet`), it runs before, and the backup would erase it. The
  // signal always follows.
  emitBackupRestoring();
  try {
    if (pairs.length > 0) {
      try {
        // R9-273 — in the Mesa's turn (see `prepMultiSet`): the Mesa keys in
        // `pairs` were resolved above, and a join or a store's write that read
        // them before this lands no longer writes over it. R9-275 — and if
        // their account was deleted meanwhile, its Mesa is given back after.
        await prepMultiSet(pairs);
        restoredSections.push(...pendingAsyncStorageSections);
      } catch (error) {
        asyncStorageWriteFailed = true;
        failedSections.push(...pendingAsyncStorageSections);
        // The memory deck is AsyncStorage-backed: pushed to the cloud when
        // the LOCAL write just failed, it would leave this device's cloud
        // data ahead of what actually landed locally. R9-668 — its entries
        // were queued before the commit, like the rest: taken back here,
        // before any went up. favorites/notes/highlights are committed
        // whatever happens to AsyncStorage, and theirs stay.
        await queued?.withdraw('memoryCards');
        logger.error(
          'Backup: AsyncStorage write failed AFTER the SQLite portion of the ' +
            'restore already committed — device is left with the imported ' +
            'SQLite sections but the pre-import AsyncStorage sections.',
          error as Error,
          {component: 'BackupService', action: 'importBackup'},
        );
      }
    }
  } finally {
    // ---- R9-28 — tell the providers that hydrated from these same stores at
    // mount that what they hold is now stale. Emitted LAST, once both storage
    // engines are done, so nobody re-reads a half-restored state. Without it
    // the providers that persist on every change (memory deck, both reading-
    // progress stores, reader preferences) write their PRE-import copy straight
    // back over the restored data at the first interaction — no toast, no
    // error, no log, right after telling the user the import succeeded. It does
    // NOT cover everything (there is no programmatic app reload available in
    // this project), which is why Settings still asks for a restart.
    // R9-278 — in a `finally`: one that holds its writes since
    // `emitBackupRestoring` waits for this, whatever throws on the way. ----
    emitBackupRestored();
    // R9-668 — both stores are written (or the deck's entries taken back):
    // what the cloud sent meanwhile is applied to them (R9-669), and what
    // the restore queued goes up from here.
    releaseRemoteChanges?.();
    queued?.release();
  }

  return {
    formatVersion: payload.formatVersion,
    restoredSections,
    failedSections,
    asyncStorageWriteFailed,
    // R9-949 — only when it is so: a restore the cloud confirmed (or one
    // with no account) reads as it always did.
    ...(cloudUnconfirmed ? {cloudUnconfirmed: true} : {}),
  };
}

/**
 * Read a backup file's full text content from an already-known URI. Uses
 * `expo-file-system`'s `File` class (already a dependency, already used
 * above for export), which accepts an arbitrary URI and can read it back as
 * text with no picker involved.
 */
export async function readBackupFileFromUri(uri: string): Promise<string> {
  return new File(uri).text();
}

/**
 * Prompt the user to choose a backup `.json` file and return its URI (or
 * `null` if they cancelled).
 */
export async function pickBackupFileUri(): Promise<string | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: 'application/json',
    copyToCacheDirectory: true,
  });
  if (result.canceled) return null;
  return result.assets[0].uri;
}
