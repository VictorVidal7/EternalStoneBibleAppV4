import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  AccessibilityInfo,
  Modal,
  Share,
  Platform,
  NativeSyntheticEvent,
  NativeScrollEvent,
  Animated,
  StatusBar,
  AppState,
} from 'react-native';
import {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  useContext,
} from 'react';
import {
  useLocalSearchParams,
  useRouter,
  useFocusEffect,
  Stack,
} from 'expo-router';
// Internal (expo-router has no `exports` map; as in `app/+native-intent.tsx`):
// the route's own params object, which `useLocalSearchParams` copies on every
// render (S225e, below).
import {LocalRouteParamsContext} from 'expo-router/build/Route';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import {haptics} from '@lib/haptics';
import bibleDB from '@lib/database';
import {BibleVerse, Note} from '@/types/bible';
import {getBookByName, getBookById, canonicalBookName} from '@/constants/bible';
import {findProphecyForVerseKey} from '@/features/study/messianicProphecies';
import {
  linkifyReferences,
  type ParsedReference,
} from '@/lib/references/parseReference';
import {
  getRedLetterSpans,
  hasRedLetterData,
  mergeRedLetterSpans,
} from '@lib/reading/redLetterText';
import {Highlight, HighlightColor} from '@lib/highlights';
import type {VerseTurnHold} from '@lib/highlights/HighlightService';
import {getSyncEngine} from '@lib/sync';
import {buildNoteRemotePayload} from '@lib/sync/adapters/notes';
import {millisToIso} from '@lib/sync/timeUtils';
import {nextUserStamp} from '@lib/sync/userStamp';
import {verseNoteId} from '@lib/notes/verseNoteKey';
import {
  NOTE_MAX_CHARS,
  capNotice,
  noteFitsCap,
} from '@lib/limits/syncedFieldCaps';
import {buildHighlightRemotePayload} from '@lib/sync/adapters/highlights';
import {useTheme} from '@hooks/useTheme';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {useLanguage} from '@hooks/useLanguage';
import {useBackHandlerStep} from '@hooks/useBackHandlerStep';
import {useReducedMotion} from '@hooks/useReducedMotion';
import {useServices} from '@context/ServicesContext';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {useFavorites, favoriteRemovalLosses} from '@context/FavoritesContext';
import {useReadingPlanProgress} from '@context/ReadingPlanProgressContext';
import {useReadingProgress} from '@context/ReadingProgressContext';
import {getReadingPlanById, getLocalizedPlan} from '@/constants/reading-plans';
import {effectivePlanDays} from '@/lib/reading/planReflow';
import {
  isBookComplete,
  detectCompletedBooks,
} from '@lib/achievements/bookCompletion';
import {logger} from '@lib/utils/logger';
import {ImmersiveReader} from '@components/reading/ImmersiveReader';
import {NoteEditorModal} from '@components/reading/NoteEditorModal';
import {ImageShareModal} from '@components/reading/ImageShareModal';
import {ReaderPreferencesSheet} from '@components/reading/ReaderPreferencesSheet';
import {CrossReferencesSheet} from '@components/reading/CrossReferencesSheet';
import {OriginalLanguagesSheet} from '@components/reading/OriginalLanguagesSheet';
import {AlsoInVersionsPanel} from '@components/reading/AlsoInVersionsPanel';
import {orderAlsoVersions} from '@/lib/home/alsoInVersions';
import {AddToCollectionSheet} from '@/features/collections/AddToCollectionSheet';
import {favoriteVerseId} from '@/features/collections/collections';
import {truncateVerse} from '@/features/collections/collectionCard';
import {ConfirmDialog} from '@components/ui/ConfirmDialog';
import {
  spotlightOpacity,
  focusVerseOpacity,
  focusedVerseFromOffsets,
  focusTargetVerse,
} from '@/lib/reader/spotlight';
import {
  resolveChapterSwipe,
  chapterSwipeEdgeInset,
} from '@/lib/reader/chapterSwipeGesture';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {runOnJS} from 'react-native-reanimated';
import {
  useReaderPreferences,
  READER_MARGIN_PADDING,
} from '@context/ReaderPreferencesContext';
import {
  resolveFontFamily,
  resolveFontFamilyBold,
} from '@components/reading/ReaderPreferencesSheet';
import {getBookTheme} from '@/constants/bookThemes';
import {
  getVerseOriginal,
  findWordByStrongs,
  pickGloss,
  glossLanguage,
} from '@/features/study/originals';
// Audio Bible Feature
import {
  useAudioPlayer,
  AudioVerse,
  getLastPosition,
  toAudioVerses,
  bibleVersesFromAudio,
  chapterLocationFromVerse,
  sameChapterLocation,
  shouldReaderFollowAudio,
  shouldResyncAudioToVersion,
  resolveImmersiveOpen,
  KaraokeText,
  type ChapterLocation,
  type ImmersiveOpenState,
} from '@/features/audio';
import {verseIndexForNumber} from '@/features/audio/lib/coldStartRestore';
import {relocatedVerse} from '@/features/audio/lib/verseRelocations';
import {usePlayerWindowOpen} from '@/features/audio/hooks/usePlayerWindowOpen';
import {localizedChapterReference} from '@lib/reading/verseReference';
import {usePremium} from '@context/PremiumContext';
import {ContextualHintBanner} from '@components/hints/ContextualHintBanner';
import {useContextualHint} from '@hooks/useContextualHint';
// Navigation
// import {
//   AnimatedBottomNav,
//   useScrollDirection,
// } from '../../../../src/components/navigation/AnimatedBottomNav';

import {
  spacing,
  borderRadius,
  fontSize as fontSizes,
  staticColors,
} from '@/styles/designTokens';
import {isReaderThemeDark, resolveReaderTheme} from '@/styles/readerThemes';
import {centeredMaxWidth, READER_MAX_WIDTH} from '@/styles/responsive';
import {
  resolveSecondaryVersion,
  secondaryVersionChoices,
  swapVersions,
} from '@lib/reading/secondaryVersion';
import {useReaderDualPrefs} from '@hooks/useReaderDualPrefs';
import {
  formatVerseList,
  buildPassageReference,
} from '@lib/reading/passageReference';
import {hitSlopToMinTarget} from '@lib/a11y/touchTarget';
import {parseHexColor} from '@lib/a11y/contrast';
import {
  firstReadableInk,
  readableAccentInk,
  tintOver,
} from '@/styles/readableInk';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useWindowDimensions} from 'react-native';

// The chapter nav row is ~40dp tall; expand its tap target to the 48dp minimum.
const NAV_HIT_SLOP = hitSlopToMinTarget(40);
// Dual-mode companion/layout chips are only ~24dp tall (S74 hit-target audit).
const DUAL_CHIP_HIT_SLOP = hitSlopToMinTarget(24);
// Fallback verse-row height for the selection-bar auto-scroll math, used only
// when a neighboring verse's own measured offset isn't available to derive
// the real height from (verse-selection-bar-blocking fix).
const DEFAULT_VERSE_ROW_HEIGHT_ESTIMATE = 60;
// Retry cadence while waiting for the selection bar's FIRST `onLayout` (it
// hasn't rendered/measured yet the very first time a verse is selected in a
// chapter) — mirrors the existing deep-link arrival-scroll retry shape below.
const SELECTION_BAR_SCROLL_RETRY_MS = 80;
const SELECTION_BAR_SCROLL_MAX_ATTEMPTS = 10;
// R8 (S237c) — a backstop on the chapter load's reads again (see the load
// effect): each one needs a write that settled during the read before, so it
// is never reached by taps; it turns a bug in that count into extra reads,
// not a read loop.
const HIGHLIGHT_LOAD_READS_GUARD = 50;
// Alpha (two hex digits appended to `primary`) of the selected row's tint and
// of the «you arrived here» row's tint — one source for the paint AND for the
// ground the row's inks are chosen against (R9-756 vecino).
const SELECTED_ROW_TINT = '26';
const ARRIVED_ROW_TINT = '1A';

/**
 * R9-773 — the solid ground of the row being read aloud: its `rgba()` tint
 * (`staticColors.goldTint08`, the `verseBeingRead` paint) laid over the
 * reading ground with its own alpha, rounded per channel. `ground` unchanged
 * if either colour cannot be parsed.
 */
function rgbaTintOver(rgba: string, ground: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(rgba);
  if (!m) return ground;
  try {
    const g = parseHexColor(ground);
    const a = Number(m[4]);
    const mix = (x: string, y: number) =>
      Math.round(Number(x) * a + y * (1 - a))
        .toString(16)
        .padStart(2, '0');
    return `#${mix(m[1], g.r)}${mix(m[2], g.g)}${mix(m[3], g.b)}`;
  } catch {
    return ground;
  }
}

/**
 * R9-771 — whether a playing LIST is the chapter on screen whole (a plan day
 * of one reading), so the version re-sync may replace it with the chapter in
 * the new version: every verse in `location`, in ascending order, and as many
 * as the chapter has in the list's OWN version (`sourceCount`). R9-783: the
 * new version's numbering cannot tell (WEB has no Hechos 8:37, BSB neither
 * Marcos 9:44 nor 9:46; Romanos 14 ends at 23 in RVR1960 and at 26 in WEB),
 * and any tolerance took Juan 3:1-33 or Juan 3 without 3:10 and 3:20 for the
 * chapter.
 */
function isWholeChapterList(
  list: readonly {book: string; chapter: number; verse: number}[],
  location: ChapterLocation | null,
  sourceCount: number | undefined,
): boolean {
  if (!location || sourceCount === undefined) return false;
  return (
    list.length === sourceCount &&
    list.every(
      (v, i) =>
        sameChapterLocation(chapterLocationFromVerse(v), location) &&
        (i === 0 || v.verse > list[i - 1].verse),
    )
  );
}

/**
 * R9-772 — where THIS version places a verse number missing from `verses` (a
 * chapter as this version numbers it), when it is a relocated verse: the
 * doxology of Romans is 16:25-27 in RVR1960 and 14:24-26 in WEB, so the
 * verse-number lookup of R9-746 alone falls on the chapter's last verse.
 * Null when the number is here, unknown, or not relocated.
 */
function missingRelocatedVerse(
  bookId: number | undefined,
  chapter: number,
  verseNumber: number | null | undefined,
  verses: readonly {verse: number}[],
): {chapter: number; verse: number} | null {
  if (bookId === undefined || typeof verseNumber !== 'number') return null;
  if (verses.some(v => v.verse === verseNumber)) return null;
  return relocatedVerse(bookId, chapter, verseNumber);
}

/**
 * R9-772 — the engine speaks, in ANOTHER chapter, a relocated verse that
 * `location` holds in the other numbering: after RVR1960 16:25 → WEB the
 * engine is on WEB Romans 14:24, which is the reader's Romanos 16:25. The
 * verse in `location`, or null.
 */
function relocatedIntoChapter(
  location: ChapterLocation | null,
  spoken: {book: string; chapter: number; verse: number} | undefined,
): {chapter: number; verse: number} | null {
  const from = chapterLocationFromVerse(spoken);
  if (!location || !spoken || !from || from.bookId !== location.bookId) {
    return null;
  }
  const moved = relocatedVerse(from.bookId, from.chapter, spoken.verse);
  return moved && moved.chapter === location.chapter ? moved : null;
}

/**
 * Load `moved.chapter` in `versionId` as audio verses, with the index of
 * `moved.verse` there. Null if the chapter fails to load or lacks the verse
 * (a pack without the doxology): the caller keeps its same-chapter result.
 */
async function loadRelocatedAudio(
  bookId: number,
  moved: {chapter: number; verse: number},
  versionId: string,
): Promise<{verses: AudioVerse[]; index: number} | null> {
  try {
    const other = toAudioVerses(
      await bibleDB.getChapter(bookId, moved.chapter, versionId),
    );
    const index = other.findIndex(v => v.verse === moved.verse);
    return index >= 0 ? {verses: other, index} : null;
  } catch {
    return null;
  }
}

