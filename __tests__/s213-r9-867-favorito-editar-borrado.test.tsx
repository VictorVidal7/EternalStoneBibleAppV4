/**
 * R9-867 (favorites) — with the disk of the sync intents slow, a favorite
 * deleted on one screen and edited on another during the wait: the delete
 * goes first (R9-843), the edit finds no row, and `updateFavorite` resolved
 * as if it had saved. The collection chip was lost without a word. Decided
 * by Victor in session 213 («Bloquear + avisar»): `updateFavorite` rejects
 * without a row, and the sheet shows its «No se pudo guardar el cambio».
 *
 * The delete comes from a probe button that calls the provider's
 * `removeFavorite`, as the reader's heart does; the Favorites tab keeps its
 * dialog up while it deletes (R9-874), so the tab cannot do both by itself.
 *
 * Lo REAL: the Favorites tab, `AddToCollectionSheet`, the
 * `FavoritesProvider`, the `SyncEngine` (with `intend`). Sustituido: SQLite
 * (an in-memory table), Firestore, NetInfo, router, icons, theme, language,
 * toasts (spy), memory deck, audio, hints. Harness from the S212 d9 probe.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react-native';

type Row = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  note?: string | null;
  createdAt: number;
  updatedAt: number;
};
const mockRows = new Map<string, Row>();
const mockCopy = (r: Row): Row => ({...r, tags: [...r.tags]});
const mockRowLog: string[] = [];

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getDatabase: jest.fn(async () => ({execAsync: async () => undefined})),
    getFavorites: jest.fn(async () =>
      Array.from(mockRows.values()).map(mockCopy),
    ),
    getFavoriteById: jest.fn(async (id: string) => {
      const row = mockRows.get(id);
      return row ? mockCopy(row) : null;
    }),
    addFavorite: jest.fn(async (f: Row) => {
      mockRows.set(f.id, mockCopy(f));
    }),
    updateFavorite: jest.fn(async (id: string, updates: Partial<Row>) => {
      const row = mockRows.get(id);
      mockRowLog.push(`${id} update fila=${row ? 'sí' : 'NO'}`);
      if (!row) return;
      for (const k of [
        'category',
        'rating',
        'tags',
        'note',
        'updatedAt',
      ] as const) {
        if (updates[k] !== undefined) {
          (row as Record<string, unknown>)[k] = updates[k];
        }
      }
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRowLog.push(`${id} borrado`);
      mockRows.delete(id);
    }),
  };
  return {__esModule: true, default: db, bibleDB: db};
});

type MockData = Record<string, unknown>;
const mockServer = new Map<string, MockData>();
const mockPushes: Array<{key: string; data: MockData}> = [];
const mockListeners = new Map<string, (snapshot: unknown) => void>();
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
        s: unknown,
      ) => void;
      mockListeners.set(path, next);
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
const mockFirestoreFn = Object.assign(
  () => ({collection: (path: string) => mockCollection(path)}),
  {FieldValue: {serverTimestamp: () => 'SERVER_TS'}},
);
jest.mock('../src/lib/sync/firestore', () => ({
  ...jest.requireActual('../src/lib/sync/firestore'),
  getFirestore: () => mockFirestoreFn,
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));
let mockEngineCtx: {engine: unknown} | undefined;
jest.mock('../src/context/SyncEngineContext', () => ({
  ...jest.requireActual('../src/context/SyncEngineContext'),
  useSyncEngineOptional: () => mockEngineCtx,
}));

const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => undefined,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
    press: jest.fn(),
  },
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {isDark: false, colors: mockColors, gradient: undefined};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToastLog: string[] = [];
const mockToast = {
  success: jest.fn((m: string) => mockToastLog.push(`success: ${m}`)),
  error: jest.fn((m: string) => mockToastLog.push(`error: ${m}`)),
  info: jest.fn((m: string) => mockToastLog.push(`info: ${m}`)),
  warning: jest.fn((m: string) => mockToastLog.push(`warning: ${m}`)),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockServices = {achievementService: null};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockDeck = {
  hasCard: () => false,
  addCard: jest.fn(),
  removeCard: jest.fn(),
};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockAudio = {loadChapter: jest.fn(), play: jest.fn()};
jest.mock('@/features/audio', () => ({
  buildVersePlaylist: jest.fn(),
  useAudioPlayer: () => mockAudio,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
const mockHint = {visible: false, dismiss: jest.fn()};
jest.mock('@hooks/useContextualHint', () => ({
  useContextualHint: () => mockHint,
}));

import FavoritesScreen from '../app/(tabs)/favorites';
import {TouchableOpacity} from 'react-native';
import {FavoritesProvider, useFavorites} from '../src/context/FavoritesContext';
import {setSyncEngine} from '../src/lib/sync';
import {
  INTENT_TIMEOUT_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = mockLang.t;
type Node = {props: {accessibilityState?: {selected?: boolean}}};
// The row «Colecciones» buttons carry accessibilityState; the header one does not.
const rowsManage = (r: {queryAllByLabelText: (l: string) => Node[]}) =>
  r
    .queryAllByLabelText(t.collections.manage)
    .filter(n => n.props.accessibilityState?.selected !== undefined);
const UID = 'uid-r9-867';
const FAVS = `users/${UID}/favorites`;
const HOUR = 3600_000;
let engine: SyncEngine;

const settle = async (turns = 8) => {
  for (let i = 0; i < turns; i++) await new Promise(r => setImmediate(r));
};
const store = AsyncStorage as unknown as {setItem: jest.Mock};
let restoreStore: (() => void) | null = null;
function hangIntents(): void {
  const realSet = store.setItem.getMockImplementation()!;
  restoreStore = () => store.setItem.mockImplementation(realSet);
  store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
    if (key === INTENTS_STORAGE_KEY) return new Promise(() => undefined);
    return (realSet as (...b: unknown[]) => unknown)(key, ...rest);
  });
}

function fav(id: string, verse: number, tags: string[], T: number): Row {
  return {
    id,
    verseId: `Salmos_23_${verse}`,
    book: 'Salmos',
    chapter: 23,
    verse,
    text: `Salmo 23:${verse}`,
    category: 'promise',
    rating: 3,
    tags,
    note: null,
    createdAt: 1000,
    updatedAt: T,
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockRows.clear();
  mockServer.clear();
  mockPushes.length = 0;
  mockListeners.clear();
  mockRowLog.length = 0;
  mockToastLog.length = 0;
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
});
afterEach(() => {
  jest.useRealTimers();
  restoreStore?.();
  restoreStore = null;
  engine.stop();
  cleanup();
  setSyncEngine(null);
  mockEngineCtx = undefined;
});

// Another screen deleting fav-1 (the reader's heart calls the same function).
function DeleteFromElsewhere() {
  const {removeFavorite} = useFavorites();
  return (
    <TouchableOpacity
      accessibilityLabel="probe-delete"
      onPress={() => void removeFavorite('fav-1')}
    />
  );
}

async function mount(opts: {hung: boolean}) {
  const T = Date.now() - HOUR;
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('favorites', UID), String(T));
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  mockRows.set('fav-1', fav('fav-1', 1, ['Promesas'], T + 60_000));
  mockRows.set('fav-2', fav('fav-2', 2, ['Consuelo'], T + 60_000));
  mockServer.set(`${FAVS}/fav-1`, {
    ...fav('fav-1', 1, ['Promesas'], T + 60_000),
  });
  mockServer.set(`${FAVS}/fav-2`, {
    ...fav('fav-2', 2, ['Consuelo'], T + 60_000),
  });
  const r = render(
    <FavoritesProvider>
      <FavoritesScreen />
      <DeleteFromElsewhere />
    </FavoritesProvider>,
  );
  await waitFor(() => expect(rowsManage(r)).toHaveLength(2));
  await act(async () => {
    await engine.start(UID);
    await settle(12);
  });
  if (opts.hung) hangIntents();
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  const step = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      await settle();
    });
  };
  const press = async (node: unknown) => {
    await act(async () => {
      fireEvent.press(node as never);
      await settle();
    });
  };
  return {r, step, press};
}

const saveError = `error: ${t.collections.saveError}`;
const pushesOfFav1 = () =>
  mockPushes
    .filter(p => p.key === `${FAVS}/fav-1`)
    .map(p => ({deleted: p.data.deleted, tags: p.data.tags}));

describe('R9-867 — an edit of a favorite deleted while it waited', () => {
  it('slow disk: delete elsewhere, then a chip: the sheet says it was not saved', async () => {
    const {r, step, press} = await mount({hung: true});
    await press(r.getByLabelText('probe-delete'));
    await step(200);
    // fav-1 is still on screen (its delete waits): open its sheet, tap a chip.
    expect(rowsManage(r)).toHaveLength(2);
    await press(rowsManage(r)[0]);
    await press(r.getByLabelText('Consuelo'));
    await step(INTENT_TIMEOUT_MS * 2);
    jest.useRealTimers();
    await act(async () => {
      await settle(20);
    });
    expect(mockRowLog).toEqual(['fav-1 borrado', 'fav-1 update fila=NO']);
    // The edit is lost (the delete was confirmed first), but not in silence.
    expect(mockToastLog).toEqual([saveError]);
    expect(mockRows.has('fav-1')).toBe(false);
    expect(pushesOfFav1()).toEqual([{deleted: true, tags: ['Promesas']}]);
  });

  it('control, healthy disk: the chip saves; no error', async () => {
    const {r, press} = await mount({hung: false});
    await press(rowsManage(r)[0]);
    await press(r.getByLabelText('Consuelo'));
    jest.useRealTimers();
    await act(async () => {
      await settle(20);
    });
    expect(mockRowLog).toEqual(['fav-1 update fila=sí']);
    expect(mockToastLog).toEqual([]);
    expect(mockRows.get('fav-1')?.tags).toEqual(['Promesas', 'Consuelo']);
    expect(pushesOfFav1()).toEqual([
      {deleted: false, tags: ['Promesas', 'Consuelo']},
    ]);
  });
});
