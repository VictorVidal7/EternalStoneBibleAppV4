/**
 * R9-903 — the echo of this device's own tombstone, applied after a colour
 * tapped right after the ✕, took the new row with it.
 *
 * The order it needs (measured on its own in the sonda of S215 d4, with the
 * fake of the tests and with one that delivers like the SDK, at a few trips
 * between the taps): the ✕ deletes the row and queues the tombstone; it goes
 * up, and its echo reaches the listener; the server takes it (it leaves the
 * queue); the engine reads the local copy for that echo (none: deleted); the
 * colour's upsert lands; the engine applies the tombstone: its DELETE takes
 * the green row, and the colour's step reads it back gone and queues
 * nothing (or queues inside the apply, where the engine drops it). Green lost
 * here and in the cloud; the reader does not paint it (`saved` is null).
 * Here the read of the local copy for that echo waits until the colour's
 * upsert landed and the tombstone left the queue: that order, every time.
 *
 * Lo REAL: SyncEngine, highlightsSyncAdapter, HighlightService, and the
 * reader's lines (requestRemoveHighlight + handleApplyHighlight, copied).
 * Lo sustituido: SQLite (a table in memory; each statement in the trips
 * expo-sqlite 57 makes, one per macrotask; the clock moves 1 ms per trip);
 * Firestore (latency compensation: each `set` raises a snapshot with its own
 * state, a macrotask later, with `hasPendingWrites`; the server takes it
 * three macrotasks later and only then does the `set` resolve; the ack
 * raises a metadata-only snapshot, which `docChanges()` leaves out); NetInfo.
 *
 * The guard takes this device's own tombstones, and the other device's when
 * there is nothing here to delete, drop or move (R9-906). One of the other
 * device, with no row here and an older tombstone of this one waiting in the
 * queue, drops that one without a DELETE (R9-916; a control below; without
 * `isOwnCopy` the own one went up and took the cloud's clock back).
 *
 * Not measurable here: how long the native trips and the server's ack take on
 * a phone (the window), and how often the snapshot chain is busy past the
 * ack (a tombstone still queued when its echo is handled is skipped).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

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

// eslint-disable-next-line no-var
var mockTable = new Map<string, HRow>();
/** What ran, in order: statements, queue calls, the cloud, the engine. */
// eslint-disable-next-line no-var
var mockTrace: string[] = [];
// eslint-disable-next-line no-var
var mockJobs: Array<() => void> = [];
// eslint-disable-next-line no-var
var mockNow = 1_800_000_000_000;
// eslint-disable-next-line no-var
var mockDraining = false;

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
  if (s.startsWith('SELECT')) return out([...mockTable.values()]);
  if (s.startsWith('INSERT OR REPLACE INTO highlights')) {
    mockTrace.push(`copia ${String(p[1])}`);
    mockTable.set(p[1] as string, {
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
  if (s.startsWith('INSERT INTO highlights') && s.endsWith(UPSERT_TAIL)) {
    const vid = p[1] as string;
    mockTrace.push(`upsert ${String(p[5])}`);
    const row = mockTable.get(vid);
    if (row) {
      row.color = p[5] as string;
      row.updated_at = p[7] as number;
    } else {
      mockTable.set(vid, {
        id: p[0] as string,
        verse_id: vid,
        book_id: p[2] as string,
        chapter: p[3] as number,
        verse: p[4] as number,
        color: p[5] as string,
        category: null,
        note: null,
        created_at: p[6] as number,
        updated_at: p[7] as number,
      });
    }
    return {changes: 1};
  }
  if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
    const row = mockTable.get(p[0] as string);
    mockTrace.push(`DELETE (fila: ${row ? row.color : 'ninguna'})`);
    mockTable.delete(p[0] as string);
    return {changes: row ? 1 : 0};
  }
  throw new Error('sentencia no prevista en la prueba: ' + s);
}

function mockPushTrip(trip: () => void) {
  mockJobs.push(trip);
  if (!mockDraining) {
    mockDraining = true;
    setImmediate(mockDrainSql);
  }
}
function mockDrainSql() {
  mockDraining = false;
  mockNow += 1;
  const trip = mockJobs.shift();
  trip?.();
  if (mockJobs.length > 0 && !mockDraining) {
    mockDraining = true;
    setImmediate(mockDrainSql);
  }
}
/** A statement as expo-sqlite 57 sends it: a write three trips, a read five
 *  with a row and three with none; it runs on its second trip. */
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
      mockPushTrip(() => {
        own();
        if (i < trips.length) next();
      });
    };
    next();
  });
}

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getDatabase: jest.fn(async () => ({execAsync: async () => undefined})),
    executeSql: (sql: string, p: unknown[] = []) => mockExecuteSql(sql, p),
  };
  return {__esModule: true, default: db, bibleDB: db};
});

