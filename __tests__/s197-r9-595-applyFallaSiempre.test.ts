/**
 * R9-595 — un apply remoto que falla SIEMPRE.
 *
 * Desde R9-128, un apply que rechaza deja el doc retenido: el piso de la query
 * no pasa de él y cada attach lo vuelve a entregar, con todo lo posterior. Si
 * falla siempre, eso no termina nunca (S155), y con una entrada en cola del
 * mismo doc cuesta datos: la entrada sube y la nube pierde la versión nueva
 * que aquí nunca se aplicó (S156). Ahora hay un tope de intentos por doc;
 * después se aparta (el piso lo pasa, se anota y se reintenta en el próximo
 * attach con una lectura), y la entrada en cola que perdió contra esa versión
 * no sube.
 *
 * El arnés de Firestore es una copia del de `SyncEngine.test.ts` (sin tocar
 * ese archivo), contra el motor real.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

// ---- shared mock state (must be `mock` prefixed for jest hoist) ----

interface MockDocRef {
  set: jest.Mock;
  get: jest.Mock;
  delete: jest.Mock;
}

/** A recorded `.where(field, op, value)` call, used both to assert what
 *  query SyncEngine built AND (via `matchesWhereClauses` below) to filter
 *  what a simulated snapshot/get() actually returns — so cursor tests can
 *  seed a realistic dataset and confirm the "query" really excludes what
 *  it should, the same way a real Firestore inequality filter would. */
interface MockWhereClause {
  field: string;
  op: string;
  value: unknown;
}

interface MockCollRef {
  doc: jest.Mock<MockDocRef, [string]>;
  where: jest.Mock<MockCollRef, [string, string, unknown]>;
  orderBy: jest.Mock<MockCollRef, [string, string?]>;
  limit: jest.Mock<MockCollRef, [number]>;
  onSnapshot: jest.Mock;
  get: jest.Mock;
  __path: string;
  /** Quota hardening — the where-clause(s) the MOST RECENT `.where()` call
   *  built. Real Firestore's `.collection(path).where(...)` always starts a
   *  fresh, independent query; SyncEngine also only ever calls `.where()`
   *  ONCE per attach/cleanup call (never chains multiple `.where()`s onto
   *  the same query), so "replace on every call" is the correct stand-in —
   *  a re-attach after stop()/start() naturally gets its own fresh clause
   *  instead of ANDing with whatever an earlier test/attach built. */
  __whereClauses: MockWhereClause[];
}

const mockCollections = new Map<string, MockCollRef>();
const mockDocSets: Array<{path: string; id: string; data: unknown}> = [];
/** R9-33 — when true, every `doc.set()` rejects, the way the server rejects a
 *  write: after its echo, which the listener then takes back (R9-179). Reset
 *  in beforeEach. */
let mockSetShouldFail = false;
/** R9-104 — when it returns a promise for a (path, id), that `doc.set()`
 *  waits on it before landing (or rejects with it). It is the only way to hold
 *  ONE push in flight across a `stop()` + `start()`. Reset in beforeEach. */
let mockSetGate:
  ((path: string, id: string) => Promise<void> | undefined) | null = null;
/** R9-124 — like `mockSetGate`, for a doc's `get()`: holds the read that
 *  tells a `removed` doc from a deleted one. Reset in beforeEach. */
let mockGetGate:
  ((path: string, id: string) => Promise<void> | undefined) | null = null;
/** R9-124 — when true, every doc `get()` rejects. Reset in beforeEach. */
let mockGetShouldFail = false;
/** R9-177 — RNFirebase on Android runs a doc's `get()`, `set()` and `delete()`
 *  on ONE executor (pool size 1 by default). A read holds it until the server
 *  answers (`Tasks.await`); a write holds it only to be issued, and is answered
 *  later. So a write made while a read waits is issued only once the read is
 *  back: a `set()` with its echo; this mock's `delete()` raises no event at all
 *  (R9-188). The tail of that queue, and how many turns are on it. Reset in
 *  beforeEach. */
