/**
 * R9-205 — the process ends between the write of a row of the local store
 * and the write of the queue.
 *
 * The row and the queue are two stores with two commits (SQLite and
 * AsyncStorage). A process that ended between them left the edit on this
 * phone only, for good: nothing sends up a row with no entry in the queue
 * (the bulk push runs once per account). Measured in S31, S197 and S200:
 * local L2, cloud L1, queue empty; a delete came back with the next start.
 *
 * Now the caller awaits `SyncEngine.intend` BEFORE its write: an intention on
 * disk (the doc, the clock of the copy it has, whether it is a delete; no
 * payload), removed once the queue that holds the entry is on disk, and
 * settled with the row itself by the next start of its account.
 *
 * «The process ends» here: from that point no write of AsyncStorage lands
 * (`makeProcess`), then `stop()`, a NEW engine and `start()`. The local store
 * of the test adapter is the SQLite side: what was written there stays.
 *
 * The Firestore harness is a copy of the one in `SyncEngine.test.ts` (that
 * file is not touched), against the real engine.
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
  INTENT_TIMEOUT_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {
  INTENTS_STORAGE_KEY,
  settleIntent,
  type WriteIntent,
} from '../src/lib/sync/intents';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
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

// =============================================================

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await flush();
};

const store = AsyncStorage as unknown as {
  multiSet: jest.Mock;
  setItem: jest.Mock;
  removeItem: jest.Mock;
  multiRemove: jest.Mock;
};

/**
 * The process, as far as the disk can tell: once `dies()`, no write of
 * AsyncStorage lands (the local store of the test adapter is the «SQLite»
 * side: what was set there before stays). `only` lets one key through, for
 * the death between two writes of AsyncStorage.
 */
function makeProcess() {
  const real = {
    multiSet: store.multiSet.getMockImplementation()!,
    setItem: store.setItem.getMockImplementation()!,
    removeItem: store.removeItem.getMockImplementation()!,
    multiRemove: store.multiRemove.getMockImplementation()!,
  };
  const state = {dead: false, blocked: null as string | null};
  const keysOf = (first: unknown): string[] =>
    Array.isArray(first)
      ? first.map(p => (Array.isArray(p) ? String(p[0]) : String(p)))
      : [String(first)];
  for (const k of Object.keys(real) as Array<keyof typeof real>) {
    store[k].mockImplementation((...args: unknown[]) =>
      state.dead ||
      (state.blocked !== null && keysOf(args[0]).includes(state.blocked))
        ? Promise.resolve(null)
        : (real[k] as (...a: unknown[]) => unknown)(...args),
    );
  }
  return {
    dies: () => {
      state.dead = true;
    },
    /** Writes of `key` do not land from here on (the rest do). */
    losesWritesOf: (key: string) => {
      state.blocked = key;
    },
    restarts: () => {
      state.dead = false;
      state.blocked = null;
      for (const k of Object.keys(real) as Array<keyof typeof real>) {
        store[k].mockImplementation(real[k] as (...a: unknown[]) => unknown);
      }
    },
  };
}

async function seedAccount(uid: string, T: number, owner = true) {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
  if (owner) await AsyncStorage.setItem('@local_store_owner_uid', uid);
}

/** The cloud holds another doc, so the server's first snapshot arrives (a
 *  queued write waits for it, R9-198). */
function seedCloud(uid: string, T: number) {
  fireRemote(uid, [
    {
      type: 'modified',
      doc: {
        id: 'semilla',
        exists: true,
        data: () => ({value: 's', updatedAt: T + 1000}),
      },
    },
  ]);
}

type Seen = 'lapida' | string | null;

async function cloudOf(uid: string): Promise<Seen> {
  const coll = mockCollections.get(`users/${uid}/test`);
  if (!coll) return null;
  const snap = await coll.doc('doc').get();
  const d = snap.exists
    ? (snap.data() as {value?: string; deleted?: boolean})
    : null;
  return d ? (d.deleted ? 'lapida' : (d.value ?? null)) : null;
}

function pushesOf(uid: string, from = 0): Seen[] {
  return mockDocSets
    .slice(from)
    .filter(s => s.path === `users/${uid}/test` && s.id === 'doc')
    .map(s => {
      const d = s.data as {value?: string; deleted?: boolean};
      return d.deleted ? 'lapida' : (d.value ?? null);
    });
}

async function goOnline(engine: SyncEngine) {
  engine.__setOnlineForTests(true);
  await settle();
  await engine.__flushForTests();
  await drain();
  await settle();
}

const intentsOnDisk = () => AsyncStorage.getItem(INTENTS_STORAGE_KEY);

type Caso = 'editar' | 'alta' | 'borrado';
/** Where the process ends: never; with the intention on disk and the row not
 *  written; with the row written and the queue not (R9-205); with the queue
 *  on disk and the intention not removed yet. */
type Muerte = 'sin' | 'tras-intencion' | 'tras-local' | 'tras-cola';

