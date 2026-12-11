/**
 * R9-884 (residuo) — the reader painted the colour of the TAP, not the one it
 * saved. `HighlightService.setHighlightColor` resolves with the row it
 * queued, or `null` when the row is gone (nothing queued); it rejects when
 * the write fails. The reader did `if (saved) next.set(num, color)`: a newer
 * copy of another device written between the upsert and the read (the row
 * handed back is that copy) was left painted with the tap's colour until
 * the reader was opened again, and with a remote delete in that window
 * (`null`) the old paint stayed. Now the reader paints `saved.color`, and
 * with `null` it takes the paint of that verse off. A rejection leaves the
 * paint as it was.
 *
 * Lo REAL: the whole reader screen, the `HighlightService`, the highlights
 * adapter, the `SyncEngine` and React. Lo sustituido: the harness of
 * `s213-r9-884-copia-remota.test.tsx` (SQLite as a table in memory with the
 * trips to native expo-sqlite makes, one per macrotask; Firestore, NetInfo,
 * the reader's other sheets and contexts). Forced: the adapter's write of the
 * copy is sent once the tap's upsert has run (`mockHold`), so it lands
 * between the upsert and the read; `mockSlow` keeps the remote apply in
 * flight until the reader queued (case (c)).
 */
import {act, fireEvent, render} from '@testing-library/react-native';

type HRow = {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};

/** The `highlights` table, by `verse_id` (UNIQUE). */
// eslint-disable-next-line no-var
var mockTable = new Map<string, HRow>();
/** The tap's upsert fails (the write rejects). */
// eslint-disable-next-line no-var
var mockFailUpsert = false;
/** Every write that RAN on the table, in order: `id=color`, `id borrado`,
 *  `id=color (sin fila)` for an UPDATE that found nothing. */
// eslint-disable-next-line no-var
var mockRan: string[] = [];
/** The statements sent and not run yet, in the order they were sent. */
// eslint-disable-next-line no-var
var mockJobs: Array<() => void> = [];

const UPSERT_TAIL =
  'ON CONFLICT(verse_id) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at';

function mockRunSql(sql: string, p: unknown[]): unknown {
  const s = sql.replace(/\s+/g, ' ').trim();
  const out = (rows: HRow[]) => ({
    rows: {_array: rows.map(r => ({...r})), length: rows.length},
  });
  if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
    const row = mockTable.get(p[0] as string);
    return out(row ? [row] : []);
  }
  if (s.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
    return out(
      [...mockTable.values()].filter(
        r => r.book_id === p[0] && r.chapter === p[1],
      ),
    );
  }
  if (s.startsWith('SELECT')) return out([]);
  const fresh = (): HRow => ({
    id: p[0] as string,
    verse_id: p[1] as string,
    book_id: p[2] as string,
    chapter: p[3] as number,
    verse: p[4] as number,
    color: p[5] as string,
    category: null,
    note: null,
    created_at: 0,
    updated_at: 0,
  });
  // The adapter's copy of the cloud (and `addHighlight`).
  if (s.startsWith('INSERT OR REPLACE INTO highlights')) {
    mockTable.set(p[1] as string, {
      ...fresh(),
      category: (p[6] as string | null) ?? null,
      note: (p[7] as string | null) ?? null,
      created_at: p[8] as number,
      updated_at: p[9] as number,
    });
    return {changes: 1};
  }
  // SQLite's upsert: the row of the verse keeps its id, category, note and
  // created_at, and takes the colour and the clock; with none, a new row.
  if (s.startsWith('INSERT INTO highlights') && s.endsWith(UPSERT_TAIL)) {
    if (mockFailUpsert) throw new Error('disco lleno');
    const vid = p[1] as string;
    const row = mockTable.get(vid);
    mockRan.push(`${vid}=${String(p[5])}`);
    if (row) {
      row.color = p[5] as string;
      row.updated_at = p[7] as number;
    } else {
      mockTable.set(vid, {
        ...fresh(),
        created_at: p[6] as number,
        updated_at: p[7] as number,
      });
    }
    return {changes: 1};
  }
  const update = /^UPDATE highlights SET (.+) WHERE verse_id = \?$/.exec(s);
  if (update) {
    const cols = update[1].split(', ').map(c => c.replace(' = ?', ''));
    const vid = p[cols.length] as string;
    const row = mockTable.get(vid);
    const color = cols.includes('color')
      ? String(p[cols.indexOf('color')])
      : 'editado';
    mockRan.push(`${vid}=${color}${row ? '' : ' (sin fila)'}`);
    if (row) {
      cols.forEach((c, i) => {
        (row as Record<string, unknown>)[c] = p[i];
      });
    }
    return {changes: row ? 1 : 0};
  }
  if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
    mockRan.push(`${String(p[0])} borrado`);
    mockTable.delete(p[0] as string);
    return {changes: 1};
  }
  throw new Error('sentencia no prevista en la prueba: ' + s);
}