let mockExecutorTail: Promise<void> = Promise.resolve();
let mockExecutorTurns = 0;
function mockOnExecutor<T>(turn: () => Promise<T>): Promise<T> {
  mockExecutorTurns += 1;
  const run = mockExecutorTail.then(turn).finally(() => {
    mockExecutorTurns -= 1;
  });
  mockExecutorTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
/** What made the mock listener deliver a change (R9-179): the test firing a
 *  change of the cloud, the first snapshot of a new listener, or one of this
 *  device's own writes — its echo, its rejection taking it back, or its ack
 *  when the cloud's copy differed from what the echo showed. */
type MockDeliveryCause = 'fire' | 'attach' | 'echo' | 'revert' | 'ack';
/** R9-124 — every change the mock listener actually delivered, so a test can
 *  check it exercised the `removed` path it claims to. Reset in beforeEach. */
const mockDelivered: Array<{
  path: string;
  type: string;
  id: string;
  via: MockDeliveryCause;
}> = [];
const mockDocDeletes: Array<{path: string; id: string}> = [];
/** Sprint 49 — docs returned by a collection-level `.get()` (one-shot read),
 *  keyed by collection path. Set per-test for fetchResolvedConflicts.
 *  Quota hardening reuses it for the reviewEvents cleanup sweep's `.get()`. */
const mockCollDocs = new Map<string, Array<{id: string; data: unknown}>>();

/** Evaluate a doc's data against every recorded where-clause. Ambiguous
 *  cases (missing data, non-numeric field/target) never match — mirrors
 *  real Firestore, where an inequality filter simply excludes docs that
 *  don't have the field at all, and keeps our test filtering "fail closed"
 *  rather than accidentally leaking an unfiltered result through. */
function matchesWhereClauses(
  data: Record<string, unknown> | undefined,
  clauses: MockWhereClause[],
): boolean {
  if (clauses.length === 0) return true;
  if (!data) return false;
  for (const c of clauses) {
    const actual = data[c.field];
    if (typeof actual !== 'number' || typeof c.value !== 'number') {
      return false;
    }
    switch (c.op) {
      case '>=':
        if (!(actual >= c.value)) return false;
        break;
      case '>':
        if (!(actual > c.value)) return false;
        break;
      case '<=':
        if (!(actual <= c.value)) return false;
        break;
      case '<':
        if (!(actual < c.value)) return false;
        break;
      case '==':
        if (!(actual === c.value)) return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

/** R9-179 — whether two versions of a doc hold the same data. The SDK raises
 *  nothing for a doc whose data did not change (only its metadata did, like
 *  `hasPendingWrites` when the server acks a write), unless the listener
 *  asked for metadata changes, which SyncEngine never does. */
function sameDocData(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b);
}

function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    return JSON.stringify(v) ?? 'undefined';
  }
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

/** A change as the listener delivers it. */
type MockChange = {
  type: string;
  doc: {id: string; exists: boolean; data: () => unknown};
};

function mockMakeCollection(path: string): MockCollRef {
  const existing = mockCollections.get(path);
  if (existing) return existing;
  const docs = new Map<string, MockDocRef>();
  // R9-124 — the cloud's copy of every doc (what a test fired, and this
  // device's writes once the server took them), and the docs the live
  // listener currently holds in its result set (the ones that can leave it as
  // `removed`), with their last matching data.
  const serverDocs = new Map<string, unknown>();
  const listenerSet = new Map<string, unknown>();
  // R9-179 — this device's writes the server has not answered yet, oldest
  // first. The SDK shows them at once (latency compensation; on the native
  // SDK in S26 the echo came with `hasPendingWrites: true`): `get()` and the
  // listener see the cloud's copy with these on top, until the server takes
  // each one or rejects it. Before, an own write reached the listener only if
  // the test fired it back by hand, so a test could pass on an order the SDK
  // never produces (R9-179, R9-180).
  const ownInFlight = new Map<
    string,
    Array<{data: Record<string, unknown>; merge: boolean}>
  >();
  let snapshotCb: ((s: unknown) => void) | null = null;
  let errorCb: ((err: Error) => void) | null = null;
  let whereClauses: MockWhereClause[] = [];

  /** R9-179 — the doc as this device sees it: the cloud's copy, then every
   *  own write still in flight. `undefined` when it does not exist. */
  const localView = (docId: string): Record<string, unknown> | undefined => {
    let doc = serverDocs.get(docId) as Record<string, unknown> | undefined;
    for (const w of ownInFlight.get(docId) ?? []) {
      doc = w.merge ? {...(doc ?? {}), ...w.data} : w.data;
    }
    return doc;
  };

  /** R9-179 — what the live listener raises for `docId` once this device's
   *  view of it changed, computed like the SDK against the listener's result
   *  set: `added` if it enters, `modified` if it stays with other data,
   *  `removed` (with its last matching data) if it leaves, else nothing. */
  const viewChange = (docId: string): MockChange | null => {
    const doc = localView(docId);
    if (doc !== undefined && matchesWhereClauses(doc, whereClauses)) {
      const wasIn = listenerSet.has(docId);
      const before = listenerSet.get(docId);
      listenerSet.set(docId, doc);
      if (wasIn && sameDocData(before, doc)) return null;
      return {
        type: wasIn ? 'modified' : 'added',
        doc: {id: docId, exists: true, data: () => doc},
      };
    }
    if (!listenerSet.has(docId)) return null;
    const last = listenerSet.get(docId);
    listenerSet.delete(docId);
    return {type: 'removed', doc: {id: docId, exists: true, data: () => last}};
  };

  const deliver = (changes: MockChange[], via: MockDeliveryCause): void => {
    if (!snapshotCb || changes.length === 0) return;
    for (const c of changes) {
      mockDelivered.push({path, type: c.type, id: c.doc.id, via});
    }
    // R9-221 — RNFirebase parses each delivery into new objects
    // (`FirestoreDocumentSnapshot` keeps one `_data` per snapshot): the same
    // object within a delivery, a new one in the next, even when the cloud's
    // copy did not change.
    const fresh = changes.map(c => {
      const data = structuredClone(c.doc.data());
      return {...c, doc: {...c.doc, data: () => data}};
    });
    snapshotCb({docChanges: () => fresh, size: fresh.length});
  };

  /** R9-179 — what an own write changed in this device's view reaches the
   *  listener as an event of its own, a beat later (it crosses the native
   *  bridge), and only if that listener is still the one attached. Returns
   *  whether there was anything to raise. */
  const raiseOwn = (docId: string, via: MockDeliveryCause): boolean => {
    const cb = snapshotCb;
    if (!cb) return false;
    const change = viewChange(docId);
    if (!change) return false;
    setImmediate(() => {
      if (snapshotCb === cb) deliver([change], via);
    });
    return true;
  };

  const coll: MockCollRef = {
    __path: path,
    __whereClauses: whereClauses,
    doc: jest.fn((id: string) => {
      const cached = docs.get(id);
      if (cached) return cached;
      const ref: MockDocRef = {
        set: jest.fn(async (data: unknown, options?: {merge?: boolean}) => {
          // R9-179 — latency compensation: the write is in this device's view
          // as soon as it is issued. `get()` reads it, and the listener raises
          // its echo (`added`, `modified`, or `removed` if it drops the doc
          // below the floor) BEFORE the server answers.
          const issue = () => {
            const write = {
              data: data as Record<string, unknown>,
              merge: options?.merge === true,
            };
            const inFlight = ownInFlight.get(id) ?? [];
            inFlight.push(write);
            ownInFlight.set(id, inFlight);
            const echoed = raiseOwn(id, 'echo');
            // The write leaves now, so the server applies it before any
            // change a test fires while its ack is on the way; that change
            // shows up when the ack takes the write off the view.
            const hadCloud = serverDocs.has(id);
            const cloud = serverDocs.get(id) as
              Record<string, unknown> | undefined;
            const landed = write.merge
              ? {...(cloud ?? {}), ...write.data}
              : write.data;
            serverDocs.set(id, landed);
            return {write, inFlight, echoed, hadCloud, cloud, landed};
          };
          // R9-177 — behind a read still waiting on the server, if any.
          const {write, inFlight, echoed, hadCloud, cloud, landed} =
            mockExecutorTurns > 0
              ? await mockOnExecutor(async () => issue())
              : issue();
          const answered = () => {
            inFlight.splice(inFlight.indexOf(write), 1);
            if (inFlight.length === 0) ownInFlight.delete(id);
          };
          try {
            const gate = mockSetGate?.(path, id);
            if (gate) await gate;
            // The echo lands before the ack even when nothing holds the push:
            // on the SDK the ack is a round trip away.
            if (echoed) await new Promise(resolve => setImmediate(resolve));
            // R9-33 — lets a test make every push fail, which is the only way
            // to exercise the retry/backoff/give-up path at all.
            if (mockSetShouldFail) throw new Error('permission-denied');
          } catch (err) {
            // Rejected: the server never applied it, and the SDK drops it from
            // its view. The listener sees the doc go back to the cloud's copy:
            // `modified`, `added` if the write had dropped it below the floor,
            // or `removed` if the cloud never had it. The rejection reaches
            // the caller first.
            if (serverDocs.get(id) === landed) {
              if (hadCloud) serverDocs.set(id, cloud);
              else serverDocs.delete(id);
            }
            answered();
            raiseOwn(id, 'revert');
            throw err;
          }
          // Taken: off the view. What it shows now is the cloud's copy, the
          // write itself unless a later change landed on top of it.
          answered();
          raiseOwn(id, 'ack');
          mockDocSets.push({path, id, data});
        }),
        // R9-177 — the read holds the executor until the server answers, so
        // its answer never includes a write made meanwhile.
        get: jest.fn(() =>
          mockOnExecutor(async () => {
            const gate = mockGetGate?.(path, id);
            if (gate) await gate;
            if (mockGetShouldFail) throw new Error('unavailable');
            // R9-179 — the read sees this device's view: an own write issued
            // before it and still in flight is already there.
            // R9-221 — and a new object on every read, like a delivery.
            const view = localView(id);
            const doc = view === undefined ? undefined : structuredClone(view);
            return doc !== undefined
              ? {exists: true, id, data: () => doc}
              : {exists: false, id, data: () => undefined};
          }),
        ),
        delete: jest.fn(async () => {
          if (mockExecutorTurns > 0) await mockOnExecutor(async () => {});
          mockDocDeletes.push({path, id});
        }),
      };
      docs.set(id, ref);
      return ref;
    }),
    // Real Firestore's `.where()/.orderBy()/.limit()` return a NEW,
    // independent Query rather than mutating the collection ref in place.
    // SyncEngine never chains more than one `.where()` per query, so
    // REPLACING (not accumulating) on every call is the correct stand-in
    // — see the __whereClauses doc comment above.
    where: jest.fn((field: string, op: string, value: unknown) => {
      whereClauses = [{field, op, value}];
      coll.__whereClauses = whereClauses;
      return coll;
    }),
    orderBy: jest.fn((_field: string, _direction?: string) => coll),
    limit: jest.fn((_n: number) => coll),
    onSnapshot: jest.fn((...args: unknown[]) => {
      // R9-126 option E — the engine passes `{includeMetadataChanges}` first.
      const [cb, onError] = (
        typeof args[0] === 'function' ? args : args.slice(1)
      ) as [(s: unknown) => void, ((err: Error) => void) | undefined];
      snapshotCb = cb;
      errorCb = onError ?? null;
      // A new listener is a new query: it starts with an empty result set,
      // and its first snapshot, a beat later, brings every doc of this
      // device's view that matches, as `added` — own writes in flight
      // included (R9-179: the SDK does; before, a restart re-delivered
      // only what a test fired again).
      listenerSet.clear();
      setImmediate(() => {
        if (snapshotCb !== cb) return;
        const initial: MockChange[] = [];
        const ids = new Set([...serverDocs.keys(), ...ownInFlight.keys()]);
        for (const docId of ids) {
          const change = viewChange(docId);
          if (change) initial.push(change);
        }
        deliver(initial, 'attach');
      });
      return () => {
        snapshotCb = null;
        // Deliberately NOT clearing errorCb here — real native teardown
        // is async, so the JS error closure SyncEngine registered can
        // still be invoked a beat after this unsub runs. __fireError
        // below uses that to simulate exactly this race.
      };
    }),
    get: jest.fn(async () => {
      const entries = mockCollDocs.get(path) ?? [];
      const filtered = entries.filter(e =>
        matchesWhereClauses(e.data as Record<string, unknown>, whereClauses),
      );
      return {
        docs: filtered.map(e => ({
          exists: true,
          id: e.id,
          data: () => e.data,
        })),
        docChanges: () => [],
        size: filtered.length,
      };
    }),
  };
  // expose a way for the test to fire snapshots: each change is a write to
  // the cloud, seen through whatever `.where()` clauses SyncEngine most
  // recently attached with, the way the real SDK sees it:
  // - a doc that matches is delivered, and joins the listener's result set;
  // - a doc that no longer matches LEAVES the set: it is delivered as
  //   `removed`, carrying its last MATCHING data (R9-124, measured on the
  //   native Android SDK in S26). The doc still exists: `get()` returns it;
  // - a doc that never matched is never even seen ("a doc older than the
  //   cursor floor is never delivered");
  // - a change fired as `removed` is a real delete: `get()` stops finding it;
  // - R9-179 — while an own write of the doc is in flight, this device sees
  //   that write on top of the cloud's copy, and so does the listener: what
  //   it raises is what the VIEW did, usually nothing, until the server
  //   answers the write.
  (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire = (
    changes: unknown[],
  ) => {
    const filtered: MockChange[] = [];
    for (const change of changes) {
      const c = change as MockChange;
      const docId = c.doc?.id ?? '';
      const data = c.doc?.data?.() as Record<string, unknown> | undefined;
      if (c.type === 'removed') serverDocs.delete(docId);
      else serverDocs.set(docId, data);
      if (ownInFlight.has(docId)) {
        const masked = viewChange(docId);
        if (masked) filtered.push(masked);
        continue;
      }
      if (c.type === 'removed') {
        listenerSet.delete(docId);
        filtered.push(c);
        continue;
      }
      if (matchesWhereClauses(data, whereClauses)) {
        listenerSet.set(docId, data);
        filtered.push(c);
      } else if (listenerSet.has(docId)) {
        const last = listenerSet.get(docId);
        listenerSet.delete(docId);
        filtered.push({
          type: 'removed',
          doc: {id: docId, exists: true, data: () => last},
        });
      }
    }
    deliver(filtered, 'fire');
  };
  (coll as MockCollRef & {__fireError: (err: Error) => void}).__fireError = (
    err: Error,
  ) => {
    errorCb?.(err);
  };
  mockCollections.set(path, coll);
  return coll;
}

const mockFirestoreFn: jest.Mock & {
  FieldValue?: {serverTimestamp: () => string};
} = jest.fn(() => ({
  collection: jest.fn((path: string) => mockMakeCollection(path)),
}));
mockFirestoreFn.FieldValue = {serverTimestamp: () => 'SERVER_TS'};

jest.mock('../src/lib/sync/firestore', () => ({
  __esModule: true,
  getFirestore: () => mockFirestoreFn,
  serverTimestamp: () => mockFirestoreFn.FieldValue!.serverTimestamp(),
  __resetFirestoreCacheForTests: () => {},
}));

const mockNetListeners: Array<(s: unknown) => void> = [];
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: (cb: (s: unknown) => void) => {
      mockNetListeners.push(cb);
      return () => {
        const i = mockNetListeners.indexOf(cb);
        if (i >= 0) mockNetListeners.splice(i, 1);
      };
    },
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

// Imports AFTER jest.mock so the lazy require captures the mock module.
import {
  SyncEngine,
  applyFailsStorageKey,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

const loggerErrorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
const loggerWarnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

interface TestEntity {
  value: string;
}

function makeAdapter(overrides: Partial<SyncAdapter<TestEntity>> = {}): {
  adapter: SyncAdapter<TestEntity>;
  localStore: Map<string, SyncEntity<TestEntity>>;
  remoteUpsertCalls: Array<{id: string; data: SyncEntity<TestEntity>}>;
  remoteDeleteCalls: string[];
} {
  const localStore = new Map<string, SyncEntity<TestEntity>>();
  const remoteUpsertCalls: Array<{id: string; data: SyncEntity<TestEntity>}> =
    [];
  const remoteDeleteCalls: string[] = [];
  const adapter: SyncAdapter<TestEntity> = {
    collection: 'test',
    async getLocal(id) {
      return localStore.get(id) ?? null;
    },
    async applyRemoteUpsert(id, data) {
      remoteUpsertCalls.push({id, data});
      localStore.set(id, data);
    },
    async applyRemoteDelete(id) {
      remoteDeleteCalls.push(id);
      localStore.delete(id);
    },
    async pullAllLocal() {
      return Array.from(localStore.entries()).map(([id, data]) => ({
        id,
        data,
      }));
    },
    ...overrides,
  };
  return {adapter, localStore, remoteUpsertCalls, remoteDeleteCalls};
}

// flush pending microtasks/promises
const flush = () => new Promise(r => setImmediate(r));
/** R9-179 — a push lands a macrotask after its echo (on the SDK the ack is a
 *  round trip away), so one `flush()` no longer sees it land, and
 *  `__flushForTests()` returns at once while the flush of `start()` holds the
 *  lock. This lets that flush finish its pushes. */
const drain = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await flush();
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCollections.clear();
  mockDocSets.length = 0;
  mockSetShouldFail = false;
  mockSetGate = null;
  mockGetGate = null;
  mockGetShouldFail = false;
  mockExecutorTail = Promise.resolve();
  mockExecutorTurns = 0;
  mockDelivered.length = 0;
  mockDocDeletes.length = 0;
  mockCollDocs.clear();
  mockNetListeners.length = 0;
  __resetFirestoreCacheForTests();
  __resetNetInfoCacheForTests();
  mockFirestoreFn.mockClear();
  loggerErrorSpy.mockClear();
  loggerWarnSpy.mockClear();
});

// =============================================================

function fireRemote(uid: string, changes: unknown[]): void {
  const coll = mockCollections.get(`users/${uid}/test`);
  if (!coll) throw new Error(`mock collection not registered for ${uid}`);
  (coll as MockCollRef & {__fire: (c: unknown[]) => void}).__fire(changes);
}

describe('R9-595 — un apply que falla siempre no clava el piso para siempre', () => {
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const HOUR = 60 * 60 * 1000;
  const MIN = 60 * 1000;
  type Data = Record<string, unknown>;
  type Fixture = ReturnType<typeof makeAdapter>;

  /** Un telefono con la coleccion ya sincronizada hasta `cursor`. */
  async function engineFor(uid: string, cursor: number, fixture: Fixture) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    return engine;
  }

  function modified(id: string, data: Data) {
    return {type: 'modified', doc: {id, exists: true, data: () => data}};
  }

  const coll = (uid: string) => mockCollections.get(`users/${uid}/test`)!;

  const nubeDe = async (uid: string, id: string) => {
    const snap = await coll(uid).doc(id).get();
    return snap.exists ? ((snap.data() as Data).value as string) : null;
  };

  /** Las lecturas de un doc (`get()`) hechas hasta ahora. */
  const lecturas = (uid: string, id: string) =>
    coll(uid).doc(id).get.mock.calls.length;

  async function online(engine: SyncEngine): Promise<void> {
    engine.__setOnlineForTests(true);
    await settle();
    await engine.__flushForTests();
    await drain();
  }

  it('tras el tope de intentos el doc se aparta: el piso lo pasa, el attach ya no relee lo posterior, y el doc se reintenta con UNA lectura hasta que entra', async () => {
    const uid = 'uid-595-piso';
    const T = Date.now() - 2 * HOUR;
    const fixture = makeAdapter();
    let sana = false;
    const intentos: string[] = [];
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-old') {
        intentos.push(id);
        if (!sana) throw new Error('database is locked');
      }
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    fireRemote(uid, [
      modified('doc-old', {value: 'viejo', updatedAt: T + 1 * MIN}),
      modified('doc-a', {value: 'a', updatedAt: T + 20 * MIN}),
      modified('doc-b', {value: 'b', updatedAt: T + 40 * MIN}),
    ]);
    await drain();
    expect(intentos).toHaveLength(1);
    expect(fixture.localStore.has('doc-a')).toBe(true);
    expect(fixture.localStore.has('doc-old')).toBe(false);

    const attach = async (motor: SyncEngine) => {
      motor.stop();
      const antes = mockDelivered.length;
      await motor.start(uid);
      await drain();
      return mockDelivered
        .slice(antes)
        .filter(d => d.via === 'attach')
        .map(d => d.id)
        .sort();
    };

    // Intentos 2 y 3: todavía retenido, el attach relee todo desde él.
    expect(await attach(engine)).toEqual(['doc-a', 'doc-b', 'doc-old']);
    expect(intentos).toHaveLength(2);
    expect(await attach(engine)).toEqual(['doc-a', 'doc-b', 'doc-old']);
    expect(intentos).toHaveLength(3);
    // El tercero lo aparta, y lo anota.
    expect(
      loggerErrorSpy.mock.calls.some(
        c =>
          String(c[0]).includes('set aside') &&
          JSON.stringify(c[2]).includes('doc-old'),
      ),
    ).toBe(true);

    // Apartado: el piso pasa el doc (solo queda el margen sobre `doc-b`), y
    // el doc se reintenta con una lectura suya, no con la colección entera.
    const leidasAntes = lecturas(uid, 'doc-old');
    expect(await attach(engine)).toEqual(['doc-b']);
    expect(lecturas(uid, 'doc-old')).toBe(leidasAntes + 1);
    expect(intentos).toHaveLength(4);
    expect(fixture.localStore.has('doc-old')).toBe(false);
    engine.stop();

    // El próximo arranque (un proceso nuevo: la lista está en el disco) lo
    // vuelve a leer, y si ahora entra, deja de estar apartado.
    sana = true;
    const otro = new SyncEngine();
    otro.register(fixture.adapter);
    await otro.start(uid);
    await drain();
    expect(intentos).toHaveLength(5);
    expect(fixture.localStore.get('doc-old')?.value).toBe('viejo');
    const leidas = lecturas(uid, 'doc-old');
    expect(await attach(otro)).toEqual(['doc-b']);
    expect(lecturas(uid, 'doc-old')).toBe(leidas);
    otro.stop();
  });

  it('una versión nueva en la nube de un doc apartado le devuelve los intentos: se retiene otra vez y entra cuando el apply sana', async () => {
    const uid = 'uid-595-nueva';
    const T = Date.now() - 2 * HOUR;
    const fixture = makeAdapter();
    let sana = false;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-old' && !sana) throw new Error('database is locked');
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    fireRemote(uid, [
      modified('doc-old', {value: 'v1', updatedAt: T + 1 * MIN}),
      modified('doc-b', {value: 'b', updatedAt: T + 40 * MIN}),
    ]);
    await drain();
    for (let i = 0; i < 2; i++) {
      engine.stop();
      await engine.start(uid);
      await drain();
    }
    // Apartado: el attach ya no lo entrega.
    engine.stop();
    const antesApartado = mockDelivered.length;
    await engine.start(uid);
    await drain();
    expect(
      mockDelivered
        .slice(antesApartado)
        .filter(d => d.via === 'attach')
        .map(d => d.id),
    ).toEqual(['doc-b']);
    // Llega v2 (otra versión): se retiene de nuevo, no se aparta.
    fireRemote(uid, [
      modified('doc-old', {value: 'v2', updatedAt: T + 50 * MIN}),
    ]);
    await drain();
    engine.stop();
    const antes = mockDelivered.length;
    await engine.start(uid);
    await drain();
    expect(
      mockDelivered
        .slice(antes)
        .filter(d => d.via === 'attach')
        .map(d => d.id)
        .sort(),
    ).toEqual(['doc-b', 'doc-old']);
    sana = true;
    engine.stop();
    await engine.start(uid);
    await drain();
    expect(fixture.localStore.get('doc-old')?.value).toBe('v2');
    engine.stop();
  });

  it('S156: la entrada en cola del mismo doc NO sube encima de la versión nueva que nunca se aplicó; cuando el apply sana, la versión entra y la entrada sale', async () => {
    const uid = 'uid-595-cola';
    const T = Date.now() - HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    let sana = false;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (!sana) throw new Error('disco lleno');
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    engine.__setOnlineForTests(false);
    const D = {value: 'D', updatedAt: T + 60_000};
    fixture.localStore.set('doc-q', D as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-q', D);
    await settle();
    fireRemote(uid, [modified('doc-q', {value: 'R', updatedAt: T + 120_000})]);
    await settle();
    await online(engine);
    // Retenido (primer intento): la entrada no pisa a R.
    expect(await nubeDe(uid, 'doc-q')).toBe('R');
    expect(engine.__getQueueForTests().map(q => q.id)).toEqual(['doc-q']);
    expect(engine.getState().pendingWrites).toBe(1);
    // Apartado (tras el tope): tampoco.
    for (let i = 0; i < 3; i++) {
      engine.stop();
      await engine.start(uid);
      await drain();
      await online(engine);
    }
    expect(await nubeDe(uid, 'doc-q')).toBe('R');
    expect(fixture.localStore.get('doc-q')?.value).toBe('D');
    // Sana: el próximo arranque lo lee, LWW aplica R y la entrada de D sale
    // (R9-126, opción C).
    sana = true;
    engine.stop();
    await engine.start(uid);
    await drain();
    await online(engine);
    expect(fixture.localStore.get('doc-q')?.value).toBe('R');
    expect(engine.__getQueueForTests()).toEqual([]);
    expect(await nubeDe(uid, 'doc-q')).toBe('R');
    engine.stop();
  });

  it('S156, con el doc apartado bajo el piso: la lectura del attach intenta su copia aunque la entrada espere, y al sanar la entrada sale', async () => {
    const uid = 'uid-595-cola-bajo';
    const T = Date.now() - 2 * HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    let sana = false;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-q' && !sana) throw new Error('disco lleno');
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    engine.__setOnlineForTests(false);
    const D = {value: 'D', updatedAt: T + 1 * MIN};
    fixture.localStore.set('doc-q', D as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-q', D);
    await settle();
    fireRemote(uid, [
      modified('doc-q', {value: 'R', updatedAt: T + 2 * MIN}),
      modified('doc-b', {value: 'b', updatedAt: T + 40 * MIN}),
    ]);
    await settle();
    for (let i = 0; i < 2; i++) {
      engine.stop();
      await engine.start(uid);
      await drain();
    }
    // Apartado y bajo el piso: el listener ya no lo entrega, solo la lectura.
    sana = true;
    engine.stop();
    const antes = mockDelivered.length;
    await engine.start(uid);
    await drain();
    expect(
      mockDelivered
        .slice(antes)
        .filter(d => d.via === 'attach')
        .map(d => d.id),
    ).toEqual(['doc-b']);
    expect(fixture.localStore.get('doc-q')?.value).toBe('R');
    expect(engine.__getQueueForTests()).toEqual([]);
    await online(engine);
    expect(await nubeDe(uid, 'doc-q')).toBe('R');
    engine.stop();
  });

  it('S198: si la lista de apartados no llega al disco, el doc sigue retenido (el piso no lo pasa) y se aparta cuando el disco responde', async () => {
    const uid = 'uid-595-guardado';
    const T = Date.now() - 2 * HOUR;
    const fixture = makeAdapter();
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-old') throw new Error('database is locked');
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    fireRemote(uid, [
      modified('doc-old', {value: 'viejo', updatedAt: T + 1 * MIN}),
      modified('doc-a', {value: 'a', updatedAt: T + 20 * MIN}),
      modified('doc-b', {value: 'b', updatedAt: T + 40 * MIN}),
    ]);
    await drain();
    const attach = async () => {
      engine.stop();
      const antes = mockDelivered.length;
      await engine.start(uid);
      await drain();
      return mockDelivered
        .slice(antes)
        .filter(d => d.via === 'attach')
        .map(d => d.id)
        .sort();
    };
    // Segundo fallo: la cuenta (2) llega al disco.
    expect(await attach()).toEqual(['doc-a', 'doc-b', 'doc-old']);
    // El tercero lo apartaría, pero la lista no se puede escribir.
    const setItem = AsyncStorage.setItem as unknown as jest.Mock;
    const real = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k.startsWith('@sync_applyfail_')) throw new Error('io');
      return real(k, ...rest);
    });
    try {
      expect(await attach()).toEqual(['doc-a', 'doc-b', 'doc-old']);
      expect(
        loggerWarnSpy.mock.calls.some(c =>
          String(c[0]).includes('failed to persist the docs that fail'),
        ),
      ).toBe(true);
      // Retenido: el piso no lo pasó, y el próximo attach lo entrega otra vez.
      expect(await attach()).toEqual(['doc-a', 'doc-b', 'doc-old']);
    } finally {
      setItem.mockImplementation(real);
    }
    // El disco responde: ahora sí se aparta, y el piso lo pasa.
    expect(await attach()).toEqual(['doc-a', 'doc-b', 'doc-old']);
    expect(
      await AsyncStorage.getItem(applyFailsStorageKey('test', uid)),
    ).toContain('"parked":true');
    expect(await attach()).toEqual(['doc-b']);
    engine.stop();
  });

  /** S198 (S5c) — `doc-q` con D en cola (offline) y R, más nueva, en la nube;
   *  R no se puede aplicar nunca. Tres arranques: apartado. */
  async function apartadoConEntrada(uid: string, arranques = 3) {
    const T = Date.now() - HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-q') throw new Error('disco lleno');
      fixture.localStore.set(id, data);
    };
    const engine = await engineFor(uid, T, fixture);
    engine.__setOnlineForTests(false);
    const D = {value: 'D', updatedAt: T + 1 * MIN};
    fixture.localStore.set('doc-q', D as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-q', D);
    await settle();
    fireRemote(uid, [
      modified('doc-q', {value: 'R', updatedAt: T + 2 * MIN}),
      modified('doc-b', {value: 'b', updatedAt: T + 40 * MIN}),
    ]);
    await settle();
    for (let i = 0; i < arranques; i++) {
      engine.stop();
      await engine.start(uid);
      await drain();
      engine.__setOnlineForTests(false);
    }
    return {engine, fixture};
  }

  const borradoDuro = (id: string) => ({
    type: 'removed',
    doc: {id, exists: false, data: () => undefined},
  });

  it('S198: el doc apartado borrado en la nube NO resucita por la entrada vieja que esperaba; la entrada sale con aviso y la copia local queda', async () => {
    const uid = 'uid-595-resucita';
    const {engine, fixture} = await apartadoConEntrada(uid);
    expect(
      await AsyncStorage.getItem(applyFailsStorageKey('test', uid)),
    ).toContain('"parked":true');
    expect(await nubeDe(uid, 'doc-q')).toBe('R');
    // Con la app cerrada, la nube borra el doc (borrado duro, sin lápida).
    engine.stop();
    fireRemote(uid, [borradoDuro('doc-q')]);
    await engine.start(uid);
    await drain();
    await online(engine);
    expect(await nubeDe(uid, 'doc-q')).toBeNull();
    expect(engine.__getQueueForTests()).toEqual([]);
    expect(engine.getState().pendingWrites).toBe(0);
    // R9-33: el cambio nunca llega a la nube, y Ajustes lo dice.
    expect(engine.getState().droppedWrites).toBe(1);
    // La copia local del usuario queda (como un doc borrado con la app
    // cerrada, R9-164).
    expect(fixture.localStore.get('doc-q')?.value).toBe('D');
    expect(
      await AsyncStorage.getItem(applyFailsStorageKey('test', uid)),
    ).toBeNull();
    // Ya no está apartado: el próximo arranque no lo lee más.
    engine.stop();
    const leidas = lecturas(uid, 'doc-q');
    await engine.start(uid);
    await drain();
    await online(engine);
    expect(lecturas(uid, 'doc-q')).toBe(leidas);
    expect(await nubeDe(uid, 'doc-q')).toBeNull();
    engine.stop();
  });

  it('S198: si la cola sin la entrada no llega al disco, la lista conserva el registro y el próximo arranque tampoco lo resucita', async () => {
    const uid = 'uid-595-resucita-disco';
    const {engine, fixture} = await apartadoConEntrada(uid);
    engine.stop();
    fireRemote(uid, [borradoDuro('doc-q')]);
    // La cola no se puede escribir en esta sesión (ni al cerrarla).
    const multiSet = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = multiSet.getMockImplementation()!;
    multiSet.mockImplementation(
      async (pairs: Array<[string, string]>, ...rest: unknown[]) => {
        if (pairs.some(([k]) => k === '@sync_queue_v1')) throw new Error('io');
        return real(pairs, ...rest);
      },
    );
    try {
      await engine.start(uid);
      await drain();
      expect(engine.__getQueueForTests()).toEqual([]);
      expect(
        await AsyncStorage.getItem(applyFailsStorageKey('test', uid)),
      ).toContain('doc-q');
      engine.stop();
    } finally {
      multiSet.mockImplementation(real);
    }
    // Un proceso nuevo: la entrada vieja sigue en el disco.
    const otro = new SyncEngine();
    otro.register(fixture.adapter);
    await otro.start(uid);
    await drain();
    await online(otro);
    expect(await nubeDe(uid, 'doc-q')).toBeNull();
    expect(otro.__getQueueForTests()).toEqual([]);
    otro.stop();
  });

  // S198 (revisor de S5c, sonda G) — en el arranque que relee el doc
  // apartado y borrado, la cola no se puede leer (dos veces, R9-212): la
  // entrada vieja no está en memoria. Olvidado el registro, la entrada se
  // unía después sin bloqueo, subía y revivía el doc.
  it.each([
    ['apartado', 3],
    ['retenido (un fallo)', 0],
  ])(
    'S198: el doc %s se borra en la nube y en ese arranque la cola no se puede leer: la entrada vieja, al unirse, no lo resucita',
    async (_t, arranques) => {
      const uid = `uid-595-resucita-cola-${arranques}`;
      const {engine, fixture} = await apartadoConEntrada(uid, arranques);
      engine.stop();
      fireRemote(uid, [borradoDuro('doc-q')]);
      // Un proceso nuevo: las dos lecturas de la cola del arranque fallan.
      const getItem = AsyncStorage.getItem as unknown as jest.Mock;
      const real = getItem.getMockImplementation()!;
      let fallos = 2;
      getItem.mockImplementation(async (k: string, ...rest: unknown[]) => {
        if (k === '@sync_queue_v1' && fallos > 0) {
          fallos--;
          throw new Error('io');
        }
        return real(k, ...rest);
      });
      const otro = new SyncEngine();
      otro.register(fixture.adapter);
      try {
        await otro.start(uid);
        await drain();
      } finally {
        getItem.mockImplementation(real);
      }
      expect(fallos).toBe(0);
      // Una escritura relee la cola, y la entrada vieja se une.
      await online(otro);
      otro.queueWrite('test', 'doc-z', {value: 'z', updatedAt: Date.now()});
      await drain();
      await otro.__flushForTests();
      await drain();
      const unida = {
        nube: await nubeDe(uid, 'doc-q'),
        cola: otro.__getQueueForTests().map(q => q.id),
        lista: (
          await AsyncStorage.getItem(applyFailsStorageKey('test', uid))
        )?.includes('doc-q'),
      };
      // El próximo arranque relee el doc apartado: la entrada sale con aviso.
      otro.stop();
      await otro.start(uid);
      await drain();
      await online(otro);
      expect({
        unida,
        nube: await nubeDe(uid, 'doc-q'),
        cola: otro.__getQueueForTests().map(q => q.id),
        dropped: otro.getState().droppedWrites,
        local: fixture.localStore.get('doc-q')?.value,
        lista: (
          await AsyncStorage.getItem(applyFailsStorageKey('test', uid))
        )?.includes('doc-q'),
      }).toEqual({
        // Sin el arreglo: nube D, cola [], lista sin doc-q.
        unida: {nube: null, cola: ['doc-q'], lista: true},
        nube: null,
        cola: [],
        dropped: 1,
        local: 'D',
        lista: undefined,
      });
      otro.stop();
    },
  );

  it('S198: retenido (primer fallo) y borrado en vivo en la nube: la entrada vieja que esperaba no lo resucita', async () => {
    const uid = 'uid-595-resucita-vivo';
    const T = Date.now() - HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    fixture.adapter.applyRemoteUpsert = async () => {
      throw new Error('disco lleno');
    };
    const engine = await engineFor(uid, T, fixture);
    engine.__setOnlineForTests(false);
    const D = {value: 'D', updatedAt: T + 60_000};
    fixture.localStore.set('doc-q', D as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-q', D);
    await settle();
    fireRemote(uid, [modified('doc-q', {value: 'R', updatedAt: T + 120_000})]);
    await settle();
    // El listener sigue puesto: el borrado llega como `removed`.
    fireRemote(uid, [borradoDuro('doc-q')]);
    await drain();
    await online(engine);
    expect(await nubeDe(uid, 'doc-q')).toBeNull();
    expect(engine.__getQueueForTests()).toEqual([]);
    expect(engine.getState().pendingWrites).toBe(0);
    expect(engine.getState().droppedWrites).toBe(1);
    // En vivo el borrado se aplica (applyRemoteDelete), como sin la entrada.
    expect(fixture.localStore.has('doc-q')).toBe(false);
    engine.stop();
  });

  // S198 (revisor de S5c, X12) — una sesión que no pudo leer la lista no la
  // escribe: escrita sin el registro de doc-q, el arranque siguiente soltaba
  // la entrada vieja, que subía encima de la versión que nunca se aplicó.
  it('S198: con la lista de apartados ilegible en un arranque, otro fallo de esa sesión no la reescribe sin el registro', async () => {
    const uid = 'uid-595-lista-ilegible';
    const {engine, fixture} = await apartadoConEntrada(uid);
    const KEY = applyFailsStorageKey('test', uid);
    const roto = fixture.adapter.applyRemoteUpsert;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (id === 'doc-w') throw new Error('disco lleno');
      return roto(id, data);
    };
    engine.stop();
    const getItem = AsyncStorage.getItem as unknown as jest.Mock;
    const real = getItem.getMockImplementation()!;
    let fallos = 1;
    getItem.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === KEY && fallos > 0) {
        fallos--;
        throw new Error('io');
      }
      return real(k, ...rest);
    });
    // Sin red en esta sesión: sin el registro en memoria, la entrada no está
    // detenida (es lo que la lista ilegible ya cuesta, no lo que se prueba).
    const netFetch = (
      jest.requireMock('@react-native-community/netinfo') as {
        default: {fetch: jest.Mock};
      }
    ).default.fetch;
    netFetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    try {
      await engine.start(uid);
      await drain();
    } finally {
      getItem.mockImplementation(real);
    }
    engine.__setOnlineForTests(false);
    // Otro doc falla en esta sesión: la lista cambia en memoria.
    fireRemote(uid, [
      modified('doc-w', {value: 'w', updatedAt: Date.now() - 1000}),
    ]);
    await settle();
    const lista = await AsyncStorage.getItem(KEY);
    const nubeSinRed = await nubeDe(uid, 'doc-q');
    // El arranque siguiente, en línea: la entrada vieja de doc-q sigue
    // detenida por su registro.
    engine.stop();
    await engine.start(uid);
    await drain();
    await online(engine);
    expect({
      fallos,
      nubeSinRed,
      listaConDocQ: lista?.includes('doc-q'),
      nube: await nubeDe(uid, 'doc-q'),
      cola: engine.__getQueueForTests().map(q => q.id),
    }).toEqual({
      fallos: 0,
      nubeSinRed: 'R',
      listaConDocQ: true, // con X12: la lista solo con doc-w
      nube: 'R', // con X12: D sube encima de R
      cola: ['doc-q'],
    });
    engine.stop();
  });

  // S198 (revisor de S5c, X6) — el empate no bloquea: solo una copia MÁS
  // NUEVA que la entrada la detiene (`losesToUnapplied`), como en la base.
  it.each([
    ['MÁS NUEVA que', 180_000],
    ['con el MISMO reloj que (empate)', 120_000],
  ])(
    'CONTROL: una entrada %s la versión que no se aplicó sí sube (LWW)',
    async (_t, reloj) => {
      const uid = `uid-595-control-${reloj}`;
      const T = Date.now() - HOUR;
      const fixture = makeAdapter({getMaterialFields: () => ['value']});
      fixture.adapter.applyRemoteUpsert = async () => {
        throw new Error('disco lleno');
      };
      const engine = await engineFor(uid, T, fixture);
      engine.__setOnlineForTests(false);
      fireRemote(uid, [
        modified('doc-q', {value: 'R', updatedAt: T + 120_000}),
      ]);
      await settle();
      const D2 = {value: 'D2', updatedAt: T + reloj};
      fixture.localStore.set('doc-q', D2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-q', D2);
      await settle();
      await online(engine);
      expect(await nubeDe(uid, 'doc-q')).toBe('D2');
      expect(engine.__getQueueForTests()).toEqual([]);
      engine.stop();
    },
  );
});
