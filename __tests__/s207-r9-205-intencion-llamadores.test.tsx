/**
 * R9-205 — the callers: the intention goes to disk BEFORE the row is written.
 *
 * A favorite (or a highlight) is written to SQLite and queued after, in
 * AsyncStorage: two stores, two commits. A process that ended between them
 * left the edit on this phone only, for good: local L2, cloud L1, queue
 * empty (S31, S197, S200). `FavoritesContext` and `HighlightService` now
 * await `SyncEngine.intend` before their write, and the next start of the
 * account sends what the row holds (the engine's side is in
 * `s207-r9-205-intencion-motor.test.ts`).
 *
 * Lo REAL: the `FavoritesProvider` (with its adapter), `HighlightService`
 * and the highlights adapter, the `SyncEngine` and React. Lo sustituido:
 * SQLite (two tables in memory: `favorites` with the partial UPDATE of the
 * real one, `highlights` with the statements the service and its adapter
 * use), Firestore (the least the engine uses: a collection's listener, `set`
 * with merge and its echo, `get`), NetInfo, and of SyncEngineContext only
 * `useSyncEngineOptional`.
 *
 * «The process ends»: from the moment the row is written no write of
 * AsyncStorage lands (`makeProcess`); then the tree unmounts, and a NEW
 * engine and a NEW provider start over the same disk and the same tables.
 *
 * And what the wait costs the screen (S207, condition 2): the heart shows
 * after one read of the row and one write of AsyncStorage; with a disk that
 * does not answer, after `INTENT_TIMEOUT_MS`, once.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';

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

/** The `favorites` table, in memory. */
const mockRows = new Map<string, Row>();
/** The `highlights` table, by `verse_id` (UNIQUE). */
const mockHighlights = new Map<string, HRow>();
const mockCopy = (r: Row): Row => ({...r, tags: [...r.tags]});
/** Called once a WRITE of a row landed (the user's, not a remote apply's
 *  INSERT OR REPLACE of favorites): where the process ends. */
let mockAfterRowWrite: (() => void) | null = null;
/** What happened, in order: the test's own trace. */
const mockTrace: string[] = [];
/** When set, the next write of a favorite's row rejects. */
let mockRowWriteFails = false;

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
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
      if (mockRowWriteFails) throw new Error('SQLITE_BUSY');
      mockRows.set(f.id, mockCopy(f));
      mockTrace.push('row');
      mockAfterRowWrite?.();
    }),
    updateFavorite: jest.fn(async (id: string, updates: Partial<Row>) => {
      const row = mockRows.get(id);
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
      mockTrace.push('row');
      mockAfterRowWrite?.();
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRows.delete(id);
      mockTrace.push('row');
      mockAfterRowWrite?.();
    }),
    executeSql: jest.fn(async (sql: string, p: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('INSERT OR REPLACE INTO favorites')) {
        mockRows.set(p[0] as string, {
          id: p[0] as string,
          verseId: p[1] as string,
          book: p[2] as string,
          chapter: p[3] as number,
          verse: p[4] as number,
          text: p[5] as string,
          category: p[6] as string,
          rating: p[7] as number,
          tags: JSON.parse(p[8] as string) as string[],
          note: p[9] as string | null,
          createdAt: p[10] as number,
          updatedAt: p[11] as number,
        });
        return {changes: 1};
      }
      if (s.startsWith('INSERT OR REPLACE INTO highlights')) {
        mockHighlights.set(p[1] as string, {
          id: p[0] as string,
          verse_id: p[1] as string,
          book_id: p[2] as string,
          chapter: p[3] as number,
          verse: p[4] as number,
          color: p[5] as string,
          category: (p[6] as string | null) ?? null,
          note: (p[7] as string | null) ?? null,
          created_at: p[8] as number,
          updated_at: p[9] as number,
        });
        mockTrace.push('row');
        mockAfterRowWrite?.();
        return {changes: 1};
      }
      // R9-905 — `updateHighlight` writes the created_at it read, too.
      if (
        s.startsWith(
          'UPDATE highlights SET color = ?, created_at = ?, updated_at = ?',
        )
      ) {
        const row = mockHighlights.get(p[3] as string);
        if (row) {
          row.color = p[0] as string;
          row.created_at = p[1] as number;
          row.updated_at = p[2] as number;
        }
        mockTrace.push('row');
        mockAfterRowWrite?.();
        return {changes: row ? 1 : 0};
      }
      if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
        mockHighlights.delete(p[0] as string);
        mockTrace.push('row');
        mockAfterRowWrite?.();
        return {changes: 1};
      }
      if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
        const row = mockHighlights.get(p[0] as string);
        const arr = row ? [{...row}] : [];
        return {rows: {_array: arr, length: arr.length}};
      }
      throw new Error('sentencia no prevista en la prueba: ' + s);
    }),
  },
}));