/** R9-866 (round 2) — a pending read runs before a pending write (native's
 *  pool of threads may run them in either order). */
// eslint-disable-next-line no-var
var mockReadsFirst = false;
// eslint-disable-next-line no-var
var mockDraining = false;
type MockTrip = (() => void) & {read?: boolean};

function mockPushTrip(trip: MockTrip) {
  mockJobs.push(trip);
  if (!mockDraining) {
    mockDraining = true;
    setImmediate(mockDrainSql);
  }
}

/** One trip to native per macrotask, oldest first (or a read's, see
 *  `mockReadsFirst`). */
function mockDrainSql() {
  mockDraining = false;
  let at = 0;
  if (mockReadsFirst) {
    const read = (mockJobs as MockTrip[]).findIndex(j => j.read);
    if (read >= 0) at = read;
  }
  const [trip] = mockJobs.splice(at, 1);
  trip?.();
  if (mockJobs.length > 0 && !mockDraining) {
    mockDraining = true;
    setImmediate(mockDrainSql);
  }
}

/**
 * A statement as expo-sqlite 57 sends it: one trip to native after another.
 * `runAsync` is three (prepare, run, finalize); `getAllAsync` five with a
 * row (prepare, run, column names, the rows, finalize), three with none. The
 * statement runs on its second trip and answers after its last.
 */
function mockExecuteSql(sql: string, p: unknown[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const isRead = sql.trim().toUpperCase().startsWith('SELECT');
    let result: {rows?: {length: number}} | undefined;
    let error: unknown;
    let failed = false;
    const noop = () => undefined;
    const trips: Array<() => void> = [];
    const run = () => {
      try {
        result = mockRunHooked(sql, p) as typeof result;
      } catch (e) {
        failed = true;
        error = e;
      }
      if (isRead && !failed && (result?.rows?.length ?? 0) > 0) {
        trips.splice(2, 0, noop, noop);
      }
    };
    trips.push(noop, run, () => (failed ? reject(error) : resolve(result)));
    let i = 0;
    const next = () => {
      const own = trips[i++];
      const trip: MockTrip = () => {
        own();
        if (i < trips.length) next();
      };
      trip.read = isRead && own === run;
      mockPushTrip(trip);
    };
    next();
  });
}

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getDatabase: jest.fn(async () => ({execAsync: async () => undefined})),
    getChapter: jest.fn(async (_b: number, ch: number) =>
      [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      })),
    ),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    getFavorites: jest.fn(async () => []),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(async () => null),
    // Trips to native, counted as expo-sqlite makes them (see
    // `mockExecuteSql`).
    executeSql: (sql: string, p: unknown[] = []) => mockGated(sql, p),
  };
  return {__esModule: true, default: db, bibleDB: db};
});

// ---- Firestore: the least the engine uses ----
type MockData = Record<string, unknown>;
/** The cloud: `${collection}/${id}` → doc. */
// eslint-disable-next-line no-var
var mockServer = new Map<string, MockData>();
/** Every `set` that reached the cloud, in order. */
// eslint-disable-next-line no-var
var mockPushes: Array<{key: string; data: MockData}> = [];
// eslint-disable-next-line no-var
var mockListeners = new Map<string, (snapshot: unknown) => void>();

