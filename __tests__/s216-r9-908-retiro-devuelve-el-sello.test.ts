/**
 * R9-908 — un borrado de A espera al dueño y sella su intención con `null`
 * (R9-880). Una edición de la galería del mismo doc se une (el join le quita
 * ese sello: una edición no hereda el `null` de un borrado, R9-895) y después
 * se retira porque no escribió nada (R9-899, `IntentLog.withdraw`). El retiro
 * no devolvía el sello: arranca B sin el doc, `keepFor` saca la intención sin
 * sello, el proceso muere antes de la cola y, al volver A, el borrado se
 * pierde (nube N2). Ahora el retiro devuelve el sello que quitó su join.
 *
 * El caso lo midió d2c en la sesión 215 (sonda D2C-NULO). El arnés
 * (Firestore, el disco que muere, `conElRescateEsperando`) es una copia del
 * de `s213-r9-880-escritura-diferida-sella` (sin tocar ese archivo), contra
 * el motor real.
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
import {
  INTENTS_STORAGE_KEY,
  IntentLog,
  type WriteIntent,
} from '../src/lib/sync/intents';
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
/** Cuántas veces enganchó un listener de la colección de `uid`. */
const enganches = (uid: string) => cbs.get(`users/${uid}/test`)?.length ?? 0;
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
/** Lo que la cola de disco tiene de `doc-c`: cuenta, copia y `over`. */
const docEnDisco = async () =>
  (await colaEnDisco())
    .filter(e => e.id === 'doc-c')
    .map(e => [e.uid, rel(e.data as Data), e.over]);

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

const store = AsyncStorage as unknown as {
  multiSet: jest.Mock;
  setItem: jest.Mock;
  removeItem: jest.Mock;
  multiRemove: jest.Mock;
};
/** El proceso, visto desde el disco: tras `muere()` ninguna escritura de
 *  AsyncStorage llega (la tienda del adaptador es el lado «SQLite»: lo
 *  escrito ahí queda). Como `makeProcess` de `s207-r9-205-intencion-motor`. */
function elDisco() {
  const real = {
    multiSet: store.multiSet.getMockImplementation()!,
    setItem: store.setItem.getMockImplementation()!,
    removeItem: store.removeItem.getMockImplementation()!,
    multiRemove: store.multiRemove.getMockImplementation()!,
  };
  const claves = Object.keys(real) as Array<keyof typeof real>;
  return {
    muere: () => {
      for (const k of claves) {
        store[k].mockImplementation(() => Promise.resolve(null));
      }
    },
    revive: () => {
      for (const k of claves) {
        store[k].mockImplementation(real[k] as (...a: unknown[]) => unknown);
      }
    },
  };
}

/**
 * p1 baja N2 (la copia del otro; con `adelanto`, su reloj va adelantado) y
 * la aplica. Sin red, el usuario la edita (E, 5 s después por el reloj de
 * este aparato) o la borra: la intención llega al disco, la fila se escribe
 * y el proceso muere antes de la cola (R9-205). Al reiniciar, una escritura
 * sin sesión de OTRO doc espera la lectura del dueño, retenida: la entrada
 * rescatada de `doc-c` espera detrás (la rama diferida de `enqueue`).
 * `sigue` corre ahí, con el arranque de la cuenta lanzado y sin esperar.
 * `otroDoc`: el proceso muere con una segunda edición, de `doc-d`, igual.
 * `plazos`: los temporizadores de ese arranque son falsos (los plazos de
 * sus lecturas se adelantan a mano).
 * `sinFila`: el proceso muere tras la intención, ANTES de la fila: al
 * reiniciar la intención se asienta sola (la fila tiene el reloj de
 * antes) y no hay entrada que rescatar: nada espera detrás del dueño.
 * `enganches2()`: cuántas veces enganchó OTRA colección (`test2`), que
 * el proceso nuevo registra también.
 */
