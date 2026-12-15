/**
 * R9-866 — «the 2 deletes and the 3 colours» of one highlight, with the key
 * of the intentions hung: since R9-843 the colour wins, but the cloud's clock
 * went back (the tombstone went up with its clock and, after it, the colour
 * with the older clock of its TAP), and with no network the store stayed
 * with no highlight until the network came back. The reader chose «update or
 * create» BEFORE the wait (the row was still there), and `updateHighlight`
 * took its clock before `intend`: after the wait its UPDATE found no row.
 * Now the reader colours through `setHighlightColor`: after its turn it takes
 * the clock and sends ONE statement that updates the row or creates it, so
 * SQLite decides with the state after the wait. `updateHighlight` takes its
 * clock after `intend` too.
 *
 * R9-866 (round 2) — the colour read its row right behind the upsert, with
 * no await: a delete tapped after it, with the two turns back together,
 * made fewer trips to native and was queued FIRST; the queue kept the colour
 * and the highlight removed came back. And native may run that read before
 * the upsert: the row read was the one before the tap. Now each tap of a
 * verse is one step (write, read, queue) that starts once the earlier one
 * of that verse queued, and the read waits for the upsert.
 *
 * Lo REAL: the whole reader screen (`handleApplyHighlight`, its picker), the
 * `HighlightService` and the highlights adapter, the `SyncEngine` and React.
 * Lo sustituido: SQLite (the `highlights` table in memory; each statement is
 * sent in the trips to native expo-sqlite makes: a write three, a read five
 * with a row and three with none; one trip per macrotask, oldest first, or a
 * pending read first with `mockReadsFirst`), Firestore (a collection's
 * listener, `set` with merge and its echo; every `set` is kept, in order),
 * NetInfo, and the reader's other sheets and contexts (the harness of
 * `s211-r9-843-orden-nota-lector.test.tsx`).
 *
 * Not measurable here: that the phone's disk takes more than 3 s with that
 * key (the test hangs it by hand), SQLite's upsert itself (the fake table
 * plays `INSERT … ON CONFLICT(verse_id) DO UPDATE`), and how long a trip
 * takes on the phone (the count of trips is read from expo-sqlite's code).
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
        result = mockRunSql(sql, p) as typeof result;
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
    executeSql: (sql: string, p: unknown[] = []) => mockExecuteSql(sql, p),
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
import bibleDB from '../src/lib/database';
import {HighlightColor} from '../src/lib/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {setSyncEngine} from '../src/lib/sync';
import {highlightsSyncAdapter} from '../src/lib/sync/adapters/highlights';
import {
  INTENT_TIMEOUT_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
const UID = 'uid-r9-866';
const HOUR = 60 * 60 * 1000;
const VID = 'John:3:1';
const DOC = `users/${UID}/highlights/${VID}`;
const GREEN = HighlightColor.GREEN;

/** Microtasks AND macrotasks: the table answers one macrotask later. */
async function settle(turns = 40) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}

let engine: SyncEngine;
const disk = AsyncStorage as unknown as {setItem: jest.Mock};
/** Puts back what a test replaced in AsyncStorage, also when it failed. */
let restoreDisk: (() => void) | null = null;
/** The fake clock when the taps began. */
let t0 = 0;
let now = 0;

/** The key of the intentions does not answer from here on. */
function hangIntents() {
  const realSet = disk.setItem.getMockImplementation()!;
  restoreDisk = () => disk.setItem.mockImplementation(realSet);
  disk.setItem.mockImplementation((key: unknown, ...rest: unknown[]) =>
    key === INTENTS_STORAGE_KEY
      ? new Promise(() => undefined)
      : (realSet as (...a: unknown[]) => unknown)(key, ...rest),
  );
}

function startClock() {
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  t0 = Date.now();
  now = 0;
}

/** The fake clock goes on to `at` ms since the taps began. */
async function until(at: number) {
  await act(async () => {
    jest.advanceTimersByTime(at - now);
  });
  now = at;
  await settle();
}

async function stopClock() {
  await until(now + 2 * INTENT_TIMEOUT_MS);
  jest.useRealTimers();
  await settle(60);
}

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

const tapRemove = async (r: ReturnType<typeof render>) => {
  fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
  await settle();
};
const tapGreen = async (r: ReturnType<typeof render>) => {
  fireEvent.press(
    r.getByLabelText(
      t.verse.highlightInColor.replace(
        '{{color}}',
        t.verse.highlightColorNames.green,
      ),
    ),
  );
  await settle();
};

/** The clocks the cloud received for the doc, in ms since the taps began. */
const pushedClocks = (): number[] =>
  mockPushes
    .filter(p => p.key === DOC)
    .map(p => (p.data.updatedAt as number) - t0);
const neverBack = (clocks: number[]): boolean =>
  clocks.every((c, i) => i === 0 || c >= clocks[i - 1]);