// ---- Firestore: the least the engine uses ----
type MockData = Record<string, unknown>;
/** The cloud: `${collection}/${id}` → doc. */
const mockServer = new Map<string, MockData>();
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

/** The test's engine, for the provider. */
let mockEngineCtx: {engine: unknown} | undefined;
jest.mock('../src/context/SyncEngineContext', () => ({
  ...jest.requireActual('../src/context/SyncEngineContext'),
  useSyncEngineOptional: () => mockEngineCtx,
}));

import bibleDB from '../src/lib/database';
import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {HighlightColor} from '../src/lib/highlights';
import {setSyncEngine} from '../src/lib/sync';
import {
  buildHighlightRemotePayload,
  highlightsSyncAdapter,
} from '../src/lib/sync/adapters/highlights';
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

const UID = 'uid-r9-205';
const HOUR = 60 * 60 * 1000;
const FAVS = `users/${UID}/favorites`;
const HLS = `users/${UID}/highlights`;
const VERSE = {
  book: 'Salmos',
  chapter: 23,
  verse: 1,
  text: 'Jehová es mi pastor.',
};

let engine: SyncEngine;
let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  mockTrace.push(`screen:${captured.favorites.length}`);
  return <Text>{captured.favorites.length}</Text>;
}

const settle = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const store = AsyncStorage as unknown as {
  multiSet: jest.Mock;
  setItem: jest.Mock;
  removeItem: jest.Mock;
  multiRemove: jest.Mock;
};

/** The process, as far as the disk can tell: once `dies()`, no write of
 *  AsyncStorage lands (SQLite keeps what was written before). */
function makeProcess() {
  const real = {
    multiSet: store.multiSet.getMockImplementation()!,
    setItem: store.setItem.getMockImplementation()!,
    removeItem: store.removeItem.getMockImplementation()!,
    multiRemove: store.multiRemove.getMockImplementation()!,
  };
  let dead = false;
  for (const k of Object.keys(real) as Array<keyof typeof real>) {
    store[k].mockImplementation((...args: unknown[]) =>
      dead
        ? Promise.resolve(null)
        : (real[k] as (...a: unknown[]) => unknown)(...args),
    );
  }
  return {
    dies: () => {
      dead = true;
    },
    restarts: () => {
      dead = false;
      for (const k of Object.keys(real) as Array<keyof typeof real>) {
        store[k].mockImplementation(real[k] as (...a: unknown[]) => unknown);
      }
    },
  };
}

function rowWith(note: string, updatedAt: number): Row {
  return {
    id: 'fav-1',
    verseId: 'Salmos_23_1',
    book: 'Salmos',
    chapter: 23,
    verse: 1,
    text: 'Jehová es mi pastor; nada me faltará.',
    category: 'promise',
    rating: 3,
    tags: [],
    note,
    createdAt: 1000,
    updatedAt,
  };
}

async function seedAccount(T: number) {
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('favorites', UID), String(T));
  await AsyncStorage.setItem(cursorStorageKey('highlights', UID), String(T));
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
}

/** The app starts: a provider over the tables, and the engine of the test. */
let tree: ReturnType<typeof render> | null = null;
async function mountApp() {
  captured = null;
  tree = render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
  await waitFor(() => expect(captured?.loading).toBe(false));
  await act(async () => {
    await engine.start(UID);
    await settle();
  });
}

/** The process ended: the tree is gone, and a new engine starts over the same
 *  disk and the same tables. */
async function restartApp(proc: {restarts: () => void}) {
  await act(async () => {
    engine.stop();
    await settle();
  });
  tree?.unmount();
  tree = null;
  proc.restarts();
  mockAfterRowWrite = null;
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
}

const queueOnDisk = async (): Promise<unknown[]> =>
  JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]');
const intentsOnDisk = () => AsyncStorage.getItem(INTENTS_STORAGE_KEY);

