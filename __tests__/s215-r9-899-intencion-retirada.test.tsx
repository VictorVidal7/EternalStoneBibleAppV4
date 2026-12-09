/**
 * S215 — R9-899: el «Guardar» de la galería que rechaza (sin fila, R9-415; o
 * `changes === 0`) ya había pedido su `intend` en la llamada (R9-891), y esa
 * escritura anunciada no llegaba nunca a la cola: la intención no bajaba a
 * `pending` 0 en todo el proceso. Si después se coloreaba el versículo, se
 * unía a ella y quedaba en disco: el arranque siguiente volvía a subir la
 * fila (mismos datos, mismo reloj). Ahora `updateHighlight` la retira
 * (`SyncEngine.intendOrWithdraw`) cuando rechaza sin haber escrito nada.
 *
 * Lo REAL: la galería, el lector, el `HighlightService`, el adaptador de
 * subrayados, el `SyncEngine` y sus intenciones (`IntentLog`). Lo
 * sustituido: el arnés de `s214-r9-891-galeria-lector` (SQLite como una
 * tabla en memoria con las idas a nativo de expo-sqlite, Firestore,
 * NetInfo, los demás contextos). Medido por revG (S214) y d2 (S215).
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
  if (s.startsWith('SELECT * FROM highlights ORDER BY')) {
    return out([...mockTable.values()]);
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
// eslint-disable-next-line no-var
var mockTick = false;
function mockDrainSql() {
  mockDraining = false;
  // S214 d2 — the clock ticks 1 ms per trip (with the fake timers on).
  if (mockTick) jest.setSystemTime(Date.now() + 1);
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
    getVerse: jest.fn(async () => ({text: 'texto de la galería'})),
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

// eslint-disable-next-line no-var
var mockFocusOn = false;
jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    // The gallery loads on focus; the reader (mounted first) does not.
    useFocusEffect: (cb: () => void) => {
      const React = require('react');
      const on = React.useRef(mockFocusOn).current;
      React.useEffect(() => (on ? cb() : undefined), [on, cb]);
    },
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
jest.mock('@components/insights/HighlightsImageModal', () => ({
  HighlightsImageModal: () => null,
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
import {
  INTENT_TIMEOUT_MS,
  START_READ_TIMEOUT_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';
import HighlightsScreen from '../app/(tabs)/highlights';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
const UID = 'uid-r9-866';
const OTHER = 'uid-r9-899-otra';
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

import {useState} from 'react';
import {View} from 'react-native';
import {within} from '@testing-library/react-native';

// ---------------- S214 d2: R9-891, galería REAL y lector REAL ----------------
const HEXG: Record<string, string> = {
  [HighlightColor.YELLOW]: 'amarillo',
  [HighlightColor.GREEN]: 'verde',
};
const fmt = (color: unknown, note: unknown, clock: number) =>
  `${HEXG[String(color)] ?? String(color)} nota=${String(note ?? null)} reloj=${clock - t0}`;
const snap = () => {
  const row = mockTable.get(VID);
  const cloud = mockServer.get(DOC);
  return {
    tienda: row ? fmt(row.color, row.note, row.updated_at) : null,
    nube: cloud
      ? cloud.deleted
        ? `lápida reloj=${(cloud.updatedAt as number) - t0}`
        : fmt(cloud.color, cloud.note, cloud.updatedAt as number)
      : null,
  };
};
/** One tree (the testing library queries the last one rendered): the
 *  reader, and the REAL gallery mounted next to it once the picker is open
 *  (it loads on focus; the reader does not run its focus effects). */
let showGallery: (on: boolean) => void = () => undefined;
function Both() {
  const [on, setOn] = useState(false);
  showGallery = setOn;
  return (
    <>
      <View testID="lector">
        <ChapterReader />
      </View>
      {on ? (
        <View testID="galeria">
          <HighlightsScreen />
        </View>
      ) : null}
    </>
  );
}
async function openBoth() {
  const r = render(<Both />);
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
  mockFocusOn = true;
  await act(async () => showGallery(true));
  mockFocusOn = false;
  await settle();
  const g = within(r.getByTestId('galeria'));
  return {r, g};
}

// ---------------- S215: R9-899, la intención de un «Guardar» que rechaza ----------------
const intentsOnDisk = async () => {
  const raw = await AsyncStorage.getItem(INTENTS_STORAGE_KEY);
  const list = raw ? (JSON.parse(raw) as Array<{id: string}>) : [];
  return list.map(i => i.id);
};
/** What this process still counts as announced and not queued, for the
 *  verse (the in-memory list of the intentions). */