function mockSnapshot(changes: Array<{id: string; data: MockData}>) {
  const docs = changes.map(c => ({id: c.id, exists: true, data: () => c.data}));
  return {
    docChanges: () => docs.map(doc => ({type: 'modified', doc})),
    docs,
    size: docs.length,
  };
}

function mockCollection(path: string) {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    onSnapshot: (...args: unknown[]) => {
      const next = (typeof args[0] === 'function' ? args[0] : args[1]) as (
        snapshot: unknown,
      ) => void;
      mockListeners.set(path, next);
      // Like the SDK, the listener's first snapshot: a queued write waits for
      // it (R9-198).
      setImmediate(() => {
        if (mockListeners.get(path) === next) next(mockSnapshot([]));
      });
      return () => {
        if (mockListeners.get(path) === next) mockListeners.delete(path);
      };
    },
    get: async () => mockSnapshot([]),
    doc: (id: string) => ({
      set: async (data: MockData, options?: {merge?: boolean}) => {
        const key = `${path}/${id}`;
        const next = {
          ...(options?.merge ? mockServer.get(key) : undefined),
          ...data,
        };
        mockServer.set(key, next);
        mockPushes.push({key, data: {...data}});
        mockListeners.get(path)?.(mockSnapshot([{id, data: next}]));
        await new Promise(resolve => setImmediate(resolve));
      },
      get: async () => {
        const data = mockServer.get(`${path}/${id}`);
        return {id, exists: data !== undefined, data: () => data};
      },
      delete: async () => {
        mockServer.delete(`${path}/${id}`);
      },
    }),
  };
  return query;
}

jest.mock('../src/lib/sync/firestore', () => {
  const fs = Object.assign(
    () => ({collection: (path: string) => mockCollection(path)}),
    {FieldValue: {serverTimestamp: () => 'SERVER_TS'}},
  );
  return {
    ...jest.requireActual('../src/lib/sync/firestore'),
    getFirestore: () => fs,
  };
});
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

// Every hook below hands back the SAME object, as the real providers do: a
// fresh object per render would loop the reader's effects.
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
  },
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
      abbreviation: 'RVR1960',
    },
    availableVersions: [],
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const {HighlightService} = jest.requireActual(
    '../src/lib/highlights/HighlightService',
  );
  const value = {
    achievementService: null,
    // The reader's service, over the same table as the adapter's.
    highlightService: new HighlightService(
      require('../src/lib/database').default,
    ),
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {markChapterRead: jest.fn(), getPlanDuration: jest.fn()};
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: false};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const value = {
    preferences: actual.DEFAULT_READER_PREFERENCES,
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../src/features/audio');
  const value = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    state: {isPlaying: false, currentVerseIndex: 0, contentVersionId: null},
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => value,
    KaraokeText: () => null,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {HighlightColor} from '../src/lib/highlights';
import {setSyncEngine} from '../src/lib/sync';
import {highlightsSyncAdapter} from '../src/lib/sync/adapters/highlights';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
const UID = 'uid-r9-884';
const HOUR = 60 * 60 * 1000;
const VID = 'John:3:1';
const DOC = `users/${UID}/highlights/${VID}`;

/** Microtasks AND macrotasks: the table answers one macrotask later. */
async function settle(turns = 40) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}

let engine: SyncEngine;

/** Mounts the reader on Juan 3, selects verse 1, opens the picker. */
async function openPicker() {
  const r = render(<ChapterReader />);
  await settle();
  fireEvent.press(
    r.getByLabelText(
      t.verse.verseA11yLabel
        .replace('{{n}}', '1')
        .replace('{{text}}', 'texto 3:1'),
    ),
  );
  await settle(5);
  fireEvent.press(r.getByText(t.verse.highlight));
  await settle(5);
  return r;
}