beforeEach(async () => {
  await AsyncStorage.clear();
  captured = null;
  mockRows.clear();
  mockHighlights.clear();
  mockServer.clear();
  mockListeners.clear();
  mockTrace.length = 0;
  mockAfterRowWrite = null;
  mockRowWriteFails = false;
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
});

/** Puts back what a test replaced in AsyncStorage, also when it failed. */
let restoreStore: (() => void) | null = null;

afterEach(() => {
  jest.useRealTimers();
  restoreStore?.();
  restoreStore = null;
  engine.stop();
  tree = null;
  cleanup();
  setSyncEngine(null);
  mockEngineCtx = undefined;
});

describe('R9-205 — favoritos: el proceso muere entre la fila y la cola', () => {
  it('editar: la fila queda en L2 con la cola vacía, y al reiniciar L2 sube', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    // This phone and the cloud hold L1.
    mockRows.set('fav-1', rowWith('L1', T + 60_000));
    mockServer.set(`${FAVS}/fav-1`, {...rowWith('L1', T + 60_000)});
    await mountApp();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    await act(async () => {
      await captured!.updateFavorite('fav-1', {note: 'L2'});
      await settle();
    });
    // The finding, as measured: the row has the edit, the queue on disk does
    // not, and the cloud still holds L1.
    expect(mockRows.get('fav-1')?.note).toBe('L2');
    expect(await queueOnDisk()).toEqual([]);
    expect(mockServer.get(`${FAVS}/fav-1`)?.note).toBe('L1');

    await restartApp(proc);
    await mountApp();
    await act(async () => {
      await settle(12);
    });
    expect(mockServer.get(`${FAVS}/fav-1`)).toMatchObject({
      note: 'L2',
      updatedAt: mockRows.get('fav-1')!.updatedAt,
      deleted: false,
    });
    expect(engine.__getQueueForTests()).toEqual([]);
    expect(await intentsOnDisk()).toBeNull();
  });

  it('alta: el favorito nuevo sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    await mountApp();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    await act(async () => {
      await captured!.addFavorite(VERSE, 'promise', 4, [], 'nueva');
      await settle();
    });
    const id = [...mockRows.keys()][0];
    expect(id).toBeDefined();
    expect(await queueOnDisk()).toEqual([]);
    expect(mockServer.has(`${FAVS}/${id}`)).toBe(false);

    await restartApp(proc);
    await mountApp();
    await act(async () => {
      await settle(12);
    });
    expect(mockServer.get(`${FAVS}/${id}`)).toMatchObject({
      note: 'nueva',
      verseId: mockRows.get(id)!.verseId,
      deleted: false,
    });
    expect(await intentsOnDisk()).toBeNull();
  });

  it('borrado: la lápida sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    mockRows.set('fav-1', rowWith('L1', T + 60_000));
    mockServer.set(`${FAVS}/fav-1`, {...rowWith('L1', T + 60_000)});
    await mountApp();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    await act(async () => {
      await captured!.removeFavorite('fav-1');
      await settle();
    });
    expect(mockRows.has('fav-1')).toBe(false);
    expect(await queueOnDisk()).toEqual([]);
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBeUndefined();

    await restartApp(proc);
    await mountApp();
    await act(async () => {
      await settle(12);
    });
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBe(true);
    expect(mockRows.has('fav-1')).toBe(false);
    expect(await intentsOnDisk()).toBeNull();
  });

  it('sin muerte: una edición deja la cola y ninguna intención en disco', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    mockRows.set('fav-1', rowWith('L1', T + 60_000));
    await mountApp();
    engine.__setOnlineForTests(false);
    await act(async () => {
      await captured!.updateFavorite('fav-1', {note: 'L2'});
      await settle();
    });
    expect(await queueOnDisk()).toHaveLength(1);
    expect(await intentsOnDisk()).toBeNull();
  });
});

