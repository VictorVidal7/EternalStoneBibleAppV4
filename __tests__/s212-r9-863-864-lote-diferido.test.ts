/**
 * R9-863 / R9-864 — una escritura que espera la lectura del dueño de la
 * tienda (la cadena del dueño, R9-38) entra a la cola más tarde que cuando se
 * hizo; lo que la sesión sabía al escribirla puede no ser cierto ya.
 *
 * - R9-863: el lote (`queueWrites` → `queueEntries` → `queueAllFor`) que
 *   esperaba ahí y entraba a la cola después de un `stop()` salía sin el
 *   reloj de la copia del otro que editaba (`PendingWrite.over`): al volver
 *   la cuenta, conflicto falso, o la copia pisaba la edición sin aviso. Es el
 *   hueco de `R9-854` (que arregló solo la rama de UNA escritura).
 * - R9-864: en la misma sesión, mientras la edición W esperaba, se aplicaba
 *   N3 del otro (más nueva que la fila W: LWW); después W entraba a la cola
 *   con el reloj de N3 y subía: el aparato en N3 y la nube en W, sin aviso.
 *   En cola, W habría perdido contra N3 por LWW y salido de la cola
 *   (`dropQueuedOlderThan`, R9-126 opción C): ahora no entra.
 *
 * «Esperar al dueño» aquí: la lectura de `STORE_CLAIM_KEY` queda retenida a
 * mano, con una escritura sin sesión de OTRO doc delante. En el aparato esa
 * lectura dura milisegundos.
 *
 * El arnés de Firestore es una copia del de `s211-r9-853-854-diferida` (sin
 * tocar ese archivo), contra el motor real.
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
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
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

// =============================================================
// Lo común a los dos bloques (como en `s207-r9-810-copia-editada`).

type Data = {value: string; updatedAt: number; deleted?: boolean};
type Fire = MockCollRef & {__fire: (c: unknown[]) => void};
type Proceso = ReturnType<typeof proceso>;

// Reloj fijo: los sellos de las copias son lo que decide (la ventana de 30 s
// y LWW comparan `updatedAt`).
const T0 = 1796264857794;
/** El sello de la copia del otro, relativo a `T0`. */
const PATCH = 60_000;
let ahora = T0;
let nowSpy: jest.SpyInstance;
let infoSpy: jest.SpyInstance;
const vivos: SyncEngine[] = [];
/** El callback de cada listener (para los eventos de solo metadatos). */
const cbs = new Map<string, Array<(s: unknown) => void>>();

beforeEach(() => {
  ahora = T0;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => ahora);
  infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});
  cbs.clear();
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
      return orig(...args) as () => void;
    });
  }
  return c;
};
/** El paso del listener a la caché o al servidor, sin cambios de docs. */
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
const colaEnDisco = async () =>
  JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]') as Array<
    Omit<PendingWrite, 'over'> & {over?: unknown}
  >;

/** Una cuenta con su cursor y N0 en la nube; nada de la primera subida. */
async function cuenta(uid: string, N0: Data) {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(
    cursorStorageKey('test', uid),
    String(N0.updatedAt),
  );
  write(uid, N0);
}

/**
 * La lectura del dueño de la tienda queda en vuelo: una escritura sin sesión
 * espera en la cadena del dueño, y las siguientes detrás (las de la sesión
 * también). `soltar()` la deja volver.
 */
function retenerAlDueno() {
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
  return {
    soltar: () => soltar(),
    restaurar: () => {
      soltar();
      getItem.mockImplementation(real);
    },
  };
}

// ============ Lo común a R9-863 y R9-864 ============

/** Una escritura del otro aparato en la nube, de cualquier doc. */
function escribe(uid: string, id: string, data: Data): void {
  coll(uid).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}
const nubeDe = async (uid: string, id: string) => {
  const snap = await coll(uid).doc(id).get();
  return snap.exists ? rel(snap.data() as Data) : null;
};
const subidasDe = (uid: string, id: string) =>
  mockDocSets
    .filter(s => s.path === `users/${uid}/test` && s.id === id)
    .map(s => rel(s.data as Data));
/** Lo que la cola de disco tiene de los docs de la prueba: cuenta, doc,
 *  copia y `over` (sin la escritura sin sesión de `otro`). */