async function corre(caso: Caso, muerte: Muerte, conIntencion = true) {
  const uid = `uid-${caso}-${muerte}`;
  const T = Date.now() - 60 * 60 * 1000;
  await seedAccount(uid, T);
  const f = makeAdapter();
  const engine = new SyncEngine();
  engine.register(f.adapter);
  await engine.start(uid);
  seedCloud(uid, T);
  await settle();
  const L1 = {value: 'L1', updatedAt: T + 60_000};
  if (caso !== 'alta') {
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
  }
  const proc = makeProcess();
  engine.__setOnlineForTests(false);
  const L2 = {value: 'L2', updatedAt: T + 120_000};
  // 1. the intention (the caller awaits it)
  if (conIntencion) await engine.intend('test', 'doc', caso === 'borrado');
  const intentBeforeWrite = await intentsOnDisk();
  if (muerte === 'tras-intencion') proc.dies();
  // 2. the row
  if (muerte !== 'tras-intencion') {
    if (caso === 'borrado') f.localStore.delete('doc');
    else f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
  }
  if (muerte === 'tras-local') proc.dies();
  // 3. the queue
  if (muerte !== 'tras-intencion') {
    if (muerte === 'tras-cola') proc.losesWritesOf(INTENTS_STORAGE_KEY);
    if (caso === 'borrado') engine.queueDelete('test', 'doc', L1);
    else engine.queueWrite('test', 'doc', L2);
  }
  await settle();
  const atDeath = {
    queue: JSON.parse(
      (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
    ).map((q: {data: {value?: string; deleted?: boolean}}) =>
      q.data.deleted ? 'lapida' : q.data.value,
    ) as Seen[],
    intent: await intentsOnDisk(),
  };
  let next = engine;
  const applied = f.remoteUpsertCalls.length;
  if (muerte !== 'sin') {
    proc.dies();
    engine.stop();
    await settle();
    proc.restarts();
    next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
  } else {
    proc.restarts();
  }
  await goOnline(next);
  const out = {
    intentBeforeWrite,
    atDeath,
    local: (f.localStore.get('doc')?.value ?? null) as Seen,
    cloud: await cloudOf(uid),
    queue: next.__getQueueForTests().map(q => q.id),
    intent: await intentsOnDisk(),
    pushes: pushesOf(uid),
    appliedAfterRestart: f.remoteUpsertCalls.length - applied,
    lastPushClock: (
      mockDocSets.filter(s => s.id === 'doc').pop()?.data as
        {updatedAt?: number} | undefined
    )?.updatedAt,
  };
  next.stop();
  return out;
}

describe('R9-205 — la muerte entre lo local y la cola', () => {
  it('control (la base, sin intención): editar deja local L2, nube L1 y la cola vacía, para siempre', async () => {
    const r = await corre('editar', 'tras-local', false);
    expect(r.local).toBe('L2');
    expect(r.cloud).toBe('L1');
    expect(r.queue).toEqual([]);
    expect(r.pushes).toEqual(['L1']);
  });

  it('editar: la fila L2 sube al reiniciar', async () => {
    const r = await corre('editar', 'tras-local');
    expect(r.intentBeforeWrite).not.toBeNull();
    expect(r.atDeath).toEqual({queue: [], intent: r.intentBeforeWrite});
    expect(r.local).toBe('L2');
    expect(r.cloud).toBe('L2');
    expect(r.pushes).toEqual(['L1', 'L2']);
    expect(r.queue).toEqual([]);
    expect(r.intent).toBeNull();
  });

  it('alta: la fila nueva sube al reiniciar', async () => {
    const r = await corre('alta', 'tras-local');
    expect(r.atDeath.queue).toEqual([]);
    expect(r.local).toBe('L2');
    expect(r.cloud).toBe('L2');
    expect(r.pushes).toEqual(['L2']);
    expect(r.queue).toEqual([]);
    expect(r.intent).toBeNull();
  });

  it('borrado: la lápida sube al reiniciar, y la fila no vuelve con la primera entrega (I5)', async () => {
    const r = await corre('borrado', 'tras-local');
    expect(r.atDeath.queue).toEqual([]);
    // The cloud still holds L1 when the listener attaches: with no tombstone
    // queued by then, that delivery brought the row back.
    expect(r.appliedAfterRestart).toBe(0);
    expect(r.local).toBeNull();
    expect(r.cloud).toBe('lapida');
    expect(r.pushes).toEqual(['L1', 'lapida']);
    expect(r.queue).toEqual([]);
    expect(r.intent).toBeNull();
    // The tombstone carries the clock of the delete the user asked for, not
    // the clock of the restart: LWW with the other device is about then.
    expect(r.lastPushClock).toBe(JSON.parse(r.intentBeforeWrite!)[0].at);
  });

  it('un adaptador que se registra de nuevo con una intención en camino no la da por resuelta', async () => {
    const uid = 'uid-en-camino';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc', true);
    // The provider's effect runs again (FavoritesContext does): the adapter
    // attaches anew while the caller has not deleted the row yet.
    engine.unregister('test');
    engine.register(f.adapter);
    await settle();
    expect(await intentsOnDisk()).not.toBeNull();
    f.localStore.delete('doc');
    proc.dies();
    engine.queueDelete('test', 'doc', L1);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
    await goOnline(next);
    expect(f.localStore.has('doc')).toBe(false);
    expect(await cloudOf(uid)).toBe('lapida');
    next.stop();
  });
});

describe('R9-205 — los otros puntos de la muerte: nada de más', () => {
  it.each(['editar', 'alta', 'borrado'] as const)(
    '%s, muere tras la intención y antes de lo local: nada sube, la intención se va',
    async caso => {
      const r = await corre(caso, 'tras-intencion');
      expect(r.atDeath.intent).not.toBeNull();
      const before = caso === 'alta' ? null : 'L1';
      expect(r.local).toBe(before);
      expect(r.cloud).toBe(before);
      expect(r.pushes).toEqual(caso === 'alta' ? [] : ['L1']);
      expect(r.queue).toEqual([]);
      expect(r.intent).toBeNull();
    },
  );

  it.each(['editar', 'alta', 'borrado'] as const)(
    '%s, muere con la cola en disco y la intención sin quitar: sube una vez',
    async caso => {
      const r = await corre(caso, 'tras-cola');
      const last = caso === 'borrado' ? 'lapida' : 'L2';
      expect(r.atDeath.queue).toEqual([last]);
      expect(r.atDeath.intent).not.toBeNull();
      expect(r.cloud).toBe(last);
      expect(r.pushes).toEqual(caso === 'alta' ? [last] : ['L1', last]);
      expect(r.queue).toEqual([]);
      expect(r.intent).toBeNull();
    },
  );

  it.each(['editar', 'alta', 'borrado'] as const)(
    '%s, sin muerte: la intención se va cuando la cola ya está en disco',
    async caso => {
      const r = await corre(caso, 'sin');
      const last = caso === 'borrado' ? 'lapida' : 'L2';
      expect(r.intentBeforeWrite).not.toBeNull();
      expect(r.atDeath).toEqual({queue: [last], intent: null});
      expect(r.cloud).toBe(last);
      expect(r.intent).toBeNull();
    },
  );

  it('dos ediciones sin red: L1 en la cola en disco, L2 en la fila, muerte: sube L2', async () => {
    const uid = 'uid-doble';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    await engine.intend('test', 'doc');
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    expect(await intentsOnDisk()).toBeNull();
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    await engine.intend('test', 'doc');
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L2);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    // The queue on disk still holds L1: an entry of the doc is not enough.
    expect(await AsyncStorage.getItem('@sync_queue_v1')).toContain('"L1"');
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
    await goOnline(next);
    expect(await cloudOf(uid)).toBe('L2');
    expect(pushesOf(uid)).toEqual(['L2']);
    expect(next.__getQueueForTests()).toEqual([]);
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });

  it('una lectura lenta de la fila: el listener no engancha hasta que la intención está resuelta', async () => {
    const uid = 'uid-lenta';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const read = f.adapter.getLocal.bind(f.adapter);
    // Only the first read after the restart is slow: the intention's.
    let slow = false;
    f.adapter.getLocal = async id => {
      if (slow) {
        slow = false;
        for (let i = 0; i < 6; i++) await flush();
      }
      return read(id);
    };
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc', true);
    f.localStore.delete('doc');
    proc.dies();
    engine.queueDelete('test', 'doc', L1);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    slow = true;
    const applied = f.remoteUpsertCalls.length;
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    for (let i = 0; i < 4; i++) await settle();
    expect(slow).toBe(false);
    await goOnline(next);
    // Attached first, the cloud's L1 found no row and no tombstone queued:
    // the deleted row came back.
    expect(f.remoteUpsertCalls.length - applied).toBe(0);
    expect(f.localStore.has('doc')).toBe(false);
    expect(await cloudOf(uid)).toBe('lapida');
    next.stop();
  });

  it('el adaptador se registra con el arranque todavía leyendo (como favoritos): igual', async () => {
    const uid = 'uid-tarde';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc', true);
    f.localStore.delete('doc');
    proc.dies();
    engine.queueDelete('test', 'doc', L1);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const applied = f.remoteUpsertCalls.length;
    const next = new SyncEngine();
    const starting = next.start(uid);
    next.register(f.adapter);
    await starting;
    await settle();
    await goOnline(next);
    expect(f.remoteUpsertCalls.length - applied).toBe(0);
    expect(f.localStore.has('doc')).toBe(false);
    expect(await cloudOf(uid)).toBe('lapida');
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });
});

