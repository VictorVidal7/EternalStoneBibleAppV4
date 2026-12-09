/**
 * R9-865 — arranca otra cuenta B con la entrada rescatada de A esperando al
 * dueño (R9-205 / R9-853: la rama diferida de `enqueue`). El arranque de B
 * sacaba del disco la intención de A (`settleIntents`, el `dropUnless` de las
 * de otras cuentas) y la cola todavía no tenía la entrada: una muerte ahí
 * perdía la edición. La intención de una entrada rescatada sigue ahora en
 * disco hasta la escritura de la cola que tiene esa entrada.
 *
 * Ronda 2 (revS4b): el chequeo de la marca (`rescued`) vale solo si el
 * arranque de otra cuenta la conservó y lo anotó (`kept`). Sin otra cuenta,
 * una edición de A sobre el rescate cuya intención unida no llegó al disco
 * se perdía sin aviso; ahora sube, como en la base.
 *
 * «El proceso muere»: desde ese punto ninguna escritura de AsyncStorage
 * llega; después `stop()`, un motor NUEVO y `start()`. La tienda del
 * adaptador de prueba es el lado SQLite: lo escrito ahí queda.
 *
 * «Esperar al dueño»: la lectura de `STORE_CLAIM_KEY` queda retenida a mano,
 * con una escritura sin sesión de OTRO doc delante. En el aparato esa
 * lectura dura milisegundos.
 *
 * El arnés de Firestore y `conElRescateEsperando` son una copia de los de
 * `s211-r9-853-854-diferida` (sin tocar ese archivo), contra el motor real.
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
  START_READ_TIMEOUT_MS,
  START_RETRY_BASE_DELAY_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {
  INTENTS_STORAGE_KEY,
  IntentLog,
  settleIntent,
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
const nube = async (uid: string) => {
  const snap = await coll(uid).doc('doc-c').get();
  return snap.exists ? rel(snap.data() as Data) : null;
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
/** Lo que se ve de `doc-c`: los conflictos, la fila, la nube y lo subido. */
const foto = async (uid: string, p: Proceso) => ({
  conflictos: p.engine
    .__getConflictsForTests()
    .map(c => `${rel(c.localVersion)} / ${rel(c.remoteVersion)}`),
  local: rel(p.localStore.get('doc-c')),
  subidas: mockDocSets
    .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-c')
    .map(s => rel(s.data as Data)),
  nube: await nube(uid),
});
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

async function conRed(engine: SyncEngine): Promise<void> {
  engine.__setOnlineForTests(true);
  await settle();
  for (let i = 0; i < 3; i++) {
    await engine.__flushForTests();
    await settle();
  }
}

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

