/**
 * R9-906 — a tombstone of the OTHER device comes down for a verse with no
 * row here (it made and deleted the highlight). The engine reads the local
 * copy (none); a colour tapped in that window writes its row; the engine's
 * DELETE of the tombstone takes it, and the colour's queueing falls inside
 * the apply (the doc is suppressed): the colour was lost here and in the
 * cloud, also after a restart. Now that tombstone is not applied either
 * (like this device's own, R9-903) when no write of this device to the doc
 * is queued or waiting and the queue was read: there was nothing for it to
 * delete or drop. With a write of this device queued, it still goes on and
 * drops the older one (R9-126 option C; the control of `s215-r9-903`).
 *
 * Measured by d4b in S215 (case C2-fila). The harness is a copy of the one of
 * `s215-r9-903-eco-lapida-propia` (that file untouched): SyncEngine,
 * highlightsSyncAdapter, HighlightService and the reader's lines are real;
 * SQLite, Firestore and NetInfo are fakes (see there).
 *
 * Not measurable here: how long the native trips take on a phone (the
 * window).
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
import {settleIntent, type WriteIntent} from '../src/lib/sync/intents';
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

/** Una lápida de OTRO aparato (`adelanto` ms por delante del reloj de aquí)
 *  para un versículo sin fila aquí ni en la nube; con `verde`, el color se
 *  toca dentro de la lectura de la fila del motor (ninguna) y su upsert cae
 *  antes de lo que el motor haga con la lápida. */
async function lapidaAjenaSinFila(o: {adelanto: number; verde: boolean}) {
  mockTable.delete(VID);
  mockServer.delete(DOC);
  await settle();
  const r = mockNow + o.adelanto;
  const theirs = {
    verseId: VID,
    bookId: 'John',
    chapter: 3,
    verse: 1,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    createdAt: 1,
    deleted: true,
    deletedAt: r,
    updatedAt: r,
  };
  mockServer.set(DOC, theirs);
  let colour: Promise<void> | null = null;
  if (o.verde) {
    gate = async () => {
      colour = apply(GREEN);
      for (let i = 0; i < 400 && mockTable.get(VID)?.color !== GREEN; i++) {
        await tick();
      }
    };
  }
  mockTrace.length = 0;
  mockListeners.get(`users/${UID}/highlights`)?.(
    mockSnapshot([{id: VID, data: {...theirs}}]),
  );
  await settle();
  if (o.verde) expect(colour).not.toBeNull();
  if (colour) await colour;
  await settle();
  const fin = seen();
  engine.stop();
  await boot();
  return {fin, reinicio: seen(), cola: engine.__getQueueForTests().length};
}