describe('R9-205 — de quién es la intención', () => {
  it('la intención de Ana no se resuelve en el arranque de Beto, ni cuando Ana vuelve', async () => {
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount('ana', T);
    await seedAccount('beto', T, false);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start('ana');
    await settle();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    const L2 = {value: 'L2-de-ana', updatedAt: T + 120_000};
    await engine.intend('test', 'doc');
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L2);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    expect(await intentsOnDisk()).toContain('"ana"');
    // Beto signs in on the same phone: the store is his from here on.
    await AsyncStorage.setItem('@local_store_owner_uid', 'beto');
    const beto = new SyncEngine();
    beto.register(f.adapter);
    await beto.start('beto');
    await settle();
    await goOnline(beto);
    expect(beto.__getQueueForTests()).toEqual([]);
    expect(await cloudOf('beto')).toBeNull();
    expect(await intentsOnDisk()).toBeNull();
    beto.stop();
    await settle();
    const ana = new SyncEngine();
    ana.register(f.adapter);
    await ana.start('ana');
    await settle();
    await goOnline(ana);
    expect(ana.__getQueueForTests()).toEqual([]);
    expect(mockDocSets).toEqual([]);
    ana.stop();
  });

  it('sin sesión, con dueño conocido: la intención es del dueño, y su arranque la resuelve', async () => {
    const uid = 'uid-duena';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    const proc = makeProcess();
    await engine.intend('test', 'doc');
    const intent = await intentsOnDisk();
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L2);
    await settle();
    proc.restarts();
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    seedCloud(uid, T);
    await settle();
    await goOnline(next);
    expect(intent).toContain(`"${uid}"`);
    expect(await cloudOf(uid)).toBe('L2');
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });

  it('sin sesión y sin dueño: no hay intención (tampoco hay cola)', async () => {
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.intend('test', 'doc');
    expect(await intentsOnDisk()).toBeNull();
  });

  it('forgetAccount borra las intenciones de la cuenta borrada, y solo las suyas', async () => {
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid: 'ana',
          collection: 'test',
          id: 'a',
          deleted: false,
          before: 5,
          at: 10,
        },
        {
          uid: 'beto',
          collection: 'test',
          id: 'b',
          deleted: true,
          before: 6,
          at: 11,
        },
      ]),
    );
    const engine = new SyncEngine();
    await engine.forgetAccount('ana');
    const left = JSON.parse((await intentsOnDisk()) ?? '[]');
    expect(left.map((i: {uid: string}) => i.uid)).toEqual(['beto']);
    await engine.forgetAccount('beto');
    expect(await intentsOnDisk()).toBeNull();
  });
});