// ============ R9-865 — otra cuenta arranca con el rescate esperando ============
describe('R9-865 — arranca otra cuenta con la entrada rescatada de A esperando al dueño: la intención de A sigue en disco hasta que la entrada está en la cola de A', () => {
  it.each([
    ['vuelve A', false],
    ['arranca B otra vez y después vuelve A', true],
  ])(
    'el proceso muere con la lectura del dueño todavía en vuelo; en el proceso nuevo %s: la intención de A se asienta y E sube a A (antes se perdía)',
    async (_caso, bPrimero) => {
      await conElRescateEsperando(
        `b-muere-${String(bPrimero)}`,
        {adelanto: 0},
        async ({uid, p2, E, arranque, soltar}) => {
          const B = `${uid}-b`;
          const conLaMarca = [
            uid,
            'doc-c',
            false,
            E.updatedAt - T0,
            E.updatedAt - T0,
            'otra',
          ];
          p2.engine.stop();
          await settle();
          await cuenta(B, N0);
          const arranqueB = p2.engine.start(B);
          await settle();
          const conBArrancando = {
            intencion: await intencionesEnDisco(),
            cola: p2.engine
              .__getQueueForTests()
              .filter(q => q.id === 'doc-c')
              .map(q => [q.uid, q.id]),
          };
          // Muere: la entrada de A no llega a la cola en disco.
          const disco = elDisco();
          disco.muere();
          soltar();
          await arranque;
          await arranqueB;
          await settle();
          p2.engine.stop();
          await settle();
          disco.revive();
          const alMorir = {
            enDisco: await docEnDisco(),
            intencion: await intencionesEnDisco(),
          };

          ahora += 60_000;
          const p3 = proceso(new Map(p2.localStore));
          let conBOtraVez: unknown = null;
          if (bPrimero) {
            // B arranca primero (era la cuenta en sesión al morir).
            await p3.engine.start(B);
            await settle();
            await conRed(p3.engine);
            conBOtraVez = await intencionesEnDisco();
            p3.engine.stop();
            await settle();
          }
          mockAttachFromCache = true;
          await p3.engine.start(uid);
          await settle();
          await servidor(uid, p3);
          const f = await foto(uid, p3);
          expect({
            conBArrancando,
            alMorir,
            conBOtraVez,
            final: {conflictos: f.conflictos, local: f.local, nube: f.nube},
            subidasDeB: mockDocSets.filter(
              s => s.path === `users/${B}/test` && s.id === 'doc-c',
            ).length,
            intencion: await intencionesEnDisco(),
          }).toEqual({
            // La intención de A sigue en disco con B arrancando (antes: []),
            // con el reloj de la fila rescatada; la entrada de A todavía no
            // está en la cola.
            conBArrancando: {intencion: [conLaMarca], cola: []},
            alMorir: {enDisco: [], intencion: [conLaMarca]},
            // B no la asienta ni la quita.
            conBOtraVez: bPrimero ? [conLaMarca] : null,
            // Al volver A, la fila E sube a la cuenta de A, sin conflicto con
            // N2 (la entrada lleva su reloj). Antes: conflicto E / N2 y nada
            // subía.
            final: {conflictos: [], local: rel(E), nube: rel(E)},
            subidasDeB: 0,
            intencion: [],
          });
        },
      );
    },
  );

  it('sin muerte: la entrada entra a la cola de A y la intención sale del disco con ella; B no la asienta ni sube nada de A', async () => {
    await conElRescateEsperando(
      'b-vive',
      {adelanto: 0},
      async ({uid, p2, N2, E, arranque, soltar}) => {
        const B = `${uid}-b`;
        p2.engine.stop();
        await settle();
        await cuenta(B, N0);
        const arranqueB = p2.engine.start(B);
        await settle();
        const conBArrancando = await intencionesEnDisco();
        soltar();
        await arranque;
        await arranqueB;
        await settle();
        expect({
          conBArrancando,
          enDisco: await docEnDisco(),
          colaDeB: p2.engine
            .__getQueueForTests()
            .filter(q => q.uid === B && q.id === 'doc-c')
            .map(q => q.id),
          subidasDeB: mockDocSets.filter(
            s => s.path === `users/${B}/test` && s.id === 'doc-c',
          ).length,
          intencion: await intencionesEnDisco(),
        }).toEqual({
          conBArrancando: [
            [uid, 'doc-c', false, E.updatedAt - T0, E.updatedAt - T0, 'otra'],
          ],
          // La entrada de A, con el reloj de N2, en la cola de A.
          enDisco: [[uid, rel(E), N2.updatedAt]],
          colaDeB: [],
          subidasDeB: 0,
          // La intención salió con la escritura de la cola que la cubre.
          intencion: [],
        });
      },
    );
  });

  // Lo que la intención de A, ya en disco más allá del arranque de B, NO
  // puede hacer: subir a A una fila que ya es de B.
  it.each([
    ['B edita doc-c (intención, fila y cola)', 'edita'],
    ['B baja de su nube una copia más nueva de doc-c', 'baja'],
  ] as const)(
    'muere tras «%s»: al volver A, nada de B sube a A (la fila ya no es la que A rescató)',
    async (_caso, como) => {
      await conElRescateEsperando(
        `fuga-${como}`,
        {adelanto: 0},
        async ({uid, p2, N2, E, arranque, soltar}) => {
          const B = `${uid}-b`;
          const deB = {value: 'deB', updatedAt: ahora - 1_000};
          p2.engine.stop();
          await settle();
          await cuenta(B, N0);
          if (como === 'baja') write(B, deB);
          const arranqueB = p2.engine.start(B);
          await settle();
          const disco = elDisco();
          if (como === 'edita') {
            ahora += 1_000;
            Object.assign(deB, {updatedAt: ahora});
            const intento = p2.engine.intend('test', 'doc-c');
            await settle();
            p2.localStore.set('doc-c', {...deB});
            disco.muere();
            p2.engine.queueWrite('test', 'doc-c', {...deB});
            await intento;
          } else {
            disco.muere();
          }
          soltar();
          await arranque;
          await arranqueB;
          await settle();
          p2.engine.stop();
          await settle();
          disco.revive();
          const alMorir = {
            local: rel(p2.localStore.get('doc-c')),
            intencionDeA: (await intencionesEnDisco()).filter(
              i => i[0] === uid,
            ),
          };

          ahora += 60_000;
          const p3 = proceso(new Map(p2.localStore));
          mockAttachFromCache = true;
          await p3.engine.start(uid);
          await settle();
          await servidor(uid, p3);
          expect({
            alMorir,
            subidasDeA: mockDocSets
              .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-c')
              .map(s => rel(s.data as Data)),
            nubeDeA: await nube(uid),
            intencionDeA: (await intencionesEnDisco()).filter(
              i => i[0] === uid,
            ),
          }).toEqual({
            // CONTROL: la fila es la de B; la intención de A sigue, con la
            // marca de E.
            alMorir: {
              local: rel(deB),
              intencionDeA: [
                [
                  uid,
                  'doc-c',
                  false,
                  E.updatedAt - T0,
                  E.updatedAt - T0,
                  'otra',
                ],
              ],
            },
            // Sin la marca, la copia de B subía a la cuenta de A.
            subidasDeA: [],
            nubeDeA: rel(N2),
            intencionDeA: [],
          });
        },
      );
    },
  );

  // La lápida rescatada: su marca es `null` (no había fila).
  it.each([
    ['B no tiene doc-c: la lápida de A sube a A', false],
    [
      'B baja de su nube una copia de doc-c sobre la fila borrada: nada de B sube a A',
      true,
    ],
  ])(
    'un borrado rescatado; muere con B arrancando; en el proceso nuevo B primero y después A — %s',
    async (_caso, bTieneDoc) => {
      await conElRescateEsperando(
        `lapida-${String(bTieneDoc)}`,
        {adelanto: 0, borra: true},
        async ({uid, p2, N2, arranque, soltar}) => {
          const B = `${uid}-b`;
          const deB = {value: 'deB', updatedAt: ahora - 1_000};
          /** Sin el sello (el de la lápida es el de la intención). */
          const cual = (r: unknown) =>
            r === null ? null : String(r).split('@')[0];
          p2.engine.stop();
          await settle();
          await cuentaSinDoc(B);
          if (bTieneDoc) write(B, deB);
          const arranqueB = p2.engine.start(B);
          await settle();
          const conBArrancando = await intencionesEnDisco();
          const disco = elDisco();
          disco.muere();
          soltar();
          await arranque;
          await arranqueB;
          await settle();
          p2.engine.stop();
          await settle();
          disco.revive();
          const alMorir = {
            local: rel(p2.localStore.get('doc-c')),
            intencionDeA: (await intencionesEnDisco()).filter(
              i => i[0] === uid,
            ),
          };

          ahora += 60_000;
          const p3 = proceso(new Map(p2.localStore));
          await p3.engine.start(B);
          await settle();
          await conRed(p3.engine);
          const conBOtraVez = (await intencionesEnDisco()).filter(
            i => i[0] === uid,
          );
          p3.engine.stop();
          await settle();
          mockAttachFromCache = true;
          await p3.engine.start(uid);
          await settle();
          await servidor(uid, p3);
          const conLaMarca = [
            uid,
            'doc-c',
            true,
            expect.any(Number),
            null,
            'otra',
          ];
          expect({
            conBArrancando,
            alMorir,
            conBOtraVez,
            subidasDeA: mockDocSets
              .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-c')
              .map(s => cual(rel(s.data as Data))),
            nubeDeA: cual(await nube(uid)),
            subidasDeB: mockDocSets.filter(
              s => s.path === `users/${B}/test` && s.id === 'doc-c',
            ).length,
            intencionDeA: (await intencionesEnDisco()).filter(
              i => i[0] === uid,
            ),
          }).toEqual({
            conBArrancando: [conLaMarca],
            alMorir: {
              // CONTROL: con la copia de B, la fila borrada ya no está vacía.
              local: bTieneDoc ? rel(deB) : null,
              intencionDeA: [conLaMarca],
            },
            conBOtraVez: [conLaMarca],
            // Sin copia de B, la lápida sube a A. Con ella, sin la marca la
            // fila de B (la intención pidió borrar, pero hay fila) subía a A.
            subidasDeA: bTieneDoc ? [] : ['borrado'],
            nubeDeA: bTieneDoc ? cual(rel(N2)) : 'borrado',
            subidasDeB: 0,
            intencionDeA: [],
          });
        },
      );
    },
  );

  it('una intención de A leída del disco sin marca de rescate sigue saliendo cuando arranca B: nunca se asienta con la tienda de otra cuenta', async () => {
    const A = 'uid-865-leida';
    const B = `${A}-b`;
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: A,
          collection: 'test',
          id: 'doc-c',
          deleted: false,
          before: T0 - 60_000,
          at: T0,
        },
      ]),
    );
    await cuenta(B, N0);
    const p = proceso(new Map([['doc-c', {value: 'E', updatedAt: T0}]]));
    await p.engine.start(B);
    await settle();
    await conRed(p.engine);
    expect({
      intencion: await intencionesEnDisco(),
      cola: p.engine.__getQueueForTests().map(q => [q.uid, q.id]),
      subidasDeA: mockDocSets.filter(s => s.path === `users/${A}/test`).length,
      subidasDeB: mockDocSets.filter(
        s => s.path === `users/${B}/test` && s.id === 'doc-c',
      ).length,
    }).toEqual({intencion: [], cola: [], subidasDeA: 0, subidasDeB: 0});
  });
});