// ---- Firestore, with latency compensation ----
type MockData = Record<string, unknown>;
// eslint-disable-next-line no-var
var mockServer = new Map<string, MockData>();
/** The SDK's view: the server's copy with this device's pending writes. */
// eslint-disable-next-line no-var
var mockView = new Map<string, MockData>();
// eslint-disable-next-line no-var
var mockPendingN = new Map<string, number>();
// eslint-disable-next-line no-var
var mockListeners = new Map<string, (snapshot: unknown) => void>();

function mockSnapshot(
  changes: Array<{id: string; data: MockData}>,
  hasPendingWrites = false,
) {
  const docs = changes.map(c => ({id: c.id, exists: true, data: () => c.data}));
  return {
    docChanges: () => docs.map(doc => ({type: 'modified', doc})),
    docs,
    size: docs.length,
    metadata: {fromCache: false, hasPendingWrites},
  };
}
const mockMacro = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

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
        const base = mockView.get(key) ?? mockServer.get(key);
        const next = {...(options?.merge ? base : undefined), ...data};
        mockView.set(key, next);
        mockPendingN.set(key, (mockPendingN.get(key) ?? 0) + 1);
        mockTrace.push(`set ${next.deleted ? 'lápida' : String(next.color)}`);
        void mockMacro(1).then(() =>
          mockListeners.get(path)?.(mockSnapshot([{id, data: next}], true)),
        );
        await mockMacro(4);
        mockServer.set(key, {
          ...(options?.merge ? mockServer.get(key) : undefined),
          ...data,
        });
        const left = (mockPendingN.get(key) ?? 1) - 1;
        mockPendingN.set(key, left);
        if (left === 0) {
          mockView.delete(key);
          mockListeners.get(path)?.({
            docChanges: () => [],
            docs: [],
            size: 0,
            metadata: {fromCache: false, hasPendingWrites: false},
          });
        }
      },
      get: async () => {
        const key = `${path}/${id}`;
        const data = mockView.get(key) ?? mockServer.get(key);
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

import bibleDB from '../src/lib/database';
import {HighlightColor} from '../src/lib/highlights';
import {
  HighlightService,
  type VerseTurnHold,
} from '../src/lib/highlights/HighlightService';
import {
  buildHighlightRemotePayload,
  highlightsSyncAdapter,
} from '../src/lib/sync/adapters/highlights';
import {setSyncEngine} from '../src/lib/sync/instance';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(Date, 'now').mockImplementation(() => mockNow);

const UID = 'uid-r9-903';
const VID = 'John:3:1';
const DOC = `users/${UID}/highlights/${VID}`;
const GREEN = HighlightColor.GREEN;

const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle() {
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < 60; i++) await tick();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

/** Runs once, inside the engine's read of the local copy, when that read
 *  found none (see `armed`). */
let gate: (() => Promise<void>) | null = null;
const realGetLocal = highlightsSyncAdapter.getLocal;
const realDelete = highlightsSyncAdapter.applyRemoteDelete;

let engine: SyncEngine;
let service: HighlightService;

async function boot() {
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle();
}

beforeAll(() => {
  highlightsSyncAdapter.getLocal = async id => {
    const local = await realGetLocal(id);
    const run = gate;
    if (run && local === null) {
      gate = null;
      await run();
    }
    return local;
  };
  highlightsSyncAdapter.applyRemoteDelete = async id => {
    mockTrace.push('el motor aplica una lápida');
    return realDelete(id);
  };
});
afterAll(() => {
  highlightsSyncAdapter.getLocal = realGetLocal;
  highlightsSyncAdapter.applyRemoteDelete = realDelete;
});

beforeEach(async () => {
  await AsyncStorage.clear();
  mockTable.clear();
  mockServer.clear();
  mockView.clear();
  mockPendingN.clear();
  mockListeners.clear();
  mockJobs.length = 0;
  gate = null;
  const T = mockNow - 3_600_000;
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
    bookId: 'John',
    chapter: 3,
    verse: 1,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    createdAt: T,
    updatedAt: T + 60_000,
    deleted: false,
    deletedAt: null,
  });
  await boot();
  service = new HighlightService(bibleDB as never);
  await service.initialize();
  mockTrace.length = 0;
});
afterEach(() => {
  engine.stop();
  setSyncEngine(null);
});