describe('R9-205 — la copia del otro aparato no sube como propia', () => {
  async function pendingIntentThenTheirs(uid: string, T: number) {
    await seedAccount(uid, T);
    const proc = makeProcess();
    const dieOnApply = {on: false};
    const f = makeAdapter();
    const apply = f.adapter.applyRemoteUpsert.bind(f.adapter);
    f.adapter.applyRemoteUpsert = async (id, data) => {
      await apply(id, data);
      if (dieOnApply.on) proc.dies();
    };
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L = {value: 'L', updatedAt: T + 60_000};
    f.localStore.set('doc', L as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L);
    await settle();
    await goOnline(engine);
    // The intention stays: the caller's write of the row failed.
    await engine.intend('test', 'doc');
    return {f, engine, proc, dieOnApply};
  }

  it('la intención de una escritura que falló pasa a comparar con la copia que bajó (rebase)', async () => {
    const uid = 'uid-ajena';
    const T = Date.now() - 60 * 60 * 1000;
    const {f, engine} = await pendingIntentThenTheirs(uid, T);
    const R3 = {value: 'R3', updatedAt: T + 180_000};
    fireRemote(uid, [
      {type: 'modified', doc: {id: 'doc', exists: true, data: () => R3}},
    ]);
    await settle();
    expect(JSON.parse((await intentsOnDisk())!)[0].before).toBe(R3.updatedAt);
    const from = mockDocSets.length;
    engine.stop();
    await settle();
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
    await goOnline(next);
    expect(f.localStore.get('doc')?.value).toBe('R3');
    expect(pushesOf(uid, from)).toEqual([]);
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });

  it('I4 — muerte entre el apply y el rebase, con la marca de esa copia en disco: no sube', async () => {
    const uid = 'uid-i4';
    const T = Date.now() - 60 * 60 * 1000;
    const {f, engine, proc, dieOnApply} = await pendingIntentThenTheirs(uid, T);
    dieOnApply.on = true;
    const D = {value: 'D', updatedAt: T + 180_000};
    fireRemote(uid, [
      {type: 'modified', doc: {id: 'doc', exists: true, data: () => D}},
    ]);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    // The intention never heard of D...
    expect(JSON.parse((await intentsOnDisk())!)[0].before).toBe(T + 60_000);
    // ...and the mark of D reached the disk before its apply (R9-738).
    await AsyncStorage.setItem(
      `@sync_marks:${uid}`,
      JSON.stringify({theirs: {'test\u0000doc': D.updatedAt}, acked: {}}),
    );
    const from = mockDocSets.length;
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
    await goOnline(next);
    expect(f.localStore.get('doc')?.value).toBe('D');
    expect(pushesOf(uid, from)).toEqual([]);
    expect(next.__getQueueForTests()).toEqual([]);
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });

  it('una escritura local hecha DENTRO de un apply remoto no deja intención', async () => {
    const uid = 'uid-suprimida';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    const seen: Array<string | null> = [];
    const apply = f.adapter.applyRemoteUpsert.bind(f.adapter);
    // As `HighlightService.removeHighlight` under the highlights adapter:
    // the store's own write asks for its intention, inside the apply.
    f.adapter.applyRemoteUpsert = async (id, data) => {
      await engine.intend('test', id);
      seen.push(await intentsOnDisk());
      await apply(id, data);
    };
    engine.register(f.adapter);
    await engine.start(uid);
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc',
          exists: true,
          data: () => ({value: 'R', updatedAt: T + 5000}),
        },
      },
    ]);
    await settle();
    expect(seen).toEqual([null]);
    expect(f.localStore.get('doc')?.value).toBe('R');
    engine.stop();
  });
});

describe('R9-205 — la intención nunca retiene la edición', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('un disco que no contesta: la edición sigue a los INTENT_TIMEOUT_MS, sin intención, y se encola', async () => {
    const uid = 'uid-colgado';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    await settle();
    const realSet = store.setItem.getMockImplementation()!;
    let comesBack: () => void = () => undefined;
    store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) =>
      key === INTENTS_STORAGE_KEY
        ? new Promise<void>(resolve => {
            comesBack = resolve;
          })
        : (realSet as (...a: unknown[]) => unknown)(key, ...rest),
    );
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let done = false;
    void engine.intend('test', 'doc').then(() => {
      done = true;
    });
    await settle();
    expect(done).toBe(false);
    jest.advanceTimersByTime(INTENT_TIMEOUT_MS - 1);
    await settle();
    expect(done).toBe(false);
    jest.advanceTimersByTime(1);
    await settle();
    expect(done).toBe(true);
    // The disk still has not answered: the next edit does not wait at all
    // (its write would queue behind the one that hangs).
    let second = false;
    void engine.intend('test', 'otro').then(() => {
      second = true;
    });
    await settle();
    expect(second).toBe(true);
    jest.useRealTimers();
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L2);
    await settle();
    expect(engine.__getQueueForTests().map(q => q.id)).toEqual(['doc']);
    // The disk answers again: from here on an edit has its intention.
    store.setItem.mockImplementation(realSet);
    comesBack();
    await settle();
    await engine.intend('test', 'tercero');
    expect(await intentsOnDisk()).toContain('"tercero"');
    engine.stop();
  });

  it('una lectura de la fila que falla: la intención va igual, y la fila decide sola al reiniciar', async () => {
    const uid = 'uid-ilegible';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const read = f.adapter.getLocal.bind(f.adapter);
    let fail = true;
    f.adapter.getLocal = async id => {
      if (fail) throw new Error('database is locked');
      return read(id);
    };
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc');
    expect(JSON.parse((await intentsOnDisk())!)[0]).not.toHaveProperty(
      'before',
    );
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L2);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    fail = false;
    const next = new SyncEngine();
    next.register(f.adapter);
    await next.start(uid);
    await settle();
    await goOnline(next);
    expect(await cloudOf(uid)).toBe('L2');
    expect(await intentsOnDisk()).toBeNull();
    next.stop();
  });
});

