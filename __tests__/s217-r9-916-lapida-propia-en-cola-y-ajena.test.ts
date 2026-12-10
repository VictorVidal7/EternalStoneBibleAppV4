/**
 * R9-916 — the ✕ offline leaves this device's tombstone T in the queue; a
 * tombstone of the OTHER device, newer, comes down for that verse (no row
 * here). The engine reads the local copy (none); a colour tapped in that
 * window writes its row; the engine's DELETE of the tombstone takes it, and
 * the colour's queueing falls inside the apply (the doc is suppressed): the
 * colour was lost here and in the cloud. The guard of R9-906 did not take it:
 * T is a write of this device to the doc in the queue. Now, with only
 * tombstones of this device queued for the doc and the queue read, nothing is
 * deleted here (there is no row): the older tombstone is dropped by clock, in
 * the same turn (R9-126 option C), and the colour, tapped after, goes up.
 *
 * Measured by d2 in S216 (case D2-C1-verde). The harness is a copy of the one
 * of `s216-r9-906-lapida-ajena-sin-fila` (that file untouched): SyncEngine,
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

const queueView = () =>
  engine.__getQueueForTests().map(q => {
    const d = q.data as Record<string, unknown>;
    return d.deleted === true ? 'lápida' : String(d.color);
  });

/** El ✕ sin red: la lápida propia T queda en la cola. Llega la lápida de OTRO
 *  aparato (`adelanto` ms por delante del reloj de aquí), sin fila aquí. Con
 *  `verde`, el color se toca dentro de la lectura de la fila del motor
 *  (ninguna): «fila», su upsert cae antes de lo que el motor haga con la
 *  lápida; «encolado», también su encolado. Después vuelve la red. */