// ============ R9-865 (ronda 2) — la marca vale solo si otra cuenta pasó ============

/** El disco rechaza la PRIMERA escritura de las intenciones desde aquí (un
 *  `setItem`, o el `removeItem` de una lista vacía). */
function rechazaUnaEscrituraDeIntenciones(): () => void {
  const reales = {
    setItem: store.setItem.getMockImplementation()!,
    removeItem: store.removeItem.getMockImplementation()!,
  };
  let una = true;
  for (const m of ['setItem', 'removeItem'] as const) {
    store[m].mockImplementation((k: string, ...r: unknown[]) => {
      if (una && k === INTENTS_STORAGE_KEY) {
        una = false;
        return Promise.reject(new Error('disco'));
      }
      return (reales[m] as (...a: unknown[]) => unknown)(k, ...r);
    });
  }
  return () => {
    for (const m of ['setItem', 'removeItem'] as const) {
      store[m].mockImplementation(reales[m] as (...a: unknown[]) => unknown);
    }
  };
}

/** La lectura de las intenciones (la primera de un proceso) queda en vuelo
 *  hasta `soltar()`. */
function retenerLasIntenciones() {
  const getItem = AsyncStorage.getItem as unknown as jest.Mock;
  const real = getItem.getMockImplementation()!;
  let suelta: () => void = () => undefined;
  const retenida = new Promise<void>(r => {
    suelta = r;
  });
  getItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key === INTENTS_STORAGE_KEY) await retenida;
    return (real as (...a: unknown[]) => unknown)(key, ...rest);
  });
  return {
    soltar: () => {
      suelta();
      getItem.mockImplementation(real);
    },
  };
}