/**
 * R9-841 — dos ediciones seguidas del mismo doc: la segunda intención se une
 * a la primera, todavía esperando (`IntentLog.add`). La unida guarda el reloj
 * de la primera (la copia de antes de todo lo que no está en la cola de
 * disco), suma el borrado pedido por cualquiera de las dos, y no se va con la
 * escritura de la cola de la primera (`forget` mira que sea la misma). Las
 * pruebas son las de la sonda M de revS2 (S207).
 */
describe('R9-841 — la unión de dos intenciones del mismo doc', () => {
  /** El multiSet de la cola queda retenido hasta `soltar()`. */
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

  /** L1 subió; sin red desde aquí. */
  async function arranca(uid: string) {
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
    engine.__setOnlineForTests(false);
    return {T, f, engine, L1};
  }

  /** El proceso murió: lo que quedó en disco, y lo que hace el arranque
   *  siguiente con red. */
  async function reinicia(
    uid: string,
    f: ReturnType<typeof makeAdapter>,
    engine: SyncEngine,
    proc: ReturnType<typeof makeProcess>,
  ) {
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const intencion = await intentsOnDisk();
    const alMorir = {
      intencion: intencion
        ? (JSON.parse(intencion) as Array<{deleted: boolean}>).map(i =>
            i.deleted ? 'borrar' : 'escribir',
          )
        : null,
      cola: JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ).map((q: {data: {value?: string; deleted?: boolean}}) =>
        q.data.deleted ? 'lapida' : q.data.value,
      ) as Seen[],
      local: (f.localStore.get('doc')?.value ?? null) as Seen,
    };
    const antes = mockDocSets.length;
    const otro = new SyncEngine();
    otro.register(f.adapter);
    await otro.start(uid);
    await settle();
    await goOnline(otro);
    const out = {
      alMorir,
      local: (f.localStore.get('doc')?.value ?? null) as Seen,
      nube: await cloudOf(uid),
      subidas: pushesOf(uid, antes),
      intencion: await intentsOnDisk(),
    };
    otro.stop();
    return out;
  }

  it('la segunda edición se une mientras la cola de la primera va al disco; muere tras su fila: sube la última (L3)', async () => {
    const uid = 'uid-841-m1';
    const {T, f, engine} = await arranca(uid);
    const proc = makeProcess();
    const cola = colaLenta();
    await engine.intend('test', 'doc');
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L2);
    const p2 = engine.intend('test', 'doc');
    await settle();
    cola.soltar();
    await settle();
    await p2;
    const L3 = {value: 'L3', updatedAt: T + 180_000};
    f.localStore.set('doc', L3 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L3);
    // Sin el chequeo de identidad en `forget`: la cola de L2 se lleva la
    // intención unida, sube L2 y aquí queda L3 (R9-205 otra vez).
    expect(await reinicia(uid, f, engine, proc)).toEqual({
      alMorir: {intencion: ['escribir'], cola: ['L2'], local: 'L3'},
      local: 'L3',
      nube: 'L3',
      subidas: ['L3'],
      intencion: null,
    });
  });

  it('la segunda intención se une; muere antes de la segunda fila, con la cola de la primera sin llegar: sube la fila (L2)', async () => {
    const uid = 'uid-841-m2';
    const {T, f, engine} = await arranca(uid);
    const proc = makeProcess();
    const cola = colaLenta();
    await engine.intend('test', 'doc');
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L2);
    await engine.intend('test', 'doc');
    proc.dies();
    cola.soltar();
    // Con el reloj de la segunda en la unida (el de L2): la fila «no
    // cambió», nada sube y la nube se queda en L1.
    expect(await reinicia(uid, f, engine, proc)).toEqual({
      alMorir: {intencion: ['escribir'], cola: [], local: 'L2'},
      local: 'L2',
      nube: 'L2',
      subidas: ['L2'],
      intencion: null,
    });
  });

  it('un borrado y otra intención unida; muere antes de la fila nueva, con la cola del borrado sin llegar: sube la lápida', async () => {
    const uid = 'uid-841-m3';
    const {f, engine, L1} = await arranca(uid);
    const proc = makeProcess();
    const cola = colaLenta();
    await engine.intend('test', 'doc', true);
    f.localStore.delete('doc');
    engine.queueDelete('test', 'doc', L1);
    await engine.intend('test', 'doc');
    proc.dies();
    cola.soltar();
    // Si la unida olvida el borrado pedido: sin lápida, y la primera
    // entrega trae L1 de vuelta a la tienda.
    expect(await reinicia(uid, f, engine, proc)).toEqual({
      alMorir: {intencion: ['borrar'], cola: [], local: null},
      local: null,
      nube: 'lapida',
      subidas: ['lapida'],
      intencion: null,
    });
  });
});

/**
 * R9-839 — la edición rescatada de una intención y la copia del otro sobre
 * la que se hizo (R9-810, R9-811).
 *
 * E se edita sobre N2, una copia del otro aparato que esta sesión aplicó. El
 * proceso muere entre la fila y la cola: la entrada que habría llevado el
 * reloj de N2 (`PendingWrite.over`) no llega al disco, y la marca de N2
 * tampoco se va. El arranque siguiente rescata la fila (R9-205), pero su
 * sesión no vio la fila con la marca (`marksSeen` es de la sesión): la
 * entrada salía sin `over`, y la caché, que entrega N2 otra vez, daba un
 * conflicto falso (E a menos de 30 s de N2) o pisaba E sin aviso (el reloj
 * del otro adelantado). Ahora el reloj de la copia editada es el `before` de
 * la intención, si es el de la marca. Sondas I y N de revS2 (S207).
 */
