/**
 * R9-843 — the order of the taps survives a disk that does not answer.
 *
 * Each caller awaits `SyncEngine.intend` and writes its row as soon as it is
 * back (R9-205). With the key of the intentions hung past
 * `INTENT_TIMEOUT_MS`: tap 1 (t=0) waits its 3 s; tap 2 (t=0,2 s) waits its
 * own, until 3,2 s; tap 3 (t=3 s) finds one past its deadline and did not
 * wait at all. It came back BEFORE tap 2, so the row of tap 2 landed over
 * the row of tap 3: the last edit lost and the clock went back (favorites),
 * a delete made before won over the colour chosen after it, or the highlight
 * deleted last came back (S207 revS2, sonda K; S210 d1, sonda K2). Now the
 * `intend` of one doc come back in the order they were called.
 *
 * Lo REAL: the `FavoritesProvider` (with its adapter), `HighlightService`
 * and the highlights adapter, the `SyncEngine` and React. For highlights the
 * screen's part is a COPY of the lines of the reader (`handleApplyHighlight`:
 * read, the service, then the queue), as in the sonda of the 210. Lo
 * sustituido: SQLite (two tables in memory, as in
 * `s207-r9-205-intencion-llamadores.test.tsx`), Firestore (a collection's
 * listener, `set` with merge and its echo, `get`; every `set` is kept, in
 * order), NetInfo, and of SyncEngineContext only `useSyncEngineOptional`.
 *
 * Not measurable here: that the phone's disk takes more than 3 s with that
 * key (the test hangs it by hand), and that SQLite runs two statements sent
 * microtasks apart in the order they were sent (the tables of the test
 * change at the call).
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
/** Every statement of the USER that wrote (or tried to write) a row, in the
 *  order it reached the table: `id=note`, `id=color`, `id borrado`. */
const mockRowLog: string[] = [];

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
      mockRows.set(f.id, mockCopy(f));
    }),
    updateFavorite: jest.fn(async (id: string, updates: Partial<Row>) => {
      mockRowLog.push(`${id}=${String(updates.note)}`);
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
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRowLog.push(`${id} borrado`);
      mockRows.delete(id);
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
      // The adapter's own write (a copy of the cloud) and `addHighlight`.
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
        return {changes: 1};
      }
      // R9-905 — `updateHighlight` writes the created_at it read, too.
      if (
        s.startsWith(
          'UPDATE highlights SET color = ?, created_at = ?, updated_at = ?',
        )
      ) {
        mockRowLog.push(`${String(p[3])}=${String(p[0])}`);
        const row = mockHighlights.get(p[3] as string);
        if (row) {
          row.color = p[0] as string;
          row.created_at = p[1] as number;
          row.updated_at = p[2] as number;
        }
        return {changes: row ? 1 : 0};
      }
      if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
        mockRowLog.push(`${String(p[0])} borrado`);
        mockHighlights.delete(p[0] as string);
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
/** Every `set` that reached the cloud, in order. */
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

const UID = 'uid-r9-843';
const HOUR = 60 * 60 * 1000;
const FAVS = `users/${UID}/favorites`;
const HLS = `users/${UID}/highlights`;
const VID = 'Juan:3:16';
const VID2 = 'Juan:3:17';

let engine: SyncEngine;
let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  return <Text>{captured.favorites.length}</Text>;
}

const settle = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const store = AsyncStorage as unknown as {setItem: jest.Mock};
/** Puts back what a test replaced in AsyncStorage, also when it failed. */
let restoreStore: (() => void) | null = null;
/** When each write of the key of the intentions was ASKED (the clock). */
let intentWritesAt: number[] = [];
/** The fake clock when the last `timeline` began. */
let t0 = 0;
/** The same, in ms since the timeline began. */
const intentWritesAsked = (): number[] => intentWritesAt.map(at => at - t0);

/**
 * The disk, for the key of the intentions only: `hung` never answers,
 * `fails` rejects, and a number answers (and writes) that many ms later.
 */
function diskOfIntents(how: 'hung' | 'fails' | number): void {
  const realSet = store.setItem.getMockImplementation()!;
  const real = (...a: unknown[]) =>
    (realSet as (...b: unknown[]) => unknown)(...a);
  restoreStore = () => store.setItem.mockImplementation(realSet);
  intentWritesAt = [];
  store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
    if (key !== INTENTS_STORAGE_KEY) return real(key, ...rest);
    intentWritesAt.push(Date.now());
    if (how === 'hung') return new Promise(() => undefined);
    if (how === 'fails') return Promise.reject(new Error('disco lleno'));
    return new Promise(resolve => setTimeout(resolve, how)).then(() =>
      real(key, ...rest),
    );
  });
}