/** El proceso nuevo de A: arranca, el servidor habla, y lo que se ve. */
async function vuelveA(
  uid: string,
  local: Map<string, SyncEntity<TestEntity>>,
) {
  const p = proceso(new Map(local));
  mockAttachFromCache = true;
  await p.engine.start(uid);
  await settle();
  await servidor(uid, p);
  const f = await foto(uid, p);
  return {
    f: {local: f.local, nube: f.nube, conflictos: f.conflictos},
    subidasDeA: f.subidas,
    intencion: await intencionesEnDisco(),
  };
}

describe('R9-865 (ronda 2) — el chequeo de la marca solo si el arranque de otra cuenta conservó la intención (`kept`): sin otra cuenta, una edición de A sobre el rescate sube', () => {
  it('sin B: A edita doc-c otra vez tras el rescate (se une) y muere antes de la cola; vuelve A: E2 sube (sonda P4 de revS4b)', async () => {
    await conElRescateEsperando(
      'r2-p4',
      {adelanto: 0},
      async ({uid, p2, arranque, soltar}) => {
        ahora += 1_000;
        const E2 = {value: 'E2', updatedAt: ahora};
        const intento = p2.engine.intend('test', 'doc-c');
        await settle();
        p2.localStore.set('doc-c', {...E2});
        const disco = elDisco();
        disco.muere();
        p2.engine.queueWrite('test', 'doc-c', {...E2});
        await intento;
        soltar();
        await arranque;
        await settle();
        p2.engine.stop();
        await settle();
        disco.revive();
        const alMorir = {
          intencion: await intencionesEnDisco(),
          cola: await docEnDisco(),
        };
        ahora += 60_000;
        expect({alMorir, ...(await vuelveA(uid, p2.localStore))}).toEqual({
          // La unida, con la marca del rescate (R9-895) y sin la nota: sin
          // otra cuenta en medio, la fila E2 sube igual.
          alMorir: {
            intencion: [[uid, 'doc-c', false, 126000, 65000]],
            cola: [],
          },
          f: {local: rel(E2), nube: rel(E2), conflictos: []},
          subidasDeA: [rel(E2)],
          intencion: [],
        });
      },
    );
  });

  it.each([
    ['el disco rechaza la escritura de la intención unida', true],
    ['CONTROL: la escritura llega', false],
  ])(
    'sin B: A edita doc-c otra vez tras el rescate; %s; muere antes de la cola; vuelve A: E2 sube a A (sonda P5 de revS4b; antes, con la marca en disco, se perdía sin aviso)',
    async (_caso, rechaza) => {
      await conElRescateEsperando(
        `r2-p5-${String(rechaza)}`,
        {adelanto: 0},
        async ({uid, p2, arranque, soltar}) => {
          ahora += 1_000;
          const E2 = {value: 'E2', updatedAt: ahora};
          const restaurar = rechaza
            ? rechazaUnaEscrituraDeIntenciones()
            : () => undefined;
          await p2.engine.intend('test', 'doc-c');
          restaurar();
          const trasUnion = await intencionesEnDisco();
          p2.localStore.set('doc-c', {...E2});
          const disco = elDisco();
          disco.muere();
          p2.engine.queueWrite('test', 'doc-c', {...E2});
          soltar();
          await arranque;
          await settle();
          p2.engine.stop();
          await settle();
          disco.revive();
          ahora += 60_000;
          expect({
            trasUnion,
            ...(await vuelveA(uid, p2.localStore)),
          }).toEqual({
            // CONTROL: rechazada, en disco queda la intención con la marca
            // del rescate (E, +65000); si no, la unida, con esa marca
            // (R9-895) y sin nota.
            trasUnion: rechaza
              ? [[uid, 'doc-c', false, 65000, 65000]]
              : [[uid, 'doc-c', false, 126000, 65000]],
            // Antes, rechazada: local E2, nube N2, nada subía.
            f: {local: rel(E2), nube: rel(E2), conflictos: []},
            subidasDeA: [rel(E2)],
            intencion: [],
          });
        },
      );
    },
  );

  it('B pasa y vuelve A en el mismo proceso (rescata otra vez: la nota se va); A edita, el disco rechaza la unida, muere; vuelve A: E2 sube', async () => {
    await conElRescateEsperando(
      'r2-vuelve',
      {adelanto: 0},
      async ({uid, p2, arranque, soltar}) => {
        const B = `${uid}-b`;
        p2.engine.stop();
        await settle();
        await cuenta(B, N0);
        const arranqueB = p2.engine.start(B);
        await settle();
        const conB = await intencionesEnDisco();
        p2.engine.stop();
        await settle();
        const arranqueA2 = p2.engine.start(uid);
        await settle();
        const conA2 = await intencionesEnDisco();
        ahora += 1_000;
        const E2 = {value: 'E2', updatedAt: ahora};
        const restaurar = rechazaUnaEscrituraDeIntenciones();
        await p2.engine.intend('test', 'doc-c');
        restaurar();
        p2.localStore.set('doc-c', {...E2});
        const disco = elDisco();
        disco.muere();
        p2.engine.queueWrite('test', 'doc-c', {...E2});
        soltar();
        await arranque;
        await arranqueB;
        await arranqueA2;
        await settle();
        p2.engine.stop();
        await settle();
        disco.revive();
        const alMorir = await intencionesEnDisco();
        ahora += 60_000;
        expect({
          conB,
          conA2,
          alMorir,
          ...(await vuelveA(uid, p2.localStore)),
        }).toEqual({
          // B la conserva y la nota; A, al rescatarla otra vez (la fila es
          // la misma), la deja sin nota.
          conB: [[uid, 'doc-c', false, 65000, 65000, 'otra']],
          conA2: [[uid, 'doc-c', false, 65000, 65000]],
          alMorir: [[uid, 'doc-c', false, 65000, 65000]],
          f: {local: rel(E2), nube: rel(E2), conflictos: []},
          subidasDeA: [rel(E2)],
          intencion: [],
        });
      },
    );
  });

  it('un borrado y una edición unidos, rescatados con fila; arranca B (la conserva) y borra la fila; vuelve A: la lápida NO sube a A', async () => {
    const A = 'uid-865-r2-lapida';
    const B = `${A}-b`;
    const E = {value: 'E', updatedAt: T0 - 5_000};
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: A,
          collection: 'test',
          id: 'doc-c',
          deleted: true,
          before: N0.updatedAt,
          at: T0 - 6_000,
          rescued: E.updatedAt,
        },
      ]),
    );
    await cuenta(A, N0);
    await cuenta(B, N0);
    const p = proceso(new Map([['doc-c', {...E}]]));
    await p.engine.start(B);
    await settle();
    const conB = await intencionesEnDisco();
    ahora += 1_000;
    await p.engine.intend('test', 'doc-c', true);
    const fila = p.localStore.get('doc-c');
    p.localStore.delete('doc-c');
    p.engine.queueDelete('test', 'doc-c', fila);
    await settle();
    p.engine.stop();
    await settle();
    const intencionDeA = (await intencionesEnDisco()).filter(i => i[0] === A);
    ahora += 60_000;
    const r = await vuelveA(A, p.localStore);
    expect({
      conB,
      intencionDeA,
      subidasDeA: r.subidasDeA,
      nubeDeA: r.f.nube,
      intencion: r.intencion.filter(i => i[0] === A),
    }).toEqual({
      conB: [[A, 'doc-c', true, -6000, -5000, 'otra']],
      // CONTROL: la fila ya no está; la intención de A pidió un borrado.
      intencionDeA: [[A, 'doc-c', true, -6000, -5000, 'otra']],
      subidasDeA: [],
      nubeDeA: rel(N0),
      intencion: [],
    });
  });

  // Ronda 3 (criterio «nunca peor que la base»): pasado el plazo del arranque
  // de B, nada sale ni se anota, como en la base. Anotar ahí perdía la
  // edición de A que la fila guardaba si B no tocó doc-c (sonda S3b de
  // revS4c, abajo): el disco no distingue los dos casos.
  it('HUECO conocido, igual que la base: el arranque de B NO termina a tiempo (la lectura de las intenciones pasa el plazo) y B baja su copia de doc-c; la lectura vuelve después: sin nota, y la copia de B sube a A', async () => {
    await conElRescateEsperando(
      'r2-plazo',
      {adelanto: 0},
      async ({uid, p2, arranque, soltar}) => {
        const B = `${uid}-b`;
        // El proceso del rescate muere sin que B arranque.
        const disco = elDisco();
        disco.muere();
        soltar();
        await arranque;
        await settle();
        p2.engine.stop();
        await settle();
        disco.revive();
        const alMorir = await intencionesEnDisco();

        // Proceso nuevo: B primero, con su copia de doc-c en su nube.
        ahora += 60_000;
        const deB = {value: 'deB', updatedAt: ahora - 1_000};
        await cuenta(B, N0);
        write(B, deB);
        const lectura = retenerLasIntenciones();
        const p3 = proceso(new Map(p2.localStore));
        jest.useFakeTimers({
          doNotFake: ['Date', 'setImmediate', 'nextTick', 'queueMicrotask'],
        });
        const arranqueB = p3.engine.start(B);
        await settle();
        jest.advanceTimersByTime(START_READ_TIMEOUT_MS);
        await settle();
        // El arranque termina con su reintento.
        jest.advanceTimersByTime(START_RETRY_BASE_DELAY_MS);
        await settle();
        await arranqueB;
        const filaConB = rel(p3.localStore.get('doc-c'));
        lectura.soltar();
        await settle();
        jest.useRealTimers();
        const conB = (await intencionesEnDisco()).filter(i => i[0] === uid);
        p3.engine.stop();
        await settle();

        ahora += 60_000;
        const r = await vuelveA(uid, p3.localStore);
        expect({
          alMorir,
          filaConB,
          conB,
          subidasDeA: r.subidasDeA,
          nubeDeA: r.f.nube,
          intencion: r.intencion.filter(i => i[0] === uid),
        }).toEqual({
          alMorir: [[uid, 'doc-c', false, 65000, 65000]],
          // CONTROL: el listener de B enganchó pasado el plazo y su copia
          // quedó en la fila antes de que la lectura volviera.
          filaConB: rel(deB),
          // Sin nota: pasado el plazo el arranque de B no toca las
          // intenciones (en la base tampoco salía). La intención sin nota
          // manda la fila, que es la copia de B: sube a A, como en la base.
          conB: [[uid, 'doc-c', false, 65000, 65000]],
          subidasDeA: [rel(deB)],
          nubeDeA: rel(deB),
          intencion: [],
        });
      },
    );
  });

  // El hueco que queda (medido, igual en la base `41ac963a`): si el disco
  // rechaza la escritura de la nota y nada más escribe las intenciones antes
  // de morir, la intención de A queda sin nota, y la copia que B bajó sube a
  // A. Con una edición de B, su intención lleva la nota al disco.
  it.each([
    ['B edita doc-c: su intención lleva la nota; nada de B sube a A', 'edita'],
    [
      'HUECO conocido, igual que en la base: B baja su copia y nada más escribe las intenciones; la copia de B sube a A',
      'baja',
    ],
  ] as const)(
    'el disco rechaza la escritura de las intenciones del arranque de B; muere; vuelve A — %s',
    async (_caso, como) => {
      await conElRescateEsperando(
        `r2-rechazaB-${como}`,
        {adelanto: 0},
        async ({uid, p2, N2, arranque, soltar}) => {
          const B = `${uid}-b`;
          const deB = {value: 'deB', updatedAt: ahora - 1_000};
          p2.engine.stop();
          await settle();
          await cuenta(B, N0);
          if (como === 'baja') write(B, deB);
          const restaurar = rechazaUnaEscrituraDeIntenciones();
          const arranqueB = p2.engine.start(B);
          await settle();
          restaurar();
          const conB = await intencionesEnDisco();
          const disco = elDisco();
          if (como === 'edita') {
            ahora += 1_000;
            Object.assign(deB, {updatedAt: ahora});
            const intento = p2.engine.intend('test', 'doc-c');
            await settle();
            p2.localStore.set('doc-c', {...deB});
            disco.muere();
            p2.engine.queueWrite('test', 'doc-c', {...deB});
            await intento;
          } else {
            disco.muere();
          }
          soltar();
          await arranque;
          await arranqueB;
          await settle();
          p2.engine.stop();
          await settle();
          disco.revive();
          const alMorir = (await intencionesEnDisco()).filter(
            i => i[0] === uid,
          );
          ahora += 60_000;
          const r = await vuelveA(uid, p2.localStore);
          expect({
            conB,
            alMorir,
            local: r.f.local,
            subidasDeA: r.subidasDeA,
            nubeDeA: r.f.nube,
          }).toEqual({
            // CONTROL: la escritura del arranque de B no llegó (sin nota).
            conB: [[uid, 'doc-c', false, 65000, 65000]],
            alMorir: [
              [
                uid,
                'doc-c',
                false,
                65000,
                65000,
                ...(como === 'edita' ? ['otra'] : []),
              ],
            ],
            local: rel(deB),
            subidasDeA: como === 'edita' ? [] : [rel(deB)],
            nubeDeA: como === 'edita' ? rel(N2) : rel(deB),
          });
        },
      );
    },
  );

  // Ronda 3: sacarla pasado el plazo perdía la edición de A si B no tocó
  // doc-c (sonda S1b de revS4c, abajo).
  it('HUECO conocido, igual que la base: una intención de A SIN marca, con el arranque de B pasado el plazo y su copia de doc-c bajada: se queda, y la copia de B sube a A', async () => {
    const A = 'uid-865-r2-sin-marca';
    const B = `${A}-b`;
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: A,
          collection: 'test',
          id: 'doc-c',
          deleted: false,
          before: N0.updatedAt,
          at: T0 - 5_000,
        },
      ]),
    );
    await cuenta(A, N0);
    // Fuera de la ventana de 30 s con la fila: LWW, sin conflicto.
    const deB = {value: 'deB', updatedAt: T0 + 40_000};
    await cuenta(B, N0);
    write(B, deB);
    const lectura = retenerLasIntenciones();
    const p = proceso(
      new Map([['doc-c', {value: 'E', updatedAt: T0 - 5_000}]]),
    );
    try {
      jest.useFakeTimers({
        doNotFake: ['Date', 'setImmediate', 'nextTick', 'queueMicrotask'],
      });
      const arranqueB = p.engine.start(B);
      await settle();
      jest.advanceTimersByTime(START_READ_TIMEOUT_MS);
      await settle();
      jest.advanceTimersByTime(START_RETRY_BASE_DELAY_MS);
      await settle();
      await arranqueB;
      const filaConB = rel(p.localStore.get('doc-c'));
      lectura.soltar();
      await settle();
      jest.useRealTimers();
      const conB = await intencionesEnDisco();
      p.engine.stop();
      await settle();
      ahora += 60_000;
      const r = await vuelveA(A, p.localStore);
      expect({
        filaConB,
        conB,
        subidasDeA: r.subidasDeA,
        nubeDeA: r.f.nube,
      }).toEqual({
        // CONTROL: el listener de B enganchó pasado el plazo y su copia
        // quedó en la fila antes de que la lectura volviera.
        filaConB: rel(deB),
        // Se queda (pasado el plazo no sale nada, como en la base), y al
        // volver A la copia de B sube a A.
        conB: [[A, 'doc-c', false, -5000]],
        subidasDeA: [rel(deB)],
        nubeDeA: rel(deB),
      });
    } finally {
      jest.useRealTimers();
      lectura.soltar();
    }
  });
});