/** The highlight of `VID`, in the store and in the cloud. */
const seen = (): {tienda: string | null; nube: string | null} => {
  const cloud = mockServer.get(DOC);
  return {
    tienda: mockTable.get(VID)?.color ?? null,
    nube: cloud ? (cloud.deleted ? 'lápida' : String(cloud.color)) : null,
  };
};
const queueOnDisk = async (): Promise<
  Array<{id: string; data: {deleted?: boolean; updatedAt: number}}>
> => JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]');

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
  jest.useRealTimers();
  restoreDisk?.();
  restoreDisk = null;
  engine.stop();
  setSyncEngine(null);
});

afterAll(() => setAchievementServiceInstance(null));

describe('R9-866 — el lector: «el 2 borra y el 3 colorea», con el disco colgado', () => {
  it('el ✕ a los 0 ms y el verde a los 200 en la misma hoja: gana el verde, y el reloj de la nube no vuelve atrás', async () => {
    const r = await openPicker();
    hangIntents();
    startClock();
    await tapRemove(r);
    await until(200);
    await tapGreen(r);
    await until(INTENT_TIMEOUT_MS);
    await until(INTENT_TIMEOUT_MS + 200);
    await stopClock();
    // It was: the reader read the row (still there) and chose an UPDATE,
    // with the clock of the tap (200 ms); the delete went first (3000) and
    // the UPDATE found no row; the colour went up after the tombstone with
    // 200: the cloud's clock went back 2800 ms (the store came back green
    // with the echo).
    expect({
      filas: mockRan,
      relojesDeLaNube: pushedClocks(),
      elRelojDeLaNubeNuncaVuelveAtras: neverBack(pushedClocks()),
      ...seen(),
    }).toEqual({
      // S215 (R9-903) — the echo of its own tombstone, with no row here,
      // runs no second delete (the adapter's `removeHighlight`): here it ran
      // before the green; landing after it, it took the green row.
      filas: [`${VID} borrado`, `${VID}=${GREEN}`],
      relojesDeLaNube: [INTENT_TIMEOUT_MS, INTENT_TIMEOUT_MS + 200],
      elRelojDeLaNubeNuncaVuelveAtras: true,
      tienda: GREEN,
      nube: GREEN,
    });
    r.unmount();
  });

  it('lo mismo SIN RED: la tienda queda verde (quedaba sin subrayado hasta que volvía la red) y la cola lleva el verde con el reloj de su turno', async () => {
    engine.__setOnlineForTests(false);
    const r = await openPicker();
    hangIntents();
    startClock();
    await tapRemove(r);
    await until(200);
    await tapGreen(r);
    await until(INTENT_TIMEOUT_MS);
    await until(INTENT_TIMEOUT_MS + 200);
    await stopClock();
    const queued = (await queueOnDisk()).filter(q => q.id === VID);
    expect({
      filas: mockRan,
      tienda: mockTable.get(VID)?.color ?? null,
      relojDeLaTienda: (mockTable.get(VID)?.updated_at ?? 0) - t0,
      cola: queued.map(q => ({
        borrado: q.data.deleted === true,
        reloj: q.data.updatedAt - t0,
      })),
      nube: seen().nube,
    }).toEqual({
      filas: [`${VID} borrado`, `${VID}=${GREEN}`],
      tienda: GREEN,
      relojDeLaTienda: INTENT_TIMEOUT_MS + 200,
      cola: [{borrado: false, reloj: INTENT_TIMEOUT_MS + 200}],
      nube: HighlightColor.YELLOW,
    });
    r.unmount();
  });
});