async function conElRescateEsperando(
  serie: string,
  o: {
    adelanto: number;
    borra?: boolean;
    otroDoc?: boolean;
    plazos?: boolean;
    sinFila?: boolean;
  },
  sigue: (c: {
    uid: string;
    p2: Proceso;
    N2: Data;
    E: Data;
    arranque: Promise<void>;
    antes: number;
    enganches2: () => number;
    soltar: () => void;
  }) => Promise<void>,
) {
  const uid = `uid-853-${serie}`;
  const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};
  await cuenta(uid, N0);
  const p1 = proceso(new Map([['doc-c', N0]]));
  await p1.engine.start(uid);
  await settle();
  ahora = T0 + PATCH;
  const N2 = {value: 'N2', updatedAt: ahora + o.adelanto};
  write(uid, N2);
  await settle();
  // CONTROL: N2 bajó y se aplicó (es la copia que el usuario edita).
  expect(rel(p1.localStore.get('doc-c'))).toBe(rel(N2));
  red(false);
  await settle();
  ahora += 5_000;
  const E = {value: 'E', updatedAt: ahora};
  const disco = elDisco();
  await p1.engine.intend('test', 'doc-c', o.borra === true);
  if (!o.sinFila) {
    if (o.borra) p1.localStore.delete('doc-c');
    else p1.localStore.set('doc-c', E);
  }
  const F = {value: 'F', updatedAt: ahora};
  if (o.otroDoc) {
    await p1.engine.intend('test', 'doc-d');
    p1.localStore.set('doc-d', F);
  }
  disco.muere();
  if (!o.sinFila) {
    if (o.borra) p1.engine.queueDelete('test', 'doc-c', N2);
    else p1.engine.queueWrite('test', 'doc-c', E);
  }
  if (o.otroDoc) p1.engine.queueWrite('test', 'doc-d', F);
  await settle();
  p1.engine.stop();
  await settle();
  disco.revive();
  // CONTROL: la cola no llegó al disco; la intención sí.
  expect(await docEnDisco()).toEqual([]);
  expect(await AsyncStorage.getItem(INTENTS_STORAGE_KEY)).not.toBeNull();

  ahora += 60_000;
  const p2 = proceso(new Map(p1.localStore));
  p2.engine.register(makeAdapter({collection: 'test2'}).adapter);
  const enganches2 = () =>
    mockCollections.get(`users/${uid}/test2`)?.onSnapshot.mock.calls.length ??
    0;
  const dueno = retenerAlDueno();
  try {
    p2.engine.queueWrite('test', 'otro', {value: 'X', updatedAt: ahora});
    await settle();
    const antes = enganches(uid);
    // Un arranque en frío: la caché del SDK entrega N2 otra vez.
    mockAttachFromCache = true;
    if (o.plazos) {
      jest.useFakeTimers({
        doNotFake: ['Date', 'setImmediate', 'nextTick', 'queueMicrotask'],
      });
    }
    const arranque = p2.engine.start(uid);
    await settle();
    await sigue({
      uid,
      p2,
      N2,
      E,
      arranque,
      antes,
      enganches2,
      soltar: dueno.soltar,
    });
  } finally {
    jest.useRealTimers();
    mockAttachFromCache = false;
    dueno.restaurar();
  }
}

/** El servidor habla, sin nada nuevo del otro: lo que hay en cola sube. */
async function servidor(uid: string, p: Proceso) {
  mockAttachFromCache = false;
  ahora += 900;
  meta(uid, false);
  for (let i = 0; i < 3; i++) {
    await settle();
    await p.engine.__flushForTests();
  }
  await settle();
}

/** Las intenciones en disco: cuenta, doc, borrado pedido, reloj (de `T0`) y,
 *  si un arranque ya rescató su entrada, el reloj de esa fila (`rescued`);
 *  `'otra'` si después el arranque de otra cuenta la conservó (`kept`). */
const intencionesEnDisco = async () =>
  (
    JSON.parse(
      (await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]',
    ) as Array<{
      uid: string;
      id: string;
      deleted: boolean;
      at: number;
      rescued?: number | null;
      kept?: boolean;
    }>
  ).map(i => [
    i.uid,
    i.id,
    i.deleted,
    i.at - T0,
    ...(i.rescued === undefined
      ? []
      : [i.rescued === null ? null : i.rescued - T0]),
    ...(i.kept === true ? ['otra'] : []),
  ]);

const N0 = {value: 'N0', updatedAt: T0 - 10 * 60_000};

