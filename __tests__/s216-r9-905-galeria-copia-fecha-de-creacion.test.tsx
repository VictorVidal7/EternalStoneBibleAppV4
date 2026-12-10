/**
 * S216 — R9-905: la galería REAL guarda una nota y una copia del otro aparato
 * con OTRO `created_at` se aplica entre la lectura del paso de
 * `updateHighlight` y su UPDATE (la forma de R9-884 y R9-904). El UPDATE no
 * tocaba `created_at`: la tienda quedaba con la fecha de creación de la
 * copia y la nube con la leída (la que lleva lo encolado), para siempre;
 * color, nota, categoría y reloj coincidían. Ahora el UPDATE escribe también
 * el `created_at` leído: la fila y la nube quedan con el de la fila que la
 * edición leyó (la edición gana el doc entero, la decisión de R9-904).
 *
 * Lo REAL: la galería, el lector (montado al lado, el arnés de
 * `s214-r9-891-galeria-lector` y `s215-galeria-copia-en-el-paso`), el
 * `HighlightService`, el adaptador de subrayados y el `SyncEngine`. Lo
 * sustituido: SQLite como una tabla en memoria con las idas a nativo de
 * expo-sqlite (una por macrotarea), Firestore, NetInfo y los demás contextos.
 *
 * No medible aquí: cuántas idas hay de verdad entre la lectura y el UPDATE,
 * y cada cuánto llega una copia en esa ventana.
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
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';
import HighlightsScreen from '../app/(tabs)/highlights';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
const UID = 'uid-r9-866';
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
/** The fake clock when the taps began. */
let t0 = 0;
/** The `created_at` of the row the gallery edits (set in `beforeEach`). */
let rowCreated = 0;
let now = 0;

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
  rowCreated = T;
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

// ---------------- S216: R9-905, una copia con otro created_at en el paso de la galería ----------------
HEXG[HighlightColor.BLUE] = 'azul';

/** The creation date the copy of the other device brings (not the row's). */
const COPY_CREATED = 4242;

/** The gallery's Save, and `trips` trips to native later a copy of the
 *  other device (blue, with another `created_at`, newer than the row and
 *  older than the edit, or with `ahead` newer than the edit) delivered by
 *  the listener. Store and cloud once the engine starts again. */
async function saveThenCopy(trips: number, ahead = false) {
  const {r, g} = await openBoth();
  const toast = require('@context/ToastContext').useToast();
  (toast.error as jest.Mock).mockClear();
  fireEvent.press(g.getAllByLabelText(t.edit)[0]);
  await settle(5);
  fireEvent.changeText(
    g.getByPlaceholderText(t.highlights.notePlaceholder),
    'nota galería',
  );
  await settle(5);
  startClock();
  mockTick = true;
  const copy = {
    verseId: VID,
    bookId: 'John',
    chapter: 3,
    verse: 1,
    color: HighlightColor.BLUE,
    note: null,
    category: null,
    createdAt: COPY_CREATED,
    updatedAt: ahead ? Date.now() + 2 * HOUR : Date.now() - 30 * 60_000,
  };
  fireEvent.press(g.getByText(t.highlights.save));
  for (let i = 0; i < trips; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
  mockServer.set(DOC, copy);
  mockListeners.get(`users/${UID}/highlights`)?.(
    mockSnapshot([{id: VID, data: copy}]),
  );
  await settle();
  await until(INTENT_TIMEOUT_MS + 200);
  await stopClock();
  mockTick = false;
  await settle(60);
  engine.stop();
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle(80);
  const out = {
    ...snap(),
    creadoTienda: mockTable.get(VID)?.created_at,
    creadoNube: mockServer.get(DOC)?.createdAt,
    saveError: (toast.error as jest.Mock).mock.calls.some(
      c => c[0] === t.highlights.saveError,
    ),
  };
  r.unmount();
  return out;
}

describe('R9-905 — a copy with another created_at lands inside the gallery’s step', () => {
  // Between the step's read and its UPDATE: the store kept the copy's
  // created_at and the cloud the one read, with everything else equal.
  for (const trips of [0, 1, 2]) {
    it(`the copy ${trips} trips after Save: store and cloud keep the created_at read`, async () => {
      const out = await saveThenCopy(trips);
      expect(out.tienda).toMatch(/^amarillo nota=nota galería reloj=\d+$/);
      expect(out.nube).toBe(out.tienda);
      expect(out.creadoTienda).toBe(rowCreated);
      expect(out.creadoNube).toBe(rowCreated);
      expect(out.saveError).toBe(false);
    });
  }

  // R9-904's decision: the edit wins the whole doc, also over a copy newer
  // than the edit that lands in the step.
  it('a copy newer than the edit, 1 trip after Save: the created_at read, in both', async () => {
    const out = await saveThenCopy(1, true);
    expect(out.tienda).toMatch(/^amarillo nota=nota galería reloj=\d+$/);
    expect(out.nube).toBe(out.tienda);
    expect(out.creadoTienda).toBe(rowCreated);
    expect(out.creadoNube).toBe(rowCreated);
    expect(out.saveError).toBe(false);
  });

  // Guard (green with and without the fix): the copy lands after the UPDATE
  // and does go in (blue, created_at 4242, measured by revH); the echo of
  // the edit itself then overwrites it, so store and cloud converge on the
  // edit, as in the base.
  it('the copy 5 trips after Save: the created_at read, in both', async () => {
    const out = await saveThenCopy(5);
    expect(out.tienda).toMatch(/^amarillo nota=nota galería reloj=\d+$/);
    expect(out.nube).toBe(out.tienda);
    expect(out.creadoTienda).toBe(rowCreated);
    expect(out.creadoNube).toBe(rowCreated);
    expect(out.saveError).toBe(false);
  });
});
