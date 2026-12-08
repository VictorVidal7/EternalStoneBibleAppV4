/**
 * R9-855 — dos mutaciones de sync que vivían con las 24 suites verdes (revS,
 * S210). Una prueba por mutación, contra el motor real: cae con la mutación
 * aplicada, por lo que la mutación rompe.
 *
 * - Q5 (`intents.ts`, `IntentLog.add`): la intención unida toma el `at` de
 *   la PRIMERA, y no el del borrado que se le une. La lápida rescatada sale
 *   con el reloj de antes de la edición, y cualquier copia de la nube
 *   posterior a ese reloj (la propia edición, si llegó a subir) le gana: la
 *   fila que el usuario borró vuelve.
 * - K3 (`SyncEngine.ts`, `queueFor`): la edición borra la marca de la copia
 *   del otro (R9-663) de la memoria, pero sin `marksDirty`: el borrado no
 *   llega al disco con la entrada de esa edición. Si la entrada deja la cola
 *   (o no se puede leer) sin que nada más escriba las marcas, el arranque
 *   siguiente toma la marca vieja, y una edición que no movió el reloj pasa
 *   por «la copia del otro»: la escritura siguiente del otro a menos de 30 s
 *   la pisa por LWW, sin preguntar.
 *
 * R3: lo lleva d3 (`R9-853`). Aquí toda escritura se hace en sesión y con
 * nada esperando al dueño.
 *
 * «El proceso muere»: desde ese punto ninguna escritura de AsyncStorage
 * llega (`makeProcess`), después `stop()`, un motor NUEVO y `start()`. La
 * tienda del adaptador de prueba es el lado SQLite: lo escrito ahí queda.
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
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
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

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await flush();
};
/** R9-179 — un push llega un macrotask después de su eco: deja que el flush
 *  en curso termine los suyos. */
const drain = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await flush();
};

const store = AsyncStorage as unknown as {
  multiSet: jest.Mock;
  setItem: jest.Mock;
  removeItem: jest.Mock;
  multiRemove: jest.Mock;
};

/** El proceso, hasta donde el disco puede saberlo: tras `dies()` ninguna
 *  escritura de AsyncStorage llega. */
function makeProcess() {
  const real = {
    multiSet: store.multiSet.getMockImplementation()!,
    setItem: store.setItem.getMockImplementation()!,
    removeItem: store.removeItem.getMockImplementation()!,
    multiRemove: store.multiRemove.getMockImplementation()!,
  };
  const state = {dead: false};
  for (const k of Object.keys(real) as Array<keyof typeof real>) {
    store[k].mockImplementation((...args: unknown[]) =>
      state.dead
        ? Promise.resolve(null)
        : (real[k] as (...a: unknown[]) => unknown)(...args),
    );
  }
  return {
    dies: () => {
      state.dead = true;
    },
    restarts: () => {
      state.dead = false;
      for (const k of Object.keys(real) as Array<keyof typeof real>) {
        store[k].mockImplementation(real[k] as (...a: unknown[]) => unknown);
      }
    },
  };
}

/** El multiSet de la cola queda retenido hasta `soltar()`: la intención de
 *  una escritura ya encolada sigue en disco, y la siguiente se le une. */
function colaLenta() {
  const base = store.multiSet.getMockImplementation()!;
  let soltar: () => void = () => undefined;
  const retenida = new Promise<void>(r => {
    soltar = r;
  });
  const estado = {retener: true};
  store.multiSet.mockImplementation(
    async (pairs: unknown, ...rest: unknown[]) => {
      const esCola =
        Array.isArray(pairs) &&
        pairs.some(p => Array.isArray(p) && p[0] === '@sync_queue_v1');
      if (estado.retener && esCola) await retenida;
      return (base as (...a: unknown[]) => unknown)(pairs, ...rest);
    },
  );
  return {
    soltar: () => {
      estado.retener = false;
      soltar();
    },
  };
}