/** Una cuenta con su cursor y SIN `doc-c` en la nube: otro doc la llena. */
async function cuentaSinDoc(uid: string) {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(
    cursorStorageKey('test', uid),
    String(N0.updatedAt),
  );
  coll(uid).__fire([
    {
      type: 'modified',
      doc: {id: 'semilla', exists: true, data: () => ({...N0, value: 's'})},
    },
  ]);
}
/**
 * El borrado de A espera al dueño (el rescate retiene la cadena) y sella con
 * `null`. Después, con `retira`, una edición de la galería del doc se une y
 * se retira (sin fila: no escribe nada). Arranca B sin el doc; el disco
 * muere antes de que la cola de A tenga la entrada; vuelve A.
 */
async function borraYLaGaleriaSeRetira(serie: string, retira: boolean) {
  let salida: Record<string, unknown> = {};
  await conElRescateEsperando(
    serie,
    {adelanto: 0},
    async ({uid, p2, arranque, soltar}) => {
      const B = `${uid}-b`;
      const doc = 'doc-c';
      ahora += 1_000;
      await p2.engine.intend('test', doc, true);
      const fila = p2.localStore.get(doc);
      p2.localStore.delete(doc);
      p2.engine.queueDelete('test', doc, fila);
      await settle();
      const trasBorrar = (await intencionesEnDisco()).filter(i => i[1] === doc);
      let unida: unknown[] = [];
      if (retira) {
        const own = p2.engine.intendOrWithdraw('test', doc);
        await own.turn;
        await settle();
        unida = (await intencionesEnDisco()).filter(i => i[1] === doc);
        own.withdraw();
        await settle();
      }
      const trasRetirar = (await intencionesEnDisco()).filter(
        i => i[1] === doc,
      );
      p2.engine.stop();
      await settle();
      await cuentaSinDoc(B);
      const arranqueB = p2.engine.start(B);
      await settle();
      const conB = (await intencionesEnDisco()).filter(i => i[1] === doc);
      const disco = elDisco();
      disco.muere();
      soltar();
      await arranque;
      await arranqueB;
      await settle();
      p2.engine.stop();
      await settle();
      disco.revive();
      const filaAlMorir = rel(p2.localStore.get(doc));
      ahora += 60_000;
      const p3 = proceso(new Map(p2.localStore));
      mockAttachFromCache = true;
      await p3.engine.start(uid);
      await settle();
      await servidor(uid, p3);
      const nubeDoc = await coll(uid).doc(doc).get();
      salida = {
        trasBorrar,
        unida,
        trasRetirar,
        conB,
        filaAlMorir,
        nube: nubeDoc.exists ? rel(nubeDoc.data() as Data) : null,
        subidasDeA: mockDocSets
          .filter(s => s.path === `users/${uid}/test` && s.id === doc)
          .map(s => rel(s.data as Data)),
        intencion: (await intencionesEnDisco()).filter(i => i[0] === uid),
        uid,
      };
    },
  );
  return salida;
}

describe('R9-908 — la edición de la galería que se une a un borrado sellado y se retira le devuelve el sello: B no saca la intención y el borrado sube al volver A', () => {
  it('control: sin la galería, el borrado sellado sube', async () => {
    const r = await borraYLaGaleriaSeRetira('s216-908-nada', false);
    const uid = r.uid as string;
    expect(r).toEqual({
      trasBorrar: [[uid, 'doc-c', true, 126000, null]],
      unida: [],
      trasRetirar: [[uid, 'doc-c', true, 126000, null]],
      conB: [[uid, 'doc-c', true, 126000, null, 'otra']],
      filaAlMorir: null,
      nube: 'borrado@+126000',
      subidasDeA: ['borrado@+126000'],
      intencion: [],
      uid,
    });
  });

  it('el caso: la galería se une (quita el sello) y se retira (lo devuelve); B la conserva y el borrado sube', async () => {
    const r = await borraYLaGaleriaSeRetira('s216-908-retirada', true);
    const uid = r.uid as string;
    expect(r).toEqual({
      trasBorrar: [[uid, 'doc-c', true, 126000, null]],
      // El join de una edición no hereda el `null` de un borrado (R9-895).
      unida: [[uid, 'doc-c', true, 126000]],
      // Antes de R9-908: sin sello (B la sacaba, nube N2).
      trasRetirar: [[uid, 'doc-c', true, 126000, null]],
      conB: [[uid, 'doc-c', true, 126000, null, 'otra']],
      filaAlMorir: null,
      nube: 'borrado@+126000',
      subidasDeA: ['borrado@+126000'],
      intencion: [],
      uid,
    });
  });
});

