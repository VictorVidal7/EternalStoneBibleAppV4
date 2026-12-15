/**
 * S214 — R9-891: la galería REAL (app/(tabs)/highlights.tsx) y el lector REAL
 * montados a la vez, sobre la misma tabla, el mismo servicio y el mismo motor
 * (sonda de d2; arnés de revH, S213). La galería leía la fila antes de
 * `intend` y encolaba fuera de la cadena por versículo: con el disco de las
 * intenciones lento, «verde» en el lector y una nota guardada en la galería
 * dejaban la nube amarilla para siempre, y un ✕ antes de la nota la revivía en
 * la nube. Ahora `updateHighlight` toma su lugar en la cadena en la llamada,
 * lee dentro del turno y encola dentro del paso. Los casos «a N idas» (el
 * segundo toque unas idas a nativo después del primero) fallan si el paso de
 * la galería corre fuera de la cadena, aunque relea la fila (P1 de d2).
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
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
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

type Act = 'verde' | '✕' | 'galería guarda' | 'galería borra';

/** Both mounted; `first` at 0, `second` at `gap` ms (or, with `trips`, that
 *  many trips to native after it, with no settle in between); the disk of
 *  the intentions hung (or, with `hang: false`, sound). Store and cloud once
 *  the engine starts again. */
async function scenario(
  first: Act,
  second: Act,
  gap: number,
  opts: {hang?: boolean; trips?: number; confirm?: boolean} = {},
) {
  const {r, g} = await openBoth();
  const toast = require('@context/ToastContext').useToast();
  (toast.success as jest.Mock).mockClear();
  (toast.error as jest.Mock).mockClear();
  if (first === 'galería guarda' || second === 'galería guarda') {
    fireEvent.press(g.getAllByLabelText(t.edit)[0]);
    await settle(5);
    fireEvent.changeText(
      g.getByPlaceholderText(t.highlights.notePlaceholder),
      'nota galería',
    );
    await settle(5);
  }
  if (opts.hang !== false) hangIntents();
  startClock();
  /** A press with no settle after it. */
  const press = (what: Act) => {
    if (what === 'verde') {
      fireEvent.press(
        r.getByLabelText(
          t.verse.highlightInColor.replace(
            '{{color}}',
            t.verse.highlightColorNames.green,
          ),
        ),
      );
    } else if (what === '✕') {
      fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    } else {
      fireEvent.press(g.getByText(t.highlights.save));
    }
  };
  const doAct = async (what: Act) => {
    if (what === 'verde') await tapGreen(r);
    else if (what === '✕') await tapRemove(r);
    else if (what === 'galería guarda') {
      fireEvent.press(g.getByText(t.highlights.save));
      await settle();
    } else {
      fireEvent.press(g.getAllByLabelText(t.delete)[0]);
      await settle(5);
      const confirm = g.getAllByLabelText(t.delete);
      fireEvent.press(confirm[confirm.length - 1]);
      await settle();
    }
  };
  if (opts.trips !== undefined) {
    press(first);
    for (let i = 0; i < opts.trips; i++) {
      await act(async () => {
        await new Promise(resolve => setImmediate(resolve));
      });
    }
    press(second);
    await settle();
  } else {
    await doAct(first);
    await until(gap);
    await doAct(second);
  }
  await until(INTENT_TIMEOUT_MS);
  await until(gap + INTENT_TIMEOUT_MS + 200);
  if (opts.confirm) {
    // S215 (R9-898) — the ✕ asked: the note goes with the highlight.
    fireEvent.press(within(r.getByTestId('lector')).getByText(t.delete));
    await settle();
    await until(gap + INTENT_TIMEOUT_MS + 400);
  }
  await stopClock();
  await settle(60);
  engine.stop();
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle(80);
  const out = {
    ...snap(),
    saveError: (toast.error as jest.Mock).mock.calls.some(
      c => c[0] === t.highlights.saveError,
    ),
  };
  r.unmount();
  return out;
}