/** The reader's `handleApplyHighlight`, for verse 1. */
async function apply(color: HighlightColor | null, hold?: VerseTurnHold) {
  if (color === null) {
    await service.clearHighlight(
      VID,
      existing =>
        engine.queueDelete(
          'highlights',
          VID,
          existing ? buildHighlightRemotePayload(existing) : undefined,
        ),
      hold,
    );
  } else {
    await service.setHighlightColor(VID, 'John', 3, 1, color, row =>
      engine.queueWrite('highlights', VID, buildHighlightRemotePayload(row)),
    );
  }
}
/** The reader's `requestRemoveHighlight` (no note: no confirm). */
async function pressX() {
  const hold = service.holdVerseTurn(VID);
  try {
    await service.getHighlightByVerse(VID);
    await apply(null, hold);
  } finally {
    hold.release();
  }
}

const seen = () => {
  const cloud = mockServer.get(DOC);
  return {
    tienda: mockTable.get(VID)?.color ?? null,
    nube: cloud ? (cloud.deleted ? 'lápida' : String(cloud.color)) : null,
  };
};

describe('R9-903 — el eco de la lápida propia, después de un color tocado enseguida', () => {
  it('el ✕ y enseguida el verde; el eco de la lápida se aplica entre la lectura de la fila y su DELETE: queda verde aquí y en la nube (se perdía en los dos)', async () => {
    let colour: Promise<void> | null = null;
    gate = async () => {
      // The colour, tapped right after the ✕: its upsert lands before the
      // engine applies the echo it read with no local copy.
      colour = apply(GREEN);
      for (let i = 0; i < 400 && mockTable.get(VID)?.color !== GREEN; i++) {
        await tick();
      }
      // The server took the tombstone: it left the queue.
      for (let i = 0; i < 400 && engine.__getQueueForTests().length > 0; i++) {
        await tick();
      }
      mockTrace.push('el motor leyó la fila (ninguna) antes del verde');
    };
    await pressX();
    await settle();
    expect(colour).not.toBeNull();
    await colour;
    await settle();
    const fin = seen();

    // A restart: what each side holds now is what stays.
    engine.stop();
    await boot();
    expect({fin, reinicio: seen(), traza: mockTrace}).toEqual({
      fin: {tienda: GREEN, nube: GREEN},
      reinicio: {tienda: GREEN, nube: GREEN},
      traza: expect.not.arrayContaining(['el motor aplica una lápida']),
    });
  });

  it('control: el ✕ solo: borrado aquí y en la nube', async () => {
    await pressX();
    await settle();
    engine.stop();
    await boot();
    expect(seen()).toEqual({tienda: null, nube: 'lápida'});
  });

  it('control: la lápida propia, entregada otra vez con una fila MÁS VIEJA aquí (la tienda detrás de su borrado): la borra', async () => {
    await pressX();
    await settle();
    const tombstone = mockServer.get(DOC)!;
    mockTable.set(VID, {
      id: `highlight_${VID}_viejo`,
      verse_id: VID,
      book_id: 'John',
      chapter: 3,
      verse: 1,
      color: HighlightColor.YELLOW,
      category: null,
      note: null,
      created_at: 1,
      updated_at: (tombstone.updatedAt as number) - 1000,
    });
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...tombstone}}]),
    );
    await settle();
    expect(seen()).toEqual({tienda: null, nube: 'lápida'});
  });

  it('control: una lápida de OTRO aparato, sin fila aquí, con la lápida propia más vieja todavía en cola: la propia no sube (la nube queda en la ajena)', async () => {
    // The ✕ while the engine is offline: its tombstone waits in the queue.
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    // The other device deleted it later; its tombstone comes down. Not this
    // device's own: with no row here, it drops the older one queued here
    // without a DELETE (R9-916).
    const later = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: later,
      updatedAt: later,
    };
    mockServer.set(DOC, theirs);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    engine.__setOnlineForTests(true);
    await engine.__flushForTests();
    await settle();
    expect({
      ...seen(),
      relojDeLaNube: mockServer.get(DOC)?.updatedAt,
      cola: engine.__getQueueForTests().length,
    }).toEqual({
      tienda: null,
      nube: 'lápida',
      relojDeLaNube: later,
      cola: 0,
    });
  });

  it('control: el verde después del ✕, ya asentado: verde aquí y en la nube', async () => {
    await pressX();
    await settle();
    await apply(GREEN);
    await settle();
    engine.stop();
    await boot();
    expect(seen()).toEqual({tienda: GREEN, nube: GREEN});
  });
});