const pendingHere = () =>
  (
    engine as unknown as {
      intents: {
        get: (u: string, c: string, i: string) => {pending: number} | undefined;
      };
    }
  ).intents.get(UID, 'highlights', VID)?.pending ?? 0;
/** R9-880 — whether the verse's intention is marked as copied over. */
const copiedHere = () =>
  (
    engine as unknown as {
      intents: {
        get: (u: string, c: string, i: string) => {copied?: true} | undefined;
      };
    }
  ).intents.get(UID, 'highlights', VID)?.copied === true;
const pushesFrom = (from: number) =>
  mockPushes
    .slice(from)
    .map(p =>
      p.data.deleted
        ? `lápida reloj=${(p.data.updatedAt as number) - t0}`
        : fmt(p.data.color, p.data.note, p.data.updatedAt as number),
    );

/** The engine starts again (a new process would read the same disk). */
async function restart() {
  engine.stop();
  await settle(20);
  const from = mockPushes.length;
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle(80);
  return {subidas: pushesFrom(from), ...snap()};
}

const openEditor = async (g: ReturnType<typeof within>) => {
  fireEvent.press(g.getAllByLabelText(t.edit)[0]);
  await settle(5);
  fireEvent.changeText(
    g.getByPlaceholderText(t.highlights.notePlaceholder),
    'nota galería',
  );
  await settle(5);
};
/** The colour picker of verse 1, open (after a ✕ the selection is gone). */
const openPicker = async (r: ReturnType<typeof render>) => {
  if (r.queryByText(t.verse.highlight) === null) return;
  fireEvent.press(r.getByText(t.verse.highlight));
  await settle(5);
};
const pickVerse = async (r: ReturnType<typeof render>) => {
  fireEvent.press(
    r.getByLabelText(
      t.verse.verseA11yLabel
        .replace('{{n}}', '1')
        .replace('{{text}}', 'texto 3:1'),
    ),
  );
  await settle(5);
};