/** Una intención de A en disco (con la marca `marca`, o sin ella), la fila
 *  `fila` en la tienda; B (sin doc-c en su nube: no toca la fila) arranca y
 *  la lectura de las intenciones pasa el plazo; vuelve; muere el proceso;
 *  vuelve A (sondas S1b y S3b de revS4c). */
async function pasadoElPlazoSinTocar(
  A: string,
  marca: number | undefined,
  fila: Data,
) {
  const B = `${A}-b`;
  await AsyncStorage.setItem(
    INTENTS_STORAGE_KEY,
    JSON.stringify([
      {
        uid: A,
        collection: 'test',
        id: 'doc-c',
        deleted: false,
        before: N0.updatedAt,
        at: T0 - 6_000,
        ...(marca === undefined ? {} : {rescued: marca}),
      },
    ]),
  );
  await cuenta(A, N0);
  await cuentaSinDoc(B);
  const p = proceso(new Map([['doc-c', {...fila}]]));
  const lectura = retenerLasIntenciones();
  try {
    jest.useFakeTimers({
      doNotFake: ['Date', 'setImmediate', 'nextTick', 'queueMicrotask'],
    });
    const arranqueB = p.engine.start(B);
    await settle();
    jest.advanceTimersByTime(START_READ_TIMEOUT_MS);
    await settle();
    jest.advanceTimersByTime(START_RETRY_BASE_DELAY_MS);
    await settle();
    await arranqueB;
    lectura.soltar();
    await settle();
  } finally {
    jest.useRealTimers();
    lectura.soltar();
  }
  const filaConB = rel(p.localStore.get('doc-c'));
  const conB = await intencionesEnDisco();
  p.engine.stop();
  await settle();
  ahora += 60_000;
  const r = await vuelveA(A, p.localStore);
  return {
    filaConB,
    conB,
    subidasDeA: r.subidasDeA,
    nubeDeA: r.f.nube,
    intencion: r.intencion.filter(i => i[0] === A),
  };
}