beforeEach(async () => {
  mockTable.clear();
  mockRan.length = 0;
  mockJobs.length = 0;
  mockDraining = false;
  mockReadsFirst = false;
  mockFailUpsert = false;
  mockServer.clear();
  mockPushes.length = 0;
  mockListeners.clear();
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
  // This phone and the cloud hold a yellow highlight on Juan 3:1 (no note,
  // no category: the ✕ removes it in one tap).
  const T = Date.now() - HOUR;
  await AsyncStorage.clear();
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('highlights', UID), String(T));
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  mockTable.set(VID, {
    id: `highlight_${VID}_1`,
    verse_id: VID,
    book_id: 'John',
    chapter: 3,
    verse: 1,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    created_at: T,
    updated_at: T + 60_000,
  });
  mockServer.set(DOC, {
    verseId: VID,
    color: HighlightColor.YELLOW,
    updatedAt: T + 60_000,
  });
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle(12);
});

afterEach(() => {
  engine.stop();
  setSyncEngine(null);
});

afterAll(() => setAchievementServiceInstance(null));

/** A statement held: its trips are sent once a write of the reader (its
 *  upsert) has run, so it lands between that upsert and the read after it. */
// eslint-disable-next-line no-var
var mockHold: ((s: string) => boolean) | null = null;
// eslint-disable-next-line no-var
var mockUpsertRan: Array<() => void> = [];

function mockRunHooked(sql: string, p: unknown[]): unknown {
  const out = mockRunSql(sql, p);
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s.startsWith('INSERT INTO highlights') && s.endsWith(UPSERT_TAIL)) {
    mockClockTapped?.();
    mockUpsertRan.splice(0).forEach(release => release());
  }
  return out;
}

/** Called when the tap's upsert has run (`pinClock`). */
// eslint-disable-next-line no-var
var mockClockTapped: (() => void) | null = null;
let clockSpy: jest.SpyInstance | null = null;

/**
 * The cases below set the copy at `t0 + ahead` and compare it with the clock
 * the tap takes (`setHighlightColor`, just before its upsert). On the real
 * clock the run between the two (the cloud's snapshot, the settles, the
 * tap) took more than 5 ms on a loaded machine, and the +5 ms copy was no
 * longer newer than the tap. So from `t0` on `Date.now` reads `t0 + 1`
 * (frozen) until the tap's upsert runs; from then on it moves with the real
 * clock, from `t0 + 2`. The tap lands 1 ms after `t0`, before `t0 + ahead`
 * (`ahead > 1`) or after it (`ahead < 0`), however long the run takes; the
 * writes after the tap keep their own, later clocks. Restored in
 * `afterEach`.
 */
function pinClock(t0: number) {
  const realNow = Date.now.bind(Date);
  let tappedAt: number | null = null;
  mockClockTapped = () => {
    if (tappedAt === null) tappedAt = realNow();
  };
  clockSpy = jest
    .spyOn(Date, 'now')
    .mockImplementation(() =>
      tappedAt === null ? t0 + 1 : t0 + 1 + Math.max(1, realNow() - tappedAt),
    );
}

// eslint-disable-next-line no-var
var mockSlow = false;
// eslint-disable-next-line no-var
var mockSlowRelease: Array<() => void> = [];
function mockGated(sql: string, p: unknown[]): Promise<unknown> {
  const hold = mockHold;
  if (hold && hold(sql.replace(/\s+/g, ' ').trim())) {
    mockHold = null;
    const slow = mockSlow;
    return new Promise<void>(resolve => mockUpsertRan.push(resolve))
      .then(() => mockExecuteSql(sql, p))
      .then(r =>
        slow ? new Promise(res => mockSlowRelease.push(() => res(r))) : r,
      );
  }
  return mockExecuteSql(sql, p);
}

const HEX: Record<string, string> = {
  [HighlightColor.YELLOW]: 'amarillo',
  [HighlightColor.GREEN]: 'verde',
  [HighlightColor.BLUE]: 'azul',
};
/** The highlight colours the reader paints. */
function painted(r: ReturnType<typeof render>): string[] {
  const json = JSON.stringify(r.toJSON());
  return Object.keys(HEX)
    .filter(h => json.includes(h))
    .map(h => HEX[h]);
}