describe('R9-899 — a Save of the gallery that rejects takes its intention back', () => {
  it('the other device deletes with the editor open; Save rejects; green in the reader; the next start sends nothing again', async () => {
    const {r, g} = await openBoth();
    const toast = require('@context/ToastContext').useToast();
    (toast.error as jest.Mock).mockClear();
    await openEditor(g);
    startClock();
    mockTick = true;
    const tomb = {verseId: VID, deleted: true, updatedAt: Date.now() + 1};
    mockServer.set(DOC, tomb);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: tomb}]),
    );
    await settle();
    await until(500);
    fireEvent.press(g.getByText(t.highlights.save));
    await settle();
    await until(INTENT_TIMEOUT_MS + 700);
    // CONTROL: Save rejected (R9-415).
    expect(
      (toast.error as jest.Mock).mock.calls.some(
        c => c[0] === t.highlights.saveError,
      ),
    ).toBe(true);
    await openPicker(r);
    await tapGreen(r);
    await until(2 * INTENT_TIMEOUT_MS + 900);
    await stopClock();
    mockTick = false;
    await settle(60);
    expect(pendingHere()).toBe(0);
    expect(await intentsOnDisk()).toEqual([]);
    const after = await restart();
    expect(after.subidas).toEqual([]);
    expect(after.tienda).toMatch(/^verde nota=null reloj=\d+$/);
    expect(after.nube).toBe(after.tienda);
    r.unmount();
  });

  it('Save rejects; a copy of the other device brings the verse back: the intention is not left marked as copied', async () => {
    // R9-880 — `copied` (a copy applied over a write still announced) goes
    // once every announced write joined the queue: left announced, it stayed
    // for the whole process, and a write of the doc waiting for the owner
    // sealed nothing (`SyncEngine.enqueue`).
    const {r, g} = await openBoth();
    const toast = require('@context/ToastContext').useToast();
    (toast.error as jest.Mock).mockClear();
    await openEditor(g);
    startClock();
    mockTick = true;
    const tomb = {verseId: VID, deleted: true, updatedAt: Date.now() + 1};
    mockServer.set(DOC, tomb);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: tomb}]),
    );
    await settle();
    await until(500);
    fireEvent.press(g.getByText(t.highlights.save));
    await settle();
    await until(INTENT_TIMEOUT_MS + 700);
    // CONTROL: Save rejected (R9-415).
    expect(
      (toast.error as jest.Mock).mock.calls.some(
        c => c[0] === t.highlights.saveError,
      ),
    ).toBe(true);
    const back = {
      verseId: VID,
      bookId: 'John',
      chapter: 3,
      verse: 1,
      color: HighlightColor.GREEN,
      note: null,
      category: null,
      createdAt: Date.now() - HOUR,
      updatedAt: Date.now(),
    };
    mockServer.set(DOC, back);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: back}]),
    );
    await settle();
    await until(INTENT_TIMEOUT_MS + 1_400);
    await stopClock();
    mockTick = false;
    await settle(60);
    // CONTROL: the copy was applied.
    expect(snap().tienda).toBe(fmt(HighlightColor.GREEN, null, back.updatedAt));
    expect(copiedHere()).toBe(false);
    expect(pendingHere()).toBe(0);
    r.unmount();
  });

  it('✕ in the reader, Save in the gallery at once (disk sound), then green: the next start sends nothing again', async () => {
    const {r, g} = await openBoth();
    await openEditor(g);
    startClock();
    mockTick = true;
    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    fireEvent.press(g.getByText(t.highlights.save));
    await settle();
    await until(INTENT_TIMEOUT_MS + 200);
    await pickVerse(r);
    await openPicker(r);
    await tapGreen(r);
    await until(2 * INTENT_TIMEOUT_MS + 400);
    await stopClock();
    mockTick = false;
    await settle(60);
    expect(pendingHere()).toBe(0);
    expect(await intentsOnDisk()).toEqual([]);
    const after = await restart();
    expect(after.subidas).toEqual([]);
    expect(after.tienda).toMatch(/^verde nota=null reloj=\d+$/);
    expect(after.nube).toBe(after.tienda);
    r.unmount();
  });

  it('✕ in the reader, Save in the gallery 200 ms later (disk of the intentions hung): nothing stays announced', async () => {
    const {r, g} = await openBoth();
    await openEditor(g);
    hangIntents();
    startClock();
    await tapRemove(r);
    await until(200);
    fireEvent.press(g.getByText(t.highlights.save));
    await settle();
    await until(INTENT_TIMEOUT_MS);
    await until(INTENT_TIMEOUT_MS + 400);
    await stopClock();
    await settle(60);
    // The gallery's intention was added in memory before its write to disk
    // (which never came back): taken back all the same.
    expect(pendingHere()).toBe(0);
    expect(snap()).toEqual({
      tienda: null,
      nube: `lápida reloj=${INTENT_TIMEOUT_MS}`,
    });
    r.unmount();
  });

  it('a newer tombstone lands inside the step (the UPDATE changes no row); green after: the next start sends nothing again', async () => {
    const svc = require('@context/ServicesContext').useServices()
      .highlightService;
    const {buildHighlightRemotePayload} = jest.requireActual(
      '../src/lib/sync/adapters/highlights',
    );
    const queue = (w: object) =>
      engine.queueWrite('highlights', VID, buildHighlightRemotePayload(w));
    startClock();
    const res: string[] = [];
    void svc
      .updateHighlight(VID, {note: 'nota galería', category: null}, queue)
      .then(
        () => res.push('guardado'),
        (e: Error) => res.push('rechaza: ' + e.message),
      );
    const tomb = {verseId: VID, deleted: true, updatedAt: Date.now() + 1};
    mockServer.set(DOC, tomb);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: tomb}]),
    );
    await settle();
    await until(INTENT_TIMEOUT_MS + 200);
    // CONTROL: the edit rejected.
    expect(res).toEqual([`rechaza: Highlight not found for verse: ${VID}`]);
    // R9-880 — the tombstone was applied over the write still announced
    // (`copied`); taken back, the mark goes with it (revG #2).
    expect(copiedHere()).toBe(false);
    await svc.setHighlightColor(VID, 'John', 3, 1, HighlightColor.GREEN, queue);
    await settle();
    await until(2 * INTENT_TIMEOUT_MS + 400);
    await stopClock();
    await settle(60);
    expect(pendingHere()).toBe(0);
    expect(await intentsOnDisk()).toEqual([]);
    const after = await restart();
    expect(after.subidas).toEqual([]);
    expect(after.nube).toBe(after.tienda);
  });
});

// ---------------- S215 d2c: retira solo la suya (revH #4, #5, #6) ----------------
/** Whether the doc has an intention in memory (with `pending` 0 or not). */
const intentHere = (uid = UID) =>
  (
    engine as unknown as {
      intents: {get: (u: string, c: string, i: string) => object | undefined};
    }
  ).intents.get(uid, 'highlights', VID) !== undefined;