type Data = {value?: string; updatedAt: number; deleted?: boolean};

// Reloj fijo: los sellos son lo que decide (LWW compara `updatedAt`, y la
// intención toma su `at` de `Date.now()`).
const T0 = 1796264857794;
let ahora = T0;
let nowSpy: jest.SpyInstance;
let infoSpy: jest.SpyInstance;

beforeEach(() => {
  ahora = T0;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => ahora);
  infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});
});
afterEach(() => {
  nowSpy.mockRestore();
  infoSpy.mockRestore();
});

/** Una copia, con su reloj relativo a `T0` (en ms). */
const rel = (d?: unknown): string | null => {
  const x = d as Data | null | undefined;
  return x
    ? `${x.deleted ? 'lapida' : String(x.value)}@${x.updatedAt - T0}`
    : null;
};

/** Una escritura del otro aparato en la nube: el listener, si hay uno, la
 *  entrega; si no, la trae el primer snapshot del siguiente. */
function escribeElOtro(uid: string, id: string, data: Data): void {
  const path = `users/${uid}/test`;
  mockFirestoreFn().collection(path);
  (
    mockCollections.get(path) as MockCollRef & {
      __fire: (c: unknown[]) => void;
    }
  ).__fire([{type: 'modified', doc: {id, exists: true, data: () => data}}]);
}

async function nubeDe(uid: string): Promise<string | null> {
  const snap = await mockCollections.get(`users/${uid}/test`)!.doc('doc').get();
  return snap.exists ? rel(snap.data()) : null;
}

async function conRed(engine: SyncEngine): Promise<void> {
  engine.__setOnlineForTests(true);
  await settle();
  await engine.__flushForTests();
  await drain();
  await settle();
}

const intencionesEnDisco = async () =>
  (
    JSON.parse(
      (await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]',
    ) as Array<{deleted: boolean; before?: number | null; at: number}>
  ).map(i => ({
    borrar: i.deleted,
    antes: typeof i.before === 'number' ? i.before - T0 : i.before,
    at: i.at - T0,
  }));