type Queued = {color: string; reloj: number; nota: unknown} | 'delete';
/** What the reader queued for `VID`, in order; the clocks in ms from `t0`. */
function spyQueue(t0: number): Queued[] {
  const calls: Queued[] = [];
  const write = engine.queueWrite.bind(engine);
  const remove = engine.queueDelete.bind(engine);
  jest
    .spyOn(engine, 'queueWrite')
    .mockImplementation((c: string, id: string, data: object) => {
      if (id === VID) {
        const d = data as {color: string; updatedAt: number; note: unknown};
        calls.push({
          color: HEX[d.color] ?? d.color,
          reloj: d.updatedAt - t0,
          nota: d.note,
        });
      }
      write(c, id, data);
      if (id === VID) mockSlowRelease.splice(0).forEach(f => f());
    });
  jest
    .spyOn(engine, 'queueDelete')
    .mockImplementation((c: string, id: string, data?: object) => {
      if (id === VID) calls.push('delete');
      remove(c, id, data);
      if (id === VID) mockSlowRelease.splice(0).forEach(f => f());
    });
  return calls;
}

/**
 * The cloud brings `copy` of `VID` (another device's, `ahead` ms from now);
 * the engine reads the yellow row, LWW lets the copy in, and its write waits
 * for the green's upsert; then the green is tapped.
 */
async function copyBetweenUpsertAndRead(
  kind: 'upsert' | 'delete',
  ahead: number,
) {
  const r = await openPicker();
  const t0 = Date.now();
  pinClock(t0);
  const cola = spyQueue(t0);
  const REMOTE = t0 + ahead;
  const data =
    kind === 'upsert'
      ? {
          verseId: VID,
          bookId: 'John',
          chapter: 3,
          verse: 1,
          color: HighlightColor.BLUE,
          category: null,
          note: 'nota remota',
          createdAt: 1,
          updatedAt: REMOTE,
        }
      : {verseId: VID, deleted: true, updatedAt: REMOTE};
  mockHold =
    kind === 'upsert'
      ? s => s.startsWith('INSERT OR REPLACE INTO highlights')
      : s => s.startsWith('DELETE FROM highlights WHERE verse_id');
  mockServer.set(DOC, data);
  await act(async () => {
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data}]),
    );
  });
  await settle(30);
  // The copy's write is waiting for the upsert (the engine already decided).
  const copyWaiting = mockHold === null && mockUpsertRan.length === 1;
  fireEvent.press(
    r.getByLabelText(
      t.verse.highlightInColor.replace(
        '{{color}}',
        t.verse.highlightColorNames.green,
      ),
    ),
  );
  await settle(80);
  const row = mockTable.get(VID);
  const cloud = mockServer.get(DOC);
  const out = {
    copyWaiting,
    cola,
    tienda: row
      ? {color: HEX[row.color], reloj: row.updated_at - t0, nota: row.note}
      : null,
    nube: cloud
      ? cloud.deleted
        ? {lapida: (cloud.updatedAt as number) - t0}
        : {
            color: HEX[String(cloud.color)],
            reloj: (cloud.updatedAt as number) - t0,
            nota: cloud.note,
          }
      : null,
    pinta: painted(r),
    subidas: mockPushes
      .filter(x => x.key === DOC)
      .map(x =>
        x.data.deleted
          ? {lapida: (x.data.updatedAt as number) - t0}
          : {
              color: HEX[String(x.data.color)],
              reloj: (x.data.updatedAt as number) - t0,
            },
      ),
    pintaAlVolver: [] as string[],
  };
  r.unmount();
  const r2 = render(<ChapterReader />);
  await settle();
  out.pintaAlVolver = painted(r2);
  r2.unmount();
  return out;
}

afterEach(() => {
  clockSpy?.mockRestore();
  clockSpy = null;
  mockClockTapped = null;
  mockHold = null;
  mockUpsertRan.length = 0;
  mockSlow = false;
  mockSlowRelease.splice(0).forEach(f => f());
});