export default function VerseReadingScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {colors, isDark} = useTheme();
  const {selectedVersion, setVersion, availableVersions} = useBibleVersion();
  const {t, language} = useLanguage();
  const toast = useToast();
  // Contextual hint (T: onboarding-contextual-hints) — Focus mode already
  // has an "explain on long-press" affordance (explainFocusMode below),
  // which only helps someone who already knows to long-press it. This
  // callout surfaces the same explanation proactively, once.
  const focusModeHint = useContextualHint('readerFocusMode');
  const {achievementService, highlightService, notifyAchievements} =
    useServices();
  const {favorites, addFavorite, removeFavorite} = useFavorites();
  const {markChapterRead, getPlanDuration} = useReadingPlanProgress();
  // Audio Bible
  const {
    loadChapter: loadAudioChapter,
    play,
    pause,
    goToVerse,
    state: audioState,
    isVisible: isAudioVisible,
    verses: audioEngineVerses,
    queueInfo: audioQueueInfo,
    readerFollowsAudio,
  } = useAudioPlayer();
  const {isPremium} = usePremium();
  const {
    book,
    chapter,
    verse: highlightVerse,
    audioResume,
    strongs: arrivalStrongs,
  } = useLocalSearchParams<{
    book: string;
    chapter: string;
    verse?: string;
    audioResume?: string;
    strongs?: string;
  }>();

  const bookInfo = getBookByName(book);
  const chapterNum = parseInt(chapter);
  // Canonical, language-agnostic book identity for keying user data
  // (favorites / highlights / notes). The route `book` param can be Spanish
  // ("Génesis", from the book grid) or English ("Genesis", from a deep-link),
  // and the DB verse rows use the reading version's language — so all of these
  // must collapse to one key or a favorite/highlight silently fails to match
  // (Sprint 58 bug). See canonicalBookName.
  const canonicalBook = canonicalBookName(book);
  // S236 (D20) — the chapter whose highlights `verseHighlights` holds now,
  // kept fresh during render (the `selectedVersesRef` idiom). This screen
  // stays mounted across `router.replace`, so a highlight write that resolves
  // after a chapter change checks it before touching the paint.
  const highlightChapterRef = useRef(`${canonicalBook}:${chapterNum}`);
  highlightChapterRef.current = `${canonicalBook}:${chapterNum}`;
  // R8 (S237c) — how many highlight writes of each chapter (`libro:capítulo`)
  // have settled, saved or not. The chapter's load compares it before and
  // after its read (see the load effect).
  const highlightWritesRef = useRef(new Map<string, number>());
  // D30-1 (S237d) — what those writes SAVED, by chapter and verse: the count
  // the write brought its chapter to (`write`) and the colour it left on the
  // verse (null: none). Set in the same step that bumps the count; a write
  // that rejects bumps it and leaves nothing here. Only the last write of
  // each verse, and emptied when a load begins (no load needs a write
  // counted before it began): it is never more than the verses written
  // since the last load. See the load effect.
  const highlightTrailRef = useRef(
    new Map<string, Map<number, {write: number; color: string | null}>>(),
  );
  const bookTheme = getBookTheme(bookInfo?.name || '');
  // Display name follows the READING VERSION's language (RVR1960 → "Juan",
  // WEB/KJV → "John"), not the app UI language, so the reader title, the share
  // reference, the verse-image and the cross-reference / original-languages
  // sheets all match the verse text on screen — completing the version-aware
  // book names already used in Study mode / the cross-references sheet /
  // reference-chain (user feedback). Safe for the sheets that take this as their
  // source book: getMergedCrossReferences / getVerseOriginal resolve it via
  // getBookByName (both languages), and favorites/highlights key off
  // canonicalBook, not this display name.
  const bookNameLang: 'es' | 'en' =
    selectedVersion.language === 'es' ? 'es' : 'en';
  const localizedBookName = bookInfo
    ? bookNameLang === 'en'
      ? bookInfo.nameEn
      : bookInfo.name
    : '';
  // Navigation is continuous across books: only Genesis 1 has no previous
  // chapter and only the final chapter of Revelation has no next chapter.
  const canGoPrev = bookInfo
    ? chapterNum > 1 || !!getBookById(bookInfo.id - 1)
    : false;
  const canGoNext = bookInfo
    ? chapterNum < bookInfo.chapters || !!getBookById(bookInfo.id + 1)
    : false;

  const [verses, setVerses] = useState<BibleVerse[]>([]);
  // The version the on-screen `verses` were actually fetched with. Lags
  // `selectedVersion.id` during a mid-listen version switch (the new text loads
  // async), so the audio re-sync below only fires once the displayed text truly
  // matches the freshly-selected version — never against the stale prior text.
  const [versesVersionId, setVersesVersionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const {preferences: readerPrefs} = useReaderPreferences();
  const fontSize = readerPrefs.fontSize;
  const readerFontFamily = useMemo(
    () => resolveFontFamily(readerPrefs.fontFamily),
    [readerPrefs.fontFamily],
  );
  // Bold-weight family for the verse number: the bundled faces are static, so
  // fontWeight:'700' alone wouldn't bold them (Sprint 82) — switch the family.
  const readerFontFamilyBold = useMemo(
    () => resolveFontFamilyBold(readerPrefs.fontFamily),
    [readerPrefs.fontFamily],
  );
  const readerPaddingHorizontal = READER_MARGIN_PADDING[readerPrefs.margin];
  const [readerPrefsVisible, setReaderPrefsVisible] = useState(false);
  const [selectedVerseForNote, setSelectedVerseForNote] = useState<
    (BibleVerse & {verseEnd?: number | null; verseNums?: number[]}) | null
  >(null);
  const [selectedVerses, setSelectedVerses] = useState<Set<number>>(new Set());
  // Ref mirror of `selectedVerses`, kept fresh during render (same idiom as
  // `updateChapterProgressRef` below) so the deferred auto-scroll retry can
  // check "is this verse still selected?" without capturing a stale closure
  // over a state snapshot from the render that scheduled it.
  const selectedVersesRef = useRef<Set<number>>(selectedVerses);
  selectedVersesRef.current = selectedVerses;
  // Real measured height of the floating selection action bar (verse-
  // selection-bar-blocking fix). The bar has no fixed height — it grows to
  // fit the base action grid plus, optionally, the highlight-color picker or
  // the overflow row — so a flat fudge factor for scroll padding always
  // under- or over-shoots. `onLayout` re-fires whenever Yoga recomputes the
  // bar's frame, including height-only changes from its content growing or
  // shrinking, so this stays in sync as those panels toggle open/closed.
  const [selectionBarHeight, setSelectionBarHeight] = useState(0);
  // Mirrors `selectionBarHeight` for synchronous reads from the deferred
  // auto-scroll below — state set inside an event handler isn't visible
  // until the next render, but the very first verse selected in a chapter
  // needs the bar's height before it has ever rendered once (bar height is
  // still 0 at that instant). The ref lets the deferred retry loop poll for
  // the real value once `onLayout` has actually fired.
  const selectionBarHeightRef = useRef(0);
  const [noteModalVisible, setNoteModalVisible] = useState(false);
  // R9-867 (notas), R9-868, R9-876 — the note write running (a save or a
  // delete, its own token) holds the note sheet until it ends or the sheet
  // closes; the state draws the hold, the ref answers a tap of the same frame.
  const noteWriteRef = useRef<object | null>(null);
  const [noteWriting, setNoteWriting] = useState<'save' | 'delete' | null>(
    null,
  );
  // R9-890 — the new notes being added right now, by their verse's id: a
  // promise that settles once that save is over (see `saveNote`).
  const newNoteAddRef = useRef(new Map<string, Promise<void>>());
  const [imageModalVisible, setImageModalVisible] = useState(false);
  const [crossRefsVisible, setCrossRefsVisible] = useState(false);
  const [crossRefsVerse, setCrossRefsVerse] = useState<number | null>(null);
  const [originalsVisible, setOriginalsVisible] = useState(false);
  const [originalsVerse, setOriginalsVerse] = useState<number | null>(null);
  // "Add to collection" target (Sprint 68): the canonical verseId of the verse
  // whose collections the AddToCollectionSheet is editing. We track the verseId
  // (deterministic) rather than the random favorite id so the sheet opens
  // robustly the moment the favorite exists in the live store (it may be
  // created on demand when the verse wasn't a favorite yet).
  const [collectionVerseId, setCollectionVerseId] = useState<string | null>(
    null,
  );
  // The live favorite id for the verse being added to a collection — resolved
  // from the store by verseId, so it appears as soon as the favorite exists
  // (whether it pre-existed or was just created on demand). null keeps the
  // sheet closed.
  const collectionFavoriteId = useMemo(
    () =>
      collectionVerseId
        ? (favorites.find(f => f.verseId === collectionVerseId)?.id ?? null)
        : null,
    [collectionVerseId, favorites],
  );
  // R9-889 — once the sheet was shown, its favorite leaving the list (a
  // delete that landed while it was open: the heart's slow-disk wait,
  // another screen, another device) hid it but kept `collectionVerseId`:
  // when the verse became a favorite again, the sheet opened by itself.
  // Clear the target then. Only after it was shown for that verse: before,
  // the favorite may still be on its way (created on demand). Adjusted
  // while rendering, as R9-875 does in the Favorites tab.
  const [collectionShownFor, setCollectionShownFor] = useState<string | null>(
    null,
  );
  if (collectionVerseId === null) {
    if (collectionShownFor !== null) setCollectionShownFor(null);
  } else if (collectionFavoriteId !== null) {
    if (collectionShownFor !== collectionVerseId) {
      setCollectionShownFor(collectionVerseId);
    }
  } else if (collectionShownFor === collectionVerseId) {
    setCollectionVerseId(null);
    setCollectionShownFor(null);
  }
  // Selection-toolbar overflow ("Más"): study-mode actions that don't
  // need to live in the top-level 4×2 grid.
  const [showOverflow, setShowOverflow] = useState(false);
  // "Ver también en…" (Sprint 78): swaps the selection actions for the
  // first selected verse peeked in another translation (S77 card idiom).
  const [showAlsoPanel, setShowAlsoPanel] = useState(false);
  const [noteText, setNoteText] = useState('');
  // The stored note the sheet opened on (null for a new one): its text is the
  // baseline the sheet compares the draft with before discarding, and its id
  // is what the sheet's delete removes (R9-57).
  const [editingNote, setEditingNote] = useState<Note | null>(null);
  // R9-901 — the note sheet as it is now: a save that lands reads it to bring
  // a sheet opened again, still untouched, up to what it saved. Written
  // where the state is set (`noteSheetNow`), not during render (revL2,
  // S215): the sheet's read and the save could both answer before a render,
  // and a key typed could be missed until the next one.
  const noteSheetNowRef = useRef<{
    visible: boolean;
    verse: typeof selectedVerseForNote;
    text: string;
    editing: Note | null;
  }>({visible: false, verse: null, text: '', editing: null});
  const noteSheetNow = (next: Partial<typeof noteSheetNowRef.current>) => {
    noteSheetNowRef.current = {...noteSheetNowRef.current, ...next};
  };
  // The note sheet's header names the book of the verse the note is on, in
  // the reading version's language (same rule as `localizedBookName`).
  const noteBookInfo = selectedVerseForNote
    ? getBookByName(selectedVerseForNote.book)
    : null;
  const noteBookName = noteBookInfo
    ? bookNameLang === 'en'
      ? noteBookInfo.nameEn
      : noteBookInfo.name
    : '';
  const [favoritedVerses, setFavoritedVerses] = useState<Set<number>>(
    new Set(),
  );
  const [immersiveModeActive, setImmersiveModeActive] = useState(false);
  // Snapshot of what ImmersiveReader should open with (#7), taken ONCE at the
  // moment it opens — NOT recomputed every render. `ImmersiveReader` re-keys
  // its internal chapter off its `verses` prop's REFERENCE (its own re-sync
  // effect, `[propVerses]`); recomputing `resolveImmersiveOpen` inline on every
  // render would hand it a fresh array each time audio advances a verse,
  // repeatedly retriggering that effect and stomping the cross-chapter-follow
  // latch it owns internally. `null` while closed (Modal doesn't render its
  // child then, so it's never read).
  const [immersiveOpen, setImmersiveOpen] = useState<ImmersiveOpenState | null>(
    null,
  );
  // Verse highlights: map of verse number -> highlight color (hex).
  const [verseHighlights, setVerseHighlights] = useState<Map<number, string>>(
    new Map(),
  );
  const [showHighlightPicker, setShowHighlightPicker] = useState(false);
  // R9-562 — the confirm the picker's ✕ opens when a selected highlight
  // carries a note or a category (its message), or null.
  const [highlightRemovalConfirm, setHighlightRemovalConfirm] = useState<
    string | null
  >(null);
  // R9-960 — what the ✕ that opened that confirm acted on: its chapter and
  // the selection of its tap (the same snapshot its reads named), so
  // «Eliminar» removes that and not the selection there is when it is
  // pressed. Set in the same step that opens the confirm; cleared on every
  // way out of it (`closeHighlightRemovalConfirm`): «Eliminar», «Cancelar»,
  // back (`onRequestClose` is `onCancel`) and a chapter change.
  const removalTargetRef = useRef<{
    key: string;
    selection: Set<number>;
  } | null>(null);
  const closeHighlightRemovalConfirm = () => {
    removalTargetRef.current = null;
    setHighlightRemovalConfirm(null);
  };
  // R9-658 — the favorite the heart would remove with a note or collections,
  // waiting on its confirm, or null.
  const [favoriteRemoval, setFavoriteRemoval] = useState<{
    id: string;
    message: string;
  } | null>(null);
  // Side-by-side mode: pairs each verse with its counterpart from a SECOND
  // translation so users can study two at once without leaving the reader.
  // The user's chosen companion translation (persisted). With three versions
  // (RVR1960 / KJV / WEB) the companion is no longer "the other one" — it's a
  // real choice; null means "not chosen yet → first available" (Sprint 66).
  // The dual layout (Sprint 67) and Focus mode (Sprint 70) persist too. R9-30
  // — the hook re-reads all four when a backup is restored.
  const {
    sideBySide,
    preferredSecondaryId,
    dualLayout,
    focusMode,
    toggleSideBySide: flipSideBySide,
    chooseSecondary,
    toggleLayout,
    toggleFocusMode: flipFocusMode,
  } = useReaderDualPrefs();
  const [secondaryVerses, setSecondaryVerses] = useState<BibleVerse[]>([]);
  // The companion to actually render: the preference when it's a real,
  // non-primary version, else the first available one (pure + tested).
  const secondaryVersion = useMemo(
    () =>
      resolveSecondaryVersion(
        selectedVersion.id,
        preferredSecondaryId,
        availableVersions,
      ),
    [selectedVersion.id, preferredSecondaryId, availableVersions],
  );
  // The companion candidates (everything but the version being read) — the
  // chips shown in the dual-mode picker. Installed-only, so an un-downloaded
  // version is never offered.
  const secondaryChoices = useMemo(
    () => secondaryVersionChoices(selectedVersion.id, availableVersions),
    [selectedVersion.id, availableVersions],
  );
  // "Ver también" chips (Sprint 78): every other INSTALLED version, cross-
  // language first — the same policy as the Home daily verse (S77).
  const alsoAlternates = useMemo(
    () => orderAlsoVersions(selectedVersion, availableVersions),
    [selectedVersion, availableVersions],
  );
  // The verse the also-panel (and compare/cross-refs/collections) acts on.
  const firstSelectedVerse = useMemo(
    () => (selectedVerses.size > 0 ? Math.min(...selectedVerses) : null),
    [selectedVerses],
  );
  // Is the selected verse part of the Hilo profético (a messianic prophecy or
  // its fulfillment)? If so, the selection overflow offers a jump to it.
  const propheciesMatch = useMemo(
    () =>
      firstSelectedVerse != null && bookInfo
        ? findProphecyForVerseKey(
            `${bookInfo.nameEn}/${chapterNum}/${firstSelectedVerse}`,
          )
        : null,
    [firstSelectedVerse, bookInfo, chapterNum],
  );
  // `dualLayout` (from `useReaderDualPrefs` above): the companion stacked
  // under each verse (default) or two equal-weight columns (Sprint 67).

  // Dedicated Focus mode (Sprint 70): a toolbar toggle that spotlights the verse
  // centered in the viewport (dimming the rest) for distraction-free reading.
  // `focusMode` comes from `useReaderDualPrefs`; reuses the pure spotlight
  // model. `focusedVerse` follows scroll.
  const [focusedVerse, setFocusedVerse] = useState<number | null>(null);
  // The verse the reader arrived at via navigation (search, cross-reference,
  // "highlightVerse"), temporarily outranking BOTH the audio-spoken verse and
  // the scroll-centered one in Focus mode — otherwise an already-playing audio
  // verse always won and the verse the user just navigated to never got the
  // spotlight (#15). Clears on the next genuine user scroll or the next time
  // the audio engine's verse advances (see the effects below).
  const [arrivalFocusVerse, setArrivalFocusVerse] = useState<number | null>(
    null,
  );
  // Honors the OS/app "reduce motion" setting for the arrival pulse below —
  // when on, the target verse keeps its existing static highlight tint (see
  // `isHighlighted` in the render loop) but skips the animated flash.
  const reduceMotion = useReducedMotion();
  // Brief "you arrived here" flash (make-the-app-feel-alive backlog item):
  // a soft tint pulse layered OVER the existing static `isHighlighted`
  // background, fading in then out once when the reader lands on a verse
  // via a PROGRAMMATIC jump (search, cross-reference, "Seguir el hilo",
  // deep link) — see the trigger next to the arrival `scrollTo` call in
  // `loadChapter` below. One shared value is enough: only one verse can be
  // `isHighlighted` at a time. Does not touch scroll position math at all
  // (`lastScrollYRef`/`verseOffsetsRef`) — purely a visual layer on top.
  const arrivalPulseAnim = useRef(new Animated.Value(0)).current;
  // Original-word chip (Ficha #13): arriving from word-study's "first/last
  // appearance" (or any occurrence row) with `?strongs=` tells the user
  // WHICH original word to look for, since RVR1960 carries no word-for-word
  // alignment to Greek/Hebrew — resolved from the arrival verse's own
  // interlinear row, never fabricated. `null` fields = nothing to show.
  const [originalWordChip, setOriginalWordChip] = useState<{
    verse: number;
    word: string;
    gloss: string | null;
  } | null>(null);
  const [originalWordChipDismissed, setOriginalWordChipDismissed] =
    useState(false);
  // Whether the small "globito" bubble is currently expanded (toggled by
  // tapping the marker beside the verse number). The marker itself doesn't
  // claim to sit on a specific word — there's no character-alignment data
  // between the original language and the rendered translation, so a
  // per-word marker would be a guess dressed up as precision.
  const [originalWordPopoverOpen, setOriginalWordPopoverOpen] = useState(false);

  // Y offset of each verse row within the ScrollView, for audio auto-scroll
  // (Sprint 70 also reads them to find the centered verse for Focus mode).
  const verseOffsetsRef = useRef<Map<number, number>>(new Map());
  // Latest scroll Y, so toggling Focus mode ON can spotlight immediately.
  const lastScrollYRef = useRef(0);
  const {width: windowWidth} = useWindowDimensions();
  const navSideWidth = Math.min(windowWidth * 0.32, 140);

  // Distance from the SCREEN'S bottom edge (== `container`'s bottom edge —
  // both `container` and `versesContainer`/the ScrollView are `flex: 1` with
  // no bottom sibling other than the absolutely-positioned bar itself, so the
  // ScrollView's own bottom edge coincides with it) to the selection bar's
  // BOTTOM edge. Single source of truth for both the bar's own `bottom`
  // position (style below) and the auto-scroll math (verse-selection-bar-
  // blocking fix) so the two can never drift apart.
  const selectionBarBottomOffset =
    insets.bottom +
    (Platform.OS === 'ios' ? 88 : 68) +
    (isAudioVisible ? 92 : 12);

  const {setBottomOffset} = useAudioPlayer();

  // El reproductor de audio conserva su posición; la barra de selección de
  // versículos se dibuja por encima de él (ver estilo `selectionBar`), así
  // que no hace falta desplazar el player.
  useEffect(() => {
    setBottomOffset(0);
    return () => setBottomOffset(0);
  }, [setBottomOffset]);

  function toggleSideBySide() {
    haptics.tap();
    flipSideBySide();
    // The companion chapter is fetched by the effect below, which reacts to
    // sideBySide / the chosen secondary version / the chapter.
  }

  // Focus mode (Sprint 70) turning ON spotlights the centered verse
  // immediately (computed from the last known scroll position); turning it OFF
  // clears the focused verse so every row returns to full opacity. An effect,
  // not the toggle, so a value a restored backup brings (R9-30) takes the
  // same path as a tap.
  useEffect(() => {
    if (focusMode) {
      const offsets = Array.from(verseOffsetsRef.current, ([verse, y]) => ({
        verse,
        y,
      }));
      setFocusedVerse(
        focusedVerseFromOffsets(
          offsets,
          lastScrollYRef.current,
          viewportHeightRef.current,
        ),
      );
    } else {
      setFocusedVerse(null);
    }
  }, [focusMode]);

  function toggleFocusMode() {
    // Tap toggles quietly (Sprint 82) — the per-tap caption was noisy;
    // long-press (explainFocusMode) describes it instead. Persisted.
    haptics.tap();
    flipFocusMode();
  }

  // Long-press on Focus = a tooltip describing what it does in its CURRENT
  // state, without toggling it (Sprint 82).
  function explainFocusMode() {
    haptics.tap();
    toast.info(
      focusMode ? t.verse.focusModeOnToast : t.verse.focusModeOffToast,
    );
  }

  // Switch which translation is shown alongside the one being read, and
  // remember it. The fetch effect below reloads the companion chapter.
  function changeSecondaryVersion(versionId: string) {
    haptics.tap();
    chooseSecondary(versionId);
  }

  // Swap primary ↔ companion without a trip to Settings. The "primary" is the
  // app-wide reading version (setVersion persists @bible_version), so swapping
  // flips the whole app's version and pins the previous primary as the
  // companion — the honest meaning of "primary" (Sprint 67).
  function swapPrimaryAndSecondary() {
    if (!secondaryVersion) return;
    haptics.tap();
    const swapped = swapVersions(selectedVersion.id, secondaryVersion.id);
    chooseSecondary(swapped.secondaryId);
    // setVersion is async + persists @bible_version; the primary/companion
    // chapter effects react to the new selectedVersion.id / secondary id.
    void setVersion(swapped.primaryId);
  }

  // Toggle the dual layout (companion stacked vs equal-weight columns) + persist.
  function changeDualLayout() {
    haptics.tap();
    toggleLayout();
  }

  // (Re)fetch the companion chapter whenever dual mode, the chosen secondary
  // version, or the chapter changes; clear it when dual mode is off. This is
  // the single source of the side-by-side text (previously duplicated inline
  // in the toggle and in loadChapter).
  useEffect(() => {
    if (!sideBySide || !secondaryVersion || !bookInfo) {
      setSecondaryVerses([]);
      return;
    }
    let active = true;
    (async () => {
      try {
        const secondary = await bibleDB.getChapter(
          bookInfo.id,
          chapterNum,
          secondaryVersion.id,
        );
        if (active) setSecondaryVerses(secondary);
      } catch (error) {
        logger.error('Side-by-side fetch failed', error as Error, {
          component: 'VerseReadingScreen',
          action: 'secondaryFetch',
        });
        if (active) setSecondaryVerses([]);
      }
    })();
    return () => {
      active = false;
    };
    // bookInfo is derived from `book`, so `book` in the deps covers it.
  }, [sideBySide, secondaryVersion?.id, book, chapterNum]);

  // Reading-progress tracking: how far the reader scrolled through the
  // chapter, persisted on chapter change / unmount so the chapter grid
  // can show real "read" indicators.
  const {progress, updateChapterProgress} = useReadingProgress();
  // Keep the latest updateChapterProgress so the unmount persist below
  // never writes through a stale closure.
  const updateChapterProgressRef = useRef(updateChapterProgress);
  updateChapterProgressRef.current = updateChapterProgress;
  // Books already reconciled in THIS screen session — guards the completion
  // sync from re-running on every scroll tick once a book is finished.
  const syncedBooksRef = useRef<Set<string>>(new Set());

  const maxScrollPctRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const lastPersistedPctRef = useRef(0);

  // Effective read-progress %: furthest scroll depth, or 100 when the whole
  // chapter fits the viewport (there is nothing to scroll).
  const computeChapterProgress = () => {
    let pct = maxScrollPctRef.current;
    if (
      pct < 100 &&
      viewportHeightRef.current > 0 &&
      contentHeightRef.current > 0 &&
      contentHeightRef.current <= viewportHeightRef.current
    ) {
      pct = 100;
    }
    return pct;
  };

  // Persist progress once it advances. Called when a scroll gesture settles
  // (and as a backstop on chapter change / unmount) so the chapter grid
  // reflects what was actually read even if the app is killed mid-session.
  const persistChapterProgress = () => {
    const pct = computeChapterProgress();
    if (pct > lastPersistedPctRef.current && bookInfo?.name) {
      lastPersistedPctRef.current = pct;
      updateChapterProgressRef.current(bookInfo.name, String(chapterNum), pct);
    }
  };

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const {contentOffset, layoutMeasurement, contentSize} = e.nativeEvent;
    lastScrollYRef.current = contentOffset.y;
    if (contentSize.height <= 0) {
      return;
    }
    const pct = Math.min(
      100,
      Math.round(
        ((contentOffset.y + layoutMeasurement.height) / contentSize.height) *
          100,
      ),
    );
    if (pct > maxScrollPctRef.current) {
      maxScrollPctRef.current = pct;
    }

    // Focus mode (Sprint 70): spotlight the verse crossing the viewport center,
    // following the scroll. Only re-render when the centered verse changes.
    if (focusMode) {
      const offsets = Array.from(verseOffsetsRef.current, ([verse, y]) => ({
        verse,
        y,
      }));
      const next = focusedVerseFromOffsets(
        offsets,
        contentOffset.y,
        layoutMeasurement.height,
      );
      if (next !== focusedVerse) {
        setFocusedVerse(next);
      }
    }
  };

  // Reset trackers for each new chapter; the cleanup is a final backstop in
  // case the chapter was left without a scroll gesture settling.
  useEffect(() => {
    maxScrollPctRef.current = 0;
    contentHeightRef.current = 0;
    lastPersistedPctRef.current = 0;
    return () => {
      const pct = computeChapterProgress();
      if (pct > lastPersistedPctRef.current && bookInfo?.name) {
        updateChapterProgressRef.current(
          bookInfo.name,
          String(chapterNum),
          pct,
        );
      }
    };
  }, [book, chapterNum, bookInfo?.name]);

  // The reader follows its own reading theme (paper/sepia/night) layered
  // over the app theme; 'system' (default) falls through to the live app
  // colors so an existing user sees no change. `themedColors` also carries
  // the reader-specific `audioHighlight` (verse being read aloud) and
  // `onHighlight` (text over a user highlight swatch) extras.
  const themedColors = resolveReaderTheme(colors, readerPrefs.theme, isDark);
  const effectiveColors = {
    ...themedColors,
    favorite: themedColors.primary,
    verseHighlight: themedColors.primaryLight || 'rgba(74, 144, 226, 0.15)',
    warning: colors.warning,
  };
  // R9-756 — the accent ink of an idle verse number and of a reference link
  // (no highlight underneath): the first of `primary`, `primaryDark`, `text`
  // that reaches 4.5:1 on the reading ground. `primary` alone measured 3.30
  // (forest light), 3.56 (sunset light), 3.41 (paper); `primaryDark` alone
  // falls to 3.08 on dark themes. `text` always clears it.
  const accentInk = readableAccentInk(
    effectiveColors,
    effectiveColors.background,
  );
  // R9-755 — the speaker icon of the verse being read (no highlight
  // underneath) is what marks it: its text and number keep `text` (R9-728),
  // so it must reach 3:1 (WCAG 1.4.11) on the row. `audioHighlight` where it
  // does; else the accent ink. The legacy gold measured 2.00:1 on every
  // light app theme under «system».
  const readIconInk = firstReadableInk(
    [effectiveColors.audioHighlight],
    effectiveColors.background,
    accentInk,
    3,
  );
  // R9-756 vecino — the selected row (tint `primary` + SELECTED_ROW_TINT) and
  // the «you arrived here» row (+ ARRIVED_ROW_TINT, which wins when both, as
  // in the row's style) are not the reading ground: there `primary` measured
  // 3.86 (sepia), 4.05 (arena light), 4.49 (forest light, arrived) and the
  // selected text in `primaryDark` 2.53 (zafiro dark), 2.76 (celestial
  // dark). So each ink is chosen against the row's own ground: the accent ink
  // as above, and the selected text `primaryDark`, else `primary`, else
  // `text` (which clears 4.5:1 on both tints in every theme).
  const selectedRowGround = tintOver(
    effectiveColors.primary,
    SELECTED_ROW_TINT,
    effectiveColors.background,
  );
  const arrivedRowGround = tintOver(
    effectiveColors.primary,
    ARRIVED_ROW_TINT,
    effectiveColors.background,
  );
  const selectedAccentInk = readableAccentInk(
    effectiveColors,
    selectedRowGround,
  );
  const arrivedAccentInk = readableAccentInk(effectiveColors, arrivedRowGround);
  const selectedTextInk = firstReadableInk(
    [effectiveColors.primaryDark, effectiveColors.primary],
    selectedRowGround,
    effectiveColors.text,
  );
  const arrivedSelectedTextInk = firstReadableInk(
    [effectiveColors.primaryDark, effectiveColors.primary],
    arrivedRowGround,
    effectiveColors.text,
  );
  // R9-773 — the row being read wears `verseBeingRead`'s gold tint (it wins
  // over the selected and arrived tints): its accent ink is chosen on that
  // composed ground, not on the bare reading ground. `primary` measured
  // 4.4979 there in sepia (link and companion label); every other surface
  // keeps the ink it had.
  const beingReadRowGround = rgbaTintOver(
    staticColors.goldTint08,
    effectiveColors.background,
  );
  const beingReadAccentInk = readableAccentInk(
    effectiveColors,
    beingReadRowGround,
  );
  // R9-773 vecino — the stacked companion's text: `textSecondary`, else
  // `text`, on each tinted row's ground (same precedence as the row style).
  // On the selected row `textSecondary` measured 4.32 (sepia) and 4.42
  // (niebla); on the quiet row it keeps `textSecondary` as before.
  const companionTextInkOn = (ground: string) =>
    firstReadableInk(
      [effectiveColors.textSecondary],
      ground,
      effectiveColors.text,
    );
  const beingReadCompanionInk = companionTextInkOn(beingReadRowGround);
  const arrivedCompanionInk = companionTextInkOn(arrivedRowGround);
  const selectedCompanionInk = companionTextInkOn(selectedRowGround);

  // Whether the *reading* surface is dark. Drives the floating selection bar
  // so its `effectiveColors.text` stays legible when the reading theme
  // differs from the app theme (e.g. a Night reading theme on a light app).
  // Derived from the palette, not a list of names (R9-41).
  const readerIsDark = isReaderThemeDark(readerPrefs.theme, isDark);

  const scrollViewRef = useRef<ScrollView>(null);
  const startTimeRef = useRef<number>(Date.now());
  // Each loadChapter() takes a number; only the latest touches the screen
  // (R9-918: rows, progress, spinner, error; R9-920: the arrival scroll).
  // It also guards the original-word chip fetch below against a fast
  // chapter-nav: without it, a slow-resolving lookup from a PREVIOUS chapter
  // can land after the next loadChapter() already reset the chip, showing
  // "this word means X" on a verse where it doesn't apply.
  const loadIdRef = useRef(0);
  // The chapter (`book/chapter`) this screen last wrote to `reading_progress`.
  const progressWrittenForRef = useRef<string | null>(null);
  // R9-928 — the latest arrival scroll; an older one's retries stop.
  const arrivalScrollRef = useRef(0);
  // R9-929 — the reader dragged away from this route's arrival verse. A
  // reload of the same route (a version change) then leaves the arrival
  // alone; a new route (book, chapter or `?verse`) clears it.
  const arrivalDismissedRef = useRef(false);
  // S225e — this route's params object: a new one with the same values is
  // the same link pushed (or navigated to) again.
  const routeParams = useContext(LocalRouteParamsContext);
  // R9-928 — the route the arrival effect below last saw. R9-930: a chapter
  // load reads its arrival (`?verse`, `?strongs`) here when it lands, not from
  // the render that started it, so a `?verse` pushed meanwhile wins.
  const arrivalRouteRef = useRef<{
    book: string;
    chapter: string;
    verse: string | undefined;
    strongs: string | undefined;
  } | null>(null);

  useEffect(() => {
    loadChapter();
    // A verse selection belongs to the chapter it was made in — drop it when
    // the chapter changes so stale verse numbers don't re-highlight here.
    setSelectedVerses(new Set());
    setShowHighlightPicker(false);
    // R9-960 — the ✕'s confirm names verses of the chapter it was opened in.
    removalTargetRef.current = null;
    setHighlightRemovalConfirm(null);
    // Cross-refs/originals sheets capture their source verse once when
    // opened (sourceVerse) but are rendered with a LIVE sourceChapter/book.
    // If the chapter changes underneath an open sheet — via audio
    // auto-advance (readerFollowsAudio) OR manual Anterior/Siguiente/swipe
    // navigation, all of which land here since they change `book`/`chapter`
    // — the captured verse becomes stale and can even point at the wrong
    // book. There's no sensible "right verse" to re-derive for the new
    // chapter, so just close the sheets rather than show stale data.
    setCrossRefsVisible(false);
    setOriginalsVisible(false);
  }, [book, chapter, selectedVersion.id]);

  // R9-928 — a new `?verse` in the chapter already open (a search result or
  // a link pushed from another tab) does what the arrival in loadChapter
  // does: jump to that verse and light it in Focus, without a reload. A new
  // book or chapter is left to loadChapter, so it jumps only once.
  useEffect(() => {
    const prev = arrivalRouteRef.current;
    const dismissed = arrivalDismissedRef.current;
    arrivalRouteRef.current = {
      book,
      chapter,
      verse: highlightVerse,
      strongs: arrivalStrongs,
    };
    arrivalDismissedRef.current = false;
    if (!prev || prev.book !== book || prev.chapter !== chapter) return;
    // S225e — the same `?verse` opened again (a new `routeParams`) after the
    // reader left it (R9-929) arrives again; while it is still there, no.
    if (prev.verse === highlightVerse && !(dismissed && highlightVerse)) {
      // S225e — only `?strongs` changed on the same `?verse`: the chip follows
      // it (reset as below), with no jump.
      const verseNum = parseInt(highlightVerse ?? '');
      if (prev.strongs === arrivalStrongs || Number.isNaN(verseNum)) return;
      setOriginalWordChip(null);
      setOriginalWordChipDismissed(false);
      setOriginalWordPopoverOpen(false);
      if (arrivalStrongs) {
        const loadId = loadIdRef.current;
        const route = arrivalRouteRef.current;
        showOriginalWordChip(
          verseNum,
          arrivalStrongs,
          () =>
            loadIdRef.current !== loadId || arrivalRouteRef.current !== route,
        );
      }
      return;
    }
    // R9-931 — `?verse` gone from the chapter open: Focus lets the arrival
    // verse go (as after a drag), with no jump or reload.
    if (!highlightVerse) {
      setArrivalFocusVerse(null);
      // S225e — and its original-word chip, as a load without `?verse` does.
      setOriginalWordChip(null);
      setOriginalWordChipDismissed(false);
      setOriginalWordPopoverOpen(false);
      return;
    }
    const verseNum = parseInt(highlightVerse);
    if (Number.isNaN(verseNum)) return;
    setArrivalFocusVerse(verseNum);
    const loadId = loadIdRef.current;
    // R9-932 — the original-word chip too (word-study's `?strongs=`), reset
    // as loadChapter resets it. A later chapter load or route drops it.
    setOriginalWordChip(null);
    setOriginalWordChipDismissed(false);
    setOriginalWordPopoverOpen(false);
    if (arrivalStrongs) {
      const route = arrivalRouteRef.current;
      showOriginalWordChip(
        verseNum,
        arrivalStrongs,
        () => loadIdRef.current !== loadId || arrivalRouteRef.current !== route,
      );
    }
    scrollToArrivalVerse(verseNum, () => loadIdRef.current !== loadId);
  }, [book, chapter, highlightVerse, arrivalStrongs, routeParams]);

  useEffect(() => {
    const currentChapterFavorites = favorites
      .filter(
        favorite =>
          canonicalBookName(favorite.book) === canonicalBook &&
          favorite.chapter === chapterNum,
      )
      .map(favorite => favorite.verse);
    setFavoritedVerses(new Set(currentChapterFavorites));
  }, [favorites, book, canonicalBook, chapterNum]);

  // The reading timer below reads its helpers through this ref instead of
  // listing them as deps: re-arming it re-counts the chapter (trackVersesRead
  // sums without dedup, R9-465) and re-reads it into any plan day it belongs
  // to, re-ticking a day the user unticked (R9-623). So it must re-arm only
  // when the CHAPTER changes — never because a context handed out a new
  // function or object (a toast, a language switch), and a reader left
  // mounted under another screen sees every such change.
  const trackingHelpersRef = useRef({
    markChapterRead,
    getPlanDuration,
    notifyAchievements,
    t,
    toast,
  });
  trackingHelpersRef.current = {
    markChapterRead,
    getPlanDuration,
    notifyAchievements,
    t,
    toast,
  };
  // D28 (E) — whether the reader is covered right now (written with each
  // render, from `readerCovered` below), and what the reading timer unlocked
  // while it was.
  const readerCoveredRef = useRef(false);
  const heldAchievementsRef = useRef<Parameters<typeof notifyAchievements>[0]>(
    [],
  );

  // ✨ Track reading progress after 5 seconds
  useEffect(() => {
    if (loading || verses.length === 0 || !achievementService) return;

    // Reset start time when chapter changes
    startTimeRef.current = Date.now();

    const trackingTimer = setTimeout(async () => {
      const {markChapterRead, getPlanDuration, notifyAchievements, t, toast} =
        trackingHelpersRef.current;
      try {
        const timeSpent = Math.floor(
          (Date.now() - startTimeRef.current) / 1000,
        ); // seconds

        logger.info('Tracking verse reading', {
          component: 'VerseReadingScreen',
          book,
          chapter: chapterNum,
          versesCount: verses.length,
          timeSpent,
        });

        // Track verses read — pass the canonical book so the read is also
        // accumulated in the per-book log (powers the REAL "most-read book").
        const newAchievements = await achievementService.trackVersesRead(
          verses.length,
          timeSpent,
          canonicalBook,
        );

        // Track chapter completed (deduplicated by book+chapter in the service)
        await achievementService.trackChapterCompleted(
          canonicalBook,
          chapterNum,
        );

        // Auto-complete any reading-plan day whose chapters are now all read.
        try {
          const autoDone = await markChapterRead(book, chapterNum);
          if (autoDone.length > 0) {
            const {planId, day} = autoDone[0];
            const plan = getReadingPlanById(planId);
            const planName = plan
              ? getLocalizedPlan(
                  plan,
                  t,
                  effectivePlanDays(plan, getPlanDuration(plan.id)).length,
                ).name
              : '';
            toast.success(
              t.readingPlan.dayAutoCompleted
                .replace('{{day}}', String(day))
                .replace('{{plan}}', planName),
            );
          }
        } catch (autoErr) {
          logger.warn('Could not auto-complete reading plan day', {
            component: 'VerseReadingScreen',
            error: autoErr,
          });
        }

        if (newAchievements.length > 0) {
          logger.info('New achievements unlocked!', {
            component: 'VerseReadingScreen',
            achievements: newAchievements.map(
              a => a.name || (a as {title?: string}).title,
            ),
          });
          // Celebrate them via the global notice. Pre-Sprint-64 these were
          // computed and dropped (the modal's setter was never wired), so
          // reader unlocks only ever showed in the Achievements tab.
          // D28 (E) — not while the reader is covered (another route on top,
          // or one of its own sheets open): held, and told when it is
          // uncovered again (see `readerCovered` below).
          if (readerCoveredRef.current) {
            heldAchievementsRef.current.push(...newAchievements);
          } else {
            notifyAchievements(newAchievements);
          }
        }
      } catch (error) {
        logger.error('Error tracking reading progress', error as Error, {
          component: 'VerseReadingScreen',
          action: 'trackReading',
        });
      }
    }, 5000); // 5 seconds

    return () => clearTimeout(trackingTimer);
  }, [verses, loading, achievementService, book, chapterNum, canonicalBook]);

  // 📚 Book-completion detection (Sprint 64). When the reading-progress map
  // shows the CURRENT book is now fully read (every chapter past the
  // threshold), reconcile the completed-books ledger — this unlocks the BOOKS
  // chain (first_book … books_66) and the per-book SPECIAL badges
  // (Psalms/Proverbs/the 4 Gospels) that were unreachable while the dead
  // `trackBookCompleted` was never called. Gated on the book actually being
  // complete + a per-session guard so it never re-runs on each scroll tick;
  // the heavy sync only fires the moment a book flips to done.
  useEffect(() => {
    if (!achievementService || !canonicalBook) return;
    const totalChapters = getBookByName(canonicalBook)?.chapters;
    if (!isBookComplete(progress[canonicalBook], totalChapters)) return;
    if (syncedBooksRef.current.has(canonicalBook)) return;
    syncedBooksRef.current.add(canonicalBook);

    let cancelled = false;
    (async () => {
      try {
        const completed = detectCompletedBooks(
          progress,
          name => getBookByName(name)?.chapters,
        );
        const unlocked = await achievementService.syncBookCompletion(completed);
        if (!cancelled && unlocked.length > 0) {
          logger.info('Book completed — achievements unlocked', {
            component: 'VerseReadingScreen',
            book: canonicalBook,
            achievements: unlocked.map(a => a.id),
          });
          // D28 (E) — the same hold as the reading timer's notice.
          if (readerCoveredRef.current) {
            heldAchievementsRef.current.push(...unlocked);
          } else {
            notifyAchievements(unlocked);
          }
        }
      } catch (err) {
        logger.warn('Book-completion sync failed', {
          component: 'VerseReadingScreen',
          error: err,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [progress, canonicalBook, achievementService, notifyAchievements]);

  // Scroll to an arrival verse and pulse it (R9-928: shared by a chapter
  // load and by a new `?verse` in the chapter already open). `superseded`
  // says whether the load that asked for it is no longer current.
  function scrollToArrivalVerse(verseNum: number, superseded: () => boolean) {
    const mine = ++arrivalScrollRef.current;
    let attempts = 0;
    const tryScroll = () => {
      // Another chapter loaded during the retries: its rows answer
      // here, and this verse is not where the reader asked to go.
      if (superseded()) return;
      // R9-928 — a newer arrival (another verse tapped) took over.
      if (arrivalScrollRef.current !== mine) return;
      const offset = verseOffsetsRef.current.get(verseNum);
      if (offset != null && scrollViewRef.current) {
        scrollViewRef.current.scrollTo({
          y: Math.max(offset - 120, 0),
          animated: true,
        });
        // Arrival pulse (see `arrivalPulseAnim` above). The `scrollTo`
        // above is itself animated and takes a couple hundred ms to
        // settle, so starting the pulse's decay immediately (as a
        // first attempt here did) finished the flash before the verse
        // was even on screen for any real-distance jump. Instead: wait
        // out roughly the scroll's settle time, then a short ramp-in
        // (so the flash itself reads as a fade, not a hard on-edge)
        // followed by a slightly longer fade-out. Skipped entirely
        // under reduced motion — the static `isHighlighted` tint alone
        // still marks the destination verse instantly.
        if (!reduceMotion) {
          arrivalPulseAnim.setValue(0);
          Animated.sequence([
            Animated.delay(220),
            Animated.timing(arrivalPulseAnim, {
              toValue: 1,
              duration: 140,
              useNativeDriver: true,
            }),
            Animated.timing(arrivalPulseAnim, {
              toValue: 0,
              duration: 340,
              useNativeDriver: true,
            }),
          ]).start();
        }
      } else if (attempts < 10) {
        attempts += 1;
        setTimeout(tryScroll, 120);
      }
    };
    setTimeout(tryScroll, 250);
  }

  // The original-word chip of an arrival verse (R9-932: shared by a chapter
  // load and by a new `?verse` in the chapter already open). `superseded`
  // says whether the arrival that asked for it is no longer current.
  function showOriginalWordChip(
    verseNum: number,
    strongs: string,
    superseded: () => boolean,
  ) {
    getVerseOriginal(book, chapterNum, verseNum)
      .then(words => {
        if (superseded()) return;
        const match = findWordByStrongs(words, strongs);
        if (!match) return;
        setOriginalWordChip({
          verse: verseNum,
          word: match.word,
          gloss: pickGloss(match, glossLanguage(language, selectedVersion.id)),
        });
      })
      .catch(() => {
        // Best-effort — the arrival tint still works without the chip.
      });
  }

  async function loadChapter() {
    const myLoadId = ++loadIdRef.current;
    // R9-918 — only the load still current touches the screen: a slow one
    // overtaken by a later chapter or version landed its rows (and its
    // reading progress) under the new route, or dropped its spinner.
    const superseded = () => loadIdRef.current !== myLoadId;
    let rowsSet = false;
    try {
      setLoading(true);
      setOriginalWordChip(null);
      setOriginalWordChipDismissed(false);
      setOriginalWordPopoverOpen(false);
      // S220 — the Focus arrival verse (#15) belongs to the chapter it was
      // arrived at: this tab screen stays mounted across `router.replace`, so
      // it lit verse N of every next chapter. This load sets it again below
      // when the route asks for `?verse=N`.
      setArrivalFocusVerse(null);
      logger.info('Loading chapter', {
        component: 'VerseReadingScreen',
        action: 'loadChapter',
        book,
        chapter: chapterNum,
        version: selectedVersion.id,
      });

      if (!bookInfo) {
        logger.error('Book not found', new Error(`Book not found: ${book}`), {
          component: 'VerseReadingScreen',
          action: 'loadChapter',
          book,
        });
        // R9-919 — no rows of the chapter left before under a book that
        // doesn't exist (a broken link): 5 s later the reading timer marked
        // «that book, chapter N» read with them.
        setVerses([]);
        setLoading(false);
        return;
      }

      await bibleDB.initialize();

      const chapterVerses = await bibleDB.getChapter(
        bookInfo.id,
        chapterNum,
        selectedVersion.id,
      );
      if (superseded()) return;
      logger.info('Chapter loaded successfully', {
        component: 'VerseReadingScreen',
        action: 'loadChapter',
        versesCount: chapterVerses.length,
      });

      // expo-router REUSES this route instance across chapter navigations
      // (S79 lesson), so the offsets map still holds the PREVIOUS chapter's
      // row positions — the highlight scroll below would land on a stale
      // offset (live-caught: Home mood card → Colossians 3:17 stayed at the
      // top because John 4's verse 17 answered first). Clear; the new rows
      // re-report through onLayout immediately (Sprint 81).
      verseOffsetsRef.current.clear();
      // Same reused-instance issue hits `lastScrollYRef` (verse-selection-bar
      // fix, `76e4fd3`): the new chapter renders scrolled to the top, but
      // this ref only updates from real `onScroll` events, so without an
      // explicit reset here it keeps the PREVIOUS chapter's scroll offset.
      // `scrollSelectedVerseAboveBar` then thinks a verse near the top of the
      // new chapter is already past the bar (using the stale offset) and
      // skips the scroll it actually needs — confirmed live on a real device
      // 2026-07-28: selecting Génesis 5:4 right after paging from Génesis 4
      // (which had scrolled to 375px) silently failed to scroll because the
      // stale 375 made the verse look already-visible.
      lastScrollYRef.current = 0;
      setVerses(chapterVerses);
      setVersesVersionId(selectedVersion.id);
      rowsSet = true;

      // Update reading progress — once per chapter opened. A reload of the
      // SAME chapter (a version change: by hand, or restored from a backup,
      // R9-605) is not a new reading; writing it again only rewrote the same
      // place, or overwrote the position a restore had just put there.
      const progressKey = `${book}/${chapterNum}`;
      if (
        chapterVerses.length > 0 &&
        progressWrittenForRef.current !== progressKey
      ) {
        progressWrittenForRef.current = progressKey;
        await bibleDB.updateReadingProgress(book, chapterNum, 1);
        if (superseded()) return;
      }

      // The side-by-side companion chapter is loaded by its own effect (which
      // reacts to dual mode / the chosen secondary version / the chapter), so
      // it no longer needs to be fetched here.

      setLoading(false);

      // Scroll to the highlighted verse (e.g. when arriving from search).
      // Verse offsets are filled in by each row's onLayout, so retry a few
      // times until the target verse has reported its position.
      // R9-930 — the route as it is now, not as this load's render saw it.
      const route = arrivalRouteRef.current;
      const arrivalVerse = route?.verse;
      const arrivalWord = route?.strongs;
      if (arrivalVerse) {
        const verseNum = parseInt(arrivalVerse);
        if (!Number.isNaN(verseNum)) {
          // R9-929 — not after a drag on this same route (a version change).
          const dismissed = arrivalDismissedRef.current;
          if (!dismissed) setArrivalFocusVerse(verseNum);
          if (arrivalWord) {
            // R9-932 — nor after a new `?verse` in this chapter (its own chip).
            showOriginalWordChip(
              verseNum,
              arrivalWord,
              () => superseded() || arrivalRouteRef.current !== route,
            );
          }
          if (!dismissed) scrollToArrivalVerse(verseNum, superseded);
        }
      }
    } catch (error) {
      logger.error('Error loading chapter', error as Error, {
        component: 'VerseReadingScreen',
        action: 'loadChapter',
        book,
        chapter: chapterNum,
      });
      if (superseded()) return;
      // R9-918 — no rows of another chapter (or version) under this route:
      // copying cited them as this one, and this chapter's hearts sat on
      // them. The screen shows what an empty chapter shows (the header, no
      // rows). A failed progress write keeps the rows this load already set.
      if (!rowsSet) setVerses([]);
      setLoading(false);
    }
  }

  // R9-867 (notas), R9-868, R9-876 — with a slow disk the sheet stays open
  // during `intend` (up to 3 s): a second «Guardar» wrote the note twice (a
  // new note, two `addNote`), and a «Guardar» after a «Borrar» lost the edit
  // to the missing row. Decided by Victor in the 213 («Bloquear + avisar»):
  // while a save or a delete of the note runs, the sheet lets neither delete
  // nor save, and a tap that gets through is told to wait. The agent's
  // choices on top (S213, d3): the field and the chips are held too
  // (`busyLabel`; else the draft typed or carried meanwhile was lost), the
  // label says «Eliminando…» for a delete, and the hold is let go when the
  // write ends (done or failed) and when the X or the back close the sheet.
  // A write that lands lets go only its OWN hold (rev1, S213 H1): a save
  // tapped in the sheet opened again keeps holding it. A save that lands
  // closes the sheet only while it still holds it (R9-901, S215). A delete
  // that lands closes it while it still holds it, and also a sheet opened
  // again on the note deleted, held by nothing and left untouched (it shows
  // a note that is gone); a draft there stays (R9-910, S216). Left open on
  // purpose (the orchestrator):
  // «Borrar», the X, the sheet again and «Guardar» runs, and shows the save
  // error of the missing row; it says so, it is not lost with no word.
  function holdNoteSheet(kind: 'save' | 'delete'): object | null {
    if (noteWriteRef.current) {
      toast.info(t.notes.busyWait);
      return null;
    }
    const hold = {};
    noteWriteRef.current = hold;
    setNoteWriting(kind);
    return hold;
  }
  function releaseNoteSheet(hold?: object) {
    if (hold && noteWriteRef.current !== hold) return;
    noteWriteRef.current = null;
    setNoteWriting(null);
  }
  /** The X and the back: let go whatever holds the sheet, and close it. */
  function closeNoteSheet() {
    releaseNoteSheet();
    noteSheetNow({visible: false});
    setNoteModalVisible(false);
  }

  // S233 (Duet D9-6) — answers whether the note was saved and this sheet
  // is the one it closed: the sheet's chips jump only then.
  async function saveNote(): Promise<boolean> {
    if (!selectedVerseForNote || !noteText.trim()) return false;
    const hold = holdNoteSheet('save');
    if (!hold) return false;

    haptics.tap();

    // R9-890 — this save's mark while it adds a new note, and its settler.
    let adding: Promise<void> | null = null;
    let addingId = '';
    let addingOver = () => {};
    try {
      // The id `addNote` gives the row is the verse's (R9-51).
      const noteId = verseNoteId(
        canonicalBookName(selectedVerseForNote.book),
        selectedVerseForNote.chapter,
        selectedVerseForNote.verse,
      );
      let existingNote = await bibleDB.getNoteForVerse(
        selectedVerseForNote.book,
        selectedVerseForNote.chapter,
        selectedVerseForNote.verse,
      );
      // R9-890 — a new note by the path of the X: «Guardar», the X, the
      // sheet again and «Guardar» during the wait read the table before the
      // first add landed, and added again (refused by the key on a device:
      // the second text was lost, with the error). With no row while a new
      // note of this verse is being added, wait for that save and read
      // again: the row it left is updated. Only then: saves are not queued
      // in general (R9-868, S212: that put a write after the tombstone).
      // Looked up again after each read: when that add failed, another
      // waiting save may have started its own.
      while (!existingNote) {
        const inFlight = newNoteAddRef.current.get(noteId);
        if (!inFlight) break;
        await inFlight;
        existingNote = await bibleDB.getNoteForVerse(
          selectedVerseForNote.book,
          selectedVerseForNote.chapter,
          selectedVerseForNote.verse,
        );
      }

      // R9-945 — the note cap of the Firestore rules, against the row as it
      // is now: a note over it would be refused and dropped by the sync
      // queue. The sheet already holds «Guardar» then; this is the last
      // word for every path into `saveNote` (the chips save first too). A
      // stored note already over the cap may still be shortened.
      const draft = noteText.trim();
      if (!noteFitsCap(draft, existingNote?.note)) {
        toast.error(
          capNotice(
            t.notes.tooLong,
            {count: draft.length, max: NOTE_MAX_CHARS},
            language,
          ),
        );
        return false;
      }

      let savedNoteId: string | null = null;
      let savedNote: typeof existingNote = null;
      if (existingNote) {
        // R9-205 — see `SyncEngine.intend`.
        await getSyncEngine()?.intend('notes', existingNote.id);
        // R9-126 (S230) — the payload carries the clock the row got (the one
        // after the copy this edit replaces, see `updateNote`), not a second
        // `new Date()`: the row and the cloud keep one clock.
        const writtenAt = await bibleDB.updateNote(
          existingNote.id,
          noteText.trim(),
        );
        savedNoteId = existingNote.id;
        savedNote = {
          ...existingNote,
          note: noteText.trim(),
          updatedAt: writtenAt,
        };
      } else {
        const nowMs = Date.now();
        const now = millisToIso(nowMs);
        // R9-890 — marked before the intention: a save of this verse that
        // finds no row meanwhile waits until this one is over.
        adding = new Promise<void>(resolve => {
          addingOver = resolve;
        });
        addingId = noteId;
        newNoteAddRef.current.set(noteId, adding);
        // R9-205 — see `SyncEngine.intend`. The id `addNote` gives the row
        // is the verse's (R9-51), so it is known before the write.
        await getSyncEngine()?.intend('notes', noteId);
        const noteToAdd = {
          // Canonical book so the stored note and the synced payload match what
          // getNoteForVerse looks up, across versions/devices (Sprint 58).
          book: canonicalBookName(selectedVerseForNote.book),
          chapter: selectedVerseForNote.chapter,
          verse: selectedVerseForNote.verse,
          text: selectedVerseForNote.text,
          note: noteText.trim(),
          createdAt: now,
          // R9-936 (S233) — the id is the verse's (`vnote:`): a note written
          // again after its delete lands on that tombstone, whose clock can
          // be ahead of this device's. Its clock comes after the newest the
          // sync engine knows of the doc (`nextUserStamp`); with `now` alone
          // the server's LWW rule denied it. S234 — stamped after the
          // intention, in the write's turn (as the services do): a tombstone
          // ahead delivered while it waited was left out of the stamp.
          // S234 (the sync reviewer) — and «now» read after it too.
          updatedAt: millisToIso(
            nextUserStamp('notes', noteId, null, Date.now()),
          ),
          // R9-56 — the version the quote was read in (the verse row's own)
          // and where it ends: the Notes tab names the book in that language.
          version: selectedVerseForNote.version ?? null,
          verseEnd: selectedVerseForNote.verseEnd ?? null,
        };
        savedNoteId = await bibleDB.addNote(noteToAdd);
        savedNote = {id: savedNoteId, ...noteToAdd};
        // First-note / notes_50 used to unlock only on the NEXT reading event
        // (nothing checked achievements when a note was created) — check now
        // and celebrate through the global modal (Sprint 81).
        achievementService
          ?.trackNote()
          .then(notifyAchievements)
          .catch(() => undefined);
      }

      if (savedNote && savedNoteId) {
        getSyncEngine()?.queueWrite(
          'notes',
          savedNoteId,
          buildNoteRemotePayload(savedNote),
        );
      }

      // R9-901 — close and empty the sheet only while it is still the one
      // this save was tapped in (it still holds it). The X lets go of the
      // hold: a sheet opened again since then, with a draft typed or a save
      // of its own running, was closed and emptied when this save landed.
      const ownSheet = noteWriteRef.current === hold;
      releaseNoteSheet(hold);
      if (ownSheet) {
        setNoteModalVisible(false);
        setNoteText('');
        noteSheetNow({visible: false, text: ''});
      } else if (savedNote && noteWriteRef.current === null) {
        // A sheet opened again on this verse and left untouched (its text is
        // still the one it read when it opened) showed the note from before
        // this save and, edited, wrote over it with no word (revL, S215).
        // Bring it up to what was saved: its text, and its row («Borrar»
        // for a note that was new). A touched draft stays as it is.
        const now = noteSheetNowRef.current;
        if (
          now.visible &&
          now.verse &&
          verseNoteId(
            canonicalBookName(now.verse.book),
            now.verse.chapter,
            now.verse.verse,
          ) === noteId &&
          now.text === (now.editing?.note ?? '')
        ) {
          setNoteText(savedNote.note);
          setEditingNote(savedNote);
          noteSheetNow({text: savedNote.note, editing: savedNote});
        }
      }
      toast.success(t.notes.saved);
      return ownSheet;
    } catch (err) {
      logger.error('Error saving note', err as Error, {
        component: 'VerseReadingScreen',
        action: 'saveNote',
      });
      toast.error(t.notes.saveError);
      return false;
    } finally {
      releaseNoteSheet(hold);
      // R9-890 — over (landed, its write queued, or failed): a save waiting
      // on it reads the table again.
      if (adding) {
        if (newNoteAddRef.current.get(addingId) === adding) {
          newNoteAddRef.current.delete(addingId);
        }
        addingOver();
      }
    }
  }

  // Delete the stored note from the sheet (R9-57) — the same steps as the
  // Notes tab's confirmDelete: remove, then a tombstone carrying the verse
  // identity for the sync. The sheet already asked for confirmation.
  async function deleteNote() {
    const target = editingNote;
    if (!target) return;
    const hold = holdNoteSheet('delete');
    if (!hold) return;
    haptics.tap();
    try {
      // R9-205 — see `SyncEngine.intend`.
      await getSyncEngine()?.intend('notes', target.id, true);
      await bibleDB.removeNote(target.id);
      getSyncEngine()?.queueDelete(
        'notes',
        target.id,
        buildNoteRemotePayload(target),
      );
      // R9-910 — close and empty the sheet only while it is still the one
      // this delete was tapped in (it still holds it), as `saveNote` does
      // (R9-901). The X lets go of the hold: a sheet opened again since then
      // was closed and emptied when this delete landed, a draft typed there
      // lost with no word. A sheet opened again on the note deleted (read
      // before the delete landed): held by nothing and left untouched, it
      // closes as before (it shows a note that is gone); else its draft
      // stays and it lets go of that row (no «Borrar»; a save adds a note).
      const ownDelete = noteWriteRef.current === hold;
      releaseNoteSheet(hold);
      const now = noteSheetNowRef.current;
      const onDeleted = now.visible && now.editing?.id === target.id;
      const untouched =
        onDeleted &&
        noteWriteRef.current === null &&
        now.text === (now.editing?.note ?? '');
      if (ownDelete || untouched) {
        setNoteModalVisible(false);
        setNoteText('');
        setEditingNote(null);
        noteSheetNow({visible: false, text: '', editing: null});
      } else if (onDeleted) {
        setEditingNote(null);
        noteSheetNow({editing: null});
      }
      toast.success(t.notes.deleted);
    } catch (err) {
      logger.error('Error deleting note', err as Error, {
        component: 'VerseReadingScreen',
        action: 'deleteNote',
      });
      toast.error(t.notes.deleteError);
    } finally {
      releaseNoteSheet(hold);
    }
  }

  // Auto-scroll a newly SELECTED verse clear of the floating selection
  // action bar (verse-selection-bar-blocking fix — Victor couldn't select
  // Números 6:26 because the bar visually covered it with no way to reach
  // it except tapping it directly). Only scrolls when the verse's row would
  // actually land at/below the bar's CURRENT real top edge — never
  // unconditionally, so it doesn't feel jumpy on selections that are
  // already fully visible. Retries briefly if the bar hasn't measured its
  // height yet (only possible on the very first selection in a chapter,
  // before `selectionBar`'s `onLayout` has ever fired), same retry shape as
  // the deep-link arrival-scroll above.
  function scrollSelectedVerseAboveBar(verseNum: number, attempt = 0) {
    if (!selectedVersesRef.current.has(verseNum)) return; // deselected meanwhile
    const offset = verseOffsetsRef.current.get(verseNum);
    const barHeight = selectionBarHeightRef.current;
    if (
      (offset == null || barHeight === 0) &&
      attempt < SELECTION_BAR_SCROLL_MAX_ATTEMPTS
    ) {
      setTimeout(
        () => scrollSelectedVerseAboveBar(verseNum, attempt + 1),
        SELECTION_BAR_SCROLL_RETRY_MS,
      );
      return;
    }
    if (offset == null || barHeight === 0 || !scrollViewRef.current) return;
    if (viewportHeightRef.current <= 0) return; // ScrollView hasn't laid out

    // Row-height estimate for this verse, from the NEXT verse's own measured
    // offset when it's known (the real value); falls back to a constant only
    // for the last verse of a chapter, which has no next row to measure.
    const nextOffset = verseOffsetsRef.current.get(verseNum + 1);
    const rowHeight =
      nextOffset != null && nextOffset > offset
        ? nextOffset - offset
        : DEFAULT_VERSE_ROW_HEIGHT_ESTIMATE;
    // Breathing room below the verse once scrolled: one more row's worth
    // when there IS a next verse to reserve that space for, else a small
    // fixed margin (there's nothing below to make room for).
    const breathingRoom = nextOffset != null ? rowHeight : 16;

    const verseBottom = offset + rowHeight; // content-space, unscrolled
    const barTopY =
      viewportHeightRef.current - selectionBarBottomOffset - barHeight;
    const verseBottomInViewport = verseBottom - lastScrollYRef.current;

    // Already fully visible above the bar — leave the scroll position alone.
    if (verseBottomInViewport <= barTopY) return;

    const targetY = verseBottom + breathingRoom - barTopY;
    scrollViewRef.current.scrollTo({y: Math.max(targetY, 0), animated: true});
  }

  // Toggle verse selection
  function toggleVerseSelection(verseNum: number) {
    haptics.tap();
    // Built from the ref (not a functional setState updater) so it can be
    // mirrored into `selectedVersesRef` in the SAME synchronous step —
    // `scrollSelectedVerseAboveBar` reads that ref immediately below, before
    // React has re-rendered, so it must already reflect this toggle rather
    // than the previous render's snapshot.
    const wasSelected = selectedVersesRef.current.has(verseNum);
    const newSet = new Set(selectedVersesRef.current);
    if (wasSelected) {
      newSet.delete(verseNum);
    } else {
      newSet.add(verseNum);
    }
    selectedVersesRef.current = newSet;
    setSelectedVerses(newSet);
    // Only a newly-added selection can end up hidden behind the bar —
    // removing a verse never needs a compensating scroll.
    if (!wasSelected) {
      scrollSelectedVerseAboveBar(verseNum);
    }
  }

  // Clear selection
  function clearSelection() {
    setSelectedVerses(new Set());
    setShowHighlightPicker(false);
    setShowOverflow(false);
    setShowAlsoPanel(false);
  }

  // Load saved highlights for the current chapter
  // R8 (S237c) — the load REPLACES the paint with what it read. A write of
  // this chapter that settles while the read is in flight (the reader comes
  // back to the chapter just as a colour is saved; native may answer the
  // read after the write) painted its verse, and a read sent before it
  // brings the old row: painted, it took the write's paint off (or put a
  // removed one back). So the load counts the chapter's writes before and
  // after its read, and when one settled in between it reads again: what it
  // paints was read after every write it saw. Not dropped (on the first
  // load of a visit the chapter stayed unpainted) nor merged into the paint
  // there is (that can be another chapter's: D20). Every read again needs a
  // write that settled during the one before, and writes come from taps; a
  // low cap painted a read older than a write that had already painted its
  // verse (revisor de la S237c, T1): only HIGHLIGHT_LOAD_READS_GUARD. A read
  // again that fails paints the last read that did not (T2): painting
  // nothing left the paint of the chapter before.
  // D30-1 (S237d) — but that read is older than the write that made the
  // load read again: painted as it is, it took that write's paint off (or
  // put a removed highlight back), R8 by the way of the failure. So what is
  // painted is the read with what the chapter's writes counted after it was
  // sent SAVED laid on top (`highlightTrailRef`), verse by verse; a write
  // that did not save is not. A read made after every write it saw has
  // none to lay.
  // D30-2 (S237d) — with no read that did not fail (the FIRST one failed),
  // there was nothing to paint and the chapter kept the paint of the
  // chapter before (the map is not emptied on a chapter change: the
  // chapter would show no colour while it loads). It paints an empty read:
  // no colour of another chapter, and what this chapter's writes saved
  // since the load began (all its trail) on top.
  useEffect(() => {
    let active = true;
    const chapterKey = `${canonicalBook}:${chapterNum}`;
    const writes = () => highlightWritesRef.current.get(chapterKey) ?? 0;
    (async () => {
      if (!highlightService) return;
      // D30-1 — every write the trail holds was counted before this load:
      // none is needed (the read below is sent after them).
      highlightTrailRef.current.clear();
      // D30-2 — before a read that did not fail, an empty one: the trail was
      // emptied above, so every write in it counted after this load began.
      let lastRead: Highlight[] | null = null;
      let lastReadWrites = 0;
      for (let read = 1; ; read++) {
        const writesBefore = writes();
        try {
          lastRead = await highlightService.getHighlightsByChapter(
            canonicalBook,
            chapterNum,
          );
          lastReadWrites = writesBefore;
          if (!active) return;
          if (writes() !== writesBefore && read < HIGHLIGHT_LOAD_READS_GUARD) {
            continue;
          }
        } catch {
          logger.warn('Could not load highlights', {
            component: 'VerseReadingScreen',
          });
          if (!active) return;
        }
        const map = new Map<number, string>();
        (lastRead ?? []).forEach(h => map.set(h.verse, h.color));
        highlightTrailRef.current.get(chapterKey)?.forEach((saved, num) => {
          if (saved.write <= lastReadWrites) return;
          if (saved.color === null) map.delete(num);
          else map.set(num, saved.color);
        });
        setVerseHighlights(map);
        return;
      }
    })();
    return () => {
      active = false;
    };
  }, [highlightService, canonicalBook, chapterNum]);

  // The row of `verses` the engine speaks now, or -1: the "being read" row,
  // its karaoke, the audio spotlight and the auto-scroll. A chapter queue is
  // this chapter if its FIRST verse is, and its index is the row. A LIST is
  // not this chapter's rows ([Juan 3:16, Romanos 8:28]: index 1 is not
  // Juan 3:2): the row is the spoken verse's NUMBER, only if it is here.
  // (`?.`: reader suites that mock the player carry no `queueInfo`.)
  const audioReaderRowIndex = useMemo(() => {
    const here = bookInfo ? {bookId: bookInfo.id, chapter: chapterNum} : null;
    if (audioQueueInfo?.mode !== 'playlist') {
      return sameChapterLocation(
        here,
        chapterLocationFromVerse(audioEngineVerses[0]),
      )
        ? audioState.currentVerseIndex
        : -1;
    }
    const spoken = audioEngineVerses[audioState.currentVerseIndex];
    if (!sameChapterLocation(here, chapterLocationFromVerse(spoken))) {
      return -1;
    }
    return verses.findIndex(v => v.verse === spoken.verse);
  }, [
    audioQueueInfo,
    audioEngineVerses,
    audioState.currentVerseIndex,
    bookInfo,
    chapterNum,
    verses,
  ]);

  // Auto-scroll so the verse currently read aloud stays visible. Only while
  // the engine actually holds THIS chapter — under ∞ continuous playback the
  // engine may have advanced to the next chapter while the reader stayed
  // (the S74 follow is opt-in), and the raw engine index would then point at
  // the wrong verse here (`audioReaderRowIndex`).
  useEffect(() => {
    if (!audioState.isPlaying || audioReaderRowIndex < 0) return;
    const verseNum = verses[audioReaderRowIndex]?.verse;
    if (verseNum == null) return;
    const offset = verseOffsetsRef.current.get(verseNum);
    if (offset != null && scrollViewRef.current) {
      scrollViewRef.current.scrollTo({
        y: Math.max(offset - 140, 0),
        animated: true,
      });
    }
  }, [
    audioState.currentVerseIndex,
    audioState.isPlaying,
    verses,
    audioReaderRowIndex,
  ]);

  // ── Reader follows continuous audio (Sprint 74, opt-in) ──────────────────
  // When S72's continuous playback auto-advances the engine into the next
  // chapter, navigate the reader there too — via the same router.replace the
  // manual prev/next arrows use, so header/favorites/highlights/tracking all
  // re-key naturally. Guarded by the pure shouldReaderFollowAudio policy:
  // opt-in toggle + screen focused + immersive closed (it follows on its own,
  // and a replace would remount the screen and close it) + the synced-chapter
  // latch so the user's own navigation is never hijacked.
  const [screenFocused, setScreenFocused] = useState(true);
  // ── Back-nav for in-place verse jumps (batch6 reader-feedback, item 10) ──
  // Paralelos/inline cross-ref jumps push a new /verse/... route while THIS
  // tab is already focused — the tab navigator's history only tracks which
  // TAB was visited, not param changes within an already-focused one, so no
  // new history entry is created and Android back skips past the whole
  // reading session. This stack remembers where each in-place jump came
  // from so back can retreat through them before ever falling through to
  // the tab history. Cleared on blur so a stale jump never resurfaces after
  // the user has genuinely navigated away and back.
  const jumpStackRef = useRef<
    Array<{book: string; chapter: number; verse?: string}>
  >([]);
  useFocusEffect(
    useCallback(() => {
      setScreenFocused(true);
      return () => {
        setScreenFocused(false);
        jumpStackRef.current = [];
      };
    }, []),
  );
  // D28 (E) — the reading timer's achievements wait while the reader is
  // covered: another route on top (Lectio, comparing versions, another tab)
  // or one of its OWN windows open — every native Modal it renders: the
  // note sheet, the image card, cross-references, original languages, add
  // to a collection, the two confirms (remove a highlight / a favorite),
  // immersive mode and reading preferences. A toast fired under one of the
  // sheets without a ToastHost would be drawn behind it (R9-560); with one,
  // it would still land on what the user is doing. The selection toolbar,
  // the colour picker, «Más» and the «globito» are plain views in the
  // reader's own window: a toast is drawn above them and takes no touch, so
  // they do not hold it. The floating player's own windows (sleep timer,
  // queue, voices, its guide and confirm) cover it too (S237c, AVD).
  const playerWindowOpen = usePlayerWindowOpen();
  const readerCovered =
    !screenFocused ||
    noteModalVisible ||
    imageModalVisible ||
    crossRefsVisible ||
    originalsVisible ||
    collectionFavoriteId !== null ||
    highlightRemovalConfirm !== null ||
    favoriteRemoval !== null ||
    immersiveModeActive ||
    readerPrefsVisible ||
    playerWindowOpen;
  readerCoveredRef.current = readerCovered;
  useEffect(() => {
    if (readerCovered || heldAchievementsRef.current.length === 0) return;
    const held = heldAchievementsRef.current;
    heldAchievementsRef.current = [];
    trackingHelpersRef.current.notifyAchievements(held);
  }, [readerCovered]);
  // Unmounted still covered (its route popped or replaced while under
  // another screen): told anyway, not dropped in silence. They are unlocked
  // already; the notice is a toast, it covers nothing and waits its turn.
  useEffect(
    () => () => {
      const held = heldAchievementsRef.current;
      heldAchievementsRef.current = [];
      if (held.length > 0) trackingHelpersRef.current.notifyAchievements(held);
    },
    [],
  );
  useBackHandlerStep(() => {
    const previous = jumpStackRef.current.pop();
    if (!previous) return false;
    router.replace(
      (previous.verse !== undefined
        ? `/verse/${previous.book}/${previous.chapter}?verse=${previous.verse}`
        : `/verse/${previous.book}/${previous.chapter}`) as never,
    );
    return true;
  });

  // The chapter this screen displays (route identity) and the chapter the
  // audio engine currently holds (its loaded verses — single source of truth).
  const displayedLocation = useMemo<ChapterLocation | null>(
    () => (bookInfo ? {bookId: bookInfo.id, chapter: chapterNum} : null),
    [bookInfo, chapterNum],
  );
  const audioEngineLocation = useMemo(
    () => chapterLocationFromVerse(audioEngineVerses[0]),
    [audioEngineVerses],
  );
  // The engine's queue STARTS in this chapter (its first verse is here). Read
  // by the version re-sync (with R9-771's list guard) and by the immersive's
  // "engine narrating elsewhere" test. Not the "being read" row, its karaoke,
  // the auto-scroll or the audio spotlight: those follow
  // `audioReaderRowIndex`, since a list ([Juan 3:16, Romanos 8:28]) starts
  // here without its index being this chapter's row.
  const audioBoundToReader = sameChapterLocation(
    displayedLocation,
    audioEngineLocation,
  );

  // Mid-listen version switch (Sprint 102): when the user changes the reading
  // version while the engine is voicing THIS chapter, the on-screen text
  // reloads in the new version but the engine still holds the OLD version's
  // verses — so it keeps narrating the previous text/language (e.g. WEB English
  // audio under a freshly-selected RVR1960 chapter; the user reported the text
  // switching while the audio stayed on WEB). Re-sync the queue to the verses
  // now on screen, preserving the spoken verse and play/pause state, so the
  // narration switches text/language in place. The engine's loaded version id
  // (captured at load time) distinguishes a true version switch from a normal
  // continuous-playback chapter advance (same version → no re-sync, no
  // restart). The guard ref blocks re-entry during the state-propagation
  // window before the engine reports the new version id.
  const audioVersionResyncRef = useRef<string | null>(null);
  // R9-783 — a playing list inside ONE chapter: how many verses that chapter
  // has in the list's own version (`isWholeChapterList`), read once when the
  // list is queued, keyed so a stale count never applies.
  const listChapterKey = useMemo(() => {
    const at = chapterLocationFromVerse(audioEngineVerses[0]);
    if (
      audioQueueInfo?.mode !== 'playlist' ||
      !audioState.contentVersionId ||
      !at ||
      !audioEngineVerses.every(v =>
        sameChapterLocation(chapterLocationFromVerse(v), at),
      )
    ) {
      return null;
    }
    return `${at.bookId}/${at.chapter}/${audioState.contentVersionId}`;
  }, [audioQueueInfo, audioState.contentVersionId, audioEngineVerses]);
  // `count: null`: the read failed or gave no count (unknown: a list).
  const [listChapterCount, setListChapterCount] = useState<{
    key: string;
    count: number | null;
  } | null>(null);
  // R9-797 — an unknown count is read again, once at once and then each time
  // what the reader shows changes (a version switch is when the re-sync asks
  // `isWholeChapterList`); without it one failed read left a plan day of this
  // chapter as a list for good: its voice stayed in the old version under the
  // new text. No timer, and no loop: a failure while the reader shows the
  // same thing does not change this key.
  const listCountRetry =
    listChapterCount?.key === listChapterKey && listChapterCount.count === null
      ? `${displayedLocation?.bookId}/${chapterNum}/${selectedVersion.id}`
      : null;
  // The key whose count landed (as the state): a retry flipping back to null
  // on success does not read it again.
  const listCountLandedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!listChapterKey || listCountLandedRef.current === listChapterKey) {
      return;
    }
    let cancelled = false;
    const [bookId, chapter, ...version] = listChapterKey.split('/');
    void (async () => {
      let count: number | null = null;
      try {
        await bibleDB.initialize();
        const read = await bibleDB.getChapterVerseCount(
          Number(bookId),
          Number(chapter),
          version.join('/'),
        );
        if (Number.isInteger(read) && read > 0) count = read;
      } catch {
        // Unknown: the list stays a list until the retry above.
      }
      if (!cancelled) {
        listCountLandedRef.current = count === null ? null : listChapterKey;
        setListChapterCount({key: listChapterKey, count});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listChapterKey, listCountRetry]);
  const listSourceCount =
    listChapterCount && listChapterCount.key === listChapterKey
      ? (listChapterCount.count ?? undefined)
      : undefined;
  // R9-772 — what the reader shows (`displayKey` below) that has not landed
  // yet, and the last one seen (null at mount: a mount lands too).
  const relocatedLandingRef = useRef<string | null>(null);
  const lastDisplayKeyRef = useRef<string | null>(null);
  // The live engine, player and selection, for the relocated load's late
  // `.then` (R9-772): the effect's closure is the state when it started.
  const liveAudioRef = useRef({
    engineVerses: audioEngineVerses,
    isPlaying: audioState.isPlaying,
    isLoading: audioState.isLoading,
    isPaused: audioState.isPaused,
    isVisible: isAudioVisible,
    versionId: selectedVersion.id,
  });
  // R9-798 (W1) — the play deferred after a load (100 ms, so loadChapter's
  // refs settle and play() reads the seeked index). In that window the user
  // can already tap play (the mini) or play and pause: the deferred play then
  // restarted the verse already starting, or woke the pause. Once the reader
  // has rendered the engine holding `queue` (`seen`), it plays only if the
  // engine still holds it untouched: not playing, not starting, not paused.
  // Not yet rendered, nothing here can tell, so it plays (as it always did).
  // One at a time (a second load replaces it: RVR1960 → WEB → KJV) and
  // cleared at unmount.
  const deferredPlayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredQueueRef = useRef<{
    queue: AudioVerse[];
    seen: boolean;
  } | null>(null);
  useEffect(() => {
    liveAudioRef.current = {
      engineVerses: audioEngineVerses,
      isPlaying: audioState.isPlaying,
      isLoading: audioState.isLoading,
      isPaused: audioState.isPaused,
      isVisible: isAudioVisible,
      versionId: selectedVersion.id,
    };
    const pending = deferredQueueRef.current;
    if (pending && pending.queue === audioEngineVerses) pending.seen = true;
  });
  useEffect(
    () => () => {
      if (deferredPlayRef.current) clearTimeout(deferredPlayRef.current);
    },
    [],
  );
  // R9-845 — the app left between the ask («Escuchar») and the deferred
  // play: Android froze the timer with the host, and the play ran on the
  // way back, sounding with no new tap (iOS ran it outside). Every
  // 'background' is counted; a play whose ask saw an older count is dropped,
  // as the chapter advance drops its own (R9-654). Counted, not read from
  // AppState.currentState: a deep link's own navigation runs between its
  // 'background' and its 'active', and an ask made there still plays.
  const backgroundCountRef = useRef(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background') backgroundCountRef.current++;
    });
    return () => sub.remove();
  }, []);
  // R9-852 — the ask of a version re-sync is the switch, not the landing of
  // the reader's own text in the new version (the re-sync waits for it):
  // a 'background' during that first load drops the deferred play too.
  // R9-859 — or the chapter change that loads the new version (switched in
  // 14, where nothing re-syncs, then back to the engine's 16): the latest of
  // the two is the ask. Not at mount. Single use: the pass where the reader
  // lands takes it or clears it.
  const versionSwitchAskRef = useRef<{
    key: string;
    askedAt: number;
  } | null>(null);
  const readerAskKey = `${displayedLocation?.bookId}/${chapterNum}/${selectedVersion.id}`;
  const lastReaderAskKeyRef = useRef(readerAskKey);
  useEffect(() => {
    if (lastReaderAskKeyRef.current === readerAskKey) return;
    lastReaderAskKeyRef.current = readerAskKey;
    versionSwitchAskRef.current = {
      key: readerAskKey,
      askedAt: backgroundCountRef.current,
    };
  }, [readerAskKey]);
  const deferPlay = useCallback(
    (queue: AudioVerse[], askedAt = backgroundCountRef.current) => {
      if (deferredPlayRef.current) clearTimeout(deferredPlayRef.current);
      deferredQueueRef.current = {queue, seen: false};
      deferredPlayRef.current = setTimeout(() => {
        const pending = deferredQueueRef.current;
        deferredPlayRef.current = null;
        deferredQueueRef.current = null;
        if (backgroundCountRef.current !== askedAt) {
          logger.info('Deferred audio play dropped: the app left since');
          return;
        }
        const live = liveAudioRef.current;
        if (
          pending?.seen &&
          (live.engineVerses !== queue ||
            live.isPlaying ||
            live.isLoading ||
            live.isPaused)
        ) {
          return;
        }
        play();
      }, 100);
    },
    [play],
  );
  // Unmounted, the live ref above stops updating: the late load must not
  // act on it (a list loaded meanwhile would be replaced).
  const readerMountedRef = useRef(true);
  useEffect(() => {
    readerMountedRef.current = true;
    return () => {
      readerMountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    const loadedVersionId = audioState.contentVersionId;
    // The re-sync landed (the engine reports the version on screen): release
    // the latch, or a later switch back to this same version would be blocked
    // as a "re-entry" and the voice would stay in the other version (R9-423).
    // `loadChapter` tags the version in the same update as the verses.
    if (loadedVersionId === selectedVersion.id) {
      audioVersionResyncRef.current = null;
    }
    // `verses` must be the chapter on screen (revLV K0): expo-router reuses
    // this route, so back from Romanos 15 to 16 one pass has `chapterNum` 16
    // with `verses` still Romanos 15 (already in the selected version), and
    // the re-sync loaded Romanos 15 as if it were 16.
    if (
      verses[0]?.bookNumber !== displayedLocation?.bookId ||
      verses[0]?.chapter !== chapterNum
    ) {
      return;
    }
    // What the reader shows (book, chapter, version). A new one — a version
    // switch, a chapter change, a (re)mount — "lands" in the first pass with
    // its text on screen; later passes are listening, not arriving.
    const displayKey = `${displayedLocation?.bookId}/${chapterNum}/${selectedVersion.id}`;
    if (lastDisplayKeyRef.current !== displayKey) {
      lastDisplayKeyRef.current = displayKey;
      relocatedLandingRef.current = displayKey;
    }
    const readerLanded =
      relocatedLandingRef.current === displayKey &&
      versesVersionId === selectedVersion.id;
    if (readerLanded) relocatedLandingRef.current = null;
    // R9-852 / R9-859 — the ask of the switch or the chapter change, only in
    // this pass (a re-sync later, e.g. on an auto-advance into this chapter,
    // counts from its own pass).
    let switchAskedAt: number | undefined;
    if (readerLanded) {
      const ask = versionSwitchAskRef.current;
      versionSwitchAskRef.current = null;
      if (ask?.key === displayKey) switchAskedAt = ask.askedAt;
    }
    // The engine on the OTHER chapter of a relocated verse counts as this
    // chapter (R9-772, back again): after RVR1960 16:25 → WEB it holds WEB
    // Romans 14:24, which is this Romanos 16:25; without this, switching back
    // left the WEB voice under the RVR1960 text. Only in the pass where the
    // reader lands (a switch here, or arriving at Romanos 16 already switched
    // elsewhere or remounted, revLV #1 of 8d7227aa): WEB Romans 14 played
    // straight through, under a reader of Romanos 16 in RVR1960, must go on
    // to Romans 15 at 14:24 (revLV #1).
    const relocatedHere =
      audioBoundToReader || !readerLanded
        ? null
        : relocatedIntoChapter(
            displayedLocation,
            audioEngineVerses[audioState.currentVerseIndex],
          );
    if (
      !shouldResyncAudioToVersion({
        isAudioVisible,
        audioBoundToReader: audioBoundToReader || relocatedHere !== null,
        versesLength: verses.length,
        loadedVersionId,
        displayedVersionId: selectedVersion.id,
        versesVersionId,
      })
    ) {
      return;
    }
    // A LIST is the user's own queue (R9-771): its first verse can be in this
    // chapter ([Juan 3:16, Romanos 8:28]), which reads as "bound", but loading
    // the chapter would replace it. Leave a playing list alone, unless it IS
    // this chapter whole (a plan day of one reading, `isWholeChapterList`).
    if (
      audioQueueInfo.mode === 'playlist' &&
      !isWholeChapterList(audioEngineVerses, displayedLocation, listSourceCount)
    ) {
      return;
    }
    const syncKey = `${displayedLocation?.bookId}/${chapterNum}/${selectedVersion.id}`;
    if (audioVersionResyncRef.current === syncKey) return;
    audioVersionResyncRef.current = syncKey;

    // Playing for the re-sync (R9-798): sounding, starting (`isLoading`, as
    // the toggle reads it) or with a deferred play still to come (a re-sync
    // right after «Escuchar» or after another re-sync: RVR1960 → WEB → KJV).
    const wasPlaying =
      audioState.isPlaying ||
      audioState.isLoading ||
      deferredPlayRef.current !== null;
    const newAudioVerses = toAudioVerses(verses);
    // Keep the verse NUMBER being spoken, not its index (R9-746): the engine
    // still holds the old version's verses, and the new one may number the
    // chapter differently (WEB has no Acts 8:37: index 37 is 8:39 there).
    // From the other chapter, the number this chapter gives it (14:24 → 25).
    const spokenVerse =
      relocatedHere?.verse ??
      audioEngineVerses[audioState.currentVerseIndex]?.verse;
    const resumeIndex = verseIndexForNumber(
      newAudioVerses,
      spokenVerse,
      audioState.currentVerseIndex,
    );
    const resync = (
      queue: AudioVerse[],
      index: number,
      playing: boolean,
      askedAt?: number,
    ) => {
      logger.info('Re-syncing audio to switched reading version', {
        from: loadedVersionId,
        to: selectedVersion.id,
        chapter: queue[0]?.chapter,
        resumeIndex: index,
        wasPlaying: playing,
      });
      loadAudioChapter(queue);
      if (index > 0) goToVerse(index);
      // Resume in place only if it was actually narrating; a paused queue
      // stays paused at the same verse, now ready to resume in the new version.
      if (playing) deferPlay(queue, askedAt);
    };
    // The spoken verse is in ANOTHER chapter of the new version (R9-772: the
    // doxology, RVR1960 16:25 is WEB 14:24): load that chapter. The latch
    // holds until the engine reports the new version, so the effect does not
    // re-enter meanwhile. When the load lands, the world may have moved: it
    // only applies if the latch is still this one, the engine still holds
    // the queue it started from, the selected version is still this one, the
    // player is still open and this reader is still mounted; it plays only if
    // it is playing NOW. Otherwise it releases the latch and the effect
    // decides again on the live state.
    const bookId = displayedLocation?.bookId;
    const moved = missingRelocatedVerse(
      bookId,
      chapterNum,
      spokenVerse,
      newAudioVerses,
    );
    if (moved && bookId !== undefined) {
      const startQueue = audioEngineVerses;
      const versionId = selectedVersion.id;
      // R9-850 — counted before the OTHER chapter loads, not when it lands:
      // a 'background' during that load drops the deferred play (R9-845).
      // From the switch or the chapter change itself when this pass is its
      // landing (R9-852, R9-859).
      const askedAt = switchAskedAt ?? backgroundCountRef.current;
      void loadRelocatedAudio(bookId, moved, versionId).then(target => {
        if (audioVersionResyncRef.current !== syncKey) return;
        const live = liveAudioRef.current;
        if (
          !readerMountedRef.current ||
          live.engineVerses !== startQueue ||
          live.versionId !== versionId ||
          !live.isVisible
        ) {
          audioVersionResyncRef.current = null;
          return;
        }
        const playingNow =
          live.isPlaying || live.isLoading || deferredPlayRef.current !== null;
        if (target) resync(target.verses, target.index, playingNow, askedAt);
        else resync(newAudioVerses, resumeIndex, playingNow, askedAt);
      });
      return;
    }
    resync(newAudioVerses, resumeIndex, wasPlaying, switchAskedAt);
  }, [
    isAudioVisible,
    audioBoundToReader,
    verses,
    versesVersionId,
    selectedVersion.id,
    audioState.contentVersionId,
    audioState.isPlaying,
    audioState.isLoading,
    audioState.currentVerseIndex,
    audioEngineVerses,
    audioQueueInfo,
    listSourceCount,
    chapterNum,
    displayedLocation?.bookId,
    loadAudioChapter,
    goToVerse,
    deferPlay,
  ]);

  // Focus mode + audio (Sprint 81): while the engine voices THIS chapter, the
  // spotlight follows the SPOKEN verse instead of the viewport center — the
  // audio auto-scroll pins the spoken verse near the TOP, so the center-driven
  // focus dimmed the very verse being read aloud and lit one below it. Pauses
  // fall back to the scroll-centered verse via `focusTargetVerse`.
  const audioFocusVerse = audioState.isPlaying
    ? (verses[audioReaderRowIndex]?.verse ?? null)
    : null;

  // Release the arrival override (#15) once the audio engine actually moves
  // to a different verse — its OWN current index at the moment of arrival
  // doesn't count (the user navigated on purpose; only a later advance should
  // cede the spotlight back to audio).
  const prevAudioVerseIndexRef = useRef(audioState.currentVerseIndex);
  useEffect(() => {
    if (
      arrivalFocusVerse !== null &&
      audioState.currentVerseIndex !== prevAudioVerseIndexRef.current
    ) {
      // R9-929 — as a drag does: a reload of this route (a version change)
      // then leaves the arrival alone.
      arrivalDismissedRef.current = true;
      setArrivalFocusVerse(null);
    }
    prevAudioVerseIndexRef.current = audioState.currentVerseIndex;
  }, [audioState.currentVerseIndex, arrivalFocusVerse]);

  // Latch: the chapter the reader was showing WHILE the engine played that
  // same chapter. Only a chapter the user actually listened to from here can
  // be followed out of, so a manual jump near the playing chapter never drags
  // the reader along. Re-arms automatically after each follow (displayed and
  // engine line up again on the new chapter).
  const audioSyncedChapterRef = useRef<ChapterLocation | null>(null);
  useEffect(() => {
    if (
      isAudioVisible &&
      sameChapterLocation(displayedLocation, audioEngineLocation)
    ) {
      audioSyncedChapterRef.current = displayedLocation;
    }
  }, [isAudioVisible, displayedLocation, audioEngineLocation]);

  // One replace per engine chapter — the effect can re-run with the same
  // engine location (focus flips, re-renders) before the new route mounts.
  // Reset whenever the displayed chapter changes: expo-router can REUSE this
  // screen instance across navigations (deep-link / replace land as new params
  // on the same component), and a stale handled-location from a previous
  // chapter would silently block the next follow.
  const followHandledRef = useRef<ChapterLocation | null>(null);
  useEffect(() => {
    followHandledRef.current = null;
  }, [displayedLocation]);
  useEffect(() => {
    if (!audioEngineLocation) return;
    if (
      !shouldReaderFollowAudio({
        enabled: readerFollowsAudio,
        focused: screenFocused,
        immersiveOpen: immersiveModeActive,
        displayed: displayedLocation,
        engine: audioEngineLocation,
        syncedWith: audioSyncedChapterRef.current,
      })
    ) {
      return;
    }
    if (sameChapterLocation(followHandledRef.current, audioEngineLocation)) {
      return;
    }
    const targetBook = getBookById(audioEngineLocation.bookId);
    if (!targetBook) return;
    followHandledRef.current = audioEngineLocation;

    const title = localizedChapterReference(audioEngineVerses[0], language);
    // A silent route swap isn't announced to screen readers — name the chapter.
    AccessibilityInfo.announceForAccessibility(
      t.audio.immersive.chapterAdvanced.replace('{{chapter}}', title),
    );
    logger.info('Reader following continuous audio into next chapter', {
      component: 'VerseReadingScreen',
      bookId: audioEngineLocation.bookId,
      chapter: audioEngineLocation.chapter,
    });
    router.replace(
      `/verse/${targetBook.name}/${audioEngineLocation.chapter}` as never,
    );
  }, [
    audioEngineLocation,
    displayedLocation,
    readerFollowsAudio,
    screenFocused,
    immersiveModeActive,
    audioEngineVerses,
    language,
    router,
    t,
    toast,
  ]);

  // R9-562 — the picker's ✕ removes the whole row, and a highlight's note and
  // category live in that row: they went with it at the first tap, with no
  // confirm and no undo, from a control whose visible purpose is the colour.
  // When a selected highlight carries a note or a category, ask first and
  // name what goes with it; a bare colour still goes in one tap.
  async function requestRemoveHighlight() {
    if (!highlightService || selectedVerses.size === 0) return;
    // R9-885 — the first verse's place in its chain is taken at the tap,
    // before the reads: a colour tapped during them waits there, and reaches
    // each next verse after the removal did (both walk the selection in the
    // same order). Only the first: a colour tapped BEFORE the ✕, still on
    // the first verse, has not reached the next ones yet, and the removal
    // got ahead of it there (the first verse removed, the rest coloured).
    // Given up before the confirm opens: no place waits on it.
    const [first] = selectedVerses;
    const holds = new Map<number, VerseTurnHold>([
      [
        first,
        highlightService.holdVerseTurn(
          `${canonicalBook}:${chapterNum}:${first}`,
        ),
      ],
    ]);
    const releaseHolds = () => holds.forEach(hold => hold.release());
    const lossy: Highlight[] = [];
    try {
      // R9-898 — a note or a category the gallery is saving on the first
      // verse (its edit, ahead of this place in the chain) is read once
      // written: read before, the removal saw none and went ahead without
      // asking, over what was just saved. With none ahead, nothing waits.
      const ahead = holds.get(first)?.ready;
      if (ahead) await ahead;
      for (const num of selectedVerses) {
        const row = await highlightService.getHighlightByVerse(
          `${canonicalBook}:${chapterNum}:${num}`,
        );
        if (row && (row.note?.trim() || row.category)) lossy.push(row);
      }
    } catch (err) {
      releaseHolds();
      logger.error('Error reading highlights before removal', err as Error, {
        component: 'VerseReadingScreen',
      });
      return;
    }
    if (lossy.length === 0) {
      try {
        await handleApplyHighlight(null, holds);
      } finally {
        releaseHolds();
      }
      return;
    }
    releaseHolds();
    // R9-960 — the reader left this chapter during the reads: its confirm
    // is not opened over another one (nor its selection removed from there).
    if (highlightChapterRef.current !== `${canonicalBook}:${chapterNum}`) {
      return;
    }
    let message: string;
    if (lossy.length > 1) {
      message = t.highlights.deleteLosesMany.replace(
        '{{count}}',
        String(lossy.length),
      );
    } else {
      const row = lossy[0];
      const parts = [t.highlights.deleteMessage];
      const note = row.note?.trim();
      if (note) {
        parts.push(
          t.highlights.deleteLosesNote.replace(
            '{{note}}',
            truncateVerse(note, 80),
          ),
        );
      }
      if (row.category) {
        parts.push(
          t.highlights.deleteLosesCategory.replace(
            '{{category}}',
            t.highlights.categories[row.category] ?? row.category,
          ),
        );
      }
      message = parts.join(' ');
    }
    removalTargetRef.current = {
      key: `${canonicalBook}:${chapterNum}`,
      selection: selectedVerses,
    };
    setHighlightRemovalConfirm(message);
  }

  // Apply or remove a highlight color on the selected verses
  // R9-885 — `holds`: the places the ✕ took at its tap, per verse.
  // R9-960 — `selection`: the verses to act on; the confirm of the ✕ passes
  // the selection of the ✕'s tap (by default, this render's).
  async function handleApplyHighlight(
    color: HighlightColor | null,
    holds?: Map<number, VerseTurnHold>,
    selection: Set<number> = selectedVerses,
  ) {
    if (!highlightService || selection.size === 0) return;
    haptics.tap();
    const nums = Array.from(selection);
    const chapterKey = `${canonicalBook}:${chapterNum}`;
    // S236 (D24) — the selection this tap acted on. When the writes end, the
    // selection and the picker are closed only if they are still these: the
    // reader may have selected other verses (here or in another chapter)
    // while a write waited for its turn. The same snapshot as `nums` (by
    // default THIS render's `selectedVerses`), not the ref: the
    // ✕ calls this after its reads (`requestRemoveHighlight`), with the
    // closure of its tap; a selection made during those reads is already in
    // the ref, and taken from there it was cleared at the end.
    const tapSelection = selection;
    // S236 (D20, D24) — each verse is painted with what was saved, right when
    // ITS write resolves, onto the paint as it is then (not a copy taken at
    // the tap). Not at the end, all together: while this apply waits for a
    // later verse's turn, another apply can save and paint a newer colour on
    // a verse this one already wrote, and a late repaint put the old one
    // back. A verse whose write rejects is not painted.
    const paintVerse = (num: number, c: string | null) => {
      // The reader moved on to another chapter: this verse is not shown (its
      // load reads it from the store when the reader comes back).
      if (highlightChapterRef.current !== chapterKey) return;
      setVerseHighlights(prev => {
        const next = new Map(prev);
        if (c === null) next.delete(num);
        else next.set(num, c);
        return next;
      });
    };
    // R8 (S237c) — every write counts for the chapter's load once it settles
    // (before its paint), saved or not: a write that rejects may have
    // changed the row (its queue or its read back failed after the SQL).
    // D30-1 (S237d) — and, in the same step, a write that saved leaves the
    // colour it left on verse `num` (`saved`) in the chapter's trail: what
    // the load lays on a read older than it (see the load effect). This is
    // the one place the count goes up (apply, remove, the ✕ and its
    // confirm all come here).
    const counted = <T,>(
      num: number,
      write: Promise<T>,
      saved: (result: T) => string | null,
    ) => {
      const bump = () => {
        const writes = highlightWritesRef.current;
        const count = (writes.get(chapterKey) ?? 0) + 1;
        writes.set(chapterKey, count);
        return count;
      };
      return write.then(
        result => {
          const count = bump();
          const trails = highlightTrailRef.current;
          const trail = trails.get(chapterKey) ?? new Map();
          trail.set(num, {write: count, color: saved(result)});
          trails.set(chapterKey, trail);
          return result;
        },
        (err: unknown) => {
          bump();
          throw err;
        },
      );
    };
    const engine = getSyncEngine();
    try {
      for (const num of nums) {
        // Key highlights (and their Firestore doc id) on the canonical book so
        // the same verse highlights/unhighlights consistently across versions
        // and nav paths (Sprint 58).
        const verseId = `${canonicalBook}:${chapterNum}:${num}`;
        if (color === null) {
          // The service snapshots the current highlight (if any) before
          // removing it, so the tombstone can carry the verse identity to
          // other devices. R9-866 (round 2) — and queues it in the verse's
          // step: a colour tapped just before is queued first.
          await counted(
            num,
            highlightService.clearHighlight(
              verseId,
              existing =>
                engine?.queueDelete(
                  'highlights',
                  verseId,
                  existing ? buildHighlightRemotePayload(existing) : undefined,
                ),
              holds?.get(num),
            ),
            () => null,
          );
          paintVerse(num, null);
        } else {
          // R9-44 — recoloring a verse that ALREADY has a highlight must not
          // touch the category/note the reader wrote on it (nor reset its
          // created_at). `addHighlight` is an INSERT OR REPLACE against the
          // UNIQUE(verse_id) constraint, so calling it here with only the
          // colour wrote NULL over both columns — silently, with no prompt,
          // from a picker that doesn't even show that the verse has a note.
          // An existing highlight gets a colour-only UPDATE instead.
          // R9-866 — and «update or create» is decided after the wait for
          // its turn (R9-843), not before: read here, a delete tapped just
          // before still had its row, and the UPDATE found none.
          // R9-866 (round 2) — queued inside the verse's step, so a delete
          // tapped right after is queued after it.
          const stored = await counted(
            num,
            highlightService.setHighlightColor(
              verseId,
              canonicalBook,
              chapterNum,
              num,
              color,
              row =>
                engine?.queueWrite(
                  'highlights',
                  verseId,
                  buildHighlightRemotePayload(row),
                ),
            ),
            saved => (saved ? saved.color : null),
          );
          // R9-884 — paint what was saved, not the tap: the row handed back
          // can be a newer copy of another device (its colour), and with no
          // row (a remote delete took it) nothing is painted. A rejection
          // (the write failed) leaves the paint as it was (the catch).
          paintVerse(num, stored ? stored.color : null);
        }
      }
      // Highlight milestones used to unlock only on the NEXT reading event;
      // one check per apply covers every verse just written (the count is a
      // live table count). Removals need no check — unlocks never revert.
      if (color !== null) {
        achievementService
          ?.trackHighlight()
          .then(notifyAchievements)
          .catch(() => undefined);
      }
    } catch (err) {
      // S236 (VISTOS de la 221) — the verses before the one that rejected
      // ARE saved and were painted as each resolved; the failed one keeps
      // its paint.
      logger.error('Error applying highlight', err as Error, {
        component: 'VerseReadingScreen',
      });
    }
    if (
      highlightChapterRef.current === chapterKey &&
      selectedVersesRef.current === tapSelection
    ) {
      setShowHighlightPicker(false);
      clearSelection();
    }
  }

  // Get selected verses as text
  function getSelectedVersesText(): string {
    const sortedNums = Array.from(selectedVerses).sort((a, b) => a - b);
    const selectedVersesData = sortedNums
      .map(num => verses.find(v => v.verse === num))
      .filter(Boolean) as BibleVerse[];

    const reference = `${localizedBookName} ${chapterNum}:${formatVerseList(
      sortedNums,
    )}`;

    const versesText = selectedVersesData
      .map(v => `${v.verse}. ${v.text}`)
      .join('\n');

    return `"${versesText}"\n\n— ${reference} (${selectedVersion.abbreviation})`;
  }

  // Get verses text for image creator (without extra quotes or reference)
  function getImageVersesText(): string {
    const sortedNums = Array.from(selectedVerses).sort((a, b) => a - b);
    const selectedVersesData = sortedNums
      .map(num => verses.find(v => v.verse === num))
      .filter(Boolean) as BibleVerse[];

    return selectedVersesData
      .map(
        v =>
          `${v.verse}. ${v.text.replace(/^["'«„]/, '').replace(/["'»“]$/, '')}`,
      )
      .join('\n\n');
  }

  // Reference label for the selected verses, e.g. "John 3:16" or "John 3:16-18"
  function getSelectedReference(): string {
    return buildPassageReference(
      localizedBookName,
      chapterNum,
      Array.from(selectedVerses),
    );
  }

  // Copy selected verses
  async function handleCopySelected() {
    if (selectedVerses.size === 0) return;
    haptics.tap();
    await Clipboard.setStringAsync(getSelectedVersesText());
    toast.success(t.verse.verseCopied);
    clearSelection();
  }

  // Open Immersive from a MANUAL tap (#7): snapshot wherever the audio engine
  // actually is right now, even if it has silently diverged onto a different
  // chapter (continuous playback) — see resolveImmersiveOpen. R9-818: a
  // verse being STARTED there (speak sent, onStart not back) counts as
  // playing, as this reader's «Pausar» reads it (R9-798): the immersive
  // opens on that chapter and binds, as when it already sounds. It read
  // `isPlaying` alone, opened here unbound and offered «Escuchar».
  function openImmersiveFollowingAudio() {
    setImmersiveOpen(
      resolveImmersiveOpen({
        readerVerses: verses,
        audioEngineVerses,
        audioBoundToReader,
        audioIsPlaying: audioState.isPlaying || audioState.isLoading,
        isAudioVisible,
        engineVerseIndex: audioState.currentVerseIndex,
        readerRowIndex: audioReaderRowIndex,
        versionAbbr: selectedVersion.abbreviation,
      }),
    );
    setImmersiveModeActive(true);
  }

  // Open Immersive right as THIS reader's own chapter starts narrating (#7):
  // the caller already knows the exact verse it just told the engine to play,
  // synchronously — the engine's own state (audioState.currentVerseIndex)
  // hasn't caught up yet at this point, so resolveImmersiveOpen would read a
  // stale value here instead.
  function openImmersiveOnThisChapter(startIndex: number) {
    setImmersiveOpen({verses, startIndex});
    setImmersiveModeActive(true);
  }

  // Share selected verses
  async function handleShareSelected() {
    if (selectedVerses.size === 0) return;
    haptics.tap();
    try {
      await Share.share({message: getSelectedVersesText()});
      clearSelection();
    } catch (error) {
      logger.error('Error sharing verses', error as Error, {
        component: 'VerseReadingScreen',
        action: 'handleShareSelected',
      });
    }
  }

  // Start narration from the FIRST selected verse ("Listen from here"). Loads
  // this chapter into the engine and seeks to the chosen verse, then plays —
  // reusing startAudioPlayback's load → goToVerse → delayed play pattern (the
  // delay lets loadChapter's refs settle so play() reads the seeked index).
  function handleListenFromSelected() {
    if (firstSelectedVerse == null || verses.length === 0) return;
    const startIndex = verses.findIndex(v => v.verse === firstSelectedVerse);
    if (startIndex < 0) return;
    haptics.press();
    const queue = toAudioVerses(verses);
    loadAudioChapter(queue);
    goToVerse(startIndex);
    deferPlay(queue);
    if (readerPrefs.autoImmersiveOnListen)
      openImmersiveOnThisChapter(startIndex);
    clearSelection();
  }

  // R9-900 — a favorite save of the reader, and what its failure leaves.
  // «Agregar a colección» on a verse whose save was still running set the
  // target and waited for the favorite (the provider skips a save in
  // flight); when that save failed, the target stayed set with the sheet
  // never shown, and the sheet opened by itself the next time the verse
  // became a favorite. Nothing is on its way any more: drop that target.
  // The failure used to reject out of the press handler (nothing caught it,
  // nothing told the user); the provider logs it. `false` stops the caller
  // where the throw stopped it.
  async function addFavoriteFromReader(verse: BibleVerse): Promise<boolean> {
    try {
      await addFavorite(verse, 'other', 5);
      return true;
    } catch {
      const verseId = favoriteVerseId(
        canonicalBookName(verse.book),
        verse.chapter,
        verse.verse,
      );
      setCollectionVerseId(current => (current === verseId ? null : current));
      return false;
    }
  }

  // Favorite selected verses (save individually for indicators)
  async function handleFavoriteSelected() {
    if (selectedVerses.size === 0) return;
    haptics.press();

    const sortedNums = Array.from(selectedVerses).sort((a, b) => a - b);
    const selectedVersesData = sortedNums
      .map(num => verses.find(v => v.verse === num))
      .filter(Boolean) as BibleVerse[];

    for (const verse of selectedVersesData) {
      if (!(await addFavoriteFromReader(verse))) return;
    }

    // R9-914 — the hearts come from the favorites list (the effect on
    // `favorites`), as in R9-909: a verse whose save was still in flight is
    // skipped by the provider, and a heart set here stayed after that save
    // failed («Quitar de favoritos» on no favorite; its tap saved one).
    clearSelection();
  }

  // Add the FIRST selected verse to a collection (Sprint 68). A collection is a
  // favorite tag, so the verse must be a favorite first — favorite it on demand
  // if it isn't one, then open the AddToCollectionSheet keyed to its canonical
  // verseId (the sheet resolves the live favorite and edits its tags). Operating
  // on the first selected verse keeps the dense selection bar simple.
  async function handleAddToCollectionSelected() {
    if (selectedVerses.size === 0) return;
    haptics.tap();

    const firstNum = Array.from(selectedVerses).sort((a, b) => a - b)[0];
    const verse = verses.find(v => v.verse === firstNum);
    if (!verse) return;

    const verseId = favoriteVerseId(
      canonicalBookName(verse.book),
      verse.chapter,
      verse.verse,
    );
    // R9-909 — the heart beside the verse comes from the favorites list (the
    // effect on `favorites`), not from here: with the verse's save still in
    // flight the provider skips this one and resolves, and a heart set here
    // stayed after that save failed («Quitar de favoritos» on no favorite).
    if (!favorites.some(f => f.verseId === verseId)) {
      if (!(await addFavoriteFromReader(verse))) return;
    }

    setCollectionVerseId(verseId);
    setShowOverflow(false);
    clearSelection();
  }

  // The heart beside a verse: removes its favorite (it never saves one)
  async function handleToggleSingleFavorite(verseObj: BibleVerse) {
    haptics.press();

    const verseCanonicalBook = canonicalBookName(verseObj.book);
    const existingFav = favorites.find(
      f =>
        canonicalBookName(f.book) === verseCanonicalBook &&
        f.chapter === verseObj.chapter &&
        f.verse === verseObj.verse,
    );

    if (existingFav) {
      // R9-658 — the favorite goes with its note (a migrated bookmark's
      // label, shown nowhere else) and its collections; the toast did not
      // bring them back. With either, ask first and name them.
      const losses = favoriteRemovalLosses(existingFav, t.favorites);
      if (losses) {
        setFavoriteRemoval({
          id: existingFav.id,
          message: `${t.favorites.deleteMessage} ${losses}`,
        });
        return;
      }
      await removeFavorite(existingFav.id);
      toast.info(t.verse.removedFromFavorites || 'Eliminado de favoritos');
    }
    // R9-914 — no favorite behind the heart: it mounts only on a verse
    // number of this chapter's favorites and reads «Quitar de favoritos»,
    // so a tap here must not save one. It used to (a heart left over by a
    // failed save; until R9-918, the rows of the last chapter under the
    // hearts of a chapter whose load failed). No known path reaches it now:
    // kept as a defence.
  }

  // Add note to selected verses (joined)
  async function handleNoteSelected() {
    if (selectedVerses.size === 0) return;

    const sortedNums = Array.from(selectedVerses).sort((a, b) => a - b);
    const selectedVersesData = sortedNums
      .map(num => verses.find(v => v.verse === num))
      .filter(Boolean) as BibleVerse[];

    if (selectedVersesData.length === 0) return;

    const joinedText = selectedVersesData
      .map(v => `${v.verse}. ${v.text}`)
      .join('\n');

    // Check if a note already exists for this verse range (using first verse as key)
    const firstVerse = selectedVersesData[0];
    const existingNote = await bibleDB.getNoteForVerse(
      firstVerse.book,
      firstVerse.chapter,
      firstVerse.verse,
    );

    // R9-56 — the quote's last verse, when it is a run of two or more with no
    // gap (a selection of 16 and 18 is no «16-18»).
    const lastVerse = selectedVersesData[selectedVersesData.length - 1];
    const isRun =
      selectedVersesData.length > 1 &&
      lastVerse.verse - firstVerse.verse === selectedVersesData.length - 1;

    const noteVerse = {
      ...firstVerse,
      text: joinedText, // Temporary override for display in modal
      verseEnd: isRun ? lastVerse.verse : null,
      // R9-691 — the verses whose text the sheet shows: its header and the
      // shared image name all of them («16-18», or «16,18» with a gap).
      verseNums: selectedVersesData.map(v => v.verse),
    };
    setSelectedVerseForNote(noteVerse);

    if (existingNote) {
      setNoteText(existingNote.note);
    } else {
      setNoteText('');
    }
    setEditingNote(existingNote);

    setNoteModalVisible(true);
    noteSheetNow({
      visible: true,
      verse: noteVerse,
      text: existingNote ? existingNote.note : '',
      editing: existingNote,
    });
    clearSelection();
  }

  // Cross-reference jump used by inline-linked book/chapter:verse spans
  // inside the rendered verse text (see #8 of the Sprint-17 plan).
  function jumpToReference(ref: ParsedReference) {
    haptics.selection();
    jumpStackRef.current.push({
      book,
      chapter: chapterNum,
      verse: highlightVerse,
    });
    const base = `/verse/${ref.book.name}/${ref.chapter}`;
    router.push(
      (ref.verse !== undefined ? `${base}?verse=${ref.verse}` : base) as never,
    );
  }

  function openChapterSelector() {
    haptics.tap();
    router.push(`/chapter/${book}` as never);
  }

  function navigateChapter(direction: 'prev' | 'next') {
    if (!bookInfo) return;

    // Stay within the book when possible; otherwise flow across the book
    // boundary so the reader works as a continuous Genesis→Revelation scroll
    // (the last chapter of a book leads into chapter 1 of the next book, and
    // chapter 1 leads back to the previous book's final chapter).
    let targetBook = book;
    let newChapter = chapterNum + (direction === 'next' ? 1 : -1);

    if (newChapter < 1) {
      const prevBook = getBookById(bookInfo.id - 1);
      if (!prevBook) {
        haptics.warning();
        toast.warning(t.app.firstChapterMessage);
        return;
      }
      targetBook = prevBook.name;
      newChapter = prevBook.chapters;
    } else if (newChapter > bookInfo.chapters) {
      const nextBook = getBookById(bookInfo.id + 1);
      if (!nextBook) {
        haptics.warning();
        toast.warning(t.app.endOfBookMessage);
        return;
      }
      targetBook = nextBook.name;
      newChapter = 1;
    }

    haptics.tap();
    router.replace(`/verse/${targetBook}/${newChapter}` as never);
  }

  // 👉 Swipe left/right to change chapter (opt-in, default off — toggled from
  // the reader's own preferences sheet, ReaderPreferencesSheet). The Pan
  // handler's `hitSlop` excludes the outer edge strip on each side so it
  // never claims the same touches as the Android system back-gesture; see
  // chapterSwipeGesture for the pure distance/velocity/edge policy this
  // wraps. Reuses `navigateChapter` — the exact function the
  // Anterior/Siguiente header buttons call — so a swipe and a button tap
  // behave identically at book boundaries (friendly toast, no navigation)
  // instead of duplicating that logic.
  const chapterSwipeEdgeInsetDp = useMemo(
    () => chapterSwipeEdgeInset(windowWidth),
    [windowWidth],
  );
  const chapterSwipeGesture = Gesture.Pan()
    .enabled(readerPrefs.swipeChapterNavigation)
    .activeOffsetX([-20, 20])
    .failOffsetY([-12, 12])
    .hitSlop({left: -chapterSwipeEdgeInsetDp, right: -chapterSwipeEdgeInsetDp})
    .onEnd(event => {
      const action = resolveChapterSwipe({
        translationX: event.translationX,
        velocityX: event.velocityX,
      });
      if (!action) return;
      runOnJS(navigateChapter)(action === 'next' ? 'next' : 'prev');
    });

  // Start Audio Bible playback
  async function startAudioPlayback(options?: {announceResume?: boolean}) {
    const announceResume = options?.announceResume ?? true;
    if (verses.length === 0) return;
    // R9-845 — the ask: a 'background' from here on (the saved position and
    // the relocated chapter are read first) drops the deferred play.
    const askedAt = backgroundCountRef.current;

    try {
      haptics.press();
    } catch (_err) {
      // Ignore
    }

    // Convert BibleVerse to AudioVerse format (shared with the immersive reader's
    // listen path so both entry points coerce fields identically).
    const audioVerses: AudioVerse[] = toAudioVerses(verses);

    // Premium "Continue listening": resume where the user last was in THIS
    // chapter. Free users always start at verse 1 (unchanged behaviour). The
    // saved book is matched by language-agnostic id so it survives a version /
    // UI-language switch, and the saved verse NUMBER is looked up in the
    // freshly loaded chapter (R9-746: a version with a different verse count
    // or a missing verse resumes on that number, else the next one).
    // Read the saved position BEFORE loadChapter — loading resets the player to
    // verse 0 and the persist effect would overwrite our saved index first.
    let resumeIndex = 0;
    // The queue to load: this chapter, or the one this version places the
    // saved verse in (R9-772, below).
    let queue = audioVerses;
    if (isPremium) {
      const saved = await getLastPosition();
      const savedBookInfo = saved ? getBookByName(saved.book) : null;
      if (
        saved &&
        savedBookInfo?.id === bookInfo?.id &&
        saved.chapter === chapterNum &&
        saved.verseIndex > 0
      ) {
        // By verse NUMBER (R9-746): the position may come from a version that
        // numbers this chapter differently (RVR1960 Acts 8:38 is index 37;
        // in WEB, without 8:37, index 37 is 8:39).
        resumeIndex = verseIndexForNumber(
          audioVerses,
          saved.verse,
          saved.verseIndex,
        );
        // A verse this version places in ANOTHER chapter (R9-772: saved on
        // RVR1960 16:25, the doxology is WEB 14:24): resume there.
        const moved = missingRelocatedVerse(
          bookInfo?.id,
          chapterNum,
          saved.verse,
          audioVerses,
        );
        const target =
          moved && bookInfo
            ? await loadRelocatedAudio(bookInfo.id, moved, selectedVersion.id)
            : null;
        if (target) {
          queue = target.verses;
          resumeIndex = target.index;
        }
      }
    }

    loadAudioChapter(queue);

    if (resumeIndex > 0) {
      goToVerse(resumeIndex);
      const resumeVerse = queue[resumeIndex];
      // Silenced for the auto-resume deep link (below): that path fires with
      // no preceding tap, so the toast's Modal (see the reader-follow-toast
      // fix above) would block whatever control the user is actually trying
      // to reach right as playback starts. A direct tap on the play button
      // keeps the toast — it's the useful, non-redundant case.
      if (resumeVerse && announceResume) {
        toast.info(
          t.audio.resume.toast.replace(
            '{{ref}}',
            `${localizedBookName} ${resumeVerse.chapter}:${resumeVerse.verse}`,
          ),
        );
      }
    }

    // Small delay before playing to ensure loading is complete in context
    // (and that the resume index has propagated to the player's state ref).
    // R9-798 (W1): not over a tap in that window (`deferPlay`).
    deferPlay(queue, askedAt);

    // Opt-in "auto-immersive on listen" (Sprint 77): opening the immersive
    // right as audio starts also BINDS it to the engine before the first ∞
    // chapter advance (the S73 follow requires an early bind).
    if (readerPrefs.autoImmersiveOnListen) {
      if (queue === audioVerses) {
        openImmersiveOnThisChapter(resumeIndex);
      } else {
        // The resume moved to another chapter (R9-772): open on the chapter
        // the engine holds, not on this one at that chapter's index.
        setImmersiveOpen({
          verses: bibleVersesFromAudio(queue, selectedVersion.abbreviation),
          startIndex: resumeIndex,
        });
        setImmersiveModeActive(true);
      }
    }
  }

  // Auto-start audio when arriving via the Home "Continue listening" card
  // (deep-linked with ?audioResume=1). Premium only; fires once, after the
  // chapter's verses have loaded, then defers to the resume logic above.
  // Reset whenever the displayed chapter changes: expo-router REUSES this
  // screen instance across navigations (see followHandledRef above), so a
  // stale "handled" flag from a previous chapter would permanently block
  // every later "Continue listening" deep link for the rest of the session.
  const audioResumeHandledRef = useRef(false);
  useEffect(() => {
    audioResumeHandledRef.current = false;
  }, [displayedLocation]);
  useEffect(() => {
    if (audioResumeHandledRef.current) return;
    if (audioResume !== '1' || !isPremium) return;
    if (loading || verses.length === 0) return;
    // Reused-instance hazard, mid-navigation flavor: right after the chapter
    // changes, `loadChapter`'s `setLoading(true)` hasn't committed yet, so
    // this can still see the PREVIOUS chapter's (non-empty) `verses` for one
    // render. Only fire once the loaded rows actually belong to the chapter
    // on screen, or this plays the old chapter and burns the latch on it.
    if (
      !sameChapterLocation(
        displayedLocation,
        chapterLocationFromVerse(verses[0]),
      )
    ) {
      return;
    }
    audioResumeHandledRef.current = true;
    void startAudioPlayback({announceResume: false});
  }, [audioResume, isPremium, loading, verses, displayedLocation]);

  // R9-621 — the status bar sits on the reading surface: it follows the
  // reading theme, not the app's (nobody set it: always white icons). Only
  // while focused: a screen pushed on top gets its own back. Shared by the
  // loading view (painted with the reading background too), so entering the
  // reader or changing chapter doesn't flash the white default.
  const readerStatusBar = screenFocused ? (
    <StatusBar barStyle={readerIsDark ? 'light-content' : 'dark-content'} />
  ) : null;

  // R9-919 — a book the route doesn't know (a broken link) has no chapter to
  // load: the spinner turned forever. Say so, with the words the chapter list
  // already uses for it (no new text).
  if (!bookInfo) {
    return (
      <View
        style={[
          styles.loadingContainer,
          {backgroundColor: effectiveColors.background},
        ]}>
        {readerStatusBar}
        <Text style={{color: effectiveColors.text}}>
          {t.bible.bookNotFound}
        </Text>
      </View>
    );
  }

  if (loading) {
    return (
      <View
        style={[
          styles.loadingContainer,
          {backgroundColor: effectiveColors.background},
        ]}>
        {readerStatusBar}
        <ActivityIndicator size="large" color={effectiveColors.primary} />
      </View>
    );
  }

  // R9-798 — the reader's play/pause buttons (header and toolbar) read a
  // verse being started (speak sent, onStart not back: ~1-2 s on a slow TTS)
  // as playing, like the mini player: «Pausar» (`t.verse.pause`), and a tap
  // pauses. They said «Audio» (`t.verse.audio`) meanwhile, against the
  // mini's «Pausar audio», and a tap
  // reloaded the chapter and spoke the same verse again.
  const audioPlayingOrStarting = audioState.isPlaying || audioState.isLoading;

  return (
    <>
      {readerStatusBar}
      <Stack.Screen
        options={{
          title: `${localizedBookName} ${chapterNum}`,
          headerStyle: {backgroundColor: bookTheme.primary},
          headerTintColor: staticColors.white,
          headerRight: () => (
            <View style={styles.headerButtons}>
              <TouchableOpacity
                onPress={() => {
                  if (audioPlayingOrStarting) {
                    pause();
                  } else {
                    startAudioPlayback();
                  }
                }}
                style={[
                  styles.headerButton,
                  audioPlayingOrStarting && {
                    backgroundColor: staticColors.glassWhite20,
                  },
                ]}
                accessibilityRole="button"
                accessibilityLabel={
                  audioPlayingOrStarting ? t.verse.pause : t.verse.audio
                }>
                <Ionicons
                  name={audioPlayingOrStarting ? 'pause' : 'play'}
                  size={24}
                  color="#FFFFFF"
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  haptics.press();
                  openImmersiveFollowingAudio();
                }}
                style={styles.headerButton}
                accessibilityRole="button"
                accessibilityLabel={t.verse.immersive}>
                <Ionicons name="expand-outline" size={24} color="#FFFFFF" />
              </TouchableOpacity>
              {/* Sprint 54: font-size A+/A- retired from the header — size now
                  lives in the "Aa" reading-preferences sheet (with size, line
                  spacing, alignment, margins, typeface and reading theme). */}
            </View>
          ),
        }}
      />

      <View
        style={[
          styles.container,
          {
            backgroundColor: effectiveColors.background,
          },
        ]}>
        {/* Navigation Bar */}
        <View
          style={[
            styles.navBar,
            {
              backgroundColor: effectiveColors.surface,
              borderBottomColor: effectiveColors.border,
              paddingTop: (insets.top || 44) + spacing['0.5'],
            },
          ]}>
          <View
            style={[styles.navSide, styles.navSideLeft, {width: navSideWidth}]}>
            <TouchableOpacity
              style={styles.navButton}
              onPress={() => navigateChapter('prev')}
              disabled={!canGoPrev}
              accessibilityRole="button"
              accessibilityState={{disabled: !canGoPrev}}
              accessibilityLabel={t.previous}
              hitSlop={NAV_HIT_SLOP}>
              <Ionicons
                name="chevron-back"
                size={24}
                color={
                  !canGoPrev
                    ? effectiveColors.textTertiary
                    : effectiveColors.primary
                }
              />
              <Text
                style={[
                  styles.navButtonText,
                  {
                    color: !canGoPrev
                      ? effectiveColors.textTertiary
                      : effectiveColors.primary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}>
                {t.previous}
              </Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.navTitleContainer}
            onPress={openChapterSelector}
            accessibilityRole="button"
            accessibilityLabel={t.bible.selectChapter}>
            <View style={styles.navTitlePill}>
              <Text
                style={[styles.navTitle, {color: effectiveColors.primary}]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}>
                {localizedBookName} {chapterNum}
              </Text>
            </View>
          </TouchableOpacity>

          <View
            style={[
              styles.navSide,
              styles.navSideRight,
              {width: navSideWidth},
            ]}>
            <TouchableOpacity
              style={styles.navButton}
              onPress={() => navigateChapter('next')}
              disabled={!canGoNext}
              accessibilityRole="button"
              accessibilityState={{disabled: !canGoNext}}
              accessibilityLabel={t.next}
              hitSlop={NAV_HIT_SLOP}>
              <Text
                style={[
                  styles.navButtonText,
                  {
                    color: !canGoNext
                      ? effectiveColors.textTertiary
                      : effectiveColors.primary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}>
                {t.next}
              </Text>
              <Ionicons
                name="chevron-forward"
                size={24}
                color={
                  !canGoNext
                    ? effectiveColors.textTertiary
                    : effectiveColors.primary
                }
              />
            </TouchableOpacity>
          </View>
        </View>

        {/* Toolbar with Audio, Immersive, Font Size */}
        <View
          style={[
            styles.toolbar,
            {
              backgroundColor: effectiveColors.surface,
              borderBottomColor: effectiveColors.border,
            },
          ]}>
          <TouchableOpacity
            style={[
              styles.toolbarButton,
              audioPlayingOrStarting && {
                backgroundColor: effectiveColors.primary + '20',
              },
            ]}
            onPress={() => {
              if (audioPlayingOrStarting) {
                pause();
              } else {
                startAudioPlayback();
              }
            }}>
            <Ionicons
              name={audioPlayingOrStarting ? 'pause' : 'play'}
              size={22}
              color={
                audioPlayingOrStarting
                  ? effectiveColors.primary
                  : effectiveColors.text
              }
            />
            <Text
              style={[
                styles.toolbarButtonText,
                {color: effectiveColors.textSecondary},
              ]}>
              {audioPlayingOrStarting ? t.verse.pause : t.verse.audio}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.toolbarButton,
              immersiveModeActive && {
                backgroundColor: effectiveColors.primary + '20',
              },
            ]}
            onPress={() => {
              haptics.tap();
              openImmersiveFollowingAudio();
            }}
            accessibilityRole="button"
            accessibilityState={{selected: immersiveModeActive}}>
            <Ionicons
              name="expand-outline"
              size={22}
              color={
                immersiveModeActive
                  ? effectiveColors.primary
                  : effectiveColors.text
              }
            />
            <Text
              style={[
                styles.toolbarButtonText,
                {
                  color: immersiveModeActive
                    ? effectiveColors.primary
                    : effectiveColors.textSecondary,
                },
              ]}>
              {t.verse.immersive}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.toolbarButton,
              focusMode && {
                backgroundColor: effectiveColors.primary + '20',
              },
            ]}
            onPress={toggleFocusMode}
            onLongPress={explainFocusMode}
            accessibilityRole="button"
            accessibilityState={{selected: focusMode}}
            accessibilityLabel={t.verse.focusMode}>
            <Ionicons
              name="scan-outline"
              size={22}
              color={focusMode ? effectiveColors.primary : effectiveColors.text}
            />
            <Text
              style={[
                styles.toolbarButtonText,
                {
                  color: focusMode
                    ? effectiveColors.primary
                    : effectiveColors.textSecondary,
                },
              ]}>
              {t.verse.focusMode}
            </Text>
          </TouchableOpacity>

          {secondaryVersion ? (
            <TouchableOpacity
              style={[
                styles.toolbarButton,
                sideBySide && {
                  backgroundColor: effectiveColors.primary + '20',
                },
              ]}
              onPress={toggleSideBySide}
              accessibilityRole="button"
              accessibilityState={{selected: sideBySide}}
              accessibilityLabel={t.verse.sideBySide}>
              <Ionicons
                name="copy-outline"
                size={22}
                color={
                  sideBySide ? effectiveColors.primary : effectiveColors.text
                }
              />
              <Text
                style={[
                  styles.toolbarButtonText,
                  {
                    color: sideBySide
                      ? effectiveColors.primary
                      : effectiveColors.textSecondary,
                  },
                ]}>
                {t.verse.dualView}
              </Text>
            </TouchableOpacity>
          ) : (
            <View
              style={styles.toolbarButton}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            />
          )}

          <TouchableOpacity
            style={[
              styles.toolbarButton,
              readerPrefsVisible && {
                backgroundColor: effectiveColors.primary + '20',
              },
            ]}
            onPress={() => {
              haptics.tap();
              setReaderPrefsVisible(true);
            }}
            accessibilityRole="button"
            accessibilityState={{selected: readerPrefsVisible}}
            accessibilityLabel={t.readerPrefs.openLabel}>
            <Ionicons
              name="text-outline"
              size={22}
              color={
                readerPrefsVisible
                  ? effectiveColors.primary
                  : effectiveColors.text
              }
            />
            <Text
              style={[
                styles.toolbarButtonText,
                {
                  color: readerPrefsVisible
                    ? effectiveColors.primary
                    : effectiveColors.textSecondary,
                },
              ]}>
              Aa
            </Text>
          </TouchableOpacity>
        </View>

        {/* Contextual hint (T: onboarding-contextual-hints) — see
            focusModeHint above for why Focus mode specifically. The wrapper
            only carries a horizontal inset (no background/border of its
            own), so it renders nothing at all while the banner is null.
            duration={0}: this sits directly above the verse ScrollView, so
            an auto-dismiss here would shift the verse text the user is
            mid-reading by ~50px on its own, unprompted. Only an explicit
            close tap dismisses it (still persists via the same dismiss()
            path) — one deliberate layout shift instead of two. */}
        <View style={styles.hintWrapper}>
          <ContextualHintBanner
            visible={focusModeHint.visible}
            onDismiss={focusModeHint.dismiss}
            message={t.contextualHints.readerFocusMode}
            duration={0}
          />
        </View>

        {/* Dual-mode controls (Sprint 66 picker + Sprint 67 swap/layout):
            choose WHICH translation sits alongside the one being read (chips,
            only when >1 companion exists), swap primary ↔ companion, and switch
            between the stacked companion and equal-weight columns. Shown
            whenever dual mode is on. A wrapping row (not a horizontal scroller)
            so the chip labels actually paint on this app. */}
        {sideBySide && secondaryVersion ? (
          <View
            style={[
              styles.secondaryPicker,
              {
                backgroundColor: effectiveColors.surface,
                borderBottomColor: effectiveColors.border,
              },
            ]}>
            <Text
              style={[
                styles.secondaryPickerLabel,
                {color: effectiveColors.textSecondary},
              ]}>
              {t.verse.dualCompanionLabel}
            </Text>
            {secondaryChoices.length > 1 ? (
              secondaryChoices.map(v => {
                const active = secondaryVersion?.id === v.id;
                return (
                  <TouchableOpacity
                    key={v.id}
                    onPress={() => changeSecondaryVersion(v.id)}
                    hitSlop={DUAL_CHIP_HIT_SLOP}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    accessibilityLabel={v.name}
                    style={[
                      styles.secondaryChip,
                      {
                        borderColor: active
                          ? effectiveColors.primary
                          : effectiveColors.border,
                        backgroundColor: active
                          ? effectiveColors.primary + '20'
                          : staticColors.transparent,
                      },
                    ]}>
                    <Text
                      style={[
                        styles.secondaryChipText,
                        {
                          color: active
                            ? effectiveColors.primary
                            : effectiveColors.textSecondary,
                        },
                      ]}>
                      {v.abbreviation}
                    </Text>
                  </TouchableOpacity>
                );
              })
            ) : (
              <Text
                style={[
                  styles.secondaryChipText,
                  {color: effectiveColors.primary},
                ]}>
                {secondaryVersion.abbreviation}
              </Text>
            )}

            {/* Swap primary ↔ companion + layout toggle */}
            <View style={styles.dualControls}>
              <TouchableOpacity
                onPress={swapPrimaryAndSecondary}
                hitSlop={DUAL_CHIP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityLabel={t.verse.swapVersions}
                style={[
                  styles.dualControlChip,
                  {borderColor: effectiveColors.border},
                ]}>
                <Ionicons
                  name="swap-horizontal"
                  size={16}
                  color={effectiveColors.textSecondary}
                />
              </TouchableOpacity>
              <TouchableOpacity
                onPress={changeDualLayout}
                hitSlop={DUAL_CHIP_HIT_SLOP}
                accessibilityRole="button"
                accessibilityState={{selected: dualLayout === 'columns'}}
                accessibilityLabel={
                  dualLayout === 'columns'
                    ? t.verse.dualLayoutStacked
                    : t.verse.dualLayoutColumns
                }
                style={[
                  styles.dualControlChip,
                  {
                    borderColor:
                      dualLayout === 'columns'
                        ? effectiveColors.primary
                        : effectiveColors.border,
                    backgroundColor:
                      dualLayout === 'columns'
                        ? effectiveColors.primary + '20'
                        : staticColors.transparent,
                  },
                ]}>
                <Ionicons
                  name={
                    dualLayout === 'columns'
                      ? 'browsers-outline'
                      : 'reorder-four-outline'
                  }
                  size={16}
                  color={
                    dualLayout === 'columns'
                      ? effectiveColors.primary
                      : effectiveColors.textSecondary
                  }
                />
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* Verses - Clean inline format. Wrapped in GestureDetector for the
            opt-in swipe-to-change-chapter gesture (disabled unless the
            preference is on; its hitSlop already excludes the outer edges,
            so it never competes with the OS back-gesture there either). */}
        <GestureDetector gesture={chapterSwipeGesture}>
          <ScrollView
            ref={scrollViewRef}
            style={styles.versesContainer}
            contentContainerStyle={[
              styles.versesContent,
              {
                // Sprint 31: horizontal padding now follows the reader's
                // margin preference; vertical bottom padding leaves room so
                // the last verses are never hidden behind the tab bar, the
                // audio mini-player or the selection action bar. The
                // selection term used to be a flat +130 fudge, which
                // undershot the bar's real footprint once the highlight
                // picker or overflow row opened (verse-selection-bar-
                // blocking fix) — now it's the bar's own measured height
                // plus a small margin so it always clears exactly.
                paddingHorizontal: readerPaddingHorizontal,
                paddingBottom:
                  insets.bottom +
                  100 +
                  (isAudioVisible ? 80 : 0) +
                  (selectedVerses.size > 0 ? selectionBarHeight + 20 : 0),
                // Sprint 96: cap + center the reading column on wide screens
                // (foldable inner display / tablet / landscape) so verse lines
                // stay a comfortable length. No-op on phones (narrower than the
                // cap). The cap includes the reader margin so the TEXT column is
                // ~READER_MAX_WIDTH regardless of the chosen margin.
                ...centeredMaxWidth(
                  READER_MAX_WIDTH + readerPaddingHorizontal * 2,
                ),
              },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            onScrollBeginDrag={() => {
              arrivalDismissedRef.current = true;
              setArrivalFocusVerse(null);
            }}
            onScrollEndDrag={persistChapterProgress}
            onMomentumScrollEnd={persistChapterProgress}
            onLayout={e => {
              viewportHeightRef.current = e.nativeEvent.layout.height;
            }}
            onContentSizeChange={(_w, h) => {
              contentHeightRef.current = h;
            }}>
            {verses.map((verse, index) => {
              const isFavorited = favoritedVerses.has(verse.verse);
              const isSelected = selectedVerses.has(verse.verse);
              const isHighlighted =
                highlightVerse &&
                parseInt(highlightVerse as string) === verse.verse;
              const isBeingRead =
                audioState.isPlaying && audioReaderRowIndex === index;
              const userHighlight = verseHighlights.get(verse.verse);
              // The words of Jesus in this verse (red-letter versions, with
              // «Palabras de Cristo» on): the body below and, with a word
              // lit, the karaoke (R9-794) paint the same spans red; over a
              // user highlight, in `onHighlight` (R9-803).
              const redLetterSpans =
                readerPrefs.redLetterWords &&
                hasRedLetterData(selectedVersion.id)
                  ? getRedLetterSpans(
                      selectedVersion.id,
                      verse.bookNumber,
                      chapterNum,
                      verse.verse,
                    )
                  : undefined;

              // Right-edge anti-clip reserve, derived SOLELY from fontSize so the
              // now-playing and idle verse measure identically (no playback
              // reflow). See the lever rationale on `paddingRight`/`marginRight`
              // in the style below.
              const rightSlack = Math.max(24, Math.round(fontSize * 0.7));
              // Half the right gutter, mirrored on the left for BOTH
              // alignments (Sprint 112 cleanup, 2026-07-28) purely to
              // balance how lopsided the margin LOOKS — the right side's
              // full reserve is untouched (that's the actual clip
              // protection, see the lever rationale below), this is
              // cosmetic.
              const leftSlack = Math.round(rightSlack / 2);

              // Over a user highlight the ink is ALWAYS `onHighlight`, also
              // while the verse is read aloud: `audioHighlight` on a fixed
              // swatch measured 1.00:1 (night on green) to 7.32:1. The verse
              // being read stays marked by its speaker icon (shape, not
              // text colour) in the left gutter.
              // R9-728 vecino — without a highlight, the verse being read
              // takes the reading theme's own `text` ink, not
              // `audioHighlight`: gold on the reading ground measured 2.00:1
              // («system», every light app theme), 4.19 paper, 4.17 musgo.
              // What still marks it: the speaker icon, 3:1 or more on the row
              // (`readIconInk`, R9-755), and the underlined karaoke word
              // (only while the voice engine reports words).
              // The row's gold tint (`verseBeingRead`) is nearly invisible
              // (1.04-1.13 against a quiet row; revisor K2, S198).
              // R9-756 vecino — the accent ink (number, link, companion
              // label) on THIS row's ground, with the row style's own
              // precedence: being read > arrived > selected > the reading
              // ground. The row being read: on its gold tint (R9-773).
              const rowAccentInk = isBeingRead
                ? beingReadAccentInk
                : isHighlighted
                  ? arrivedAccentInk
                  : isSelected
                    ? selectedAccentInk
                    : accentInk;
              const rowCompanionTextInk = isBeingRead
                ? beingReadCompanionInk
                : isHighlighted
                  ? arrivedCompanionInk
                  : isSelected
                    ? selectedCompanionInk
                    : effectiveColors.textSecondary;
              const textStyle = {
                color: userHighlight
                  ? effectiveColors.onHighlight
                  : isBeingRead
                    ? effectiveColors.text
                    : isSelected
                      ? isHighlighted
                        ? arrivedSelectedTextInk
                        : selectedTextInk
                      : effectiveColors.text,
                fontSize,
                lineHeight: fontSize * readerPrefs.lineHeightMultiplier,
                textAlign: readerPrefs.textAlign,
                fontFamily: readerFontFamily,
                // Right-edge anti-clip reserve as paddingRight (padding is
                // INSIDE the Text's own box, so it extends Android's glyph
                // clip rect — a plain marginRight only narrows the box and
                // never fully prevented the clip, across many past sprints
                // of tuning this value; see git history on `rightSlack`
                // above for that saga). Same treatment for BOTH alignments
                // as of Sprint 112: `textAlign: 'justify'` was pixel-scanned
                // on-device and found NOT to actually stretch lines flush on
                // this Android/RN build (right edges landed >100px apart) —
                // so `textBreakStrategy: 'highQuality'` (needed for real
                // inter-word justification) was buying nothing visually
                // while its denser packing occasionally overshot the reserve
                // by more than any tested padding multiple could safely
                // cover across every margin setting. Justified text now uses
                // the exact same 'simple' + paddingRight combination
                // left-align has relied on without a single clip report.
                marginRight: 0,
                paddingRight: rightSlack,
                // Cosmetic left gutter, same paddingLeft for BOTH
                // alignments (Sprint 112 cleanup, 2026-07-28): an earlier
                // pass in this same investigation tried this under
                // `highQuality` and it measurably regressed justified
                // rendering (A/B-confirmed on Génesis 4:3) — but that was
                // BEFORE the switch to `textBreakStrategy: 'simple'`
                // above. `marginLeft` (not paddingLeft) was the lever that
                // broke justify's layout math, per git history — but note
                // padding on its own is NOT a guaranteed fix either: an
                // earlier attempt at plain `paddingRight` + `marginRight: 0`
                // under `highQuality` still clipped on-device despite
                // measuring safe in logs (see git history). Both levers
                // above — padding over margin, AND 'simple' over
                // 'highQuality' — are load-bearing together; re-adding
                // paddingLeft restores the left/right balance Victor
                // approved in 1126a1a without reintroducing either risk.
                marginLeft: 0,
                paddingLeft: leftSlack,
              } as const;

              const numberStyle = {
                color: userHighlight
                  ? effectiveColors.onHighlight
                  : isBeingRead
                    ? effectiveColors.text
                    : rowAccentInk,
                fontFamily: readerFontFamilyBold,
              };

              // 🔊 Now-playing cue (Sprint 84): the speaker icon sits in this
              // verse's OWN left PADDING gutter — a small negative offset that
              // tucks it just left of the verse number, on top of the gold
              // now-playing tint (verseItem has spacing.md of left padding, the
              // reader margin adds more) — so the verse text starts flush at
              // column 0 EXACTLY like an idle verse: NO first-line indent.
              //
              // Sprint 82 instead indented only the first line with an inline
              // glyph-less spacer box. On several OEM line-break engines a
              // LEADING replacement box at the start of a wrapping paragraph
              // shifts the whole first line right by its width (~26px) and the
              // last word clips off the right edge — far more than the S83 right
              // slack (8–13px) could absorb, which is why that report persisted.
              // Dropping the spacer makes the now-playing first line measure
              // byte-for-byte like the idle verse (which never clips), and there
              // is no read↔idle reflow at all. The icon is absolute (out of
              // flow), so the side-by-side companion still never shifts.
              const nowPlayingIconStyle = {
                position: 'absolute' as const,
                // R9-42 — the 16 px gutter holds the 14 px icon: 1 px each
                // side (−15), not 0 px from the card edge (−16). Decided.
                left: -(fontSizes.sm + 1),
                top: Math.max(
                  0,
                  (fontSize * readerPrefs.lineHeightMultiplier - fontSizes.sm) /
                    2,
                ),
              };

              // One coherent screen-reader node per verse: "Verse N, <text>"
              // (overrides the noisy 🔊/number prefix), with companion text
              // appended in side-by-side so nothing is hidden from TalkBack.
              const companionForA11y =
                sideBySide && secondaryVersion
                  ? secondaryVerses.find(v => v.verse === verse.verse)?.text
                  : undefined;
              const verseA11yLabel =
                t.verse.verseA11yLabel
                  .replace('{{n}}', String(verse.verse))
                  .replace('{{text}}', verse.text) +
                (companionForA11y ? `. ${companionForA11y}` : '');

              // Equal-weight two-column dual layout (Sprint 67): primary and
              // companion sit side by side at the same font size, vs the default
              // stacked/dimmed companion.
              const dualColumns =
                sideBySide && !!secondaryVersion && dualLayout === 'columns';

              return (
                <TouchableOpacity
                  key={verse.verse}
                  activeOpacity={0.7}
                  onPress={() => toggleVerseSelection(verse.verse)}
                  accessibilityLabel={verseA11yLabel}
                  accessibilityHint={t.verse.verseA11yHint}
                  accessibilityState={{selected: isSelected}}
                  onLayout={e => {
                    verseOffsetsRef.current.set(
                      verse.verse,
                      e.nativeEvent.layout.y,
                    );
                  }}
                  style={[
                    styles.verseItem,
                    // Selection + arrive-with-highlight tints follow the active
                    // theme (Sprint 82) — they used a FIXED brand blue, so under
                    // any non-blue theme a selected/opened verse clashed. Layered
                    // before verseBeingRead so the gold now-playing tint still
                    // wins; the primary alpha (26/1A) matches the old 15%/10%.
                    isSelected && styles.verseSelected,
                    isSelected && {
                      backgroundColor:
                        effectiveColors.primary + SELECTED_ROW_TINT,
                    },
                    isHighlighted && styles.verseHighlighted,
                    isHighlighted && {
                      backgroundColor:
                        effectiveColors.primary + ARRIVED_ROW_TINT,
                      borderLeftColor: effectiveColors.primary,
                    },
                    isBeingRead && styles.verseBeingRead,
                    userHighlight && styles.verseUserHighlightRadius,
                    userHighlight && {backgroundColor: userHighlight},
                    // Reading focus/spotlight: dim the verses around the active
                    // selection (Sprint 69) and, in Focus mode, around the verse
                    // centered in the viewport (Sprint 70). Static opacity (not a
                    // fade) → reduce-motion-safe; the dimmer of the two wins, and
                    // each is a no-op when its driver is inactive. A verse the
                    // user just navigated to (#15) temporarily outranks both.
                    {
                      opacity: Math.min(
                        spotlightOpacity(verse.verse, selectedVerses),
                        focusVerseOpacity(
                          verse.verse,
                          arrivalFocusVerse ??
                            focusTargetVerse(focusedVerse, audioFocusVerse),
                          focusMode,
                        ),
                      ),
                    },
                  ]}>
                  {isHighlighted && !reduceMotion ? (
                    // "You arrived here" flash (see `arrivalPulseAnim`
                    // above) — a one-shot pulse layered OVER the static
                    // isHighlighted tint set on this row's own `style`
                    // above, not a replacement for it. Peak opacity is
                    // capped well below solid (~22%, close to the 15%/10%
                    // alpha tints already used for isSelected/isHighlighted
                    // elsewhere in this file) so it reads as a quiet settle,
                    // not a flash. Absolutely positioned +
                    // `pointerEvents="none"` so it never affects layout or
                    // taps; purely decorative.
                    <Animated.View
                      pointerEvents="none"
                      style={[
                        StyleSheet.absoluteFill,
                        styles.verseArrivalPulse,
                        {
                          backgroundColor: effectiveColors.primary,
                          opacity: arrivalPulseAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0, 0.22],
                          }),
                        },
                      ]}
                    />
                  ) : null}
                  <View
                    style={[
                      styles.verseContent,
                      dualColumns && styles.verseContentColumns,
                    ]}>
                    {/* "Now playing" cue for the verse being read aloud (Sprint
                      84). The speaker icon is absolutely placed in this verse's
                      OWN left padding gutter, just left of the verse number, so
                      the verse text starts flush at column 0 like an idle verse
                      — NO first-line indent (Sprint 82 indented the first line
                      with an inline spacer, but a leading replacement box made
                      some OEM engines clip the first line's last word; see the
                      icon-style comment above). Sprint 81 hung it as a row
                      sibling, which pushed the ENTIRE block including the
                      companion; this icon is out of flow, so nothing shifts. */}
                    {/* R9-728 vecino — over a user highlight the icon takes
                      `onHighlight` like the text: `audioHighlight` on a fixed
                      swatch measured 1.00:1 (night on green) to 7.32:1, and
                      45 of 64 swatch x reading-theme pairs under 3:1. */}
                    {isBeingRead ? (
                      <View style={nowPlayingIconStyle} pointerEvents="none">
                        <Ionicons
                          name="volume-high"
                          size={fontSizes.sm}
                          color={
                            userHighlight
                              ? effectiveColors.onHighlight
                              : readIconInk
                          }
                        />
                      </View>
                    ) : null}
                    <Text
                      style={[
                        styles.verseText,
                        textStyle,
                        dualColumns && styles.dualColumn,
                      ]}
                      // Sprint 112 (the right-edge clip saga, finally
                      // closed): 'simple' (greedy line-breaking) for BOTH
                      // alignments now, not just left-align. Left-align has
                      // used 'simple' + paddingRight since Sprint 110 and has
                      // never clipped, across every margin/font-size/verse
                      // this app's testing has ever covered — it's the one
                      // mechanism with a genuine cross-configuration safety
                      // record. Justified text used to get 'highQuality'
                      // (denser optimal packing, closer to a "justified"
                      // look) on the theory that it was needed for Android's
                      // native inter-word justification to engage — but a
                      // pixel-level scan of the actual rendered output proved
                      // `textAlign: 'justify'` is NOT stretching lines flush
                      // on this device/RN version at all (right edges landed
                      // >100px apart, not aligned), so there was never any
                      // real justification to preserve. 'highQuality' was
                      // ALSO measured + confirmed on-device (Génesis 4, both
                      // Amplios and Normales margins) to over-pack lines by
                      // an amount that scales with available width, so no
                      // fixed padding multiplier could be found that was
                      // both safe in every margin AND visually tight — 1.1x
                      // rightSlack still clipped, 1.5x was safe under Amplios
                      // but clipped under Normales. Given Victor's explicit
                      // priority ("nunca jamás" — this must never happen
                      // again) over cosmetic tightness, and since switching
                      // away from 'highQuality' costs nothing visually that
                      // wasn't already lost, 'simple' is now unconditional.
                      textBreakStrategy="simple">
                      <Text style={[styles.verseNumber, numberStyle]}>
                        {verse.verse}
                        {'  '}
                      </Text>
                      {/* Original-word marker (Ficha #13): arrived from
                        word-study with a resolved Strong's match for this
                        verse. Sits beside the verse NUMBER, not a specific
                        word — the app has no character-alignment data
                        between the original language and the rendered
                        translation, so pointing at one word would be a
                        guess dressed up as precision. Tap toggles a small
                        "globito" rendered below the verse (see after
                        verseContent). */}
                      {originalWordChip &&
                      originalWordChip.verse === verse.verse &&
                      !originalWordChipDismissed ? (
                        <Text
                          onPress={() => {
                            haptics.tap();
                            setOriginalWordPopoverOpen(o => !o);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{
                            expanded: originalWordPopoverOpen,
                          }}
                          accessibilityLabel={t.verse.originalWordMarkerHint}>
                          <View
                            style={[
                              styles.originalWordMarkerBadge,
                              {
                                backgroundColor: effectiveColors.primary + '26',
                                borderColor: effectiveColors.primary + '55',
                              },
                            ]}>
                            <Ionicons
                              name="ellipsis-horizontal"
                              size={12}
                              color={effectiveColors.primary}
                            />
                          </View>
                          {'  '}
                        </Text>
                      ) : null}
                      {/* Karaoke (Sprint 76): while the engine voices THIS
                        verse, light the spoken word with a deeper tint of
                        the audio-highlight hue. The emphasis must be
                        METRICS-NEUTRAL (Sprint 80): a bold run widens the
                        line AFTER Android measured the wrap, and the line's
                        last word clips off the right edge — background paint
                        changes no glyph advance, so nothing reflows or
                        clips. Until a boundary arrives — or when not being
                        read — falls through to the linkified body below, so
                        reference links stay tappable.
                        R9-728 vecino — over a user highlight the tint is
                        dropped for an underline (also metrics-neutral; no
                        links show while a word is lit): the tint took the
                        word under 4.5:1 (sepia on purple 3.47) and barely
                        showed on the swatch (1.00 to 1.64:1). The word keeps
                        the verse's `onHighlight` ink, 4.51:1 or more.
                        Without a highlight the word keeps the tint (it now
                        sits under the verse's `text` ink, 4.5:1 or more) and
                        is underlined too: on light reading grounds the tint
                        barely differs from the row (1.22:1 «system» light,
                        1.44 to 1.47 paper, sepia, musgo).
                        R9-794 — with a word lit the words of Jesus stay red
                        (the same spans as the body below); the lit word
                        itself keeps the row's own ink, `text`, or
                        `onHighlight` over a user highlight (red on the
                        word's tint fell under 4.5:1 on 24 of 40 surfaces).
                        Over a user highlight no span goes red here: the row
                        keeps `onHighlight`, as before R9-794 (red on a
                        swatch measured 1.07 to 2.63:1 on the dark themes). */}
                      <KaraokeText
                        text={verse.text}
                        verseIndex={
                          isBeingRead ? audioState.currentVerseIndex : index
                        }
                        active={isBeingRead}
                        redLetterSpans={
                          userHighlight ? undefined : redLetterSpans
                        }
                        redLetterStyle={{color: effectiveColors.redLetter}}
                        wordStyle={
                          userHighlight
                            ? styles.karaokeWordOverHighlight
                            : [
                                styles.karaokeWordOverHighlight,
                                {
                                  backgroundColor:
                                    effectiveColors.audioHighlight + '4D',
                                },
                              ]
                        }>
                        {/* Linkify inline references ("Isaías 53:5",
                          "John 3:16") inside the verse text so they become
                          tappable jumps, and — reading a version with
                          red-letter data (WEB, RVR1960) with the "Palabras
                          de Cristo" preference on — tint Jesus's own words
                          red (Phase 2 of the red-letter feature). A
                          cross-reference link always wins its color/tap
                          affordance over red-letter (mergeRedLetterSpans'
                          own rule), so only the non-link runs ever paint red. */}
                        {(() => {
                          const segments = linkifyReferences(verse.text);
                          if (
                            segments.length === 1 &&
                            !segments[0].ref &&
                            !redLetterSpans?.length
                          ) {
                            return verse.text;
                          }
                          // R9-728 — over a user highlight the swatch is a
                          // FIXED colour, not the theme's ground: the link
                          // takes `onHighlight` (the verse text's own ink
                          // there, legible on every swatch) and keeps its
                          // underline (`crossRefLink`) as what tells it apart.
                          // `primaryDark` fell under 4.5:1 on one or more
                          // swatches in most themes (Océano light: 4 of 8),
                          // not in all (midnight light: none).
                          const linkColor = userHighlight
                            ? effectiveColors.onHighlight
                            : rowAccentInk;
                          const runs = redLetterSpans?.length
                            ? mergeRedLetterSpans(
                                verse.text,
                                segments,
                                redLetterSpans,
                              )
                            : segments.map(seg => ({
                                ...seg,
                                isRedLetter: false,
                              }));
                          return runs.map((run, i) =>
                            run.ref ? (
                              <Text
                                key={i}
                                onPress={() => jumpToReference(run.ref!)}
                                accessibilityRole="link"
                                style={[
                                  styles.crossRefLink,
                                  {color: linkColor},
                                ]}>
                                {run.text}
                              </Text>
                            ) : run.isRedLetter ? (
                              // R9-803 — over a user highlight the words of
                              // Jesus take `onHighlight`, like the rest of the
                              // verse, also at rest (Victor, 2026-12-02): red
                              // on a swatch measured 1.07 to 2.63:1 on the dark
                              // themes and under 4.5:1 on 3 to 6 of the 8
                              // swatches on the light ones. There the red
                              // letter no longer shows, knowingly.
                              <Text
                                key={i}
                                style={{
                                  color: userHighlight
                                    ? effectiveColors.onHighlight
                                    : effectiveColors.redLetter,
                                }}>
                                {run.text}
                              </Text>
                            ) : (
                              run.text
                            ),
                          );
                        })()}
                      </KaraokeText>
                    </Text>
                    {/* Side-by-side companion: the matching verse from the other
                      version. In STACKED layout it sits below the primary one,
                      smaller/dimmer, as supporting context. In COLUMNS layout
                      it sits in an equal-weight column at the SAME font size, so
                      neither reads as secondary (Sprint 67). The tap on this
                      region is harmless — selection still targets the primary
                      verse via the outer Touchable. */}
                    {sideBySide && secondaryVersion
                      ? (() => {
                          const companion = secondaryVerses.find(
                            v => v.verse === verse.verse,
                          );
                          if (!companion) return null;
                          // R9-756 vecino — the companion's label (10 px
                          // bold) is text: the row's accent ink, and over a
                          // highlight the verse's own `onHighlight`, like the
                          // number. In `primary` it measured 3.30 (forest
                          // light), 3.56 (sunset light), 3.41 (paper) on a
                          // quiet row, and under 4.5:1 on some swatch in
                          // every theme (night on yellow 2.02).
                          const companionLabelInk = userHighlight
                            ? effectiveColors.onHighlight
                            : rowAccentInk;
                          if (dualColumns) {
                            return (
                              <View
                                style={[
                                  styles.dualColumn,
                                  styles.dualColumnCompanion,
                                  {borderLeftColor: effectiveColors.border},
                                ]}>
                                <Text
                                  style={[
                                    styles.sideBySideLabel,
                                    {color: companionLabelInk},
                                  ]}>
                                  {secondaryVersion.abbreviation}
                                </Text>
                                <Text
                                  style={[
                                    styles.verseText,
                                    textStyle,
                                    {
                                      color: userHighlight
                                        ? effectiveColors.onHighlight
                                        : effectiveColors.text,
                                    },
                                  ]}
                                  textBreakStrategy="simple">
                                  {companion.text}
                                </Text>
                              </View>
                            );
                          }
                          return (
                            <View
                              style={[
                                styles.sideBySideCompanion,
                                {
                                  borderTopColor: effectiveColors.border,
                                  borderLeftColor: effectiveColors.primary,
                                },
                              ]}>
                              <Text
                                style={[
                                  styles.sideBySideLabel,
                                  {color: companionLabelInk},
                                ]}>
                                {secondaryVersion.abbreviation}
                              </Text>
                              <Text
                                style={[
                                  styles.sideBySideText,
                                  {
                                    color: userHighlight
                                      ? effectiveColors.onHighlight
                                      : rowCompanionTextInk,
                                    fontSize: Math.max(fontSize - 2, 12),
                                    lineHeight:
                                      Math.max(fontSize - 2, 12) * 1.5,
                                    // The stacked companion never picked up the
                                    // reader's text-align preference (unlike the
                                    // primary verse and the columns-layout
                                    // companion), so "Justificado" silently had
                                    // no effect here.
                                    textAlign: readerPrefs.textAlign,
                                    // This companion never got the primary
                                    // verse's right/left clip-reserve (it uses
                                    // its own style, not `textStyle`) — found
                                    // while closing out the Sprint 112 clip
                                    // saga. Reusing the same rightSlack/
                                    // leftSlack values (sized off the LARGER
                                    // primary fontSize) is a strictly bigger
                                    // reserve relative to this smaller font,
                                    // so it's safe without re-running the
                                    // on-device tuning that validated them.
                                    marginRight: 0,
                                    paddingRight: rightSlack,
                                    marginLeft: 0,
                                    paddingLeft: leftSlack,
                                  },
                                ]}
                                textBreakStrategy="simple">
                                {companion.text}
                              </Text>
                            </View>
                          );
                        })()
                      : null}
                    {/* Original-word "globito" (Ficha #13): expands under the
                      verse when the marker beside its number is tapped.
                      Tapping the word inside opens Idiomas originales
                      pre-focused on this verse; the bubble collapses again
                      on a second tap of the marker, or is dismissed for
                      good via the ×. Nested INSIDE verseContent (not a
                      sibling after it) so it stacks in verseContent's own
                      column flow instead of becoming a second column in
                      verseItem's row layout (verseItem is row-direction so
                      the favorite-heart icon can sit to the right). */}
                    {originalWordChip &&
                    originalWordChip.verse === verse.verse &&
                    !originalWordChipDismissed &&
                    originalWordPopoverOpen ? (
                      <View
                        style={[
                          styles.originalWordPopover,
                          {
                            backgroundColor: effectiveColors.primary + '14',
                            borderColor: effectiveColors.primary + '33',
                          },
                        ]}>
                        <TouchableOpacity
                          style={styles.originalWordPopoverTextWrap}
                          onPress={() => {
                            haptics.tap();
                            setOriginalsVerse(originalWordChip.verse);
                            setOriginalsVisible(true);
                          }}
                          accessibilityRole="button"
                          accessibilityLabel={`${originalWordChip.word}${
                            originalWordChip.gloss
                              ? ` · ${originalWordChip.gloss}`
                              : ''
                          } — ${t.verse.originalWordHint}`}>
                          <Text
                            style={[
                              styles.originalWordPopoverText,
                              {color: effectiveColors.primary},
                            ]}
                            numberOfLines={1}>
                            {originalWordChip.word}
                            {originalWordChip.gloss
                              ? ` · ${originalWordChip.gloss}`
                              : ''}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => setOriginalWordChipDismissed(true)}
                          hitSlop={NAV_HIT_SLOP}
                          accessibilityRole="button"
                          accessibilityLabel={t.close}>
                          <Ionicons
                            name="close"
                            size={14}
                            color={effectiveColors.primary}
                          />
                        </TouchableOpacity>
                      </View>
                    ) : null}
                  </View>
                  {/* Per-verse favorite indicator/toggle — a11y gap fix:
                    previously had no accessibilityLabel/State, so TalkBack
                    read it as an unlabeled "button" with no hint of what it
                    did or its current state. Mirrors the exact pattern
                    VerseOfDayCard uses for its own favorite toggle
                    (src/components/celestial/VerseOfDayCard.tsx). Note the
                    `isFavorited` guard just above means this button only
                    ever MOUNTS when already favorited, so in practice the
                    `t.verse.addFavorite` branch below is currently
                    unreachable (there's no per-verse control to ADD a
                    favorite — that only exists via long-press → selection →
                    the toolbar's heart-outline button). Kept as a ternary
                    to match the reference pattern; its tap only removes
                    (R9-914: with no favorite behind it, it does nothing). */}
                  {isFavorited && (
                    <TouchableOpacity
                      onPress={() => handleToggleSingleFavorite(verse)}
                      hitSlop={{top: 10, bottom: 10, left: 10, right: 10}}
                      style={styles.favoriteIndicator}
                      accessibilityRole="button"
                      accessibilityLabel={
                        isFavorited
                          ? t.verse.removeFavorite
                          : t.verse.addFavorite
                      }
                      accessibilityState={{selected: isFavorited}}>
                      <Ionicons
                        name="heart"
                        size={18}
                        color={effectiveColors.favorite}
                      />
                    </TouchableOpacity>
                  )}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </GestureDetector>

        {/* Selection Action Bar */}
        {selectedVerses.size > 0 && (
          <View
            style={[
              styles.selectionBar,
              {
                backgroundColor: readerIsDark
                  ? staticColors.navySurface98
                  : staticColors.glassWhite98,
                borderColor: effectiveColors.border,
                // Float clear above the tab bar (which now includes the
                // system inset). When the audio mini-player is visible, sit
                // above it too.
                bottom: selectionBarBottomOffset,
              },
            ]}
            onLayout={e => {
              // Real measured height (verse-selection-bar-blocking fix) —
              // replaces a flat scroll-padding fudge factor that undershot
              // whenever the highlight picker or overflow row grew the bar.
              // Re-fires on every Yoga layout pass, including height-only
              // changes from this view's own content growing/shrinking (no
              // fixed height is set on `selectionBar`), so this naturally
              // stays in sync as those panels toggle.
              const h = e.nativeEvent.layout.height;
              selectionBarHeightRef.current = h;
              setSelectionBarHeight(prev => (prev === h ? prev : h));
            }}>
            <View style={styles.selectionHeader}>
              <Text
                style={[styles.selectionCount, {color: effectiveColors.text}]}>
                {selectedVerses.size}{' '}
                {selectedVerses.size === 1 ? t.verse.singular : t.verse.plural}
              </Text>
              <View style={styles.selectionHeaderActions}>
                <TouchableOpacity
                  onPress={() => {
                    setShowOverflow(v => !v);
                    setShowHighlightPicker(false);
                    setShowAlsoPanel(false);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t.verse.moreActions}
                  hitSlop={8}>
                  <Ionicons
                    name={showOverflow ? 'chevron-back' : 'ellipsis-horizontal'}
                    size={22}
                    color={
                      showOverflow
                        ? effectiveColors.primary
                        : effectiveColors.textSecondary
                    }
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={clearSelection}
                  accessibilityRole="button"
                  accessibilityLabel={t.verse.clearSelection}
                  hitSlop={8}>
                  <Ionicons
                    name="close"
                    size={22}
                    color={effectiveColors.textSecondary}
                  />
                </TouchableOpacity>
              </View>
            </View>
            {showHighlightPicker ? (
              <View style={styles.highlightPicker}>
                {(
                  Object.entries(HighlightColor) as [
                    keyof typeof HighlightColor,
                    HighlightColor,
                  ][]
                ).map(([key, c]) => (
                  <TouchableOpacity
                    key={c}
                    style={[styles.highlightSwatch, {backgroundColor: c}]}
                    onPress={() => handleApplyHighlight(c)}
                    accessibilityRole="button"
                    accessibilityLabel={t.verse.highlightInColor.replace(
                      '{{color}}',
                      t.verse.highlightColorNames[
                        key.toLowerCase() as keyof typeof t.verse.highlightColorNames
                      ] ?? key.toLowerCase(),
                    )}
                  />
                ))}
                <TouchableOpacity
                  style={[
                    styles.highlightSwatch,
                    styles.highlightRemoveSwatch,
                    {borderColor: effectiveColors.border},
                  ]}
                  onPress={() => void requestRemoveHighlight()}
                  accessibilityRole="button"
                  accessibilityLabel={t.verse.removeHighlight}>
                  <Ionicons
                    name="close"
                    size={18}
                    color={effectiveColors.textSecondary}
                  />
                </TouchableOpacity>
              </View>
            ) : showAlsoPanel && firstSelectedVerse !== null && bookInfo ? (
              <AlsoInVersionsPanel
                verseReference={`${localizedBookName} ${chapterNum}:${firstSelectedVerse}`}
                verseKey={`${bookInfo.id}:${chapterNum}:${firstSelectedVerse}`}
                alternates={alsoAlternates}
                loadVerseText={async versionId => {
                  // getVerse takes the NUMERIC bookId — the book-name string
                  // silently nulls (S77 gotcha).
                  const alt = await bibleDB.getVerse(
                    bookInfo.id,
                    chapterNum,
                    firstSelectedVerse,
                    versionId,
                  );
                  return alt?.text ?? null;
                }}
                colors={{
                  text: effectiveColors.text,
                  textSecondary: effectiveColors.textSecondary,
                  primary: effectiveColors.primary,
                  border: effectiveColors.border,
                }}
                onCompare={() => {
                  router.push({
                    pathname: '/features/version-comparison',
                    params: {
                      book,
                      chapter,
                      verse: firstSelectedVerse,
                    },
                  });
                  clearSelection();
                }}
                onClose={() => setShowAlsoPanel(false)}
              />
            ) : (
              <View style={styles.selectionActions}>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  accessibilityLabel={t.verse.listenFromHere}
                  onPress={handleListenFromSelected}>
                  <Ionicons
                    name="headset-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.verse.listenFromHere}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={handleCopySelected}>
                  <Ionicons
                    name="copy-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.copy}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={handleShareSelected}>
                  <Ionicons
                    name="share-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.share}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={handleNoteSelected}>
                  <Ionicons
                    name="create-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.notes.note}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={handleFavoriteSelected}>
                  <Ionicons
                    name="heart-outline"
                    size={20}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.verse.addFavorite}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={() => setShowHighlightPicker(true)}>
                  <Ionicons
                    name="color-palette-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.verse.highlight}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={() => {
                    const sortedNums = Array.from(selectedVerses).sort(
                      (a, b) => a - b,
                    );
                    router.push({
                      pathname: '/features/version-comparison',
                      params: {
                        book,
                        chapter,
                        verse: sortedNums[0],
                      },
                    });
                    clearSelection();
                  }}>
                  <Ionicons
                    name="git-compare-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.verse.compare}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionButton}
                  accessibilityRole="button"
                  onPress={() => setImageModalVisible(true)}>
                  <Ionicons
                    name="image-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.selectionButtonText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.verse.image}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
            {showOverflow && (
              <View style={styles.selectionOverflow}>
                <TouchableOpacity
                  style={styles.selectionOverflowButton}
                  onPress={() => {
                    const sortedNums = Array.from(selectedVerses).sort(
                      (a, b) => a - b,
                    );
                    setCrossRefsVerse(sortedNums[0] ?? null);
                    setCrossRefsVisible(true);
                    // Dismiss the selection action bar so the sheet is the only
                    // surface — it used to stay open BEHIND the sheet, reading
                    // as two competing popups (UX review #9). The sheet keeps
                    // its own captured verse (crossRefsVerse), so this is safe.
                    clearSelection();
                  }}>
                  <Ionicons
                    name="git-network-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    style={[
                      styles.selectionOverflowText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.crossRefs.buttonLabel}
                  </Text>
                </TouchableOpacity>
                {/* 📜 Original languages — Hebrew/Greek + Strong's */}
                <TouchableOpacity
                  style={styles.selectionOverflowButton}
                  accessibilityRole="button"
                  accessibilityLabel={t.originals.buttonLabel}
                  onPress={() => {
                    const sortedNums = Array.from(selectedVerses).sort(
                      (a, b) => a - b,
                    );
                    setOriginalsVerse(sortedNums[0] ?? null);
                    setOriginalsVisible(true);
                    // Same as cross-refs: the sheet captures its own verse
                    // (originalsVerse), so clear the selection bar behind it so
                    // there's a single clean surface (UX review #9).
                    clearSelection();
                  }}>
                  <Ionicons
                    name="language-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    style={[
                      styles.selectionOverflowText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.originals.buttonLabel}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.selectionOverflowButton}
                  accessibilityRole="button"
                  accessibilityLabel={t.collections.addAction}
                  onPress={handleAddToCollectionSelected}>
                  <Ionicons
                    name="albums-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    style={[
                      styles.selectionOverflowText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.collections.addAction}
                  </Text>
                </TouchableOpacity>
                {alsoAlternates.length > 0 && (
                  <TouchableOpacity
                    style={styles.selectionOverflowButton}
                    accessibilityRole="button"
                    accessibilityLabel={t.verse.alsoPanelA11y}
                    onPress={() => {
                      setShowAlsoPanel(true);
                      setShowOverflow(false);
                      setShowHighlightPicker(false);
                    }}>
                    <Ionicons
                      name="layers-outline"
                      size={22}
                      color={effectiveColors.primary}
                    />
                    <Text
                      style={[
                        styles.selectionOverflowText,
                        {color: effectiveColors.text},
                      ]}>
                      {t.verse.alsoSee}
                    </Text>
                  </TouchableOpacity>
                )}
                {/* 🕯️ Lectio Divina on the first selected verse (Sprint 79) */}
                <TouchableOpacity
                  style={styles.selectionOverflowButton}
                  accessibilityRole="button"
                  accessibilityLabel={t.lectio.cardTitle}
                  onPress={() => {
                    const sortedNums = Array.from(selectedVerses).sort(
                      (a, b) => a - b,
                    );
                    router.push({
                      pathname: '/features/lectio' as never,
                      params: {
                        book,
                        chapter,
                        verse: sortedNums[0],
                      },
                    } as never);
                    clearSelection();
                  }}>
                  <Ionicons
                    name="flame-outline"
                    size={22}
                    color={effectiveColors.primary}
                  />
                  <Text
                    style={[
                      styles.selectionOverflowText,
                      {color: effectiveColors.text},
                    ]}>
                    {t.lectio.cardTitle}
                  </Text>
                </TouchableOpacity>
                {/* ✝️ This verse is a messianic prophecy or its fulfillment —
                    jump to it in the Hilo profético (only shown when it is). */}
                {propheciesMatch && (
                  <TouchableOpacity
                    style={styles.selectionOverflowButton}
                    accessibilityRole="button"
                    accessibilityLabel={t.prophecies.title}
                    onPress={() => {
                      haptics.tap();
                      router.push(
                        `/features/prophecies?start=${propheciesMatch.index}` as never,
                      );
                      clearSelection();
                    }}>
                    <Ionicons
                      name="sparkles-outline"
                      size={22}
                      color={effectiveColors.primary}
                    />
                    <Text
                      style={[
                        styles.selectionOverflowText,
                        {color: effectiveColors.text},
                      ]}>
                      {t.prophecies.title}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        )}

        {/* Image Creator Modal — extracted to ImageShareModal in Sprint 28. */}
        <ImageShareModal
          visible={imageModalVisible}
          verseText={selectedVerses.size > 0 ? getImageVersesText() : ''}
          verseReference={getSelectedReference()}
          versionAbbr={selectedVersion.abbreviation}
          verseCount={selectedVerses.size}
          hasSelection={selectedVerses.size > 0}
          cardSize={windowWidth - spacing.xl * 2}
          onClose={() => setImageModalVisible(false)}
        />

        {/* Curated parallel passages for the first selected verse. */}
        <CrossReferencesSheet
          visible={crossRefsVisible}
          sourceBook={localizedBookName}
          sourceChapter={chapterNum}
          sourceVerse={crossRefsVerse}
          version={selectedVersion.id}
          onClose={() => setCrossRefsVisible(false)}
          onJump={() =>
            jumpStackRef.current.push({
              book,
              chapter: chapterNum,
              verse: highlightVerse,
            })
          }
        />

        {/* 📜 Original Hebrew/Greek words + Strong's for the first selected verse. */}
        <OriginalLanguagesSheet
          visible={originalsVisible}
          sourceBook={localizedBookName}
          sourceChapter={chapterNum}
          sourceVerse={originalsVerse}
          version={selectedVersion.id}
          onClose={() => setOriginalsVisible(false)}
        />

        {/* Add the first selected verse to a collection (Sprint 68). */}
        <AddToCollectionSheet
          favoriteId={collectionFavoriteId}
          onClose={() => setCollectionVerseId(null)}
        />

        {/* Note Modal — extracted to NoteEditorModal in Sprint 21 #13. */}
        <NoteEditorModal
          visible={noteModalVisible}
          verseReference={
            selectedVerseForNote
              ? // The NOTE's book, not the route's: a link to another book can
                // swap the chapter under the open sheet (R9-565). Every verse
                // the text carries, not just the first (R9-691).
                buildPassageReference(
                  noteBookName || selectedVerseForNote.book,
                  selectedVerseForNote.chapter,
                  selectedVerseForNote.verseNums ?? [
                    selectedVerseForNote.verse,
                  ],
                )
              : ''
          }
          verseText={selectedVerseForNote?.text ?? ''}
          value={noteText}
          onChangeText={text => {
            noteSheetNow({text});
            setNoteText(text);
          }}
          onSave={saveNote}
          onClose={closeNoteSheet}
          initialValue={editingNote?.note ?? ''}
          onDelete={editingNote ? () => void deleteNote() : undefined}
          busyLabel={
            noteWriting === 'save'
              ? t.notes.saving
              : noteWriting === 'delete'
                ? t.notes.deleting
                : undefined
          }
          onJump={() =>
            jumpStackRef.current.push({
              book,
              chapter: chapterNum,
              verse: highlightVerse,
            })
          }
        />

        {/* R9-562 — the ✕ of the colour picker asks before a note or a
            category goes with the highlight. Cancel leaves the selection and
            the picker as they were. */}
        <ConfirmDialog
          visible={highlightRemovalConfirm !== null}
          title={t.highlights.deleteTitle}
          message={highlightRemovalConfirm ?? ''}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={() => {
            const target = removalTargetRef.current;
            closeHighlightRemovalConfirm();
            if (target && target.key === `${canonicalBook}:${chapterNum}`) {
              void handleApplyHighlight(null, undefined, target.selection);
            }
          }}
          onCancel={closeHighlightRemovalConfirm}
          destructive
        />

        {/* R9-658 — the heart asks before a note or collections go with
            the favorite. */}
        <ConfirmDialog
          visible={favoriteRemoval !== null}
          title={t.favorites.deleteTitle}
          message={favoriteRemoval?.message ?? ''}
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          onConfirm={() => {
            const pending = favoriteRemoval;
            setFavoriteRemoval(null);
            if (!pending) return;
            void removeFavorite(pending.id)
              .then(() => toast.info(t.verse.removedFromFavorites))
              .catch(() => undefined);
          }}
          onCancel={() => setFavoriteRemoval(null)}
          destructive
        />

        {/* Immersive Reading Mode Modal */}
        <Modal
          visible={immersiveModeActive}
          animationType="fade"
          presentationStyle="fullScreen"
          onRequestClose={() => {
            setImmersiveModeActive(false);
            setImmersiveOpen(null);
          }}>
          <ImmersiveReader
            verses={immersiveOpen?.verses ?? verses}
            startIndex={immersiveOpen?.startIndex ?? 0}
            onClose={() => {
              setImmersiveModeActive(false);
              setImmersiveOpen(null);
            }}
          />
          <ToastHost />
        </Modal>

        {/* Reader Preferences Sheet — Sprint 31 typography + layout knobs.
            `context="reader"` (the default) keeps every section shown here,
            same as before the dictionary entry screen started reusing this
            sheet — explicit for clarity at this call site. */}
        <ReaderPreferencesSheet
          visible={readerPrefsVisible}
          onClose={() => setReaderPrefsVisible(false)}
          context="reader"
        />

        {/* Bottom Navigation - hides on scroll down or when selection is active */}
        {/* Bottom Navigation is now handled by TabLayout */}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerButtons: {
    flexDirection: 'row',
  },
  headerButton: {
    marginLeft: spacing.base,
  },

  // NAVEGACIÓN - COMPACTA
  navBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing['0.5'],
    paddingHorizontal: spacing.md,
    borderBottomWidth: 0,
  },
  navSide: {
    justifyContent: 'center',
  },
  navSideLeft: {
    alignItems: 'flex-start',
  },
  navSideRight: {
    alignItems: 'flex-end',
  },
  navTitleContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navTitlePill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  navButton: {
    flexDirection: 'row',
    alignItems: 'center',
    // S236 — never wider than its side (`navSideWidth`): with the system
    // font at 2.0 a one-line word grew past it and ran into the title.
    maxWidth: '100%',
    paddingVertical: spacing['1.5'],
    paddingHorizontal: spacing.sm,
  },
  navButtonText: {
    // S236 — gives way inside the button, so `adjustsFontSizeToFit` shrinks
    // the word instead of the row overflowing the side.
    flexShrink: 1,
    fontSize: fontSizes.sm,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  navTitle: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    letterSpacing: -0.2,
  },

  // TOOLBAR - COMPACTA
  toolbar: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    paddingVertical: spacing['0.5'],
    paddingHorizontal: spacing.base,
    borderBottomWidth: 1,
  },
  // Horizontal inset only (no background/border) so this renders as
  // nothing at all while ContextualHintBanner is null — see the render
  // call site for why.
  hintWrapper: {
    marginHorizontal: spacing.base,
  },
  toolbarButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderRadius: borderRadius.md,
    minWidth: 56,
  },
  toolbarButtonText: {
    fontSize: fontSizes.xs,
    marginTop: 2,
    fontWeight: '500',
  },

  // CONTENEDOR DE VERSÍCULOS
  versesContainer: {
    flex: 1,
  },
  versesContent: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },

  // VERSÍCULO - Sin tarjeta, formato inline
  verseItem: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    marginBottom: 4,
    borderRadius: borderRadius.md,
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: staticColors.transparent,
  },
  verseSelected: {
    backgroundColor: staticColors.brandBlueTint15,
  },
  verseHighlighted: {
    backgroundColor: staticColors.brandBlueTint10,
    borderLeftWidth: 3,
    borderLeftColor: staticColors.brandBlue,
  },
  // Overlay for the one-shot "arrived here" flash (see `arrivalPulseAnim`
  // in the component) — matches `verseItem`'s own corner radius so it reads
  // as part of the row, not a separate box.
  verseArrivalPulse: {
    borderRadius: borderRadius.md,
  },
  verseBeingRead: {
    backgroundColor: staticColors.goldTint08,
  },
  verseUserHighlightRadius: {
    borderRadius: 10,
  },
  crossRefLink: {
    textDecorationLine: 'underline',
  },
  // R9-728 vecino — the karaoke word's underline, over a user highlight and
  // (under the audio tint) without one (see KaraokeText).
  karaokeWordOverHighlight: {
    textDecorationLine: 'underline',
  },
  verseContent: {
    flex: 1,
  },
  verseNumber: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
  },
  verseText: {
    fontSize: fontSizes.base,
    // The right-edge anti-clip slack now lives inline in `textStyle` (Sprint
    // 83): it scales with the reader font size and is derived solely from it,
    // so the read/idle verse measure identically (no reflow on playback).
  },
  sideBySideCompanion: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    paddingLeft: spacing.sm,
    borderTopWidth: 1,
    borderLeftWidth: 2,
    borderTopColor: staticColors.transparent,
    borderLeftColor: staticColors.transparent,
  },
  sideBySideLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 2,
    textTransform: 'uppercase',
  },
  sideBySideText: {
    fontStyle: 'italic',
  },
  originalWordMarkerBadge: {
    width: 20,
    height: 20,
    borderRadius: borderRadius.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    verticalAlign: 'middle',
    transform: [{translateY: 4}],
  },
  originalWordPopover: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    alignSelf: 'flex-start',
    marginTop: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing['0.5'],
    borderRadius: borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    gap: spacing.xs,
  },
  originalWordPopoverTextWrap: {
    flexShrink: 1,
  },
  originalWordPopoverText: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
  },
  secondaryPicker: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingHorizontal: spacing.base,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.xs,
  },
  secondaryPickerLabel: {
    fontSize: fontSizes.xs,
    marginRight: spacing['0.5'],
  },
  secondaryChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: borderRadius.full,
    borderWidth: 1,
  },
  secondaryChipText: {
    fontSize: fontSizes.xs,
    fontWeight: '600',
  },
  // Sprint 67 — dual-mode control chips (swap + layout toggle) + the
  // equal-weight column layout.
  dualControls: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 'auto',
    gap: spacing.xs,
  },
  dualControlChip: {
    paddingHorizontal: spacing.xs,
    paddingVertical: 4,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  verseContentColumns: {
    flexDirection: 'row',
    gap: spacing.base,
  },
  dualColumn: {
    flex: 1,
  },
  dualColumnCompanion: {
    paddingLeft: spacing.sm,
    borderLeftWidth: 1,
  },
  favoriteIndicator: {
    marginLeft: spacing.sm,
    marginTop: 5, // Alineación visual con el centro de la primera línea
  },
  // BARRA DE SELECCIÓN
  selectionBar: {
    position: 'absolute',
    bottom: 84, // Base value, dynamically overridden to account for tab bar height
    left: 16,
    right: 16,
    // No fixed height: the bar grows to fit the header row + the action row
    // so the buttons are never clipped.
    borderRadius: 20,
    borderWidth: 1,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    paddingHorizontal: spacing.md,
    shadowColor: staticColors.black,
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.2, // Sombra más pronunciada
    shadowRadius: 16,
    elevation: 20,
  },
  selectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  selectionCount: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
  },
  selectionActions: {
    // 4×2 grid so the longer Spanish labels ("Compartir", "Marcadores",
    // "Favoritos", "Resaltar", "Comparar") render in full. At the previous
    // 8-in-one-row layout every label except "Nota" was visibly truncated
    // with an ellipsis (~136px per cell vs ~148px needed for "Compartir"
    // at 10pt). With 4 per row each cell gets ~4× the space.
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  selectionButton: {
    width: '25%',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
  },
  selectionHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  selectionOverflow: {
    paddingTop: spacing.xs,
    gap: spacing.xs,
  },
  selectionOverflowButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    gap: spacing.md,
  },
  selectionOverflowText: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
  },
  selectionButtonText: {
    fontSize: fontSizes.xs,
    marginTop: 4,
    fontWeight: '500',
  },
  highlightPicker: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  highlightSwatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  highlightRemoveSwatch: {
    backgroundColor: staticColors.transparent,
    borderWidth: 1.5,
  },
});