describe('R9-839 — la entrada rescatada lleva el reloj de la copia editada', () => {
  const conflictos = (e: SyncEngine) =>
    e
      .__getConflictsForTests()
      .map(
        c => `${String(c.localVersion.value)}/${String(c.remoteVersion.value)}`,
      );
  /** La entrada de `doc` en la cola de disco: su copia y su `over`. */
  const docEnCola = async () =>
    (
      JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ) as Array<{
        id: string;
        over?: number;
        data: {value?: string; deleted?: boolean};
      }>
    )
      .filter(q => q.id === 'doc')
      .map(q => [q.data.deleted ? 'lapida' : q.data.value, q.over]);
  /** La subida de `doc` queda en vuelo (su entrada sigue en la cola) hasta
   *  que se suelta. */
  function subidaRetenida() {
    let abrir: () => void = () => undefined;
    const puerta = new Promise<void>(r => {
      abrir = r;
    });
    mockSetGate = (_path, id) => (id === 'doc' ? puerta : undefined);
    return () => {
      mockSetGate = null;
      abrir();
    };
  }

  /**
   * N2 del otro aplicada; sin red, la intención, la fila (E, o el borrado) y
   * la muerte antes de la cola; el arranque siguiente, con el adaptador
   * registrado antes del arranque o con él todavía leyendo (como favoritos).
   */
  async function rescata(
    uid: string,
    o: {
      registro: 'antes' | 'tarde';
      /** El reloj de N2, desde el cursor de la cuenta (5 min atrás). */
      n2: number;
      /** El reloj de E, desde el de N2; `null`: se borra la fila. */
      dt: number | null;
    },
  ) {
    const T = Date.now() - 5 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter({getMaterialFields: () => ['value'] as const});
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    const N2 = {value: 'N2', updatedAt: T + o.n2};
    fireRemote(uid, [
      {type: 'modified', doc: {id: 'doc', exists: true, data: () => N2}},
    ]);
    await settle();
    // CONTROL: N2 está en la tienda, con su marca en disco.
    expect(f.localStore.get('doc')?.value).toBe('N2');
    expect(await AsyncStorage.getItem(`@sync_marks:${uid}`)).toContain(
      String(N2.updatedAt),
    );
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc', o.dt === null);
    if (o.dt === null) {
      f.localStore.delete('doc');
      proc.dies();
      engine.queueDelete('test', 'doc', N2);
    } else {
      const E = {value: 'E', updatedAt: N2.updatedAt + o.dt};
      f.localStore.set('doc', E as unknown as SyncEntity<TestEntity>);
      proc.dies();
      engine.queueWrite('test', 'doc', E);
    }
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const antes = mockDocSets.length;
    const soltar = subidaRetenida();
    const otro = new SyncEngine();
    if (o.registro === 'antes') {
      otro.register(f.adapter);
      await otro.start(uid);
    } else {
      const p = otro.start(uid);
      otro.register(f.adapter);
      await p;
    }
    await settle();
    const trasArranque = {
      cola: await docEnCola(),
      conflictos: conflictos(otro),
      local: (f.localStore.get('doc')?.value ?? null) as Seen,
    };
    soltar();
    await goOnline(otro);
    const out = {
      trasArranque,
      conflictos: conflictos(otro),
      local: (f.localStore.get('doc')?.value ?? null) as Seen,
      nube: await cloudOf(uid),
      subidas: pushesOf(uid, antes),
    };
    otro.stop();
    return {out, N2};
  }

  for (const registro of ['antes', 'tarde'] as const) {
    it(`E a 5 s de N2 (registro ${registro}): la caché entrega N2 otra vez y no hay conflicto; E sube`, async () => {
      const {out, N2} = await rescata(`uid-839-5s-${registro}`, {
        registro,
        n2: 60_000,
        dt: 5_000,
      });
      // Sin el reloj en la entrada: un conflicto E/N2 (R9-810).
      expect(out).toEqual({
        trasArranque: {
          cola: [['E', N2.updatedAt]],
          conflictos: [],
          local: 'E',
        },
        conflictos: [],
        local: 'E',
        nube: 'E',
        subidas: ['E'],
      });
    });

    it(`el reloj del otro adelantado, E 120 s «antes» que N2 (registro ${registro}): N2 no pisa E; E sube`, async () => {
      const {out, N2} = await rescata(`uid-839-120s-${registro}`, {
        registro,
        n2: 240_000,
        dt: -120_000,
      });
      // Sin el reloj en la entrada: N2 gana por LWW, la fila vuelve a N2 y
      // nada sube (R9-811): E perdida, sin aviso.
      expect(out).toEqual({
        trasArranque: {
          cola: [['E', N2.updatedAt]],
          conflictos: [],
          local: 'E',
        },
        conflictos: [],
        local: 'E',
        nube: 'E',
        subidas: ['E'],
      });
    });
  }

  it('un BORRADO sobre N2, con el reloj del otro adelantado: la lápida rescatada lleva el reloj de N2, la caché no revive la fila y la lápida sube', async () => {
    const {out, N2} = await rescata('uid-839-borrado', {
      registro: 'antes',
      // 2 min por delante de este aparato: más nueva que la lápida, cuyo
      // reloj es el de la intención.
      n2: 7 * 60_000,
      dt: null,
    });
    expect(out).toEqual({
      trasArranque: {
        cola: [['lapida', N2.updatedAt]],
        conflictos: [],
        local: null,
      },
      conflictos: [],
      local: null,
      nube: 'lapida',
      subidas: ['lapida'],
    });
  });

  it('la edición rescatada sobre una copia PROPIA no lleva reloj ajeno', async () => {
    const uid = 'uid-839-propia';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', L1);
    await settle();
    await goOnline(engine);
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc');
    const L2 = {value: 'L2', updatedAt: T + 120_000};
    f.localStore.set('doc', L2 as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', L2);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const soltar = subidaRetenida();
    const otro = new SyncEngine();
    otro.register(f.adapter);
    await otro.start(uid);
    await settle();
    // El `before` de la intención es el reloj de L1, que no es de nadie más.
    expect(await docEnCola()).toEqual([['L2', undefined]]);
    soltar();
    otro.stop();
  });

  it('una marca en disco de OTRO reloj que el de la fila editada (escrita antes de su apply, R9-738) no es «la copia editada»: sin `over`', async () => {
    const uid = 'uid-839-otra-marca';
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const L1 = {value: 'L1', updatedAt: T + 60_000};
    f.localStore.set('doc', L1 as unknown as SyncEntity<TestEntity>);
    // La marca de una copia N que nunca llegó a la tienda.
    const N = {value: 'N', updatedAt: T + 90_000};
    await AsyncStorage.setItem(
      `@sync_marks:${uid}`,
      JSON.stringify({theirs: {'test\u0000doc': N.updatedAt}, acked: {}}),
    );
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    await settle();
    engine.__setOnlineForTests(false);
    const proc = makeProcess();
    await engine.intend('test', 'doc');
    // CONTROL: la intención guarda el reloj de la fila, no el de la marca.
    expect(JSON.parse((await intentsOnDisk())!)[0].before).toBe(L1.updatedAt);
    const E = {value: 'E', updatedAt: T + 120_000};
    f.localStore.set('doc', E as unknown as SyncEntity<TestEntity>);
    proc.dies();
    engine.queueWrite('test', 'doc', E);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    // CONTROL: la marca de N sigue en disco para el arranque siguiente.
    expect(await AsyncStorage.getItem(`@sync_marks:${uid}`)).toContain(
      String(N.updatedAt),
    );
    const soltar = subidaRetenida();
    const otro = new SyncEngine();
    otro.register(f.adapter);
    await otro.start(uid);
    await settle();
    // Ni el reloj de la marca ni el de la fila de antes: N, cuando llegue,
    // se decide como cualquier copia del otro.
    expect(await docEnCola()).toEqual([['E', undefined]]);
    soltar();
    otro.stop();
  });
});