describe('R9-205 — subrayados: el proceso muere entre la fila y la cola', () => {
  const VID = 'Juan:3:16';
  /** As the reader does: the service writes, and the screen queues after. */
  async function startWithService() {
    engine.register(highlightsSyncAdapter);
    const service = new HighlightService(bibleDB as never);
    await service.initialize();
    await engine.start(UID);
    await settle();
    return service;
  }
  async function restart(proc: {restarts: () => void}) {
    engine.stop();
    await settle();
    proc.restarts();
    mockAfterRowWrite = null;
    engine = new SyncEngine();
    setSyncEngine(engine);
    engine.register(highlightsSyncAdapter);
    await engine.start(UID);
    await settle(12);
  }

  it('alta: el subrayado nuevo sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    const service = await startWithService();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    const h = await service.addHighlight(
      VID,
      'Juan',
      3,
      16,
      HighlightColor.YELLOW,
    );
    engine.queueWrite('highlights', VID, buildHighlightRemotePayload(h));
    await settle();
    expect(mockHighlights.has(VID)).toBe(true);
    expect(await queueOnDisk()).toEqual([]);

    await restart(proc);
    expect(mockServer.get(`${HLS}/${VID}`)).toMatchObject({
      color: HighlightColor.YELLOW,
      updatedAt: h.updatedAt,
      deleted: false,
    });
    expect(await intentsOnDisk()).toBeNull();
  });

  it('editar el color: el color nuevo sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    mockHighlights.set(VID, {
      id: 'h1',
      verse_id: VID,
      book_id: 'Juan',
      chapter: 3,
      verse: 16,
      color: HighlightColor.YELLOW,
      category: null,
      note: null,
      created_at: T,
      updated_at: T + 60_000,
    });
    mockServer.set(`${HLS}/${VID}`, {
      verseId: VID,
      color: HighlightColor.YELLOW,
      updatedAt: T + 60_000,
    });
    const service = await startWithService();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    const h = await service.updateHighlight(VID, {color: HighlightColor.GREEN});
    engine.queueWrite('highlights', VID, buildHighlightRemotePayload(h));
    await settle();
    expect(mockHighlights.get(VID)?.color).toBe(HighlightColor.GREEN);
    expect(await queueOnDisk()).toEqual([]);

    await restart(proc);
    expect(mockServer.get(`${HLS}/${VID}`)).toMatchObject({
      color: HighlightColor.GREEN,
      deleted: false,
    });
  });

  it('borrado: la lápida sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    mockHighlights.set(VID, {
      id: 'h1',
      verse_id: VID,
      book_id: 'Juan',
      chapter: 3,
      verse: 16,
      color: HighlightColor.YELLOW,
      category: null,
      note: null,
      created_at: T,
      updated_at: T + 60_000,
    });
    mockServer.set(`${HLS}/${VID}`, {
      verseId: VID,
      color: HighlightColor.YELLOW,
      updatedAt: T + 60_000,
    });
    const service = await startWithService();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    mockAfterRowWrite = proc.dies;
    await service.removeHighlight(VID);
    engine.queueDelete('highlights', VID);
    await settle();
    expect(mockHighlights.has(VID)).toBe(false);
    expect(await queueOnDisk()).toEqual([]);

    await restart(proc);
    expect(mockServer.get(`${HLS}/${VID}`)?.deleted).toBe(true);
    expect(mockHighlights.has(VID)).toBe(false);
  });

  it('el borrado que aplica el adaptador (una copia de la nube) no deja intención', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    mockHighlights.set(VID, {
      id: 'h1',
      verse_id: VID,
      book_id: 'Juan',
      chapter: 3,
      verse: 16,
      color: HighlightColor.YELLOW,
      category: null,
      note: null,
      created_at: T,
      updated_at: T + 60_000,
    });
    await startWithService();
    const seen: Array<string | null> = [];
    mockAfterRowWrite = () => {
      void intentsOnDisk().then(v => seen.push(v));
    };
    // The other device deleted it: the adapter removes the row through the
    // same service (`removeHighlight`), inside the engine's apply.
    const tomb = {verseId: VID, updatedAt: T + 120_000, deleted: true};
    mockServer.set(`${HLS}/${VID}`, tomb);
    mockListeners.get(HLS)!(mockSnapshot([{id: VID, data: tomb}]));
    await settle();
    expect(mockHighlights.has(VID)).toBe(false);
    expect(seen).toEqual([null]);
    expect(await intentsOnDisk()).toBeNull();
  });
});