describe('R9-865 (ronda 3) — nunca peor que la base: pasado el plazo del arranque de otra cuenta, nada sale ni se anota', () => {
  const E = {value: 'E', updatedAt: T0 - 5_000};
  const E2 = {value: 'E2', updatedAt: T0 - 2_000};

  it('S1b: intención de A SIN marca, B pasado el plazo y sin tocar doc-c; vuelve A: la edición de A sube (como en la base)', async () => {
    const A = 'uid-865-r3-s1b';
    expect(await pasadoElPlazoSinTocar(A, undefined, E)).toEqual({
      // CONTROL: B no tocó la fila.
      filaConB: rel(E),
      // Se queda: pasado el plazo el arranque de B no saca nada.
      conB: [[A, 'doc-c', false, -6000]],
      subidasDeA: [rel(E)],
      nubeDeA: rel(E),
      intencion: [],
    });
  });

  it('S3b: marca E y fila E2 de A (su unida no llegó al disco), B pasado el plazo y sin tocar doc-c; vuelve A: E2 sube (como en la base)', async () => {
    const A = 'uid-865-r3-s3b';
    expect(await pasadoElPlazoSinTocar(A, E.updatedAt, E2)).toEqual({
      // CONTROL: B no tocó la fila.
      filaConB: rel(E2),
      // Sin nota: pasado el plazo el arranque de B no anota nada.
      conB: [[A, 'doc-c', false, -6000, -5000]],
      subidasDeA: [rel(E2)],
      nubeDeA: rel(E2),
      intencion: [],
    });
  });

  // Sonda S10a de revS4c: el `keepFor` va después de la guarda de cuenta. Si
  // corriera antes, el arranque tardío de B (otra cuenta ya en sesión) sacaría
  // la intención de A, que está en sesión en el mismo proceso.
  it('S10a: B arranca y la lectura de las intenciones se retiene; B sale y entra A en el mismo proceso; vuelve la lectura: la edición de A sube', async () => {
    const A = 'uid-865-r3-s10a';
    const B = `${A}-b`;
    const E1 = {value: 'E', updatedAt: T0 - 5_000};
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: A,
          collection: 'test',
          id: 'doc-c',
          deleted: false,
          before: N0.updatedAt,
          at: T0 - 6_000,
        },
      ]),
    );
    await cuenta(A, N0);
    await cuentaSinDoc(B);
    const p = proceso(new Map([['doc-c', {...E1}]]));
    const lectura = retenerLasIntenciones();
    const arranqueB = p.engine.start(B);
    await settle();
    p.engine.stop();
    await settle();
    mockAttachFromCache = true;
    const arranqueA = p.engine.start(A);
    await settle();
    lectura.soltar();
    await settle();
    await arranqueB;
    await arranqueA;
    await settle();
    await servidor(A, p);
    const f = await foto(A, p);
    expect({
      subidasDeA: f.subidas,
      nubeDeA: f.nube,
      intencion: await intencionesEnDisco(),
    }).toEqual({
      subidasDeA: [rel(E1)],
      nubeDeA: rel(E1),
      intencion: [],
    });
  });
});