/**
 * R9-840 — alta y borrado unidos en una intención.
 *
 * Alta de X; su borrado llega mientras la cola del alta va al disco, y su
 * intención se une a la del alta, que guarda el reloj de antes de las dos:
 * `before: null`, con `deleted: true`. El proceso muere tras borrar la fila,
 * antes de la cola del borrado. Al reiniciar no hay fila, como antes del
 * alta: se leía «la escritura no llegó», la lápida no subía, y X (en la cola
 * de disco, o ya en la nube) volvía a la tienda. Sondas J de revS2 (S207) y
 * J2 de d1 (S210).
 */
describe('R9-840 — alta y borrado unidos en una intención', () => {
  /**
   * El alta de X y, con su cola todavía yendo al disco, la intención del
   * borrado (unida). `colaDelAlta`: 'llega' (y con `red`, X sube y se
   * confirma) o 'nunca' (el proceso muere con ella retenida). `borraFila`:
   * si la fila se borró antes de morir.
   */
  async function altaYBorrado(
    uid: string,
    o: {red: boolean; colaDelAlta: 'llega' | 'nunca'; borraFila: boolean},
  ) {
    const T = Date.now() - 60 * 60 * 1000;
    await seedAccount(uid, T);
    const f = makeAdapter();
    const engine = new SyncEngine();
    engine.register(f.adapter);
    await engine.start(uid);
    seedCloud(uid, T);
    await settle();
    if (o.red) await goOnline(engine);
    else engine.__setOnlineForTests(false);
    const proc = makeProcess();
    // El multiSet de la cola queda retenido hasta `soltar()`.
    const base = store.multiSet.getMockImplementation()!;
    let soltar: () => void = () => undefined;
    const retenida = new Promise<void>(r => {
      soltar = r;
    });
    store.multiSet.mockImplementation(
      async (pairs: unknown, ...rest: unknown[]) => {
        const esCola =
          Array.isArray(pairs) &&
          pairs.some(p => Array.isArray(p) && p[0] === '@sync_queue_v1');
        if (esCola) await retenida;
        return (base as (...a: unknown[]) => unknown)(pairs, ...rest);
      },
    );
    await engine.intend('test', 'doc');
    const X = {value: 'X', updatedAt: T + 60_000};
    f.localStore.set('doc', X as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc', X);
    const p2 = engine.intend('test', 'doc', true);
    await settle();
    if (o.colaDelAlta === 'llega') {
      soltar();
      await settle();
    }
    await p2;
    await drain();
    await settle();
    const antesDeBorrar = {
      intencion: (
        JSON.parse((await intentsOnDisk()) ?? '[]') as Array<{
          before?: number | null;
          deleted: boolean;
        }>
      ).map(i => [i.before, i.deleted]),
      cola: JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ).map((q: {data: {value?: string}}) => q.data.value) as Seen[],
      nube: await cloudOf(uid),
    };
    // El proceso muerto no sube nada más.
    engine.__setOnlineForTests(false);
    if (o.borraFila) f.localStore.delete('doc');
    proc.dies();
    soltar();
    if (o.borraFila) engine.queueDelete('test', 'doc', X);
    await settle();
    engine.stop();
    await settle();
    proc.restarts();
    const antes = mockDocSets.length;
    const otro = new SyncEngine();
    otro.register(f.adapter);
    await otro.start(uid);
    await settle();
    await goOnline(otro);
    const out = {
      antesDeBorrar,
      local: (f.localStore.get('doc')?.value ?? null) as Seen,
      nube: await cloudOf(uid),
      subidas: pushesOf(uid, antes),
      intencion: await intentsOnDisk(),
    };
    otro.stop();
    return out;
  }

  it('sin red, con X en la cola de disco: la lápida sube en su lugar y la fila no vuelve', async () => {
    expect(
      await altaYBorrado('uid-840-cola', {
        red: false,
        colaDelAlta: 'llega',
        borraFila: true,
      }),
    ).toEqual({
      antesDeBorrar: {intencion: [[null, true]], cola: ['X'], nube: null},
      local: null,
      nube: 'lapida',
      subidas: ['lapida'],
      intencion: null,
    });
  });

  it('con red, X ya subió y salió de la cola: la lápida sube igual y la fila no vuelve con la primera entrega', async () => {
    expect(
      await altaYBorrado('uid-840-nube', {
        red: true,
        colaDelAlta: 'llega',
        borraFila: true,
      }),
    ).toEqual({
      antesDeBorrar: {intencion: [[null, true]], cola: [], nube: 'X'},
      local: null,
      nube: 'lapida',
      subidas: ['lapida'],
      intencion: null,
    });
  });

  it('la cola del alta no llegó nunca al disco: sube una lápida de un doc que la nube no tuvo (se pidió borrar), y nada vuelve', async () => {
    expect(
      await altaYBorrado('uid-840-nunca', {
        red: false,
        colaDelAlta: 'nunca',
        borraFila: true,
      }),
    ).toEqual({
      antesDeBorrar: {intencion: [[null, true]], cola: [], nube: null},
      local: null,
      nube: 'lapida',
      subidas: ['lapida'],
      intencion: null,
    });
  });

  it('muere antes de borrar la fila: X sigue en la tienda y sube; ninguna lápida', async () => {
    expect(
      await altaYBorrado('uid-840-fila', {
        red: false,
        colaDelAlta: 'llega',
        borraFila: false,
      }),
    ).toEqual({
      antesDeBorrar: {intencion: [[null, true]], cola: ['X'], nube: null},
      local: 'X',
      nube: 'X',
      subidas: ['X'],
      intencion: null,
    });
  });
});