describe('R9-906 — la lápida de otro aparato, sin fila aquí, ya no se lleva un color tocado en la ventana', () => {
  it('el verde se toca dentro de la lectura de la fila (ninguna): queda verde aquí y en la nube, también tras reiniciar (se perdía en los dos)', async () => {
    expect(await lapidaAjenaSinFila({adelanto: 1, verde: true})).toEqual({
      fin: {tienda: GREEN, nube: GREEN},
      reinicio: {tienda: GREEN, nube: GREEN},
      cola: 0,
    });
  });

  it('con el reloj del otro aparato adelantado (+60 s): el verde, tocado después, queda en los dos (no divergen)', async () => {
    expect(await lapidaAjenaSinFila({adelanto: 60_000, verde: true})).toEqual({
      fin: {tienda: GREEN, nube: GREEN},
      reinicio: {tienda: GREEN, nube: GREEN},
      cola: 0,
    });
  });

  it('control: con la cola de disco sin leer (la lápida propia vieja puede estar ahí), la ajena se aplica como antes: al leerla, la propia no sube', async () => {
    // The ✕ offline: its tombstone T waits in the queue on disk.
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    engine.stop();
    // The next process cannot read the queue at its start (the first read
    // and the read again of `start()`, R9-212): T is not in memory.
    const getItem = AsyncStorage.getItem as unknown as jest.Mock;
    const realGetItem = getItem.getMockImplementation()!;
    let fallos = 2;
    getItem.mockImplementation((k: string) => {
      if (k === '@sync_queue_v1' && fallos > 0) {
        fallos -= 1;
        return Promise.reject(new Error('disco'));
      }
      return realGetItem(k);
    });
    try {
      await boot();
      expect(fallos).toBe(0);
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
      // A write of another verse reads the queue at last: T joins, or not.
      await service.setHighlightColor('John:3:2', 'John', 3, 2, GREEN, row =>
        engine.queueWrite(
          'highlights',
          'John:3:2',
          buildHighlightRemotePayload(row),
        ),
      );
      await settle();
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
    } finally {
      getItem.mockImplementation(realGetItem);
    }
  });

  /** Una intención propia del versículo (`intend`, con `borrado` un
   *  borrado); `filaAlPedir`: la fila está cuando se pide (si no, ya no
   *  estaba); `sinLeer`: la lectura de la fila del `intend` falla (`before`
   *  queda sin leer). Después la fila ya no está y llega la lápida ajena,
   *  antes del `queueDelete`/`queueWrite`. */
  async function intencionYLapidaAjena(o: {
    borrado: boolean;
    filaAlPedir: boolean;
    sinLeer?: boolean;
  }) {
    if (!o.filaAlPedir) mockTable.delete(VID);
    const wrapped = highlightsSyncAdapter.getLocal;
    if (o.sinLeer) {
      highlightsSyncAdapter.getLocal = async () => {
        throw new Error('lectura fallida');
      };
    }
    try {
      await engine.intend('highlights', VID, o.borrado);
    } finally {
      highlightsSyncAdapter.getLocal = wrapped;
    }
    const intents = (
      engine as unknown as {
        intents: {
          get: (u: string, c: string, i: string) => WriteIntent | undefined;
        };
      }
    ).intents;
    const alPedir = intents.get(UID, 'highlights', VID)?.before;
    mockTable.delete(VID);
    const later = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: later,
      updatedAt: later,
    };
    mockServer.set(DOC, theirs);
    mockTrace.length = 0;
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    const intent = intents.get(UID, 'highlights', VID);
    return {
      alPedir: typeof alPedir === 'number' ? 'reloj' : alPedir,
      aplico: mockTrace.includes('el motor aplica una lápida'),
      antes: intent?.before,
      siMuere: intent ? settleIntent(intent, null, undefined) : 'sin',
    };
  }

  it('control: un borrado propio pedido (intención hecha sobre la fila), la fila ya borrada y la ajena antes de `queueDelete`: se aplica como antes y la intención pasa a «sin fila» (si el proceso muere ahí, el arranque no sube la lápida vieja)', async () => {
    expect(
      await intencionYLapidaAjena({borrado: true, filaAlPedir: true}),
    ).toEqual({alPedir: 'reloj', aplico: true, antes: null, siMuere: null});
  });

  it('control (revS2): un borrado pedido con la fila SIN LEER (`before` sin leer): se aplica como antes y la intención pasa a «sin fila»', async () => {
    expect(
      await intencionYLapidaAjena({
        borrado: true,
        filaAlPedir: true,
        sinLeer: true,
      }),
    ).toEqual({alPedir: undefined, aplico: true, antes: null, siMuere: null});
  });

  it('control (revS2): una EDICIÓN pedida sobre la fila (no un borrado), la fila ya no está: se aplica como antes y la intención pasa a «sin fila»', async () => {
    expect(
      await intencionYLapidaAjena({borrado: false, filaAlPedir: true}),
    ).toEqual({alPedir: 'reloj', aplico: true, antes: null, siMuere: null});
  });

  it('(revS2) un BORRADO pedido sin fila (`before` null, como la del color): no se aplica; nada que mover', async () => {
    expect(
      await intencionYLapidaAjena({borrado: true, filaAlPedir: false}),
    ).toEqual({alPedir: null, aplico: false, antes: null, siMuere: null});
  });

  it('control (revS2): un adaptador registrado mientras el arranque lee la cola (colgada) engancha antes de leerla; la ajena se aplica como antes y, al leerla, la lápida propia vieja no sube', async () => {
    // The ✕ offline: its tombstone T waits in the queue on disk.
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    engine.stop();
    setSyncEngine(null);
    // The next process: the read of the queue hangs until `soltar`.
    const getItem = AsyncStorage.getItem as unknown as jest.Mock;
    const realGetItem = getItem.getMockImplementation()!;
    let soltar: () => void = () => undefined;
    const retenida = new Promise<void>(r => {
      soltar = r;
    });
    getItem.mockImplementation(async (k: string) => {
      if (k === '@sync_queue_v1') {
        const foto = realGetItem(k);
        await retenida;
        return foto;
      }
      return realGetItem(k);
    });
    try {
      engine = new SyncEngine();
      setSyncEngine(engine);
      const arranque = engine.start(UID);
      await settle();
      // Registered while the start still reads: the listener attaches
      // (`settleIntents` has no intention to wait the queue for).
      engine.register(highlightsSyncAdapter);
      await settle();
      const enganchado = mockListeners.has(`users/${UID}/highlights`);
      const later = mockNow + 5000;
      const theirs = {
        ...mockServer.get(DOC)!,
        deleted: true,
        deletedAt: later,
        updatedAt: later,
      };
      mockServer.set(DOC, theirs);
      mockTrace.length = 0;
      mockListeners.get(`users/${UID}/highlights`)?.(
        mockSnapshot([{id: VID, data: {...theirs}}]),
      );
      await settle();
      const aplico = mockTrace.includes('el motor aplica una lápida');
      soltar();
      await arranque;
      await settle();
      await engine.__flushForTests();
      await settle();
      expect({
        enganchado,
        aplico,
        ...seen(),
        relojDeLaNube: mockServer.get(DOC)?.updatedAt,
        cola: engine.__getQueueForTests().length,
      }).toEqual({
        enganchado: true,
        aplico: true,
        tienda: null,
        nube: 'lápida',
        relojDeLaNube: later,
        cola: 0,
      });
    } finally {
      soltar();
      getItem.mockImplementation(realGetItem);
    }
  });

  it('control: la lápida ajena sola, sin fila aquí: borrado aquí y en la nube', async () => {
    expect(await lapidaAjenaSinFila({adelanto: 1, verde: false})).toEqual({
      fin: {tienda: null, nube: 'lápida'},
      reinicio: {tienda: null, nube: 'lápida'},
      cola: 0,
    });
  });
});