describe('R9-865 (ronda 2) — `IntentLog` y `settleIntent` con la nota', () => {
  const base = {
    uid: 'a',
    collection: 'test',
    id: 'doc',
    deleted: false,
    before: 100 as number | null,
    at: 150,
    pending: 1,
    live: false,
  };
  const enDisco = async () =>
    JSON.parse((await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]');

  it('`settleIntent`: con marca y sin nota, una fila con otro reloj sube; con la nota, nada; con la nota y la fila rescatada, sube', () => {
    expect([
      settleIntent({...base, rescued: 200}, {updatedAt: 300}, undefined),
      settleIntent(
        {...base, rescued: 200, kept: true},
        {updatedAt: 300},
        undefined,
      ),
      settleIntent({...base, rescued: 200, kept: true}, null, undefined),
      settleIntent(
        {...base, deleted: true, rescued: 200, kept: true},
        null,
        undefined,
      ),
      settleIntent(
        {...base, rescued: 200, kept: true},
        {updatedAt: 200},
        undefined,
      ),
      settleIntent(
        {...base, deleted: true, rescued: null, kept: true},
        null,
        undefined,
      ),
    ]).toEqual(['write', null, null, null, 'write', 'delete']);
  });

  it('`keepFor`: la de otra cuenta sin marca sale; la de otra con marca queda con la nota; la propia, igual; una sola escritura', async () => {
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {uid: 'a', collection: 'test', id: 'x', deleted: false, at: 1},
        {
          uid: 'a',
          collection: 'test',
          id: 'y',
          deleted: false,
          at: 2,
          rescued: 5,
        },
        {uid: 'b', collection: 'test', id: 'z', deleted: false, at: 3},
      ]),
    );
    const log = new IntentLog();
    await log.load();
    store.setItem.mockClear();
    await log.keepFor('b');
    const escrituras = store.setItem.mock.calls.filter(
      c => c[0] === INTENTS_STORAGE_KEY,
    ).length;
    await log.keepFor('b');
    expect({
      escrituras,
      otraVez: store.setItem.mock.calls.filter(
        c => c[0] === INTENTS_STORAGE_KEY,
      ).length,
      disco: await enDisco(),
    }).toEqual({
      escrituras: 1,
      // Ya anotada: nada que escribir.
      otraVez: 1,
      disco: [
        {
          uid: 'a',
          collection: 'test',
          id: 'y',
          deleted: false,
          at: 2,
          rescued: 5,
          kept: true,
        },
        {uid: 'b', collection: 'test', id: 'z', deleted: false, at: 3},
      ],
    });
  });

  it('`add` que se une a una con marca y nota deja la marca sin la nota (R9-895); `rescue` deja la marca nueva sin nota; leída del disco, la nota sigue', async () => {
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: 'a',
          collection: 'test',
          id: 'y',
          deleted: false,
          before: 1,
          at: 2,
          rescued: 5,
          kept: true,
        },
        {
          uid: 'a',
          collection: 'test',
          id: 'w',
          deleted: false,
          before: 1,
          at: 2,
          rescued: 6,
          kept: true,
        },
      ]),
    );
    const log = new IntentLog();
    await log.load();
    const leida = {...log.get('a', 'test', 'w')};
    await log.add({
      uid: 'a',
      collection: 'test',
      id: 'y',
      deleted: false,
      before: 9,
      at: 7,
    });
    await log.rescue(log.get('a', 'test', 'w')!, 8);
    expect({
      leida: [leida.rescued, leida.kept],
      disco: await enDisco(),
    }).toEqual({
      leida: [6, true],
      disco: [
        {
          uid: 'a',
          collection: 'test',
          id: 'y',
          deleted: false,
          before: 1,
          at: 7,
          // R9-895 — la marca queda hasta el sello de su propia escritura;
          // la nota no: la fila la escribe esta cuenta ahora.
          rescued: 5,
        },
        {
          uid: 'a',
          collection: 'test',
          id: 'w',
          deleted: false,
          before: 1,
          at: 2,
          rescued: 8,
        },
      ],
    });
  });
});
