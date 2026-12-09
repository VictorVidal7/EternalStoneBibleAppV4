/**
 * R9-884 — the reader colours a verse in one step (R9-866): upsert, read the
 * row back, queue what it read. A copy of the cloud that the sync engine
 * decided on BEFORE the tap (it read the old row, so LWW let it in) and
 * wrote AFTER the upsert, before the read, was read back and queued as this
 * device's edit: the other device's colour, clock and note went up again,
 * the newer tap was lost here and in the cloud, and the reader painted the
 * tap anyway. Now a row older than the tap is queued with the tap's colour
 * and clock over it; its echo brings the store to the tap.
 *
 * Lo REAL: the whole reader screen, the `HighlightService`, the highlights
 * adapter, the `SyncEngine` (its LWW, its mark before the apply, and the
 * per-doc suppression of the writes made inside an apply) and React. Lo
 * sustituido: the harness of `s212-r9-866-reloj-subrayado.test.tsx`
 * (SQLite as a table in memory with the trips to native expo-sqlite makes,
 * one per macrotask; Firestore, NetInfo, the reader's other sheets and
 * contexts). Forced: the adapter's write of the copy is sent once the tap's
 * upsert has run (`mockHold`), so it lands between the upsert and the read.
 *
 * Not measurable here: the order native's pool really gives those
 * statements, and how often a copy lands in those few trips.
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
    mockUpsertRan.splice(0).forEach(release => release());
  }
  return out;
}

function mockGated(sql: string, p: unknown[]): Promise<unknown> {
  const hold = mockHold;
  if (hold && hold(sql.replace(/\s+/g, ' ').trim())) {
    mockHold = null;
    return new Promise<void>(resolve => mockUpsertRan.push(resolve)).then(() =>
      mockExecuteSql(sql, p),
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
    });
  jest
    .spyOn(engine, 'queueDelete')
    .mockImplementation((c: string, id: string, data?: object) => {
      if (id === VID) calls.push('delete');
      remove(c, id, data);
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
  };
  r.unmount();
  return out;
}

afterEach(() => {
  mockHold = null;
  mockUpsertRan.length = 0;
});

describe('R9-884 — una copia de la nube escrita entre el upsert del toque y su lectura', () => {
  it('más vieja que el toque: sube el verde con el reloj del toque (y la nota de la copia); tienda, nube y pantalla verdes', async () => {
    const res = await copyBetweenUpsertAndRead('upsert', -1000);
    // It was: the step read the copy back and queued it as this device's
    // (blue, -1000, «nota remota»): blue in the store and the cloud, the
    // tap lost, and the reader painting green.
    expect(res.copyWaiting).toBe(true);
    expect(res.cola).toHaveLength(1);
    const [queued] = res.cola as Array<Exclude<Queued, 'delete'>>;
    expect(queued).toEqual({
      color: 'verde',
      reloj: expect.any(Number),
      nota: 'nota remota',
    });
    expect(queued.reloj).toBeGreaterThanOrEqual(0);
    expect({tienda: res.tienda, nube: res.nube, pinta: res.pinta}).toEqual({
      tienda: {color: 'verde', reloj: queued.reloj, nota: 'nota remota'},
      nube: {color: 'verde', reloj: queued.reloj, nota: 'nota remota'},
      pinta: ['verde'],
    });
  });

  it('guarda: más NUEVA que el toque (+60 s): se encola como está, como antes; queda la copia', async () => {
    const res = await copyBetweenUpsertAndRead('upsert', 60_000);
    expect(res.copyWaiting).toBe(true);
    expect({cola: res.cola, tienda: res.tienda, nube: res.nube}).toEqual({
      cola: [{color: 'azul', reloj: 60_000, nota: 'nota remota'}],
      tienda: {color: 'azul', reloj: 60_000, nota: 'nota remota'},
      nube: {color: 'azul', reloj: 60_000, nota: 'nota remota'},
    });
  });

  it('guarda: una lápida (más nueva que el toque): la fila se fue y no se encola nada, como antes; el verde no la revive con un reloj más viejo', async () => {
    const res = await copyBetweenUpsertAndRead('delete', 60_000);
    expect(res.copyWaiting).toBe(true);
    expect({cola: res.cola, tienda: res.tienda, nube: res.nube}).toEqual({
      cola: [],
      tienda: null,
      nube: {lapida: 60_000},
    });
  });
});
