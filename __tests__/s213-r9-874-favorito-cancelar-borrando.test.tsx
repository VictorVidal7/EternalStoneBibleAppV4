/**
 * R9-874 — with the disk of the sync intents slow, the delete of a favorite
 * waits up to 3 s with the confirm dialog still up. «Cancelar» closed it as
 * if the delete had stopped, the delete went on, and then the toast said
 * «Favorito eliminado exitosamente». A second «Eliminar» deleted again.
 * Until the delete is back the dialog stays; «Cancelar» says the delete goes
 * on. Decided in session 213 by the lane (with the orchestrator's leave),
 * in the spirit of Victor's choice for R9-867 («Bloquear + avisar»); what
 * Victor decided for favorites is only that `updateFavorite` rejects
 * without a row and the screen says so. A delete that FAILS lets go of the
 * dialog again (the `finally`, round 2).
 *
 * Lo REAL: the Favorites tab, `ConfirmDialog`, `AddToCollectionSheet`, the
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
// Round 2 — how many next SQLite deletes fail.
const mockFail = {n: 0};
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
      if (mockFail.n > 0) {
        mockFail.n--;
        mockRowLog.push(`${id} falla`);
        throw new Error('disco');
      }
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
import {FavoritesProvider} from '../src/context/FavoritesContext';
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
const UID = 'uid-r9-874';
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
  // The trash of fav-1 (the first row) opens the dialog.
  const openDialog = async () => press(r.getAllByLabelText(t.delete)[0]);
  // The dialog's «Eliminar» is the last button with that label.
  const confirm = async () => {
    const buttons = r.getAllByLabelText(t.delete);
    await press(buttons[buttons.length - 1]);
  };
  const dialogUp = () => r.queryByLabelText(t.cancel) !== null;
  return {r, step, press, openDialog, confirm, dialogUp};
}

const inProgress = `info: ${t.favorites.removeInProgress}`;
const removed = `success: ${t.favorites.removedSuccessfully}`;
const failed = `error: ${t.favorites.removeError}`;
const tombstones = () =>
  mockPushes.filter(p => p.key === `${FAVS}/fav-1` && p.data.deleted === true);

describe('R9-874 — «Cancelar» while the favorite is being deleted', () => {
  it('slow disk: «Cancelar» keeps the dialog and says the delete goes on', async () => {
    const {r, step, press, openDialog, confirm, dialogUp} = await mount({
      hung: true,
    });
    await openDialog();
    await confirm();
    await step(200);
    expect(dialogUp()).toBe(true);
    await press(r.getByLabelText(t.cancel));
    // The dialog stays and the user is told: no «cancelled» that is not.
    expect(dialogUp()).toBe(true);
    expect(mockToastLog).toEqual([inProgress]);
    expect(rowsManage(r)).toHaveLength(2);

    await step(INTENT_TIMEOUT_MS);
    jest.useRealTimers();
    await act(async () => {
      await settle(20);
    });
    // The delete lands, the dialog closes, and the «removed» toast is true.
    expect(dialogUp()).toBe(false);
    expect(rowsManage(r)).toHaveLength(1);
    expect(mockRowLog).toEqual(['fav-1 borrado']);
    expect(mockToastLog).toEqual([inProgress, removed]);
    expect(tombstones()).toHaveLength(1);
  });

  it('slow disk: a second «Eliminar» does not delete twice', async () => {
    const {step, openDialog, confirm, dialogUp} = await mount({hung: true});
    await openDialog();
    await confirm();
    await step(200);
    await confirm();
    await step(INTENT_TIMEOUT_MS * 2);
    jest.useRealTimers();
    await act(async () => {
      await settle(20);
    });
    expect(dialogUp()).toBe(false);
    expect(mockRowLog).toEqual(['fav-1 borrado']);
    expect(mockToastLog).toEqual([removed]);
  });

  it('control, healthy disk: «Eliminar» closes at once; no notice', async () => {
    const {r, openDialog, confirm, dialogUp} = await mount({hung: false});
    await openDialog();
    await confirm();
    expect(dialogUp()).toBe(false);
    expect(rowsManage(r)).toHaveLength(1);
    expect(mockToastLog).toEqual([removed]);
  });

  it('control: «Cancelar» before «Eliminar» closes and deletes nothing', async () => {
    const {r, press, openDialog, dialogUp, step} = await mount({hung: true});
    await openDialog();
    await press(r.getByLabelText(t.cancel));
    expect(dialogUp()).toBe(false);
    await step(INTENT_TIMEOUT_MS);
    expect(rowsManage(r)).toHaveLength(2);
    expect(mockRowLog).toEqual([]);
    expect(mockToastLog).toEqual([]);
  });
});

describe('R9-874 round 2 — a delete that fails lets go of the dialog', () => {
  beforeEach(() => {
    mockFail.n = 0;
  });
  const failOnce = async () => {
    const m = await mount({hung: false});
    mockFail.n = 1;
    await m.openDialog();
    await m.confirm();
    jest.useRealTimers();
    await act(async () => {
      await settle(20);
    });
    return m;
  };

  it('after the failure «Eliminar» tries again and deletes', async () => {
    const {r, confirm, dialogUp} = await failOnce();
    expect(dialogUp()).toBe(true);
    expect(mockToastLog).toEqual([failed]);
    await confirm();
    await act(async () => {
      await settle(20);
    });
    expect(mockRowLog).toEqual(['fav-1 falla', 'fav-1 borrado']);
    expect(dialogUp()).toBe(false);
    expect(rowsManage(r)).toHaveLength(1);
    expect(mockToastLog).toEqual([failed, removed]);
  });

  it('after the failure «Cancelar» closes, with no «being removed» notice', async () => {
    const {r, press, dialogUp} = await failOnce();
    await press(r.getByLabelText(t.cancel));
    expect(dialogUp()).toBe(false);
    expect(mockToastLog).toEqual([failed]);
    expect(rowsManage(r)).toHaveLength(2);
  });
});