describe('R9-205 — settleIntent: lo que la fila dice de una intención', () => {
  const intent = (over: Partial<WriteIntent> = {}): WriteIntent => ({
    uid: 'u',
    collection: 'test',
    id: 'doc',
    deleted: false,
    before: 10,
    at: 50,
    pending: 1,
    live: false,
    ...over,
  });
  const queued = (data: object): PendingWrite => ({
    uid: 'u',
    collection: 'test',
    id: 'doc',
    data: data as PendingWrite['data'],
    queuedAt: 0,
    attempts: 0,
  });

  it('la fila con el reloj de antes: la escritura no llegó', () => {
    expect(settleIntent(intent(), {updatedAt: 10}, undefined)).toBeNull();
    expect(settleIntent(intent({before: null}), null, undefined)).toBeNull();
    expect(
      settleIntent(intent({deleted: true}), {updatedAt: 10}, undefined),
    ).toBeNull();
  });

  it('la fila con otro reloj: sube, salvo que la cola ya la tenga', () => {
    expect(settleIntent(intent(), {updatedAt: 20}, undefined)).toBe('write');
    expect(
      settleIntent(intent(), {updatedAt: 20}, queued({updatedAt: 20})),
    ).toBeNull();
    // An older entry of the doc, or a tombstone, is not that copy.
    expect(
      settleIntent(intent(), {updatedAt: 20}, queued({updatedAt: 15})),
    ).toBe('write');
    expect(
      settleIntent(
        intent(),
        {updatedAt: 20},
        queued({updatedAt: 20, deleted: true}),
      ),
    ).toBe('write');
  });

  it('la fila no está: lápida solo si se pidió borrar, y si la cola no la tiene', () => {
    expect(settleIntent(intent({deleted: true}), null, undefined)).toBe(
      'delete',
    );
    expect(
      settleIntent(
        intent({deleted: true}),
        null,
        queued({updatedAt: 60, deleted: true}),
      ),
    ).toBeNull();
    expect(settleIntent(intent(), null, undefined)).toBeNull();
  });

  it('R9-840 — sin fila antes, sin fila ahora y un borrado pedido (alta y borrado unidos): lápida, haya o no una escritura en la cola', () => {
    const unida = intent({before: null, deleted: true});
    expect(settleIntent(unida, null, undefined)).toBe('delete');
    expect(settleIntent(unida, null, queued({updatedAt: 20}))).toBe('delete');
    expect(
      settleIntent(unida, null, queued({updatedAt: 60, deleted: true})),
    ).toBeNull();
    // Sin borrado pedido, el alta que no llegó sigue sin dejar nada.
    expect(settleIntent(intent({before: null}), null, undefined)).toBeNull();
  });

  it('sin el reloj de antes (no se pudo leer): la fila decide sola', () => {
    const unknown = intent();
    delete unknown.before;
    expect(settleIntent(unknown, {updatedAt: 10}, undefined)).toBe('write');
    expect(settleIntent(unknown, null, undefined)).toBeNull();
    expect(settleIntent({...unknown, deleted: true}, null, undefined)).toBe(
      'delete',
    );
  });
});
