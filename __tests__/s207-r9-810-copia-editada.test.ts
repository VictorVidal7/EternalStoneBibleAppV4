/**
 * R9-810 / R9-811 — la copia del otro aparato sobre la que el usuario edito,
 * entregada otra vez (un arranque en frio: la cache del SDK todavia la tiene,
 * y el piso de la query es el cursor menos el margen).
 *
 * - R9-810: a menos de 30 s (por reloj) de la edicion, era un conflicto «mio»
 *   contra un texto que el usuario acababa de pisar, y la edicion subia igual
 *   encima de lo que el otro hubiera escrito despues.
 * - R9-811: con el reloj del otro mas de 30 s adelantado, LWW aplicaba esa
 *   misma copia encima de la edicion y la sacaba de la cola.
 *
 * La entrada de la cola lleva el reloj de la copia editada
 * (`PendingWrite.over`); una entrega con ese reloj, con esa escritura en
 * cola, no se decide otra vez. Las filas son las de la sonda dS4 (S203).
 *
 * El arnes de Firestore es una copia del de `SyncEngine.test.ts` (sin tocar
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
/** R9-126 option E — when true, a listener's first snapshot comes from the
 *  cache (`metadata.fromCache: true`), as the SDK delivers it offline or with
 *  the collection cached; `__fireMetadataSync()` then raises the step to the
 *  server. Every other delivery carries no metadata (counts as the server's).
 *  Reset in beforeEach. */