describe('R9-205 — lo que la intención le cuesta a la pantalla (S207, condición 2)', () => {
  it('un toque al corazón: una lectura de la fila y una escritura de AsyncStorage antes de la fila; el corazón aparece igual', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    await mountApp();
    const db = bibleDB as unknown as {
      getFavoriteById: jest.Mock;
      addFavorite: jest.Mock;
    };
    db.getFavoriteById.mockClear();
    db.addFavorite.mockClear();
    const realSet = store.setItem.getMockImplementation()!;
    const realRemove = store.removeItem.getMockImplementation()!;
    restoreStore = () => {
      store.setItem.mockImplementation(realSet);
      store.removeItem.mockImplementation(realRemove);
    };
    store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
      if (key === INTENTS_STORAGE_KEY) mockTrace.push('intent');
      return (realSet as (...a: unknown[]) => unknown)(key, ...rest);
    });
    store.removeItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
      if (key === INTENTS_STORAGE_KEY) mockTrace.push('intent-gone');
      return (realRemove as (...a: unknown[]) => unknown)(key, ...rest);
    });
    mockTrace.length = 0;
    const t0 = Date.now();
    await act(async () => {
      await captured!.addFavorite(VERSE, 'promise', 4);
    });
    const waited = Date.now() - t0;
    await act(async () => {
      await settle();
    });
    // The order: the intention, then the row; then the screen shows the
    // heart, and the intention leaves once the queue is on disk.
    expect(mockTrace.slice(0, 2)).toEqual(['intent', 'row']);
    expect([...mockTrace].sort()).toEqual(
      ['intent', 'intent-gone', 'row', 'screen:1'].sort(),
    );
    // What the tap waits for that it did not before: one read of the row (the
    // copy it has now: none) and that one write.
    const rowWritten = db.addFavorite.mock.invocationCallOrder[0];
    expect(
      db.getFavoriteById.mock.invocationCallOrder.filter(o => o < rowWritten),
    ).toHaveLength(1);
    expect(captured!.favorites).toHaveLength(1);
    // No timer in the way: with a disk that answers it is a few turns.
    expect(waited).toBeLessThan(500);
  });

  it('un disco que no contesta: el corazón aparece a los INTENT_TIMEOUT_MS, y el toque siguiente ya no espera', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    await mountApp();
    const realSet = store.setItem.getMockImplementation()!;
    restoreStore = () => store.setItem.mockImplementation(realSet);
    store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) =>
      key === INTENTS_STORAGE_KEY
        ? new Promise(() => undefined)
        : (realSet as (...a: unknown[]) => unknown)(key, ...rest),
    );
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let first = false;
    await act(async () => {
      void captured!.addFavorite(VERSE, 'promise', 4).then(() => {
        first = true;
      });
      await settle();
    });
    expect(captured!.favorites).toHaveLength(0);
    await act(async () => {
      jest.advanceTimersByTime(INTENT_TIMEOUT_MS - 1);
      await settle();
    });
    expect({first, hearts: captured!.favorites.length}).toEqual({
      first: false,
      hearts: 0,
    });
    await act(async () => {
      jest.advanceTimersByTime(1);
      await settle();
    });
    expect({first, hearts: captured!.favorites.length}).toEqual({
      first: true,
      hearts: 1,
    });
    // The second tap, with the disk still silent: no wait at all.
    let second = false;
    await act(async () => {
      void captured!
        .addFavorite({...VERSE, verse: 2}, 'promise', 4)
        .then(() => {
          second = true;
        });
      await settle();
    });
    expect({second, hearts: captured!.favorites.length}).toEqual({
      second: true,
      hearts: 2,
    });
    // And both went up all the same: only the intention was skipped.
    jest.useRealTimers();
    await act(async () => {
      await settle(12);
    });
    expect(
      [...mockServer.keys()].filter(k => k.startsWith(`${FAVS}/`)),
    ).toHaveLength(2);
  });

  it('una fila que no se pudo escribir: el error llega igual al que llamó, y nada sube al reiniciar', async () => {
    const T = Date.now() - HOUR;
    await seedAccount(T);
    await mountApp();
    engine.__setOnlineForTests(false);
    mockRowWriteFails = true;
    let error: unknown = null;
    await act(async () => {
      await captured!.addFavorite(VERSE, 'promise', 4).catch(e => {
        error = e;
      });
      await settle();
    });
    expect((error as Error)?.message).toBe('SQLITE_BUSY');
    expect(captured!.favorites).toHaveLength(0);
    // The intention of the write that failed stays until the next start...
    expect(await intentsOnDisk()).not.toBeNull();
    mockRowWriteFails = false;
    await restartApp({restarts: () => undefined});
    await mountApp();
    await act(async () => {
      await settle(12);
    });
    // ...which finds no row: nothing to send.
    expect(mockServer.size).toBe(0);
    expect(engine.__getQueueForTests()).toEqual([]);
    expect(await intentsOnDisk()).toBeNull();
  });
});