const colaEnDisco = async () =>
  (
    JSON.parse(
      (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
    ) as Array<{
      data: Data;
    }>
  ).map(q => rel(q.data));

/** La cuenta con la colección sincronizada hasta una hora antes de `T0`, y
 *  dueña de la tienda local. */
async function cuenta(uid: string): Promise<void> {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(
    cursorStorageKey('test', uid),
    String(T0 - 60 * 60_000),
  );
  await AsyncStorage.setItem('@local_store_owner_uid', uid);
}

// ============ Q5 — el reloj de la intención unida ============
describe('R9-855 (Q5) — un borrado que se une a la intención de una edición: la lápida rescatada lleva el reloj del BORRADO', () => {
  // t1: la intención de la edición. X: la fila editada, un segundo después.
  // t2: el borrado, un minuto después, se une a esa intención (la cola de X
  // no llegó al disco). El proceso muere antes de la cola del borrado.
  const T1 = 0;
  const X_AT = 1000;
  const N_AT = 30_000;
  const T2 = 60_000;

  it.each([
    ['la edición X llegó a la nube antes del borrado', 'x-subio', `X@${X_AT}`],
    [
      'el otro aparato escribió N entre la edición y el borrado',
      'otro-escribe',
      `N@${N_AT}`,
    ],
  ] as const)(
    '%s: esa copia no revive la fila borrada, y la lápida sube',
    async (_titulo, caso, enLaNube) => {
      const uid = `uid-855-q5-${caso}`;
      await cuenta(uid);
      const f = makeAdapter({getMaterialFields: () => ['value']});
      const engine = new SyncEngine();
      engine.register(f.adapter);
      ahora = T0 - 10 * 60_000;
      await engine.start(uid);
      // La nube tiene otro doc: el primer snapshot del servidor llega (una
      // escritura en cola lo espera, R9-198).
      escribeElOtro(uid, 'semilla', {
        value: 's',
        updatedAt: T0 - 59 * 60_000,
      });
      await settle();
      const L1 = {value: 'L1', updatedAt: ahora};
      f.localStore.set('doc', L1 as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc', L1);
      await settle();
      await conRed(engine);
      const nubeAlEmpezar = await nubeDe(uid);
      if (caso !== 'x-subio') engine.__setOnlineForTests(false);

      const proc = makeProcess();
      const cola = colaLenta();
      // t1 — la edición: su intención, la fila, la cola (que no llega al
      // disco: la intención sigue ahí).
      ahora = T0 + T1;
      await engine.intend('test', 'doc');
      const primera = await intencionesEnDisco();
      ahora = T0 + X_AT;
      const X = {value: 'X', updatedAt: ahora};
      f.localStore.set('doc', X as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc', X);
      await settle();
      await drain();
      await settle();
      engine.__setOnlineForTests(false);
      // t2 — el borrado: su intención se une a la de la edición; la fila se
      // va; el proceso muere antes de que la cola llegue al disco.
      ahora = T0 + T2;
      await engine.intend('test', 'doc', true);
      const unida = await intencionesEnDisco();
      f.localStore.delete('doc');
      proc.dies();
      engine.queueDelete('test', 'doc', X);
      // Lo que el llamador encoló (en memoria, se pierde con el proceso).
      const lapidaDelLlamador = engine
        .__getQueueForTests()
        .map(q => rel(q.data));
      cola.soltar();
      await settle();
      engine.stop();
      await settle();
      proc.restarts();
      if (caso === 'otro-escribe') {
        escribeElOtro(uid, 'doc', {value: 'N', updatedAt: T0 + N_AT});
      }
      const alMorir = {
        cola: await colaEnDisco(),
        intencion: await intencionesEnDisco(),
        local: rel(f.localStore.get('doc')),
        nube: await nubeDe(uid),
      };

      // El arranque siguiente, dos minutos después de la edición.
      const antes = mockDocSets.length;
      ahora = T0 + 120_000;
      const otro = new SyncEngine();
      otro.register(f.adapter);
      await otro.start(uid);
      await settle();
      await conRed(otro);

      // Con el `at` de la primera intención en la unida (Q5), la lápida
      // rescatada sale con el reloj t1, anterior al de la copia de la nube:
      // esa copia baja por LWW, la fila borrada vuelve, la lápida deja la
      // cola y nada sube.
      expect({
        nubeAlEmpezar,
        primera,
        unida,
        lapidaDelLlamador,
        alMorir,
        local: rel(f.localStore.get('doc')),
        nube: await nubeDe(uid),
        subidas: mockDocSets
          .slice(antes)
          .filter(s => s.id === 'doc')
          .map(s => rel(s.data)),
        cola: otro.__getQueueForTests().map(q => rel(q.data)),
        intencion: await intencionesEnDisco(),
      }).toEqual({
        nubeAlEmpezar: `L1@${-10 * 60_000}`, // CONTROL: L1 subió
        // CONTROL: la primera es una edición, sobre L1, hecha en t1.
        primera: [{borrar: false, antes: -10 * 60_000, at: T1}],
        // La unida: el borrado pedido, la copia de antes de las dos (L1), y
        // el reloj del BORRADO.
        unida: [{borrar: true, antes: -10 * 60_000, at: T2}],
        // CONTROL: la lápida que el llamador vivo encola lleva ese reloj.
        lapidaDelLlamador: [`lapida@${T2}`],
        alMorir: {
          cola: [], // CONTROL: ni X ni la lápida llegaron a la cola en disco
          intencion: [{borrar: true, antes: -10 * 60_000, at: T2}],
          local: null,
          // CONTROL: la nube tiene una copia posterior a t1 y anterior a t2.
          nube: enLaNube,
        },
        local: null,
        nube: `lapida@${T2}`,
        subidas: [`lapida@${T2}`],
        cola: [],
        intencion: [],
      });
      otro.stop();
      await settle();
    },
  );
});

// ============ K3 — el borrado de la marca llega al disco ============
describe('R9-855 (K3) — la edición que borra la marca de la copia del otro la borra también del DISCO', () => {
  // La marca («esta copia local es del otro», R9-663) sale de la memoria con
  // la edición hecha aquí, y del disco en la misma escritura que la entrada
  // de esa edición (`persistQueue`). Si se queda en disco (K3), casi siempre
  // algo lo tapa: mientras la entrada sigue en la cola, `loadMarks` no toma
  // la marca; y el ack de la entrada escribe las marcas otra vez. En estos
  // caminos nada lo tapa, y la edición no movió el reloj (la marca solo
  // decide si la fila lleva SU reloj): el arranque siguiente toma la marca
  // vieja y la edición pasa por «la copia del otro».

  /** Las marcas «del otro» que hay en disco, con su reloj relativo a `T0`. */
  const marcasEnDisco = async (uid: string): Promise<string[]> => {
    const raw = await AsyncStorage.getItem(`@sync_marks:${uid}`);
    const theirs = (
      raw ? (JSON.parse(raw) as {theirs?: Record<string, number>}) : {}
    ).theirs;
    return Object.entries(theirs ?? {}).map(
      ([k, v]) => `${k.split('\u0000')[1]}@${v - T0}`,
    );
  };
  /** Cada conflicto pendiente: «lo mío» / «lo suyo». */
  const conflictos = (engine: SyncEngine) =>
    engine
      .__getConflictsForTests()
      .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`);

  /** El otro aparato escribe N (reloj `T0`), y este la baja y la aplica: la
   *  copia local es del otro, y su marca está en disco. */
  async function bajaN(uid: string) {
    await cuenta(uid);
    const f = makeAdapter({getMaterialFields: () => ['value']});
    const engine = new SyncEngine();
    engine.register(f.adapter);
    ahora = T0 - 60_000;
    await engine.start(uid);
    await settle();
    ahora = T0;
    escribeElOtro(uid, 'doc', {value: 'N', updatedAt: T0});
    await settle();
    const trasN = {
      local: rel(f.localStore.get('doc')),
      marcas: await marcasEnDisco(uid),
    };
    return {f, engine, trasN};
  }

  /** Sin red, el usuario edita AQUÍ la copia del otro, sin mover el reloj:
   *  la entrada queda en la cola de disco. */
  async function editaSinRed(
    uid: string,
    f: ReturnType<typeof makeAdapter>,
    engine: SyncEngine,
  ) {
    engine.__setOnlineForTests(false);
    ahora = T0 + 2000;
    const L = {value: 'L', updatedAt: T0};
    f.localStore.set('doc', L as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L);
    await settle();
    return {marcas: await marcasEnDisco(uid), cola: await colaEnDisco()};
  }

  it('la edición sube con su doc en conflicto (ese ack no escribe las marcas); tras un reinicio, el otro escribe a menos de 30 s: es conflicto, con lo mío', async () => {
    const uid = 'uid-855-k3-conflicto';
    const {f, engine, trasN} = await bajaN(uid);
    const trasEditar = await editaSinRed(uid, f, engine);
    // El otro escribe N2 a 5 s de la edición: conflicto, con lo mío.
    escribeElOtro(uid, 'doc', {value: 'N2', updatedAt: T0 + 5000});
    await settle();
    const conflictoAntes = conflictos(engine);
    // Vuelve la red y la edición sube, con su doc en conflicto: el ack anota
    // su reloj en los sellos propios (R9-193), no en las marcas, y la cola
    // va al disco sin ellas.
    await conRed(engine);
    const trasSubir = {
      cola: await colaEnDisco(),
      nube: await nubeDe(uid),
      marcas: await marcasEnDisco(uid),
    };
    engine.stop();
    await settle();

    // Otro proceso; el otro aparato escribe N3, a 9 s de la edición.
    ahora = T0 + 20_000;
    const otro = new SyncEngine();
    otro.register(f.adapter);
    await otro.start(uid);
    await settle();
    escribeElOtro(uid, 'doc', {value: 'N3', updatedAt: T0 + 9000});
    await settle();

    // Con la marca de N todavía en disco (K3): este arranque la toma, L (el
    // mismo reloj) pasa por la copia del otro, y N3 entra por LWW encima de
    // la edición, sin conflicto.
    expect({
      trasN,
      trasEditar,
      conflictoAntes,
      trasSubir,
      conflictos: conflictos(otro),
      local: rel(f.localStore.get('doc')),
    }).toEqual({
      // CONTROL: N se aplicó, y su marca llegó al disco.
      trasN: {local: 'N@0', marcas: ['doc@0']},
      // La marca sale del disco en la escritura que lleva la entrada.
      trasEditar: {marcas: [], cola: ['L@0']},
      conflictoAntes: ['L@0 / N2@5000'], // CONTROL
      // CONTROL: la entrada dejó la cola porque subió. Un conflicto no frena
      // el push (R9-161, R9-810), y L queda en la nube encima de N2; por eso
      // el arranque siguiente ya no trae el conflicto L/N2 (R9-252,
      // aceptado). Este caso descansa en las dos cosas; los otros, no.
      trasSubir: {cola: [], nube: 'L@0', marcas: []},
      conflictos: ['L@0 / N3@9000'],
      local: 'L@0',
    });
    otro.stop();
    await settle();
  });

  it('la cola no se puede leer al arrancar (la entrada de la edición no está en memoria); el otro escribe a menos de 30 s: es conflicto, con lo mío', async () => {
    const uid = 'uid-855-k3-cola-ilegible';
    const {f, engine, trasN} = await bajaN(uid);
    const trasEditar = await editaSinRed(uid, f, engine);
    engine.stop();
    await settle();

    // Otro proceso, sin red: la lectura de la cola falla, y la de nuevo
    // también (R9-212). Las marcas se leen con la cola de memoria vacía:
    // nada dice ahí que el doc tiene una edición de este aparato esperando.
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    let fallidas = 0;
    getItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === '@sync_queue_v1') {
        fallidas += 1;
        throw new Error('ilegible');
      }
      return realGet(k, ...rest);
    });
    const otro = new SyncEngine();
    let colaAlArrancar: Array<string | null>;
    try {
      ahora = T0 + 20_000;
      otro.register(f.adapter);
      await otro.start(uid);
      otro.__setOnlineForTests(false);
      await settle();
      colaAlArrancar = otro.__getQueueForTests().map(q => rel(q.data));
      // El otro aparato escribe N2, a 5 s de la edición.
      escribeElOtro(uid, 'doc', {value: 'N2', updatedAt: T0 + 5000});
      await settle();
    } finally {
      getItemMock.mockImplementation(realGet);
    }

    // Con la marca de N todavía en disco (K3): este arranque la toma, L (el
    // mismo reloj) pasa por la copia del otro, y N2 entra por LWW encima de
    // la edición, sin conflicto; la entrada de L, cuando la cola se lea, es
    // más vieja que esa copia y no sube.
    expect({
      trasN,
      trasEditar,
      colaSinLeer: fallidas >= 2 && colaAlArrancar.length === 0,
      conflictos: conflictos(otro),
      local: rel(f.localStore.get('doc')),
    }).toEqual({
      // CONTROL: N se aplicó, y su marca llegó al disco.
      trasN: {local: 'N@0', marcas: ['doc@0']},
      // La marca sale del disco en la escritura que lleva la entrada.
      trasEditar: {marcas: [], cola: ['L@0']},
      colaSinLeer: true, // CONTROL
      conflictos: ['L@0 / N2@5000'],
      local: 'L@0',
    });
    otro.stop();
    await settle();
  });

  // revS2 (S211) — en los dos casos de arriba la sesión que edita VIO la
  // marca (aplicó N): la entrada lleva `over` (R9-810). Con `marksDirty`
  // solo cuando hay `over`, los dos quedaban verdes. Aquí la marca se lee
  // del disco y la edición llega antes del primer snapshot: ninguna entrega
  // de esta sesión la vio, y la entrada va sin `over`.
  it('la marca leída del disco y no vista (edición en un proceso nuevo, antes del primer snapshot): también sale del disco con la entrada; tras otro arranque con la cola ilegible, el otro escribe a menos de 30 s: es conflicto, con lo mío', async () => {
    const uid = 'uid-855-k3-no-vista';
    const {f, engine, trasN} = await bajaN(uid);
    engine.stop();
    await settle();

    // Proceso 2: lee la marca del disco, y el usuario edita antes de que el
    // listener entregue nada.
    ahora = T0 + 1000;
    const dos = new SyncEngine();
    dos.register(f.adapter);
    const entregadas = mockDelivered.length;
    await dos.start(uid);
    const entregasAntesDeEditar = mockDelivered.length - entregadas;
    const trasEditar = await editaSinRed(uid, f, dos);
    const enCola = dos
      .__getQueueForTests()
      .map(q => ({copia: rel(q.data), over: q.over ?? null}));
    // El proceso 2 muere: su `stop()` ya no escribe nada.
    const proc = makeProcess();
    proc.dies();
    dos.stop();
    await settle();
    proc.restarts();
    const trasMorir = await marcasEnDisco(uid);

    // Proceso 3, sin red: la cola no se puede leer (como el caso anterior).
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    let fallidas = 0;
    getItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === '@sync_queue_v1') {
        fallidas += 1;
        throw new Error('ilegible');
      }
      return realGet(k, ...rest);
    });
    const tres = new SyncEngine();
    let colaAlArrancar: Array<string | null>;
    try {
      ahora = T0 + 20_000;
      tres.register(f.adapter);
      await tres.start(uid);
      tres.__setOnlineForTests(false);
      await settle();
      colaAlArrancar = tres.__getQueueForTests().map(q => rel(q.data));
      // El otro aparato escribe N2, a 5 s de la edición.
      escribeElOtro(uid, 'doc', {value: 'N2', updatedAt: T0 + 5000});
      await settle();
    } finally {
      getItemMock.mockImplementation(realGet);
    }

    // Con la marca de N todavía en disco (K3, o `marksDirty` solo con
    // `over`): el proceso 3 la toma, L (el mismo reloj) pasa por la copia
    // del otro, y N2 entra por LWW encima de la edición, sin conflicto.
    expect({
      trasN,
      entregasAntesDeEditar,
      enCola,
      trasEditar,
      trasMorir,
      colaSinLeer: fallidas >= 2 && colaAlArrancar.length === 0,
      conflictos: conflictos(tres),
      local: rel(f.localStore.get('doc')),
    }).toEqual({
      // CONTROL: N se aplicó, y su marca llegó al disco.
      trasN: {local: 'N@0', marcas: ['doc@0']},
      // CONTROL: el proceso 2 no recibió ninguna entrega antes de la
      // edición, y su entrada va sin `over`: la marca no fue vista.
      entregasAntesDeEditar: 0,
      enCola: [{copia: 'L@0', over: null}],
      // La marca sale del disco en la escritura que lleva la entrada.
      trasEditar: {marcas: [], cola: ['L@0']},
      trasMorir: [],
      colaSinLeer: true, // CONTROL
      conflictos: ['L@0 / N2@5000'],
      local: 'L@0',
    });
    tres.stop();
    await settle();
  });
});