describe('R9-899 — the withdraw takes back only the write of its own call', () => {
  it('another write of the doc first, then the gallery: its withdraw takes back one of the two', async () => {
    const other = engine.intend('highlights', VID);
    const own = engine.intendOrWithdraw('highlights', VID);
    await other;
    await own.turn;
    await settle(10);
    expect(pendingHere()).toBe(2);
    own.withdraw();
    expect(pendingHere()).toBe(1);
  });

  it('the gallery first, another write joins after it: its withdraw takes back one of the two', async () => {
    // A join stores a new intention (`IntentLog.add`): the one the gallery
    // noted is not the doc's one any more, and its write still counts there.
    const own = engine.intendOrWithdraw('highlights', VID);
    await own.turn;
    await settle(10);
    const other = engine.intend('highlights', VID);
    await other;
    await settle(10);
    expect(pendingHere()).toBe(2);
    own.withdraw();
    expect(pendingHere()).toBe(1);
  });

  it('a withdraw called twice takes back one write', async () => {
    const other = engine.intend('highlights', VID);
    const own = engine.intendOrWithdraw('highlights', VID);
    await other;
    await own.turn;
    await settle(10);
    own.withdraw();
    own.withdraw();
    expect(pendingHere()).toBe(1);
  });

  it('alone: its withdraw leaves nothing announced', async () => {
    const own = engine.intendOrWithdraw('highlights', VID);
    await own.turn;
    await settle(10);
    expect(pendingHere()).toBe(1);
    own.withdraw();
    expect(pendingHere()).toBe(0);
  });

  it('a Save that did write takes nothing back: another write of the doc stays announced', async () => {
    // revG #1 — the withdraw is only for an edit that wrote nothing; one
    // whose UPDATE changed the row is the write its intention announced.
    const svc = require('@context/ServicesContext').useServices()
      .highlightService;
    const {buildHighlightRemotePayload} = jest.requireActual(
      '../src/lib/sync/adapters/highlights',
    );
    const queue = (w: object) =>
      engine.queueWrite('highlights', VID, buildHighlightRemotePayload(w));
    await engine.intend('highlights', VID);
    await settle(10);
    // CONTROL: the other write is announced, not queued.
    expect(pendingHere()).toBe(1);
    await svc.updateHighlight(VID, {note: 'nota', category: null}, queue);
    await settle(10);
    expect(pendingHere()).toBe(1);
  });

  it('noted late (the first read of the intentions hangs past the deadline), taken back before: nothing stays announced', async () => {
    engine.stop();
    await settle(10);
    const store = AsyncStorage as unknown as {getItem: jest.Mock};
    const realGet = store.getItem.getMockImplementation()!;
    restoreDisk = () => store.getItem.mockImplementation(realGet);
    let release!: () => void;
    const back = new Promise<void>(resolve => {
      release = resolve;
    });
    store.getItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
      const read = () =>
        (realGet as (...a: unknown[]) => unknown)(key, ...rest);
      return key === INTENTS_STORAGE_KEY ? back.then(read) : read();
    });
    engine = new SyncEngine();
    setSyncEngine(engine);
    engine.register(highlightsSyncAdapter);
    startClock();
    // The start's own read of the intentions waits with it (one read per
    // process, `IntentLog.load`); the start resolves later, on its deadline.
    const started = engine.start(UID);
    await settle();
    await until(START_READ_TIMEOUT_MS + 100);
    const own = engine.intendOrWithdraw('highlights', VID);
    await settle();
    await until(START_READ_TIMEOUT_MS + INTENT_TIMEOUT_MS + 200);
    await started;
    await own.turn;
    // CONTROL: back at its deadline, not in the list yet.
    expect(intentHere()).toBe(false);
    own.withdraw();
    release();
    await settle(20);
    // CONTROL: the read came back and the intention was added then.
    expect(intentHere()).toBe(true);
    expect(pendingHere()).toBe(0);
  });

  it('a start of another account drops it, this account makes a new one: the old withdraw leaves the new one announced', async () => {
    const own = engine.intendOrWithdraw('highlights', VID);
    await own.turn;
    await settle(10);
    expect(pendingHere()).toBe(1);
    engine.stop();
    await settle(10);
    await engine.start(OTHER);
    await settle(40);
    // CONTROL: the start of the other account dropped it (`keepFor`).
    expect(intentHere()).toBe(false);
    engine.stop();
    await settle(10);
    await engine.start(UID);
    await settle(40);
    const fresh = engine.intend('highlights', VID);
    await fresh;
    await settle(10);
    expect(pendingHere()).toBe(1);
    own.withdraw();
    expect(pendingHere()).toBe(1);
  });
});