let mockAttachFromCache = false;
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
  /** R9-126 option E — whether the live listener asked for metadata changes. */
  let metadataChanges = false;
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

  const deliver = (
    changes: MockChange[],
    via: MockDeliveryCause,
    metadata?: {fromCache: boolean},
    raiseEmpty = false,
  ): void => {
    if (!snapshotCb || (changes.length === 0 && !raiseEmpty)) return;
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
    snapshotCb({
      docChanges: () => fresh,
      size: fresh.length,
      ...(metadata ? {metadata} : {}),
    });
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
      const opts = typeof args[0] === 'function' ? undefined : args[0];
      metadataChanges =
        (opts as {includeMetadataChanges?: boolean} | undefined)
          ?.includeMetadataChanges === true;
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
        // R9-126 option E — the SDK raises a listener's first snapshot
        // even when it is empty.
        deliver(
          initial,
          'attach',
          mockAttachFromCache ? {fromCache: true} : undefined,
          true,
        );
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
  /** R9-126 option E — the view caught up with the server and no doc changed:
   *  an event with no change, `fromCache: false` (the listener asks for
   *  metadata changes). */
  (coll as MockCollRef & {__fireMetadataSync: () => void}).__fireMetadataSync =
    () => {
      // Without metadata changes the SDK raises nothing for it.
      if (!metadataChanges) return;
      deliver([], 'fire', {fromCache: false}, true);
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
  cursorStorageKey,
  unsettledStorageKey,
} from '../src/lib/sync/SyncEngine';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {STORE_CLAIM_KEY} from '../src/lib/sync/localStoreOwner';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {logger} from '../src/lib/utils/logger';
import type {
  PendingWrite,
  SyncAdapter,
  SyncEntity,
} from '../src/lib/sync/types';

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

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCollections.clear();
  mockDocSets.length = 0;
  mockSetShouldFail = false;
  mockSetGate = null;
  mockGetGate = null;
  mockGetShouldFail = false;
  mockAttachFromCache = false;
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

// ============ R9-810 / R9-811 — la copia sobre la que se edito ============
describe('R9-810 / R9-811 — la copia del otro sobre la que se edito, entregada otra vez', () => {
  type Data = {value: string; updatedAt: number; deleted?: boolean};
  type Fire = MockCollRef & {__fire: (c: unknown[]) => void};
  type Proceso = ReturnType<typeof proceso>;

  // Reloj fijo: los sellos de las copias son lo que decide (la ventana de
  // 30 s y LWW comparan `updatedAt`).
  const T0 = 1796264857794;
  let ahora = T0;
  let nowSpy: jest.SpyInstance;
  let infoSpy: jest.SpyInstance;
  const vivos: SyncEngine[] = [];
  /** El callback de cada listener (para los eventos de solo metadatos) y su
   *  baja (para matar el proceso). */
  const cbs = new Map<string, Array<(s: unknown) => void>>();
  const offs: Array<() => void> = [];

  beforeEach(() => {
    ahora = T0;
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => ahora);
    infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});
    cbs.clear();
    offs.length = 0;
  });
  afterEach(async () => {
    for (const e of vivos.splice(0)) e.stop();
    await settle();
    nowSpy.mockRestore();
    infoSpy.mockRestore();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await flush();
  }

  const coll = (uid: string) => {
    const path = `users/${uid}/test`;
    const nueva = !mockCollections.has(path);
    mockFirestoreFn().collection(path);
    const c = mockCollections.get(path) as Fire;
    if (nueva) {
      const orig = c.onSnapshot.getMockImplementation()!;
      const lista: Array<(s: unknown) => void> = [];
      cbs.set(path, lista);
      c.onSnapshot.mockImplementation((...args: unknown[]) => {
        const i = typeof args[0] === 'function' ? 0 : 1;
        lista.push(args[i] as (s: unknown) => void);
        const off = orig(...args) as () => void;
        offs.push(off);
        return off;
      });
    }
    return c;
  };
  /** El paso del listener a la cache o al servidor, sin cambios de docs. */
  const meta = (uid: string, fromCache: boolean) => {
    const lista = cbs.get(`users/${uid}/test`)!;
    lista[lista.length - 1]({
      docChanges: () => [],
      size: 0,
      metadata: {fromCache},
    });
  };
  /** Una escritura del otro aparato en la nube: el listener, si hay uno, la
   *  entrega como del servidor. */
  function write(uid: string, data: Data): void {
    coll(uid).__fire([
      {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => data}},
    ]);
  }
  const rel = (d?: {value?: unknown; updatedAt?: unknown} | null) =>
    d
      ? `${(d as Data).deleted ? 'borrado' : String(d.value)}@+${Number(d.updatedAt) - T0}`
      : null;
  const nube = async (uid: string) => {
    const snap = await coll(uid).doc('doc-c').get();
    return snap.exists ? rel(snap.data() as Data) : null;
  };
  /** El proceso muere: el SDK ya no le entrega nada, y NetInfo tampoco. El
   *  motor no se entera (no hay `stop()`). */
  const matar = () => {
    offs[offs.length - 1]?.();
    mockNetListeners.length = 0;
  };
  const red = (online: boolean) => {
    for (const l of [...mockNetListeners]) {
      l({isConnected: online, isInternetReachable: online});
    }
  };
  function proceso(store?: Map<string, SyncEntity<TestEntity>>) {
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    for (const [k, v] of store ?? []) fixture.localStore.set(k, v);
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    vivos.push(engine);
    return {engine, ...fixture};
  }
  const foto = async (uid: string, p: Proceso) => ({
    conflictos: p.engine
      .__getConflictsForTests()
      .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
    local: rel(p.localStore.get('doc-c')),
    cola: p.engine.__getQueueForTests().map(q => rel(q.data as Data)),
    subidas: mockDocSets.map(s => rel(s.data as Data)),
    nube: await nube(uid),
  });
  const colaEnDisco = async () =>
    JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]') as Array<
      Omit<PendingWrite, 'over'> & {over?: unknown}
    >;
  const retenidos = async (uid: string) =>
    JSON.parse(
      (await AsyncStorage.getItem(unsettledStorageKey('test', uid))) ?? '{}',
    ) as Record<string, unknown>;

  /** Los sellos de la escena, relativos a `T0`. */
  const PATCH = 60_000;

  /**
   * p1, en linea, baja N1 (la copia del otro, con su reloj `adelanto` ms
   * adelantado) y la aplica. Despues, sin red y a `hueco` ms del PATCH de N1,
   * el usuario la edita (W) o la borra. El proceso muere con esa escritura
   * en la cola de disco.
   * - `otroProceso`: N1 bajo en un proceso ANTERIOR al de la edicion (ese
   *   termina con `stop()`): la marca de N1 se lee de disco.
   * - `stop`: el proceso de la edicion termina con `stop()`.
   * - `sinLocal`: la escritura llega a la cola y no a la tienda.
   * - `vive`: el proceso no muere.
   */
  type Escena = {
    adelanto: number;
    hueco: number;
    borra?: boolean;
    reedita?: boolean;
    otroProceso?: boolean;
    stop?: boolean;
    sinLocal?: boolean;
    vive?: boolean;
  };
  async function hastaMorir(uid: string, o: Escena) {
    const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(N0.updatedAt),
    );
    write(uid, N0);
    let p1 = proceso(new Map([['doc-c', N0]]));
    mockAttachFromCache = true;
    await p1.engine.start(uid);
    await settle();
    mockAttachFromCache = false;
    meta(uid, false);
    await settle();

    ahora = T0 + PATCH;
    const N1 = {value: 'N1', updatedAt: ahora + o.adelanto};
    write(uid, N1);
    await settle();
    // CONTROL: N1 bajo y se aplico (es la copia local que el usuario edita).
    expect(rel(p1.localStore.get('doc-c'))).toBe(rel(N1));

    if (o.otroProceso) {
      p1.engine.stop();
      await settle();
      p1 = proceso(new Map(p1.localStore));
      ahora = T0 + PATCH + Math.floor(o.hueco / 4);
      mockAttachFromCache = true; // la cache entrega N1 otra vez
      await p1.engine.start(uid);
      await settle();
      mockAttachFromCache = false;
      meta(uid, false);
      await settle();
    }

    ahora = T0 + PATCH + Math.floor(o.hueco / 2); // modo avion
    red(false);
    meta(uid, true);
    await settle();
    ahora = T0 + PATCH + o.hueco;
    if (o.borra) {
      p1.localStore.delete('doc-c');
      p1.engine.queueDelete('test', 'doc-c', N1);
    } else {
      const W = {value: 'W', updatedAt: ahora};
      if (!o.sinLocal) p1.localStore.set('doc-c', W);
      p1.engine.queueWrite('test', 'doc-c', W);
    }
    await settle();
    if (o.reedita) {
      ahora += 3_000;
      const W2 = {value: 'W2', updatedAt: ahora};
      p1.localStore.set('doc-c', W2);
      p1.engine.queueWrite('test', 'doc-c', W2);
      await settle();
    }
    const tW = ahora;
    // CONTROL: nada subio (sin red).
    expect(mockDocSets).toEqual([]);
    if (o.stop) {
      p1.engine.stop();
      await settle();
    }
    if (!o.vive) matar();
    return {p1, N1, tW};
  }

  /** p2 arranca en frio: el primer snapshot es el de la CACHE del SDK, que
   *  todavia tiene N1 (o, con `servidorPrimero`, lo entrega el servidor). */
  async function arrancar(uid: string, p1: Proceso, servidorPrimero = false) {
    ahora += 60_000;
    const p2 = proceso(new Map(p1.localStore));
    mockAttachFromCache = !servidorPrimero;
    await p2.engine.start(uid);
    await settle();
    mockAttachFromCache = false;
    for (let i = 0; i < 2; i++) {
      await settle();
      await p2.engine.__flushForTests();
    }
    return p2;
  }

  /** El servidor habla: con `N2`, la escritura siguiente del otro; sin el,
   *  nada cambio en la nube. */
  async function servidor(uid: string, p2: Proceso, N2?: Data) {
    ahora += 900;
    if (N2) write(uid, N2);
    else meta(uid, false);
    for (let i = 0; i < 3; i++) {
      await settle();
      await p2.engine.__flushForTests();
    }
    await settle();
  }

  /** Una cola escrita por una version anterior: sin el campo. */
  async function quitarOver(valor?: unknown) {
    const cola = await colaEnDisco();
    for (const e of cola) {
      if (valor === undefined) delete e.over;
      else e.over = valor;
    }
    await AsyncStorage.setItem('@sync_queue_v1', JSON.stringify(cola));
  }

  // adelanto, hueco: W queda a (hueco - adelanto) ms del sello de N1.
  const DENTRO: Array<[string, Escena]> = [
    [
      'relojes en hora, W 10 s despues de N1 (fila E)',
      {adelanto: 0, hueco: 10_000},
    ],
    ['relojes en hora, W 29 s despues (fila E6)', {adelanto: 0, hueco: 29_000}],
    [
      'el otro +180 s, W 6,6 s ANTES del sello (fila A)',
      {adelanto: 180_000, hueco: 173_431},
    ],
    [
      'lo mismo, el proceso termina con stop() (fila A2)',
      {adelanto: 180_000, hueco: 173_431, stop: true},
    ],
    [
      'lo mismo, N1 bajo en un proceso anterior: la marca viene de disco (fila A3)',
      {adelanto: 180_000, hueco: 173_431, otroProceso: true},
    ],
    [
      'relojes en hora, N1 bajo en un proceso anterior (fila E2)',
      {adelanto: 0, hueco: 10_000, otroProceso: true},
    ],
    [
      'el otro +180 s, W 29 s antes (fila G2)',
      {adelanto: 180_000, hueco: 151_000},
    ],
  ];
  const FUERA: Array<[string, Escena]> = [
    [
      'W 64 s antes del sello de N1, N1 bajo en un proceso anterior (fila B)',
      {adelanto: 180_000, hueco: 115_611, otroProceso: true},
    ],
    ['W 76 s antes (fila C)', {adelanto: 180_000, hueco: 103_838}],
    ['W 40 s antes (fila G)', {adelanto: 180_000, hueco: 140_000}],
  ];
  let serie = 0;

  describe('R9-810 — a menos de 30 s de la copia editada: ni conflicto ni subida encima de lo nuevo', () => {
    it.each(DENTRO)(
      '%s: la cache entrega N1 y no es un conflicto; el N2 del servidor gana por LWW y W no sube',
      async (_n, escena) => {
        const uid = `uid-810-${serie++}`;
        const {adelanto} = escena;
        const {p1, N1, tW} = await hastaMorir(uid, escena);
        const W = `W@+${tW - T0}`;

        const p2 = await arrancar(uid, p1);
        // Sin el arreglo: conflictos [W / N1], «mio» contra el texto que el
        // usuario acababa de pisar.
        expect(await foto(uid, p2)).toEqual({
          conflictos: [],
          local: W,
          cola: [W],
          subidas: [],
          nube: rel(N1),
        });

        // El otro escribio N2 despues (fuera de la ventana de W).
        const N2 = {value: 'N2', updatedAt: tW + 120_000 + adelanto};
        await servidor(uid, p2, N2);
        // Sin el arreglo: conflictos [W / N2], W sube y la nube queda en W
        // sobre N2.
        expect(await foto(uid, p2)).toEqual({
          conflictos: [],
          local: rel(N2),
          cola: [],
          subidas: [],
          nube: rel(N2),
        });
      },
    );

    it('el otro no volvio a escribir: W sube sin preguntar (filas E3 y E5: con la cache primero, o con el servidor entregando N1)', async () => {
      const res: Record<string, unknown> = {};
      for (const servidorPrimero of [false, true]) {
        const uid = `uid-810-e3-${servidorPrimero}`;
        mockDocSets.length = 0;
        const {p1, tW} = await hastaMorir(uid, {adelanto: 0, hueco: 10_000});
        const p2 = await arrancar(uid, p1, servidorPrimero);
        if (!servidorPrimero) await servidor(uid, p2);
        await servidor(uid, p2);
        res[servidorPrimero ? 'servidor' : 'cache'] = {
          ...(await foto(uid, p2)),
          W: `W@+${tW - T0}`,
        };
        p1.engine.stop();
        p2.engine.stop();
        await settle();
      }
      // Sin el arreglo: un conflicto W / N1 en los dos (y W sube igual).
      const fin = {
        conflictos: [],
        local: 'W@+70000',
        cola: [],
        subidas: ['W@+70000'],
        nube: 'W@+70000',
        W: 'W@+70000',
      };
      expect(res).toEqual({cache: fin, servidor: fin});
    });

    it('una re-edicion sin red conserva el reloj de la copia editada', async () => {
      const uid = 'uid-810-reedita';
      const {p1, N1, tW} = await hastaMorir(uid, {
        adelanto: 0,
        hueco: 10_000,
        reedita: true,
      });
      const p2 = await arrancar(uid, p1);
      // Sin la herencia (`upsertQueueEntry`): conflictos [W2 / N1].
      expect(await foto(uid, p2)).toEqual({
        conflictos: [],
        local: `W2@+${tW - T0}`,
        cola: [`W2@+${tW - T0}`],
        subidas: [],
        nube: rel(N1),
      });
    });

    // Las mismas escenas de arriba y de abajo (ediciones, re-edicion y los
    // dos borrados): lo que llevan a disco.
    it.each<[string, Escena, string]>([
      ['una edicion', {adelanto: 0, hueco: 10_000}, 'W@+70000'],
      [
        'una re-edicion',
        {adelanto: 0, hueco: 10_000, reedita: true},
        'W2@+73000',
      ],
      // R9-126 (S230) — era 'borrado@+62000' (el reloj de aqui, 3 s ANTES
      // que el de N1): la lapida de un borrado hecho ahora lleva un reloj
      // MAYOR que el de la copia que borra (`nextUpdatedAt`), N1 + 1.
      [
        'un borrado con el reloj del otro adelantado',
        {adelanto: 5_000, hueco: 2_000, borra: true},
        'borrado@+65001',
      ],
      [
        'un borrado con los relojes en hora',
        {adelanto: 0, hueco: 10_000, borra: true},
        'borrado@+70000',
      ],
      [
        'una edicion, con la marca de la copia leida de disco y la copia vista aqui,',
        {adelanto: 0, hueco: 10_000, otroProceso: true},
        'W@+70000',
      ],
    ])(
      '%s encima de la copia del otro: la entrada llega a la cola de DISCO con el reloj de esa copia',
      async (_n, o, escrito) => {
        const {N1} = await hastaMorir(`uid-810-disco-${escrito}`, o);
        expect(
          (await colaEnDisco()).map(e => [rel(e.data as Data), e.over]),
        ).toEqual([[escrito, N1.updatedAt]]);
      },
    );
  });

  describe('R9-811 — con el reloj del otro mas de 30 s adelantado: la copia editada no pisa la edicion', () => {
    it.each(FUERA)(
      '%s: la cache entrega N1 y W sigue aqui y en la cola; sin mas escrituras del otro, W sube',
      async (_n, escena) => {
        const uid = `uid-811-${serie++}`;
        const {p1, N1, tW} = await hastaMorir(uid, escena);
        const W = `W@+${tW - T0}`;
        const p2 = await arrancar(uid, p1);
        // Sin el arreglo: local N1 y cola [] (LWW aplico la copia que el
        // usuario ya habia editado y saco su edicion de la cola).
        expect({
          ...(await foto(uid, p2)),
          aplicadas: p2.remoteUpsertCalls.length,
        }).toEqual({
          conflictos: [],
          local: W,
          cola: [W],
          subidas: [],
          nube: rel(N1),
          aplicadas: 0,
        });
        await servidor(uid, p2);
        expect(await foto(uid, p2)).toEqual({
          conflictos: [],
          local: W,
          cola: [],
          subidas: [W],
          nube: W,
        });
      },
    );

    it('el otro escribio N2 despues (su reloj sigue adelantado): gana N2 por LWW, como antes', async () => {
      const uid = 'uid-811-n2';
      const {p1, tW} = await hastaMorir(uid, {
        adelanto: 180_000,
        hueco: 115_611,
      });
      const p2 = await arrancar(uid, p1);
      const N2 = {value: 'N2', updatedAt: tW + 2_600 + 180_000};
      await servidor(uid, p2, N2);
      expect(await foto(uid, p2)).toEqual({
        conflictos: [],
        local: rel(N2),
        cola: [],
        subidas: [],
        nube: rel(N2),
      });
    });

    it('un BORRADO encima de la copia del otro (su reloj 5 s adelantado): la cache no la revive, y la lapida sube', async () => {
      const uid = 'uid-811-borra';
      // R9-126 (S230) — la lapida llevaba el reloj de aqui (`tW`, 3 s
      // ANTES del sello de N1) y solo `over` evitaba que la cache la
      // reviviera. Ahora lleva un reloj MAYOR que el de N1 (N1 + 1,
      // `nextUpdatedAt`): la copia entregada otra vez pierde tambien por
      // reloj (R9-256), y queda retenida igual. Lo demas no cambia.
      const {p1, N1, tW} = await hastaMorir(uid, {
        adelanto: 5_000,
        hueco: 2_000,
        borra: true,
      });
      expect(tW).toBeLessThan(N1.updatedAt);
      const lapida = `borrado@+${N1.updatedAt + 1 - T0}`;
      const p2 = await arrancar(uid, p1);
      // Sin el arreglo: local N1 (revivida), cola [] y aplicadas 1.
      expect({
        ...(await foto(uid, p2)),
        aplicadas: p2.remoteUpsertCalls.length,
        retenidos: await retenidos(uid),
      }).toEqual({
        conflictos: [],
        local: null,
        cola: [lapida],
        subidas: [],
        nube: rel(N1),
        aplicadas: 0,
        // Retenida, no asentada, como la copia a la que una lapida en cola
        // le gana por reloj (R9-262).
        retenidos: {'doc-c': N1.updatedAt},
      });
      await servidor(uid, p2);
      expect({
        ...(await foto(uid, p2)),
        retenidos: await retenidos(uid),
      }).toEqual({
        conflictos: [],
        local: null,
        cola: [],
        subidas: [lapida],
        nube: lapida,
        retenidos: {},
      });
    });
  });

  describe('lo que NO cambia', () => {
    it('un conflicto real sigue dandose tras el reinicio: la cache entrega N1 (nada) y el servidor el N2 que el otro escribio a 5 s de W', async () => {
      const uid = 'uid-810-real';
      const {p1, tW} = await hastaMorir(uid, {adelanto: 0, hueco: 10_000});
      const W = `W@+${tW - T0}`;
      const p2 = await arrancar(uid, p1);
      const N2 = {value: 'N2', updatedAt: tW + 5_000};
      await servidor(uid, p2, N2);
      const tras = await foto(uid, p2);
      expect({conflictos: tras.conflictos, local: tras.local}).toEqual({
        conflictos: [`${W} / ${rel(N2)}`],
        local: W,
      });
      // Y el usuario elige: «lo suyo» queda aqui y en la nube.
      const c = p2.engine.__getConflictsForTests()[0];
      ahora += 60_000;
      await p2.engine.resolveConflict(c.id, 'keepTheirs');
      for (let i = 0; i < 3; i++) {
        await settle();
        await p2.engine.__flushForTests();
      }
      const fin = await foto(uid, p2);
      expect({
        conflictos: fin.conflictos,
        local: p2.localStore.get('doc-c')?.value,
        nube: (fin.nube ?? '').split('@')[0],
        cola: fin.cola,
      }).toEqual({conflictos: [], local: 'N2', nube: 'N2', cola: []});
    });

    it('un conflicto real sigue dandose en la sesion: el otro escribe N2 a 5 s de la edicion hecha sobre N1', async () => {
      const uid = 'uid-810-real-sesion';
      const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(
        cursorStorageKey('test', uid),
        String(N0.updatedAt),
      );
      write(uid, N0);
      const p1 = proceso(new Map([['doc-c', N0]]));
      await p1.engine.start(uid);
      await settle();
      ahora = T0 + PATCH;
      const N1 = {value: 'N1', updatedAt: ahora};
      write(uid, N1);
      await settle();
      // Sin red, la edicion espera en la cola (con el reloj de N1: la
      // escena «una edicion» de arriba).
      ahora += 5_000;
      red(false);
      meta(uid, true);
      await settle();
      ahora += 5_000;
      const W = {value: 'W', updatedAt: ahora};
      p1.localStore.set('doc-c', W);
      p1.engine.queueWrite('test', 'doc-c', W);
      await settle();
      // Vuelve la red: el servidor trae lo que el otro escribio a 5 s de W.
      ahora += 5_000;
      const N2 = {value: 'N2', updatedAt: ahora};
      ahora += 20_000;
      red(true);
      write(uid, N2);
      await settle();
      const tras = await foto(uid, p1);
      expect({
        n1: rel(N1),
        conflictos: tras.conflictos,
        local: tras.local,
      }).toEqual({
        n1: 'N1@+60000',
        conflictos: [`${rel(W)} / ${rel(N2)}`],
        local: rel(W),
      });
    });

    it('una edicion sobre una copia PROPIA no lleva reloj ajeno', async () => {
      const uid = 'uid-810-propia';
      const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(
        cursorStorageKey('test', uid),
        String(N0.updatedAt),
      );
      write(uid, N0);
      const p1 = proceso(new Map([['doc-c', N0]]));
      await p1.engine.start(uid);
      await settle();
      ahora = T0 + PATCH;
      const W1 = {value: 'W1', updatedAt: ahora};
      p1.localStore.set('doc-c', W1);
      p1.engine.queueWrite('test', 'doc-c', W1);
      for (let i = 0; i < 3; i++) {
        await settle();
        await p1.engine.__flushForTests();
      }
      // CONTROL: W1 subio.
      expect(mockDocSets.map(s => rel(s.data as Data))).toEqual([rel(W1)]);
      red(false);
      meta(uid, true);
      await settle();
      ahora += 10_000;
      const W = {value: 'W', updatedAt: ahora};
      p1.localStore.set('doc-c', W);
      p1.engine.queueWrite('test', 'doc-c', W);
      await settle();
      const disco = await colaEnDisco();
      expect(disco.map(e => [rel(e.data as Data), 'over' in e])).toEqual([
        [rel(W), false],
      ]);
    });

    it('COMPATIBILIDAD — una cola de disco sin el campo (o con algo que no es un reloj) se decide exactamente como antes: el conflicto de R9-810 y la LWW de R9-811', async () => {
      const res: Record<string, unknown> = {};
      const casos: Array<[string, unknown]> = [
        ['sin campo', undefined],
        ['texto', 'x'],
        ['cero', 0],
        ['nulo', null],
      ];
      for (const [nombre, valor] of casos) {
        // R9-810, fila E.
        let uid = `uid-compat-810-${nombre}`;
        mockDocSets.length = 0;
        let m = await hastaMorir(uid, {adelanto: 0, hueco: 10_000});
        await quitarOver(valor);
        let p2 = await arrancar(uid, m.p1);
        const trasLaCache = await foto(uid, p2);
        await servidor(uid, p2, {
          value: 'N2',
          updatedAt: m.tW + 120_000,
        });
        const trasElServidor = await foto(uid, p2);
        m.p1.engine.stop();
        p2.engine.stop();
        await settle();
        // R9-811, fila B.
        uid = `uid-compat-811-${nombre}`;
        mockDocSets.length = 0;
        m = await hastaMorir(uid, {adelanto: 180_000, hueco: 115_611});
        await quitarOver(valor);
        p2 = await arrancar(uid, m.p1);
        const lww = await foto(uid, p2);
        m.p1.engine.stop();
        p2.engine.stop();
        await settle();
        res[nombre] = {trasLaCache, trasElServidor, lww};
      }
      // Lo medido en `9604b3c1` (dS4, filas E y B): el motor de antes.
      const antes = {
        trasLaCache: {
          conflictos: ['W@+70000 / N1@+60000'],
          local: 'W@+70000',
          cola: ['W@+70000'],
          subidas: [],
          nube: 'N1@+60000',
        },
        trasElServidor: {
          conflictos: ['W@+70000 / N2@+190000'],
          local: 'W@+70000',
          cola: [],
          subidas: ['W@+70000'],
          nube: 'W@+70000',
        },
        lww: {
          conflictos: [],
          local: 'N1@+240000',
          cola: [],
          subidas: [],
          nube: 'N1@+240000',
        },
      };
      expect(res).toEqual({
        'sin campo': antes,
        texto: antes,
        cero: antes,
        nulo: antes,
      });
    });

    it('una marca en disco SIN su copia en la tienda no es «la copia editada» (la marca escrita antes del apply, R9-738, y el proceso muerto en medio): la copia que llega despues es un conflicto', async () => {
      const uid = 'uid-810-marca-sin-copia';
      const N = {value: 'N', updatedAt: T0 - 10 * 60_000};
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(
        cursorStorageKey('test', uid),
        String(N.updatedAt),
      );
      write(uid, N);
      // El proceso anterior dejo en disco la marca de W y murio sin aplicarla:
      // la tienda sigue en N, y la nube tiene W.
      ahora = T0 + PATCH;
      const W = {value: 'W', updatedAt: ahora};
      await AsyncStorage.setItem(
        `@sync_marks:${uid}`,
        JSON.stringify({
          theirs: {'test\u0000doc-c': W.updatedAt},
          acked: {},
        }),
      );
      write(uid, W);
      const p2 = proceso(new Map([['doc-c', N]]));
      // La aplicacion de W falla una vez: tras arrancar sigue sin aplicarse.
      const aplicar = p2.adapter.applyRemoteUpsert;
      let fallas = 1;
      p2.adapter.applyRemoteUpsert = async (id, data) => {
        if (fallas > 0) {
          fallas -= 1;
          throw new Error('la aplicacion falla una vez');
        }
        return aplicar(id, data);
      };
      await p2.engine.start(uid);
      await settle();
      const alArrancar = {local: rel(p2.localStore.get('doc-c')), fallas};
      // El usuario edita E sin red, encima de N (lo unico que vio).
      red(false);
      meta(uid, true);
      await settle();
      ahora += 2_000;
      const E = {value: 'E', updatedAt: ahora};
      p2.localStore.set('doc-c', E);
      p2.engine.queueWrite('test', 'doc-c', E);
      await settle();
      const enCola = (await colaEnDisco()).map(e => [
        rel(e.data as Data),
        'over' in e,
      ]);
      write(uid, W); // W vuelve
      await settle();
      const tras = await foto(uid, p2);
      // Con el reloj tomado de la marca de disco sin mas: over = W, W se
      // ignora, 0 conflictos y E sube encima de W.
      expect({
        alArrancar,
        enCola,
        conflictos: tras.conflictos,
        local: tras.local,
      }).toEqual({
        alArrancar: {local: rel(N), fallas: 0}, // CONTROL: W no se aplico
        enCola: [[rel(E), false]],
        conflictos: [`${rel(E)} / ${rel(W)}`],
        local: rel(E),
      });
    });

    it('la escritura llego a la cola y no a la tienda (un restore muerto antes de su commit, R9-668), con el reloj del otro adelantado: la copia local sigue siendo N1 y se decide como antes (la entrada, mas vieja, no sube)', async () => {
      const uid = 'uid-810-sin-local';
      const {p1, N1} = await hastaMorir(uid, {
        adelanto: 180_000,
        hueco: 115_611,
        sinLocal: true,
      });
      const p2 = await arrancar(uid, p1);
      await servidor(uid, p2);
      // Ignorando la entrega tambien aqui: W sube, y este telefono queda en N1
      // con la nube en W.
      expect(await foto(uid, p2)).toEqual({
        conflictos: [],
        local: rel(N1),
        cola: [],
        subidas: [],
        nube: rel(N1),
      });
    });

    it('sin reinicio es lo mismo que R9-811 da ahora con el: con el reloj del otro adelantado y sin mas escrituras suyas, W sube al volver la red', async () => {
      const uid = 'uid-811-sin-reinicio';
      const {p1, tW} = await hastaMorir(uid, {
        adelanto: 180_000,
        hueco: 115_611,
        vive: true,
      });
      ahora += 60_000;
      red(true);
      await servidor(uid, p1);
      const W = `W@+${tW - T0}`;
      expect(await foto(uid, p1)).toEqual({
        conflictos: [],
        local: W,
        cola: [],
        subidas: [W],
        nube: W,
      });
    });

    it('R9-262 sigue igual con el reloj en la entrada: la copia mas vieja que la lapida en cola queda RETENIDA, no asentada', async () => {
      const uid = 'uid-810-262';
      // Relojes en hora: la lapida es 10 s mas nueva que N1 (y lleva su
      // reloj: la escena «un borrado con los relojes en hora» de arriba).
      const {p1, N1, tW} = await hastaMorir(uid, {
        adelanto: 0,
        hueco: 10_000,
        borra: true,
      });
      const p2 = await arrancar(uid, p1);
      expect({
        ...(await foto(uid, p2)),
        retenidos: await retenidos(uid),
      }).toEqual({
        conflictos: [],
        local: null,
        cola: [`borrado@+${tW - T0}`],
        subidas: [],
        nube: rel(N1),
        retenidos: {'doc-c': N1.updatedAt},
      });
    });
  });

  // R9-838 — las tres piezas de `fa5b8419` que ninguna prueba veía (revS,
  // S207: las mutaciones rJ, m5 y sS vivían).
  describe('R9-838 — las piezas de R9-810 sin prueba', () => {
    /** Una cuenta con su cursor, y N0 en la nube (sin `enLaNube`, nada:
     *  ninguna entrega de doc-c); nada de la primera subida. */
    async function cuenta(uid: string, N0: Data, enLaNube = true) {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(
        cursorStorageKey('test', uid),
        String(N0.updatedAt),
      );
      if (enLaNube) write(uid, N0);
      else coll(uid);
    }
    /** Lo que la cola de disco tiene de `doc-c`: cuenta, copia y `over`. */
    const docEnDisco = async () =>
      (await colaEnDisco())
        .filter(e => e.id === 'doc-c')
        .map(e => [e.uid, rel(e.data as Data), e.over]);

    it('con copia local, la entrega de la copia editada se ASIENTA (no queda retenida): fila E', async () => {
      const uid = 'uid-838-asienta';
      const {p1, N1, tW} = await hastaMorir(uid, {adelanto: 0, hueco: 10_000});
      const W = `W@+${tW - T0}`;
      const p2 = await arrancar(uid, p1);
      // CONTROL: la cache entregó N1 y se ignoró (R9-810).
      expect(await foto(uid, p2)).toEqual({
        conflictos: [],
        local: W,
        cola: [W],
        subidas: [],
        nube: rel(N1),
      });
      // La copia local es la edición: nada que esperar de N1. Retenida
      // (como con un borrado en cola), cada enganche la volvería a leer.
      expect(await retenidos(uid)).toEqual({});
    });

    it('una escritura que espera al dueño y sale cuando ya es OTRA la sesión no toma el reloj de la copia que esa sesión aplicó', async () => {
      const A = 'uid-838-cuenta-a';
      const B = 'uid-838-cuenta-b';
      const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
      await cuenta(A, N0);
      await cuenta(B, N0);
      const p = proceso(new Map([['doc-c', N0]]));
      // La lectura del dueño de la tienda queda en vuelo: una escritura sin
      // sesión espera en la cadena del dueño, y las siguientes detrás.
      const getItem = AsyncStorage.getItem as unknown as jest.Mock;
      const real = getItem.getMockImplementation()!;
      let soltar: () => void = () => undefined;
      const retenida = new Promise<void>(r => {
        soltar = r;
      });
      getItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key === STORE_CLAIM_KEY) await retenida;
        return (real as (...a: unknown[]) => unknown)(key, ...rest);
      });
      try {
        const X = {value: 'X', updatedAt: T0};
        p.engine.queueWrite('test', 'otro', X);
        await settle();
        // La sesión de A arranca; su edición de doc-c espera detrás.
        await p.engine.start(A);
        await settle();
        ahora = T0 + PATCH;
        const W = {value: 'W', updatedAt: ahora};
        p.localStore.set('doc-c', W);
        p.engine.queueWrite('test', 'doc-c', W);
        await settle();
        // A sale y entra B, que aplica N1 del otro aparato.
        p.engine.stop();
        await settle();
        await p.engine.start(B);
        await settle();
        meta(B, false);
        await settle();
        ahora += 1_000;
        const N1 = {value: 'N1', updatedAt: ahora + 120_000};
        write(B, N1);
        await settle();
        // CONTROL: B aplicó N1 (su marca, vista en esta sesión).
        expect(rel(p.localStore.get('doc-c'))).toBe(rel(N1));
        red(false);
        meta(B, true);
        await settle();
        soltar();
        await settle();
        // La edición de A entra a la cola, de A, sin el reloj de N1: las
        // marcas en memoria son de B.
        expect(await docEnDisco()).toEqual([[A, rel(W), undefined]]);
      } finally {
        soltar();
        getItem.mockImplementation(real);
      }
    });

    it('stop() olvida las copias vistas: la sesión siguiente, con la marca de ese mismo reloj en disco y la copia sin ver, edita sin `over`', async () => {
      const A = 'uid-838-visto-a';
      const B = 'uid-838-visto-b';
      const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
      await cuenta(A, N0);
      // Sin doc-c en la nube de B: una entrega suya con la copia local igual
      // a la marca la daría por vista, con razón.
      await cuenta(B, N0, false);
      ahora = T0 + PATCH;
      const N1 = {value: 'N1', updatedAt: ahora};
      // B tiene en disco la marca de una copia con el MISMO reloj del mismo
      // doc (lo improbable que pide esta pieza).
      await AsyncStorage.setItem(
        `@sync_marks:${B}`,
        JSON.stringify({theirs: {'test\u0000doc-c': N1.updatedAt}, acked: {}}),
      );
      const p = proceso(new Map([['doc-c', N0]]));
      await p.engine.start(A);
      await settle();
      meta(A, false);
      await settle();
      write(A, N1);
      await settle();
      // CONTROL: A aplicó N1 (y la vio).
      expect(rel(p.localStore.get('doc-c'))).toBe(rel(N1));
      // El mismo motor: A sale y entra B, que no recibe doc-c.
      p.engine.stop();
      await settle();
      await p.engine.start(B);
      await settle();
      red(false);
      meta(B, true);
      await settle();
      ahora += 5_000;
      const W = {value: 'W', updatedAt: ahora};
      p.localStore.set('doc-c', W);
      p.engine.queueWrite('test', 'doc-c', W);
      await settle();
      // Lo visto en la sesión de A no cuenta para B.
      expect(await docEnDisco()).toEqual([[B, rel(W), undefined]]);
    });
  });

  // R9-846 — la escena de m5 (R9-838), mirada desde la cuenta en sesión: la
  // entrada de A, al entrar a la cola, borraba la marca que B tenía de ese
  // mismo doc (en memoria y, con la cola, en disco).
  describe('R9-846 — una entrada de otra cuenta no borra la marca de la sesión', () => {
    /**
     * Una escritura de A (W, de doc-c) espera al dueño; A sale y entra B,
     * que aplica N1 del otro aparato en doc-c; entonces la de A entra a la
     * cola. `sigue` corre ahí, con B en sesión.
     */
    async function conLaEntradaDeA(
      serie: string,
      sigue: (c: {
        B: string;
        p: Proceso;
        N1: Data;
        marcaTrasLaCola: number | null;
      }) => Promise<void>,
    ) {
      const A = `uid-846-${serie}-a`;
      const B = `uid-846-${serie}-b`;
      const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
      for (const uid of [A, B]) {
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
        await AsyncStorage.setItem(
          cursorStorageKey('test', uid),
          String(N0.updatedAt),
        );
        write(uid, N0);
      }
      const p = proceso(new Map([['doc-c', N0]]));
      /** La marca de doc-c en el disco de B, relativa a `T0`. */
      const marcaDeB = async () => {
        const raw = await AsyncStorage.getItem(`@sync_marks:${B}`);
        const theirs = raw
          ? (JSON.parse(raw) as {theirs?: Record<string, number>}).theirs
          : undefined;
        const ts = theirs?.['test\u0000doc-c'];
        return ts === undefined ? null : ts - T0;
      };
      // La lectura del dueño de la tienda queda en vuelo: una escritura sin
      // sesión espera en la cadena del dueño, y las siguientes detrás.
      const getItem = AsyncStorage.getItem as unknown as jest.Mock;
      const real = getItem.getMockImplementation()!;
      let soltar: () => void = () => undefined;
      const retenida = new Promise<void>(r => {
        soltar = r;
      });
      getItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key === STORE_CLAIM_KEY) await retenida;
        return (real as (...a: unknown[]) => unknown)(key, ...rest);
      });
      try {
        p.engine.queueWrite('test', 'otro', {value: 'X', updatedAt: T0});
        await settle();
        // La sesión de A arranca; su edición de doc-c espera detrás.
        await p.engine.start(A);
        await settle();
        ahora = T0 + PATCH;
        const W = {value: 'W', updatedAt: ahora};
        p.localStore.set('doc-c', W);
        p.engine.queueWrite('test', 'doc-c', W);
        await settle();
        // A sale y entra B, que aplica N1 del otro aparato.
        p.engine.stop();
        await settle();
        await p.engine.start(B);
        await settle();
        meta(B, false);
        await settle();
        ahora += 1_000;
        const N1 = {value: 'N1', updatedAt: ahora + 120_000};
        write(B, N1);
        await settle();
        // CONTROL: B aplicó N1, y su marca está en disco.
        expect(rel(p.localStore.get('doc-c'))).toBe(rel(N1));
        expect(await marcaDeB()).toBe(N1.updatedAt - T0);
        soltar();
        await settle();
        // CONTROL: la edición de A entró a la cola, de A.
        expect(
          (await colaEnDisco())
            .filter(e => e.id === 'doc-c')
            .map(e => [e.uid, rel(e.data as Data)]),
        ).toEqual([[A, rel(W)]]);
        await sigue({B, p, N1, marcaTrasLaCola: await marcaDeB()});
      } finally {
        soltar();
        getItem.mockImplementation(real);
      }
    }

    it('la marca de la copia que B aplicó sigue (también en disco): la escritura siguiente del otro, a 5 s, baja sin conflicto', async () => {
      await conLaEntradaDeA('n2', async ({B, p, N1, marcaTrasLaCola}) => {
        // El otro aparato de B escribe otra vez, a 5 s de N1: la copia local
        // es la suya, no una edición de aquí. Sin la marca era un conflicto
        // N1 / N2, las dos del otro.
        ahora += 2_000;
        const N2 = {value: 'N2', updatedAt: N1.updatedAt + 5_000};
        write(B, N2);
        await settle();
        expect({
          marcaTrasLaCola,
          conflictos: p.engine
            .__getConflictsForTests()
            .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
          local: rel(p.localStore.get('doc-c')),
        }).toEqual({
          marcaTrasLaCola: N1.updatedAt - T0,
          conflictos: [],
          local: rel(N2),
        });
      });
    });

    it('y B sigue sabiendo que vio esa copia: su edición de doc-c, sin red, lleva el reloj de N1', async () => {
      await conLaEntradaDeA('w', async ({B, p, N1}) => {
        red(false);
        meta(B, true);
        await settle();
        ahora += 5_000;
        const E = {value: 'E', updatedAt: ahora};
        p.localStore.set('doc-c', E);
        p.engine.queueWrite('test', 'doc-c', E);
        await settle();
        expect(
          (await colaEnDisco())
            .filter(e => e.id === 'doc-c' && e.uid === B)
            .map(e => [rel(e.data as Data), e.over]),
        ).toEqual([[rel(E), N1.updatedAt]]);
      });
    });
  });
});