describe('R9-866 — el orden de R9-843 sigue igual, con el lector real', () => {
  it('el verde a los 0 ms y el ✕ a los 200: queda borrado, con su lápida', async () => {
    const r = await openPicker();
    hangIntents();
    startClock();
    await tapGreen(r);
    await until(200);
    await tapRemove(r);
    await until(INTENT_TIMEOUT_MS);
    await until(INTENT_TIMEOUT_MS + 200);
    await stopClock();
    expect({
      filas: mockRan,
      relojesDeLaNube: pushedClocks(),
      ...seen(),
    }).toEqual({
      // S215 (R9-903) — the echo of its own tombstone, with no row here,
      // runs no second delete.
      filas: [`${VID}=${GREEN}`, `${VID} borrado`],
      relojesDeLaNube: [INTENT_TIMEOUT_MS, INTENT_TIMEOUT_MS + 200],
      tienda: null,
      nube: 'lápida',
    });
    r.unmount();
  });

  it('los dos turnos vuelven juntos (otro doc pasó su plazo): el verde a los 200 y el ✕ a los 3000 salen en ese orden, y queda borrado', async () => {
    const r = await openPicker();
    hangIntents();
    startClock();
    // Another doc waits on the hung disk: past its deadline (3000 ms), the
    // next ones skip the disk, and the ✕ only waits for the green's turn.
    void engine.intend('favorites', 'otro-doc');
    await settle(5);
    await until(200);
    await tapGreen(r);
    await until(INTENT_TIMEOUT_MS);
    await tapRemove(r);
    await until(INTENT_TIMEOUT_MS + 200);
    await stopClock();
    // Both come back at 3200, microtasks apart: the delete's step starts
    // once the colour's step queued, so its tombstone goes up last.
    // R9-126 (S230) — it was [3200, 3200]: the tombstone had the colour's
    // very clock. A delete made now comes after the copy it removes
    // (`nextUpdatedAt`): with the clock not past the colour's, one more.
    expect({
      filas: mockRan,
      relojesDeLaNube: pushedClocks(),
      ...seen(),
    }).toEqual({
      // S215 (R9-903) — no second delete from its own tombstone's echo.
      filas: [`${VID}=${GREEN}`, `${VID} borrado`],
      relojesDeLaNube: [INTENT_TIMEOUT_MS + 200, INTENT_TIMEOUT_MS + 201],
      tienda: null,
      nube: 'lápida',
    });
    r.unmount();
  });

  it('R9-44 sigue: cambiar el color de un subrayado con nota y categoría no las toca (ni su id ni su created_at), y la nube las recibe', async () => {
    const before = {...mockTable.get(VID)!, note: 'lo que escribí'};
    mockTable.set(VID, {...before, category: 'promise'});
    const r = await openPicker();
    await tapGreen(r);
    await settle(20);
    const row = mockTable.get(VID)!;
    const pushed = mockPushes.filter(p => p.key === DOC).map(p => p.data);
    expect({
      fila: {
        id: row.id,
        color: row.color,
        note: row.note,
        category: row.category,
        created_at: row.created_at,
      },
      nube: pushed.map(d => ({
        color: d.color,
        note: d.note,
        category: d.category,
        createdAt: d.createdAt,
      })),
    }).toEqual({
      fila: {
        id: before.id,
        color: GREEN,
        note: 'lo que escribí',
        category: 'promise',
        created_at: before.created_at,
      },
      nube: [
        {
          color: GREEN,
          note: 'lo que escribí',
          category: 'promise',
          createdAt: before.created_at,
        },
      ],
    });
    r.unmount();
  });

  it('un versículo sin subrayado: el verde crea la fila, y sube', async () => {
    mockTable.clear();
    mockServer.clear();
    const r = await openPicker();
    await tapGreen(r);
    await settle(20);
    expect({...seen(), filas: mockRan}).toEqual({
      tienda: GREEN,
      nube: GREEN,
      filas: [`${VID}=${GREEN}`],
    });
    r.unmount();
  });
});

describe('R9-866 — el servicio: el reloj es el de la vuelta de `intend`', () => {
  it('`updateHighlight` con el disco colgado: la fila y lo que devuelve llevan el reloj de cuando volvió (3000), no el del toque (0)', async () => {
    const service = new HighlightService(bibleDB as never);
    hangIntents();
    startClock();
    let saved: {updatedAt: number} | null = null;
    void service.updateHighlight(VID, {note: 'nota'}).then(h => (saved = h));
    await settle(5);
    await until(INTENT_TIMEOUT_MS);
    await stopClock();
    expect({
      devuelto: saved ? (saved as {updatedAt: number}).updatedAt - t0 : null,
      fila: (mockTable.get(VID)?.updated_at ?? 0) - t0,
      nota: mockTable.get(VID)?.note,
    }).toEqual({
      devuelto: INTENT_TIMEOUT_MS,
      fila: INTENT_TIMEOUT_MS,
      nota: 'nota',
    });
  });
});