type Tap = {at: number; name: string; run: () => Promise<unknown>};

/**
 * The taps, each at its time on a fake clock. The clock stops at every tap
 * and at every deadline (and at `stops`), so what comes back is told with
 * the ms it came back at. A tap at the time of a deadline is made AFTER that
 * deadline passed (the finding's tap 3).
 */
async function timeline(taps: Tap[], stops: number[] = []): Promise<string[]> {
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  t0 = Date.now();
  const back: string[] = [];
  const times = [
    ...new Set([
      ...taps.flatMap(tap => [tap.at, tap.at + INTENT_TIMEOUT_MS]),
      ...stops,
    ]),
  ].sort((a, b) => a - b);
  let now = 0;
  for (const time of times) {
    await act(async () => {
      jest.advanceTimersByTime(time - now);
      await settle();
    });
    now = time;
    for (const tap of taps.filter(x => x.at === time)) {
      await act(async () => {
        void tap.run().then(
          () => back.push(`${tap.name}@${Date.now() - t0}`),
          (e: unknown) => back.push(`${tap.name} FALLÓ: ${String(e)}`),
        );
        await settle();
      });
    }
  }
  jest.useRealTimers();
  await act(async () => {
    await settle(12);
  });
  return back;
}

function rowWith(note: string, updatedAt: number, id = 'fav-1'): Row {
  return {
    id,
    verseId: id === 'fav-1' ? 'Salmos_23_1' : `Salmos_23_${id}`,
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

function highlightRow(vid: string, verse: number, updatedAt: number): HRow {
  return {
    id: `h-${verse}`,
    verse_id: vid,
    book_id: 'Juan',
    chapter: 3,
    verse,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    created_at: updatedAt - 60_000,
    updated_at: updatedAt,
  };
}

async function seedAccount(T: number) {
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('favorites', UID), String(T));
  await AsyncStorage.setItem(cursorStorageKey('highlights', UID), String(T));
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
}

/** This phone and the cloud hold the favorite `fav-1` with the note L0. */
async function seedFavorite(): Promise<number> {
  const T = Date.now() - HOUR;
  await seedAccount(T);
  mockRows.set('fav-1', rowWith('L0', T + 60_000));
  mockServer.set(`${FAVS}/fav-1`, {...rowWith('L0', T + 60_000)});
  mockRows.set('fav-2', rowWith('otro', T + 60_000, 'fav-2'));
  mockServer.set(`${FAVS}/fav-2`, {...rowWith('otro', T + 60_000, 'fav-2')});
  return T + 60_000;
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

/** The process ended: the tree is gone, the disk answers again, and a new
 *  engine starts over the same disk and the same tables. */
async function restartApp() {
  await act(async () => {
    engine.stop();
    await settle();
  });
  tree?.unmount();
  tree = null;
  restoreStore?.();
  restoreStore = null;
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
  await mountApp();
  await act(async () => {
    await settle(12);
  });
}

/** As the reader does (`handleApplyHighlight`, one verse): it reads, the
 *  service writes, and the screen queues after. */
async function startReader() {
  engine.register(highlightsSyncAdapter);
  const service = new HighlightService(bibleDB as never);
  await service.initialize();
  await engine.start(UID);
  await settle();
  return async (vid: string, verse: number, color: HighlightColor | null) => {
    if (color === null) {
      const existing = await service.getHighlightByVerse(vid);
      await service.removeHighlight(vid);
      engine.queueDelete(
        'highlights',
        vid,
        existing ? buildHighlightRemotePayload(existing) : undefined,
      );
    } else {
      const existing = await service.getHighlightByVerse(vid);
      const saved = existing
        ? await service.updateHighlight(vid, {color})
        : await service.addHighlight(vid, 'Juan', 3, verse, color);
      engine.queueWrite('highlights', vid, buildHighlightRemotePayload(saved));
    }
  };
}

/** The process ended, for the reader: a new engine over the same disk. */
async function restartReader() {
  engine.stop();
  await settle();
  restoreStore?.();
  restoreStore = null;
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle(12);
}

async function seedHighlights(): Promise<void> {
  const T = Date.now() - HOUR;
  await seedAccount(T);
  for (const [vid, verse] of [
    [VID, 16],
    [VID2, 17],
  ] as const) {
    mockHighlights.set(vid, highlightRow(vid, verse, T + 60_000));
    mockServer.set(`${HLS}/${vid}`, {
      verseId: vid,
      color: HighlightColor.YELLOW,
      updatedAt: T + 60_000,
    });
  }
}

const queueOnDisk = async (): Promise<unknown[]> =>
  JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]');
const intentsOnDisk = () => AsyncStorage.getItem(INTENTS_STORAGE_KEY);
/** The clocks the cloud received for a doc, in order. */
const pushedClocks = (key: string): number[] =>
  mockPushes.filter(p => p.key === key).map(p => p.data.updatedAt as number);
const neverBack = (clocks: number[]): boolean =>
  clocks.every((c, i) => i === 0 || c >= clocks[i - 1]);
/** The highlight of `VID`, in the store and in the cloud. */
const highlightSeen = (): {tienda: string | null; nube: string | null} => {
  const cloud = mockServer.get(`${HLS}/${VID}`);
  return {
    tienda: mockHighlights.get(VID)?.color ?? null,
    nube: cloud ? (cloud.deleted ? 'lápida' : String(cloud.color)) : null,
  };
};
/** A favorite as the test tells it: its note and its clock, in ms since the
 *  timeline began. */
const seen = (
  f: {note?: unknown; updatedAt?: unknown} | undefined,
): string | null =>
  f ? `${String(f.note)}@${(f.updatedAt as number) - t0}` : null;
/** What the engine still holds of the turns of `intend` (private; 0 in an
 *  engine that keeps none). */
const turnsHeld = (): number =>
  (engine as unknown as {intentTurns?: Map<string, unknown>}).intentTurns
    ?.size ?? 0;

beforeEach(async () => {
  await AsyncStorage.clear();
  captured = null;
  mockRows.clear();
  mockHighlights.clear();
  mockServer.clear();
  mockPushes.length = 0;
  mockListeners.clear();
  mockRowLog.length = 0;
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
});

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

describe('R9-843 — favoritos: tres toques con el disco colgado', () => {
  it('tres ediciones de la nota del mismo favorito: las filas se escriben en el orden de los toques y queda la tercera', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents('hung');
    const back = await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque1'}),
      },
      {
        at: 200,
        name: 'toque2',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque2'}),
      },
      {
        at: INTENT_TIMEOUT_MS,
        name: 'toque3',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque3'}),
      },
    ]);
    // The finding: tap 3 came back at 3000 and tap 2 at 3200; the rows were
    // written 1, 3, 2, and `toque2@200` stayed on the screen, in the store
    // and in the cloud, whose clock went back (3000, then 200).
    expect({
      filas: mockRowLog,
      vuelven: back,
      pantalla: seen(captured!.favorites.find(f => f.id === 'fav-1')),
      tienda: seen(mockRows.get('fav-1')),
      nube: seen(mockServer.get(`${FAVS}/fav-1`)),
      elRelojDeLaNubeNuncaVuelveAtras: neverBack(pushedClocks(`${FAVS}/fav-1`)),
    }).toEqual({
      filas: ['fav-1=toque1', 'fav-1=toque2', 'fav-1=toque3'],
      // Tap 3 waited for tap 2, whose deadline was 200 ms away: never past
      // its own.
      vuelven: ['toque1@3000', 'toque2@3200', 'toque3@3200'],
      pantalla: 'toque3@3000',
      tienda: 'toque3@3000',
      nube: 'toque3@3000',
      elRelojDeLaNubeNuncaVuelveAtras: true,
    });
    // Only the answer waits: the intention of tap 2 was asked of the disk at
    // its call, and tap 3 asked for none (one was past its deadline).
    expect(intentWritesAsked()).toEqual([0, 200]);
    expect(turnsHeld()).toBe(0);

    await restartApp();
    expect({
      pantalla: seen(captured!.favorites.find(f => f.id === 'fav-1')),
      tienda: seen(mockRows.get('fav-1')),
      nube: seen(mockServer.get(`${FAVS}/fav-1`)),
      cola: await queueOnDisk(),
    }).toEqual({
      pantalla: 'toque3@3000',
      tienda: 'toque3@3000',
      nube: 'toque3@3000',
      cola: [],
    });
  });

  it('el toque colgado es de OTRO favorito: el 2 edita y el 3 edita el mismo, y queda el 3', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents('hung');
    const back = await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => captured!.updateFavorite('fav-2', {note: 'toque1'}),
      },
      {
        at: 200,
        name: 'toque2',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque2'}),
      },
      {
        at: INTENT_TIMEOUT_MS,
        name: 'toque3',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque3'}),
      },
    ]);
    expect(mockRowLog).toEqual([
      'fav-2=toque1',
      'fav-1=toque2',
      'fav-1=toque3',
    ]);
    expect(back).toEqual(['toque1@3000', 'toque2@3200', 'toque3@3200']);
    expect(mockRows.get('fav-1')?.note).toBe('toque3');
    expect(mockServer.get(`${FAVS}/fav-1`)?.note).toBe('toque3');
    expect(mockServer.get(`${FAVS}/fav-2`)?.note).toBe('toque1');
  });

  it('el 2 edita y el 3 borra: la edición se escribe primero, y queda borrado con su lápida (el final ya era ese; las filas iban al revés)', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents('hung');
    await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => captured!.updateFavorite('fav-2', {note: 'toque1'}),
      },
      {
        at: 200,
        name: 'toque2',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque2'}),
      },
      {
        at: INTENT_TIMEOUT_MS,
        name: 'toque3',
        run: () => captured!.removeFavorite('fav-1'),
      },
    ]);
    expect(mockRowLog.slice(1)).toEqual(['fav-1=toque2', 'fav-1 borrado']);
    expect(mockRows.has('fav-1')).toBe(false);
    expect(captured!.favorites.some(f => f.id === 'fav-1')).toBe(false);
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBe(true);
    await restartApp();
    expect(mockRows.has('fav-1')).toBe(false);
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBe(true);
  });

  it('el 2 borra y el 3 edita: el borrado se escribe primero; la edición no encuentra fila y no sube nada', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents('hung');
    await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => captured!.updateFavorite('fav-2', {note: 'toque1'}),
      },
      {
        at: 200,
        name: 'toque2',
        run: () => captured!.removeFavorite('fav-1'),
      },
      {
        at: INTENT_TIMEOUT_MS,
        name: 'toque3',
        run: () => captured!.updateFavorite('fav-1', {note: 'toque3'}),
      },
    ]);
    // It was: the edit written at 3000 and the delete at 3200. The end is the
    // same on both sides (deleted), but the cloud got the edit first.
    expect(mockRowLog.slice(1)).toEqual(['fav-1 borrado', 'fav-1=toque3']);
    expect(mockRows.has('fav-1')).toBe(false);
    expect(captured!.favorites.some(f => f.id === 'fav-1')).toBe(false);
    expect(mockPushes.filter(p => p.key === `${FAVS}/fav-1`)).toHaveLength(1);
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBe(true);
    await restartApp();
    expect(mockRows.has('fav-1')).toBe(false);
    expect(mockServer.get(`${FAVS}/fav-1`)?.deleted).toBe(true);
  });

  it('un disco LENTO (contesta a los 3,1 s) y el proceso muere: la intención que llegó tarde rescata la fila del toque 3', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents(INTENT_TIMEOUT_MS + 100);
    const back = await timeline(
      [
        {
          at: 0,
          name: 'toque1',
          run: () => captured!.updateFavorite('fav-1', {note: 'toque1'}),
        },
        {
          at: 200,
          name: 'toque2',
          run: () => captured!.updateFavorite('fav-1', {note: 'toque2'}),
        },
        {
          // The write of tap 1 is not back yet (3100): this one skips its
          // intention.
          at: INTENT_TIMEOUT_MS + 50,
          name: 'toque3',
          run: () => captured!.updateFavorite('fav-1', {note: 'toque3'}),
        },
      ],
      [INTENT_TIMEOUT_MS + 100, INTENT_TIMEOUT_MS + 300],
    );
    expect({
      filas: mockRowLog,
      vuelven: back,
      tienda: seen(mockRows.get('fav-1')),
      nube: seen(mockServer.get(`${FAVS}/fav-1`)),
    }).toEqual({
      filas: ['fav-1=toque1', 'fav-1=toque2', 'fav-1=toque3'],
      vuelven: ['toque1@3000', 'toque2@3200', 'toque3@3200'],
      tienda: 'toque3@3050',
      nube: 'toque3@3050',
    });
    // The intention of tap 2 reached the disk at 3300, after its entry went
    // up: it stays (R9-842), and names no payload.
    expect(await intentsOnDisk()).not.toBeNull();

    mockPushes.length = 0;
    await restartApp();
    // The next start settles it with the row, sent again: tap 3's (it was
    // tap 2's, `toque2@200`).
    expect({
      subidas: mockPushes
        .filter(p => p.key === `${FAVS}/fav-1`)
        .map(p => seen(p.data)),
      tienda: seen(mockRows.get('fav-1')),
      nube: seen(mockServer.get(`${FAVS}/fav-1`)),
      intencion: await intentsOnDisk(),
      cola: await queueOnDisk(),
    }).toEqual({
      subidas: ['toque3@3050'],
      tienda: 'toque3@3050',
      nube: 'toque3@3050',
      intencion: null,
      cola: [],
    });
  });

  it('un disco que FALLA: nadie espera, y tres ediciones seguidas quedan en su orden', async () => {
    await seedFavorite();
    await mountApp();
    diskOfIntents('fails');
    const back: string[] = [];
    await act(async () => {
      for (const note of ['uno', 'dos', 'tres']) {
        void captured!
          .updateFavorite('fav-1', {note})
          .then(() => back.push(note));
      }
      await settle(12);
    });
    expect(mockRowLog).toEqual(['fav-1=uno', 'fav-1=dos', 'fav-1=tres']);
    expect(back).toEqual(['uno', 'dos', 'tres']);
    expect(mockServer.get(`${FAVS}/fav-1`)?.note).toBe('tres');
    expect(turnsHeld()).toBe(0);
  });

  it('un disco sano: tres ediciones seguidas quedan en su orden, sin temporizador de por medio', async () => {
    await seedFavorite();
    await mountApp();
    const t0 = Date.now();
    await act(async () => {
      for (const note of ['uno', 'dos', 'tres']) {
        void captured!.updateFavorite('fav-1', {note});
      }
      await settle(12);
    });
    expect(Date.now() - t0).toBeLessThan(500);
    expect(mockRowLog).toEqual(['fav-1=uno', 'fav-1=dos', 'fav-1=tres']);
    expect(mockServer.get(`${FAVS}/fav-1`)?.note).toBe('tres');
    expect(await intentsOnDisk()).toBeNull();
    expect(turnsHeld()).toBe(0);
  });
});