/** Taps green on Juan 3:1 (yellow) with no copy in the window. */
async function tapGreen() {
  const r = await openPicker();
  fireEvent.press(
    r.getByLabelText(
      t.verse.highlightInColor.replace(
        '{{color}}',
        t.verse.highlightColorNames.green,
      ),
    ),
  );
  await settle(80);
  return r;
}

describe('R9-884 (residuo) — el lector pinta el color guardado; sin fila, quita la pintura', () => {
  it('(a) copia azul MÁS NUEVA que el toque (+60 s): el lector pinta azul, como la tienda y la nube', async () => {
    const out = await copyBetweenUpsertAndRead('upsert', 60_000);
    expect(out.copyWaiting).toBe(true);
    expect(out.tienda).toMatchObject({color: 'azul'});
    expect(out.nube).toMatchObject({color: 'azul'});
    expect(out.pinta).toEqual(['azul']);
    expect(out.pintaAlVolver).toEqual(['azul']);
  });

  it('(a) copia azul apenas más nueva (+5 ms): el lector pinta azul', async () => {
    const out = await copyBetweenUpsertAndRead('upsert', 5);
    expect(out.copyWaiting).toBe(true);
    expect(out.tienda).toMatchObject({color: 'azul'});
    expect(out.pinta).toEqual(['azul']);
  });

  it.each([
    ['MÁS NUEVA', 60_000],
    ['MÁS VIEJA', -1000],
  ])(
    '(b) una lápida remota %s que el toque en la ventana: sin fila, el lector no pinta nada',
    async (_label, ahead) => {
      const out = await copyBetweenUpsertAndRead('delete', ahead);
      expect(out.copyWaiting).toBe(true);
      expect(out.tienda).toBeNull();
      expect(out.cola).toEqual([]);
      expect(out.pinta).toEqual([]);
      expect(out.pintaAlVolver).toEqual([]);
    },
  );

  it('control: copia azul MÁS VIEJA que el toque (-1 s), sin aplicación en vuelo: se encola el toque; todo verde', async () => {
    const out = await copyBetweenUpsertAndRead('upsert', -1000);
    expect(out.copyWaiting).toBe(true);
    expect(out.cola).toEqual([
      expect.objectContaining({color: 'verde', nota: 'nota remota'}),
    ]);
    expect(out.tienda).toMatchObject({color: 'verde'});
    expect(out.nube).toMatchObject({color: 'verde'});
    expect(out.pinta).toEqual(['verde']);
    expect(out.pintaAlVolver).toEqual(['verde']);
  });

  it('(c) copia azul más vieja (-1 s) con la aplicación remota en vuelo: el lector sigue pintando verde (hueco aceptado)', async () => {
    mockSlow = true;
    const out = await copyBetweenUpsertAndRead('upsert', -1000);
    expect(out.copyWaiting).toBe(true);
    // The service queued the tap and handed back its green row; the engine
    // dropped that write later (made inside the remote apply), so the store
    // and the cloud keep the copy. The drop happens after
    // `setHighlightColor` resolved: the reader cannot see it, so it paints
    // green until it is opened again. Not cured from the reader: the lost
    // tap is another gap, accepted apart (`src/lib/sync/`).
    expect(out.cola).toEqual([expect.objectContaining({color: 'verde'})]);
    expect(out.subidas).toEqual([]);
    expect(out.tienda).toMatchObject({color: 'azul'});
    expect(out.nube).toMatchObject({color: 'azul'});
    expect(out.pinta).toEqual(['verde']);
    expect(out.pintaAlVolver).toEqual(['azul']);
  });

  it('guarda: la escritura falla (rechaza): la pintura no cambia ni se quita', async () => {
    mockFailUpsert = true;
    const r = await tapGreen();
    expect(mockTable.get(VID)?.color).toBe(HighlightColor.YELLOW);
    expect(painted(r)).toEqual(['amarillo']);
    r.unmount();
  });

  it('guarda: sin copia en la ventana, el toque verde se pinta verde', async () => {
    const r = await tapGreen();
    expect(mockTable.get(VID)?.color).toBe(HighlightColor.GREEN);
    expect(painted(r)).toEqual(['verde']);
    r.unmount();
  });
});