describe('R9-866 (ronda 2) — el orden de la cola no depende de las idas a nativo, con el lector real', () => {
  const BLUE = HighlightColor.BLUE;
  const tapBlue = async (r: ReturnType<typeof render>) => {
    fireEvent.press(
      r.getByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.blue,
        ),
      ),
    );
    await settle();
  };
  /** What the reader queued for `VID`, in order (the queue keeps the last). */
  function spyQueue(): string[] {
    const calls: string[] = [];
    const write = engine.queueWrite.bind(engine);
    const remove = engine.queueDelete.bind(engine);
    jest
      .spyOn(engine, 'queueWrite')
      .mockImplementation((c: string, id: string, data: object) => {
        if (id === VID) {
          calls.push(`write ${String((data as {color: string}).color)}`);
        }
        write(c, id, data);
      });
    jest
      .spyOn(engine, 'queueDelete')
      .mockImplementation((c: string, id: string, data?: object) => {
        if (id === VID) {
          calls.push(
            `delete ${data ? String((data as {color: string}).color) : 'sin payload'}`,
          );
        }
        remove(c, id, data);
      });
    return calls;
  }
  /** `first` at 200 ms and `second` at 3000, with the key of the intentions
   *  hung and another doc past its deadline: both turns come back at 3200,
   *  microtasks apart. */
  async function together(
    first: (r: ReturnType<typeof render>) => Promise<void>,
    second: (r: ReturnType<typeof render>) => Promise<void>,
  ) {
    const r = await openPicker();
    const cola = spyQueue();
    hangIntents();
    startClock();
    void engine.intend('favorites', 'otro-doc');
    await settle(5);
    await until(200);
    await first(r);
    await until(INTENT_TIMEOUT_MS);
    await second(r);
    await until(INTENT_TIMEOUT_MS + 200);
    await stopClock();
    const clocks = pushedClocks();
    r.unmount();
    return {cola, nuncaVuelveAtras: neverBack(clocks), ...seen()};
  }

  it('X1: el verde y el ✕ con los turnos juntos (amarillo antes): la cola recibe el verde y DESPUÉS el borrado; queda borrado', async () => {
    // It was: the delete (three trips) answered before the read behind the
    // upsert (five): the queue got the delete, then the green; the green
    // stayed here and in the cloud.
    expect(await together(tapGreen, tapRemove)).toEqual({
      cola: [`write ${GREEN}`, `delete ${GREEN}`],
      nuncaVuelveAtras: true,
      tienda: null,
      nube: 'lápida',
    });
  });

  it('X3b: lo mismo sin subrayado antes: queda borrado, y la lápida lleva el verso', async () => {
    mockTable.clear();
    mockServer.clear();
    // It was: `delete sin payload`, then `write verde`: the green stayed.
    expect(await together(tapGreen, tapRemove)).toEqual({
      cola: [`write ${GREEN}`, `delete ${GREEN}`],
      nuncaVuelveAtras: true,
      tienda: null,
      nube: 'lápida',
    });
  });

  it('X2: el ✕ y el verde con los turnos juntos: queda verde (guarda)', async () => {
    expect(await together(tapRemove, tapGreen)).toEqual({
      cola: [`delete ${HighlightColor.YELLOW}`, `write ${GREEN}`],
      nuncaVuelveAtras: true,
      tienda: GREEN,
      nube: GREEN,
    });
  });

  it('X3: el verde y el azul con los turnos juntos: queda azul (guarda)', async () => {
    expect(await together(tapGreen, tapBlue)).toEqual({
      cola: [`write ${GREEN}`, `write ${BLUE}`],
      nuncaVuelveAtras: true,
      tienda: BLUE,
      nube: BLUE,
    });
  });

  it('X6: lo mismo sin subrayado antes: queda azul (guarda)', async () => {
    mockTable.clear();
    mockServer.clear();
    expect(await together(tapGreen, tapBlue)).toEqual({
      cola: [`write ${GREEN}`, `write ${BLUE}`],
      nuncaVuelveAtras: true,
      tienda: BLUE,
      nube: BLUE,
    });
  });

  it('X4: nativo corre la lectura antes que el upsert, un versículo sin subrayado: el verde se encola, sube y se pinta', async () => {
    mockTable.clear();
    mockServer.clear();
    const r = await openPicker();
    const cola = spyQueue();
    mockReadsFirst = true;
    await tapGreen(r);
    await settle(30);
    mockReadsFirst = false;
    // It was: the read found no row yet: nothing queued, nothing painted,
    // and a green row on this phone only.
    expect({
      cola,
      ...seen(),
      pinta: JSON.stringify(r.toJSON()).includes(GREEN),
    }).toEqual({
      cola: [`write ${GREEN}`],
      tienda: GREEN,
      nube: GREEN,
      pinta: true,
    });
    r.unmount();
  });

  it('X5: lo mismo con un amarillo con nota y categoría: sube el verde con su nota y el reloj de la fila', async () => {
    mockTable.set(VID, {
      ...mockTable.get(VID)!,
      note: 'lo que escribí',
      category: 'promise',
    });
    const r = await openPicker();
    const cola = spyQueue();
    mockReadsFirst = true;
    await tapGreen(r);
    await settle(30);
    mockReadsFirst = false;
    const cloud = mockServer.get(DOC)!;
    // It was: the yellow went up, with the clock of an hour ago.
    expect({
      cola,
      ...seen(),
      nota: cloud.note,
      relojDeLaNubeIgualAlDeLaFila:
        cloud.updatedAt === mockTable.get(VID)?.updated_at,
    }).toEqual({
      cola: [`write ${GREEN}`],
      tienda: GREEN,
      nube: GREEN,
      nota: 'lo que escribí',
      relojDeLaNubeIgualAlDeLaFila: true,
    });
    r.unmount();
  });
});