const enDisco = async () =>
  (await colaEnDisco())
    .filter(e => e.id !== 'otro')
    .map(e => [e.uid, e.id, rel(e.data as Data), e.over]);
const DOCS = ['doc-c', 'doc-d', 'doc-e'];
/** Los tres docs del lote: conflictos, filas, nube y subidas. */
const fotoLote = async (uid: string, p: Proceso) => ({
  conflictos: p.engine
    .__getConflictsForTests()
    .map(c => `${c.docId}: ${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
  local: Object.fromEntries(DOCS.map(id => [id, rel(p.localStore.get(id))])),
  nube: Object.fromEntries(
    await Promise.all(DOCS.map(async id => [id, await nubeDe(uid, id)])),
  ),
  subidas: Object.fromEntries(DOCS.map(id => [id, subidasDe(uid, id)])),
});
const marcaDe = async (uid: string, id: string) =>
  (
    JSON.parse((await AsyncStorage.getItem(`@sync_marks:${uid}`)) ?? '{}') as {
      theirs?: Record<string, number>;
    }
  ).theirs?.[`test\u0000${id}`];

/** El servidor habla, sin nada nuevo del otro: lo que hay en cola sube. */
async function servidor(uid: string, p: Proceso) {
  mockAttachFromCache = false;
  red(true);
  meta(uid, false);
  for (let i = 0; i < 3; i++) {
    await settle();
    await p.engine.__flushForTests();
  }
  await settle();
}

/** La cuenta vuelve: la caché del SDK entrega lo que tenía. */
async function vuelve(uid: string, p: Proceso) {
  ahora += 2_000;
  mockAttachFromCache = true;
  await p.engine.start(uid);
  await settle();
}

/**
 * Una escritura sin sesión de OTRO doc espera la lectura del dueño, retenida
 * (con `sinEspera`, no hay ni esa escritura ni la retención). La cuenta A
 * arranca, baja N1 en `doc-c` y N1e en `doc-e` (las copias del otro; con
 * `adelanto`, su reloj va adelantado) y las aplica; `doc-d` no existe. Sin
 * red, 5 s después por el reloj de este aparato, `sigue` corre: lo que el
 * usuario escriba ahí espera detrás, en la cadena del dueño.
 */
async function conLaSesion(
  serie: string,
  o: {adelanto: number; sinEspera?: boolean},
  sigue: (c: {
    A: string;
    B: string;
    p: Proceso;
    N1: Data;
    N1e: Data;
    soltar: () => void;
  }) => Promise<void>,
) {
  const A = `uid-212-${serie}-a`;
  const B = `uid-212-${serie}-b`;
  const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
  await cuenta(A, N0);
  await cuenta(B, N0);
  // `doc-e` solo en la nube de A: la tienda es una para las dos cuentas, y
  // la sesión de B la bajaría a la fila que el usuario borró.
  escribe(A, 'doc-e', N0);
  const N1 = {value: 'N1', updatedAt: T0 + PATCH + o.adelanto};
  const N1e = {value: 'N1e', updatedAt: N1.updatedAt + 1_000};
  const p = proceso(
    new Map([
      ['doc-c', N0],
      ['doc-e', N0],
    ]),
  );
  const dueno = o.sinEspera ? null : retenerAlDueno();
  try {
    if (dueno) {
      p.engine.queueWrite('test', 'otro', {value: 'X', updatedAt: T0});
      await settle();
    }
    await p.engine.start(A);
    await settle();
    meta(A, false);
    await settle();
    ahora = T0 + PATCH;
    escribe(A, 'doc-c', N1);
    escribe(A, 'doc-e', N1e);
    await settle();
    // CONTROL: N1 y N1e bajaron y se aplicaron.
    expect([
      rel(p.localStore.get('doc-c')),
      rel(p.localStore.get('doc-e')),
    ]).toEqual([rel(N1), rel(N1e)]);
    red(false);
    meta(A, true);
    await settle();
    ahora += 5_000;
    await sigue({
      A,
      B,
      p,
      N1,
      N1e,
      soltar: () => dueno?.soltar(),
    });
  } finally {
    mockAttachFromCache = false;
    dueno?.restaurar();
  }
}

// ============ R9-863 — el lote que espera al dueño y entra tras stop() ============
describe('R9-863 — el lote (`queueWrites`) que espera al dueño y entra a la cola tras un stop() lleva el reloj de la copia editada', () => {
  /**
   * El lote del pliegue de notas (`pushNotesFold`, R9-51): una edición
   * encima de N1 (`doc-c`), un doc nuevo (`doc-d`, sin copia del otro) y un
   * borrado encima de N1e (`doc-e`). Espera al dueño; `sigue` corre ahí.
   */
  async function conElLoteEsperando(
    serie: string,
    adelanto: number,
    sigue: (c: {
      A: string;
      B: string;
      p: Proceso;
      N1: Data;
      N1e: Data;
      W: Data;
      D: Data;
      soltar: () => void;
    }) => Promise<void>,
  ) {
    await conLaSesion(serie, {adelanto}, async c => {
      const W = {value: 'W', updatedAt: ahora};
      const D = {value: 'D', updatedAt: ahora};
      c.p.localStore.set('doc-c', W);
      c.p.localStore.set('doc-d', D);
      c.p.localStore.delete('doc-e');
      c.p.engine.queueWrites([
        {collection: 'test', id: 'doc-c', data: W},
        {collection: 'test', id: 'doc-d', data: D},
        {collection: 'test', id: 'doc-e', data: c.N1e, deleted: true},
      ]);
      await settle();
      // CONTROL: el lote espera; todavía no está en la cola.
      expect(await enDisco()).toEqual([]);
      await sigue({...c, W, D});
    });
  }

  /** Lo que la cola de disco tiene que tener: cada entrada con el reloj de
   *  la copia que editó, en el orden del lote. R9-940 (S233) — `lapidaE`: la
   *  lápida del lote se sella sobre N1e, la copia que borra (con el reloj del
   *  otro adelantado, N1e + 1; antes, el de ahora, por debajo de N1e). */
  const esperado = (
    A: string,
    N1: Data,
    N1e: Data,
    lapidaE = 'borrado@+65000',
  ) => [
    [A, 'doc-c', 'W@+65000', N1.updatedAt],
    [A, 'doc-d', 'D@+65000', undefined],
    [A, 'doc-e', lapidaE, N1e.updatedAt],
  ];

  /** Al volver A, con la caché entregando N1 y N1e: ni conflicto ni la
   *  copia sobre la edición; después sube el lote. */
  const alVolverYFinal = (N1: Data, N1e: Data, lapidaE = 'borrado@+65000') => ({
    alVolver: {
      conflictos: [],
      local: {'doc-c': 'W@+65000', 'doc-d': 'D@+65000', 'doc-e': null},
      nube: {'doc-c': rel(N1), 'doc-d': null, 'doc-e': rel(N1e)},
      subidas: {'doc-c': [], 'doc-d': [], 'doc-e': []},
    },
    final: {
      conflictos: [],
      local: {'doc-c': 'W@+65000', 'doc-d': 'D@+65000', 'doc-e': null},
      nube: {
        'doc-c': 'W@+65000',
        'doc-d': 'D@+65000',
        'doc-e': lapidaE,
      },
      subidas: {
        'doc-c': ['W@+65000'],
        'doc-d': ['D@+65000'],
        'doc-e': [lapidaE],
      },
    },
  });

  describe.each([
    ['relojes en hora (era un conflicto falso W / N1)', 0, 'borrado@+65000'],
    [
      'el reloj del otro 180 s adelantado (N1 pisaba W y N1e revivía el borrado, sin aviso)',
      180_000,
      // R9-940 (S233) — sobre N1e (+241000), no por debajo.
      'borrado@+241001',
    ],
  ] as const)('%s', (_nombre, adelanto, lapidaE) => {
    it.each([
      ['A sale y nadie entra', false],
      ['A sale y entra B', true],
    ])(
      '%s: cada entrada del lote sale con el reloj de la copia que editó; al volver A, la caché no hace conflicto ni pisa nada, y el lote sube',
      async (_caso, conB) => {
        await conElLoteEsperando(
          `863-${adelanto}-${String(conB)}`,
          adelanto,
          async ({A, B, p, N1, N1e, soltar}) => {
            p.engine.stop();
            await settle();
            if (conB) {
              await p.engine.start(B);
              await settle();
            }
            soltar();
            await settle();
            const trasLaLectura = await enDisco();
            if (conB) {
              p.engine.stop();
              await settle();
            }
            await vuelve(A, p);
            const alVolver = await fotoLote(A, p);
            await servidor(A, p);
            expect({
              trasLaLectura,
              alVolver,
              final: await fotoLote(A, p),
            }).toEqual({
              trasLaLectura: esperado(A, N1, N1e, lapidaE),
              ...alVolverYFinal(N1, N1e, lapidaE),
            });
          },
        );
      },
    );

    it('A sale y vuelve (stop() + start() de la misma cuenta) con la lectura todavía en vuelo: igual', async () => {
      await conElLoteEsperando(
        `863-${adelanto}-misma`,
        adelanto,
        async ({A, p, N1, N1e, soltar}) => {
          p.engine.stop();
          await settle();
          ahora += 2_000;
          mockAttachFromCache = true;
          const arranque = p.engine.start(A);
          // La lectura vuelve con el arranque en curso, antes de la primera
          // entrega del listener nuevo.
          soltar();
          await arranque;
          await settle();
          const trasLaLectura = await enDisco();
          const alVolver = await fotoLote(A, p);
          await servidor(A, p);
          expect({
            trasLaLectura,
            alVolver,
            final: await fotoLote(A, p),
          }).toEqual({
            trasLaLectura: esperado(A, N1, N1e, lapidaE),
            ...alVolverYFinal(N1, N1e, lapidaE),
          });
        },
      );
    });
  });

  it('con la sesión todavía abierta decide `queueFor`, como antes: cada entrada toma el reloj de su copia al entrar, y las marcas se van', async () => {
    await conElLoteEsperando(
      '863-en-sesion',
      0,
      async ({A, p, N1, N1e, soltar}) => {
        soltar();
        await settle();
        expect(await enDisco()).toEqual(esperado(A, N1, N1e));
        expect([await marcaDe(A, 'doc-c'), await marcaDe(A, 'doc-e')]).toEqual([
          undefined,
          undefined,
        ]);
        void p;
      },
    );
  });

  // Ronda 2 (revS3b, H2) — la regla de `queueFor` que el lote copia: solo
  // la marca de una copia que la sesión aplicó o vio en la tienda (R9-738).
  it('una marca que la sesión no vio (leída de disco; la fila es N0) no sale como el reloj de la copia editada: tras el stop() la entrada no lleva `over`, y N1, al llegar, es un conflicto con W', async () => {
    const A = 'uid-212-863-sin-ver-a';
    const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
    await cuenta(A, N0);
    // La marca de N1 está en disco, pero la fila es N0: la sesión nunca vio
    // la copia que esa marca nombra.
    const N1 = {value: 'N1', updatedAt: T0 + PATCH};
    await AsyncStorage.setItem(
      `@sync_marks:${A}`,
      JSON.stringify({theirs: {'test\u0000doc-c': N1.updatedAt}, acked: {}}),
    );
    const p = proceso(new Map([['doc-c', N0]]));
    const dueno = retenerAlDueno();
    try {
      p.engine.queueWrite('test', 'otro', {value: 'X', updatedAt: T0});
      await settle();
      await p.engine.start(A);
      await settle();
      meta(A, false);
      await settle();
      ahora = T0 + PATCH;
      red(false);
      meta(A, true);
      await settle();
      ahora += 5_000;
      const W = {value: 'W', updatedAt: ahora};
      p.localStore.set('doc-c', W);
      p.engine.queueWrites([{collection: 'test', id: 'doc-c', data: W}]);
      await settle();
      p.engine.stop();
      await settle();
      dueno.soltar();
      await settle();
      const trasLaLectura = await enDisco();
      // A vuelve, y llega N1 (la copia de la marca), a 5 s de W.
      await vuelve(A, p);
      escribe(A, 'doc-c', N1);
      await settle();
      expect({
        trasLaLectura,
        alLlegarN1: {
          conflictos: p.engine
            .__getConflictsForTests()
            .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
          local: rel(p.localStore.get('doc-c')),
        },
      }).toEqual({
        trasLaLectura: [[A, 'doc-c', rel(W), undefined]],
        alLlegarN1: {conflictos: [`${rel(W)} / ${rel(N1)}`], local: rel(W)},
      });
    } finally {
      mockAttachFromCache = false;
      dueno.restaurar();
    }
  });
});

// ============ R9-864 — una copia más nueva aplicada mientras la escritura espera ============
describe('R9-864 — la edición que espera al dueño, con una copia más nueva del otro aplicada encima mientras espera, no entra a la cola', () => {
  /** El usuario edita `doc-c` (W, encima de N1) con `queueWrite`, o con
   *  `queueWrites` (`lote`); con la sesión de la prueba esperando al dueño,
   *  la edición espera. `sigue` corre ahí. */
  async function conLaEdicionEsperando(
    serie: string,
    o: {adelanto: number; lote: boolean; sinEspera?: boolean},
    sigue: (c: {
      A: string;
      p: Proceso;
      N1: Data;
      W: Data;
      soltar: () => void;
    }) => Promise<void>,
  ) {
    await conLaSesion(serie, o, async c => {
      const W = {value: 'W', updatedAt: ahora};
      c.p.localStore.set('doc-c', W);
      if (o.lote) {
        c.p.engine.queueWrites([{collection: 'test', id: 'doc-c', data: W}]);
      } else {
        c.p.engine.queueWrite('test', 'doc-c', W);
      }
      await settle();
      // CONTROL: la edición espera (o, sin espera, ya está en la cola).
      expect(await enDisco()).toEqual(
        o.sinEspera ? [[c.A, 'doc-c', rel(W), c.N1.updatedAt]] : [],
      );
      await sigue({A: c.A, p: c.p, N1: c.N1, W, soltar: c.soltar});
    });
  }

  /** N3 del otro, 5 min más nueva que la fila W: se aplica por LWW. */
  async function llegaN3(A: string, p: Proceso, N1: Data, W: Data) {
    ahora += 2_000;
    const N3 = {
      value: 'N3',
      updatedAt: Math.max(N1.updatedAt, W.updatedAt) + 300_000,
    };
    escribe(A, 'doc-c', N3);
    await settle();
    // CONTROL: la fila es N3.
    expect(rel(p.localStore.get('doc-c'))).toBe(rel(N3));
    return N3;
  }

  /** Lo que se ve de `doc-c`. */
  const fotoC = async (A: string, p: Proceso) => ({
    conflictos: p.engine
      .__getConflictsForTests()
      .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
    local: rel(p.localStore.get('doc-c')),
    nube: await nubeDe(A, 'doc-c'),
    subidas: subidasDe(A, 'doc-c'),
  });

  describe.each([
    ['relojes en hora', 0],
    ['el reloj del otro 180 s adelantado', 180_000],
  ])('%s', (_nombre, adelanto) => {
    it.each([
      ['una escritura (`queueWrite`)', false],
      ['el lote (`queueWrites`)', true],
    ])(
      '%s: W perdió contra N3 por LWW mientras esperaba; no entra a la cola, la marca de N3 sigue, y nada sube (era local N3, nube W)',
      async (_caso, lote) => {
        await conLaEdicionEsperando(
          `864-${adelanto}-${String(lote)}`,
          {adelanto, lote},
          async ({A, p, N1, W, soltar}) => {
            const N3 = await llegaN3(A, p, N1, W);
            soltar();
            await settle();
            const trasLaLectura = {
              cola: await enDisco(),
              marca: await marcaDe(A, 'doc-c'),
            };
            await servidor(A, p);
            const final = await fotoC(A, p);
            // Y un reinicio no la trae de vuelta.
            p.engine.stop();
            await settle();
            await vuelve(A, p);
            await servidor(A, p);
            expect({
              trasLaLectura,
              final,
              trasReiniciar: await fotoC(A, p),
            }).toEqual({
              trasLaLectura: {cola: [], marca: N3.updatedAt},
              final: {
                conflictos: [],
                local: rel(N3),
                nube: rel(N3),
                subidas: [],
              },
              trasReiniciar: {
                conflictos: [],
                local: rel(N3),
                nube: rel(N3),
                subidas: [],
              },
            });
          },
        );
      },
    );

    it('sin N3, la copia editada (N1) no la saca, aunque su reloj vaya por delante de W (R9-811): W entra con el reloj de N1 y sube', async () => {
      await conLaEdicionEsperando(
        `864-${adelanto}-sin-n3`,
        {adelanto, lote: false},
        async ({A, p, N1, W, soltar}) => {
          soltar();
          await settle();
          const trasLaLectura = await enDisco();
          await servidor(A, p);
          expect({trasLaLectura, final: await fotoC(A, p)}).toEqual({
            trasLaLectura: [[A, 'doc-c', rel(W), N1.updatedAt]],
            final: {
              conflictos: [],
              local: rel(W),
              nube: rel(W),
              subidas: [rel(W)],
            },
          });
        },
      );
    });
  });

  it('es lo que pasa cuando W no espera: en cola, N3 la saca por LWW (R9-126, opción C)', async () => {
    await conLaEdicionEsperando(
      '864-sin-espera',
      {adelanto: 0, lote: false, sinEspera: true},
      async ({A, p, N1, W}) => {
        const N3 = await llegaN3(A, p, N1, W);
        const trasN3 = {
          cola: await enDisco(),
          marca: await marcaDe(A, 'doc-c'),
        };
        await servidor(A, p);
        expect({trasN3, final: await fotoC(A, p)}).toEqual({
          trasN3: {cola: [], marca: N3.updatedAt},
          final: {conflictos: [], local: rel(N3), nube: rel(N3), subidas: []},
        });
      },
    );
  });

  it('N3 a menos de 30 s de W es un conflicto y no se aplica: W entra con el reloj de N1, como antes, y sube', async () => {
    await conLaEdicionEsperando(
      '864-ventana',
      {adelanto: 0, lote: false},
      async ({A, p, N1, W, soltar}) => {
        ahora += 2_000;
        const N3 = {value: 'N3', updatedAt: W.updatedAt + 2_000};
        escribe(A, 'doc-c', N3);
        await settle();
        const trasN3 = await fotoC(A, p);
        soltar();
        await settle();
        const trasLaLectura = await enDisco();
        await servidor(A, p);
        expect({trasN3, trasLaLectura, final: await fotoC(A, p)}).toEqual({
          trasN3: {
            conflictos: [`${rel(W)} / ${rel(N3)}`],
            local: rel(W),
            nube: rel(N3),
            subidas: [],
          },
          trasLaLectura: [[A, 'doc-c', rel(W), N1.updatedAt]],
          final: {
            conflictos: [`${rel(W)} / ${rel(N3)}`],
            local: rel(W),
            nube: rel(W),
            subidas: [rel(W)],
          },
        });
      },
    );
  });

  it('el usuario edita N3 (W2) con la lectura todavía en vuelo: W no entra, W2 entra con el reloj de N3 y sube', async () => {
    await conLaEdicionEsperando(
      '864-w2',
      {adelanto: 0, lote: false},
      async ({A, p, N1, W, soltar}) => {
        const N3 = await llegaN3(A, p, N1, W);
        ahora += 5_000;
        const W2 = {value: 'W2', updatedAt: ahora};
        p.localStore.set('doc-c', W2);
        p.engine.queueWrite('test', 'doc-c', W2);
        await settle();
        soltar();
        await settle();
        const trasLaLectura = await enDisco();
        await servidor(A, p);
        expect({trasLaLectura, final: await fotoC(A, p)}).toEqual({
          trasLaLectura: [[A, 'doc-c', rel(W2), N3.updatedAt]],
          final: {
            conflictos: [],
            local: rel(W2),
            nube: rel(W2),
            subidas: [rel(W2)],
          },
        });
      },
    );
  });

  // Ronda 2 (revS3b, H1) — la intención R9-205 de la edición que no entra
  // quedaba con una escritura anunciada sin entrada (`pending` 1): seguía en
  // disco tras la subida de W2, y el arranque siguiente volvía a encolar W2.
  it.each([
    ['una escritura (`queueWrite`)', false],
    ['el lote (`queueWrites`)', true],
  ])(
    '%s: la intención de W, que no entra, queda asentada; W2 encima de N3 sube UNA vez, también tras reiniciar (subía dos)',
    async (_caso, lote) => {
      await conLaSesion(
        `864-intencion-${String(lote)}`,
        {adelanto: 0},
        async ({A, p, N1, soltar}) => {
          const edita = async (d: Data) => {
            await p.engine.intend('test', 'doc-c');
            p.localStore.set('doc-c', d);
            if (lote) {
              p.engine.queueWrites([
                {collection: 'test', id: 'doc-c', data: d},
              ]);
            } else {
              p.engine.queueWrite('test', 'doc-c', d);
            }
            await settle();
          };
          const W = {value: 'W', updatedAt: ahora};
          await edita(W);
          await llegaN3(A, p, N1, W);
          soltar();
          await settle();
          // CONTROL: W no entró.
          expect(await enDisco()).toEqual([]);
          ahora += 5_000;
          const W2 = {value: 'W2', updatedAt: ahora};
          await edita(W2);
          await servidor(A, p);
          const antes = {
            foto: await fotoC(A, p),
            intencion: await AsyncStorage.getItem('@sync_intents_v1'),
          };
          // Otro proceso, con la tienda de este.
          p.engine.stop();
          await settle();
          ahora += 60_000;
          const p2 = proceso(new Map(p.localStore));
          mockAttachFromCache = true;
          await p2.engine.start(A);
          await settle();
          await servidor(A, p2);
          const una = {
            conflictos: [],
            local: rel(W2),
            nube: rel(W2),
            subidas: [rel(W2)],
          };
          expect({
            antes,
            despues: {
              foto: await fotoC(A, p2),
              intencion: await AsyncStorage.getItem('@sync_intents_v1'),
            },
          }).toEqual({
            antes: {foto: una, intencion: null},
            despues: {foto: una, intencion: null},
          });
        },
      );
    },
  );

  it('dos ediciones del mismo doc esperando, sin N3: la segunda no se toma por perdida; queda una entrada, con el reloj de N1', async () => {
    await conLaEdicionEsperando(
      '864-dos',
      {adelanto: 0, lote: false},
      async ({A, p, N1, soltar}) => {
        ahora += 3_000;
        const W2 = {value: 'W2', updatedAt: ahora};
        p.localStore.set('doc-c', W2);
        p.engine.queueWrite('test', 'doc-c', W2);
        await settle();
        soltar();
        await settle();
        const trasLaLectura = await enDisco();
        await servidor(A, p);
        expect({trasLaLectura, final: await fotoC(A, p)}).toEqual({
          trasLaLectura: [[A, 'doc-c', rel(W2), N1.updatedAt]],
          final: {
            conflictos: [],
            local: rel(W2),
            nube: rel(W2),
            subidas: [rel(W2)],
          },
        });
      },
    );
  });

  it('una edición de una copia PROPIA (sin marca) que espera, y N3 del otro más nueva encima: tampoco entra', async () => {
    await conLaSesion('864-propia', {adelanto: 0}, async ({A, p, soltar}) => {
      const D = {value: 'D', updatedAt: ahora};
      p.localStore.set('doc-d', D);
      p.engine.queueWrite('test', 'doc-d', D);
      await settle();
      expect(await enDisco()).toEqual([]);
      ahora += 2_000;
      const N3 = {value: 'N3', updatedAt: D.updatedAt + 300_000};
      escribe(A, 'doc-d', N3);
      await settle();
      expect(rel(p.localStore.get('doc-d'))).toBe(rel(N3));
      soltar();
      await settle();
      const trasLaLectura = await enDisco();
      await servidor(A, p);
      expect({
        trasLaLectura,
        final: {
          local: rel(p.localStore.get('doc-d')),
          nube: await nubeDe(A, 'doc-d'),
          subidas: subidasDe(A, 'doc-d'),
        },
      }).toEqual({
        trasLaLectura: [],
        final: {local: rel(N3), nube: rel(N3), subidas: []},
      });
    });
  });

  it('un BORRADO que espera, con una copia del otro MÁS VIEJA que la lápida que llega encima: no se aplica (R9-879), la lápida entra y sube, y tras reiniciar la fila sigue borrada (como con la lápida en cola)', async () => {
    await conLaSesion(
      '864-lapida',
      {adelanto: 0},
      async ({A, p, N1, soltar}) => {
        p.localStore.delete('doc-c');
        p.engine.queueDelete('test', 'doc-c', N1);
        await settle();
        expect(await enDisco()).toEqual([]);
        // Escrita antes del borrado (o con el reloj del otro atrasado): la
        // lápida que espera la retiene, como en cola (R9-879; antes revivía
        // la fila hasta reiniciar).
        ahora += 2_000;
        const N3 = {value: 'N3', updatedAt: ahora - 4_000};
        escribe(A, 'doc-c', N3);
        await settle();
        expect(rel(p.localStore.get('doc-c'))).toBeNull();
        soltar();
        await settle();
        const trasLaLectura = (await enDisco()).map(e => e.slice(0, 3));
        await servidor(A, p);
        const nubeFinal = await nubeDe(A, 'doc-c');
        p.engine.stop();
        await settle();
        await vuelve(A, p);
        await servidor(A, p);
        expect({
          trasLaLectura,
          nubeFinal,
          trasReiniciar: await fotoC(A, p),
        }).toEqual({
          trasLaLectura: [[A, 'doc-c', 'borrado@+65000']],
          nubeFinal: 'borrado@+65000',
          trasReiniciar: {
            conflictos: [],
            local: null,
            nube: 'borrado@+65000',
            subidas: ['borrado@+65000'],
          },
        });
      },
    );
  });

  it('tras un stop() las marcas son de otra sesión: una copia de B más nueva que W, aplicada mientras la edición de A espera, no la saca; entra con el reloj de N1 (R9-854)', async () => {
    await conLaEdicionEsperando(
      '864-otra-sesion',
      {adelanto: 0, lote: false},
      async ({A, p, N1, W, soltar}) => {
        const B = A.replace(/-a$/, '-b');
        escribe(B, 'doc-c', {value: 'NB', updatedAt: W.updatedAt + 300_000});
        p.engine.stop();
        await settle();
        await p.engine.start(B);
        await settle();
        meta(B, false);
        await settle();
        // CONTROL: la sesión de B aplicó su copia.
        expect(rel(p.localStore.get('doc-c'))).toBe(
          `NB@+${W.updatedAt + 300_000 - T0}`,
        );
        soltar();
        await settle();
        expect(
          (await enDisco()).filter(e => e[0] === A && e[1] === 'doc-c'),
        ).toEqual([[A, 'doc-c', rel(W), N1.updatedAt]]);
      },
    );
  });

  it('una marca que el arranque lee de disco DESPUÉS de la escritura, de una copia que la sesión no vio, no la saca aunque vaya por delante de W: W entra', async () => {
    const A = 'uid-212-864-disco-a';
    const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
    await cuenta(A, N0);
    // N1 (el otro, 180 s adelantado) se aplicó en un proceso anterior: su
    // marca está en disco, y la fila es N1.
    const N1 = {value: 'N1', updatedAt: T0 + PATCH + 180_000};
    await AsyncStorage.setItem(
      `@sync_marks:${A}`,
      JSON.stringify({theirs: {'test\u0000doc-c': N1.updatedAt}, acked: {}}),
    );
    const p = proceso(new Map([['doc-c', N1]]));
    const dueno = retenerAlDueno();
    try {
      p.engine.queueWrite('test', 'otro', {value: 'X', updatedAt: T0});
      await settle();
      ahora = T0 + PATCH;
      // El arranque empieza (la sesión ya es de A) y el usuario edita antes
      // de que lea las marcas. La caché habla primero: nada sube todavía.
      mockAttachFromCache = true;
      const arranque = p.engine.start(A);
      const W = {value: 'W', updatedAt: ahora};
      p.localStore.set('doc-c', W);
      p.engine.queueWrite('test', 'doc-c', W);
      await arranque;
      await settle();
      // CONTROL: la marca de N1 está en memoria ahora (sale en disco con la
      // escritura siguiente de las marcas), y W espera.
      expect(await enDisco()).toEqual([]);
      dueno.soltar();
      await settle();
      // Entra, sin `over`: la sesión no vio esa copia en la tienda (R9-738).
      expect(await enDisco()).toEqual([[A, 'doc-c', rel(W), undefined]]);
    } finally {
      mockAttachFromCache = false;
      dueno.restaurar();
    }
  });
});