describe('R9-843 — subrayados: el borrado y el color, con el disco colgado', () => {
  it('el 2 cambia el color y el 3 BORRA: queda borrado, con su lápida (el subrayado volvía)', async () => {
    await seedHighlights();
    const apply = await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => apply(VID2, 17, HighlightColor.GREEN),
      },
      {
        at: 200,
        name: 'toque2',
        run: () => apply(VID, 16, HighlightColor.GREEN),
      },
      {at: INTENT_TIMEOUT_MS, name: 'toque3', run: () => apply(VID, 16, null)},
    ]);
    // It was: the delete written at 3000 and the colour at 3200, over
    // nothing; its entry went up after the tombstone and the highlight came
    // back, green, in the cloud and (with the echo) in the store.
    expect({
      filas: mockRowLog.slice(1),
      vuelven: back,
      ...highlightSeen(),
      elRelojDeLaNubeNuncaVuelveAtras: neverBack(pushedClocks(`${HLS}/${VID}`)),
    }).toEqual({
      filas: [`${VID}=${HighlightColor.GREEN}`, `${VID} borrado`],
      vuelven: ['toque1@3000', 'toque2@3200', 'toque3@3200'],
      tienda: null,
      nube: 'lápida',
      elRelojDeLaNubeNuncaVuelveAtras: true,
    });

    await restartReader();
    expect({...highlightSeen(), cola: await queueOnDisk()}).toEqual({
      tienda: null,
      nube: 'lápida',
      cola: [],
    });
  });

  it('el 2 BORRA y el 3 cambia el color con `updateHighlight`: el borrado se escribe primero, y la edición, sin fila, rechaza (S214, R9-891: antes revivía por el eco)', async () => {
    await seedHighlights();
    const apply = await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      {
        at: 0,
        name: 'toque1',
        run: () => apply(VID2, 17, HighlightColor.GREEN),
      },
      {at: 200, name: 'toque2', run: () => apply(VID, 16, null)},
      {
        at: INTENT_TIMEOUT_MS,
        name: 'toque3',
        run: () => apply(VID, 16, HighlightColor.GREEN),
      },
    ]);
    // It was: the colour written at 3000 and the delete at 3200: deleted,
    // with its tombstone. Now the delete lands first. The colour was decided
    // BEFORE its wait (the reader and `updateHighlight` read the row, still
    // there, and took the clock, at 3000): its UPDATE finds no row, and its
    // entry goes up after the tombstone; the row comes back with the echo.
    // The cloud's clock goes back those 200 ms (tombstone 3200, colour
    // 3000): that clock is the service's, not the engine's.
    // S214 (R9-891) — this models the reader before R9-866, which coloured
    // with `updateHighlight`; it colours with `setHighlightColor` now (an
    // upsert: a colour after a delete is covered in
    // `s212-r9-866-reloj-subrayado`). Only the gallery calls
    // `updateHighlight`, to edit the note and the category of a highlight
    // that is there: it reads the row in the verse's step, once its turn is
    // back, and with none it rejects (R9-415: the gallery says it could not
    // save, and keeps the draft). What this pinned was that revival: the
    // payload of an UPDATE that found no row went up after the tombstone,
    // and only the echo brought the row back to the store (with a gallery
    // edit, offline, the cloud alone kept it: R9-891).
    expect({
      filas: mockRowLog.slice(1),
      vuelven: back,
      ...highlightSeen(),
    }).toEqual({
      filas: [`${VID} borrado`],
      vuelven: [
        'toque1@3000',
        'toque2@3200',
        `toque3 FALLÓ: Error: Highlight not found for verse: ${VID}`,
      ],
      tienda: null,
      nube: 'lápida',
    });

    await restartReader();
    expect({...highlightSeen(), cola: await queueOnDisk()}).toEqual({
      tienda: null,
      nube: 'lápida',
      cola: [],
    });
  });

  it('lo mismo SIN RED y con el proceso reiniciado: la cola lleva la lápida en los dos órdenes (S214, R9-891: la edición sin fila rechaza), y al volver la red los dos lados quedan iguales', async () => {
    for (const order of ['color, borrado', 'borrado, color'] as const) {
      mockHighlights.clear();
      mockServer.clear();
      mockRowLog.length = 0;
      await AsyncStorage.clear();
      engine.stop();
      engine = new SyncEngine();
      setSyncEngine(engine);
      await seedHighlights();
      const apply = await startReader();
      engine.__setOnlineForTests(false);
      diskOfIntents('hung');
      const colour = () => apply(VID, 16, HighlightColor.GREEN);
      const remove = () => apply(VID, 16, null);
      await timeline([
        {
          at: 0,
          name: 'toque1',
          run: () => apply(VID2, 17, HighlightColor.GREEN),
        },
        {
          at: 200,
          name: 'toque2',
          run: order === 'color, borrado' ? colour : remove,
        },
        {
          at: INTENT_TIMEOUT_MS,
          name: 'toque3',
          run: order === 'color, borrado' ? remove : colour,
        },
      ]);
      const queued = (
        (await queueOnDisk()) as Array<{id: string; data: {deleted?: boolean}}>
      ).filter(q => q.id === VID);
      // S214 (R9-891) — «borrado, color»: the colour by `updateHighlight`
      // finds no row and rejects (see the test above); the tombstone stays.
      expect({order, cola: queued.map(q => q.data.deleted === true)}).toEqual({
        order,
        cola: [true],
      });

      await restartReader();
      expect({order, ...highlightSeen(), cola: await queueOnDisk()}).toEqual({
        order,
        tienda: null,
        nube: 'lápida',
        cola: [],
      });
    }
  });
});