async function propiaEnColaYAjena(o: {
  adelanto: number;
  verde: 'fila' | 'encolado' | null;
}) {
  engine.__setOnlineForTests(false);
  await pressX();
  await settle();
  const r = mockNow + o.adelanto;
  const theirs = {
    ...mockServer.get(DOC)!,
    deleted: true,
    deletedAt: r,
    updatedAt: r,
  };
  mockServer.set(DOC, theirs);
  let colour: Promise<void> | null = null;
  if (o.verde) {
    const modo = o.verde;
    gate = async () => {
      colour = apply(GREEN);
      for (let i = 0; i < 400 && mockTable.get(VID)?.color !== GREEN; i++) {
        await tick();
      }
      if (modo === 'encolado') await colour;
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
  const tras = {...seen(), cola: queueView()};
  engine.__setOnlineForTests(true);
  await engine.__flushForTests();
  await settle();
  const fin = {
    ...seen(),
    nubeEsLaAjena: mockServer.get(DOC)?.updatedAt === r,
    cola: queueView(),
  };
  engine.stop();
  await boot();
  return {tras, fin, reinicio: seen()};
}

describe('R9-916 — una lápida propia vieja en cola y una ajena más nueva ya no se llevan un color tocado en la ventana', () => {
  it('el verde se toca dentro de la lectura de la fila (ninguna), la ajena +5 s: queda verde aquí y en la nube, también tras reiniciar (se perdía en los dos)', async () => {
    expect(await propiaEnColaYAjena({adelanto: 5000, verde: 'fila'})).toEqual({
      tras: {tienda: GREEN, nube: 'lápida', cola: [GREEN]},
      fin: {tienda: GREEN, nube: GREEN, nubeEsLaAjena: false, cola: []},
      reinicio: {tienda: GREEN, nube: GREEN},
    });
  });

  it('con el reloj del otro aparato adelantado (+60 s): el verde, tocado después, queda en los dos (no divergen)', async () => {
    expect(await propiaEnColaYAjena({adelanto: 60_000, verde: 'fila'})).toEqual(
      {
        tras: {tienda: GREEN, nube: 'lápida', cola: [GREEN]},
        fin: {tienda: GREEN, nube: GREEN, nubeEsLaAjena: false, cola: []},
        reinicio: {tienda: GREEN, nube: GREEN},
      },
    );
  });

  it('control: sin toque, la lápida propia vieja sale de la cola y no sube: la nube queda con la ajena', async () => {
    expect(await propiaEnColaYAjena({adelanto: 5000, verde: null})).toEqual({
      tras: {tienda: null, nube: 'lápida', cola: []},
      fin: {tienda: null, nube: 'lápida', nubeEsLaAjena: true, cola: []},
      reinicio: {tienda: null, nube: 'lápida'},
    });
  });

  it('(revS2) la ajena queda ASENTADA, no retenida: el cursor pasa de ella (no se vuelve a pedir en el próximo enganche)', async () => {
    const key = cursorStorageKey('highlights', UID);
    const antes = Number(await AsyncStorage.getItem(key));
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    const r = mockNow - 1;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: r,
      updatedAt: r,
    };
    mockServer.set(DOC, theirs);
    mockTrace.length = 0;
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    expect({
      aplico: mockTrace.includes('el motor aplica una lápida'),
      cursorAntes: antes < r,
      cursor: Number(await AsyncStorage.getItem(key)),
    }).toEqual({aplico: false, cursorAntes: true, cursor: r});
  });

  it('igual a la base (visto, no arreglado): con el verde ya ENCOLADO antes de la ajena (reemplazó a la lápida propia en la cola), la ajena, más nueva por reloj, se aplica y saca el verde: borrado aquí y en la nube', async () => {
    expect(
      await propiaEnColaYAjena({adelanto: 5000, verde: 'encolado'}),
    ).toEqual({
      tras: {tienda: null, nube: 'lápida', cola: []},
      fin: {tienda: null, nube: 'lápida', nubeEsLaAjena: true, cola: []},
      reinicio: {tienda: null, nube: 'lápida'},
    });
  });

  it('con la ajena MÁS VIEJA que la lápida propia y el verde en la ventana: el verde queda en los dos (se perdía en los dos)', async () => {
    expect(await propiaEnColaYAjena({adelanto: -5000, verde: 'fila'})).toEqual({
      tras: {tienda: GREEN, nube: 'lápida', cola: [GREEN]},
      fin: {tienda: GREEN, nube: GREEN, nubeEsLaAjena: false, cola: []},
      reinicio: {tienda: GREEN, nube: GREEN},
    });
  });

  it('control: con la ajena MÁS VIEJA que la lápida propia, nada sale de la cola y la propia sube (como antes)', async () => {
    expect(await propiaEnColaYAjena({adelanto: -5000, verde: null})).toEqual({
      tras: {tienda: null, nube: 'lápida', cola: ['lápida']},
      fin: {tienda: null, nube: 'lápida', nubeEsLaAjena: false, cola: []},
      reinicio: {tienda: null, nube: 'lápida'},
    });
  });

  it('control: en la cola una escritura VIVA del doc sin fila aquí (un respaldo que murió antes de su commit): la ajena se aplica como antes y la saca', async () => {
    engine.__setOnlineForTests(false);
    const viejo = mockNow - 1000;
    engine.queueWrite('highlights', VID, {
      verseId: VID,
      bookId: 'John',
      chapter: 3,
      verse: 1,
      color: GREEN,
      category: null,
      note: null,
      createdAt: 1,
      updatedAt: viejo,
      deleted: false,
      deletedAt: null,
    });
    await settle();
    mockTable.delete(VID);
    const r = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: r,
      updatedAt: r,
    };
    mockServer.set(DOC, theirs);
    mockTrace.length = 0;
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    const aplico = mockTrace.includes('el motor aplica una lápida');
    const cola = queueView();
    engine.__setOnlineForTests(true);
    await engine.__flushForTests();
    await settle();
    expect({
      aplico,
      cola,
      ...seen(),
      nubeEsLaAjena: mockServer.get(DOC)?.updatedAt === r,
    }).toEqual({
      aplico: true,
      cola: [],
      tienda: null,
      nube: 'lápida',
      nubeEsLaAjena: true,
    });
  });

  it('control: con la lápida propia en cola llega una COPIA viva del otro aparato, más nueva: se aplica como antes y saca la lápida', async () => {
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    const r = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      color: HighlightColor.BLUE,
      deleted: false,
      deletedAt: null,
      updatedAt: r,
    };
    mockServer.set(DOC, theirs);
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    expect({...seen(), cola: queueView()}).toEqual({
      tienda: HighlightColor.BLUE,
      nube: HighlightColor.BLUE,
      cola: [],
    });
  });

  it('control: una lápida propia en cola CON la fila aquí (un respaldo que murió antes de su commit): la ajena, más nueva, se aplica como antes y borra la fila', async () => {
    engine.__setOnlineForTests(false);
    engine.queueDelete('highlights', VID, {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: mockNow,
      updatedAt: mockNow,
    });
    await settle();
    const antes = {tienda: seen().tienda, cola: queueView()};
    const r = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: r,
      updatedAt: r,
    };
    mockServer.set(DOC, theirs);
    mockTrace.length = 0;
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    expect({
      antes,
      aplico: mockTrace.includes('el motor aplica una lápida'),
      ...seen(),
      cola: queueView(),
    }).toEqual({
      antes: {tienda: HighlightColor.YELLOW, cola: ['lápida']},
      aplico: true,
      tienda: null,
      nube: 'lápida',
      cola: [],
    });
  });

  it('control: con la lápida propia en cola y una intención del doc hecha SOBRE la fila: se aplica como antes y la intención pasa a «sin fila»', async () => {
    engine.__setOnlineForTests(false);
    await pressX();
    await settle();
    // Otra intención del doc, pedida con una fila (la de la galería, p. ej.).
    mockTable.set(VID, {
      id: `highlight_${VID}_1`,
      verse_id: VID,
      book_id: 'John',
      chapter: 3,
      verse: 1,
      color: HighlightColor.BLUE,
      category: null,
      note: null,
      created_at: 1,
      updated_at: mockNow,
    });
    await engine.intend('highlights', VID, true);
    const intents = (
      engine as unknown as {
        intents: {
          get: (u: string, c: string, i: string) => WriteIntent | undefined;
        };
      }
    ).intents;
    const alPedir = intents.get(UID, 'highlights', VID)?.before;
    mockTable.delete(VID);
    const r = mockNow + 5000;
    const theirs = {
      ...mockServer.get(DOC)!,
      deleted: true,
      deletedAt: r,
      updatedAt: r,
    };
    mockServer.set(DOC, theirs);
    mockTrace.length = 0;
    mockListeners.get(`users/${UID}/highlights`)?.(
      mockSnapshot([{id: VID, data: {...theirs}}]),
    );
    await settle();
    const intent = intents.get(UID, 'highlights', VID);
    expect({
      alPedir: typeof alPedir,
      aplico: mockTrace.includes('el motor aplica una lápida'),
      antes: intent?.before,
      siMuere: intent ? settleIntent(intent, null, undefined) : 'sin',
      cola: queueView(),
    }).toEqual({
      alPedir: 'number',
      aplico: true,
      antes: null,
      siMuere: null,
      cola: [],
    });
  });
});