describe('R9-908 — `IntentLog.withdraw` devuelve el sello que quitó su join', () => {
  const doc = {uid: 'a', collection: 'test', id: 'doc'};
  const enDisco = async () =>
    JSON.parse(
      (await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]',
    ) as Array<Record<string, unknown>>;
  /** Un borrado sellado con `null` y una edición unida: lo que `add` le dio
   *  a cada uno. */
  async function borradoSelladoYEdicionUnida() {
    await AsyncStorage.removeItem(INTENTS_STORAGE_KEY);
    const log = new IntentLog();
    let borrado: WriteIntent | undefined;
    await log.add({...doc, deleted: true, before: 100, at: 150}, a => {
      borrado = a;
    });
    await log.rescue(borrado!, null);
    let edicion: WriteIntent | undefined;
    await log.add({...doc, deleted: false, before: 100, at: 160}, a => {
      edicion = a;
    });
    return {log, borrado: borrado!, edicion: edicion!};
  }
  const ahoraEs = (log: IntentLog) => {
    const i = log.get(doc.uid, doc.collection, doc.id);
    return i ? {pending: i.pending, rescued: i.rescued} : null;
  };

  it('vuelve en memoria y en disco; `pending` baja una', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    const unida = ahoraEs(log);
    log.withdraw(edicion);
    await settle();
    expect({
      unida,
      retirada: ahoraEs(log),
      disco: (await enDisco()).map(i => i.rescued),
    }).toEqual({
      unida: {pending: 2, rescued: undefined},
      retirada: {pending: 1, rescued: null},
      disco: [null],
    });
  });

  it('una copia aplicada entre el join y el retiro: vuelve con el reloj de la copia, como lo habría movido `rebase`', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    await log.rebase(log.get(doc.uid, doc.collection, doc.id)!, 300);
    log.withdraw(edicion);
    await settle();
    expect(ahoraEs(log)).toEqual({pending: 1, rescued: 300});
  });

  it('no vuelve si otra edición se unió después: la intención ya es la de esa escritura', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    await log.add({...doc, deleted: false, before: 100, at: 170});
    log.withdraw(edicion);
    await settle();
    expect(ahoraEs(log)).toEqual({pending: 2, rescued: undefined});
  });

  it('no pisa un sello puesto después (`rescue` de otra escritura)', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    await log.rescue(log.get(doc.uid, doc.collection, doc.id)!, 500);
    log.withdraw(edicion);
    await settle();
    expect(ahoraEs(log)).toEqual({pending: 1, rescued: 500});
  });

  it('no vuelve si el borrado ya entró en la cola antes del retiro (`pending` 0): la cola lo tiene, como sin la edición', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    log.noteQueued(doc.uid, doc.collection, doc.id);
    log.withdraw(edicion);
    await settle();
    expect(ahoraEs(log)).toEqual({pending: 0, rescued: undefined});
  });

  it('no revive una intención que el arranque de otra cuenta sacó (`keepFor`)', async () => {
    const {log, edicion} = await borradoSelladoYEdicionUnida();
    await log.keepFor('b');
    log.withdraw(edicion);
    await settle();
    expect({memoria: ahoraEs(log), disco: await enDisco()}).toEqual({
      memoria: null,
      disco: [],
    });
  });

  it('un sello con reloj no se quita al unirse una edición: el retiro lo deja como está', async () => {
    await AsyncStorage.removeItem(INTENTS_STORAGE_KEY);
    const log = new IntentLog();
    let primera: WriteIntent | undefined;
    await log.add({...doc, deleted: false, before: 100, at: 150}, a => {
      primera = a;
    });
    await log.rescue(primera!, 150);
    let edicion: WriteIntent | undefined;
    await log.add({...doc, deleted: false, before: 100, at: 160}, a => {
      edicion = a;
    });
    log.withdraw(edicion!);
    await settle();
    expect(ahoraEs(log)).toEqual({pending: 1, rescued: 150});
  });
});