describe('R9-891 — the gallery and the reader with the disk of the intentions slow', () => {
  for (const gap of [200, 1000]) {
    it(`a colour in the reader, a note saved in the gallery at ${gap} ms: the cloud gets the reader's colour`, async () => {
      const at = gap + INTENT_TIMEOUT_MS + 200;
      expect(await scenario('verde', 'galería guarda', gap)).toEqual({
        tienda: `verde nota=nota galería reloj=${at}`,
        nube: `verde nota=nota galería reloj=${at}`,
        saveError: false,
      });
    });

    it(`✕ in the reader, a note saved in the gallery at ${gap} ms: the highlight stays deleted, and the gallery says it could not save`, async () => {
      expect(await scenario('✕', 'galería guarda', gap)).toEqual({
        tienda: null,
        nube: `lápida reloj=${INTENT_TIMEOUT_MS}`,
        saveError: true,
      });
    });
  }

  // Guards: what already converged stays as it was.
  it('the gallery saves first, a colour in the reader after: both kept', async () => {
    expect(await scenario('galería guarda', 'verde', 200)).toEqual({
      tienda: 'verde nota=nota galería reloj=3400',
      nube: 'verde nota=nota galería reloj=3400',
      saveError: false,
    });
  });

  it('the gallery deletes, a colour in the reader after: the colour', async () => {
    expect(await scenario('galería borra', 'verde', 200)).toEqual({
      tienda: 'verde nota=null reloj=3400',
      nube: 'verde nota=null reloj=3400',
      saveError: false,
    });
  });

  it('a colour in the reader, the gallery deletes after: deleted', async () => {
    expect(await scenario('verde', 'galería borra', 200)).toEqual({
      tienda: null,
      nube: 'lápida reloj=3400',
      saveError: false,
    });
  });

  // Tight: the second press a few trips to native after the first. The
  // gallery's step reads, writes and queues in the verse's chain: a step
  // run outside it (even reading the row again after its UPDATE) queued
  // against the reader's in the order of the trips, not of the taps.
  it('the gallery saves, the ✕ in the reader at once (disk hung): the ✕ asks for the note, and confirmed, deleted in both', async () => {
    // Outside the chain: the store kept «amarillo, nota» and the cloud the
    // tombstone, with the same clock, for good. S215 (R9-898) — the ✕ reads
    // the note once the gallery's edit ahead of it is done, and asks.
    expect(
      await scenario('galería guarda', '✕', 0, {trips: 0, confirm: true}),
    ).toEqual({
      tienda: null,
      nube: `lápida reloj=${INTENT_TIMEOUT_MS + 200}`,
      saveError: false,
    });
  });

  it('the gallery saves, a colour in the reader at once (disk hung): the colour and the note in both', async () => {
    // S215 — the guard the case above lost with R9-898 (the ✕ waits for the
    // gallery's edit and asks): outside the chain, the store kept «amarillo,
    // nota» and the cloud «verde» without the note, with the same clock.
    // R9-126 (S230) — both steps run in the same millisecond (the clock is
    // frozen): the colour, written after the gallery's edit, carries the
    // clock after it (`nextUpdatedAt`), not the same one.
    expect(await scenario('galería guarda', 'verde', 0, {trips: 0})).toEqual({
      tienda: `verde nota=nota galería reloj=${INTENT_TIMEOUT_MS + 1}`,
      nube: `verde nota=nota galería reloj=${INTENT_TIMEOUT_MS + 1}`,
      saveError: false,
    });
  });

  it('the ✕ in the reader, the gallery saves at once (disk sound): deleted, and the gallery says it could not save', async () => {
    // Outside the chain: the gallery's note revived the highlight over the
    // ✕ tapped before it.
    expect(
      await scenario('✕', 'galería guarda', 0, {trips: 0, hang: false}),
    ).toEqual({tienda: null, nube: 'lápida reloj=0', saveError: true});
  });

  it('a colour in the reader, the gallery saves two trips later (disk sound): the colour and the note in both', async () => {
    // R9-126 (S230) — the same millisecond for both (the clock is frozen):
    // the gallery's edit, written after the colour, carries the clock after
    // it (`nextUpdatedAt`).
    expect(
      await scenario('verde', 'galería guarda', 0, {trips: 2, hang: false}),
    ).toEqual({
      tienda: 'verde nota=nota galería reloj=1',
      nube: 'verde nota=nota galería reloj=1',
      saveError: false,
    });
  });
});

describe('R9-891 (round 2) — the gallery’s edit and a delete outside the chain', () => {
  // The sync adapter's delete (`removeHighlight`, a tombstone of the other
  // device) does not wait for the verse's chain. One that lands between the
  // step's read and its UPDATE leaves the UPDATE with no row: queued, the
  // edit revived the highlight over the newer tombstone (the cloud's clock
  // went back). The edit rejects instead (`changes === 0`).
  it('the gallery saves, a newer tombstone of the other device lands at once: deleted in both, and the edit rejects', async () => {
    const svc = require('@context/ServicesContext').useServices()
      .highlightService;
    const {buildHighlightRemotePayload} = jest.requireActual(
      '../src/lib/sync/adapters/highlights',
    );
    startClock();
    const res: string[] = [];
    void svc
      .updateHighlight(
        VID,
        {note: 'nota galería', category: null},
        (w: object) =>
          engine.queueWrite('highlights', VID, buildHighlightRemotePayload(w)),
      )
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
    await stopClock();
    await settle(60);
    engine.stop();
    engine = new SyncEngine();
    setSyncEngine(engine);
    engine.register(highlightsSyncAdapter);
    await engine.start(UID);
    await settle(80);
    expect({...snap(), res}).toEqual({
      tienda: null,
      nube: 'lápida reloj=1',
      res: [`rechaza: Highlight not found for verse: ${VID}`],
    });
  });
});