describe('R9-843 — el turno es de cada doc, y nada más', () => {
  /** `intend` alone, as a caller awaits it. */
  const tap = (
    at: number,
    name: string,
    collection: string,
    id: string,
    deleted = false,
  ): Tap => ({at, name, run: () => engine.intend(collection, id, deleted)});

  it('otro doc no espera: ni otro id, ni el mismo id en otra colección', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      tap(0, 'A', 'highlights', VID2),
      tap(200, 'B', 'highlights', VID),
      // One is past its deadline, and B still waits: these two skip the disk
      // and have nobody of their doc to wait for.
      tap(INTENT_TIMEOUT_MS, 'C', 'highlights', 'Juan:3:18'),
      tap(INTENT_TIMEOUT_MS, 'B-en-favoritos', 'favorites', VID),
    ]);
    expect(back).toEqual(['A@3000', 'C@3000', 'B-en-favoritos@3000', 'B@3200']);
    expect(turnsHeld()).toBe(0);
  });

  it('cuatro toques al mismo doc: el cuarto llega con el segundo ya de vuelta y el tercero esperando, y vuelve después del tercero', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      tap(200, 't2', 'highlights', VID),
      tap(400, 't3', 'highlights', VID, true),
      tap(INTENT_TIMEOUT_MS + 300, 't4', 'highlights', VID),
    ]);
    expect(back).toEqual(['t1@3000', 't2@3200', 't3@3400', 't4@3400']);
    expect(turnsHeld()).toBe(0);
  });

  it('detrás de uno que se saltó el disco y espera su turno: el cuarto (que también se lo salta) vuelve después de los dos', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      tap(200, 't2', 'highlights', VID),
      // Both find one past its deadline and ask the disk for nothing: t3
      // waits for t2, and t4 for t3 (whose own wait is already over).
      tap(INTENT_TIMEOUT_MS, 't3', 'highlights', VID),
      tap(INTENT_TIMEOUT_MS + 100, 't4', 'highlights', VID),
    ]);
    expect(back).toEqual(['t1@3000', 't2@3200', 't3@3200', 't4@3200']);
    expect(intentWritesAsked()).toEqual([0, 200]);
    expect(turnsHeld()).toBe(0);
  });

  it('pasado el plazo y sin nadie esperando, el toque siguiente al mismo doc no espera nada', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      tap(INTENT_TIMEOUT_MS + 100, 't2', 'highlights', VID),
      tap(INTENT_TIMEOUT_MS + 100, 't3', 'highlights', VID),
    ]);
    expect(back).toEqual(['t1@3000', 't2@3100', 't3@3100']);
    expect(intentWritesAsked()).toEqual([0]);
  });

  it('stop() con un toque esperando: el orden se mantiene, y el de después (sin sesión) no pasa de su plazo', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      tap(200, 't2', 'highlights', VID),
      {
        at: 1000,
        name: 'stop',
        run: async () => engine.stop(),
      },
      tap(INTENT_TIMEOUT_MS, 't3', 'highlights', VID),
    ]);
    expect(back).toEqual(['stop@1000', 't1@3000', 't2@3200', 't3@3200']);
    expect(turnsHeld()).toBe(0);
  });

  it('la cuenta cambia con un toque esperando: el turno es del doc (la tienda es la misma), y el toque de la otra cuenta vuelve después', async () => {
    const OTHER = 'uid-r9-843-otra';
    await seedHighlights();
    await AsyncStorage.setItem(`@sync_first_push_done:${OTHER}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('highlights', OTHER),
      String(Date.now()),
    );
    await startReader();
    diskOfIntents('hung');
    let session: string | null = null;
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      tap(200, 't2', 'highlights', VID),
      {
        at: 1000,
        name: 'otra cuenta',
        run: async () => {
          engine.stop();
          await engine.start(OTHER);
          session = await engine.queueAccount();
        },
      },
      tap(INTENT_TIMEOUT_MS, 't3', 'highlights', VID),
    ]);
    expect(session).toBe(OTHER);
    expect(back).toEqual(['otra cuenta@1000', 't1@3000', 't2@3200', 't3@3200']);
    expect(turnsHeld()).toBe(0);
  });

  it('una escritura hecha dentro de un apply remoto no espera a nadie (como antes)', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    let rowAt200: boolean | null = null;
    const back = await timeline([
      tap(0, 't1', 'highlights', VID),
      {
        // The other device deleted it: the adapter removes the row through
        // the service (`removeHighlight`, which asks `intend`), inside the
        // engine's apply.
        at: 200,
        name: 'apply',
        run: async () => {
          const tomb = {verseId: VID, updatedAt: Date.now(), deleted: true};
          mockServer.set(`${HLS}/${VID}`, tomb);
          mockListeners.get(HLS)!(mockSnapshot([{id: VID, data: tomb}]));
          await settle();
          rowAt200 = mockHighlights.has(VID);
        },
      },
    ]);
    expect(rowAt200).toBe(false);
    expect(back).toEqual(['apply@200', 't1@3000']);
  });

  it('lo que cuesta: 25 toques al mismo doc cada 250 ms; los 11 hechos con otro esperando su plazo vuelven juntos, ninguno pasa de 3 s, y después nadie espera', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const taps = Array.from({length: 25}, (_, i) =>
      tap(i * 250, `t${i + 1}`, 'highlights', VID),
    );
    const back = await timeline(taps);
    const waited = back.map((b, i) => {
      const [name, at] = b.split('@');
      return {name, waited: Number(at) - taps[i].at};
    });
    // In the order of the taps, all of them.
    expect(waited.map(w => w.name)).toEqual(taps.map(t => t.name));
    expect({
      // t1 to t12 (0 to 2,75 s) ask the disk, and wait their 3 s each.
      conElDisco: waited.slice(0, 12).map(w => w.waited),
      // t13 to t23 (3 s to 5,5 s) skip the disk, and wait for t12 (5,75 s).
      trasElPlazo: waited.slice(12, 23).map(w => w.waited),
      // t24 and t25 (5,75 s and 6 s): nobody of the doc waits any more.
      alFinal: waited.slice(23).map(w => w.waited),
    }).toEqual({
      conElDisco: Array.from({length: 12}, () => INTENT_TIMEOUT_MS),
      trasElPlazo: [
        2750, 2500, 2250, 2000, 1750, 1500, 1250, 1000, 750, 500, 250,
      ],
      alFinal: [0, 0],
    });
    expect(intentWritesAsked()).toHaveLength(12);
    expect(turnsHeld()).toBe(0);
  });

  it('si una espera RECHAZARA (forzado: el aviso del plazo tira): rechaza solo para su llamador; los siguientes del doc vuelven en orden y el turno se va', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const warn = logger.warn as unknown as jest.Mock;
    const broken = () => {
      throw new Error('aviso roto');
    };
    try {
      const back = await timeline([
        tap(0, 't1', 'highlights', VID),
        // The only one of its doc: nobody after it takes its turn away.
        tap(100, 'solo', 'highlights', VID2),
        tap(200, 't2', 'highlights', VID),
        {
          // The next two warnings are the ones of the deadlines of t1
          // (3000) and of `solo` (3100).
          at: 2950,
          name: 'avisos rotos',
          run: async () => {
            warn.mockImplementationOnce(broken).mockImplementationOnce(broken);
          },
        },
        tap(3500, 't3', 'highlights', VID),
        tap(8000, 't4', 'highlights', VID),
        tap(8000, 'otro doc', 'highlights', 'Juan:3:18'),
      ]);
      // With the turn chained on the fulfilled side only, t2, t3 and t4
      // rejected too, for good; and a turn that rejected never left.
      expect({vuelven: back, turnos: turnsHeld()}).toEqual({
        vuelven: [
          'avisos rotos@2950',
          't1 FALLÓ: Error: aviso roto',
          'solo FALLÓ: Error: aviso roto',
          't2@3200',
          't3@3500',
          't4@8000',
          'otro doc@8000',
        ],
        turnos: 0,
      });
    } finally {
      warn.mockReset();
      warn.mockImplementation(() => {});
    }
  });

  it('si rechazara ANTES de que vuelva el anterior (forzado): su llamador lo sabe en su turno, y mientras tanto no queda un rechazo sin dueño', async () => {
    await seedHighlights();
    await startReader();
    diskOfIntents('hung');
    const warn = logger.warn as unknown as jest.Mock;
    const note = jest.spyOn(
      engine as unknown as {noteIntent: () => Promise<void>},
      'noteIntent',
    );
    // Without an owner. A `process.on('unhandledRejection')` of a test never
    // hears it in this jest (S211 revS5b; R9-872): jest fails the test on
    // its own, and an empty list of that listener passed with or without
    // owner. So what is watched is the wait `intend` gets (`awaitIntent`):
    // the real one, behind a promise that settles as it does and tells
    // whether anybody listened to it (`then`, which `catch` calls) by the
    // turn after it rejected, as Node tells. The watch itself listens to the
    // real one only, never to the promise `intend` holds.
    const sinDueño: string[] = [];
    type Wait = (...a: unknown[]) => Promise<void>;
    const realWait = (
      engine as unknown as {awaitIntent: Wait}
    ).awaitIntent.bind(engine);
    const wait = jest
      .spyOn(engine as unknown as {awaitIntent: Wait}, 'awaitIntent')
      .mockImplementation((...a: unknown[]) => {
        let heard = false;
        let pass!: () => void;
        let fail!: (e: unknown) => void;
        const watched = new Promise<void>((resolve, reject) => {
          pass = resolve;
          fail = reject;
        });
        const then = watched.then.bind(watched);
        Object.defineProperty(watched, 'then', {
          value: (...h: Parameters<typeof then>) => {
            // only a then with a rejection handler owns the rejection
            if (typeof h[1] === 'function') heard = true;
            return then(...h);
          },
        });
        realWait(...a).then(pass, (e: unknown) => {
          fail(e);
          setImmediate(() => {
            if (!heard) sinDueño.push(String(e));
          });
        });
        return watched;
      });
    try {
      const back = await timeline([
        tap(0, 't1', 'highlights', VID),
        {
          at: 200,
          name: 't2',
          run: () => {
            // Its intention cannot be noted, and the warning of that throws:
            // the wait of t2 rejects at once, with t1 still waiting.
            note.mockImplementationOnce(() =>
              Promise.reject(new Error('lectura rota')),
            );
            warn.mockImplementationOnce(() => {
              throw new Error('aviso roto');
            });
            return engine.intend('highlights', VID);
          },
        },
        tap(3500, 't3', 'highlights', VID),
      ]);
      expect({vuelven: back, sinDueño, turnos: turnsHeld()}).toEqual({
        vuelven: ['t1@3000', 't2 FALLÓ: Error: aviso roto', 't3@3500'],
        sinDueño: [],
        turnos: 0,
      });
    } finally {
      wait.mockRestore();
      note.mockRestore();
      warn.mockReset();
      warn.mockImplementation(() => {});
    }
  });
});
