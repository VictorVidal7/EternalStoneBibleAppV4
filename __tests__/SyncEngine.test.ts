/**
 * Sprint 42 — SyncEngine unit tests.
 *
 * Covers the contract the rest of the app depends on:
 *  - queueWrite/queueDelete are no-ops before start(uid)
 *  - start(uid) pushes the pending queue to Firestore
 *  - initial bulk push runs once per uid (persisted flag short-circuits)
 *  - LWW: older remote ignored, newer remote applied
 *  - tombstone (deleted: true) triggers applyRemoteDelete
 *  - subscribe fires for state changes; stop() unsubscribes
 *  - offline → queue accumulates; back online → flush triggers
 *
 * The native firestore + netinfo modules are mocked so the test runs
 * pure-in-memory. jest.mock factories cannot reference closure vars
 * without the `mock` prefix (babel-plugin-jest-hoist lesson from S41),
 * so every shared object below is named accordingly.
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
/** R9-240 (S241) — the bridge's line of snapshots. RNFirebase serialises each
 *  snapshot of a listener WHOLE (every doc of the view) on one thread per
 *  listener before it reaches JS, while the answer of a `set()` goes straight
 *  to its promise (measured on Android in S240, `detail/S230-reglas-lww.md`
 *  §19). So snapshots keep their order among themselves, but an answer can
 *  overtake snapshots the SDK raised BEFORE it. While this is an array, every
 *  delivery of the mock listener (an echo, a take-back, an ack, a fired
 *  change, the first snapshot of an attach) waits in it as it was RAISED, in
 *  that order, and the answers of `set()` do not wait;
 *  `mockReleaseSnapshots` delivers from its head. `null`: every delivery goes
 *  out as before (the echo a beat before its answer). Reset in beforeEach. */
let mockSnapshotLine: Array<{path: string; run: () => void}> | null = null;
/** R9-240 (S241) — delivers the first `n` snapshots waiting in
 *  `mockSnapshotLine` (all of them by default; only those of `path`, if
 *  given), in the order they were raised. Returns how many it took. */
function mockReleaseSnapshots(n = Infinity, path?: string): number {
  const line = mockSnapshotLine;
  if (!line) return 0;
  let taken = 0;
  for (let i = 0; i < line.length && taken < n;) {
    if (path !== undefined && line[i].path !== path) {
      i += 1;
      continue;
    }
    const [held] = line.splice(i, 1);
    taken += 1;
    held.run();
  }
  return taken;
}
/** R9-240 (S241) — the same line, on its own: with `SYNC_MOCK_SNAPSHOT_LAG=n`
 *  in the environment every delivery of a listener waits `n` turns behind the
 *  one before it (per collection), for the WHOLE file. Not for a test of its
 *  own: it is how the suite is run in the bridge's order, to compare which
 *  tests fall before and after a change of the engine. */
const mockSnapshotLag = Number(process.env.SYNC_MOCK_SNAPSHOT_LAG ?? 0) || 0;
const mockLagTails = new Map<string, Promise<void>>();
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
  doc: {
    id: string;
    exists: boolean;
    data: () => unknown;
    /** R9-240 (S241) — the doc's own metadata, as the SDK gives it per doc:
     *  `hasPendingWrites` while a write of this device to it waits for the
     *  server. A `removed` never carried it on RNFirebase (S240: 192 of 192).
     *  Absent (a change a test fired) counts as `false`. */
    metadata?: {hasPendingWrites: boolean};
  };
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
        doc: {
          id: docId,
          exists: true,
          data: () => doc,
          metadata: {hasPendingWrites: ownInFlight.has(docId)},
        },
      };
    }
    if (!listenerSet.has(docId)) return null;
    const last = listenerSet.get(docId);
    listenerSet.delete(docId);
    return {
      type: 'removed',
      doc: {
        id: docId,
        exists: true,
        data: () => last,
        metadata: {hasPendingWrites: false},
      },
    };
  };

  const deliver = (
    changes: MockChange[],
    via: MockDeliveryCause,
    metadata?: {fromCache: boolean},
    raiseEmpty = false,
  ): void => {
    if (!snapshotCb || (changes.length === 0 && !raiseEmpty)) return;
    // R9-221 — RNFirebase parses each delivery into new objects
    // (`FirestoreDocumentSnapshot` keeps one `_data` per snapshot): the same
    // object within a delivery, a new one in the next, even when the cloud's
    // copy did not change.
    // R9-240 (S241) — serialised when it is RAISED: what waits in the line
    // is the view of that moment, not the one of when it gets to JS.
    const fresh = changes.map(c => {
      const data = structuredClone(c.doc.data());
      return {
        ...c,
        doc: {
          ...c.doc,
          data: () => data,
          metadata: c.doc.metadata ?? {hasPendingWrites: false},
        },
      };
    });
    const cb = snapshotCb;
    const go = (): void => {
      // The listener it was raised for is gone: nothing reaches JS.
      if (snapshotCb !== cb) return;
      for (const c of changes) {
        mockDelivered.push({path, type: c.type, id: c.doc.id, via});
      }
      cb({
        docChanges: () => fresh,
        size: fresh.length,
        ...(metadata ? {metadata} : {}),
      });
    };
    // R9-240 (S241) — see `mockSnapshotLine`, `mockSnapshotLag`.
    if (mockSnapshotLine) {
      mockSnapshotLine.push({path, run: go});
      return;
    }
    if (mockSnapshotLag > 0) {
      const tail = (mockLagTails.get(path) ?? Promise.resolve()).then(
        async () => {
          for (let i = 0; i < mockSnapshotLag; i++) {
            await new Promise(resolve => setImmediate(resolve));
          }
          go();
        },
      );
      mockLagTails.set(path, tail);
      return;
    }
    go();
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
    // R9-240 (S241) — in the line, at once: it holds the snapshots in the
    // order they were raised, and a beat later a change fired meanwhile
    // would stand before this one.
    if (mockSnapshotLine || mockSnapshotLag > 0) {
      deliver([change], via);
      return true;
    }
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
  droppedStorageKey,
  unsettledStorageKey,
  CURSOR_SAFETY_MARGIN_MS,
  START_READ_TIMEOUT_MS,
  START_RETRY_BASE_DELAY_MS,
} from '../src/lib/sync/SyncEngine';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {logger} from '../src/lib/utils/logger';
import type {
  ConflictChoice,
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
// R9-240 (S241) — and, with `SYNC_MOCK_SNAPSHOT_LAG`, the snapshots that wait
// in the bridge's line: a turn of the suite ends with them delivered, after
// the answers of `set()` that overtook them.
const flush = async (): Promise<void> => {
  await new Promise(r => setImmediate(r));
  if (mockSnapshotLag === 0) return;
  let seen: Array<Promise<void>> = [];
  for (;;) {
    const tails = [...mockLagTails.values()];
    if (tails.length === seen.length && tails.every((t, i) => t === seen[i])) {
      return;
    }
    seen = tails;
    await Promise.all(tails);
    // What the engine does with a delivery (the batch it queues) gets its
    // turn too, as it does when the delivery is synchronous.
    await new Promise(r => setImmediate(r));
  }
};
/** R9-179 — a push lands a macrotask after its echo (on the SDK the ack is a
 *  round trip away), so one `flush()` no longer sees it land, and
 *  `__flushForTests()` returns at once while the flush of `start()` holds the
 *  lock. This lets that flush finish its pushes.
 *  R9-198 — and a write queued right after `start()` waits for the listener's
 *  first snapshot (a macrotask later) before it goes up at all. */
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
  mockAttachFromCache = false;
  mockSnapshotLine = null;
  mockLagTails.clear();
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

describe('queueWrite — inactive engine', () => {
  it('is a no-op when start() has not been called', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    engine.queueWrite('test', 'doc1', {value: 'x', updatedAt: 100});
    await flush();
    expect(engine.__getQueueForTests()).toHaveLength(0);
    expect(mockDocSets).toHaveLength(0);
  });
});

describe('start + queueWrite', () => {
  it('pushes a queued write to Firestore at the right path', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-123');
    engine.queueWrite('test', 'doc1', {value: 'hello', updatedAt: 100});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toEqual([
      {
        path: 'users/uid-123/test',
        id: 'doc1',
        data: expect.objectContaining({value: 'hello', updatedAt: 100}),
      },
    ]);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });
});

describe('queueDelete', () => {
  it('pushes a tombstone (deleted: true) to Firestore', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-x');
    engine.queueDelete('test', 'doc-deleted', {value: 'old', updatedAt: 50});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    const wrote = mockDocSets[0];
    expect(wrote.path).toBe('users/uid-x/test');
    expect(wrote.id).toBe('doc-deleted');
    const data = wrote.data as {deleted?: boolean; deletedAt?: number};
    expect(data.deleted).toBe(true);
    expect(typeof data.deletedAt).toBe('number');
  });
});

describe('slashed doc ids — Firestore path sanitization (Sprint 46)', () => {
  it('writes a slashed logical id to a slash-free Firestore doc id', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-s');
    // memoryCards key on the verseKey "Book/Chapter/Verse"; the slash would
    // otherwise make .doc() write to a NESTED document the collection
    // listener can't see.
    engine.queueWrite('test', 'Genesis/1/1', {value: 'card', updatedAt: 100});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    expect(mockDocSets[0].id).toBe('Genesis~1~1');
    expect(mockDocSets[0].id).not.toContain('/');
  });

  it('decodes a sanitized inbound doc id back to the logical id', async () => {
    const engine = new SyncEngine();
    const {adapter, remoteUpsertCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-s2');
    const coll = mockCollections.get('users/uid-s2/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'added',
        doc: {
          id: 'Genesis~1~1',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 2000}),
        },
      },
    ]);
    await flush();
    expect(remoteUpsertCalls).toHaveLength(1);
    // The adapter sees the real logical id, not the wire form.
    expect(remoteUpsertCalls[0].id).toBe('Genesis/1/1');
  });

  it('leaves clean ids untouched on the wire', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-s3');
    engine.queueWrite('test', 'fav_123_abc', {value: 'x', updatedAt: 100});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets[0].id).toBe('fav_123_abc');
  });
});

describe('applyRemoteChange — LWW', () => {
  it('ignores a remote change older than local', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter();
    localStore.set('doc1', {value: 'local', updatedAt: 2000});
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc1',
          exists: true,
          data: () => ({value: 'remote-old', updatedAt: 1000}),
        },
      },
    ]);
    await flush();
    expect(remoteUpsertCalls).toHaveLength(0);
    expect(localStore.get('doc1')?.value).toBe('local');
  });

  it('R9-46 — a THROWING getLocal must not let an older remote overwrite local', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      // The exact shape of the bug: the notes adapter skipped
      // `bibleDB.initialize()`, so on a cold start `getNotes()` threw
      // "Database not initialized" and the adapter's catch turned that into
      // `null` — indistinguishable from "this note does not exist here".
      async getLocal() {
        throw new Error('Database not initialized. Call initialize() first.');
      },
    });
    // Local holds the NEWER note. It must survive.
    localStore.set('doc1', {value: 'local-new', updatedAt: 2000});
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc1',
          exists: true,
          data: () => ({value: 'remote-STALE', updatedAt: 1000}),
        },
      },
    ]);
    await flush();
    // Pre-fix: `local` was null, so BOTH the LWW guard and the conflict
    // check (which live inside `if (local && data)`) were skipped and the
    // stale remote copy was upserted straight over the newer local note.
    expect(remoteUpsertCalls).toHaveLength(0);
    expect(localStore.get('doc1')?.value).toBe('local-new');
  });

  it('R9-46 — a doc skipped that way does not advance the sync cursor', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter({
      async getLocal() {
        throw new Error('Database not initialized. Call initialize() first.');
      },
    });
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc1',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 5000}),
        },
      },
    ]);
    await flush();
    // The change was never applied, so the query floor must NOT move past
    // it — otherwise a future reattach filters it out and the change is
    // lost for good. It has to come back on the next reattach.
    const cursor = await AsyncStorage.getItem('@sync_cursor_test:uid');
    expect(cursor).toBeNull();
  });

  it('R9-46 — a skipped doc is not lost when a LATER doc in the same batch is newer', async () => {
    // The withholding above only omits the skipped doc's own timestamp from
    // the batch max. A transient per-doc SQLite failure (the R9-49 class:
    // "database is locked" on one call, fine on the next) skips one doc
    // while a newer sibling in the SAME batch still advances the cursor
    // past it — and the next reattach's query floor filters it out for good.
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      async getLocal(id) {
        if (id === 'doc-old') throw new Error('database is locked');
        return localStore.get(id) ?? null;
      },
    });
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc-old',
          exists: true,
          data: () => ({value: 'never-applied', updatedAt: 1_000_000}),
        },
      },
      {
        type: 'modified',
        doc: {
          id: 'doc-new',
          exists: true,
          data: () => ({value: 'applied', updatedAt: 9_000_000}),
        },
      },
    ]);
    await flush();
    // The next reattach queries updatedAt >= floor. If that floor is past
    // doc-old, the change this device never took is gone forever.
    // (R9-106: measured on a real reattach, not derived from the cursor. The
    // cursor itself now follows doc-new; what holds the floor is the
    // persisted set of unsettled docs, which the cursor alone could only do
    // inside this one batch.)
    engine.stop();
    await engine.start('uid');
    const floor = mockCollections
      .get('users/uid/test')!
      .__whereClauses.find(c => c.field === 'updatedAt')?.value;
    expect(floor).toBeLessThanOrEqual(1_000_000);
  });

  it('applies a remote change newer than local', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter();
    localStore.set('doc1', {value: 'local', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc1',
          exists: true,
          data: () => ({value: 'remote-new', updatedAt: 2000}),
        },
      },
    ]);
    await flush();
    expect(remoteUpsertCalls).toHaveLength(1);
    expect(remoteUpsertCalls[0].data.value).toBe('remote-new');
    expect(localStore.get('doc1')?.value).toBe('remote-new');
  });
});

describe('tombstone propagation', () => {
  it('applies remote tombstone as applyRemoteDelete on local', async () => {
    // R9-179 — no initial bulk push: it would upload doc-x live, and its echo
    // would bring it back here after the tombstone (R9-126, not this test).
    await AsyncStorage.setItem('@sync_first_push_done:uid', '2');
    const engine = new SyncEngine();
    const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
    localStore.set('doc-x', {value: 'live', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid');
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc-x',
          exists: true,
          data: () => ({
            value: 'live',
            updatedAt: 2000,
            deleted: true,
            deletedAt: 2000,
          }),
        },
      },
    ]);
    await flush();
    expect(remoteDeleteCalls).toEqual(['doc-x']);
    expect(localStore.has('doc-x')).toBe(false);
  });
});

describe('initial bulk push', () => {
  it('queues every local row on first start for a uid', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('a', {value: 'a', updatedAt: 1});
    localStore.set('b', {value: 'b', updatedAt: 2});
    engine.register(adapter);
    await engine.start('uid-bulk');
    await drain();
    await engine.__flushForTests();
    const paths = mockDocSets.map(d => `${d.id}`);
    expect(paths.sort()).toEqual(['a', 'b']);
    // Versioned done-marker persisted so a second start skips the push.
    const flag = await AsyncStorage.getItem('@sync_first_push_done:uid-bulk');
    expect(flag).toBe('2');
  });

  it('skips bulk push when the per-uid flag holds the current version', async () => {
    await AsyncStorage.setItem('@sync_first_push_done:uid-bulk2', '2');
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('a', {value: 'a', updatedAt: 1});
    engine.register(adapter);
    await engine.start('uid-bulk2');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(0);
  });

  it('R9-257: una coleccion cuyo pullAllLocal falla se reintenta en el start siguiente, y solo ella', async () => {
    const uid = 'uid-257';
    const ok = makeAdapter();
    ok.localStore.set('a', {value: 'a', updatedAt: 1});
    let falla = true;
    const otra = makeAdapter({
      collection: 'otra',
      async pullAllLocal() {
        if (falla) {
          falla = false;
          throw new Error('SQLITE_BUSY');
        }
        return [{id: 'b', data: {value: 'b', updatedAt: 2}}];
      },
    });
    const subidas = () =>
      mockDocSets.map(d => `${d.path.split('/').pop()}/${d.id}`).sort();
    const arrancar = async () => {
      const engine = new SyncEngine();
      engine.register(ok.adapter);
      engine.register(otra.adapter);
      await engine.start(uid);
      await drain();
      await engine.__flushForTests();
      engine.stop();
      return {
        subidas: subidas(),
        flag: await AsyncStorage.getItem(`@sync_first_push_done:${uid}`),
        reintento: await AsyncStorage.getItem(`@sync_first_push_retry:${uid}`),
      };
    };
    const primera = await arrancar();
    const segunda = await arrancar();

    // Sin R9-257, el flag '2' se grababa igual y `otra/b` no subia nunca. Y
    // `test/a` sube una sola vez: el reintento no vuelve a subir lo que ya
    // subio (con su reloj, encima de una copia mas nueva, R9-126).
    expect({primera, segunda}).toEqual({
      primera: {subidas: ['test/a'], flag: '2', reintento: '["otra"]'},
      segunda: {subidas: ['otra/b', 'test/a'], flag: '2', reintento: null},
    });
  });

  it('R9-263: con la lectura del flag fallida, el bulk push no se repite entero', async () => {
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    const caso = async (uid: string, fallaFlag: boolean) => {
      const ok = makeAdapter();
      ok.localStore.set('a', {value: 'a', updatedAt: 1});
      const desde = mockDocSets.length;
      const subidas = () =>
        mockDocSets
          .slice(desde)
          .filter(d => d.path.startsWith(`users/${uid}/`))
          .map(d => `${d.path.split('/').pop()}/${d.id}`);
      const arrancar = async () => {
        const engine = new SyncEngine();
        engine.register(ok.adapter);
        await engine.start(uid);
        await drain();
        await engine.__flushForTests();
        await drain();
        engine.stop();
        await drain();
      };
      await arrancar();
      const primera = subidas();
      let fallidas = 0;
      if (fallaFlag) {
        getItemMock.mockImplementation((k: string) => {
          if (k === `@sync_first_push_done:${uid}` && fallidas === 0) {
            fallidas += 1;
            return Promise.reject(new Error('disco'));
          }
          return realGet(k);
        });
      }
      try {
        await arrancar();
      } finally {
        getItemMock.mockImplementation(realGet);
      }
      return {primera, segunda: subidas().slice(primera.length), fallidas};
    };
    const res = {
      sana: await caso('uid-263-sana', false),
      fallaFlag: await caso('uid-263-falla', true),
    };

    // Sin R9-263, `test/a` volvia a subir con su reloj (R9-126).
    expect(res).toEqual({
      sana: {primera: ['test/a'], segunda: [], fallidas: 0},
      fallaFlag: {
        primera: ['test/a'],
        segunda: [],
        fallidas: 1, // CONTROL: la lectura del flag fallo
      },
    });
  });

  it('re-pushes ONCE when the flag holds the legacy value (S78 healing)', async () => {
    // Pre-fix devices hold '1'; their queue silently dropped any entity
    // whose payload carried an undefined field, so the bulk push re-runs
    // to heal them (idempotent: stable ids + merge:true).
    await AsyncStorage.setItem('@sync_first_push_done:uid-heal', '1');
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('dropped', {value: 'finally-syncs', updatedAt: 1});
    engine.register(adapter);
    await engine.start('uid-heal');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets.map(d => d.id)).toEqual(['dropped']);
    const flag = await AsyncStorage.getItem('@sync_first_push_done:uid-heal');
    expect(flag).toBe('2');
  });

  it('honors a recorded opt-out permanently (skip marker)', async () => {
    await AsyncStorage.setItem('@sync_first_push_done:uid-optout', 'skip');
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('private', {value: 'stays-local', updatedAt: 1});
    engine.register(adapter);
    await engine.start('uid-optout');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(0);
  });

  it('R9-138 — la fila que sube el bulk push limpia la lapida vieja de la nube (deleted: false, deletedAt: null)', async () => {
    // R9-45 by the door of the bulk push. The cloud keeps a tombstone of a
    // natural-key id (a highlight removed on another phone, long ago), and
    // this phone holds the row again, newer. No `*ToRemote` writes `deleted`,
    // and `pushOne` merges: without the two keys the bulk push stamps, the
    // cloud's copy took the new value AND kept the tombstone, and every other
    // device read it as deleted. The tests above only look at the ids.
    const uid = 'uid-138';
    const T = Date.now() - 24 * 60 * 60 * 1000;
    const coll = mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
      __fire: (c: unknown[]) => void;
    };
    coll.__fire([
      {
        type: 'added',
        doc: {
          id: 'doc-reused',
          exists: true,
          data: () => ({
            value: 'v1',
            updatedAt: T,
            deleted: true,
            deletedAt: T,
          }),
        },
      },
    ]);
    const engine = new SyncEngine();
    const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
    // As an adapter's `pullAllLocal` returns it: no `deleted` key at all.
    localStore.set('doc-reused', {value: 'v2', updatedAt: T + 60 * 60 * 1000});
    engine.register(adapter);
    await engine.start(uid);
    await drain();
    await engine.__flushForTests();
    await drain();

    const cloud = (await coll.doc('doc-reused').get()).data() as Record<
      string,
      unknown
    >;
    expect({
      // CONTROL: la lapida llego por el listener y LWW no la aplico (lo local
      // es mas nuevo): la fila seguia viva cuando corrio el bulk push.
      lapidaEntregada: mockDelivered.some(
        d => d.id === 'doc-reused' && d.via === 'attach',
      ),
      borradosLocales: remoteDeleteCalls,
      subidas: mockDocSets.map(d => d.id), // CONTROL: el bulk push la subio
      nube: {
        value: cloud.value,
        deleted: cloud.deleted,
        deletedAt: cloud.deletedAt,
      },
    }).toEqual({
      lapidaEntregada: true,
      borradosLocales: [],
      subidas: ['doc-reused'],
      nube: {value: 'v2', deleted: false, deletedAt: null},
    });
  });
});

// R9-664 (a) y (c) — con el dueño del almacén sin poder saberse (la marca y
// la clave del reclamo nombran cuentas distintas, o no se pueden leer) lo
// editado sin sesion no se encolaba, y nada lo subia cuando su dueño volvia.
// Desconocido no es ninguno: queda retenido, y lo decide el «Migrar» del
// inicio de sesion que sigue (`adoptHeldWrites`), no lo que diga la marca.
describe('R9-664 — lo editado sin sesion con el dueño sin poder saberse', () => {
  const OWNER = '@local_store_owner_uid';
  const CLAIM = `${OWNER}:claiming`;
  const T = Date.now() - 60 * 60 * 1000;
  const subidas = (uid: string) =>
    mockDocSets
      .filter(d => d.path === `users/${uid}/test`)
      .map(d => d.id)
      .sort();
  const enDisco = async () =>
    (
      JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ) as Array<{
        uid: string;
        id: string;
      }>
    )
      .map(q => `${q.uid}:${q.id}`)
      .sort();
  const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
  const realGet = getItemMock.getMockImplementation()!;
  afterEach(() => {
    getItemMock.mockImplementation(realGet);
  });

  it('las dos claves distintas: se retiene a nombre de ninguna cuenta; la toma la cuenta del «Migrar», sea la de la marca o la del reclamo, y sin «Migrar» se suelta', async () => {
    const caso = async (
      modo:
        'migraLaDeLaMarca' | 'migraLaDelReclamo' | 'sinMigrar' | 'migraOtra',
    ) => {
      const marca = `uid-664-${modo}-marca`;
      const reclamo = `uid-664-${modo}-reclamo`;
      const entra = modo === 'migraLaDelReclamo' ? reclamo : marca;
      // Las dos ya hicieron su primer push: lo que suba es de la cola.
      await AsyncStorage.setItem(`@sync_first_push_done:${marca}`, '2');
      await AsyncStorage.setItem(`@sync_first_push_done:${reclamo}`, '2');
      await AsyncStorage.setItem(OWNER, marca);
      await AsyncStorage.setItem(CLAIM, reclamo);
      await AsyncStorage.removeItem('@sync_queue_v1');
      const {adapter, localStore} = makeAdapter();
      let e = new SyncEngine();
      e.register(adapter);
      const cuentaDeLaCola = await e.queueAccount();
      for (const id of ['n1', 'n2']) {
        const d = {value: id, updatedAt: T + 1000};
        localStore.set(id, d);
        e.queueWrite('test', id, d);
      }
      await drain();
      const retenido = await enDisco();
      // El proceso termina; el siguiente lee el disco.
      e = new SyncEngine();
      e.register(adapter);
      if (modo === 'migraOtra') e.adoptHeldWrites().settle('uid-664-otra');
      else if (modo !== 'sinMigrar') e.adoptHeldWrites().settle(entra);
      await e.start(entra);
      await drain();
      await e.__flushForTests();
      await drain();
      const r = {
        cuentaDeLaCola,
        retenido,
        marca: subidas(marca),
        reclamo: subidas(reclamo),
        queda: await enDisco(),
      };
      e.stop();
      await drain();
      return r;
    };
    const res = {
      migraLaDeLaMarca: await caso('migraLaDeLaMarca'),
      migraLaDelReclamo: await caso('migraLaDelReclamo'),
      sinMigrar: await caso('sinMigrar'),
      migraOtra: await caso('migraOtra'),
    };

    // Sin R9-664: cuentaDeLaCola null, nada retenido y nada sube en ningun
    // caso. Con «la marca nombra a la cuenta»: `sinMigrar` sube a la de la
    // marca, y `migraLaDelReclamo` no sube.
    const dos = ['n1', 'n2'];
    const retenido = ['(unknown):n1', '(unknown):n2'];
    const base = {cuentaDeLaCola: '(unknown)', retenido, queda: []};
    expect(res).toEqual({
      migraLaDeLaMarca: {...base, marca: dos, reclamo: []},
      migraLaDelReclamo: {...base, marca: [], reclamo: dos},
      sinMigrar: {...base, marca: [], reclamo: []},
      migraOtra: {...base, marca: [], reclamo: []},
    });
  });

  it('la marca ilegible dos veces: se retiene igual, y no queda fijado (leida despues, la escritura siguiente va a su dueño)', async () => {
    const ana = 'uid-664-ilegible';
    await AsyncStorage.setItem(`@sync_first_push_done:${ana}`, '2');
    await AsyncStorage.setItem(OWNER, ana);
    await AsyncStorage.removeItem(CLAIM);
    await AsyncStorage.removeItem('@sync_queue_v1');
    let lecturasFallidas = 0;
    getItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === OWNER) {
        lecturasFallidas += 1;
        throw new Error('marca ilegible');
      }
      return realGet(k, ...rest);
    });
    const {adapter, localStore} = makeAdapter();
    const e = new SyncEngine();
    e.register(adapter);
    const d1 = {value: 'n1', updatedAt: T + 1000};
    localStore.set('n1', d1);
    e.queueWrite('test', 'n1', d1);
    await drain();
    const conLaMarcaIlegible = {
      lecturasFallidas,
      cuentaDeLaCola: await e.queueAccount(),
      enDisco: await enDisco(),
    };
    getItemMock.mockImplementation(realGet);
    const d2 = {value: 'n2', updatedAt: T + 2000};
    localStore.set('n2', d2);
    e.queueWrite('test', 'n2', d2);
    await drain();

    // Sin R9-664: tras las dos lecturas fallidas la escritura se descartaba
    // (`enDisco: []`, cuentaDeLaCola null).
    expect({conLaMarcaIlegible, despues: await enDisco()}).toEqual({
      conLaMarcaIlegible: {
        lecturasFallidas: 2,
        cuentaDeLaCola: '(unknown)',
        enDisco: ['(unknown):n1'],
      },
      despues: ['(unknown):n1', `${ana}:n2`],
    });
  });

  it('lo retenido no pisa una escritura posterior del mismo doc que la cuenta ya tenia en cola, y reemplaza a una anterior', async () => {
    const ana = 'uid-664-orden';
    await AsyncStorage.setItem(`@sync_first_push_done:${ana}`, '2');
    const entrada = (
      uid: string,
      id: string,
      value: string,
      queuedAt: number,
    ) => ({
      uid,
      collection: 'test',
      id,
      data: {value, updatedAt: queuedAt, deleted: false, deletedAt: null},
      queuedAt,
      attempts: 0,
    });
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        entrada(ana, 'n1', 'de la cuenta, posterior', T + 2000),
        entrada('(unknown)', 'n1', 'retenida, anterior', T + 1000),
        entrada(ana, 'n2', 'de la cuenta, anterior', T + 1000),
        entrada('(unknown)', 'n2', 'retenida, posterior', T + 2000),
      ]),
    );
    const {adapter} = makeAdapter();
    const e = new SyncEngine();
    e.register(adapter);
    e.adoptHeldWrites().settle(ana);
    await e.start(ana);
    await drain();
    await e.__flushForTests();
    await drain();
    const subio = (id: string) =>
      mockDocSets
        .filter(d => d.path === `users/${ana}/test` && d.id === id)
        .map(d => (d.data as {value: string}).value);
    // Sin la guarda: «retenida, anterior» sube sobre la posterior de la cuenta.
    expect({n1: subio('n1'), n2: subio('n2'), queda: await enDisco()}).toEqual({
      n1: ['de la cuenta, posterior'],
      n2: ['retenida, posterior'],
      queda: [],
    });
    e.stop();
    await drain();
  });

  // R9-616 — el camino del LOTE. `queueWrites` gasta UN turno de la cadena del
  // dueño y UNA lectura (con su reintento) para todo el lote: cuando esa
  // lectura daba `null` no se encolaba NINGUNA entrada, y N `queueWrite`
  // sueltos perdían solo la primera. Lo de arriba fija la escritura suelta.
  it('R9-616: un LOTE (`queueWrites`) con la marca ilegible dos veces se retiene ENTERO, en su orden y con su lápida, y lo sube la cuenta del «Migrar»', async () => {
    const ana = 'uid-616-lote';
    await AsyncStorage.setItem(`@sync_first_push_done:${ana}`, '2');
    await AsyncStorage.setItem(OWNER, ana);
    await AsyncStorage.removeItem(CLAIM);
    await AsyncStorage.removeItem('@sync_queue_v1');
    const colaEnDisco = async () =>
      (
        JSON.parse(
          (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
        ) as Array<{uid: string; id: string; data: {deleted?: boolean}}>
      ).map(q => `${q.uid}:${q.id}${q.data.deleted === true ? ':lápida' : ''}`);
    let lecturasFallidas = 0;
    getItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === OWNER) {
        lecturasFallidas += 1;
        throw new Error('marca ilegible');
      }
      return realGet(k, ...rest);
    });
    const {adapter, localStore} = makeAdapter();
    let e = new SyncEngine();
    e.register(adapter);
    // Sin sesión y sin `start()`: el lote del plegado de notas (una fila que
    // queda, otra, y el borrado de un id viejo).
    const lote = ['l1', 'l2', 'l3'].map(id => ({
      collection: 'test',
      id,
      data: {value: id, updatedAt: T + 1000},
      ...(id === 'l3' ? {deleted: true} : {}),
    }));
    for (const w of lote) {
      if (!w.deleted) localStore.set(w.id, w.data);
    }
    e.queueWrites(lote);
    await drain();
    const conLaMarcaIlegible = {
      lecturasFallidas,
      enDisco: await colaEnDisco(),
    };
    getItemMock.mockImplementation(realGet);

    // El proceso termina; el siguiente lee el disco, y «Migrar» nombra a Ana.
    e = new SyncEngine();
    e.register(adapter);
    e.adoptHeldWrites().settle(ana);
    await e.start(ana);
    await drain();
    await e.__flushForTests();
    await drain();
    const subio = mockDocSets
      .filter(d => d.path === `users/${ana}/test`)
      .map(
        d =>
          `${d.id}${(d.data as {deleted?: boolean}).deleted === true ? ':lápida' : ''}`,
      )
      .sort();

    // Sin la pieza de R9-664 (`loadStoreOwner` da `null` tras las dos lecturas
    // fallidas): `enDisco: []` y `subio: []`, el lote entero perdido.
    expect({conLaMarcaIlegible, subio, queda: await colaEnDisco()}).toEqual({
      conLaMarcaIlegible: {
        // UNA lectura con su reintento para las tres entradas.
        lecturasFallidas: 2,
        enDisco: ['(unknown):l1', '(unknown):l2', '(unknown):l3:lápida'],
      },
      subio: ['l1', 'l2', 'l3:lápida'],
      queda: [],
    });
    e.stop();
    await drain();
  });

  // R9-740 (S198, P740b) — las dos claves de acuerdo en una cuenta que no es
  // la última que entró (el reclamo siguiente y el borrado de la marca no
  // llegaron): el dueño no se sabe, la misma regla que AuthContext.
  it('R9-740 — las claves de acuerdo en Ana y la última cuenta es otra o «(deleted)»: se retiene; la última es Ana o no está escrita: es de Ana; ilegible dos veces: se retiene', async () => {
    const LAST = '@auth_last_account_uid';
    const ana = 'uid-740-ana';
    const caso = async (ultima: string | null | 'ilegible') => {
      await AsyncStorage.setItem(OWNER, ana);
      await AsyncStorage.setItem(CLAIM, ana);
      if (ultima === null || ultima === 'ilegible') {
        await AsyncStorage.removeItem(LAST);
      } else {
        await AsyncStorage.setItem(LAST, ultima);
      }
      let lecturasFallidas = 0;
      if (ultima === 'ilegible') {
        getItemMock.mockImplementation(
          async (k: string, ...rest: unknown[]) => {
            if (k === LAST) {
              lecturasFallidas += 1;
              throw new Error('última ilegible');
            }
            return realGet(k, ...rest);
          },
        );
      }
      const cuenta = await new SyncEngine().queueAccount();
      getItemMock.mockImplementation(realGet);
      return ultima === 'ilegible' ? {cuenta, lecturasFallidas} : cuenta;
    };
    const res = {
      otra: await caso('uid-740-beto'),
      borrada: await caso('(deleted)'),
      ella: await caso(ana),
      sinEscribir: await caso(null),
      ilegible: await caso('ilegible'),
    };

    // Sin la pieza: las cinco dan Ana (la última cuenta no se lee).
    expect(res).toEqual({
      otra: '(unknown)',
      borrada: '(unknown)',
      ella: ana,
      sinEscribir: ana,
      ilegible: {cuenta: '(unknown)', lecturasFallidas: 2},
    });
  });
});

describe('R9-38 — lo editado sin sesion', () => {
  it('sube cuando vuelve la misma cuenta, en el mismo proceso o tras reiniciar; otra cuenta no se lo lleva; sin dueno no se encola', async () => {
    const T = Date.now() - 60 * 60 * 1000;
    const subidas = (uid: string) =>
      mockDocSets
        .filter(d => d.path === `users/${uid}/test`)
        .map(d => d.id)
        .sort();
    const caso = async (
      modo: 'mismoProceso' | 'reinicio' | 'otraCuenta' | 'sinDueno',
    ) => {
      const ana = `uid-38-${modo}`;
      const beto = `uid-38-${modo}-beto`;
      // Las dos cuentas ya hicieron su bulk push: lo que suba es de la cola.
      await AsyncStorage.setItem(`@sync_first_push_done:${ana}`, '2');
      await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
      if (modo === 'sinDueno') {
        await AsyncStorage.removeItem('@local_store_owner_uid');
      } else {
        await AsyncStorage.setItem('@local_store_owner_uid', ana);
      }
      const {adapter, localStore} = makeAdapter();
      let e = new SyncEngine();
      e.register(adapter);
      if (modo === 'mismoProceso') {
        await e.start(ana);
        await drain();
        e.stop();
        await drain();
      }
      // Sin sesion, tres notas.
      for (const id of ['n1', 'n2', 'n3']) {
        const d = {value: id, updatedAt: T + 1000};
        localStore.set(id, d);
        e.queueWrite('test', id, d);
      }
      await drain();
      const enDisco = (
        JSON.parse(
          (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
        ) as Array<{
          uid: string;
          id: string;
        }>
      )
        .filter(q => q.uid === ana)
        .map(q => q.id)
        .sort();
      if (modo !== 'mismoProceso') {
        // El proceso termina; el siguiente lee el disco.
        e = new SyncEngine();
        e.register(adapter);
      }
      await e.start(modo === 'otraCuenta' ? beto : ana);
      await drain();
      await e.__flushForTests();
      await drain();
      const r: Record<string, unknown> = {
        enDisco,
        ana: subidas(ana),
        beto: subidas(beto),
      };
      e.stop();
      await drain();
      if (modo === 'otraCuenta') {
        // Ana vuelve: lo suyo sigue en la cola, a su nombre.
        await e.start(ana);
        await drain();
        await e.__flushForTests();
        await drain();
        r.anaAlVolver = subidas(ana);
        e.stop();
        await drain();
      }
      return r;
    };
    const res = {
      mismoProceso: await caso('mismoProceso'),
      reinicio: await caso('reinicio'),
      otraCuenta: await caso('otraCuenta'),
      sinDueno: await caso('sinDueno'),
    };

    // Sin R9-38, `queueWrite` no hacia nada sin sesion: la cola quedaba vacia
    // y las tres notas no subian nunca (el bulk push ya estaba hecho).
    const tres = ['n1', 'n2', 'n3'];
    expect(res).toEqual({
      mismoProceso: {enDisco: tres, ana: tres, beto: []},
      reinicio: {enDisco: tres, ana: tres, beto: []},
      otraCuenta: {enDisco: tres, ana: [], beto: [], anaAlVolver: tres},
      sinDueno: {enDisco: [], ana: [], beto: []},
    });
  });

  it('va a la cuenta de la ultima sesion, en el orden en que se edito aunque el dueno se lea despacio, y a ninguna tras borrar la cuenta', async () => {
    const T = Date.now() - 60 * 60 * 1000;
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    const enCola = async () =>
      (
        JSON.parse(
          (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
        ) as Array<{
          uid: string;
          id: string;
          data: {value: string};
        }>
      )
        .filter(q => q.uid.startsWith('uid-38b-') || q.uid === '(deleted)')
        .map(q => `${q.uid}:${q.id}:${q.data.value}`)
        .sort();
    const nubeValue = async (uid: string, id: string) => {
      const snap = await mockCollections
        .get(`users/${uid}/test`)!
        .doc(id)
        .get();
      return snap.exists ? (snap.data() as {value: string}).value : null;
    };
    const escribir = (
      e: SyncEngine,
      localStore: Map<string, unknown>,
      id: string,
      value: string,
      updatedAt: number,
    ) => {
      const d = {value, updatedAt};
      localStore.set(id, d);
      e.queueWrite('test', id, d);
    };

    // 1. El dueno se leyo (Ana) y despues entra Beto (AuthContext le reclama
    //    el almacen): lo que se edita tras su stop() espera a Beto.
    await AsyncStorage.setItem('@sync_first_push_done:uid-38b-beto', '2');
    await AsyncStorage.setItem('@local_store_owner_uid', 'uid-38b-ana');
    const a = makeAdapter();
    const e1 = new SyncEngine();
    e1.register(a.adapter);
    e1.__setOnlineForTests(false);
    escribir(e1, a.localStore, 'n1', 'de ana', T + 1000);
    await drain();
    await AsyncStorage.setItem('@local_store_owner_uid', 'uid-38b-beto');
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    await e1.start('uid-38b-beto');
    await drain();
    e1.stop();
    escribir(e1, a.localStore, 'n2', 'de beto', T + 2000);
    await drain();
    const cambioDeDueno = await enCola();
    await AsyncStorage.removeItem('@sync_queue_v1');

    // 2. La lectura del dueno tarda: mientras, entra Ana y reedita x, que sube.
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    getItemMock.mockImplementation((k: string) => {
      if (k !== '@local_store_owner_uid') return realGet(k);
      const foto = realGet(k);
      return puerta.then(() => foto);
    });
    let lento: unknown;
    const b = makeAdapter();
    const e2 = new SyncEngine();
    e2.register(b.adapter);
    try {
      await AsyncStorage.setItem('@sync_first_push_done:uid-38b-lenta', '2');
      await AsyncStorage.setItem('@local_store_owner_uid', 'uid-38b-lenta');
      escribir(e2, b.localStore, 'x', 'viejo', T + 1000);
      escribir(e2, b.localStore, 'y', 'y', T + 1000);
      await drain();
      await e2.start('uid-38b-lenta');
      await drain();
      escribir(e2, b.localStore, 'x', 'nuevo', T + 2000);
      await drain();
      const antes = mockDocSets.filter(
        s => s.path === 'users/uid-38b-lenta/test',
      ).length;
      abrir();
      await drain();
      lento = {
        subidasAntes: antes, // CONTROL: nada subio mientras se leia
        nubeX: await nubeValue('uid-38b-lenta', 'x'),
        nubeY: await nubeValue('uid-38b-lenta', 'y'),
      };
    } finally {
      abrir();
      getItemMock.mockImplementation(realGet);
      e2.stop();
      await drain();
    }

    // 3. La cuenta duena se borro: nada espera a nadie.
    const c = makeAdapter();
    const e3 = new SyncEngine();
    e3.register(c.adapter);
    await AsyncStorage.setItem('@local_store_owner_uid', 'uid-38b-borrada');
    e3.forgetStoreOwner();
    escribir(e3, c.localStore, 'z', 'z', T + 1000);
    await drain();
    // Y en el proceso siguiente, con el marcador que deja `deleteAccount`.
    await AsyncStorage.setItem('@local_store_owner_uid', '(deleted)');
    const e4 = new SyncEngine();
    e4.register(c.adapter);
    escribir(e4, c.localStore, 'z2', 'z2', T + 2000);
    await drain();
    const olvidado = await enCola();

    // Sin el dueno que dice el start(), n2 esperaba a Ana: sus ediciones sin
    // sesion subian a la nube de Ana cuando ella volviera. Sin la cadena, x
    // «nuevo» subia y salia de la cola antes de que «viejo» entrara, y
    // «viejo» subia despues, encima.
    expect({cambioDeDueno, lento, olvidado}).toEqual({
      cambioDeDueno: ['uid-38b-ana:n1:de ana', 'uid-38b-beto:n2:de beto'],
      lento: {subidasAntes: 0, nubeX: 'nuevo', nubeY: 'y'},
      olvidado: [],
    });
  });
});

describe('engine boundary sanitization (Sprint 78 + R9-50)', () => {
  it('nullifies undefined fields before the Firestore set so the write lands', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-clean');
    // Simulates a payload that skipped its builder's nullifyUndefined —
    // pre-S78 this wedged the queue until the entry was DROPPED.
    engine.queueWrite('test', 'doc-u', {
      value: 'kept',
      note: undefined,
      meta: {label: undefined, ok: true},
      updatedAt: 100,
    } as unknown as object);
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    const data = mockDocSets[0].data as Record<string, unknown>;
    // R9-50 — the KEY has to survive as an explicit null: `pushOne` writes
    // with `{merge: true}`, under which an omitted key means "keep whatever
    // the server has", making an optional field impossible to unset.
    expect('note' in data).toBe(true);
    expect(data.note).toBeNull();
    expect(data.meta).toEqual({label: null, ok: true});
    expect(Object.values(data).includes(undefined)).toBe(false);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('R9-45 — a live write clears a previous tombstone (deleted: false)', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-tombstone');

    // Delete, let it actually reach Firestore, then re-create the SAME id —
    // highlights key on the verseId, a reusable natural key, so this is the
    // ordinary "unhighlight, then highlight the verse again later" flow.
    engine.queueDelete('test', 'doc-reused', {value: 'v1', updatedAt: 100});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    expect(mockDocSets[0].data).toMatchObject({deleted: true});

    engine.queueWrite('test', 'doc-reused', {value: 'v2', updatedAt: 200});
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(2);
    const resurrected = mockDocSets[1].data as Record<string, unknown>;
    // Pre-fix the second write omitted `deleted`, and `{merge: true}` left
    // the doc carrying the new value AND the old tombstone — every other
    // device read it as deleted, permanently.
    expect(resurrected.value).toBe('v2');
    expect(resurrected.deleted).toBe(false);
    expect(resurrected.deletedAt).toBeNull();
  });
});

describe('subscribe + state', () => {
  it('notifies subscribers on isActive transition', async () => {
    const engine = new SyncEngine();
    const seenStates: boolean[] = [];
    engine.subscribe(s => seenStates.push(s.isActive));
    await engine.start('uid-state');
    expect(seenStates).toContain(true);
    engine.stop();
    expect(seenStates).toContain(false);
  });
});

describe('offline behavior', () => {
  it('does not push while offline and flushes when back online', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-net');
    await flush();
    engine.__setOnlineForTests(false);
    engine.queueWrite('test', 'doc-net', {value: 'queued', updatedAt: 500});
    await drain();
    await engine.__flushForTests();
    // Bulk push runs at start; that may have queued empty (no local rows).
    // The new offline write should still be queued, not pushed.
    const queue = engine.__getQueueForTests();
    expect(queue.some(q => q.id === 'doc-net')).toBe(true);
    const offlineSets = mockDocSets.filter(d => d.id === 'doc-net');
    expect(offlineSets).toHaveLength(0);
    // Back online: setOnline triggers flush internally.
    engine.__setOnlineForTests(true);
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets.some(d => d.id === 'doc-net')).toBe(true);
  });
});

describe('queue persistence', () => {
  const persistedEntry = (uid: string, id: string) => ({
    uid,
    collection: 'test',
    id,
    data: {value: 'from-disk', updatedAt: 1, deleted: false},
    queuedAt: 0,
    attempts: 0,
  });

  it('hydrates a previously persisted queue on start', async () => {
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([persistedEntry('uid-persist', 'persisted')]),
    );
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-persist');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets.some(d => d.id === 'persisted')).toBe(true);
  });

  it('R9-22 — never drains a PREVIOUS user’s queue into the account signed in now', async () => {
    // Ana queued offline, then signed out; Beto signs into the same phone.
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([persistedEntry('uid-ana', 'juan-3-16')]),
    );
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-beto');
    await drain();
    await engine.__flushForTests();
    // Pre-fix `pushOne` wrote it against whatever uid was active NOW, so
    // Ana's write landed under users/uid-beto — and for the natural-key
    // adapters a parked tombstone deleted Beto's row on all his devices.
    expect(mockDocSets).toHaveLength(0);
    // …and Beto isn't told he has work pending that he can't resolve.
    expect(engine.getState().pendingWrites).toBe(0);
  });

  it('R9-22 — Ana’s parked write survives and flushes when Ana returns', async () => {
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([persistedEntry('uid-ana', 'juan-3-16')]),
    );
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-beto');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(0);

    // Beto signs out, Ana signs back in on the same phone.
    engine.stop();
    await engine.start('uid-ana');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    expect(mockDocSets[0].path).toContain('uid-ana');
    expect(mockDocSets[0].id).toBe('juan-3-16');
  });

  it('R9-22 — two accounts can hold a pending write for the SAME natural-key id', async () => {
    // memoryCards key on the verseKey and highlights on the verseId, both
    // stable across users — so the dedupe key has to include the uid or one
    // account's write silently replaces the other's in the queue.
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        persistedEntry('uid-ana', 'Juan/3/16'),
        persistedEntry('uid-beto', 'Juan/3/16'),
      ]),
    );
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-beto');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets).toHaveLength(1);
    expect(mockDocSets[0].path).toContain('uid-beto');
    // Ana's entry is untouched, still parked for her.
    const raw = await AsyncStorage.getItem('@sync_queue_v1');
    expect(JSON.parse(raw!)).toEqual([
      expect.objectContaining({uid: 'uid-ana', id: 'Juan/3/16'}),
    ]);
  });

  // R9-137 — the test above seeds both entries through `hydrate`, which never
  // goes through `upsertQueueEntry`: the uid in ITS dedupe key had no test.
  // Without it, the write Beto queues for the same natural-key id takes the
  // slot of Ana's parked one, and hers never goes up, with no error.
  describe('R9-137 — el dedupe de la cola es por cuenta', () => {
    const parked = async () => {
      await AsyncStorage.setItem(
        '@sync_queue_v1',
        JSON.stringify([persistedEntry('uid-ana', 'Juan/3/16')]),
      );
    };
    const queueOf = (engine: SyncEngine) =>
      engine
        .__getQueueForTests()
        .map(q => `${q.uid}:${(q.data as unknown as TestEntity).value}`);
    const pushes = () =>
      mockDocSets.map(d => `${d.path}/${d.id}=${(d.data as TestEntity).value}`);
    /** Ana signs back in on the same phone: what goes up for her. */
    const anaReturns = async (engine: SyncEngine) => {
      engine.stop();
      mockDocSets.length = 0;
      await AsyncStorage.setItem('@sync_first_push_done:uid-ana', '2');
      await engine.start('uid-ana');
      await drain();
      await engine.__flushForTests();
      await drain();
      return pushes();
    };

    it('una edicion en vivo de Beto del mismo versiculo no reemplaza la escritura aparcada de Ana', async () => {
      await parked();
      // No initial bulk push: only the live write is looked at.
      await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
      const engine = new SyncEngine();
      const {adapter} = makeAdapter();
      engine.register(adapter);
      await engine.start('uid-beto');
      await drain();
      const antes = queueOf(engine);

      engine.queueWrite('test', 'Juan/3/16', {value: 'de-beto', updatedAt: 2});
      await drain();
      const deBeto = pushes();
      const despues = queueOf(engine);
      const deAna = await anaReturns(engine);

      // Sin el uid en el dedupe: `despues` [] y `deAna` []. La escritura de
      // Ana se fue con la de Beto.
      expect({antes, deBeto, despues, deAna}).toEqual({
        antes: ['uid-ana:from-disk'], // CONTROL: aparcada, sin subir
        deBeto: ['users/uid-beto/test/Juan~3~16=de-beto'],
        despues: ['uid-ana:from-disk'],
        deAna: ['users/uid-ana/test/Juan~3~16=from-disk'],
      });
    });

    it('el bulk push inicial de Beto tampoco', async () => {
      await parked();
      const engine = new SyncEngine();
      const {adapter, localStore} = makeAdapter();
      localStore.set('Juan/3/16', {value: 'fila-de-beto', updatedAt: 2});
      engine.register(adapter);
      await engine.start('uid-beto');
      await drain();
      await engine.__flushForTests();
      await drain();
      const deBeto = pushes();
      const despues = queueOf(engine);
      const deAna = await anaReturns(engine);

      expect({deBeto, despues, deAna}).toEqual({
        // CONTROL: el bulk push corrio y subio la fila de Beto.
        deBeto: ['users/uid-beto/test/Juan~3~16=fila-de-beto'],
        despues: ['uid-ana:from-disk'],
        deAna: ['users/uid-ana/test/Juan~3~16=from-disk'],
      });
    });
  });

  it('R9-22 — drops a pre-fix entry that carries no owner uid', async () => {
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        {
          collection: 'test',
          id: 'legacy',
          data: {value: 'from-disk', updatedAt: 1},
          queuedAt: 0,
          attempts: 0,
        },
      ]),
    );
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-whoever');
    await drain();
    await engine.__flushForTests();
    // There is no way to tell whose it was; the local change it represents
    // is already applied locally and is not lost by dropping it.
    expect(mockDocSets).toHaveLength(0);
    // It must actually be GONE, not merely un-pushed: the flush-time owner
    // filter would keep an un-droppable entry parked in the queue forever,
    // which is what this assertion distinguishes.
    expect(engine.__getQueueForTests()).toHaveLength(0);
    const raw = await AsyncStorage.getItem('@sync_queue_v1');
    expect(JSON.parse(raw!)).toEqual([]);
  });
});

describe('flush reliability — same-tick double queueWrite (Sprint 47)', () => {
  it('drains a write queued while a flush is already in flight', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-reflush');
    await flush();

    // Mimic MemoryDeckContext.reviewCard: two queueWrites in the SAME tick.
    // The first triggers a flush() that snapshots [memoryCards]; the second
    // hits the flushInFlight guard and its own flush() returns early. Before
    // Sprint 47 the second write sat queued until an external trigger.
    engine.queueWrite('test', 'doc-a', {value: 'a', updatedAt: 1});
    engine.queueWrite('test', 'doc-b', {value: 'b', updatedAt: 2});

    // Let the in-flight flush + the residual re-flush drain — NO forced
    // __flushForTests, so this exercises the real internal re-trigger.
    for (let k = 0; k < 5; k++) await flush();

    expect(mockDocSets.map(d => d.id)).toEqual(
      expect.arrayContaining(['doc-a', 'doc-b']),
    );
    expect(engine.__getQueueForTests()).toHaveLength(0);
    engine.stop();
  });
});

// =============================================================
// Sprint 43 — conflict detection + resolution
// =============================================================

function fireRemote(uid: string, changes: unknown[]): void {
  const coll = mockCollections.get(`users/${uid}/test`);
  if (!coll) throw new Error(`mock collection not registered for ${uid}`);
  (coll as MockCollRef & {__fire: (c: unknown[]) => void}).__fire(changes);
}

function fireRemoteError(uid: string, err: Error): void {
  const coll = mockCollections.get(`users/${uid}/test`);
  if (!coll) throw new Error(`mock collection not registered for ${uid}`);
  (coll as MockCollRef & {__fireError: (e: Error) => void}).__fireError(err);
}

describe('conflict detection — within window + differing material fields', () => {
  it('records a conflict instead of applying LWW', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-c', {value: 'local-text', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-cf');
    fireRemote('uid-cf', [
      {
        type: 'modified',
        doc: {
          id: 'doc-c',
          exists: true,
          data: () => ({value: 'remote-text', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    expect(remoteUpsertCalls).toHaveLength(0);
    expect(localStore.get('doc-c')?.value).toBe('local-text');
    const conflicts = engine.__getConflictsForTests();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].collection).toBe('test');
    expect(conflicts[0].docId).toBe('doc-c');
    expect(conflicts[0].differingFields).toEqual(['value']);
  });
});

describe('conflict detection — null/undefined treated as equal', () => {
  // Real-world case observed in live verification: SQLite NULL surfaces
  // as `null` from the adapter while an absent Firestore field surfaces
  // as `undefined`. Both mean "no value"; the engine must not flag this
  // as a material difference.
  it('treats local null and remote undefined as the same value', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-nu', {
      value: null as unknown as string,
      updatedAt: 1000,
    });
    engine.register(adapter);
    await engine.start('uid-nu');
    fireRemote('uid-nu', [
      {
        type: 'modified',
        doc: {
          id: 'doc-nu',
          exists: true,
          // value field absent in remote → `undefined` after destructure
          data: () => ({updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
  });
});

describe('conflict detection — within window but matching material fields', () => {
  it('does not record a conflict (no material diff)', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-m', {value: 'same', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-match');
    fireRemote('uid-match', [
      {
        type: 'modified',
        doc: {
          id: 'doc-m',
          exists: true,
          data: () => ({value: 'same', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
    // Remote is newer → LWW applies it.
    expect(remoteUpsertCalls).toHaveLength(1);
  });
});

describe('conflict detection — outside window', () => {
  it('falls through to plain LWW even if material fields differ', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-o', {value: 'local', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-out');
    fireRemote('uid-out', [
      {
        type: 'modified',
        doc: {
          id: 'doc-o',
          exists: true,
          // 60s later — well outside the 30s window
          data: () => ({value: 'remote', updatedAt: 61000}),
        },
      },
    ]);
    await flush();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
    expect(remoteUpsertCalls).toHaveLength(1);
    expect(remoteUpsertCalls[0].data.value).toBe('remote');
  });
});

describe('conflict detection — adapter opts out via empty material fields', () => {
  it('is treated as plain LWW when getMaterialFields returns []', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => [],
    });
    localStore.set('doc-no', {value: 'local', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-opt');
    fireRemote('uid-opt', [
      {
        type: 'modified',
        doc: {
          id: 'doc-no',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
    expect(remoteUpsertCalls).toHaveLength(1);
  });
});

describe('conflict detection — second remote write replaces the existing conflict', () => {
  it('keeps a single conflict with the latest remoteVersion', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-r', {value: 'local', updatedAt: 1000});
    // R9-179 — no initial bulk push: while its upload of doc-r is in flight,
    // the SDK shows it on top of the cloud and holds the remote writes back.
    await AsyncStorage.setItem('@sync_first_push_done:uid-rep', '2');
    engine.register(adapter);
    await engine.start('uid-rep');
    fireRemote('uid-rep', [
      {
        type: 'modified',
        doc: {
          id: 'doc-r',
          exists: true,
          data: () => ({value: 'remote-v1', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    fireRemote('uid-rep', [
      {
        type: 'modified',
        doc: {
          id: 'doc-r',
          exists: true,
          data: () => ({value: 'remote-v2', updatedAt: 1010}),
        },
      },
    ]);
    await flush();
    const conflicts = engine.__getConflictsForTests();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].remoteVersion.value).toBe('remote-v2');
  });
});

describe('resolveConflict — keepMine', () => {
  it('queues a write with local value stamped to now', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-km', {value: 'local', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-km');
    fireRemote('uid-km', [
      {
        type: 'modified',
        doc: {
          id: 'doc-km',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    const [conflict] = engine.__getConflictsForTests();
    expect(conflict).toBeDefined();
    await engine.resolveConflict(conflict.id, 'keepMine');
    await drain();
    await engine.__flushForTests();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
    const pushed = mockDocSets.find(d => d.id === 'doc-km');
    expect(pushed).toBeDefined();
    expect((pushed!.data as {value: string}).value).toBe('local');
  });
});

describe('resolveConflict — keepTheirs', () => {
  it('applies remote locally without queueing a push', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-kt', {value: 'local', updatedAt: 1000});
    // No initial bulk push, so the assertion below is clean. R9-179 — draining
    // it is not enough: while its upload of doc-kt is in flight the SDK holds
    // the remote write back, and keepTheirs finds it still queued (R9-161).
    await AsyncStorage.setItem('@sync_first_push_done:uid-kt', '2');
    engine.register(adapter);
    await engine.start('uid-kt');
    const setsBefore = mockDocSets.length;
    fireRemote('uid-kt', [
      {
        type: 'modified',
        doc: {
          id: 'doc-kt',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    const [conflict] = engine.__getConflictsForTests();
    await engine.resolveConflict(conflict.id, 'keepTheirs');
    await flush();
    expect(localStore.get('doc-kt')?.value).toBe('remote');
    expect(remoteUpsertCalls.some(c => c.data.value === 'remote')).toBe(true);
    // No new doc set for doc-kt (the value was already on Firestore).
    const newSets = mockDocSets
      .slice(setsBefore)
      .filter(d => d.id === 'doc-kt');
    expect(newSets).toHaveLength(0);
  });
});

describe('resolveConflict — merge', () => {
  it('applies merged value locally + queues a push', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-mg', {value: 'local', updatedAt: 1000});
    // R9-179 — no initial bulk push: its flush, still in flight, would hold
    // the lock when the merge's push is due.
    await AsyncStorage.setItem('@sync_first_push_done:uid-mg', '2');
    engine.register(adapter);
    await engine.start('uid-mg');
    fireRemote('uid-mg', [
      {
        type: 'modified',
        doc: {
          id: 'doc-mg',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    const [conflict] = engine.__getConflictsForTests();
    await engine.resolveConflict(conflict.id, 'merge', {
      value: 'merged',
      updatedAt: 9999, // overridden by resolveConflict to Date.now()
    });
    await drain();
    await engine.__flushForTests();
    expect(localStore.get('doc-mg')?.value).toBe('merged');
    expect(remoteUpsertCalls.some(c => c.data.value === 'merged')).toBe(true);
    const pushed = mockDocSets.find(
      d => d.id === 'doc-mg' && (d.data as {value: string}).value === 'merged',
    );
    expect(pushed).toBeDefined();
  });
});

describe('stop() clears conflicts', () => {
  it('drops the in-memory conflicts list when the engine stops', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-st', {value: 'local', updatedAt: 1000});
    engine.register(adapter);
    await engine.start('uid-st');
    fireRemote('uid-st', [
      {
        type: 'modified',
        doc: {
          id: 'doc-st',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    expect(engine.__getConflictsForTests()).toHaveLength(1);
    engine.stop();
    expect(engine.__getConflictsForTests()).toHaveLength(0);
  });
});

describe('onSnapshot error handling — sign-out race (permission-denied downgrade)', () => {
  // AuthContext.signOut() now calls engine.stop() before invalidating the
  // Firebase Auth token, but the native listener teardown is still async
  // under the hood — a permission-denied error can arrive here a beat
  // after stop() already removed the collection from `unsubs`. That must
  // be logged quietly (warn), not as a real error, so sign-out doesn't
  // flash a red LogBox toast for an expected, harmless race.
  it('downgrades a snapshot error to a warning when the listener was already torn down', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-race');
    await flush();

    engine.stop();
    fireRemoteError(
      'uid-race',
      Object.assign(new Error('denied'), {
        code: 'firestore/permission-denied',
      }),
    );

    expect(loggerErrorSpy).not.toHaveBeenCalled();
    expect(loggerWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('after teardown'),
      expect.objectContaining({collection: 'test'}),
    );
  });

  it('still logs as a real error when the listener is genuinely still active', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-real-error');
    await flush();

    // No stop() here — the engine still considers this listener live, so
    // a permission-denied is a genuine problem, not a sign-out artifact.
    fireRemoteError(
      'uid-real-error',
      Object.assign(new Error('denied'), {
        code: 'firestore/permission-denied',
      }),
    );

    expect(loggerErrorSpy).toHaveBeenCalledWith(
      'SyncEngine: snapshot error',
      expect.any(Error),
      expect.objectContaining({collection: 'test'}),
    );
    expect(loggerWarnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('after teardown'),
      expect.anything(),
    );
  });
});

describe('attachListener — stop() racing an in-flight cursor load', () => {
  // register()'s fire-and-forget attachListener() awaits an AsyncStorage
  // read (loadCursor) before it ever calls onSnapshot(). If stop() lands
  // during that await, attachListener must not resurrect a live listener
  // for an engine that's now stopped — that would defeat AuthContext.
  // signOut's ordering fix via a different path (see SyncEngine.ts
  // attachListener's `uidAtAttach` check).
  it('does not attach a listener if stop() runs while loadCursor is pending', async () => {
    const engine = new SyncEngine();
    await engine.start('uid-race-attach'); // no adapters registered yet

    const {adapter, remoteUpsertCalls} = makeAdapter();

    // AsyncStorage.getItem is ALREADY a jest.fn() (the official
    // async-storage jest mock) — wrapping it in jest.spyOn()/mockRestore()
    // does not cleanly restore its default implementation in this setup.
    // mockImplementationOnce needs no restore: it self-expires after
    // exactly one call and the mock's real default implementation (set at
    // module load) takes back over automatically.
    let resolveGetItem!: (v: string | null) => void;
    const pending = new Promise<string | null>(res => {
      resolveGetItem = res;
    });
    (AsyncStorage.getItem as jest.Mock).mockImplementationOnce(() => pending);

    engine.register(adapter); // synchronously reaches the pending getItem
    await flush();

    engine.stop(); // races the in-flight attach
    resolveGetItem(null);
    await flush();
    await flush();

    // Without the uidAtAttach guard, onSnapshot would have registered a
    // live callback here and this fire would reach the adapter.
    fireRemote('uid-race-attach', [
      {
        type: 'added',
        doc: {
          id: 'doc-after-race',
          exists: true,
          data: () => ({value: 'x', updatedAt: 1}),
        },
      },
    ]);
    await flush();

    expect(remoteUpsertCalls).toHaveLength(0);
  });
});

describe('R9-163 — el cursor de Ana que se leia al salir no queda en la sesion de Beto', () => {
  // `loadCursor` guardaba en el cache lo que leia DESPUES de su `await`, sin
  // mirar de quien era la sesion, y en la rama de R9-35 borraba la clave del
  // `this.uid` de ese momento. Las dos necesitan la lectura del cursor de Ana
  // EN VUELO al hacer `stop()`: sin eso pasarian por la razon trivial.
  const restoreStorage: Array<() => void> = [];
  afterEach(() => {
    while (restoreStorage.length > 0) restoreStorage.pop()!();
  });

  /** Retiene la lectura de UNA clave hasta que la prueba la suelte. */
  function holdGetItem(key: string): {release: () => void; hits: string[]} {
    const mock = AsyncStorage.getItem as unknown as jest.Mock;
    const real = mock.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const hits: string[] = [];
    mock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === key) {
        hits.push(k);
        await gate;
      }
      return real(k, ...rest);
    });
    restoreStorage.push(() => mock.mockImplementation(real));
    return {release, hits};
  }

  async function anaReadingHerCursor(anaCursor: number) {
    await AsyncStorage.setItem(
      cursorStorageKey('test', 'uid-ana'),
      String(anaCursor),
    );
    const engine = new SyncEngine();
    const {adapter, remoteUpsertCalls} = makeAdapter();
    engine.register(adapter);
    const held = holdGetItem(cursorStorageKey('test', 'uid-ana'));
    const anaStart = engine.start('uid-ana');
    for (let i = 0; i < 20 && held.hits.length === 0; i++) await flush();
    // El caso se armo: la lectura del cursor de Ana esta en vuelo.
    expect(held.hits).toHaveLength(1);
    return {engine, remoteUpsertCalls, held, anaStart};
  }

  it('el primer enganche de Beto sale con SU piso, y un doc suyo de hace 1 hora baja', async () => {
    const anaCursor = Date.now() - 60_000;
    const {engine, remoteUpsertCalls, held, anaStart} =
      await anaReadingHerCursor(anaCursor);
    engine.stop();
    held.release();
    await anaStart;
    await drain();

    await engine.start('uid-beto');
    await drain();
    const betoColl = mockCollections.get('users/uid-beto/test')!;
    const betoFloor = betoColl.__whereClauses[0]?.value;
    const betoCachedCursor = engine.__getCursorForTests('test');
    fireRemote('uid-beto', [
      {
        type: 'added',
        doc: {
          id: 'b-viejo',
          exists: true,
          data: () => ({value: 'de-beto', updatedAt: Date.now() - 3_600_000}),
        },
      },
    ]);
    await drain();

    // Sin el arreglo: el cursor de Ana quedaba en el cache, el piso de Beto
    // salia en `cursorAna - 5 min` y b-viejo no bajaba.
    expect({
      betoFloor,
      betoCachedCursor,
      betoOldDocApplied: remoteUpsertCalls.some(c => c.id === 'b-viejo'),
    }).toEqual({betoFloor: 0, betoCachedCursor: 0, betoOldDocApplied: true});
  });

  it('el cursor de Ana fechado en el futuro (R9-35) se borra bajo SU clave, no bajo la de Beto', async () => {
    const betoCursor = Date.now() - 60_000;
    await AsyncStorage.setItem(
      cursorStorageKey('test', 'uid-beto'),
      String(betoCursor),
    );
    const {engine, held, anaStart} = await anaReadingHerCursor(
      Date.now() + 24 * 3_600_000,
    );
    engine.stop();
    // Beto ya es la sesion cuando vuelve la lectura de Ana.
    const betoStart = engine.start('uid-beto');
    held.release();
    await anaStart;
    await betoStart;
    await drain();

    // Sin el arreglo: se borraba el cursor de Beto (su proximo arranque relee
    // la coleccion entera) y el de Ana, envenenado, seguia en disco.
    expect({
      ana: await AsyncStorage.getItem(cursorStorageKey('test', 'uid-ana')),
      beto: await AsyncStorage.getItem(cursorStorageKey('test', 'uid-beto')),
    }).toEqual({ana: null, beto: String(betoCursor)});
  });
});

describe('exportLocalData', () => {
  it('returns per-adapter row counts (only non-empty)', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('a', {value: 'a', updatedAt: 1});
    localStore.set('b', {value: 'b', updatedAt: 2});
    engine.register(adapter);
    const data = await engine.exportLocalData();
    expect(data).toEqual([{collection: 'test', count: 2}]);
  });

  it('R9-265: una coleccion cuyo pullAllLocal falla sale como no leida, no se omite', async () => {
    const engine = new SyncEngine();
    engine.register(makeAdapter().adapter);
    engine.register(
      makeAdapter({
        collection: 'otra',
        async pullAllLocal() {
          throw new Error('SQLITE_BUSY');
        },
      }).adapter,
    );
    // Sin R9-265, `otra` no aparecia: con `test` vacia, el total 0 decia al
    // dialogo de migracion que no habia nada que preguntar.
    expect(await engine.exportLocalData()).toEqual([
      {collection: 'otra', count: 0, unread: true},
    ]);
  });
});

describe('queueSkipNextBulkPush', () => {
  it('persists the skip marker without queueing local rows', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('only-local', {value: 'x', updatedAt: 1});
    engine.register(adapter);
    engine.queueSkipNextBulkPush();
    await engine.start('uid-skip');
    await drain();
    await engine.__flushForTests();
    expect(mockDocSets.filter(d => d.id === 'only-local')).toHaveLength(0);
    // Sprint 78 — opt-outs record a distinct marker so the versioned
    // healing re-push can never override the user's choice.
    const flag = await AsyncStorage.getItem('@sync_first_push_done:uid-skip');
    expect(flag).toBe('skip');
  });

  // R9-268 — el skip que deja un inicio de sesion que no pregunto porque
  // esperaba a una cuenta: es para cualquier OTRA que ese inicio produzca.
  it('R9-268 — con `except`, la cuenta esperada no lo toma (su retry list sigue) y cualquier otra si', async () => {
    const caso = async (uid: string) => {
      const esperada = `uid-268-esperada-${uid}`;
      const entra = uid === 'esperada' ? esperada : `uid-268-${uid}`;
      // La esperada ya hizo su primer push, y le quedo una coleccion por subir.
      await AsyncStorage.setItem(`@sync_first_push_done:${esperada}`, '2');
      await AsyncStorage.setItem(
        `@sync_first_push_retry:${esperada}`,
        JSON.stringify(['test']),
      );
      const engine = new SyncEngine();
      const {adapter, localStore} = makeAdapter();
      localStore.set('only-local', {value: 'x', updatedAt: 1});
      engine.register(adapter);
      const skip = engine.queueSkipNextBulkPush(null, esperada);
      await engine.start(entra);
      await drain();
      await engine.__flushForTests();
      await drain();
      const r = {
        subio: mockDocSets.filter(d => d.path === `users/${entra}/test`).length,
        flag: await AsyncStorage.getItem(`@sync_first_push_done:${entra}`),
      };
      // El que lo pidio lo suelta cuando la cuenta esperada entro.
      skip.settle(null);
      engine.stop();
      await flush();
      return r;
    };
    // Sin `except`: la esperada lo toma (`subio: 0`, `flag: 'skip'`).
    expect({
      esperada: await caso('esperada'),
      otra: await caso('otra'),
    }).toEqual({
      esperada: {subio: 1, flag: '2'},
      otra: {subio: 0, flag: 'skip'},
    });
  });

  // R9-692 — el skip no anula la lista de reintento (R9-257) de un push que la
  // cuenta ya hizo, si el almacen era suyo cuando se pidio el skip. La prueba
  // de punta a punta: `s197-r9-692-skip-lista-reintento.test.tsx`.
  it('R9-692 — con el almacen de la cuenta al pedir el skip (en disco y para quien lo pide) y su flag en 2, su lista sube; sin el 2, o con otro dueño, no', async () => {
    const caso = async (
      nombre: string,
      o: {
        flag: string | null;
        duenoAlPedir: string | null;
        reclamo?: string;
        duenoAlArrancar?: string;
        // El dueño que sabe quien pide el skip (AuthContext); sin dar, el del disco.
        conocido?: string | null;
      },
    ) => {
      const uid = `uid-692-${nombre}`;
      const dueno = (v: string | null) => (v === 'la cuenta' ? uid : v);
      if (o.flag) {
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, o.flag);
      }
      await AsyncStorage.setItem(
        `@sync_first_push_retry:${uid}`,
        JSON.stringify(['test']),
      );
      const alPedir = dueno(o.duenoAlPedir);
      if (alPedir)
        await AsyncStorage.setItem('@local_store_owner_uid', alPedir);
      if (o.reclamo) {
        await AsyncStorage.setItem(
          '@local_store_owner_uid:claiming',
          o.reclamo,
        );
      }
      const engine = new SyncEngine();
      const {adapter, localStore} = makeAdapter();
      localStore.set('only-local', {value: 'x', updatedAt: 1});
      engine.register(adapter);
      engine.queueSkipNextBulkPush(
        uid,
        undefined,
        o.conocido === undefined ? alPedir : dueno(o.conocido),
      );
      // El inicio de sesion reclama el almacen para la cuenta antes de su
      // `start()`: cuenta el dueño de cuando se pidio el skip.
      if (o.duenoAlArrancar) {
        const d = dueno(o.duenoAlArrancar)!;
        await AsyncStorage.setItem('@local_store_owner_uid:claiming', d);
        await AsyncStorage.setItem('@local_store_owner_uid', d);
      }
      await engine.start(uid);
      await drain();
      await engine.__flushForTests();
      await drain();
      const r = {
        subio: mockDocSets.filter(d => d.path === `users/${uid}/test`).length,
        flag: await AsyncStorage.getItem(`@sync_first_push_done:${uid}`),
        lista: await AsyncStorage.getItem(`@sync_first_push_retry:${uid}`),
      };
      engine.stop();
      await flush();
      await AsyncStorage.clear();
      return r;
    };
    expect({
      suyo: await caso('suyo', {flag: '2', duenoAlPedir: 'la cuenta'}),
      suyoYaReclamado: await caso('suyoYaReclamado', {
        flag: '2',
        duenoAlPedir: 'la cuenta',
        duenoAlArrancar: 'la cuenta',
      }),
      deOtraQueLaCuentaReclama: await caso('deOtra', {
        flag: '2',
        duenoAlPedir: 'otra-cuenta',
        duenoAlArrancar: 'la cuenta',
      }),
      desconocido: await caso('desconocido', {
        flag: '2',
        duenoAlPedir: 'la cuenta',
        reclamo: 'otra-cuenta',
      }),
      deNadie: await caso('deNadie', {flag: '2', duenoAlPedir: null}),
      discoSiMemoriaDesconocido: await caso('memDesconocido', {
        flag: '2',
        duenoAlPedir: 'la cuenta',
        conocido: null,
      }),
      discoSiMemoriaOtra: await caso('memOtra', {
        flag: '2',
        duenoAlPedir: 'la cuenta',
        conocido: 'otra-cuenta',
      }),
      sinPushHecho: await caso('sinPush', {
        flag: null,
        duenoAlPedir: 'la cuenta',
      }),
      conElUnoDeAntes: await caso('uno', {
        flag: '1',
        duenoAlPedir: 'la cuenta',
      }),
    }).toEqual({
      suyo: {subio: 1, flag: '2', lista: null},
      suyoYaReclamado: {subio: 1, flag: '2', lista: null},
      deOtraQueLaCuentaReclama: {subio: 0, flag: 'skip', lista: '["test"]'},
      desconocido: {subio: 0, flag: 'skip', lista: '["test"]'},
      deNadie: {subio: 0, flag: 'skip', lista: '["test"]'},
      discoSiMemoriaDesconocido: {subio: 0, flag: 'skip', lista: '["test"]'},
      discoSiMemoriaOtra: {subio: 0, flag: 'skip', lista: '["test"]'},
      sinPushHecho: {subio: 0, flag: 'skip', lista: '["test"]'},
      conElUnoDeAntes: {subio: 0, flag: 'skip', lista: '["test"]'},
    });
  });

  it('R9-692 — el skip de un borrado de cuenta no sube la lista, aunque el almacen fuera de la cuenta que entra', async () => {
    const uid = 'uid-692-borrado';
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      `@sync_first_push_retry:${uid}`,
      JSON.stringify(['test']),
    );
    await AsyncStorage.setItem('@local_store_owner_uid', uid);
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('only-local', {value: 'x', updatedAt: 1});
    engine.register(adapter);
    engine.queueSkipAfterAccountDeletion();
    engine.queueSkipNextBulkPush(uid);
    await engine.start(uid);
    await drain();
    await engine.__flushForTests();
    await drain();
    expect({
      subio: mockDocSets.filter(d => d.path === `users/${uid}/test`).length,
      flag: await AsyncStorage.getItem(`@sync_first_push_done:${uid}`),
      lista: await AsyncStorage.getItem(`@sync_first_push_retry:${uid}`),
    }).toEqual({subio: 0, flag: 'skip', lista: '["test"]'});
    engine.stop();
  });

  it('R9-268 — initialBulkPushOver: hecho o declinado si; sin flag, con el `1` de antes o ilegible, no', async () => {
    const engine = new SyncEngine();
    const flag = (uid: string) => `@sync_first_push_done:${uid}`;
    await AsyncStorage.setItem(flag('u268-hecho'), '2');
    await AsyncStorage.setItem(flag('u268-declinado'), 'skip');
    await AsyncStorage.setItem(flag('u268-viejo'), '1');
    const leido = {
      hecho: await engine.initialBulkPushOver('u268-hecho'),
      declinado: await engine.initialBulkPushOver('u268-declinado'),
      viejo: await engine.initialBulkPushOver('u268-viejo'),
      sinFlag: await engine.initialBulkPushOver('u268-sin-flag'),
    };
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    getItemMock.mockImplementation(async () => {
      throw new Error('disco');
    });
    const ilegible = await engine.initialBulkPushOver('u268-hecho');
    getItemMock.mockImplementation(realGet);
    expect({...leido, ilegible}).toEqual({
      hecho: true,
      declinado: true,
      viejo: false,
      sinFlag: false,
      ilegible: false,
    });
  });
});

describe('fetchResolvedConflicts (Sprint 49)', () => {
  it('returns [] when the engine is inactive (no uid)', async () => {
    const engine = new SyncEngine();
    expect(await engine.fetchResolvedConflicts()).toEqual([]);
  });

  it('reads + maps the audit log from users/{uid}/conflicts', async () => {
    const engine = new SyncEngine();
    await engine.start('uid-conf');
    mockCollDocs.set('users/uid-conf/conflicts', [
      {
        id: 'favorites__fav_1',
        data: {
          id: 'favorites__fav_1',
          collection: 'favorites',
          docId: 'fav_1',
          choice: 'keepTheirs',
          differingFields: ['note'],
          resolvedAt: 1700,
          detectedAt: 1690,
        },
      },
      {
        id: 'notes__n1',
        data: {
          id: 'notes__n1',
          collection: 'notes',
          docId: 'n1',
          choice: 'merge',
          differingFields: ['text'],
          resolvedAt: 1800,
          detectedAt: 1790,
        },
      },
    ]);
    const recs = await engine.fetchResolvedConflicts();
    expect(recs).toHaveLength(2);
    expect(recs.map(r => r.choice).sort()).toEqual(['keepTheirs', 'merge']);
  });

  it('skips docs missing a resolution (no resolvedAt / choice)', async () => {
    const engine = new SyncEngine();
    await engine.start('uid-conf2');
    mockCollDocs.set('users/uid-conf2/conflicts', [
      {id: 'good', data: {choice: 'keepMine', resolvedAt: 10}},
      {id: 'half', data: {choice: 'keepMine'}}, // no resolvedAt
      {id: 'foreign', data: {somethingElse: true}}, // not an audit doc
    ]);
    const recs = await engine.fetchResolvedConflicts();
    expect(recs).toHaveLength(1);
    expect(recs[0].choice).toBe('keepMine');
  });

  it('bounds the read with orderBy(resolvedAt desc) + a generous limit', async () => {
    const engine = new SyncEngine();
    await engine.start('uid-conf3');
    mockCollDocs.set('users/uid-conf3/conflicts', [
      {id: 'a', data: {choice: 'keepMine', resolvedAt: 10}},
    ]);
    await engine.fetchResolvedConflicts();
    const coll = mockCollections.get('users/uid-conf3/conflicts');
    expect(coll?.orderBy).toHaveBeenCalledWith('resolvedAt', 'desc');
    expect(coll?.limit).toHaveBeenCalledWith(500);
  });
});

// =============================================================
// Quota hardening — incremental sync cursor
// =============================================================
//
// Before this change, attachListener opened an UNFILTERED onSnapshot on
// the whole collection: every reattach re-delivered (and re-billed) every
// existing doc. Now each collection persists a cursor (highest `updatedAt`
// observed) and attaches with `where('updatedAt', '>=', cursor - margin)`.

describe('quota hardening — cursor: brand-new user/device (empty cursor)', () => {
  it('queries with floor 0 (no filter effect) and receives every existing doc', async () => {
    const engine = new SyncEngine();
    const {adapter, remoteUpsertCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-newuser');

    const coll = mockCollections.get('users/uid-newuser/test')!;
    expect(coll.where).toHaveBeenCalledWith('updatedAt', '>=', 0);

    // A brand-new user's FULL real history arrives in one batch — some of
    // it genuinely old (this is the "your account already has a year of
    // data" case, not just "you have zero data").
    fireRemote('uid-newuser', [
      {
        type: 'added',
        doc: {
          id: 'old-1',
          exists: true,
          data: () => ({value: 'a', updatedAt: 1000}),
        },
      },
      {
        type: 'added',
        doc: {
          id: 'old-2',
          exists: true,
          data: () => ({value: 'b', updatedAt: 5000}),
        },
      },
      {
        type: 'added',
        doc: {
          id: 'new-1',
          exists: true,
          data: () => ({value: 'c', updatedAt: 999999}),
        },
      },
    ]);
    await flush();

    expect(remoteUpsertCalls.map(c => c.id).sort()).toEqual([
      'new-1',
      'old-1',
      'old-2',
    ]);
  });
});

describe('quota hardening — cursor: reconnection with an already-advanced cursor', () => {
  it('attaches with floor = cursor - safety margin, not 0', async () => {
    const uid = 'uid-reconnect';
    const priorCursor = 10_000_000;
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(priorCursor),
    );

    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start(uid);

    const coll = mockCollections.get(`users/${uid}/test`)!;
    expect(coll.where).toHaveBeenCalledWith(
      'updatedAt',
      '>=',
      priorCursor - CURSOR_SAFETY_MARGIN_MS,
    );
  });

  it('only delivers docs at/after the floor — older docs are never even seen', async () => {
    const uid = 'uid-reconnect2';
    const priorCursor = 10_000_000;
    const floor = priorCursor - CURSOR_SAFETY_MARGIN_MS;
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(priorCursor),
    );

    const engine = new SyncEngine();
    const {adapter, remoteUpsertCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      // Well below the floor — a doc from long before this reattach.
      {
        type: 'added',
        doc: {
          id: 'ancient',
          exists: true,
          data: () => ({value: 'x', updatedAt: 1}),
        },
      },
      // Inside the safety margin (below the cursor, at/above the floor) —
      // deliberately re-delivered rather than risking a lost write.
      {
        type: 'added',
        doc: {
          id: 'within-margin',
          exists: true,
          data: () => ({value: 'y', updatedAt: floor + 1}),
        },
      },
      // Genuinely new since the cursor was set.
      {
        type: 'added',
        doc: {
          id: 'genuinely-new',
          exists: true,
          data: () => ({value: 'z', updatedAt: priorCursor + 5000}),
        },
      },
    ]);
    await flush();

    const ids = remoteUpsertCalls.map(c => c.id);
    expect(ids).not.toContain('ancient');
    expect(ids).toContain('within-margin');
    expect(ids).toContain('genuinely-new');
  });
});

describe('quota hardening — cursor: reinstall / new device', () => {
  it('a device with no persisted cursor still recovers the FULL real history for an account that another device already synced', async () => {
    const uid = 'uid-shared-account';

    // Device 1 has been syncing for a while — its cursor is far advanced.
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(50_000_000),
    );

    // Device 2 (reinstall / new phone) never wrote that key — its
    // AsyncStorage is genuinely empty for this collection. Model that by
    // removing just the cursor key, exactly what a fresh install looks
    // like: the account (uid) has history, but THIS device doesn't have
    // a cursor for it yet.
    await AsyncStorage.removeItem(cursorStorageKey('test', uid));

    const engine = new SyncEngine();
    const {adapter, remoteUpsertCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start(uid);

    const coll = mockCollections.get(`users/${uid}/test`)!;
    expect(coll.where).toHaveBeenCalledWith('updatedAt', '>=', 0);

    // The account's full year-old history arrives — none of it should be
    // excluded just because SOME other device's cursor is far ahead.
    fireRemote(uid, [
      {
        type: 'added',
        doc: {
          id: 'year-old-note',
          exists: true,
          data: () => ({value: 'old note', updatedAt: 100}),
        },
      },
      {
        type: 'added',
        doc: {
          id: 'six-months-old',
          exists: true,
          data: () => ({value: 'older note', updatedAt: 20_000_000}),
        },
      },
    ]);
    await flush();

    expect(remoteUpsertCalls.map(c => c.id).sort()).toEqual([
      'six-months-old',
      'year-old-note',
    ]);
  });
});

describe('quota hardening — cursor advancement', () => {
  it('advances to the highest updatedAt applied from a remote change, and persists it', async () => {
    const uid = 'uid-advance';
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'added',
        doc: {
          id: 'doc-a',
          exists: true,
          data: () => ({value: 'a', updatedAt: 3000}),
        },
      },
      {
        type: 'added',
        doc: {
          id: 'doc-b',
          exists: true,
          data: () => ({value: 'b', updatedAt: 7000}),
        },
      },
    ]);
    await flush();

    expect(engine.__getCursorForTests('test')).toBe(7000);
    const persisted = await AsyncStorage.getItem(cursorStorageKey('test', uid));
    expect(persisted).toBe('7000');
  });

  it('advances even when the remote change is an LWW-ignored echo of this device’s own write', async () => {
    const uid = 'uid-echo';
    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter();
    // Local already holds this value (as if this device just wrote it and
    // is now seeing its own write reflected back through the listener).
    localStore.set('doc-echo', {value: 'mine', updatedAt: 8000});
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-echo',
          exists: true,
          data: () => ({value: 'mine', updatedAt: 8000}),
        },
      },
    ]);
    await flush();

    // LWW correctly treats this as a no-op (remote is not newer)…
    expect(remoteUpsertCalls).toHaveLength(0);
    // …but the cursor must still advance, or every future reattach would
    // keep re-reading this doc forever.
    expect(engine.__getCursorForTests('test')).toBe(8000);
  });

  it('never moves the cursor backward when an older doc is re-delivered after a newer one', async () => {
    const uid = 'uid-noregress';
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'added',
        doc: {
          id: 'newer',
          exists: true,
          data: () => ({value: 'n', updatedAt: 9000}),
        },
      },
    ]);
    await flush();
    expect(engine.__getCursorForTests('test')).toBe(9000);

    fireRemote(uid, [
      {
        type: 'added',
        doc: {
          id: 'older',
          exists: true,
          data: () => ({value: 'o', updatedAt: 500}),
        },
      },
    ]);
    await flush();
    expect(engine.__getCursorForTests('test')).toBe(9000);
  });
});

describe('quota hardening — cursor withholds pending conflicts, resolveConflict settles them', () => {
  it('does not advance the cursor for a doc that is still an unresolved conflict', async () => {
    const uid = 'uid-cursor-conflict';
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-c', {value: 'local-text', updatedAt: 1000});
    engine.register(adapter);
    await engine.start(uid);
    // loadCursor already ran during attach (defaults to 0).
    expect(engine.__getCursorForTests('test')).toBe(0);

    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-c',
          exists: true,
          data: () => ({value: 'remote-text', updatedAt: 1005}),
        },
      },
    ]);
    await flush();

    expect(engine.__getConflictsForTests()).toHaveLength(1);
    // The conflicting doc's own timestamp must NOT have advanced the
    // cursor — otherwise a future reattach's query floor could exclude
    // this still-unresolved doc before the user ever sees it again.
    expect(engine.__getCursorForTests('test')).toBe(0);
  });

  it('advances the cursor once the conflict is resolved (keepTheirs)', async () => {
    const uid = 'uid-cursor-conflict2';
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-c2', {value: 'local-text', updatedAt: 1000});
    // R9-179 — no initial bulk push: with its upload of doc-c2 still queued,
    // keepTheirs pushes theirs re-stamped (R9-161) and the cursor jumps to now.
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-c2',
          exists: true,
          data: () => ({value: 'remote-text', updatedAt: 1005}),
        },
      },
    ]);
    await flush();
    const [conflict] = engine.__getConflictsForTests();
    expect(conflict).toBeDefined();

    await engine.resolveConflict(conflict.id, 'keepTheirs');
    await flush();

    expect(engine.__getCursorForTests('test')).toBe(1005);
  });
});

describe('quota hardening — cursor change does not break 30s conflict detection', () => {
  it('still detects a within-window material-field conflict after a reattach with an advanced cursor', async () => {
    const uid = 'uid-cursor-and-conflict';
    // Simulate a reconnect with an already-advanced cursor, far below the
    // incoming change's timestamp (so the mock query lets it through).
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(100));

    const engine = new SyncEngine();
    const {adapter, localStore, remoteUpsertCalls} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-live', {value: 'local', updatedAt: 500_000});
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-live',
          // 5s later — well within the 30s conflict window.
          data: () => ({value: 'remote', updatedAt: 505_000}),
          exists: true,
        },
      },
    ]);
    await flush();

    expect(remoteUpsertCalls).toHaveLength(0);
    const conflicts = engine.__getConflictsForTests();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].docId).toBe('doc-live');
  });
});

describe('R9-33 — retry backoff y la senal de descarte', () => {
  it('no quema los 8 intentos en una rafaga de flushes', async () => {
    // Pre-fix `queuedAt` se escribia en 3 sitios y no se leia en ninguno, asi
    // que los 8 intentos se gastaban tan rapido como algo llamara a flush():
    // la sonda del ledger los agoto en 1 ms. Un corte de red de unos minutos,
    // con el flush periodico solo, bastaba para perder la escritura.
    mockSetShouldFail = true;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    engine.queueWrite('test', 'doc1', {value: 'no se pierde', updatedAt: 100});
    await flush();
    for (let i = 0; i < 12; i++) {
      await engine.__flushForTests();
      await flush();
    }
    // Sigue en la cola: la espera la protegio de su propio reintento.
    expect(engine.__getQueueForTests()).toHaveLength(1);
    expect(engine.getState().droppedWrites).toBe(0);
    // Y un solo intento real, no doce.
    expect(engine.__getQueueForTests()[0].attempts).toBe(1);
  });

  it('se rinde solo cuando las esperas pasan de verdad, y LO DICE', async () => {
    mockSetShouldFail = true;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    engine.queueWrite('test', 'doc1', {value: 'se pierde', updatedAt: 100});
    await flush();

    // Cada intento con una hora de por medio: supera cualquier ventana.
    const realNow = Date.now();
    const nowSpy = jest.spyOn(Date, 'now');
    for (let i = 0; i < 10; i++) {
      nowSpy.mockReturnValue(realNow + i * 60 * 60 * 1000);
      await engine.__flushForTests();
      await flush();
    }
    nowSpy.mockRestore();

    expect(engine.__getQueueForTests()).toHaveLength(0);
    // Lo que faltaba: pendingWrites cae a 0 igual, asi que el indicador de
    // Ajustes pasaba a «Sincronizado hace un momento» en el mismo instante en
    // que el motor tiraba la escritura. Por eso hace falta un contador aparte.
    expect(engine.getState().pendingWrites).toBe(0);
    expect(engine.getState().droppedWrites).toBe(1);
    // Y sobrevive a un reinicio: un aviso que el usuario no llego a ver no es
    // un aviso.
    expect(await AsyncStorage.getItem('@sync_dropped_uid')).toBe('1');
  });

  it('el aviso de una cuenta no sobrevive a su cierre de sesion', async () => {
    await AsyncStorage.setItem('@sync_dropped_uid-ana', '2');
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-ana');
    await flush();
    expect(engine.getState().droppedWrites).toBe(2);

    // `stop()` ya limpia los cursores y los conflictos por esto mismo: son
    // estado por-uid y no pueden quedar vivos para la cuenta siguiente. El
    // contador de descartes nacio despues y se quedo fuera de esa lista.
    // Ajustes lo pinta en cuanto `user` pasa a ser Beto, y `start('uid-beto')`
    // es asincrona (dos lecturas de AsyncStorage), asi que hay un render con
    // la sesion de Beto y el aviso de Ana.
    engine.stop();
    expect(engine.getState().droppedWrites).toBe(0);

    // Y sigue siendo de Ana: al volver ella, el aviso vuelve con ella.
    await engine.start('uid-ana');
    await flush();
    expect(engine.getState().droppedWrites).toBe(2);
  });

  it('el aviso se limpia solo cuando el usuario lo reconoce', async () => {
    await AsyncStorage.setItem('@sync_dropped_uid', '3');
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await flush();
    expect(engine.getState().droppedWrites).toBe(3);
    await engine.acknowledgeDroppedWrites();
    expect(engine.getState().droppedWrites).toBe(0);
    expect(await AsyncStorage.getItem('@sync_dropped_uid')).toBeNull();
  });
});

describe('R9-148 — el flush del tick periodico reintenta lo que vencio su espera', () => {
  // Desde R9-33, el tick de 60 s es lo unico que reintenta una entrada cuando
  // vence su espera sin que pase otra cosa. Sin el, una escritura que falla
  // una vez queda parada hasta el proximo arranque, o hasta que se edite ese
  // documento. Solo el `setInterval` es falso: el arnes vive de `setImmediate`
  // y de los plazos reales.
  let nowSpy: jest.SpyInstance | null = null;
  afterEach(() => {
    jest.useRealTimers();
    nowSpy?.mockRestore();
    nowSpy = null;
  });

  it('una escritura que fallo una vez sube con el tick, sin ninguna otra llamada', async () => {
    jest.useFakeTimers({
      doNotFake: [
        'Date',
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
      ],
    });
    mockSetShouldFail = true;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    engine.queueWrite('test', 'doc1', {value: 'no se queda', updatedAt: 100});
    await drain();
    const trasFallo = {
      cola: engine.__getQueueForTests().length,
      intentos: engine.__getQueueForTests()[0]?.attempts,
    };
    mockSetShouldFail = false;
    // La espera del primer reintento (30 s) ya vencio; nada mas pasa.
    const realNow = Date.now();
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(realNow + 31_000);
    await drain();
    const antesDelTick = engine.__getQueueForTests().length;
    jest.advanceTimersByTime(60_000);
    await drain();

    expect({
      trasFallo,
      antesDelTick,
      cola: engine.__getQueueForTests().length,
      subidas: mockDocSets.map(s => s.id),
    }).toEqual({
      trasFallo: {cola: 1, intentos: 1},
      // Control: sin el tick, nada la reintenta.
      antesDelTick: 1,
      cola: 0,
      subidas: ['doc1'],
    });
    engine.stop();
  });
});

describe('R9-182 — cuando el motor se rinde, la reversion del rechazo no borra la copia local', () => {
  // El SDK muestra el `set()` en el acto y, al rechazarlo, lo retira de su
  // vista: si la nube no tiene el doc, sale de la query como `removed`. Mientras
  // la escritura sigue en la cola la guarda de R9-176 lo cubre, pero el rechazo
  // llega al flush ANTES que la reversion (el orden del SDK de JS, el que modela
  // el mock), asi que tras el octavo la escritura ya no esta en la cola, la
  // lectura dice «no existe» y se borraba la fila local.
  const HOUR = 60 * 60 * 1000;

  /** Sube `nuevo` con todos los `set()` rechazados hasta que el motor se
   *  rinde (R9-33). Devuelve lo que entrego el listener en el ultimo intento. */
  async function rechazarHastaRendirse(
    engine: SyncEngine,
    localStore: Map<string, SyncEntity<TestEntity>>,
  ): Promise<{colaAntes: unknown[]; entregasUltimo: string[]}> {
    const T0 = Date.now() - 60_000;
    mockSetShouldFail = true;
    localStore.set('nuevo', {value: 'mio', updatedAt: T0});
    engine.queueWrite('test', 'nuevo', {value: 'mio', updatedAt: T0});
    await drain();
    const realNow = Date.now();
    const nowSpy = jest.spyOn(Date, 'now');
    let colaAntes: unknown[] = [];
    let desde = 0;
    for (let i = 1; i <= 7; i++) {
      nowSpy.mockReturnValue(realNow + i * HOUR);
      colaAntes = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
      desde = mockDelivered.length;
      await engine.__flushForTests();
      await drain();
    }
    nowSpy.mockRestore();
    mockSetShouldFail = false;
    return {
      colaAntes,
      entregasUltimo: mockDelivered
        .slice(desde)
        .filter(d => d.id === 'nuevo')
        .map(d => `${d.type}/${d.via}`),
    };
  }

  it('la nube no tiene el doc y el servidor rechaza sus 8 subidas: la copia local se queda', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await drain();
    const r = await rechazarHastaRendirse(engine, localStore);
    // Pre-fix: `local: null` y `borrados: ['nuevo']`. El aviso de R9-33 solo
    // decia que el cambio no habia subido.
    expect({
      ...r,
      cola: engine.__getQueueForTests().length,
      droppedWrites: engine.getState().droppedWrites,
      local: localStore.get('nuevo')?.value ?? null,
      borrados: remoteDeleteCalls,
    }).toEqual({
      // Control del mecanismo: el octavo intento, y su reversion como `removed`.
      colaAntes: [['nuevo', 7]],
      entregasUltimo: ['added/echo', 'removed/revert'],
      cola: 0,
      droppedWrites: 1,
      local: 'mio',
      borrados: [],
    });
    engine.stop();
  });

  it('si la nube tenia el doc, la reversion es un `modified`, y un borrado de verdad posterior del otro telefono se aplica como siempre', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await drain();
    const ayer = {value: 'de ayer', updatedAt: Date.now() - 24 * HOUR};
    fireRemote('uid', [
      {type: 'modified', doc: {id: 'nuevo', exists: true, data: () => ayer}},
    ]);
    await drain();
    const r = await rechazarHastaRendirse(engine, localStore);
    fireRemote('uid', [
      {type: 'removed', doc: {id: 'nuevo', exists: true, data: () => ayer}},
    ]);
    await drain();
    await drain();
    // Si la espera de la reversion solo la terminara un `removed`, seguia
    // armada y este borrado de verdad no se aplicaba: la fila quedaba aqui y
    // no en la nube.
    expect({
      ...r,
      local: localStore.get('nuevo')?.value ?? null,
      borrados: remoteDeleteCalls,
    }).toEqual({
      colaAntes: [['nuevo', 7]],
      entregasUltimo: ['modified/echo', 'modified/revert'],
      local: null,
      borrados: ['nuevo'],
    });
    engine.stop();
  });

  it('tras rendirse, si la misma version vuelve a subir y despues el otro telefono la borra de verdad, se borra aqui', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await drain();
    await rechazarHastaRendirse(engine, localStore);
    // Control: la copia local sobrevivio al descarte (la primera prueba).
    const antes = localStore.get('nuevo')?.value ?? null;
    // Un re-push de la fila tal como esta guardada: su eco trae el mismo
    // `updatedAt` que la escritura descartada.
    const mio = localStore.get('nuevo')!;
    engine.queueWrite('test', 'nuevo', {...mio});
    await drain();
    await drain();
    const subida = mockDocSets.filter(d => d.id === 'nuevo').length;
    fireRemote('uid', [
      {type: 'removed', doc: {id: 'nuevo', exists: true, data: () => mio}},
    ]);
    await drain();
    await drain();
    // Si la reversion no terminara la espera, el eco de la misma version
    // tampoco (es la excepcion), y este borrado de verdad no se aplicaba.
    expect({
      antes,
      subida,
      local: localStore.get('nuevo')?.value ?? null,
      borrados: remoteDeleteCalls,
    }).toEqual({antes: 'mio', subida: 1, local: null, borrados: ['nuevo']});
    engine.stop();
  });
});

describe('R9-34 — la rama de error no puede hacer retroceder la cola', () => {
  it('una reedicion durante el push en vuelo sobrevive al fallo', async () => {
    mockSetShouldFail = true;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    // R9-198 — la sesion ya recibio el primer snapshot del servidor: sin eso
    // v1 espera en la cola, v2 la reemplaza ahi y no hay push en vuelo.
    await flush();

    // La carrera EXACTA: `queueWrite` llama a `void this.flush()` de forma
    // sincrona, y `flush()` corre hasta su primer `await` —el de `pushOne`—
    // antes de devolver. Asi que al volver de esta linea el push YA esta en
    // vuelo y `items` ya quedo capturado con v1.
    //
    // Ojo: no metas un `await flush()` aqui. El primer intento fallaria, y el
    // backoff que R9-33 acaba de introducir dejaria la entrada NO vencida, asi
    // que el `flush()` siguiente saldria por `flushableCount() === 0` sin
    // empujar nada — no habria push en vuelo y la prueba pasaria con el bug
    // puesto. Es lo que le pasaba a la primera version de esta prueba.
    engine.queueWrite('test', 'doc1', {value: 'v1', updatedAt: 1000});
    // Reedicion mientras ese pushOne sigue en vuelo.
    engine.queueWrite('test', 'doc1', {value: 'v2-REEDITADO', updatedAt: 2000});
    await flush();

    // Control de que la carrera ocurrio de verdad (R9-114): el UNICO push que
    // salio llevaba v1, y fallo, con v2 ya en la cola. `attempts === 1` solo no
    // lo dice: la reedicion estrena `attempts: 0`, y su propio push fallido
    // tambien la deja en 1. Con un `flush()` que arrancara despues de la
    // reedicion (diferido), el push seria el de v2, no habria carrera, y la
    // asercion de abajo pasaria con R9-34 revertido. `mockDocSets` no sirve:
    // solo anota los `set()` que el servidor tomo.
    const pushed = mockCollections
      .get('users/uid/test')!
      .doc('doc1')
      .set.mock.calls.map(([data]) => (data as {value: string}).value);
    expect(pushed).toEqual(['v1']);
    expect(engine.__getQueueForTests()[0].attempts).toBe(1);

    // Pre-fix la rama de error escribia `{...item}` —el snapshot tomado al
    // empezar el flush— encima de la entrada nueva, asi que ni un reintento
    // con exito podia subir ya la edicion nueva: retrocedia la cola misma.
    const queued = engine.__getQueueForTests();
    expect(queued).toHaveLength(1);
    expect((queued[0].data as unknown as {value: string}).value).toBe(
      'v2-REEDITADO',
    );
  });
});

describe('R9-11 — la rama de EXITO tampoco puede tragarse una reedicion', () => {
  // Gemelo de R9-34, pero en la rama comun: los push normalmente FUNCIONAN, asi
  // que esta es la que se dispara de verdad. La rama de exito borraba de la cola
  // por `uid+collection+id` sin mirar version, de modo que la entrada NUEVA se
  // eliminaba como si se hubiera subido ella.
  //
  // La carrera se monta igual que la de R9-34 reescrita: `queueWrite` llama a
  // `void this.flush()` de forma SINCRONA y `flush()` corre hasta su primer
  // `await` —el de `pushOne`— antes de devolver el control, asi que al volver de
  // la primera linea el push ya esta en vuelo e `items` ya quedo capturado. NO
  // metas un `await` entre las dos llamadas o no hay carrera ninguna.
  async function settle(): Promise<void> {
    // El re-flush de la cola del final de `flush()` es fire-and-forget, asi que
    // hace falta mas de un turno para que la segunda subida aterrice.
    for (let i = 0; i < 5; i++) await flush();
  }
  /** R9-198 — la sesion ya recibio el primer snapshot del servidor: sin eso
   *  la primera escritura espera en la cola, la segunda la reemplaza ahi y no
   *  hay push en vuelo (no hay carrera ninguna). */
  const alDia = () => flush();

  it('una reedicion durante un push EXITOSO acaba llegando a Firestore', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await alDia();

    engine.queueWrite('test', 'doc1', {value: 'amarillo', updatedAt: 1000});
    // El usuario recolorea mientras se sube.
    engine.queueWrite('test', 'doc1', {value: 'verde', updatedAt: 2000});
    await settle();

    // Pre-fix solo subia 'amarillo': local quedaba verde y Firestore amarillo
    // PARA SIEMPRE, porque la cola ya no tenia nada que reintentar y el
    // telefono que lo origino nunca vuelve a mandar ese cambio.
    const pushed = mockDocSets
      .filter(d => d.id === 'doc1')
      .map(d => (d.data as {value: string}).value);
    expect(pushed).toEqual(['amarillo', 'verde']);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('un borrado encolado durante un push EXITOSO no pierde la lapida', async () => {
    // El vecino, y es peor que el de arriba: aqui lo que se traga la rama de
    // exito es un TOMBSTONE. Sin el, el borrado no viaja nunca, y la fila
    // resucita en todos los demas dispositivos de la cuenta en su siguiente
    // bajada — el usuario borra algo y le vuelve solo.
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await alDia();

    engine.queueWrite('test', 'doc1', {value: 'texto', updatedAt: 1000});
    engine.queueDelete('test', 'doc1', {value: 'texto'});
    await settle();

    const tombstones = mockDocSets.filter(
      d => d.id === 'doc1' && (d.data as {deleted?: boolean}).deleted === true,
    );
    expect(tombstones).toHaveLength(1);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('sin reedicion, una subida con exito SI vacia la cola', async () => {
    // Control: el arreglo no puede dejar entradas colgadas en el caso normal,
    // que es la inmensa mayoria de los push.
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await alDia();

    engine.queueWrite('test', 'doc1', {value: 'una sola vez', updatedAt: 1000});
    await settle();

    expect(engine.__getQueueForTests()).toHaveLength(0);
    expect(mockDocSets.filter(d => d.id === 'doc1')).toHaveLength(1);
    expect(engine.getState().pendingWrites).toBe(0);
  });
});

describe('R9-184 — el flush no sube una entrada que otra edicion ya reemplazo en la cola', () => {
  // `flush()` sube una FOTO de la cola tomada al empezar. Si mientras sube otro
  // doc el usuario vuelve a editar uno que espera detras, la foto todavia trae
  // la version vieja. Subida igual, su eco llega con la nueva en local y, a
  // menos de 30 s y con otro valor, se registra un conflicto entre dos
  // versiones de este telefono que nada disuelve: el eco de la nueva no es
  // «mas nuevo» que lo local.
  it('una edicion que reemplaza en la cola a otra que no subio todavia: sube solo la nueva y no aparece ningun conflicto', async () => {
    const T0 = 1_000_000;
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    engine.register(adapter);
    await engine.start('uid');
    await drain();
    // El dano puede ser pasajero: se anota cada conflicto que llega a publicarse.
    const conflictosVistos = new Set<string>();
    engine.subscribe(s => {
      for (const c of s.conflicts) {
        conflictosVistos.add(
          `${c.docId}: ${(c.localVersion as unknown as TestEntity).value} / ` +
            `${(c.remoteVersion as unknown as TestEntity).value}`,
        );
      }
    });
    // Sin red: al volver, UN flush con los dos docs en la cola.
    engine.__setOnlineForTests(false);
    localStore.set('docA', {value: 'a', updatedAt: T0});
    engine.queueWrite('test', 'docA', {value: 'a', updatedAt: T0});
    localStore.set('docB', {value: 'w1', updatedAt: T0 + 1000});
    engine.queueWrite('test', 'docB', {value: 'w1', updatedAt: T0 + 1000});
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const emitidos: string[] = [];
    mockSetGate = (_path, id) => {
      emitidos.push(id);
      return id === 'docA' ? gate : undefined;
    };
    engine.__setOnlineForTests(true);
    await drain();
    // Mientras docA sube, el usuario edita docB otra vez, 5 s despues.
    localStore.set('docB', {value: 'w2', updatedAt: T0 + 6000});
    engine.queueWrite('test', 'docB', {value: 'w2', updatedAt: T0 + 6000});

    // Control del mecanismo: docA esta en vuelo, nada subio todavia, y W2 ya
    // ocupa en la cola el lugar de W1.
    expect({
      emitidos: [...emitidos],
      subidas: mockDocSets.length,
      cola: engine
        .__getQueueForTests()
        .map(q => [q.id, (q.data as unknown as TestEntity).value]),
    }).toEqual({
      emitidos: ['docA'],
      subidas: 0,
      cola: [
        ['docA', 'a'],
        ['docB', 'w2'],
      ],
    });

    release();
    await drain();
    await drain();

    // Pre-fix: subian W1 y despues W2, y quedaba publicado el conflicto
    // «docB: w2 / w1», lo mio contra una version mia. Elegir «lo suyo» dejaba
    // w1 en local y w2 en la nube.
    expect({
      subidas: mockDocSets.map(d => [d.id, (d.data as TestEntity).value]),
      conflictosVistos: [...conflictosVistos],
      cola: engine.__getQueueForTests().length,
      local: localStore.get('docB')?.value,
    }).toEqual({
      subidas: [
        ['docA', 'a'],
        ['docB', 'w2'],
      ],
      conflictosVistos: [],
      cola: 0,
      local: 'w2',
    });
    engine.stop();
  });
});

describe('R9-65 — un doc en conflicto tambien tiene que frenar el cursor', () => {
  it('un hermano mas nuevo del mismo lote no arrastra el suelo por delante del conflicto', async () => {
    const uid = 'uid-conflicto-cursor';
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    // Copia local que va a chocar con la remota dentro de la ventana de 30 s.
    localStore.set('doc-conflicto', {value: 'lo mio', updatedAt: 500_000});
    engine.register(adapter);
    await engine.start(uid);

    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-conflicto',
          exists: true,
          data: () => ({value: 'lo suyo', updatedAt: 505_000}),
        },
      },
      {
        // MISMO lote, mucho mas nuevo, y este si se aplica.
        type: 'modified',
        doc: {
          id: 'doc-nuevo',
          exists: true,
          data: () => ({value: 'sin conflicto', updatedAt: 9_000_000}),
        },
      },
    ]);
    await flush();

    // Control: si no hubo conflicto, esta prueba no esta probando lo que cree.
    expect(engine.__getConflictsForTests()).toHaveLength(1);

    // El cursor es UNO para el lote entero. Retener el conflicto de
    // `maxSeenUpdatedAt` no basta: el hermano nuevo lo empujaba igual a
    // 9_000_000, y el suelo de la proxima consulta (`cursor - 5 min` =
    // 8_700_000) deja al doc en conflicto por debajo para siempre. Y como
    // `stop()` limpia `this.conflicts` por transitorios, un reinicio antes de
    // resolverlo pierde el conflicto Y el cursor ya paso de largo: el cambio
    // remoto se cae en silencio.
    //
    // R9-106: medido en el enganche de verdad tras el reinicio, no en el
    // cursor. El cursor ahora SI sigue al hermano; lo que sostiene el suelo es
    // el conjunto persistido de docs sin asentar.
    engine.stop();
    await engine.start(uid);
    const floor = mockCollections
      .get(`users/${uid}/test`)!
      .__whereClauses.find(c => c.field === 'updatedAt')?.value;
    expect(floor).toBeLessThan(505_000);
  });
});

describe('R9-35 — el cursor no puede quedar por delante del reloj', () => {
  it('un updatedAt en el futuro no empuja el cursor al futuro', async () => {
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    const future = Date.now() + 30 * 24 * 60 * 60 * 1000; // 30 dias
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc1',
          exists: true,
          data: () => ({value: 'reloj adelantado', updatedAt: future}),
        },
      },
    ]);
    await flush();
    const raw = await AsyncStorage.getItem('@sync_cursor_test:uid');
    // Corregido el reloj, un cursor 30 dias por delante deja TODA escritura
    // posterior por debajo del suelo `cursor - 5 min` y la bajada se para para
    // siempre; el cursor nunca retrocede y nada lo resetea.
    expect(Number(raw)).toBeLessThanOrEqual(Date.now());
  });

  it('un cursor ya envenenado se descarta al cargarlo y la bajada vuelve', async () => {
    const future = Date.now() + 30 * 24 * 60 * 60 * 1000;
    await AsyncStorage.setItem('@sync_cursor_test:uid', String(future));
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid');
    await flush();
    // El suelo de la consulta vuelve a 0: se re-lee la coleccion una vez, que
    // es lo unico que recupera lo que el cursor envenenado escondio. Antes de
    // esto el unico remedio era reinstalar la app.
    const coll = mockCollections.get('users/uid/test')!;
    const floor = coll.__whereClauses.find(c => c.field === 'updatedAt');
    expect(floor === undefined || Number(floor.value) === 0).toBe(true);
    expect(await AsyncStorage.getItem('@sync_cursor_test:uid')).toBeNull();
  });
});

describe('R9-22 — el conteo de pendientes al cambiar de cuenta', () => {
  it('no le muestra a la cuenta nueva los pendientes de la anterior', async () => {
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        {
          uid: 'uid-ana',
          collection: 'test',
          id: 'juan-3-16',
          data: {value: 'de ana', updatedAt: 1},
          queuedAt: 0,
          attempts: 0,
        },
      ]),
    );
    // La escritura de Ana tiene que seguir PENDIENTE al salir ella: si se
    // sube bien, la cola se vacia sola y la prueba no discrimina nada.
    mockSetShouldFail = true;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-ana');
    await flush();
    expect(engine.getState().pendingWrites).toBe(1);
    engine.stop();
    mockSetShouldFail = false;

    // Beto entra en la MISMA sesion de la app: hydrateQueue sale temprano por
    // queueHydrated y stop() conserva el conteo a proposito, asi que nadie lo
    // recalculaba. Ajustes le decia «Sincronizando 1 cambio…» para siempre,
    // por algo que no es suyo y que no puede resolver.
    await engine.start('uid-beto');
    await flush();
    expect(engine.getState().pendingWrites).toBe(0);
  });
});

describe('R9-103 — la supresion de ecos es por DOC, no global', () => {
  // `suppressLocalWriteCount` era un contador GLOBAL: mientras CUALQUIER apply
  // remoto esperaba a SQLite, `queueWrite` y `queueDelete` salian sin hacer
  // nada para CUALQUIER doc. Ningun adaptador encola dentro de un apply, asi
  // que lo unico que se tragaba de verdad eran las ediciones del USUARIO que
  // coincidian con una bajada: cola vacia, nada subido, `pendingWrites 0` y
  // `droppedWrites 0`. Y la ventana es ancha justo cuando mas se baja
  // (dispositivo nuevo, reinstalacion, la re-descarga de R9-35).
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  function fireRemote(
    changes: Array<{id: string; data: Record<string, unknown>}>,
  ): void {
    const coll = mockCollections.get('users/uid/test')!;
    (coll as MockCollRef & {__fire: (changes: unknown[]) => void}).__fire(
      changes.map(c => ({
        type: 'added',
        doc: {id: c.id, exists: true, data: () => c.data},
      })),
    );
  }

  it('una edicion y un borrado de OTRO doc durante una bajada en vuelo SI suben', async () => {
    let releaseApply!: () => void;
    const applyGate = new Promise<void>(resolve => {
      releaseApply = resolve;
    });
    let applyInFlight = false;
    const engine = new SyncEngine();
    const {adapter} = makeAdapter({
      async applyRemoteUpsert() {
        // SQLite lento: el apply se queda esperando con la supresion puesta.
        applyInFlight = true;
        await applyGate;
        applyInFlight = false;
      },
    });
    engine.register(adapter);
    await engine.start('uid');
    await settle();

    fireRemote([{id: 'de-la-nube', data: {value: 'remoto', updatedAt: 2000}}]);
    await flush();
    // Control del mecanismo: si la bajada NO estuviera en vuelo al editar, no
    // habria nada que suprimir y la prueba pasaria con el bug puesto.
    expect(applyInFlight).toBe(true);

    engine.queueWrite('test', 'mio', {
      value: 'editado a mano',
      updatedAt: 3000,
    });
    engine.queueDelete('test', 'borrado', {value: 'adios'});

    releaseApply();
    await settle();

    expect(applyInFlight).toBe(false);
    const pushed = mockDocSets.filter(d => d.path === 'users/uid/test');
    expect(pushed.find(d => d.id === 'mio')?.data).toMatchObject({
      value: 'editado a mano',
      deleted: false,
    });
    expect(pushed.find(d => d.id === 'borrado')?.data).toMatchObject({
      deleted: true,
    });
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('el ECO del mismo doc se sigue suprimiendo, tambien el de un borrado', async () => {
    // No discrimina contra R9-103, y es a proposito: su trabajo es impedir que
    // el arreglo se pase de largo y quite la supresion entera. Un adaptador que
    // al escribir en local dispara su propio queueWrite/queueDelete tiene que
    // seguir sin rebotar a la nube lo que acaba de bajar.
    const engine = new SyncEngine();
    const applied: string[] = [];
    const {adapter, localStore} = makeAdapter({
      async applyRemoteUpsert(id, data) {
        await Promise.resolve();
        applied.push(id);
        engine.queueWrite('test', id, data);
      },
      async applyRemoteDelete(id) {
        await Promise.resolve();
        applied.push(id);
        engine.queueDelete('test', id, {value: 'eco'});
      },
    });
    engine.register(adapter);
    await engine.start('uid');
    await settle();
    // R9-906 — a row here for the tombstone to delete: with none (and
    // nothing of this device queued) it is not applied any more.
    localStore.set('eco-borrado', {value: 'x', updatedAt: 1000} as never);

    fireRemote([
      {id: 'eco-upsert', data: {value: 'remoto', updatedAt: 2000}},
      {
        id: 'eco-borrado',
        data: {value: 'x', updatedAt: 2000, deleted: true},
      },
    ]);
    await settle();

    // Control: los dos applies tienen que haber corrido de verdad. Si la bajada
    // no llegara (un filtro del cursor, un lote vacio), no habria eco ninguno
    // y la asercion de abajo pasaria sin haber mirado nada.
    expect(applied.sort()).toEqual(['eco-borrado', 'eco-upsert']);
    expect(mockDocSets.filter(d => d.id.startsWith('eco-'))).toHaveLength(0);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });
});

describe('R9-104 — un push en vuelo no puede cruzar a la cuenta que entra', () => {
  // `flush()` toma una foto del uid para FILTRAR la cola (el arreglo de R9-22),
  // pero despues hace `await pushOne(...)` item por item y nunca volvia a mirar
  // la cuenta. Si Ana cierra sesion con un push en vuelo y entra Beto, lo que
  // pase al volver ese `await` pasa ya en la sesion de Beto.
  //
  // Hay DOS ramas, segun lo que haga el SDK con un `set()` en vuelo cuando
  // cambia el usuario, y cada una tiene su prueba:
  //  - lo resuelve despues del cambio → el resto del lote de Ana se escribia
  //    bajo `users/<beto>` (mezcla entre cuentas, la clase de R9-22);
  //  - no lo resuelve nunca → `flushInFlight` quedaba en `true` y Beto no subia
  //    nada hasta reiniciar la app. El SDK de JS 4.17 hace ESTO: guarda el
  //    callback bajo el usuario que escribio y, al cambiar de usuario, ni lo
  //    resuelve ni lo rechaza. Volver a mirar la cuenta DESPUES del `await` no
  //    sirve aqui, porque ese `await` no vuelve.
  //
  // Las dos necesitan un `set()` retenido que siga en vuelo al hacer
  // `stop()` + `start()`; sin eso no hay carrera y pasan por la razon trivial.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const anaEntry = (id: string, value: string, attempts = 0) => ({
    uid: 'uid-ana',
    collection: 'test',
    id,
    data: {value, updatedAt: 1000, deleted: false},
    queuedAt: 0,
    attempts,
    lastAttemptAt: 0,
  });

  /** Ana entra con `entries` ya en cola, y el push de `heldId` se queda en
   *  vuelo hasta que la prueba decida. */
  async function anaWithHeldPush(
    entries: ReturnType<typeof anaEntry>[],
    heldId: string,
    gate: Promise<void>,
  ): Promise<{engine: SyncEngine; heldSets: string[]}> {
    await AsyncStorage.setItem('@sync_queue_v1', JSON.stringify(entries));
    // R9-179 — Beto already did his initial bulk push on this phone. With the
    // SDK, Ana's first snapshot brings her pending writes (the listener shows
    // them before the ack) and the adapter stores them: this fixture has ONE
    // local store for both accounts, like the phone. Beto's bulk push would
    // then upload them to his cloud — the store changing hands at sign-in
    // (claimLocalStore, R9-158), not the queue these tests are about.
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    const heldSets: string[] = [];
    mockSetGate = (_path, id) => {
      if (id !== heldId) return undefined;
      heldSets.push(id);
      return gate;
    };
    const engine = new SyncEngine();
    const {adapter} = makeAdapter();
    engine.register(adapter);
    await engine.start('uid-ana');
    await settle();
    return {engine, heldSets};
  }

  it('si el set de Ana resuelve DESPUES del cambio, el resto de su lote no cae en la nube de Beto', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const {engine, heldSets} = await anaWithHeldPush(
      [anaEntry('doc1', 'uno-de-ana'), anaEntry('doc2', 'dos-de-ana')],
      'doc1',
      gate,
    );
    // Control del mecanismo: doc1 tiene que estar EN VUELO, y nada subido aun.
    expect(heldSets).toEqual(['doc1']);
    expect(mockDocSets).toHaveLength(0);

    engine.stop();
    await engine.start('uid-beto');
    release();
    await settle();

    // Pre-fix: `sets: [{path: 'users/uid-beto/test', id: 'doc2', value:
    // 'dos-de-ana'}]`, y la cola de Ana vacia COMO SI se hubiera subido.
    expect(
      mockDocSets.filter(d => d.path.startsWith('users/uid-beto/')),
    ).toEqual([]);
    // doc1 aterrizo donde se emitio, en la nube de Ana: ese si salio de la cola.
    expect(mockDocSets.map(d => [d.path, d.id])).toEqual([
      ['users/uid-ana/test', 'doc1'],
    ]);
    // Y doc2 sigue aparcado para cuando vuelva Ana.
    expect(
      engine.__getQueueForTests().map(q => [q.uid, q.id, q.attempts]),
    ).toEqual([['uid-ana', 'doc2', 0]]);
  });

  it('R9-187: si el set de Ana vuelve bien DESPUES del cambio, no deja la sesion de Beto como recien sincronizada', async () => {
    // El corte de la rama de exito tiene un efecto propio, ademas de no seguir
    // con el lote de Ana: el `updateState` que estampa `lastSyncedAt` y borra
    // `lastError` es de la sesion que ya no esta. Un solo doc en el lote, para
    // que no haya un push siguiente que lo delate por otro camino.
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const {engine, heldSets} = await anaWithHeldPush(
      [anaEntry('doc1', 'uno-de-ana')],
      'doc1',
      gate,
    );
    engine.stop();
    await engine.start('uid-beto');
    await settle();
    const deBeto = engine.getState().lastSyncedAt;
    // Un reloj que se distingue: lo que se estampe al volver el set de Ana.
    const luego = Date.now() + 24 * 60 * 60 * 1000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(luego);
    try {
      release();
      await settle();
    } finally {
      clock.mockRestore();
    }

    // Pre-fix (sin el corte): `lastSyncedAt: luego` en la sesion de Beto, que
    // no subio nada.
    expect({
      heldSets, // CONTROL: el set de Ana estaba en vuelo al cambiar
      aterrizo: mockDocSets.map(d => [d.path, d.id]), // CONTROL: volvio bien
      lastSyncedAt: engine.getState().lastSyncedAt,
    }).toEqual({
      heldSets: ['doc1'],
      aterrizo: [['users/uid-ana/test', 'doc1']],
      lastSyncedAt: deBeto,
    });
    engine.stop();
  });

  it('si el set de Ana no resuelve NUNCA, Beto igual sube lo suyo', async () => {
    const {engine, heldSets} = await anaWithHeldPush(
      [anaEntry('doc-ana', 'de-ana')],
      'doc-ana',
      new Promise<void>(() => {}),
    );
    expect(heldSets).toEqual(['doc-ana']);

    engine.stop();
    await engine.start('uid-beto');
    await settle();
    engine.queueWrite('test', 'doc-beto', {value: 'de-beto', updatedAt: 2000});
    await settle();

    // Pre-fix `flushInFlight` seguia en `true` por el push de Ana, que no iba
    // a volver jamas: cada flush de Beto salia en la primera linea. Sus
    // escrituras quedaban en cola y en disco, sin subir, hasta reiniciar.
    expect(mockDocSets.map(d => [d.path, d.id])).toEqual([
      ['users/uid-beto/test', 'doc-beto'],
    ]);
    expect(engine.getState().pendingWrites).toBe(0);
    expect(engine.__getQueueForTests().map(q => [q.uid, q.id])).toEqual([
      ['uid-ana', 'doc-ana'],
    ]);
  });

  it('el flush viejo de Ana, al volver, no le suelta el candado al flush de Beto', async () => {
    let releaseAna!: () => void;
    const gateAna = new Promise<void>(resolve => {
      releaseAna = resolve;
    });
    const {engine, heldSets} = await anaWithHeldPush(
      [anaEntry('doc-ana', 'de-ana')],
      'doc-ana',
      gateAna,
    );
    expect(heldSets).toEqual(['doc-ana']);

    engine.stop();
    await engine.start('uid-beto');
    await settle();

    // Beto tambien tiene un push en vuelo cuando vuelve el de Ana.
    let releaseBeto!: () => void;
    const gateBeto = new Promise<void>(resolve => {
      releaseBeto = resolve;
    });
    const betoSets: string[] = [];
    mockSetGate = (_path, id) => {
      if (id === 'doc-ana') return gateAna;
      if (!id.startsWith('doc-beto')) return undefined;
      betoSets.push(id);
      return id === 'doc-beto-1' ? gateBeto : undefined;
    };
    engine.queueWrite('test', 'doc-beto-1', {value: 'uno', updatedAt: 2000});
    await settle();
    expect(betoSets).toEqual(['doc-beto-1']);

    releaseAna();
    await settle();

    // Si el `finally` del flush de Ana soltara el candado, su re-flush final
    // (o cualquier escritura de Beto) arrancaria un SEGUNDO flush en paralelo
    // al de Beto, que volveria a subir doc-beto-1 porque sigue en la cola.
    expect(betoSets).toEqual(['doc-beto-1']);

    engine.queueWrite('test', 'doc-beto-2', {value: 'dos', updatedAt: 2001});
    await settle();
    releaseBeto();
    await settle();

    expect(betoSets).toEqual(['doc-beto-1', 'doc-beto-2']);
    expect(engine.getState().pendingWrites).toBe(0);
  });

  it('si el set de Ana FALLA despues del cambio, no se gasta su intento ni se le cuenta a Beto', async () => {
    let fail!: (err: Error) => void;
    const gate = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    // A un intento de rendirse: si este fallo contara, el motor la tiraria.
    const {engine, heldSets} = await anaWithHeldPush(
      [anaEntry('doc-ana', 'de-ana', 7)],
      'doc-ana',
      gate,
    );
    expect(heldSets).toEqual(['doc-ana']);

    engine.stop();
    await engine.start('uid-beto');
    fail(new Error('permission-denied'));
    await settle();

    // Pre-fix la rama de error contaba el intento, llegaba a 8, tiraba la
    // escritura de Ana y apuntaba el descarte con `this.uid`, o sea a BETO: su
    // insignia de Ajustes decia que el habia perdido un cambio, persistido
    // bajo su clave, y Ana no se enteraba nunca.
    expect(engine.getState().droppedWrites).toBe(0);
    expect(await AsyncStorage.getItem('@sync_dropped_uid-beto')).toBeNull();
    expect(await AsyncStorage.getItem('@sync_dropped_uid-ana')).toBeNull();
    // Un fallo que causo el propio cambio de cuenta no dice nada de la
    // escritura: sigue intacta para cuando vuelva Ana.
    expect(
      engine.__getQueueForTests().map(q => [q.uid, q.id, q.attempts]),
    ).toEqual([['uid-ana', 'doc-ana', 7]]);
  });

  // R9-156 (7) — la rama REALISTA, que ninguna de las de arriba cubre. El SDK
  // (el de JS, leido en su fuente; el nativo, medido en `e54208f`) deja el
  // `set()` de Ana PENDIENTE al cambiar de usuario, y lo retoma si Ana vuelve
  // en el mismo proceso. Las de arriba terminan todas con BETO en sesion, donde
  // «la sesion del flush» y «la cuenta del flush» dicen lo mismo. Con Ana de
  // vuelta no: la cuenta coincide y la sesion no. El flush viejo, cuando su
  // `await` vuelve, sigue siendo de una sesion que ya no esta: saca de la cola
  // lo que el servidor tomo, y nada mas. El resto del lote y el candado son de
  // la sesion nueva de Ana.
  //
  // El SDK manda las escrituras de un usuario EN ORDEN: un segundo `set()` del
  // mismo doc no vuelve antes que el primero. `mockSetGate` no lo impone, asi
  // que aqui cada `set()` retenido de Ana tiene su propia puerta y la prueba
  // las suelta en orden.
  it.each([
    [
      'el `set` aparcado vuelve ANTES de que el motor arranque su sesion nueva: cada doc sube UNA vez',
      false,
    ],
    [
      'su sesion nueva ya emitio otro `set` del doc cuando el aparcado vuelve: el flush viejo no sigue con el lote ni suelta el candado',
      true,
    ],
  ])('vuelve Ana, y %s', async (_caso, laNuevaYaEmitio) => {
    const emitidos: string[] = [];
    const sueltaDoc1: Array<() => void> = [];
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        anaEntry('doc1', 'uno-de-ana'),
        anaEntry('doc2', 'dos-de-ana'),
      ]),
    );
    // Como en `anaWithHeldPush`: Beto ya hizo su bulk push aqui.
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    mockSetGate = (path, id) => {
      emitidos.push(`${path.split('/')[1]}:${id}`);
      if (id !== 'doc1') return undefined;
      return new Promise<void>(resolve => {
        sueltaDoc1.push(resolve);
      });
    };
    const subidas = () =>
      mockDocSets.map(d => `${d.path.split('/')[1]}:${d.id}`);
    const engine = new SyncEngine();
    const foto = () => ({
      emitidos: [...emitidos],
      subidas: subidas(),
      cola: engine
        .__getQueueForTests()
        .map(q => `${q.uid}:${q.id}:${q.attempts}`),
    });
    const {adapter} = makeAdapter();
    engine.register(adapter);

    // Ana, con doc1 en vuelo (y doc2 detras, en su lote).
    await engine.start('uid-ana');
    await settle();
    const conAna = foto();
    // Sale Ana, entra Beto y sube lo suyo, y sale.
    engine.stop();
    await engine.start('uid-beto');
    await settle();
    engine.queueWrite('test', 'doc-beto', {value: 'de-beto', updatedAt: 2000});
    await settle();
    const conBeto = foto();
    engine.stop();

    // Vuelve Ana, en el mismo proceso, y el SDK retoma su escritura pendiente
    // (el `set()` aparcado resuelve): antes de que el motor arranque su sesion
    // nueva, o con el flush de esa sesion ya esperando su propio `set()`.
    if (!laNuevaYaEmitio) {
      sueltaDoc1[0]();
      await settle();
    }
    const antesDeArrancar = foto();
    await engine.start('uid-ana');
    await settle();
    const alArrancar = foto();
    if (laNuevaYaEmitio) {
      sueltaDoc1[0]();
      await settle();
      // Y Ana edita otro doc, con su flush nuevo todavia en vuelo.
      engine.queueWrite('test', 'doc3', {
        value: 'tres-de-ana',
        updatedAt: 3000,
      });
      await settle();
    }
    const trasElAparcado = foto();
    // El segundo `set()` de doc1 (el de la sesion nueva), en su orden.
    sueltaDoc1[1]?.();
    await settle();

    const A1 = 'uid-ana:doc1';
    const A2 = 'uid-ana:doc2';
    const A3 = 'uid-ana:doc3';
    const B = 'uid-beto:doc-beto';
    const enCola = ['uid-ana:doc1:0', 'uid-ana:doc2:0'];
    // Con «¿es el flush de la cuenta en sesion?» en vez de «¿es el flush de
    // ESTA sesion?» (lo que se propuso primero para R9-104), al volver el `set`
    // aparcado el flush viejo se cree vigente y sigue con su lote: en el
    // segundo caso `trasElAparcado.emitidos` trae `uid-ana:doc2` y
    // `uid-ana:doc3` (dos flushes de Ana a la vez).
    expect({
      conAna,
      conBeto,
      antesDeArrancar,
      alArrancar,
      trasElAparcado,
      final: foto(),
      estado: {
        pendingWrites: engine.getState().pendingWrites,
        lastError: engine.getState().lastError,
        droppedWrites: engine.getState().droppedWrites,
      },
    }).toEqual(
      laNuevaYaEmitio
        ? {
            // CONTROL: doc1 salio y quedo en vuelo; doc2 espera detras.
            conAna: {emitidos: [A1], subidas: [], cola: enCola},
            // CONTROL: el candado no quedo tomado, y nada de Ana fue a Beto.
            conBeto: {emitidos: [A1, B], subidas: [B], cola: enCola},
            antesDeArrancar: {emitidos: [A1, B], subidas: [B], cola: enCola},
            // CONTROL: la sesion nueva emitio su propio `set()` de doc1.
            alArrancar: {emitidos: [A1, B, A1], subidas: [B], cola: enCola},
            // Volvio el aparcado: doc1 sale de la cola, y nada nuevo se emite
            // mientras el flush de la sesion nueva espera su `set()`: ni doc2
            // (el resto del lote viejo) ni doc3.
            trasElAparcado: {
              emitidos: [A1, B, A1],
              subidas: [B, A1],
              cola: ['uid-ana:doc2:0', 'uid-ana:doc3:0'],
            },
            final: {
              emitidos: [A1, B, A1, A2, A3],
              subidas: [B, A1, A1, A2, A3],
              cola: [],
            },
            estado: {pendingWrites: 0, lastError: null, droppedWrites: 0},
          }
        : {
            conAna: {emitidos: [A1], subidas: [], cola: enCola},
            conBeto: {emitidos: [A1, B], subidas: [B], cola: enCola},
            // Sin sesion en el motor: doc1 sale de la cola igual (aterrizo en
            // la nube de Ana), y doc2 sigue esperandola.
            antesDeArrancar: {
              emitidos: [A1, B],
              subidas: [B, A1],
              cola: ['uid-ana:doc2:0'],
            },
            // La sesion nueva sube doc2, y doc1 no vuelve a subir.
            alArrancar: {emitidos: [A1, B, A2], subidas: [B, A1, A2], cola: []},
            trasElAparcado: {
              emitidos: [A1, B, A2],
              subidas: [B, A1, A2],
              cola: [],
            },
            final: {emitidos: [A1, B, A2], subidas: [B, A1, A2], cola: []},
            estado: {pendingWrites: 0, lastError: null, droppedWrites: 0},
          },
    );
    engine.stop();
  });
});

describe('R9-153 / R9-122.4 — un lote de Ana en vuelo tras el stop() no pasa a la sesion de Beto', () => {
  // El vecino de R9-104: la 20 le puso sesion al flush y no a `handleSnapshot`.
  // Ese bucle hace un `await` por doc (la lectura local y el apply) y, al final,
  // `await advanceCursor(...)`, y nunca volvia a mirar si hubo un `stop()`. Lo
  // que corria al volver de esos `await` corria ya en la sesion siguiente, con
  // dos efectos (sonda de la S23, reproducida aqui caso por caso):
  //  - el conflicto de Ana entraba en `this.conflicts`, que `stop()` ya habia
  //    vaciado y `start()` no vacia: lo heredaba Beto, y resolverlo escribia la
  //    copia de la NUBE de Ana en `users/<beto>/conflicts` (y con keepMine o
  //    merge, tambien en `users/<beto>/test`);
  //  - `advanceCursor` escribia el maximo del lote de Ana bajo la clave y el
  //    cache en memoria de Beto, asi que su PRIMER enganche salia con piso
  //    `cursorDeAna - 5 min` y un doc suyo de hace 1 hora no bajaba nunca.
  //
  // Todas necesitan el lote EN VUELO al hacer `stop()`: un paso del adaptador
  // queda retenido hasta que la prueba lo suelte. Sin eso no hay carrera y
  // pasarian por la razon trivial.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const T0 = 1_000_000;

  const restoreStorage: Array<() => void> = [];
  afterEach(() => {
    while (restoreStorage.length > 0) restoreStorage.pop()!();
  });

  /** Retiene UNA clave de AsyncStorage hasta que la prueba la suelte. El resto
   *  de claves pasa por la implementacion del mock de siempre. */
  function holdStorage(
    method: 'getItem' | 'setItem',
    key: string,
  ): {release: () => void; hits: string[]} {
    const mock = AsyncStorage[method] as unknown as jest.Mock;
    const real = mock.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const hits: string[] = [];
    mock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === key) {
        hits.push(k);
        await gate;
      }
      return real(k, ...rest);
    });
    restoreStorage.push(() => mock.mockImplementation(real));
    return {release, hits};
  }

  type Hold = {op: 'read' | 'apply' | 'delete'; id: string};
  type Change = {type: string; id: string; data: Record<string, unknown>};

  /** a1 entra sin mas; a2 choca con la copia local de Ana a 5 s y con otro
   *  valor: un conflicto de verdad. */
  const conflictBatch = (base: number): Change[] => [
    {
      type: 'added',
      id: 'a1',
      data: {value: 'uno-de-ana', updatedAt: base - 10_000},
    },
    {
      type: 'modified',
      id: 'a2',
      data: {value: 'remoto-de-ana', updatedAt: base + 5_000},
    },
  ];

  /** Ana entra (con a2 en local) y su nube le manda `changes`. El paso `hold`
   *  del adaptador se queda esperando: el lote esta EN VUELO hasta `release()`
   *  o `fail()`. */
  async function anaWithBatchInFlight(
    base: number,
    hold: Hold = {op: 'read', id: 'a2'},
    changes: Change[] = conflictBatch(base),
  ) {
    // Las dos cuentas ya hicieron su subida inicial en este telefono: asi lo
    // unico que puede llegar a la nube de Beto es lo que cruce desde el lote.
    await AsyncStorage.setItem('@sync_first_push_done:uid-ana', '2');
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    let release!: () => void;
    let fail!: (err: Error) => void;
    const gate = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    const held: string[] = [];
    const wait = async (op: Hold['op'], id: string) => {
      if (op !== hold.op || id !== hold.id) return;
      held.push(`${op}:${id}`);
      await gate;
    };
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    const {adapter, localStore} = fixture;
    const realUpsert = adapter.applyRemoteUpsert;
    const realDelete = adapter.applyRemoteDelete;
    adapter.getLocal = async id => {
      await wait('read', id);
      return localStore.get(id) ?? null;
    };
    adapter.applyRemoteUpsert = async (id, data) => {
      await wait('apply', id);
      return realUpsert(id, data);
    };
    adapter.applyRemoteDelete = async id => {
      await wait('delete', id);
      return realDelete(id);
    };
    localStore.set('a2', {value: 'local-de-ana', updatedAt: base});

    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start('uid-ana');
    await settle();
    fireRemote(
      'uid-ana',
      changes.map(c => ({
        type: c.type,
        doc: {id: c.id, exists: true, data: () => c.data},
      })),
    );
    await settle();
    // Control del mecanismo: el lote tiene que estar EN VUELO, parado justo en
    // el paso retenido.
    expect(held).toEqual([`${hold.op}:${hold.id}`]);
    return {engine, release, fail, ...fixture};
  }

  /** `stop()` y Beto entra, pero su `start()` se queda parado en su primera
   *  lectura propia (el aviso de descartes): `this.uid` ya es Beto y su
   *  listener todavia no engancho, asi que su cursor aun no se cargo. */
  async function betoStartsAndPauses(engine: SyncEngine) {
    const betoRead = holdStorage('getItem', droppedStorageKey('uid-beto'));
    engine.stop();
    const started = engine.start('uid-beto');
    await settle();
    // Control: Beto esta a mitad de su `start()`, no antes ni despues.
    expect(betoRead.hits).toEqual([droppedStorageKey('uid-beto')]);
    expect(engine.getActiveUid()).toBe('uid-beto');
    expect(mockCollections.has('users/uid-beto/test')).toBe(false);
    return async () => {
      betoRead.release();
      await started;
      await settle();
    };
  }

  /** Lo que acabo en la nube de Beto, legible en la salida de un fallo. */
  function writtenInBeto(): string[] {
    return mockDocSets
      .filter(d => d.path.startsWith('users/uid-beto/'))
      .map(d => {
        const data = d.data as {
          value?: string;
          remoteVersion?: {value?: string};
        };
        const what = data.remoteVersion
          ? `remoteVersion ${data.remoteVersion.value}`
          : data.value;
        return `${d.path.slice('users/uid-beto/'.length)}/${d.id} = ${what}`;
      });
  }

  async function betoResolves(
    engine: SyncEngine,
    choice: ConflictChoice,
  ): Promise<void> {
    await engine.resolveConflict(
      'test__a2',
      choice,
      choice === 'merge' ? {value: 'combinado', updatedAt: 0} : undefined,
    );
    await settle();
    await engine.__flushForTests();
    await settle();
  }

  it('control (C0): sin cambio de cuenta el conflicto se registra y el cursor avanza como hoy, y al salir Ana se va con ella', async () => {
    // No discrimina contra R9-153, y es a proposito: es la fila de control de
    // la sonda. Su trabajo es impedir que el arreglo corte tambien el lote de
    // la sesion ACTUAL.
    const base = Date.now() - 60_000;
    const {engine, release} = await anaWithBatchInFlight(base);
    release();
    await settle();

    expect(engine.getState().conflicts.map(c => c.id)).toEqual(['test__a2']);
    // R9-65: el conflicto frena el cursor por debajo de a2, y a1 lo sube.
    expect(engine.__getCursorForTests('test')).toBe(base - 10_000);
    expect(
      await AsyncStorage.getItem(cursorStorageKey('test', 'uid-ana')),
    ).toBe(String(base - 10_000));
    expect(engine.getState().lastSyncedAt).not.toBeNull();

    engine.stop();
    await engine.start('uid-beto');
    await settle();
    const conflictsOfBeto = engine.getState().conflicts.map(c => c.id);
    await betoResolves(engine, 'keepTheirs');
    expect({conflictsOfBeto, writtenInBeto: writtenInBeto()}).toEqual({
      conflictsOfBeto: [],
      writtenInBeto: [],
    });
  });

  it.each<[string, 'cerrada' | 'durante', ConflictChoice]>([
    [
      'V1: el lote termina con la sesion CERRADA y Beto entra despues (keepTheirs)',
      'cerrada',
      'keepTheirs',
    ],
    [
      'V2: el lote termina DURANTE start(beto) (keepMine)',
      'durante',
      'keepMine',
    ],
    ['V3: el lote termina con la sesion CERRADA (merge)', 'cerrada', 'merge'],
  ])(
    '%s: el conflicto de Ana no llega a Beto y resolver no escribe nada en users/uid-beto/',
    async (_name, moment, choice) => {
      const {engine, release} = await anaWithBatchInFlight(T0);
      if (moment === 'cerrada') {
        engine.stop();
        release();
        await settle();
        await engine.start('uid-beto');
        await settle();
      } else {
        const betoContinues = await betoStartsAndPauses(engine);
        release();
        await settle();
        await betoContinues();
      }
      expect(engine.getActiveUid()).toBe('uid-beto');

      // Pre-fix (sonda de la S23): Beto heredaba `test__a2`, y resolverlo
      // escribia en su nube `conflicts/test__a2` con la version remota de Ana
      // y, con keepMine o merge, tambien `test/a2`.
      const conflictsOfBeto = engine.getState().conflicts.map(c => c.id);
      const conflictsInEngine = engine.__getConflictsForTests().map(c => c.id);
      await betoResolves(engine, choice);
      expect({
        conflictsOfBeto,
        conflictsInEngine,
        writtenInBeto: writtenInBeto(),
      }).toEqual({
        conflictsOfBeto: [],
        conflictsInEngine: [],
        writtenInBeto: [],
      });
    },
  );

  /** El primer enganche de Beto, y un doc suyo de hace 1 hora que le manda su
   *  nube despues. */
  async function betoFirstAttach(remoteUpsertCalls: Array<{id: string}>) {
    const betoColl = mockCollections.get('users/uid-beto/test')!;
    const betoFloor = betoColl.__whereClauses.find(
      c => c.field === 'updatedAt',
    )?.value;
    const betoCursorOnEntry = await AsyncStorage.getItem(
      cursorStorageKey('test', 'uid-beto'),
    );
    const hourAgo = Date.now() - 60 * 60 * 1000;
    fireRemote('uid-beto', [
      {
        type: 'added',
        doc: {
          id: 'b-viejo',
          exists: true,
          data: () => ({value: 'de-beto', updatedAt: hourAgo}),
        },
      },
    ]);
    await settle();
    return {
      betoFloor,
      betoCursorOnEntry,
      anaCursor: await AsyncStorage.getItem(
        cursorStorageKey('test', 'uid-ana'),
      ),
      betoOldDocApplied: remoteUpsertCalls.some(c => c.id === 'b-viejo'),
    };
  }

  it('R9-122.4: el primer enganche de Beto no hereda el piso del lote de Ana, y un doc suyo de hace 1 hora baja', async () => {
    const base = Date.now() - 60_000;
    const {engine, release, remoteUpsertCalls} =
      await anaWithBatchInFlight(base);
    const betoContinues = await betoStartsAndPauses(engine);
    release();
    await settle();
    await betoContinues();

    // Pre-fix: el cursor de Ana (a1, `base - 10 s`) quedaba en el cache y bajo
    // la clave de Beto, su piso salia en `base - 10 s - 5 min` y b-viejo no
    // bajaba (`betoViejoAplicado:false` en la sonda de la S23). Y el de Ana no
    // se mueve: el lote cortado se le vuelve a entregar cuando regrese.
    expect(await betoFirstAttach(remoteUpsertCalls)).toEqual({
      betoFloor: 0,
      betoCursorOnEntry: null,
      anaCursor: null,
      betoOldDocApplied: true,
    });
  });

  it('R9-122.4: tampoco lo mueve un borrado que estaba en vuelo al final del lote', async () => {
    // El `removed` tiene su propio `await` y su propio `continue`. Si es el
    // ultimo doc del lote, nada mas lo corta antes de `advanceCursor`.
    // (R9-124 va a cambiar lo que hace esta rama; el corte tiene que seguir.)
    const base = Date.now() - 60_000;
    const {engine, release, remoteUpsertCalls} = await anaWithBatchInFlight(
      base,
      {op: 'delete', id: 'x'},
      [
        {
          type: 'added',
          id: 'a1',
          data: {value: 'uno-de-ana', updatedAt: base - 10_000},
        },
        {
          type: 'removed',
          id: 'x',
          data: {value: 'x-de-ana', updatedAt: base - 5_000},
        },
      ],
    );
    const betoContinues = await betoStartsAndPauses(engine);
    release();
    await settle();
    await betoContinues();

    expect(await betoFirstAttach(remoteUpsertCalls)).toEqual({
      betoFloor: 0,
      betoCursorOnEntry: null,
      anaCursor: null,
      betoOldDocApplied: true,
    });
  });

  // R9-162 — en las pruebas de arriba el stop() cae durante un getLocal: el
  // lote corta en la guarda de applyRemoteChange, o retiene el doc y corta
  // tras guardar el conjunto. Durante el APPLY de un doc, lo unico que corta
  // es la guarda que sigue a applyRemoteChange en handleSnapshot, y tras la
  // 24 ninguna prueba la vigilaba: el lote seguia en la sesion de Beto.
  it('R9-162: el stop() cae durante el APPLY del unico doc del lote: su updatedAt no cae en el cursor de Beto', async () => {
    const base = Date.now() - 60_000;
    const {engine, release, remoteUpsertCalls} = await anaWithBatchInFlight(
      base,
      {op: 'apply', id: 'a1'},
      [conflictBatch(base)[0]],
    );
    const betoContinues = await betoStartsAndPauses(engine);
    release();
    await settle();
    await betoContinues();

    // Sin la guarda: el cursor de Beto salia en el de a1 (`base - 10 s`), en
    // memoria y en disco, y b-viejo no bajaba (R9-122.4).
    expect(await betoFirstAttach(remoteUpsertCalls)).toEqual({
      betoFloor: 0,
      betoCursorOnEntry: null,
      anaCursor: null,
      betoOldDocApplied: true,
    });
  });

  it('R9-162: el stop() cae durante el APPLY de a1 y a2 viene detras: a2 no entra en el conjunto de Beto', async () => {
    const base = Date.now() - 60_000;
    const {engine, release, localStore} = await anaWithBatchInFlight(base, {
      op: 'apply',
      id: 'a1',
    });
    const betoContinues = await betoStartsAndPauses(engine);
    release();
    await settle();
    await betoContinues();

    // Beto recibe un conflicto suyo, y eso guarda SU conjunto.
    localStore.set('b1', {value: 'de-beto', updatedAt: base});
    fireRemote('uid-beto', [
      {
        type: 'modified',
        doc: {
          id: 'b1',
          exists: true,
          data: () => ({value: 'otro', updatedAt: base + 5_000}),
        },
      },
    ]);
    await settle();

    // Sin la guarda: la lectura de a2 cortaba (sesion vieja), el lote lo
    // retenia en el conjunto en memoria, que ya era el de Beto, y Beto lo
    // guardaba bajo su clave.
    expect(
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-beto')))!,
      ),
    ).toEqual({b1: base + 5_000});
  });

  it('el lote viejo no le borra a Beto su error ni le marca un sincronizado que no hizo', async () => {
    // La carrera aqui es otra: el `stop()` cae mientras `advanceCursor` espera
    // a AsyncStorage, con el bucle ya terminado.
    const base = Date.now() - 60_000;
    const {engine, release} = await anaWithBatchInFlight(base);
    const cursorWrite = holdStorage(
      'setItem',
      cursorStorageKey('test', 'uid-ana'),
    );
    release();
    await settle();
    expect(cursorWrite.hits).toHaveLength(1);

    engine.stop();
    const lastSyncedAtOnStop = engine.getState().lastSyncedAt;
    await engine.start('uid-beto');
    await settle();
    fireRemoteError('uid-beto', new Error('permission-denied'));
    expect(engine.getState().lastError).toBe('permission-denied');

    cursorWrite.release();
    await settle();

    // Pre-fix `updateState({lastSyncedAt: Date.now(), lastError: null})`
    // corria en la sesion de Beto: le borraba un error real y Ajustes decia
    // «Sincronizado hace un momento» por un lote que no era suyo.
    expect({
      lastError: engine.getState().lastError,
      lastSyncedAt: engine.getState().lastSyncedAt,
    }).toEqual({
      lastError: 'permission-denied',
      lastSyncedAt: lastSyncedAtOnStop,
    });
  });

  it('un fallo del lote viejo no aparece como error en la sesion de Beto', async () => {
    const base = Date.now() - 60_000;
    const {engine, fail} = await anaWithBatchInFlight(base, {
      op: 'apply',
      id: 'a1',
    });
    engine.stop();
    await engine.start('uid-beto');
    await settle();
    expect(engine.getState().lastError).toBeNull();

    fail(new Error('disk I/O error'));
    await settle();

    expect(engine.getState().lastError).toBeNull();
  });

  it('R9-106: el conjunto de no asentados del lote de Ana va bajo la clave de Ana, y su cursor no cae en Beto', async () => {
    // El `stop()` cae mientras se GUARDA el conjunto (el await nuevo de
    // R9-106), con el bucle ya terminado: a2 quedo retenido y a1 aplicado.
    const base = Date.now() - 60_000;
    const {engine, release, remoteUpsertCalls} =
      await anaWithBatchInFlight(base);
    const saving = holdStorage(
      'setItem',
      unsettledStorageKey('test', 'uid-ana'),
    );
    release();
    await settle();
    // Control: el lote esta parado justo en esa escritura.
    expect(saving.hits).toHaveLength(1);

    const betoContinues = await betoStartsAndPauses(engine);
    saving.release();
    await settle();
    await betoContinues();

    // Pre-fix de la guarda: `advanceCursor` corria ya en la sesion de Beto y
    // dejaba el maximo de Ana (a1) en su cache y bajo su clave: su piso salia
    // en `base - 10 s - 5 min` y b-viejo no bajaba (R9-122.4 otra vez).
    expect({
      ...(await betoFirstAttach(remoteUpsertCalls)),
      conjuntoAna: JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-ana')))!,
      ),
      conjuntoBeto: await AsyncStorage.getItem(
        unsettledStorageKey('test', 'uid-beto'),
      ),
    }).toEqual({
      betoFloor: 0,
      betoCursorOnEntry: null,
      anaCursor: null,
      betoOldDocApplied: true,
      conjuntoAna: {a2: base + 5_000},
      conjuntoBeto: null,
    });
  });

  it('R9-106: el guardado tardio del conjunto de Ana no le borra a Beto la marca de «no guardado»', async () => {
    // Beto tiene un conflicto cuyo conjunto NO llega a disco (disco lleno),
    // asi que su cursor persistido no puede pasarlo. El guardado de Ana, que
    // seguia en vuelo desde antes del stop(), vuelve bien en ese momento.
    const base = Date.now() - 60_000;
    const {engine, release, localStore} = await anaWithBatchInFlight(base);
    const anaSave = holdStorage(
      'setItem',
      unsettledStorageKey('test', 'uid-ana'),
    );
    release();
    await settle();
    // Control: el guardado de Ana esta en vuelo.
    expect(anaSave.hits).toHaveLength(1);
    engine.stop();

    const setItem = AsyncStorage.setItem as unknown as jest.Mock;
    const beforeFull = setItem.getMockImplementation()!;
    setItem.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === unsettledStorageKey('test', 'uid-beto')) {
        throw new Error('database or disk is full');
      }
      return beforeFull(k, ...rest);
    });
    restoreStorage.push(() => setItem.mockImplementation(beforeFull));

    await engine.start('uid-beto');
    await settle();
    const betoT = Date.now() - 120_000;
    localStore.set('b1', {value: 'de-beto', updatedAt: betoT});
    fireRemote('uid-beto', [
      {
        type: 'modified',
        doc: {
          id: 'b1',
          exists: true,
          data: () => ({value: 'otro', updatedAt: betoT + 5_000}),
        },
      },
    ]);
    await settle();
    // Control: Beto tiene su conflicto y su conjunto no esta en disco.
    expect(engine.getState().conflicts.map(c => c.id)).toEqual(['test__b1']);
    expect(
      await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-beto')),
    ).toBeNull();

    anaSave.release();
    await settle();
    fireRemote('uid-beto', [
      {
        type: 'modified',
        doc: {
          id: 'b2',
          exists: true,
          data: () => ({value: 'otro', updatedAt: betoT + 600_000}),
        },
      },
    ]);
    await settle();

    // Sin la guarda, el exito de Ana borraba la marca de Beto: su cursor
    // pasaba b1, que no estaba en disco, y tras un reinicio se enterraba.
    expect(
      Number(await AsyncStorage.getItem(cursorStorageKey('test', 'uid-beto'))),
    ).toBeLessThan(betoT + 5_000);
  });

  it('R9-106: el conjunto de Ana que se estaba LEYENDO al salir no se queda en la sesion de Beto', async () => {
    // Ana tiene un doc retenido de hace 2 horas. Su enganche esta leyendo el
    // conjunto cuando sale, y la lectura vuelve con Beto a mitad de start().
    await AsyncStorage.setItem('@sync_first_push_done:uid-ana', '2');
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    await AsyncStorage.setItem(
      unsettledStorageKey('test', 'uid-ana'),
      JSON.stringify({'a-retenido': twoHoursAgo}),
    );
    const betoCursor = Date.now() - 60_000;
    await AsyncStorage.setItem(
      cursorStorageKey('test', 'uid-beto'),
      String(betoCursor),
    );
    const anaRead = holdStorage(
      'getItem',
      unsettledStorageKey('test', 'uid-ana'),
    );
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    const engine = new SyncEngine();
    engine.register(adapter);
    const anaStarted = engine.start('uid-ana');
    await settle();
    // Control: el enganche de Ana esta parado en esa lectura.
    expect(anaRead.hits).toHaveLength(1);

    const betoContinues = await betoStartsAndPauses(engine);
    anaRead.release();
    await settle();
    await anaStarted;
    await betoContinues();

    // Beto recibe un conflicto suyo, y eso guarda SU conjunto.
    localStore.set('b1', {value: 'de-beto', updatedAt: betoCursor + 10_000});
    fireRemote('uid-beto', [
      {
        type: 'modified',
        doc: {
          id: 'b1',
          exists: true,
          data: () => ({value: 'otro', updatedAt: betoCursor + 15_000}),
        },
      },
    ]);
    await settle();

    // Pre-fix de la guarda: el conjunto de Ana quedaba en la cache de la
    // sesion de Beto, le bajaba el piso 2 horas y se guardaba bajo SU clave.
    expect({
      betoFloor: mockCollections
        .get('users/uid-beto/test')!
        .__whereClauses.find(c => c.field === 'updatedAt')?.value,
      conjuntoBeto: JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-beto')))!,
      ),
    }).toEqual({
      betoFloor: betoCursor - CURSOR_SAFETY_MARGIN_MS,
      conjuntoBeto: {b1: betoCursor + 15_000},
    });
  });
});

describe('R9-154 — la supresion de ecos en keepTheirs, en merge y su profundidad', () => {
  // `withLocalWriteSuppressed` envuelve cinco sitios, y revertidos uno por uno
  // la suite seguia en verde en tres (keepTheirs, merge y el `removed`), igual
  // que sin el conteo de profundidad: nada los vigilaba. Ningun adaptador de
  // hoy encola dentro de un apply, asi que estas pruebas son defensivas, como
  // la del ECO de R9-103: un adaptador que al escribir en local disparara su
  // propio queueWrite no puede rebotar a la nube lo que el motor aplica.
  // El sitio del `removed` queda fuera a proposito: lo va a cambiar R9-124.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  /** Un adaptador cuyo apply ENCOLA lo que escribe (el eco), con un conflicto
   *  de verdad ya registrado para `doc-e`. */
  async function engineWithEchoingConflict(uid: string) {
    // Sin subida inicial: lo unico que puede subir `doc-e` es un eco o la
    // resolucion.
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const engine = new SyncEngine();
    const echoes: string[] = [];
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    const realUpsert = fixture.adapter.applyRemoteUpsert;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      await Promise.resolve();
      await realUpsert(id, data);
      echoes.push(id);
      engine.queueWrite('test', id, data);
    };
    fixture.localStore.set('doc-e', {value: 'local', updatedAt: 1000});
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-e',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await settle();
    expect(engine.__getConflictsForTests().map(c => c.id)).toEqual([
      'test__doc-e',
    ]);
    return {engine, echoes, ...fixture};
  }

  function pushedTo(uid: string): Array<[string, string]> {
    return mockDocSets
      .filter(d => d.path === `users/${uid}/test`)
      .map(d => [d.id, (d.data as {value: string}).value]);
  }

  it('keepTheirs aplica la copia remota en local sin rebotarla a la nube', async () => {
    const {engine, echoes, localStore} =
      await engineWithEchoingConflict('uid-kt');
    await engine.resolveConflict('test__doc-e', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Control: el eco corrio de verdad. Sin el, no habria nada que suprimir y
    // la asercion de abajo pasaria sin haber mirado nada.
    expect(echoes).toEqual(['doc-e']);
    expect(localStore.get('doc-e')?.value).toBe('remote');
    // Sin la supresion, el eco subia a la nube la copia que ya estaba en ella.
    expect(pushedTo('uid-kt')).toEqual([]);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('merge sube el valor combinado UNA vez: el eco de su apply no sale por su cuenta', async () => {
    const {engine, echoes, localStore} =
      await engineWithEchoingConflict('uid-mg');
    await engine.resolveConflict('test__doc-e', 'merge', {
      value: 'combinado',
      updatedAt: 0,
    });
    await settle();
    await engine.__flushForTests();
    await settle();

    expect(echoes).toEqual(['doc-e']);
    expect(localStore.get('doc-e')?.value).toBe('combinado');
    // Sin la supresion, el eco encolaba y arrancaba un flush antes que el
    // queueWrite del propio merge: dos subidas del mismo doc.
    expect(pushedTo('uid-mg')).toEqual([['doc-e', 'combinado']]);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });

  it('dos applies solapados del MISMO doc: al terminar el primero, el eco del segundo sigue suprimido', async () => {
    // R9-175 — dos LOTES del mismo doc ya no se solapan: los de una coleccion
    // corren de a uno. Lo que todavia solapa dos applies del mismo doc es
    // resolver dos veces el mismo conflicto (un doble toque): el conflicto se
    // quita de la lista DESPUES del apply, y el segundo `resolveConflict` lo
    // encuentra todavia pendiente.
    await AsyncStorage.setItem('@sync_first_push_done:uid-prof', '2');
    const engine = new SyncEngine();
    const gates: Array<() => void> = [];
    const echoes: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let gateOn = false;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    const realUpsert = fixture.adapter.applyRemoteUpsert;
    fixture.adapter.applyRemoteUpsert = async (id, data) => {
      if (!gateOn) return realUpsert(id, data);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>(resolve => gates.push(resolve));
      await realUpsert(id, data);
      echoes.push(`${id}@${data.updatedAt}`);
      engine.queueWrite('test', id, data);
      inFlight -= 1;
    };
    fixture.localStore.set('doc-p', {value: 'local', updatedAt: 1000});
    engine.register(fixture.adapter);
    await engine.start('uid-prof');
    await settle();
    fireRemote('uid-prof', [
      {
        type: 'modified',
        doc: {
          id: 'doc-p',
          exists: true,
          data: () => ({value: 'remote', updatedAt: 1005}),
        },
      },
    ]);
    await settle();
    expect(engine.__getConflictsForTests().map(c => c.id)).toEqual([
      'test__doc-p',
    ]);

    gateOn = true;
    const first = engine.resolveConflict('test__doc-p', 'keepTheirs');
    const second = engine.resolveConflict('test__doc-p', 'keepTheirs');
    await settle();
    // Control: los dos applies estan EN VUELO a la vez; si no se solaparan, la
    // profundidad no tendria nada que contar.
    expect(maxInFlight).toBe(2);

    gates[0]();
    await settle();
    gates[1]();
    await settle();
    await Promise.all([first, second]);
    await engine.__flushForTests();
    await settle();

    // Sin el conteo, el primer apply que termina quita la supresion del doc y
    // el eco del segundo sale a la nube.
    expect(echoes).toEqual(['doc-p@1005', 'doc-p@1005']);
    expect(pushedTo('uid-prof')).toEqual([]);
    expect(engine.__getQueueForTests()).toHaveLength(0);
  });
});

describe('R9-36 — conservar lo mio sube lo local de AHORA, no la foto de la deteccion', () => {
  // `conflict.localVersion` es una foto tomada al detectar el conflicto, y los
  // conflictos esperan a que el usuario entre a la pantalla. keepMine la subia
  // re-sellada con `now` confiando en «local store already has this value».
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const ORIGINAL = 'parrafo original';
  const EDITADO = 'parrafo original + PARRAFO NUEVO QUE ACABO DE ESCRIBIR';

  /** Un conflicto de verdad sobre `doc-36`: la copia local es ORIGINAL y la
   *  remota llega 5 s despues con otro valor. Todo ocurrio hace 2 minutos. */
  async function conflictFromTwoMinutesAgo(uid: string) {
    // Sin subida inicial: lo unico que sube `doc-36` es lo que la prueba hace.
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const detectedAt = Date.now() - 120_000;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    fixture.localStore.set('doc-36', {value: ORIGINAL, updatedAt: detectedAt});
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'doc-36',
          exists: true,
          data: () => ({
            value: 'parrafo remoto',
            updatedAt: detectedAt + 5_000,
          }),
        },
      },
    ]);
    await settle();
    // Control: sin conflicto no hay foto, y la prueba no miraria nada.
    const [conflict] = engine.__getConflictsForTests();
    expect(conflict?.localVersion.value).toBe(ORIGINAL);
    return {engine, conflict, detectedAt, ...fixture};
  }

  function pushesOf(uid: string, id: string): Array<Record<string, unknown>> {
    return mockDocSets
      .filter(d => d.path === `users/${uid}/test` && d.id === id)
      .map(d => d.data as Record<string, unknown>);
  }

  it('el usuario sigue escribiendo despues de la deteccion: se sube lo de AHORA y el eco no lo revierte', async () => {
    const uid = 'uid-36';
    const {engine, conflict, detectedAt, localStore} =
      await conflictFromTwoMinutesAgo(uid);

    // Hace 1 minuto (fuera de la ventana de 30 s) el usuario siguio escribiendo
    // en la misma nota. El contexto guarda en local y encola, como siempre.
    const edit = {value: EDITADO, updatedAt: detectedAt + 60_000};
    localStore.set('doc-36', edit);
    engine.queueWrite('test', 'doc-36', edit);
    await settle();

    await engine.resolveConflict(conflict.id, 'keepMine');
    await settle();
    await engine.__flushForTests();
    await settle();

    const pushed = pushesOf(uid, 'doc-36');
    const keepMinePush = pushed[pushed.length - 1];
    // Pre-fix (sonda de la S4): se subia `{"value":"parrafo original", ...}`.
    expect(keepMinePush?.value).toBe(EDITADO);

    // Y lo que pasa despues: el eco del push vuelve por onSnapshot. Esta mas de
    // 30 s por delante de la edicion, asi que no hay conflicto nuevo: LWW lo
    // aplica en local. Con la foto, «conservar lo mio» borraba justo lo mio.
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {id: 'doc-36', exists: true, data: () => keepMinePush},
      },
    ]);
    await settle();
    expect(localStore.get('doc-36')?.value).toBe(EDITADO);
    expect(engine.__getConflictsForTests()).toEqual([]);
  });

  it('si el doc ya no existe en local, no sube nada y el conflicto sigue pendiente', async () => {
    const uid = 'uid-36-borrado';
    const {engine, conflict, localStore} = await conflictFromTwoMinutesAgo(uid);
    localStore.delete('doc-36');

    await expect(
      engine.resolveConflict(conflict.id, 'keepMine'),
    ).rejects.toThrow('keepMine found no local copy');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Sin la guarda, `{...null, updatedAt}` subia un doc sin campos que, con
    // merge:true, le ponia fecha nueva a la copia remota y cerraba el conflicto.
    expect(pushesOf(uid, 'doc-36')).toEqual([]);
    expect(engine.__getConflictsForTests().map(c => c.id)).toEqual([
      conflict.id,
    ]);
  });

  it('si la lectura local falla, no sube la foto: rechaza y el conflicto sigue pendiente', async () => {
    const uid = 'uid-36-falla';
    const {engine, conflict, adapter} = await conflictFromTwoMinutesAgo(uid);
    adapter.getLocal = async () => {
      throw new Error('database is locked');
    };

    await expect(
      engine.resolveConflict(conflict.id, 'keepMine'),
    ).rejects.toThrow('database is locked');
    await settle();
    await engine.__flushForTests();
    await settle();

    expect(pushesOf(uid, 'doc-36')).toEqual([]);
    expect(engine.__getConflictsForTests().map(c => c.id)).toEqual([
      conflict.id,
    ]);
  });

  it('R9-153: si la sesion cambia durante la relectura, nada cae en la nube de Beto', async () => {
    const {engine, conflict, adapter, localStore} =
      await conflictFromTwoMinutesAgo('uid-ana');
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const reads: string[] = [];
    adapter.getLocal = async id => {
      reads.push(id);
      await gate;
      return localStore.get(id) ?? null;
    };

    const resolving = engine.resolveConflict(conflict.id, 'keepMine');
    resolving.catch(() => undefined);
    await settle();
    // Control: la relectura esta EN VUELO cuando cambia la cuenta.
    expect(reads).toEqual(['doc-36']);
    engine.stop();
    await engine.start('uid-beto');
    await settle();
    release();

    await expect(resolving).rejects.toThrow('the session ended');
    await settle();
    await engine.__flushForTests();
    await settle();
    expect(
      mockDocSets
        .filter(d => d.path.startsWith('users/uid-beto/'))
        .map(d => `${d.path}/${d.id}`),
    ).toEqual([]);
    expect(engine.__getQueueForTests()).toEqual([]);
  });
});

describe('R9-39 / R9-106 — un doc sin asentar no lo entierra el cursor de OTRO doc', () => {
  // R9-65 y R9-46 frenaban el cursor por debajo del doc en conflicto o no
  // aplicado, pero solo dentro de SU lote: el cursor es uno por coleccion y
  // solo avanza, asi que cualquier lote posterior (el eco de una edicion
  // propia, por ejemplo) o un keepMine de otro conflicto lo pasaban por
  // encima. Despues, `stop()` vaciaba los conflictos confiando en que el
  // siguiente enganche los volveria a detectar, y el piso ya no llegaba.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  type Doc = {id: string; data: Record<string, unknown>};

  function fire(uid: string, docs: Doc[]): void {
    fireRemote(
      uid,
      docs.map(d => ({
        type: 'modified',
        doc: {id: d.id, exists: true, data: () => d.data},
      })),
    );
  }

  function floorOf(uid: string): unknown {
    return mockCollections
      .get(`users/${uid}/test`)!
      .__whereClauses.find(c => c.field === 'updatedAt')?.value;
  }

  /** Cierra la app y la vuelve a abrir con la misma cuenta. */
  async function restart(engine: SyncEngine, uid: string): Promise<void> {
    engine.stop();
    await engine.start(uid);
    await settle();
  }

  async function engineFor(uid: string, material = true) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const fixture = makeAdapter(
      material ? {getMaterialFields: () => ['value']} : {},
    );
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    return {engine, ...fixture};
  }

  const HOUR = 60 * 60 * 1000;

  it('R9-106: un conflicto, un lote posterior con otro doc 10 min mas nuevo, y un reinicio: el conflicto vuelve', async () => {
    const uid = 'uid-106';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid);
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T});
    const suyo = {id: 'doc-c', data: {value: 'lo suyo', updatedAt: T + 5_000}};

    fire(uid, [suyo]);
    await settle();
    const conflictosAntes = engine.__getConflictsForTests().length;
    // Otro lote, otro doc: el eco de una edicion propia 10 min despues.
    const eco = {id: 'doc-eco', data: {value: 'mio', updatedAt: T + 595_000}};
    localStore.set('doc-eco', eco.data as SyncEntity<TestEntity>);
    fire(uid, [eco]);
    await settle();
    const cursorTrasEco = engine.__getCursorForTests('test');

    await restart(engine, uid);
    // Lo que Firestore le entrega al enganche nuevo: solo lo que pasa el piso.
    fire(uid, [suyo, eco]);
    await settle();

    // Pre-fix (cifras de la entrada R9-106): cursor T+595000, piso tras
    // reiniciar T+295000, y el conflicto no volvia (conflictosTrasReinicio 0):
    // lo local se quedaba con «lo mio» y el cambio remoto se perdia.
    expect({
      conflictosAntes,
      cursorTrasEco: cursorTrasEco! - T,
      pisoTrasReinicio: (floorOf(uid) as number) - T,
      conflictosTrasReinicio: engine.__getConflictsForTests().map(c => c.docId),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      conflictosAntes: 1,
      cursorTrasEco: 595_000,
      // El conflicto (T+5000) queda por encima del piso: 1 ms por debajo de
      // el, menos el margen de 5 min, igual que el cursor.
      pisoTrasReinicio: 5_000 - 1 - CURSOR_SAFETY_MARGIN_MS,
      conflictosTrasReinicio: ['doc-c'],
      local: 'lo mio',
    });
  });

  it('R9-106: resolver un conflicto con keepMine no entierra otro pendiente de la misma coleccion', async () => {
    const uid = 'uid-106-dos';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid);
    localStore.set('doc-a', {value: 'mio a', updatedAt: T});
    localStore.set('doc-b', {value: 'mio b', updatedAt: T + 60_000});
    const suyoA = {id: 'doc-a', data: {value: 'suyo a', updatedAt: T + 5_000}};
    const suyoB = {
      id: 'doc-b',
      data: {value: 'suyo b', updatedAt: T + 65_000},
    };
    fire(uid, [suyoA]);
    await settle();
    fire(uid, [suyoB]);
    await settle();
    // Control: dos conflictos pendientes.
    expect(engine.__getConflictsForTests().map(c => c.docId)).toEqual([
      'doc-a',
      'doc-b',
    ]);

    await engine.resolveConflict('test__doc-a', 'keepMine');
    await settle();
    await engine.__flushForTests();
    await settle();
    // keepMine avanza el cursor a «ahora» (su updatedAt re-sellado).
    const cursorTrasResolver = engine.__getCursorForTests('test')!;
    expect(cursorTrasResolver).toBeGreaterThan(T + HOUR - 60_000);

    await restart(engine, uid);
    const pushedA = mockDocSets.filter(d => d.id === 'doc-a').at(-1)!;
    fire(uid, [
      {id: 'doc-a', data: pushedA.data as Record<string, unknown>},
      suyoB,
    ]);
    await settle();

    // Pre-fix: piso = ahora - 5 min, doc-b (de hace 1 hora) no volvia.
    expect(engine.__getConflictsForTests().map(c => c.docId)).toEqual([
      'doc-b',
    ]);
    expect(localStore.get('doc-b')?.value).toBe('mio b');
  });

  it('R9-46 + R9-106: un doc saltado (la lectura local fallo) tampoco lo entierra un lote posterior', async () => {
    const uid = 'uid-106-saltado';
    const T = Date.now() - HOUR;
    let dbReady = false;
    const {engine, adapter, localStore} = await engineFor(uid, false);
    // La BD aun no esta lista: la lectura de doc-viejo falla. (Se cambia el
    // metodo del adaptador YA enganchado: un segundo `register()` no cambia
    // el adaptador que usa el listener.)
    adapter.getLocal = async id => {
      if (id === 'doc-viejo' && !dbReady) throw new Error('database is locked');
      return localStore.get(id) ?? null;
    };
    const viejo = {id: 'doc-viejo', data: {value: 'remoto', updatedAt: T}};
    fire(uid, [viejo]);
    await settle();
    // Control: el doc se salto de verdad.
    expect(localStore.has('doc-viejo')).toBe(false);
    fire(uid, [
      {id: 'doc-nuevo', data: {value: 'otro', updatedAt: T + 600_000}},
    ]);
    await settle();

    dbReady = true;
    await restart(engine, uid);
    fire(uid, [viejo]);
    await settle();

    // Pre-fix: el lote de doc-nuevo llevaba el cursor a T+600000, el piso a
    // T+300000, y doc-viejo no volvia a llegar nunca.
    expect(localStore.get('doc-viejo')?.value).toBe('remoto');
  });

  it('control: sin nada sin asentar, el cursor avanza igual que hoy y no se guarda ningun conjunto', async () => {
    // No discrimina contra R9-39, a proposito: impide que el arreglo retenga
    // el piso sin motivo, que es pura cuota.
    const uid = 'uid-106-control';
    const T = Date.now() - HOUR;
    const {engine} = await engineFor(uid);
    fire(uid, [
      {id: 'd1', data: {value: 'a', updatedAt: T + 1_000}},
      {id: 'd2', data: {value: 'b', updatedAt: T + 2_000}},
    ]);
    await settle();
    fire(uid, [{id: 'd3', data: {value: 'c', updatedAt: T + 9_000}}]);
    await settle();

    await restart(engine, uid);
    expect({
      cursor: await AsyncStorage.getItem(cursorStorageKey('test', uid)),
      conjunto: await AsyncStorage.getItem(unsettledStorageKey('test', uid)),
      piso: floorOf(uid),
    }).toEqual({
      cursor: String(T + 9_000),
      conjunto: null,
      piso: T + 9_000 - CURSOR_SAFETY_MARGIN_MS,
    });
  });

  it('el piso se libera al resolver: tras el reinicio vuelve a cursor - 5 min', async () => {
    const uid = 'uid-106-libera';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid);
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T});
    fire(uid, [{id: 'doc-c', data: {value: 'lo suyo', updatedAt: T + 5_000}}]);
    await settle();
    fire(uid, [{id: 'doc-eco', data: {value: 'x', updatedAt: T + 600_000}}]);
    await settle();
    // Control: mientras esta pendiente, el conjunto guardado lo retiene.
    expect(
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', uid)))!,
      ),
    ).toEqual({'doc-c': T + 5_000});

    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await restart(engine, uid);

    // Sin liberarlo, el piso se quedaba en el conflicto ya resuelto para
    // siempre: cada arranque releia la coleccion desde ahi.
    expect({
      conjunto: await AsyncStorage.getItem(unsettledStorageKey('test', uid)),
      piso: floorOf(uid),
    }).toEqual({
      conjunto: null,
      piso: T + 600_000 - CURSOR_SAFETY_MARGIN_MS,
    });
  });

  it('el piso se libera cuando un doc saltado por fin se aplica', async () => {
    const uid = 'uid-106-libera-saltado';
    const T = Date.now() - HOUR;
    let dbReady = false;
    const {engine, adapter, localStore} = await engineFor(uid, false);
    adapter.getLocal = async id => {
      if (!dbReady) throw new Error('database is locked');
      return localStore.get(id) ?? null;
    };
    const viejo = {id: 'doc-viejo', data: {value: 'remoto', updatedAt: T}};
    fire(uid, [viejo]);
    await settle();
    // Control: el doc se salto y quedo retenido.
    expect(localStore.has('doc-viejo')).toBe(false);
    expect(
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', uid)))!,
      ),
    ).toEqual({'doc-viejo': T});
    dbReady = true;
    fire(uid, [
      {id: 'doc-nuevo', data: {value: 'otro', updatedAt: T + 600_000}},
    ]);
    await settle();

    await restart(engine, uid);
    fire(uid, [viejo]);
    await settle();
    // Control: esta vez si se aplico.
    expect(localStore.get('doc-viejo')?.value).toBe('remoto');

    await restart(engine, uid);
    expect({
      conjunto: await AsyncStorage.getItem(unsettledStorageKey('test', uid)),
      piso: floorOf(uid),
    }).toEqual({
      conjunto: null,
      piso: T + 600_000 - CURSOR_SAFETY_MARGIN_MS,
    });
  });

  it('el piso se libera si un doc retenido desaparece de la nube (removed)', async () => {
    const uid = 'uid-106-removed';
    const T = Date.now() - HOUR;
    const {engine, adapter} = await engineFor(uid, false);
    adapter.getLocal = async id => {
      if (id === 'doc-viejo') throw new Error('database is locked');
      return null;
    };
    fire(uid, [{id: 'doc-viejo', data: {value: 'remoto', updatedAt: T}}]);
    await settle();
    fire(uid, [
      {id: 'doc-nuevo', data: {value: 'otro', updatedAt: T + 600_000}},
    ]);
    await settle();
    // Control: retenido.
    expect(
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', uid)))!,
      ),
    ).toEqual({'doc-viejo': T});

    fireRemote(uid, [
      {
        type: 'removed',
        // Como en Firestore, el `removed` trae la ultima version del doc.
        doc: {
          id: 'doc-viejo',
          exists: false,
          data: () => ({value: 'remoto', updatedAt: T}),
        },
      },
    ]);
    await settle();
    // Un doc que ya no existe nunca se va a volver a entregar para asentarse:
    // retenerlo dejaba el piso abajo para siempre.
    await restart(engine, uid);
    expect(floorOf(uid)).toBe(T + 600_000 - CURSOR_SAFETY_MARGIN_MS);
  });

  it('si el conjunto no llega a disco, el cursor mismo no pasa el doc retenido; y en cuanto llega, avanza', async () => {
    const uid = 'uid-106-disco';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid);
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T});
    const setItem = AsyncStorage.setItem as unknown as jest.Mock;
    const realSetItem = setItem.getMockImplementation()!;
    let diskFull = true;
    setItem.mockImplementation(async (k: string, v: string) => {
      if (diskFull && k === unsettledStorageKey('test', uid)) {
        throw new Error('database or disk is full');
      }
      return realSetItem(k, v);
    });
    try {
      fire(uid, [
        {id: 'doc-c', data: {value: 'lo suyo', updatedAt: T + 5_000}},
        {id: 'doc-eco', data: {value: 'x', updatedAt: T + 600_000}},
      ]);
      await settle();
      // Control: el conflicto existe, y lo que se retiene es el.
      expect(engine.__getConflictsForTests().map(c => c.docId)).toEqual([
        'doc-c',
      ]);
      // El conjunto no se guardo: el cursor persistido es lo unico que habra
      // tras un reinicio, y no puede pasar el conflicto.
      const cursorSinConjunto = Number(
        await AsyncStorage.getItem(cursorStorageKey('test', uid)),
      );
      expect(cursorSinConjunto).toBeLessThan(T + 5_000);

      diskFull = false;
      fire(uid, [{id: 'doc-otro', data: {value: 'y', updatedAt: T + 700_000}}]);
      await settle();
      expect({
        conjunto: JSON.parse(
          (await AsyncStorage.getItem(unsettledStorageKey('test', uid)))!,
        ),
        cursor: await AsyncStorage.getItem(cursorStorageKey('test', uid)),
      }).toEqual({
        conjunto: {'doc-c': T + 5_000},
        cursor: String(T + 700_000),
      });
    } finally {
      setItem.mockImplementation(realSetItem);
    }
  });

  it('un conjunto ilegible en disco: el enganche relee la coleccion desde 0, como un cursor ilegible', async () => {
    const uid = 'uid-106-ilegible';
    const T = Date.now() - HOUR;
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    await AsyncStorage.setItem(unsettledStorageKey('test', uid), '{no es json');
    await engineFor(uid);
    // No se sabe que docs retenia: menos que todo podria dejar uno enterrado.
    expect(floorOf(uid)).toBe(0);
  });

  it('al salir Ana, su conjunto en memoria se va con ella: no le baja el piso a Beto', async () => {
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor('uid-ana');
    await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
    const betoCursor = Date.now() - 60_000;
    await AsyncStorage.setItem(
      cursorStorageKey('test', 'uid-beto'),
      String(betoCursor),
    );
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T});
    fire('uid-ana', [
      {id: 'doc-c', data: {value: 'lo suyo', updatedAt: T + 5_000}},
    ]);
    await settle();
    // Control: Ana lo retiene.
    expect(
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-ana')))!,
      ),
    ).toEqual({'doc-c': T + 5_000});

    engine.stop();
    await engine.start('uid-beto');
    await settle();
    // Beto recibe un conflicto suyo, y eso guarda SU conjunto.
    localStore.set('b1', {value: 'de-beto', updatedAt: betoCursor + 10_000});
    fire('uid-beto', [
      {id: 'b1', data: {value: 'otro', updatedAt: betoCursor + 15_000}},
    ]);
    await settle();

    // Sin limpiarlo en stop(), el enganche de Beto encontraba el de Ana en la
    // cache: su piso bajaba a la hora del conflicto de Ana y doc-c se
    // guardaba bajo la clave de Beto.
    expect({
      betoFloor: floorOf('uid-beto'),
      conjuntoBeto: JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-beto')))!,
      ),
    }).toEqual({
      betoFloor: betoCursor - CURSOR_SAFETY_MARGIN_MS,
      conjuntoBeto: {b1: betoCursor + 15_000},
    });
  });

  // R9-204 — keepMine tambien escribe la fila local (el sello nuevo).
  it.each<['keepMine' | 'keepTheirs' | 'merge']>([
    ['keepMine'],
    ['keepTheirs'],
    ['merge'],
  ])(
    'R9-153: %s con el apply local en vuelo al cambiar de cuenta no escribe nada en la sesion de Beto',
    async choice => {
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor('uid-ana');
      await AsyncStorage.setItem('@sync_first_push_done:uid-beto', '2');
      localStore.set('doc-c', {value: 'lo mio', updatedAt: T});
      fire('uid-ana', [
        {id: 'doc-c', data: {value: 'lo suyo', updatedAt: T + 5_000}},
      ]);
      await settle();
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const applies: string[] = [];
      adapter.applyRemoteUpsert = async (id, data) => {
        applies.push(id);
        await gate;
        localStore.set(id, data);
      };

      const resolving = engine.resolveConflict(
        'test__doc-c',
        choice,
        choice === 'merge' ? {value: 'combinado', updatedAt: 0} : undefined,
      );
      resolving.catch(() => undefined);
      await settle();
      // Control: el apply esta EN VUELO cuando cambia la cuenta.
      expect(applies).toEqual(['doc-c']);
      engine.stop();
      await engine.start('uid-beto');
      await settle();
      release();
      await expect(resolving).rejects.toThrow('the session ended');
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: la auditoria de Ana caia en users/uid-beto/conflicts, su
      // updatedAt en el cursor de Beto y, con merge, el valor combinado en
      // users/uid-beto/test.
      expect({
        enBeto: mockDocSets
          .filter(d => d.path.startsWith('users/uid-beto/'))
          .map(d => `${d.path}/${d.id}`),
        cursorBeto: await AsyncStorage.getItem(
          cursorStorageKey('test', 'uid-beto'),
        ),
        // Y a Ana se le sigue reteniendo: el conflicto le vuelve al regresar.
        conjuntoAna: JSON.parse(
          (await AsyncStorage.getItem(unsettledStorageKey('test', 'uid-ana')))!,
        ),
      }).toEqual({
        enBeto: [],
        cursorBeto: null,
        conjuntoAna: {'doc-c': T + 5_000},
      });
    },
  );
});

describe('R9-160 — con un conflicto pendiente, lo que escribe despues el otro telefono refresca «su version» y no pisa «lo mio»', () => {
  // `applyRemoteChange` no miraba si el doc tenia un conflicto pendiente. Un
  // cambio posterior del otro telefono (R2, fuera de la ventana de 30 s y mas
  // nuevo que lo local) entraba por LWW: L desaparecia de SQLite, y desde
  // 6440ca0 (R9-36) la pantalla mostraba R2 como «Tu version» y keepMine subia
  // R2. L solo quedaba en la auditoria, que no se ve.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const HOUR = 60 * 60 * 1000;
  const L = 'L: mi parrafo';
  const R = 'R: su parrafo';
  const R2 = 'R2: su parrafo, dos minutos despues';

  type Doc = {id: string; data: Record<string, unknown>};

  function fire(uid: string, docs: Doc[]): void {
    fireRemote(
      uid,
      docs.map(d => ({
        type: 'modified',
        doc: {id: d.id, exists: true, data: () => d.data},
      })),
    );
  }

  /** Cierra la app y la vuelve a abrir con la misma cuenta. */
  async function restart(engine: SyncEngine, uid: string): Promise<void> {
    engine.stop();
    await engine.start(uid);
    await settle();
  }

  function pushesOf(uid: string, id: string): Array<Record<string, unknown>> {
    return mockDocSets
      .filter(d => d.path === `users/${uid}/test` && d.id === id)
      .map(d => d.data as Record<string, unknown>);
  }

  /** Un conflicto de verdad de hace una hora: L local en T, y R, del otro
   *  telefono, 10 s despues y con otro valor. */
  async function pendingConflict(uid: string) {
    // Sin subida inicial: lo unico que sube `doc-c` es lo que la prueba hace.
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const T = Date.now() - HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    fixture.localStore.set('doc-c', {value: L, updatedAt: T});
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    fire(uid, [{id: 'doc-c', data: {value: R, updatedAt: T + 10_000}}]);
    await settle();
    // Control: el conflicto L/R existe, y nada se aplico en local.
    expect(
      engine.__getConflictsForTests().map(c => c.remoteVersion.value),
    ).toEqual([R]);
    expect(fixture.localStore.get('doc-c')?.value).toBe(L);
    return {engine, T, ...fixture};
  }

  function theirs(engine: SyncEngine) {
    return engine.__getConflictsForTests().map(c => ({
      value: c.remoteVersion.value,
      deleted: c.remoteVersion.deleted === true,
    }));
  }

  it('C: R2 llega dos minutos despues: lo local sigue en L, el conflicto trae R2, y keepMine sube L', async () => {
    const uid = 'uid-160-c';
    const {engine, T, localStore} = await pendingConflict(uid);

    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();
    const [conflict] = engine.__getConflictsForTests();
    const afterR2 = {
      local: localStore.get('doc-c')?.value,
      theirs: conflict?.remoteVersion.value,
      differing: conflict?.differingFields,
      readCurrentLocal: (await engine.readCurrentLocal('test__doc-c'))?.value,
    };

    await engine.resolveConflict('test__doc-c', 'keepMine');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix (sonda de la S25): local R2, «Tu version» R2, keepMine subia R2.
    expect({
      ...afterR2,
      pushed: pushesOf(uid, 'doc-c').map(p => p.value),
    }).toEqual({
      local: L,
      theirs: R2,
      differing: ['value'],
      readCurrentLocal: L,
      pushed: [L],
    });
  });

  it('C: keepTheirs aplica R2, la version del otro de AHORA, no la foto R', async () => {
    const uid = 'uid-160-c-suyo';
    const {engine, T, localStore} = await pendingConflict(uid);
    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();

    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    expect({
      local: localStore.get('doc-c')?.value,
      // La nube ya tiene R2: no hay nada que subir.
      pushed: pushesOf(uid, 'doc-c'),
      conflicts: engine.__getConflictsForTests(),
    }).toEqual({local: R2, pushed: [], conflicts: []});
  });

  it('el eco de una edicion propia durante el conflicto no pasa a ser «su version»', async () => {
    const uid = 'uid-160-eco';
    const {engine, T, localStore, adapter} = await pendingConflict(uid);
    // La cadena de lotes de la coleccion queda ocupada (R9-175): el lote de
    // otro doc espera su lectura local.
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    const getLocal = adapter.getLocal.bind(adapter);
    adapter.getLocal = async id => {
      if (id === 'docX') await puerta;
      return getLocal(id);
    };
    fire(uid, [{id: 'docX', data: {value: 'x', updatedAt: T + 5_000}}]);
    await settle();
    const desde = mockDelivered.length;

    // El usuario sigue escribiendo en ESTE telefono (el caso de R9-36): L1 y,
    // 3 s despues, L2 suben. El eco de cada una LLEGA con su escritura en
    // vuelo, como en el SDK, y espera la cadena; los acks pasan. Al abrirla,
    // el eco de L1 se procesa con la nube y el sello ya en L2: es mas viejo
    // que lo local, esta dentro de la ventana y tiene otro valor. Lo decide el
    // veredicto de su llegada (`ownArrived`).
    for (const edit of [
      {value: 'L1: sigo escribiendo', updatedAt: T + 12_000},
      {value: 'L2: y un poco mas', updatedAt: T + 15_000},
    ]) {
      localStore.set('doc-c', edit);
      engine.queueWrite('test', 'doc-c', edit);
      await settle();
      await engine.__flushForTests();
      await settle();
    }
    const antes = {
      entregas: mockDelivered
        .slice(desde)
        .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
        .map(d => `${d.type}:${d.via}`),
      docX: localStore.get('docX')?.value ?? null,
      cola: engine.__getQueueForTests().length,
    };
    abrir();
    await settle();

    // Pre-fix: el eco tardio se registraba como conflicto nuevo y L1 (lo mio)
    // pasaba a ser «su version». R9-244 — esta prueba entregaba antes dos
    // copias de L1 con `fire`, con la nube ya en L1 y nada en vuelo: el SDK
    // no levanta un cambio con los mismos datos (`docsEqual`), y el eco tardio
    // de verdad no tenia prueba.
    expect({
      antes, // CONTROL: los dos ecos llegaron y esperan, y los acks pasaron
      suya: theirs(engine),
      local: localStore.get('doc-c')?.value,
      nube: pushesOf(uid, 'doc-c').map(p => p.value),
    }).toEqual({
      antes: {
        entregas: ['modified:echo', 'modified:echo'],
        docX: null,
        cola: 0,
      },
      suya: [{value: R, deleted: false}],
      local: 'L2: y un poco mas',
      nube: ['L1: sigo escribiendo', 'L2: y un poco mas'],
    });
  });

  it.each<['keepMine' | 'keepTheirs']>([['keepMine'], ['keepTheirs']])(
    'el otro telefono lo borra: L no se borra, «su version» pasa a ser la lapida, y %s hace lo que dice',
    async choice => {
      const uid = `uid-160-lapida-${choice}`;
      const {engine, T, localStore, remoteDeleteCalls} =
        await pendingConflict(uid);
      const lapida = {
        value: R,
        updatedAt: T + 120_000,
        deleted: true,
        deletedAt: T + 120_000,
      };
      fire(uid, [{id: 'doc-c', data: lapida}]);
      await settle();
      const trasLapida = {
        local: localStore.get('doc-c')?.value,
        theirs: theirs(engine),
        deletes: [...remoteDeleteCalls],
      };

      await engine.resolveConflict('test__doc-c', choice);
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: la lapida entraba por LWW y L desaparecia antes de que el
      // usuario pudiera elegir.
      expect({
        trasLapida,
        local: localStore.get('doc-c')?.value ?? null,
        pushed: pushesOf(uid, 'doc-c').map(p => ({
          value: p.value,
          deleted: p.deleted,
        })),
      }).toEqual({
        trasLapida: {
          local: L,
          theirs: [{value: R, deleted: true}],
          deletes: [],
        },
        ...(choice === 'keepMine'
          ? // «Conservar lo mio» revive la nota en la nube.
            {local: L, pushed: [{value: L, deleted: false}]}
          : // «Lo suyo» es el borrado: la nube ya lo tiene.
            {local: null, pushed: []}),
      });
    },
  );

  it('si el otro vuelve a escribir lo mismo que L, el conflicto se disuelve y el doc se libera', async () => {
    const uid = 'uid-160-disuelto';
    const {engine, T, localStore} = await pendingConflict(uid);

    fire(uid, [{id: 'doc-c', data: {value: L, updatedAt: T + 120_000}}]);
    await settle();

    // Pre-fix: R2 (= L) entraba por LWW y el conflicto L/R seguia abierto, con
    // «su version» en R, que ya no esta en ninguna parte.
    expect({
      conflicts: engine.__getConflictsForTests(),
      local: localStore.get('doc-c'),
      conjunto: await AsyncStorage.getItem(unsettledStorageKey('test', uid)),
    }).toEqual({
      conflicts: [],
      local: {value: L, updatedAt: T + 120_000},
      conjunto: null,
    });
  });

  it('borre la nota aqui y despues el otro escribe R2: lo mio sigue borrado y «su version» pasa a R2', async () => {
    const uid = 'uid-160-borrado-aqui';
    const {engine, localStore, remoteUpsertCalls} = await pendingConflict(uid);

    // El usuario borra la nota en ESTE telefono, y su lapida sube.
    localStore.delete('doc-c');
    engine.queueDelete('test', 'doc-c', {value: L});
    await settle();
    await engine.__flushForTests();
    await settle();
    const miLapida = pushesOf(uid, 'doc-c').at(-1)!;
    // Control: la lapida subio de verdad.
    expect(miLapida.deleted).toBe(true);
    // Su eco vuelve: es mio, no «su version».
    fire(uid, [{id: 'doc-c', data: miLapida}]);
    await settle();
    const trasMiEco = theirs(engine);

    // El otro telefono escribe despues.
    fire(uid, [
      {
        id: 'doc-c',
        data: {value: R2, updatedAt: (miLapida.updatedAt as number) + 1_000},
      },
    ]);
    await settle();

    // Pre-fix: sin copia local, R2 entraba sin mas, y la pantalla la mostraba
    // como «Tu version» con «su version» en R.
    expect({
      trasMiEco,
      trasR2: theirs(engine),
      local: localStore.has('doc-c'),
      aplicados: remoteUpsertCalls.map(c => c.data.value),
    }).toEqual({
      trasMiEco: [{value: R, deleted: false}],
      trasR2: [{value: R2, deleted: false}],
      local: false,
      aplicados: [],
    });
  });

  it.each<
    [string, Record<string, unknown>, 'antes' | 'cerrada', {value: string}]
  >([
    ['R2 llega antes del reinicio', {value: R2}, 'antes', {value: R2}],
    ['R2 se escribe con la app cerrada', {value: R2}, 'cerrada', {value: R2}],
    [
      'la lapida del otro llega antes del reinicio',
      {value: R, deleted: true, deletedAt: 1},
      'antes',
      {value: R},
    ],
    [
      'la lapida del otro se escribe con la app cerrada',
      {value: R, deleted: true, deletedAt: 1},
      'cerrada',
      {value: R},
    ],
  ])(
    'reiniciar antes de resolver no le abre la puerta al LWW: %s, y el conflicto vuelve con eso y L en local',
    async (_name, cambio, cuando, valor) => {
      const uid = `uid-160-reinicio-${cambio.deleted ? 'lapida' : 'r2'}-${cuando}`;
      const {engine, T, localStore} = await pendingConflict(uid);
      const suyo = {id: 'doc-c', data: {...cambio, updatedAt: T + 120_000}};
      const suVersion = {...valor, deleted: cambio.deleted === true};
      if (cuando === 'antes') {
        fire(uid, [suyo]);
        await settle();
        // Control: sin reiniciar, ya lo refresca el conflicto en memoria.
        expect(theirs(engine)).toEqual([suVersion]);
      }

      await restart(engine, uid);
      // Lo que la nube le entrega al enganche nuevo: su version de ahora.
      fire(uid, [suyo]);
      await settle();

      // Tras el reinicio solo quedaba la ventana de 30 s, y el cambio del otro
      // (a 2 min de L) ya no se detectaba: entraba por LWW y L se perdia igual.
      expect({
        suVersion: theirs(engine),
        local: localStore.get('doc-c')?.value,
      }).toEqual({suVersion: [suVersion], local: L});
    },
  );

  it('una lapida del otro que trae los mismos campos que L no disuelve el conflicto', async () => {
    // El otro telefono pudo haber tomado L antes de borrar: su lapida lleva
    // la ultima copia que tenia (queueDelete), igual a lo mio. Sigue siendo un
    // borrado contra una nota viva.
    const uid = 'uid-160-lapida-igual';
    const {engine, T, localStore, remoteDeleteCalls} =
      await pendingConflict(uid);
    fire(uid, [
      {
        id: 'doc-c',
        data: {value: L, updatedAt: T + 120_000, deleted: true, deletedAt: 1},
      },
    ]);
    await settle();

    expect({
      theirs: theirs(engine),
      differing: engine.__getConflictsForTests().map(c => c.differingFields),
      local: localStore.get('doc-c')?.value,
      deletes: remoteDeleteCalls,
    }).toEqual({
      theirs: [{value: L, deleted: true}],
      differing: [['value']],
      local: L,
      deletes: [],
    });
  });

  it('un arranque con la base sin abrir (R9-46) no le borra la marca a un conflicto retenido', async () => {
    const uid = 'uid-160-saltado-despues';
    const {engine, T, adapter, localStore} = await pendingConflict(uid);
    const suyo = {id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}};
    fire(uid, [suyo]);
    await settle();

    // Arranque en frio con la base todavia sin abrir: la redelivery se salta.
    let dbReady = false;
    adapter.getLocal = async id => {
      if (!dbReady) throw new Error('Database not initialized');
      return localStore.get(id) ?? null;
    };
    await restart(engine, uid);
    fire(uid, [suyo]);
    await settle();
    // Control: se salto de verdad.
    expect(engine.__getConflictsForTests()).toEqual([]);

    dbReady = true;
    await restart(engine, uid);
    fire(uid, [suyo]);
    await settle();

    expect({
      theirs: theirs(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({theirs: [{value: R2, deleted: false}], local: L});
  });

  it('un doc saltado (R9-46) que despues resulta ser un conflicto queda marcado como conflicto', async () => {
    const uid = 'uid-160-saltado-antes';
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const T = Date.now() - HOUR;
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    localStore.set('doc-c', {value: L, updatedAt: T});
    let dbReady = false;
    adapter.getLocal = async id => {
      if (!dbReady) throw new Error('Database not initialized');
      return localStore.get(id) ?? null;
    };
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    await settle();
    const suyo = {id: 'doc-c', data: {value: R, updatedAt: T + 10_000}};
    fire(uid, [suyo]);
    await settle();

    // El mismo R, ya con la base abierta: ahora si es un conflicto.
    dbReady = true;
    await restart(engine, uid);
    fire(uid, [suyo]);
    await settle();
    // Control: el conflicto se detecto (por la ventana).
    expect(theirs(engine)).toEqual([{value: R, deleted: false}]);

    // El otro escribe R2 con la app cerrada.
    await restart(engine, uid);
    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();

    expect({
      theirs: theirs(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({theirs: [{value: R2, deleted: false}], local: L});
  });

  it('tras reiniciar, una copia propia mas vieja que lo local no pasa a ser «su version», aunque este fuera de la ventana', async () => {
    const uid = 'uid-160-eco-reinicio';
    const {engine, T, localStore} = await pendingConflict(uid);
    // El usuario sigue escribiendo: L1 sube y su eco vuelve...
    const L1 = {value: 'L1: sigo escribiendo', updatedAt: T + 60_000};
    localStore.set('doc-c', L1);
    engine.queueWrite('test', 'doc-c', L1);
    await settle();
    fire(uid, [{id: 'doc-c', data: L1}]);
    await settle();
    // ...y L2, un minuto despues, todavia no subio cuando se cierra la app.
    localStore.set('doc-c', {value: 'L2: sin subir', updatedAt: T + 120_000});

    await restart(engine, uid);
    // La nube tiene L1: mas vieja que lo local, a 60 s, y con otro valor.
    fire(uid, [{id: 'doc-c', data: L1}]);
    await settle();

    expect({
      theirs: theirs(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({theirs: [], local: 'L2: sin subir'});
  });

  it('R9-181: el otro lo borra de verdad y yo sigo escribiendo: el eco de lo mio no lleva la marca a una copia mia, y tras reiniciar no pasa a ser «su version»', async () => {
    const uid = 'uid-181-marca-propia';
    const {engine, T, localStore} = await pendingConflict(uid);
    // Borrado de verdad: la lectura dice «no existe», nada se toca en local y
    // el doc sale del conjunto; el conflicto sigue en memoria.
    fireRemote(uid, [
      {
        type: 'removed',
        doc: {
          id: 'doc-c',
          exists: true,
          data: () => ({value: R, updatedAt: T + 10_000}),
        },
      },
    ]);
    await settle();
    // E sube y su eco vuelve: el conflicto lo vuelve a retener...
    const E = {value: 'E: lo reescribo', updatedAt: T + 60_000};
    localStore.set('doc-c', E);
    engine.queueWrite('test', 'doc-c', E);
    await settle();
    fire(uid, [{id: 'doc-c', data: E}]);
    await settle();
    const retenidoTrasEco = JSON.parse(
      (await AsyncStorage.getItem(`@sync_conflicted_test:${uid}`)) ?? '[]',
    );
    // ...y E2, un minuto despues, todavia no subio cuando se cierra la app.
    localStore.set('doc-c', {value: 'E2: sin subir', updatedAt: T + 120_000});
    await restart(engine, uid);
    fire(uid, [{id: 'doc-c', data: E}]);
    await settle();

    expect({
      retenidoTrasEco, // CONTROL
      theirs: theirs(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      retenidoTrasEco: ['doc-c'],
      theirs: [],
      local: 'E2: sin subir',
    });
  });

  it('R9-181: la marca sigue a «su version» mas nueva: mientras el conflicto espera, el piso no se queda en la primera copia', async () => {
    const uid = 'uid-181-marca-suya';
    const {engine, T} = await pendingConflict(uid);
    const marca = async () =>
      JSON.parse(
        (await AsyncStorage.getItem(unsettledStorageKey('test', uid)))!,
      )['doc-c'] - T;
    const marcaAntes = await marca();
    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();

    // No cambia que el conflicto vuelva tras reiniciar (R2 es mas nuevo que
    // L, y eso ya lo re-detecta), sino cuanto relee cada enganche mientras
    // espera: sin esto la marca se quedaba en R.
    expect({
      marcaAntes, // CONTROL
      theirs: theirs(engine).map(t => t.value), // CONTROL: R2 es «su version»
      marca: await marca(),
    }).toEqual({marcaAntes: 10_000, theirs: [R2], marca: 120_000});
  });

  it('control: tras resolver, lo retenido se va con el conflicto: despues de reiniciar, un cambio posterior del otro entra por LWW', async () => {
    // No discrimina contra R9-160, a proposito: impide que la marca que
    // sobrevive al reinicio convierta en conflicto lo que ya no lo es.
    // R9-180 — tampoco vigila que `resolveConflict` suelte la marca: el eco de
    // keepMine (L, sellado ahora) llega antes del reinicio y la rama retenida,
    // sin campos distintos, lo aplica por LWW y la asienta ella sola. Esa
    // guarda la vigila la siguiente, donde el eco no llega.
    const uid = 'uid-160-control';
    const {engine, T, localStore} = await pendingConflict(uid);
    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();
    await engine.resolveConflict('test__doc-c', 'keepMine');
    await settle();
    await engine.__flushForTests();
    await settle();

    await restart(engine, uid);
    // Una hora despues de keepMine de verdad: a `Date.now()` caia dentro de
    // la ventana de 30 s del eco de keepMine y era un conflicto legitimo.
    const R3 = 'R3: el otro edita una hora despues';
    fire(uid, [{id: 'doc-c', data: {value: R3, updatedAt: Date.now() + HOUR}}]);
    await settle();

    expect({
      conflicts: engine.__getConflictsForTests(),
      local: localStore.get('doc-c')?.value,
    }).toEqual({conflicts: [], local: R3});
  });

  it('R9-180: keepMine sin red y la app se cierra antes de subir: la marca se va igual, y al volver lo posterior del otro entra por LWW', async () => {
    // Aqui el eco de keepMine no llega antes del reinicio, asi que lo unico
    // que suelta la marca es `resolveConflict`. El usuario elige sin red (el
    // flush no sale), la app se cierra, vuelve sin red, y R3 entra por el
    // listener antes de que NetInfo avise que hay red: el stream de Firestore
    // y NetInfo reconectan cada uno por su lado.
    const uid = 'uid-160-sin-red';
    const {engine, T, localStore} = await pendingConflict(uid);
    fire(uid, [{id: 'doc-c', data: {value: R2, updatedAt: T + 120_000}}]);
    await settle();
    engine.__setOnlineForTests(false);
    await engine.resolveConflict('test__doc-c', 'keepMine');
    await settle();
    // Control del mecanismo: keepMine espera en la cola, sin subir y sin eco.
    expect(engine.__getQueueForTests().map(q => q.id)).toEqual(['doc-c']);
    expect(pushesOf(uid, 'doc-c')).toEqual([]);
    expect(mockDelivered.filter(d => d.via === 'echo')).toEqual([]);
    const marcaTrasResolver = await AsyncStorage.getItem(
      unsettledStorageKey('test', uid),
    );

    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    await restart(engine, uid);
    const R3 = 'R3: el otro edita una hora despues';
    fire(uid, [{id: 'doc-c', data: {value: R3, updatedAt: Date.now() + HOUR}}]);
    await settle();

    // Sin la guarda, la marca seguia en disco: el piso bajaba hasta R2, R2
    // volvia como conflicto al enganchar, y R3 lo refrescaba (L contra R3)
    // cuando el usuario ya habia elegido.
    expect({
      marcaTrasResolver,
      conflicts: engine
        .__getConflictsForTests()
        .map(c => c.remoteVersion.value),
      local: localStore.get('doc-c')?.value,
      pushes: pushesOf(uid, 'doc-c'),
    }).toEqual({marcaTrasResolver: null, conflicts: [], local: R3, pushes: []});
  });
});

describe('R9-161 — «quedarme con lo suyo» deja lo local igual que la nube', () => {
  // keepTheirs aplicaba `conflict.remoteVersion` y no encolaba nada: «la nube
  // ya lo tiene». Deja de ser cierto si la nube se movio desde la deteccion.
  // Lo que movio el OTRO telefono ya lo refresca R9-160; lo que queda es lo
  // de ESTE: su borrado (F3), una edicion que ya subio, o una que sigue en la
  // cola. Entonces lo local quedaba en R y la nube en otra cosa, para siempre
  // si otro doc llevaba el cursor por encima.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const HOUR = 60 * 60 * 1000;
  const L = 'L: mi parrafo';
  const R = 'R: su parrafo';
  const R2 = 'R2: su parrafo, dos minutos despues';

  type Doc = {id: string; data: Record<string, unknown>};

  /** Un telefono con un conflicto L/R pendiente sobre doc-c (L en T, R 10 s
   *  despues), y la nube de la cuenta: lo ultimo que le llego, sea lo que la
   *  prueba entrega por el listener o lo que el motor subio. `antes` corre
   *  entre el arranque y la llegada de R. */
  async function phoneWithConflict(
    uid: string,
    antes?: (engine: SyncEngine, T: number) => Promise<void>,
  ) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const T = Date.now() - HOUR;
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    fixture.localStore.set('doc-c', {value: L, updatedAt: T});
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    await antes?.(engine, T);

    const nube = new Map<string, Record<string, unknown>>();
    let vistos = 0;
    const absorber = () => {
      for (const d of mockDocSets.slice(vistos)) {
        if (d.path === `users/${uid}/test`) {
          nube.set(d.id, d.data as Record<string, unknown>);
        }
      }
      vistos = mockDocSets.length;
    };
    const entregar = (docs: Doc[]) => {
      absorber();
      for (const d of docs) nube.set(d.id, d.data);
      fireRemote(
        uid,
        docs.map(d => ({
          type: 'modified',
          doc: {id: d.id, exists: true, data: () => d.data},
        })),
      );
    };
    const sincronizar = async () => {
      await settle();
      await engine.__flushForTests();
      await settle();
      absorber();
    };
    /** Lo local y la nube de doc-c: el valor, o null si esta borrado. */
    const estado = () => {
      const enNube = nube.get('doc-c');
      return {
        local: fixture.localStore.get('doc-c')?.value ?? null,
        nube: enNube && enNube.deleted !== true ? enNube.value : null,
      };
    };
    /** Cierra y abre la app: el enganche nuevo recibe de la nube todo lo que
     *  pasa su piso (el mock filtra por el `where`). */
    const reiniciar = async () => {
      engine.stop();
      await engine.start(uid);
      await settle();
      entregar([...nube].map(([id, data]) => ({id, data})));
      await settle();
    };
    const subidasDe = (id: string) =>
      mockDocSets
        .filter(d => d.path === `users/${uid}/test` && d.id === id)
        .map(d => d.data as Record<string, unknown>);

    entregar([{id: 'doc-c', data: {value: R, updatedAt: T + 10_000}}]);
    await settle();
    // Control: el conflicto L/R existe.
    expect(
      engine.__getConflictsForTests().map(c => c.remoteVersion.value),
    ).toEqual([R]);
    return {
      engine,
      T,
      nube,
      entregar,
      sincronizar,
      estado,
      reiniciar,
      subidasDe,
      ...fixture,
    };
  }

  /** Borra doc-c en ESTE telefono a T + `offset` (la lapida lleva esa fecha)
   *  y la sube, con su eco de vuelta. */
  async function borrarAqui(
    w: Awaited<ReturnType<typeof phoneWithConflict>>,
    offset: number,
  ): Promise<Record<string, unknown>> {
    w.localStore.delete('doc-c');
    const clock = jest.spyOn(Date, 'now').mockReturnValue(w.T + offset);
    try {
      w.engine.queueDelete('test', 'doc-c', {value: L});
    } finally {
      clock.mockRestore();
    }
    await w.sincronizar();
    const lapida = w.nube.get('doc-c')!;
    // Control: la lapida subio.
    expect(lapida.deleted).toBe(true);
    w.entregar([{id: 'doc-c', data: lapida}]);
    await settle();
    return lapida;
  }

  it('E2: el otro escribio R2 y otro doc adelanto el cursor: keepTheirs deja lo local en R2 sin subir nada, tambien tras reiniciar', async () => {
    const w = await phoneWithConflict('uid-161-e2');
    w.entregar([{id: 'doc-c', data: {value: R2, updatedAt: w.T + 120_000}}]);
    await settle();
    w.entregar([
      {id: 'doc-otro', data: {value: 'x', updatedAt: w.T + 900_000}},
    ]);
    await settle();

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();
    const trasResolver = w.estado();
    await w.reiniciar();

    // Pre-fix (sonda de la S25): lo local en R, la nube en R2, y tras
    // reiniciar el piso quedaba por encima de R2: no volvia nunca.
    expect({
      trasResolver,
      trasReiniciar: w.estado(),
      subidas: w.subidasDe('doc-c'),
    }).toEqual({
      trasResolver: {local: R2, nube: R2},
      trasReiniciar: {local: R2, nube: R2},
      subidas: [],
    });
  });

  it('F3: borre la nota aqui despues de la deteccion: keepMine no puede, y keepTheirs revive R aqui Y en la nube, tambien tras reiniciar', async () => {
    const w = await phoneWithConflict('uid-161-f3');
    const lapida = await borrarAqui(w, 60_000);
    w.entregar([
      {id: 'doc-otro', data: {value: 'x', updatedAt: w.T + 900_000}},
    ]);
    await settle();
    // Control: sin copia local, keepMine rechaza, y «Combinar» no abre: lo
    // unico que el usuario puede elegir es lo suyo.
    await expect(
      w.engine.resolveConflict('test__doc-c', 'keepMine'),
    ).rejects.toThrow('no local copy');

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();
    const trasResolver = w.estado();
    const subida = w.subidasDe('doc-c').at(-1)!;
    await w.reiniciar();

    // Pre-fix (sonda de la S25): R revivia solo aqui, la nube se quedaba con
    // la lapida, y tras reiniciar la lapida estaba por debajo del piso.
    expect({
      trasResolver,
      trasReiniciar: w.estado(),
      // Re-sellada: los demas telefonos ya vieron la lapida, y una R con su
      // fecha vieja la ignorarian por LWW.
      leGanaALaLapida:
        (subida.updatedAt as number) > (lapida.updatedAt as number),
    }).toEqual({
      trasResolver: {local: R, nube: R},
      trasReiniciar: {local: R, nube: R},
      leGanaALaLapida: true,
    });
  });

  it('borre la nota aqui y despues el otro escribio R2: keepTheirs aplica R2 y no sube nada, la nube ya lo tiene', async () => {
    // No discrimina contra el codigo sin subida, a proposito: impide que la
    // marca de «escribi aqui» sobreviva a la R2 del otro, que llego despues.
    const w = await phoneWithConflict('uid-161-borrado-r2');
    await borrarAqui(w, 60_000);
    w.entregar([{id: 'doc-c', data: {value: R2, updatedAt: w.T + 120_000}}]);
    await settle();
    const subidasAntes = w.subidasDe('doc-c').length;

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();

    expect({
      estado: w.estado(),
      subidasNuevas: w.subidasDe('doc-c').slice(subidasAntes),
    }).toEqual({estado: {local: R2, nube: R2}, subidasNuevas: []});
  });

  it('segui escribiendo aqui y esa edicion ya subio: keepTheirs sube lo suyo, tambien tras reiniciar', async () => {
    const w = await phoneWithConflict('uid-161-edite');
    const edit = {value: 'L1: sigo escribiendo', updatedAt: w.T + 60_000};
    w.localStore.set('doc-c', edit);
    w.engine.queueWrite('test', 'doc-c', edit);
    await w.sincronizar();
    w.entregar([{id: 'doc-c', data: edit}]);
    await settle();
    // Control: la edicion esta en la nube.
    expect(w.estado().nube).toBe('L1: sigo escribiendo');

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();
    const trasResolver = w.estado();
    await w.reiniciar();

    // Sin subir, lo local quedaba en R y la nube en L1.
    expect({trasResolver, trasReiniciar: w.estado()}).toEqual({
      trasResolver: {local: R, nube: R},
      trasReiniciar: {local: R, nube: R},
    });
  });

  it('una edicion mia de ANTES de la deteccion no pudo subir y espera en la cola: keepTheirs la reemplaza por lo suyo', async () => {
    const w = await phoneWithConflict('uid-161-cola', async (engine, T) => {
      // La subida falla (y queda esperando su reintento) antes de que llegue R.
      // R9-188 — la nube no tiene doc-c, asi que la reversion del rechazo llega
      // como `removed` y la lectura dice que no existe; L no se borra porque
      // su escritura sigue en la cola (la guarda de R9-176). Solo se borraria
      // si el motor se rindiera tras 8 intentos (R9-182).
      mockSetShouldFail = true;
      engine.queueWrite('test', 'doc-c', {value: L, updatedAt: T});
      await settle();
    });
    mockSetShouldFail = false;
    // Control: L sigue en la cola, esperando.
    expect(
      w.engine
        .__getQueueForTests()
        .map(q => (q.data as {value?: string}).value),
    ).toEqual([L]);

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();

    // Sin reemplazarla, L salia en su reintento y pisaba a R en la nube.
    expect({
      estado: w.estado(),
      cola: w.engine
        .__getQueueForTests()
        .map(q => (q.data as {value?: string}).value),
    }).toEqual({estado: {local: R, nube: R}, cola: []});
  });

  it('una edicion mia seguia en la cola cuando llego R2 y subio despues: keepTheirs igual sube lo suyo', async () => {
    const w = await phoneWithConflict('uid-161-cola-r2');
    const edit = {value: 'L1: sigo escribiendo', updatedAt: w.T + 60_000};
    mockSetShouldFail = true;
    w.localStore.set('doc-c', edit);
    w.engine.queueWrite('test', 'doc-c', edit);
    await settle();
    mockSetShouldFail = false;
    w.entregar([{id: 'doc-c', data: {value: R2, updatedAt: w.T + 120_000}}]);
    await settle();

    // Pasa la espera del reintento y L1 sube, DESPUES de R2.
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    try {
      await w.sincronizar();
    } finally {
      clock.mockRestore();
    }
    w.entregar([{id: 'doc-c', data: edit}]);
    await settle();
    // Control: la nube tiene L1, y la cola ya no.
    expect({
      nube: w.estado().nube,
      cola: w.engine.__getQueueForTests().length,
    }).toEqual({nube: 'L1: sigo escribiendo', cola: 0});

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();

    // Si R2 borraba la marca aunque L1 siguiera en la cola, aqui no subia
    // nada: lo local en R2 y la nube en L1.
    expect(w.estado()).toEqual({local: R2, nube: R2});
  });

  it.each<['keepMine' | 'disuelto' | 'reinicio']>([
    ['keepMine'],
    ['disuelto'],
    ['reinicio'],
  ])(
    'la marca de «escribi aqui» se va con su conflicto (%s): uno nuevo del mismo doc no sube lo suyo sin motivo',
    async fin => {
      // No discrimina contra el codigo sin subida, a proposito: es la regla de
      // sincronizar lo minimo. Una marca vieja subiria «lo suyo» re-sellado
      // aunque la nube ya lo tenga.
      const w = await phoneWithConflict(`uid-161-marca-${fin}`);
      const edit = {value: 'L1: sigo escribiendo', updatedAt: w.T + 60_000};
      w.localStore.set('doc-c', edit);
      w.engine.queueWrite('test', 'doc-c', edit);
      await w.sincronizar();
      w.entregar([{id: 'doc-c', data: edit}]);
      await settle();

      if (fin === 'keepMine') {
        await w.engine.resolveConflict('test__doc-c', 'keepMine');
        await w.sincronizar();
        w.entregar([{id: 'doc-c', data: w.nube.get('doc-c')!}]);
      } else if (fin === 'disuelto') {
        // El otro escribe lo mismo que yo, despues.
        w.entregar([{id: 'doc-c', data: {...edit, updatedAt: w.T + 120_000}}]);
      } else {
        await w.reiniciar();
      }
      await settle();
      // Control: el primer conflicto termino.
      expect(w.engine.__getConflictsForTests()).toEqual([]);

      // Un conflicto nuevo: el otro escribe R3 a 5 s de lo local.
      const R3 = 'R3: otro conflicto';
      const localTs = w.localStore.get('doc-c')!.updatedAt;
      w.entregar([
        {id: 'doc-c', data: {value: R3, updatedAt: localTs + 5_000}},
      ]);
      await settle();
      const subidasAntes = w.subidasDe('doc-c').length;
      await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
      await w.sincronizar();

      expect({
        estado: w.estado(),
        subidasNuevas: w.subidasDe('doc-c').slice(subidasAntes),
      }).toEqual({estado: {local: R3, nube: R3}, subidasNuevas: []});
    },
  );

  it('el otro lo borro y despues segui escribiendo aqui: keepTheirs borra aqui Y en la nube', async () => {
    const w = await phoneWithConflict('uid-161-lapida-suya');
    w.entregar([
      {
        id: 'doc-c',
        data: {
          value: R,
          updatedAt: w.T + 120_000,
          deleted: true,
          deletedAt: w.T + 120_000,
        },
      },
    ]);
    await settle();
    const edit = {value: 'L1: sigo escribiendo', updatedAt: w.T + 180_000};
    w.localStore.set('doc-c', edit);
    w.engine.queueWrite('test', 'doc-c', edit);
    await w.sincronizar();
    w.entregar([{id: 'doc-c', data: edit}]);
    await settle();

    await w.engine.resolveConflict('test__doc-c', 'keepTheirs');
    await w.sincronizar();
    const trasResolver = w.estado();
    await w.reiniciar();

    expect({trasResolver, trasReiniciar: w.estado()}).toEqual({
      trasResolver: {local: null, nube: null},
      trasReiniciar: {local: null, nube: null},
    });
  });
});

describe('R9-124 — un `removed` de la query filtrada no es un borrado', () => {
  // El listener escucha `where('updatedAt', '>=', piso)`. En Firestore,
  // `removed` quiere decir «el doc SALIO de la query», y un doc reescrito con
  // un updatedAt mas viejo que el piso sale de ella sin dejar de existir
  // (medido en el SDK nativo de Android en la sesion 26: el `removed` trae la
  // version VIEJA, y un borrado de verdad llega igual). El motor lo borraba
  // de local, y como su copia en la nube queda bajo el piso, ningun enganche
  // la volvia a traer.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }

  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  type Data = Record<string, unknown>;

  /** Un telefono con la coleccion ya sincronizada hasta `cursor`: el piso
   *  del listener queda en `cursor` menos el margen. */
  async function engineFor(uid: string, cursor: number, material = true) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
    const fixture = makeAdapter(
      material ? {getMaterialFields: () => ['value']} : {},
    );
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    return {engine, ...fixture};
  }

  /** Una escritura en la nube (de este telefono o del otro). */
  function write(uid: string, id: string, data: Data): void {
    fireRemote(uid, [
      {type: 'modified', doc: {id, exists: true, data: () => data}},
    ]);
  }

  /** Un borrado de verdad en la nube: llega con su ultima version. */
  function hardDelete(uid: string, id: string, last: Data): void {
    fireRemote(uid, [
      {type: 'removed', doc: {id, exists: true, data: () => last}},
    ]);
  }

  /** Control del mecanismo: los `removed` que el listener entrego de verdad. */
  function removedDelivered(uid: string): string[] {
    return mockDelivered
      .filter(d => d.path === `users/${uid}/test` && d.type === 'removed')
      .map(d => d.id);
  }

  async function persisted(uid: string) {
    const unsettled = await AsyncStorage.getItem(
      unsettledStorageKey('test', uid),
    );
    const conflicted = await AsyncStorage.getItem(
      `@sync_conflicted_test:${uid}`,
    );
    return {
      unsettled: unsettled
        ? (JSON.parse(unsettled) as Record<string, number>)
        : {},
      conflicted: conflicted ? (JSON.parse(conflicted) as string[]) : [],
    };
  }

  function floorOf(uid: string): number {
    return mockCollections
      .get(`users/${uid}/test`)!
      .__whereClauses.find(c => c.field === 'updatedAt')?.value as number;
  }

  it('restaurar el respaldo de ayer: la fila restaurada sale como `removed` y NO se borra de local', async () => {
    const uid = 'uid-124-respaldo';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    // Hoy: la nota editada y subida; su eco entra en la query.
    const hoy = {value: 'editada hoy', updatedAt: T + 60_000};
    localStore.set('nota', hoy);
    write(uid, 'nota', hoy);
    await settle();
    // Restaurar el respaldo de ayer: importBackup escribe la fila en local y
    // la re-encola con el updatedAt DEL ARCHIVO, asi que su eco cae bajo el
    // piso del propio listener.
    const ayer = {value: 'la de ayer', updatedAt: T - DAY};
    localStore.set('nota', ayer);
    write(uid, 'nota', ayer);
    await settle();

    // Pre-fix: borrados ['nota'] y la fila restaurada desaparecia de local.
    expect({
      removed: removedDelivered(uid),
      borrados: remoteDeleteCalls,
      local: localStore.get('nota')?.value,
    }).toEqual({removed: ['nota'], borrados: [], local: 'la de ayer'});
    engine.stop();
  });

  it('el doc sigue en la nube: se trata como el cambio que es, igual que sin filtro', async () => {
    const uid = 'uid-124-como-sin-filtro';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteUpsertCalls} = await engineFor(uid, T);
    write(uid, 'doc-b', {value: 'v1', updatedAt: T + 60_000});
    await settle();
    // Aqui ya no esta (el usuario lo borro en este telefono), y el otro
    // telefono restaura un respaldo que lo trae con un updatedAt de ayer.
    localStore.delete('doc-b');
    write(uid, 'doc-b', {value: 'del respaldo del otro', updatedAt: T - DAY});
    await settle();

    // Sin filtro habria llegado como `modified` y el LWW lo aplicaba (no hay
    // copia local). Ignorar el `removed` lo perdia igual que borrarlo.
    expect({
      removed: removedDelivered(uid),
      aplicados: remoteUpsertCalls.map(c => c.data.value),
      local: localStore.get('doc-b')?.value,
    }).toEqual({
      removed: ['doc-b'],
      aplicados: ['v1', 'del respaldo del otro'],
      local: 'del respaldo del otro',
    });
    engine.stop();
  });

  it('R9-160: con un conflicto pendiente no toma nada, y el conflicto sigue retenido CON su marca y a su updatedAt nuevo: tras reiniciar vuelve', async () => {
    const uid = 'uid-124-conflicto';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T + 60_000});
    write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
    await settle();
    const conflictosAntes = engine.__getConflictsForTests().map(c => c.docId);
    // El otro telefono restaura un respaldo: el doc sale de la query.
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    const p = await persisted(uid);
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: lo local se borraba y el doc salia del conjunto. Soltarlo a
    // ciegas (sin borrar) perdia la marca de conflicto en disco (R9-160).
    // Retenido a su updatedAt NUEVO, el piso baja hasta el y vuelve (R9-164),
    // y vuelve COMO conflicto aunque sea mas viejo que lo local (R9-181).
    expect({
      conflictosAntes,
      removed: removedDelivered(uid),
      local: localStore.get('doc-c')?.value,
      conflictos: engine.__getConflictsForTests().length,
      unsettled: p.unsettled['doc-c'] - T,
      conflicted: p.conflicted,
      pisoTrasReiniciar: floorOf(uid) - T,
    }).toEqual({
      conflictosAntes: ['doc-c'],
      removed: ['doc-c'],
      local: 'lo mio',
      // El reinicio vacia los de memoria (R9-65); lo vuelve a mostrar la
      // re-entrega al enganchar. Antes de R9-181, 0: el LWW lo asentaba solo.
      conflictos: 1,
      unsettled: -DAY,
      conflicted: ['doc-c'],
      pisoTrasReiniciar: -DAY - 1 - CURSOR_SAFETY_MARGIN_MS,
    });
    engine.stop();
  });

  it('R9-164: un doc retenido que sale de la query no deja el piso clavado', async () => {
    const uid = 'uid-124-retenido';
    const T = Date.now() - HOUR;
    const fixture = makeAdapter();
    const {adapter, localStore, remoteDeleteCalls} = fixture;
    let failOnce = true;
    adapter.getLocal = async (id: string) => {
      if (id === 'doc-s' && failOnce) {
        failOnce = false;
        throw new Error('SQLITE_BUSY');
      }
      return localStore.get(id) ?? null;
    };
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    await settle();
    const mio = {value: 'mio', updatedAt: T + 60_000};
    localStore.set('doc-s', mio);
    write(uid, 'doc-s', mio); // su lectura falla: queda retenido (R9-46)
    await settle();
    const retenidoAntes = (await persisted(uid)).unsettled['doc-s'] - T;
    write(uid, 'doc-s', {value: 'viejo', updatedAt: T - DAY});
    await settle();
    const p = await persisted(uid);
    engine.stop();
    await engine.start(uid);
    await settle();

    expect({
      retenidoAntes,
      removed: removedDelivered(uid),
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-s')?.value,
      unsettled: p.unsettled,
      pisoTrasReiniciar: floorOf(uid) - T,
    }).toEqual({
      retenidoAntes: 60_000,
      removed: ['doc-s'],
      borrados: [],
      local: 'mio',
      unsettled: {},
      pisoTrasReiniciar: -CURSOR_SAFETY_MARGIN_MS,
    });
    engine.stop();
  });

  describe('R9-164 — un retenido que salio de la query sin listener', () => {
    // Los disparadores que no pasan por el listener: la app cerrada mientras
    // el otro telefono restaura un respaldo bajo el piso, un `deleteAccount`
    // que borra la nube y falla, un `stop()` durante la lectura de su
    // `removed`. Nada lo volvia a entregar, nada lo caducaba, y el piso
    // quedaba clavado en el para siempre (sonda de la S190: el cursor en
    // «ahora» y el piso en «retenido - 1 - 5 min» en dos arranques seguidos).

    /** Las lecturas de un doc (`get()`) que hizo el motor en esa cuenta. */
    function docReads(uid: string): number {
      const coll = mockCollections.get(`users/${uid}/test`)!;
      const refs = new Set(
        coll.doc.mock.results.map(r => r.value as MockDocRef),
      );
      let n = 0;
      for (const ref of refs) n += ref.get.mock.calls.length;
      return n;
    }

    /** Cierra la app y la vuelve a abrir; despues, otro doc mueve el cursor
     *  a «ahora», como el trafico normal de una sesion. */
    async function restart(engine: SyncEngine, uid: string, n: number) {
      engine.stop();
      await engine.start(uid);
      await settle();
      write(uid, `otro-${n}`, {value: 'x', updatedAt: Date.now() - 1000});
      await settle();
    }

    /** doc-s retenido sin conflicto: su lectura local fallo una vez (R9-46),
     *  con su copia local ya escrita. */
    async function heldSkipped(uid: string, T: number) {
      const fixture = makeAdapter();
      const {adapter, localStore} = fixture;
      let failOnce = true;
      adapter.getLocal = async (id: string) => {
        if (id === 'doc-s' && failOnce) {
          failOnce = false;
          throw new Error('SQLITE_BUSY');
        }
        return localStore.get(id) ?? null;
      };
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();
      const mio = {value: 'mio', updatedAt: T + 60_000};
      localStore.set('doc-s', mio);
      write(uid, 'doc-s', mio);
      await settle();
      // El caso se armo: doc-s esta retenido en disco.
      expect((await persisted(uid)).unsettled['doc-s']).toBe(T + 60_000);
      return {engine, ...fixture};
    }

    it('con la app cerrada, el respaldo del otro bajo el piso vuelve como conflicto y el piso no queda clavado', async () => {
      const uid = 'uid-164-cerrada';
      const T = Date.now() - HOUR;
      const {engine, localStore} = await engineFor(uid, T);
      localStore.set('doc-c', {value: 'lo mio', updatedAt: T + 60_000});
      write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
      await settle();
      const conflictosAntes = engine.__getConflictsForTests().map(c => c.docId);
      engine.stop();
      // App cerrada: sin listener, el otro reescribe doc-c un dia atras.
      write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
      await restart(engine, uid, 1);
      await restart(engine, uid, 2);

      // Sin el arreglo: el piso en `T + 65 s - 1 - 5 min` con el cursor en
      // «ahora», doc-c retenido a `T + 65 s` y ningun conflicto que resolver.
      expect({
        conflictosAntes,
        removed: removedDelivered(uid),
        local: localStore.get('doc-c')?.value,
        conflictos: engine.__getConflictsForTests().map(c => c.docId),
        unsettled: (await persisted(uid)).unsettled['doc-c'] - T,
        piso: floorOf(uid) - T,
      }).toEqual({
        conflictosAntes: ['doc-c'],
        // Control: ningun `removed` paso por el listener.
        removed: [],
        local: 'lo mio',
        conflictos: ['doc-c'],
        unsettled: -DAY,
        piso: -DAY - 1 - CURSOR_SAFETY_MARGIN_MS,
      });
      engine.stop();
    });

    it('borrado de la nube sin listener (un deleteAccount que falla): se suelta y la copia local se queda', async () => {
      const uid = 'uid-164-borrado';
      const T = Date.now() - HOUR;
      const {engine, localStore, remoteDeleteCalls} = await heldSkipped(uid, T);
      engine.stop();
      fireRemote(uid, [
        {
          type: 'removed',
          doc: {id: 'doc-s', exists: true, data: () => ({value: 'mio'})},
        },
      ]);
      await restart(engine, uid, 1);
      await restart(engine, uid, 2);

      // Sin el arreglo: doc-s retenido a `T + 60 s` y el piso en
      // `T + 60 s - 1 - 5 min`. Con la rama de un borrado de verdad, la fila
      // local se habria borrado.
      expect({
        removed: removedDelivered(uid),
        borrados: remoteDeleteCalls,
        local: localStore.get('doc-s')?.value,
        unsettled: (await persisted(uid)).unsettled,
        cursorEnAhora: engine.__getCursorForTests('test')! > T + HOUR - 5000,
        // El piso sigue al cursor (el del arranque 1, «ahora» menos 5 min),
        // no al retenido.
        pisoSobreElRetenido: floorOf(uid) > T + 60_000,
      }).toEqual({
        removed: [],
        borrados: [],
        local: 'mio',
        unsettled: {},
        cursorEnAhora: true,
        pisoSobreElRetenido: true,
      });
      engine.stop();
    });

    it('si la lectura falla, sigue retenido y el arranque siguiente lo vuelve a leer', async () => {
      const uid = 'uid-164-falla';
      const T = Date.now() - HOUR;
      const {engine, localStore} = await heldSkipped(uid, T);
      engine.stop();
      write(uid, 'doc-s', {value: 'viejo', updatedAt: T - DAY});
      mockGetShouldFail = true;
      const r0 = docReads(uid);
      await restart(engine, uid, 1);
      const tras1 = {
        lecturas: docReads(uid) - r0,
        unsettled: (await persisted(uid)).unsettled['doc-s'] - T,
      };
      mockGetShouldFail = false;
      await restart(engine, uid, 2);

      // Soltarlo con la lectura fallida dejaba sin aplicar un doc saltado
      // cuya copia esta bajo el piso.
      expect({
        tras1,
        lecturas: docReads(uid) - r0,
        local: localStore.get('doc-s')?.value,
        unsettled: (await persisted(uid)).unsettled,
      }).toEqual({
        tras1: {lecturas: 1, unsettled: 60_000},
        lecturas: 2,
        // LWW: lo local (T + 60 s) es mas nuevo que la copia leida.
        local: 'mio',
        unsettled: {},
      });
      engine.stop();
    });

    it('un stop() durante esa lectura lo deja para el arranque siguiente', async () => {
      const uid = 'uid-164-stop';
      const T = Date.now() - HOUR;
      const {engine, localStore} = await heldSkipped(uid, T);
      engine.stop();
      write(uid, 'doc-s', {value: 'viejo', updatedAt: T - DAY});
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const hits: string[] = [];
      mockGetGate = (_path, id) => {
        if (id !== 'doc-s') return undefined;
        hits.push(id);
        return gate;
      };
      await engine.start(uid);
      await settle();
      const enVuelo = hits.length;
      engine.stop();
      release();
      await settle();
      const trasCorte = (await persisted(uid)).unsettled['doc-s'] - T;
      mockGetGate = null;
      await engine.start(uid);
      await settle();

      expect({
        enVuelo,
        trasCorte,
        local: localStore.get('doc-s')?.value,
        unsettled: (await persisted(uid)).unsettled,
      }).toEqual({
        enVuelo: 1,
        trasCorte: 60_000,
        // LWW: lo local (T + 60 s) es mas nuevo que la copia leida.
        local: 'mio',
        unsettled: {},
      });
      engine.stop();
    });

    it('con la primera entrega desde la cache no lee nada hasta que llega la del servidor', async () => {
      const uid = 'uid-164-cache';
      const T = Date.now() - HOUR;
      const {engine} = await heldSkipped(uid, T);
      engine.stop();
      write(uid, 'doc-s', {value: 'viejo', updatedAt: T - DAY});
      mockAttachFromCache = true;
      const r0 = docReads(uid);
      await engine.start(uid);
      await settle();
      const desdeCache = {
        lecturas: docReads(uid) - r0,
        unsettled: (await persisted(uid)).unsettled['doc-s'] - T,
      };
      (
        mockCollections.get(`users/${uid}/test`) as MockCollRef & {
          __fireMetadataSync: () => void;
        }
      ).__fireMetadataSync();
      await settle();

      expect({
        desdeCache,
        lecturas: docReads(uid) - r0,
        unsettled: (await persisted(uid)).unsettled,
      }).toEqual({
        desdeCache: {lecturas: 0, unsettled: 60_000},
        lecturas: 1,
        unsettled: {},
      });
      engine.stop();
    });

    it('costo: un reinicio normal, con el retenido entregado otra vez, no lee ningun doc', async () => {
      const uid = 'uid-164-costo';
      const T = Date.now() - HOUR;
      const {engine, localStore} = await engineFor(uid, T);
      localStore.set('doc-c', {value: 'lo mio', updatedAt: T + 60_000});
      write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
      await settle();
      write(uid, 'otro', {value: 'x', updatedAt: Date.now() - 1000});
      await settle();
      const r0 = docReads(uid);
      await restart(engine, uid, 1);
      await restart(engine, uid, 2);

      expect({
        lecturas: docReads(uid) - r0,
        conflictos: engine.__getConflictsForTests().map(c => c.docId),
        unsettled: (await persisted(uid)).unsettled['doc-c'] - T,
        cursorEnAhora: engine.__getCursorForTests('test')! > T + HOUR - 5000,
      }).toEqual({
        lecturas: 0,
        conflictos: ['doc-c'],
        unsettled: 65_000,
        cursorEnAhora: true,
      });
      engine.stop();
    });

    it('costo: un conflicto que el enganche ya relee (R9-186) no se lee dos veces', async () => {
      const uid = 'uid-164-relee';
      const T = Date.now() - HOUR;
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({'doc-r': T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_test:${uid}`,
        JSON.stringify(['doc-r']),
      );
      await AsyncStorage.setItem(
        `@sync_reread_test:${uid}`,
        JSON.stringify(['doc-r']),
      );
      // Su copia en la nube, bajo el piso: la query no la trae.
      (
        mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
          __fire: (c: unknown[]) => void;
        }
      ).__fire([
        {
          type: 'added',
          doc: {
            id: 'doc-r',
            exists: true,
            data: () => ({value: 'lo suyo', updatedAt: T - DAY}),
          },
        },
      ]);
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const {adapter, localStore} = makeAdapter({
        getMaterialFields: () => ['value'],
      });
      localStore.set('doc-r', {value: 'lo mio', updatedAt: T + 60_000});
      const engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();

      // La relectura lo deja retenido a la copia que encontro (sigue en
      // conflicto), y el servidor tampoco dijo nada de el: sin excluirlo, se
      // leia otra vez.
      expect({
        lecturas: docReads(uid),
        unsettled: (await persisted(uid)).unsettled['doc-r'] - T,
        conflictos: engine.__getConflictsForTests().map(c => c.docId),
      }).toEqual({lecturas: 1, unsettled: -DAY, conflictos: ['doc-r']});
      engine.stop();
    });

    // R9-646 — el mismo caso con el listener VIVO. La rama `removed` en vivo
    // soltaba un retenido sin conflicto cuando su lectura fallaba; la del
    // enganche (arriba) lo deja retenido. Suelto, el piso volvia a avanzar, y
    // un doc del otro telefono que este nunca aplico quedaba bajo el piso.
    it('R9-646: el `removed` en vivo de un retenido cuya lectura falla lo deja retenido, y el arranque siguiente lo baja', async () => {
      const uid = 'uid-646-vivo';
      const T = Date.now() - HOUR;
      const fixture = makeAdapter();
      const {adapter, localStore} = fixture;
      let failOnce = true;
      adapter.getLocal = async (id: string) => {
        if (id === 'doc-s' && failOnce) {
          failOnce = false;
          throw new Error('SQLITE_BUSY');
        }
        return localStore.get(id) ?? null;
      };
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();
      // El otro telefono crea doc-s; aqui no se pudo leer lo local, asi que no
      // se aplico y queda retenido (R9-46). Este telefono NO lo tiene.
      write(uid, 'doc-s', {value: 'del otro', updatedAt: T + 60_000});
      await settle();
      const retenidoAntes = (await persisted(uid)).unsettled['doc-s'] - T;
      const localAntes = localStore.get('doc-s') ?? null;

      // Con el listener vivo, el otro restaura un respaldo: doc-s cae bajo el
      // piso y llega como `removed`. La lectura que lo distingue falla.
      const r0 = docReads(uid);
      mockGetShouldFail = true;
      write(uid, 'doc-s', {value: 'su respaldo', updatedAt: T - DAY});
      await settle();
      mockGetShouldFail = false;
      const trasElRemoved = {
        lecturas: docReads(uid) - r0,
        retenido: ((await persisted(uid)).unsettled['doc-s'] ?? NaN) - T,
      };
      // Dos arranques sanos, con trafico que mueve el cursor a «ahora».
      await restart(engine, uid, 1);
      await restart(engine, uid, 2);

      // Sin R9-646: retenido NaN tras el `removed` (se soltaba), y tras los
      // dos arranques local undefined: doc-s nunca bajo a este telefono.
      expect({
        retenidoAntes, // CONTROL: estaba retenido
        localAntes, // CONTROL: y sin aplicar
        removed: removedDelivered(uid), // CONTROL: salio por el listener vivo
        trasElRemoved,
        local: localStore.get('doc-s')?.value,
        unsettled: (await persisted(uid)).unsettled,
        pisoSobreElRetenido: floorOf(uid) > T + 60_000,
      }).toEqual({
        retenidoAntes: 60_000,
        localAntes: null,
        removed: ['doc-s'],
        trasElRemoved: {lecturas: 1, retenido: 60_000},
        local: 'su respaldo',
        unsettled: {},
        pisoSobreElRetenido: true,
      });
      engine.stop();
    });

    // R9-645 — los retenidos sin nombrar se leen en serie, en la cadena de la
    // coleccion, cada uno con su plazo: con lecturas que no vuelven, el
    // enganche esperaba N plazos (N x 60 s), y los lotes de detras con el. En
    // RNFirebase las lecturas van por un solo hilo (R9-177): detras de una
    // colgada, las demas tampoco vuelven.
    it('R9-645: con lecturas que no vuelven, el enganche espera UN plazo y no uno por retenido; nada se suelta y el arranque sano los lee todos', async () => {
      const uid = 'uid-645-plazo';
      const T = Date.now() - HOUR;
      const PLAZO = 150;
      const ids = ['doc-1', 'doc-2', 'doc-3'];
      // Tres docs del otro telefono que este salto (R9-46), retenidos en
      // disco; en la nube quedaron bajo el piso, asi que el servidor no los
      // nombra y el enganche los lee.
      const marcas = Object.fromEntries(
        ids.map((id, i) => [id, T + 60_000 + i * 1000]),
      );
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify(marcas),
      );
      (
        mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
          __fire: (c: unknown[]) => void;
        }
      ).__fire(
        ids.map(id => ({
          type: 'added',
          doc: {
            id,
            exists: true,
            data: () => ({value: `nube ${id}`, updatedAt: T - DAY}),
          },
        })),
      );
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const {adapter, localStore} = makeAdapter();
      const engine = new SyncEngine();
      engine.register(adapter);
      engine.__setLookupTimeoutForTests(PLAZO);
      mockGetGate = () => new Promise<void>(() => {}); // ninguna vuelve
      const t0 = Date.now();
      await engine.start(uid);
      await settle();
      // Un cambio en vivo: su lote espera detras de las lecturas del enganche.
      write(uid, 'Y', {value: 'y', updatedAt: Date.now() - 1000});
      await settle();
      const yEsperaba = !localStore.has('Y');
      const leidasAlEmpezar = docReads(uid);
      while (!localStore.has('Y') && Date.now() - t0 < 20 * PLAZO) {
        await new Promise(r => setTimeout(r, 10));
      }
      // La espera no se afirma en milisegundos (medida: unos 165 ms contra
      // 480 sin el arreglo): la cuenta de lecturas ya lo dice sin reloj.
      const colgada = {
        lecturas: docReads(uid),
        retenidos: (await persisted(uid)).unsettled,
        y: localStore.get('Y')?.value,
      };
      engine.stop();
      // Otro proceso, con la red sana (la lectura colgada ya no ocupa el hilo).
      mockGetGate = null;
      mockExecutorTail = Promise.resolve();
      const otro = new SyncEngine();
      otro.register(adapter);
      await otro.start(uid);
      await settle();

      // Sin R9-645: lecturas 3 con la red colgada (y unos 3 plazos de espera).
      expect({
        yEsperaba, // CONTROL: la cadena estaba ocupada por la lectura
        leidasAlEmpezar, // CONTROL: la primera lectura salio y no volvio
        colgada,
        sana: {
          lecturas: docReads(uid) - colgada.lecturas,
          local: ids.map(id => localStore.get(id)?.value),
          retenidos: (await persisted(uid)).unsettled,
        },
      }).toEqual({
        yEsperaba: true,
        leidasAlEmpezar: 1,
        colgada: {lecturas: 1, retenidos: marcas, y: 'y'},
        sana: {
          lecturas: 3,
          local: ids.map(id => `nube ${id}`),
          retenidos: {},
        },
      });
      otro.stop();
    });

    it('R9-645: una lectura RECHAZADA tuvo respuesta: las de los retenidos siguientes se intentan igual', async () => {
      const uid = 'uid-645-rechazo';
      const T = Date.now() - HOUR;
      const ids = ['doc-1', 'doc-2', 'doc-3'];
      const marcas = Object.fromEntries(
        ids.map((id, i) => [id, T + 60_000 + i * 1000]),
      );
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify(marcas),
      );
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const {adapter} = makeAdapter();
      const engine = new SyncEngine();
      engine.register(adapter);
      mockGetShouldFail = true;
      await engine.start(uid);
      await settle();
      await settle();

      expect({
        lecturas: docReads(uid),
        retenidos: (await persisted(uid)).unsettled,
      }).toEqual({lecturas: 3, retenidos: marcas});
      engine.stop();
    });

    it('R9-645: tras un plazo vencido, la lectura de un doc que NO esta retenido se sigue intentando', async () => {
      // Para un doc sin retener, una lectura fallida lo da por asentado para
      // siempre: saltarla sin intentarla perdia un borrado o un respaldo.
      const uid = 'uid-645-sin-retener';
      const T = Date.now() - HOUR;
      const PLAZO = 40;
      const {engine, localStore} = await engineFor(uid, T, false);
      write(uid, 'X', {value: 'x', updatedAt: T + 60_000});
      write(uid, 'Z', {value: 'z', updatedAt: T + 61_000});
      await settle();
      const aplicados = [localStore.has('X'), localStore.has('Z')];
      engine.__setLookupTimeoutForTests(PLAZO);
      mockGetGate = () => new Promise<void>(() => {});
      // Los dos salen de la query en UN lote.
      fireRemote(
        uid,
        ['X', 'Z'].map(id => ({
          type: 'modified',
          doc: {
            id,
            exists: true,
            data: () => ({value: 'respaldo', updatedAt: T - DAY}),
          },
        })),
      );
      await settle();
      await new Promise(r => setTimeout(r, 4 * PLAZO));
      await settle();

      expect({
        aplicados, // CONTROL: estaban asentados, no retenidos
        retenidos: (await persisted(uid)).unsettled, // CONTROL
        removed: removedDelivered(uid), // CONTROL: los dos, por el listener
        lecturas: docReads(uid),
      }).toEqual({
        aplicados: [true, true],
        retenidos: {},
        removed: ['X', 'Z'],
        lecturas: 2,
      });
      engine.stop();
    });

    // R9-657 — el salto de R9-645 castigaba a los de detras por la lentitud
    // del primero. Con una lectura que pasa del plazo y VUELVE (la primera de
    // un arranque, mientras la conexion se arma), los de detras no se leian, y
    // como solo `start()` engancha, esperaban al proximo arranque, donde el
    // primero (orden fijo) volvia a tardar. Antes de R9-645 bajaban.
    describe('R9-657 — la lectura vencida vuelve tarde', () => {
      /** Tres docs del otro telefono que este salto (R9-46), retenidos en
       *  disco; en la nube quedaron bajo el piso: el servidor no los nombra y
       *  el enganche los lee, en ese orden. */
      async function tresRetenidos(uid: string, T: number) {
        const ids = ['doc-1', 'doc-2', 'doc-3'];
        const marcas = Object.fromEntries(
          ids.map((id, i) => [id, T + 60_000 + i * 1000]),
        );
        await AsyncStorage.setItem(
          unsettledStorageKey('test', uid),
          JSON.stringify(marcas),
        );
        (
          mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
            __fire: (c: unknown[]) => void;
          }
        ).__fire(
          ids.map(id => ({
            type: 'added',
            doc: {
              id,
              exists: true,
              data: () => ({value: `nube ${id}`, updatedAt: T - DAY}),
            },
          })),
        );
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
        await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
        return {ids, marcas};
      }

      const orden: Array<{path: string; id: string}> = [];
      /** Las lecturas de cada doc, en el orden en que salieron. */
      function leidos(uid: string): string[] {
        return orden.filter(g => g.path === `users/${uid}/test`).map(g => g.id);
      }
      /** `puerta(id)`: lo que espera la lectura de ese doc antes de contestar
       *  (undefined: contesta en el acto). Cada lectura queda anotada. */
      function lecturas(puerta: (id: string) => Promise<void> | undefined) {
        orden.length = 0;
        mockGetGate = (path, id) => {
          orden.push({path, id});
          return puerta(id);
        };
      }
      /** Una lectura que vuelve cuando la prueba lo dice: sin carrera con el
       *  plazo, que si corre con reloj. */
      function lenta() {
        let abrir!: () => void;
        const vuelve = new Promise<void>(r => (abrir = r));
        return {vuelve, abrir};
      }
      const espera = (ms: number) => new Promise(r => setTimeout(r, ms));
      /** El plazo de la lectura en curso ya vencio: su reloj se armo antes
       *  que este, y vence antes. */
      async function venceElPlazo(PLAZO: number) {
        await espera(1.5 * PLAZO);
        await settle();
      }
      async function hasta(cond: () => boolean, ms: number) {
        const t0 = Date.now();
        while (!cond() && Date.now() - t0 < ms) await espera(5);
        await settle();
      }

      it('la primera lectura pasa del plazo y vuelve: los retenidos de detras bajan en ESE enganche', async () => {
        const uid = 'uid-657-lenta';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const {ids} = await tresRetenidos(uid, T);
        const {adapter, localStore} = makeAdapter();
        const engine = new SyncEngine();
        engine.register(adapter);
        engine.__setLookupTimeoutForTests(PLAZO);
        // Solo la primera lectura tarda mas que el plazo, y despues vuelve.
        const primera = lenta();
        lecturas(id => (id === 'doc-1' ? primera.vuelve : undefined));
        await engine.start(uid);
        await settle();
        await venceElPlazo(PLAZO);
        const alVencer = {
          leidos: leidos(uid),
          local: ids.map(id => localStore.get(id)?.value ?? null),
        };
        primera.abrir();
        await hasta(() => localStore.has('doc-3'), 20 * PLAZO);

        // Sin R9-657: leidos ['doc-1'], nada baja y los tres siguen retenidos
        // (medido por el revisor E de la 191: asi en tres enganches seguidos).
        expect({
          alVencer, // CONTROL: la primera salio y no habia vuelto
          leidos: leidos(uid),
          local: ids.map(id => localStore.get(id)?.value ?? null),
          retenidos: Object.keys((await persisted(uid)).unsettled),
        }).toEqual({
          alVencer: {leidos: ['doc-1'], local: [null, null, null]},
          // doc-1 no se relee: su respuesta tardia se descarta, como antes de
          // R9-645, y lo lee el proximo arranque.
          leidos: ['doc-1', 'doc-2', 'doc-3'],
          local: [null, 'nube doc-2', 'nube doc-3'],
          retenidos: ['doc-1'],
        });
        engine.stop();
      });

      it('una sola ronda: si la relectura tambien pasa del plazo, los de detras esperan al proximo arranque (tope de dos plazos por enganche)', async () => {
        const uid = 'uid-657-una-ronda';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const {ids, marcas} = await tresRetenidos(uid, T);
        const {adapter, localStore} = makeAdapter();
        const engine = new SyncEngine();
        engine.register(adapter);
        engine.__setLookupTimeoutForTests(PLAZO);
        // Las dos primeras pasan del plazo y vuelven; doc-3 contestaria.
        const primera = lenta();
        const segunda = lenta();
        lecturas(id =>
          id === 'doc-1'
            ? primera.vuelve
            : id === 'doc-2'
              ? segunda.vuelve
              : undefined,
        );
        await engine.start(uid);
        await settle();
        await venceElPlazo(PLAZO);
        primera.abrir();
        await hasta(() => leidos(uid).includes('doc-2'), 20 * PLAZO);
        const segundaRonda = leidos(uid);
        await venceElPlazo(PLAZO);
        segunda.abrir();
        await espera(2 * PLAZO);
        await settle();
        const conLentas = {
          leidos: leidos(uid),
          retenidos: (await persisted(uid)).unsettled,
        };
        engine.stop();
        // Otro proceso, con la red sana.
        mockGetGate = null;
        mockExecutorTail = Promise.resolve();
        const otro = new SyncEngine();
        otro.register(adapter);
        await otro.start(uid);
        await settle();

        // Con rondas encadenadas (una por cada lectura vencida que vuelve):
        // leidos ['doc-1', 'doc-2', 'doc-3'], y N plazos de cadena ocupada.
        expect({
          segundaRonda, // CONTROL: la relectura empezo, por doc-2
          conLentas,
          sana: {
            local: ids.map(id => localStore.get(id)?.value),
            retenidos: (await persisted(uid)).unsettled,
          },
        }).toEqual({
          segundaRonda: ['doc-1', 'doc-2'],
          conLentas: {leidos: ['doc-1', 'doc-2'], retenidos: marcas},
          sana: {local: ids.map(id => `nube ${id}`), retenidos: {}},
        });
        otro.stop();
      });

      it('la lectura vuelve en OTRA sesion (cerrar y volver a entrar): el lote de la sesion anterior no relee ni aplica nada en ella', async () => {
        const uid = 'uid-657-sesion';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const {ids, marcas} = await tresRetenidos(uid, T);
        const {adapter, localStore} = makeAdapter();
        const engine = new SyncEngine();
        engine.register(adapter);
        engine.__setLookupTimeoutForTests(PLAZO);
        const primera = lenta();
        lecturas(id => (id === 'doc-1' ? primera.vuelve : undefined));
        await engine.start(uid);
        await settle();
        // El plazo vence, y antes de que la lectura vuelva la sesion se cierra
        // y empieza otra, sin red: su enganche solo tiene la cache, todavia
        // no oyo al servidor y no lee ningun retenido (R9-164). Los tres
        // siguen en su conjunto.
        await venceElPlazo(PLAZO);
        const alVencer = leidos(uid);
        engine.stop();
        mockAttachFromCache = true;
        await engine.start(uid);
        await settle();
        primera.abrir();
        await espera(2 * PLAZO);
        await settle();

        // Sin la sesion del lote (encolado con la sesion que haya al volver
        // la lectura): leidos los tres, y doc-2 y doc-3 aplicados por un lote
        // de la sesion anterior.
        expect({
          alVencer, // CONTROL: vencio antes del cierre
          leidos: leidos(uid),
          local: ids.map(id => localStore.get(id)?.value ?? null),
          retenidos: (await persisted(uid)).unsettled,
        }).toEqual({
          alVencer: ['doc-1'],
          leidos: ['doc-1'],
          local: [null, null, null],
          retenidos: marcas,
        });
        engine.stop();
      });

      it('un saltado que se asento mientras tanto no se relee', async () => {
        const uid = 'uid-657-asentado';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const {ids} = await tresRetenidos(uid, T);
        const {adapter, localStore} = makeAdapter();
        const engine = new SyncEngine();
        engine.register(adapter);
        engine.__setLookupTimeoutForTests(PLAZO);
        const primera = lenta();
        lecturas(id => (id === 'doc-1' ? primera.vuelve : undefined));
        await engine.start(uid);
        await settle();
        await venceElPlazo(PLAZO);
        // Vencido el plazo y con la lectura todavia afuera, el otro telefono
        // reescribe doc-2 sobre el piso: llega por el listener y se asienta.
        const nuevo = {value: 'doc-2 de hoy', updatedAt: Date.now() - 1000};
        write(uid, 'doc-2', nuevo);
        await settle();
        const trasElVivo = Object.keys((await persisted(uid)).unsettled);
        primera.abrir();
        await hasta(() => localStore.has('doc-3'), 20 * PLAZO);

        // Sin el filtro al correr el lote: leidos ['doc-1', 'doc-2', 'doc-3'].
        expect({
          trasElVivo, // CONTROL: doc-2 ya no estaba retenido
          leidos: leidos(uid),
          local: ids.map(id => localStore.get(id)?.value ?? null),
          retenidos: Object.keys((await persisted(uid)).unsettled),
        }).toEqual({
          trasElVivo: ['doc-1', 'doc-3'],
          leidos: ['doc-1', 'doc-3'],
          local: [null, 'doc-2 de hoy', 'nube doc-3'],
          retenidos: ['doc-1'],
        });
        engine.stop();
      });

      // Fila 5a del revisor G (S192d) — la segunda ronda lleva el `unheard`
      // del lote. Los del enganche son retenidos de los que el servidor no
      // dijo nada (R9-164): uno que la nube ya no tiene se suelta y su copia
      // local se queda. Leido como un `removed` de verdad, se borraba.
      it('un saltado que la nube ya no tiene se suelta en la segunda ronda y su copia local se queda', async () => {
        const uid = 'uid-657-sin-nube';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const {ids} = await tresRetenidos(uid, T);
        // Con la app cerrada, doc-2 se borro de la nube (un `deleteAccount`
        // que borra la nube y falla); este telefono tiene su copia.
        fireRemote(uid, [
          {
            type: 'removed',
            doc: {id: 'doc-2', exists: true, data: () => ({value: 'x'})},
          },
        ]);
        const {adapter, localStore, remoteDeleteCalls} = makeAdapter();
        localStore.set('doc-2', {value: 'lo mio', updatedAt: T + 61_000});
        const engine = new SyncEngine();
        engine.register(adapter);
        engine.__setLookupTimeoutForTests(PLAZO);
        const primera = lenta();
        lecturas(id => (id === 'doc-1' ? primera.vuelve : undefined));
        await engine.start(uid);
        await settle();
        await venceElPlazo(PLAZO);
        const alVencer = leidos(uid);
        primera.abrir();
        await hasta(() => localStore.has('doc-3'), 20 * PLAZO);

        // Con `unheard` en false en la segunda ronda: borrados ['doc-2'] y
        // local [null, null, 'nube doc-3'].
        expect({
          alVencer, // CONTROL: doc-2 se salto detras de la lectura vencida
          removed: removedDelivered(uid), // CONTROL: nada por el listener
          leidos: leidos(uid),
          borrados: remoteDeleteCalls,
          local: ids.map(id => localStore.get(id)?.value ?? null),
          retenidos: Object.keys((await persisted(uid)).unsettled),
        }).toEqual({
          alVencer: ['doc-1'],
          removed: [],
          leidos: ['doc-1', 'doc-2', 'doc-3'],
          borrados: [],
          local: [null, 'lo mio', 'nube doc-3'],
          retenidos: ['doc-1'],
        });
        engine.stop();
      });

      // Fila 5b del revisor G (S192d) — con DOS lecturas vencidas en el lote
      // se espera a las dos. Una lectura ocupa el hilo hasta que contesta
      // (R9-177): con la segunda todavia afuera, la relectura esperaba detras
      // de ella, vencia su plazo, y como hay una sola ronda el saltado
      // quedaba para el proximo arranque.
      it('con dos lecturas vencidas en el lote, la segunda ronda espera a que vuelvan las DOS', async () => {
        const uid = 'uid-657-dos-vencidas';
        const T = Date.now() - HOUR;
        const PLAZO = 80;
        const fixture = makeAdapter();
        const {adapter, localStore} = fixture;
        let failOnce = true;
        adapter.getLocal = async (id: string) => {
          if (id === 'doc-h' && failOnce) {
            failOnce = false;
            throw new Error('SQLITE_BUSY');
          }
          return localStore.get(id) ?? null;
        };
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
        await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
        const engine = new SyncEngine();
        engine.register(adapter);
        await engine.start(uid);
        await settle();
        // X y Z bajan y se asientan. doc-h, del otro telefono, no se pudo
        // comparar con lo local (R9-46): retenido y sin aplicar.
        write(uid, 'X', {value: 'x', updatedAt: T + 60_000});
        write(uid, 'Z', {value: 'z', updatedAt: T + 61_000});
        write(uid, 'doc-h', {value: 'del otro', updatedAt: T + 62_000});
        await settle();
        const antes = {
          retenidos: Object.keys((await persisted(uid)).unsettled),
          local: ['X', 'Z', 'doc-h'].map(id => localStore.has(id)),
        };
        engine.__setLookupTimeoutForTests(PLAZO);
        const primera = lenta();
        const segunda = lenta();
        lecturas(id =>
          id === 'X' ? primera.vuelve : id === 'Z' ? segunda.vuelve : undefined,
        );
        const r0 = docReads(uid);
        // El otro restaura un respaldo: los tres salen de la query en UN
        // lote. Las lecturas de X y de Z (sin retener: se intentan las dos,
        // R9-645) pasan del plazo; doc-h, retenido, se salta.
        fireRemote(
          uid,
          ['X', 'Z', 'doc-h'].map(id => ({
            type: 'modified',
            doc: {
              id,
              exists: true,
              data: () => ({value: `respaldo ${id}`, updatedAt: T - DAY}),
            },
          })),
        );
        await settle();
        await venceElPlazo(PLAZO);
        await venceElPlazo(PLAZO);
        const alVencer = {pedidas: docReads(uid) - r0, leidos: leidos(uid)};
        // La primera vuelve; la segunda sigue afuera mas de un plazo.
        primera.abrir();
        await venceElPlazo(PLAZO);
        const conUnaAfuera = {
          pedidas: docReads(uid) - r0,
          local: localStore.get('doc-h')?.value ?? null,
        };
        segunda.abrir();
        await hasta(() => localStore.has('doc-h'), 20 * PLAZO);

        // Con `Promise.race`: conUnaAfuera.pedidas 3 (la relectura de doc-h
        // salio detras de la lectura de Z y vencio), y doc-h no baja: local
        // null y retenido.
        expect({
          antes, // CONTROL: X y Z asentados, doc-h retenido y sin aplicar
          removed: removedDelivered(uid), // CONTROL: los tres, por el listener
          alVencer, // CONTROL: dos lecturas pedidas y vencidas; doc-h, saltado
          conUnaAfuera,
          local: localStore.get('doc-h')?.value ?? null,
          retenidos: Object.keys((await persisted(uid)).unsettled),
        }).toEqual({
          antes: {retenidos: ['doc-h'], local: [true, true, false]},
          removed: ['X', 'Z', 'doc-h'],
          alVencer: {pedidas: 2, leidos: ['X']},
          conUnaAfuera: {pedidas: 2, local: null},
          local: 'respaldo doc-h',
          retenidos: [],
        });
        engine.stop();
      });
    });

    it('R9-646: con una escritura mia del doc en cola tambien sigue retenido, y el eco de esa escritura lo asienta', async () => {
      // Donde va la regla: antes de la rama de la escritura en cola, como la
      // de los no nombrados. Despues de ella, este caso se soltaba en el acto.
      const uid = 'uid-646-en-cola';
      const T = Date.now() - HOUR;
      const fixture = makeAdapter();
      const {adapter, localStore} = fixture;
      let failOnce = true;
      adapter.getLocal = async (id: string) => {
        if (id === 'doc-s' && failOnce) {
          failOnce = false;
          throw new Error('SQLITE_BUSY');
        }
        return localStore.get(id) ?? null;
      };
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();
      write(uid, 'doc-s', {value: 'del otro', updatedAt: T + 60_000});
      await settle();
      // Sin red, el usuario escribe doc-s aqui: la escritura espera en la cola.
      engine.__setOnlineForTests(false);
      const mio = {value: 'mi edicion', updatedAt: Date.now()};
      localStore.set('doc-s', mio);
      engine.queueWrite('test', 'doc-s', mio);
      await settle();
      const enCola = engine.__getQueueForTests().map(q => q.id);

      mockGetShouldFail = true;
      write(uid, 'doc-s', {value: 'su respaldo', updatedAt: T - DAY});
      await settle();
      mockGetShouldFail = false;
      const trasElRemoved =
        ((await persisted(uid)).unsettled['doc-s'] ?? NaN) - T;

      engine.__setOnlineForTests(true);
      await engine.__flushForTests();
      await settle();
      await settle();

      expect({
        enCola, // CONTROL: la escritura esperaba cuando llego el `removed`
        removed: removedDelivered(uid), // CONTROL
        trasElRemoved,
        unsettled: (await persisted(uid)).unsettled,
        local: localStore.get('doc-s')?.value,
        nube: mockDocSets.map(d => (d.data as TestEntity).value),
      }).toEqual({
        enCola: ['doc-s'],
        removed: ['doc-s'],
        trasElRemoved: 60_000,
        unsettled: {},
        local: 'mi edicion',
        nube: ['mi edicion'],
      });
      engine.stop();
    });
  });

  it('un borrado DE VERDAD sigue borrando de local', async () => {
    const uid = 'uid-124-borrado';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    write(uid, 'doc-x', v1);
    await settle();
    const localAntes = localStore.get('doc-x')?.value;
    hardDelete(uid, 'doc-x', v1);
    await settle();

    expect({
      localAntes,
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-x'),
      unsettled: (await persisted(uid)).unsettled,
    }).toEqual({
      localAntes: 'v1',
      borrados: ['doc-x'],
      local: undefined,
      unsettled: {},
    });
    engine.stop();
  });

  it('R9-160: un borrado de verdad con el conflicto pendiente no toca lo local, en memoria y tras reiniciar', async () => {
    const uid = 'uid-124-borrado-conflicto';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    localStore.set('doc-m', {value: 'lo mio m', updatedAt: T + 60_000});
    localStore.set('doc-r', {value: 'lo mio r', updatedAt: T + 60_000});
    const suyoM = {value: 'lo suyo m', updatedAt: T + 65_000};
    const suyoR = {value: 'lo suyo r', updatedAt: T + 65_000};
    write(uid, 'doc-m', suyoM);
    write(uid, 'doc-r', suyoR);
    await settle();
    const conflictosAntes = engine.__getConflictsForTests().map(c => c.docId);
    // doc-m: el conflicto esta en memoria.
    hardDelete(uid, 'doc-m', suyoM);
    await settle();
    const pendientesTrasM = engine.__getConflictsForTests().map(c => c.docId);
    // doc-r: tras reiniciar solo queda retenido con su marca en disco.
    engine.stop();
    await engine.start(uid);
    await settle();
    hardDelete(uid, 'doc-r', suyoR);
    await settle();

    // Ya no puede volver: se suelta del conjunto en los dos casos.
    expect({
      conflictosAntes,
      pendientesTrasM,
      borrados: remoteDeleteCalls,
      localM: localStore.get('doc-m')?.value,
      localR: localStore.get('doc-r')?.value,
      unsettled: (await persisted(uid)).unsettled,
    }).toEqual({
      conflictosAntes: ['doc-m', 'doc-r'],
      pendientesTrasM: ['doc-m', 'doc-r'],
      borrados: [],
      localM: 'lo mio m',
      localR: 'lo mio r',
      unsettled: {},
    });
    engine.stop();
  });

  it('R9-153: un stop() durante la lectura del doc corta el lote: no borra nada despues', async () => {
    const uid = 'uid-124-stop';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    write(uid, 'doc-x', v1);
    await settle();
    let release!: () => void;
    mockGetGate = (_path, id) =>
      id === 'doc-x' ? new Promise<void>(r => (release = r)) : undefined;
    hardDelete(uid, 'doc-x', v1);
    await flush();
    engine.stop();
    release();
    await settle();

    expect({
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-x')?.value,
    }).toEqual({
      borrados: [],
      local: 'v1',
    });
  });

  it('la lectura va FUERA de la supresion: una edicion de este telefono mientras tanto se sube', async () => {
    const uid = 'uid-124-edicion';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    localStore.set('doc-e', v1);
    write(uid, 'doc-e', v1);
    await settle();
    let release!: () => void;
    mockGetGate = (_path, id) =>
      id === 'doc-e' ? new Promise<void>(r => (release = r)) : undefined;
    write(uid, 'doc-e', {value: 'respaldo viejo', updatedAt: T - DAY});
    await flush();
    // El usuario edita el doc mientras el motor pregunta si existe.
    const editada = {
      value: 'editada durante la lectura',
      updatedAt: T + 120_000,
    };
    localStore.set('doc-e', editada);
    engine.queueWrite('test', 'doc-e', editada);
    release();
    await settle();

    expect({
      removed: removedDelivered(uid),
      subidas: mockDocSets
        .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-e')
        .map(s => (s.data as Data).value),
      local: localStore.get('doc-e')?.value,
    }).toEqual({
      removed: ['doc-e'],
      subidas: ['editada durante la lectura'],
      local: 'editada durante la lectura',
    });
    engine.stop();
  });

  it('si la lectura falla, no toca lo local y lo suelta del conjunto', async () => {
    const uid = 'uid-124-lectura-falla';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    localStore.set('doc-f', v1);
    write(uid, 'doc-f', v1);
    await settle();
    mockGetShouldFail = true;
    write(uid, 'doc-f', {value: 'viejo', updatedAt: T - DAY});
    await settle();

    expect({
      removed: removedDelivered(uid),
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-f')?.value,
      unsettled: (await persisted(uid)).unsettled,
      avisado: loggerWarnSpy.mock.calls.some(([m]) =>
        String(m).includes('could not tell a removed doc'),
      ),
    }).toEqual({
      removed: ['doc-f'],
      borrados: [],
      local: 'v1',
      unsettled: {},
      avisado: true,
    });
    engine.stop();
  });

  it('R9-181: tras reiniciar, la re-entrega de la copia mas vieja vuelve a mostrar el conflicto: lo mio contra su respaldo', async () => {
    const uid = 'uid-181-reentrega';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T + 60_000});
    write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
    await settle();
    // El otro telefono restaura un respaldo: el doc sale de la query.
    const respaldo = {value: 'su respaldo viejo', updatedAt: T - DAY};
    write(uid, 'doc-c', respaldo);
    await settle();
    engine.stop();
    await engine.start(uid);
    await settle();
    // El SDK entrega en el primer snapshot todo lo que casa con el piso nuevo.
    const casaConElPiso = respaldo.updatedAt >= floorOf(uid);
    write(uid, 'doc-c', respaldo);
    await settle();

    // Pre-fix: el LWW se quedaba con lo local y la marca se iba: el conflicto
    // desaparecia sin que el usuario eligiera, y la nube (el respaldo) y este
    // telefono (lo mio) quedaban distintos para siempre.
    expect({
      casaConElPiso, // CONTROL
      removed: removedDelivered(uid), // CONTROL
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
      local: localStore.get('doc-c')?.value,
      marca: await persisted(uid),
    }).toEqual({
      casaConElPiso: true,
      removed: ['doc-c'],
      conflictos: [['lo mio', 'su respaldo viejo']],
      local: 'lo mio',
      marca: {unsettled: {'doc-c': T - DAY}, conflicted: ['doc-c']},
    });
    engine.stop();
  });

  it('control R9-181: un doc retenido SIN la marca de conflicto (R9-46) no pasa a conflicto con la misma re-entrega mas vieja', async () => {
    // Solo la marca de conflicto vuelve a mostrar una copia mas vieja: un doc
    // retenido porque su lectura local fallo va por LWW, como antes.
    const uid = 'uid-181-control-46';
    const T = Date.now() - HOUR;
    const respaldo = {value: 'su respaldo viejo', updatedAt: T - DAY};
    await AsyncStorage.setItem(
      unsettledStorageKey('test', uid),
      JSON.stringify({'doc-c': respaldo.updatedAt}),
    );
    // R9-164 — doc-c no tiene copia en la nube al enganchar: el enganche lo
    // lee y, sin encontrarlo, lo suelta, y la re-entrega ya no hallaba un doc
    // retenido (la prueba pasaba por eso). La lectura fallida lo deja
    // retenido como estaba.
    mockGetShouldFail = true;
    const {engine, localStore} = await engineFor(uid, T);
    mockGetShouldFail = false;
    const retenidoAntes = (await persisted(uid)).unsettled['doc-c'] - T;
    localStore.set('doc-c', {value: 'lo mio', updatedAt: T + 60_000});
    const casaConElPiso = respaldo.updatedAt >= floorOf(uid);
    write(uid, 'doc-c', respaldo);
    await settle();

    expect({
      retenidoAntes, // CONTROL
      casaConElPiso, // CONTROL
      conflictos: engine.__getConflictsForTests().length,
      local: localStore.get('doc-c')?.value,
      marca: await persisted(uid),
    }).toEqual({
      retenidoAntes: -DAY,
      casaConElPiso: true,
      conflictos: 0,
      local: 'lo mio',
      marca: {unsettled: {}, conflicted: []},
    });
    engine.stop();
  });

  /** RNFirebase corre la lectura y las escrituras en un solo hilo (R9-177), y
   *  el mock tambien: lo que este telefono escribe durante la lectura sale
   *  DESPUES de ella (con su eco), y la respuesta nunca lo trae. Retiene la
   *  lectura del doc hasta `releaseRead`. */
  function holdRead(docId: string) {
    let release!: () => void;
    mockGetGate = (_p, id) =>
      id === docId ? new Promise<void>(r => (release = r)) : undefined;
    return {releaseRead: () => release()};
  }

  it('R9-176: un borrado de verdad mientras el usuario edita el doc: la respuesta de la lectura no borra la edicion', async () => {
    const uid = 'uid-176-edita';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    localStore.set('doc-e', v1);
    write(uid, 'doc-e', v1);
    await settle();
    const hilo = holdRead('doc-e');
    hardDelete(uid, 'doc-e', v1);
    await flush();
    const editada = {
      value: 'editada durante la lectura',
      updatedAt: T + 120_000,
    };
    localStore.set('doc-e', editada);
    engine.queueWrite('test', 'doc-e', editada);
    await flush();
    const enCola = engine.__getQueueForTests().some(q => q.id === 'doc-e');
    hilo.releaseRead();
    await settle();
    const trasLectura = {
      borrados: [...remoteDeleteCalls],
      local: localStore.get('doc-e')?.value,
    };
    await settle();

    // Pre-fix: «no existe» borraba la edicion de local hasta que llegara su eco.
    expect({
      removed: removedDelivered(uid), // CONTROL
      enCola, // CONTROL
      trasLectura,
      subidas: mockDocSets
        .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-e')
        .map(s => (s.data as Data).value),
    }).toEqual({
      removed: ['doc-e'],
      enCola: true,
      trasLectura: {borrados: [], local: 'editada durante la lectura'},
      subidas: ['editada durante la lectura'],
    });
    engine.stop();
  });

  it('R9-176: el otro restaura el doc mientras el usuario lo borra: la respuesta de la lectura no lo revive', async () => {
    const uid = 'uid-176-borra';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteUpsertCalls} = await engineFor(uid, T);
    const mio = {value: 'mio', updatedAt: T + 60_000};
    localStore.set('doc-e', mio);
    write(uid, 'doc-e', mio);
    await settle();
    const hilo = holdRead('doc-e');
    write(uid, 'doc-e', {value: 'su respaldo', updatedAt: T - DAY});
    await flush();
    localStore.delete('doc-e');
    engine.queueDelete('test', 'doc-e', mio);
    await flush();
    const enCola = engine.__getQueueForTests().some(q => q.id === 'doc-e');
    hilo.releaseRead();
    await settle();
    const trasLectura = {
      aplicados: remoteUpsertCalls.map(c => c.data.value),
      local: localStore.get('doc-e')?.value ?? null,
    };
    await settle();

    // Pre-fix: sin copia local con la que comparar, la version restaurada se
    // aplicaba y el doc resucitaba hasta que llegara el eco de la lapida.
    expect({
      removed: removedDelivered(uid), // CONTROL
      enCola, // CONTROL
      trasLectura,
    }).toEqual({
      removed: ['doc-e'],
      enCola: true,
      trasLectura: {aplicados: [], local: null},
    });
    engine.stop();
  });

  it('R9-176: una edicion encolada ANTES, que todavia no pudo subir, tampoco la borra la respuesta de la lectura', async () => {
    const uid = 'uid-176-antes';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    localStore.set('doc-e', v1);
    write(uid, 'doc-e', v1);
    await settle();
    mockSetShouldFail = true;
    const editada = {value: 'editada sin subir', updatedAt: T + 120_000};
    localStore.set('doc-e', editada);
    engine.queueWrite('test', 'doc-e', editada);
    await settle();
    mockSetShouldFail = false;
    const enCola = engine.__getQueueForTests().some(q => q.id === 'doc-e');
    hardDelete(uid, 'doc-e', v1);
    await settle();

    // Pre-fix: la edicion desaparecia de local hasta que su reintento subiera
    // y volviera el eco; y si se descartaba tras 8 intentos (R9-33), para
    // siempre.
    expect({
      removed: removedDelivered(uid), // CONTROL
      enCola, // CONTROL
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-e')?.value,
    }).toEqual({
      removed: ['doc-e'],
      enCola: true,
      borrados: [],
      local: 'editada sin subir',
    });
    engine.stop();
  });

  /** Un conflicto L/R pendiente y retenido con su marca. */
  async function conflictFor(uid: string, T: number, L: Data, R: Data) {
    const w = await engineFor(uid, T);
    w.localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-c', R);
    await settle();
    // CONTROL: el conflicto existe y nada se aplico en local.
    expect({
      conflictos: w.engine.__getConflictsForTests().map(c => c.docId),
      local: w.localStore.get('doc-c')?.value,
    }).toEqual({conflictos: ['doc-c'], local: L.value});
    return w;
  }

  it('R9-178: keepMine durante la lectura de un borrado de verdad: lo que el usuario acaba de conservar no se borra', async () => {
    const uid = 'uid-178-keepmine';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, remoteDeleteCalls} = await conflictFor(
      uid,
      T,
      L,
      R,
    );
    const hilo = holdRead('doc-c');
    hardDelete(uid, 'doc-c', R);
    await flush();
    await engine.resolveConflict('test__doc-c', 'keepMine');
    await flush();
    const enCola = engine.__getQueueForTests().some(q => q.id === 'doc-c');
    hilo.releaseRead();
    await settle();

    // Pre-fix: la resolucion quitaba la marca y «no existe» borraba L de local
    // hasta que llegara el eco de su subida.
    expect({
      removed: removedDelivered(uid), // CONTROL
      enCola, // CONTROL
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      removed: ['doc-c'],
      enCola: true,
      borrados: [],
      local: 'lo mio',
    });
    engine.stop();
  });

  it('R9-178: keepMine durante la lectura, con la nube a menos de 30 s de lo local: no aparece un conflicto fantasma', async () => {
    const uid = 'uid-178-fantasma';
    const T = Date.now() - HOUR;
    const F = T - CURSOR_SAFETY_MARGIN_MS; // el piso de la query
    const L = {value: 'lo mio', updatedAt: F - 20_000};
    const R = {value: 'lo suyo', updatedAt: F + 5_000};
    const X = {value: 'su respaldo', updatedAt: F - 5_000};
    const {engine} = await conflictFor(uid, T, L, R);
    const hilo = holdRead('doc-c');
    write(uid, 'doc-c', X); // bajo el piso: sale de la query
    await flush();
    await engine.resolveConflict('test__doc-c', 'keepMine');
    await flush();
    const enCola = engine.__getQueueForTests().some(q => q.id === 'doc-c');
    // El eco de keepMine sale en cuanto vuelve la lectura (R9-177) y disuelve
    // el fantasma en el lote siguiente: el estado final no lo muestra. Se
    // anota cada lista de conflictos que el motor publica desde aqui.
    const vistos: string[][] = [];
    engine.subscribe(st => vistos.push(st.conflicts.map(c => c.docId)));
    hilo.releaseRead();
    await settle();

    // Pre-fix: justo despues de resolver aparecia un conflicto L/X (con su
    // marca en disco) hasta que llegaba el eco.
    expect({
      removed: removedDelivered(uid), // CONTROL
      enCola, // CONTROL
      publicados: vistos.length > 0, // CONTROL
      fantasma: vistos.some(v => v.includes('doc-c')),
      conflictos: engine.__getConflictsForTests().map(c => c.docId),
      marca: await persisted(uid),
    }).toEqual({
      removed: ['doc-c'],
      enCola: true,
      publicados: true,
      fantasma: false,
      conflictos: [],
      marca: {unsettled: {}, conflicted: []},
    });
    engine.stop();
  });

  it('control R9-178: keepTheirs sin subida durante la lectura de un borrado de verdad: lo local se borra, igual que la nube', async () => {
    // Nada de este telefono va a pisar la respuesta: aplicarla es converger.
    // Saltarla por «el conflicto se resolvio durante la lectura» dejaba en
    // local «lo suyo» de un doc que la nube ya no tiene.
    const uid = 'uid-178-keeptheirs';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, remoteDeleteCalls} = await conflictFor(
      uid,
      T,
      L,
      R,
    );
    const hilo = holdRead('doc-c');
    hardDelete(uid, 'doc-c', R);
    await flush();
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await flush();
    const trasResolver = localStore.get('doc-c')?.value;
    hilo.releaseRead();
    await settle();

    expect({
      removed: removedDelivered(uid), // CONTROL
      trasResolver, // CONTROL
      borrados: remoteDeleteCalls,
      local: localStore.get('doc-c')?.value ?? null,
      subidas: mockDocSets.filter(s => s.id === 'doc-c').length,
    }).toEqual({
      removed: ['doc-c'],
      trasResolver: 'lo suyo',
      borrados: ['doc-c'],
      local: null,
      subidas: 0,
    });
    engine.stop();
  });

  it('R9-185: con un conflicto retenido y una edicion mia en cola, el respaldo del otro no le quita la marca, y tras reiniciar el conflicto vuelve', async () => {
    const uid = 'uid-185-marca';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // El usuario edita el doc y la subida falla: espera su reintento (R9-33).
    const editada = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', editada as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', editada);
    await settle();
    const cola = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    // El otro telefono restaura un respaldo: el doc sale de la query.
    const respaldo = {value: 'su respaldo viejo', updatedAt: T - DAY};
    write(uid, 'doc-c', respaldo);
    await settle();
    const marca = await persisted(uid);
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la guarda de R9-176 soltaba el doc y la marca se borraba de
    // disco mientras la edicion esperaba; tras reiniciar no volvia ningun
    // conflicto, y la subida se quedaba con lo mio sin que el usuario eligiera.
    expect({
      removed: removedDelivered(uid), // CONTROL
      cola, // CONTROL: la edicion sigue en cola, tras un intento
      marca,
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      removed: ['doc-c'],
      cola: [['doc-c', 1]],
      marca: {unsettled: {'doc-c': T - DAY}, conflicted: ['doc-c']},
      conflictos: [['lo mio editado', 'su respaldo viejo']],
      local: 'lo mio editado',
    });
    engine.stop();
  });

  it('R9-176: con una edicion mia en cola, la lectura suelta un doc retenido SIN conflicto (R9-46): el piso no se queda en esa copia mientras la subida espera', async () => {
    const uid = 'uid-176-suelta';
    const T = Date.now() - HOUR;
    const F = T - CURSOR_SAFETY_MARGIN_MS; // el piso de la query
    const {engine, adapter, localStore} = await engineFor(uid, T);
    const v1 = {value: 'v1', updatedAt: T + 60_000};
    localStore.set('doc-e', v1);
    write(uid, 'doc-e', v1);
    await settle();
    mockSetShouldFail = true;
    const editada = {value: 'editada sin subir', updatedAt: T + 120_000};
    localStore.set('doc-e', editada);
    engine.queueWrite('test', 'doc-e', editada);
    await settle();
    // Un cambio del otro que este telefono no pudo leer en local: retenido
    // sin marca de conflicto (R9-46), por debajo del piso del proximo enganche.
    const getLocal = adapter.getLocal;
    adapter.getLocal = async () => {
      throw new Error('disco');
    };
    write(uid, 'doc-e', {value: 'suyo', updatedAt: F + 5_000});
    await settle();
    adapter.getLocal = getLocal;
    const retenido = await persisted(uid);
    // El otro restaura un respaldo: el doc sale de la query.
    write(uid, 'doc-e', {value: 'su respaldo', updatedAt: T - DAY});
    await settle();
    const marca = await persisted(uid);
    engine.stop();
    await engine.start(uid);
    await settle();

    expect({
      removed: removedDelivered(uid), // CONTROL
      cola: engine.__getQueueForTests().map(q => q.id), // CONTROL
      retenido, // CONTROL
      marca,
      piso: floorOf(uid) - F,
      local: localStore.get('doc-e')?.value,
    }).toEqual({
      removed: ['doc-e'],
      cola: ['doc-e'],
      retenido: {unsettled: {'doc-e': F + 5_000}, conflicted: []},
      marca: {unsettled: {}, conflicted: []},
      // el cursor (el eco de mi edicion) menos el margen, no la marca (5 s)
      piso: 120_000,
      local: 'editada sin subir',
    });
    engine.stop();
  });

  /** R9-186 — los conflictos retenidos que el proximo enganche tiene que leer. */
  async function rereadOf(uid: string): Promise<string[]> {
    const raw = await AsyncStorage.getItem(`@sync_reread_test:${uid}`);
    return raw ? (JSON.parse(raw) as string[]) : [];
  }

  it('R9-186: la lectura del `removed` de un conflicto retenido falla: conserva la marca, y el enganche siguiente lo lee y vuelve a mostrar el conflicto', async () => {
    const uid = 'uid-186-falla';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine} = await conflictFor(uid, T, L, R);
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    const trasFallo = {
      marca: await persisted(uid),
      releer: await rereadOf(uid),
    };
    const avisado = loggerWarnSpy.mock.calls.some(([m]) =>
      String(m).includes('could not tell a removed doc'),
    );
    mockGetShouldFail = false;
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la lectura fallida soltaba el doc y la marca se borraba de
    // disco; el doc ya esta fuera de la query, nada lo volvia a entregar, y
    // tras reiniciar el conflicto no volvia.
    expect({
      removed: removedDelivered(uid), // CONTROL
      avisado, // CONTROL: la lectura fallo
      trasFallo,
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
      marca: await persisted(uid),
      releer: await rereadOf(uid),
    }).toEqual({
      removed: ['doc-c'],
      avisado: true,
      trasFallo: {
        marca: {unsettled: {'doc-c': T + 65_000}, conflicted: ['doc-c']},
        releer: ['doc-c'],
      },
      conflictos: [['lo mio', 'su respaldo viejo']],
      marca: {unsettled: {'doc-c': T - DAY}, conflicted: ['doc-c']},
      releer: [],
    });
    engine.stop();
  });

  it('R9-186: si la lectura del enganche siguiente tambien falla, lo deja para el otro', async () => {
    const uid = 'uid-186-otra-vez';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine} = await conflictFor(uid, T, L, R);
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    engine.stop();
    await engine.start(uid);
    await settle();
    const trasOtroFallo = {
      conflictos: engine.__getConflictsForTests().length,
      releer: await rereadOf(uid),
    };
    mockGetShouldFail = false;
    engine.stop();
    await engine.start(uid);
    await settle();

    expect({
      trasOtroFallo,
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
    }).toEqual({
      trasOtroFallo: {conflictos: 0, releer: ['doc-c']},
      conflictos: [['lo mio', 'su respaldo viejo']],
    });
    engine.stop();
  });

  const nubeDe = async (uid: string, id: string) => {
    const snap = await mockCollections.get(`users/${uid}/test`)!.doc(id).get();
    return snap.exists ? ((snap.data() as Data).value as string) : null;
  };
  const suyaDe = (engine: SyncEngine) =>
    engine.__getConflictsForTests().map(c => c.remoteVersion.value);

  it('R9-190: mi propio respaldo, restaurado con un conflicto retenido, no se lleva la marca: tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    const uid = 'uid-190-propio';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const vistos: string[] = [];
    engine.subscribe(st =>
      vistos.push(
        ...st.conflicts.map(
          c => `${c.localVersion.value}|${c.remoteVersion.value}`,
        ),
      ),
    );
    // importBackup: local y cola con el updatedAt del archivo, bajo el piso.
    const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
    localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W0);
    await settle();
    // El usuario edita otra vez, y esa subida falla: espera su reintento.
    const W2 = {value: 'lo mio nuevo', updatedAt: T + 300_000};
    localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', W2);
    await settle();
    mockSetShouldFail = false;
    const cola = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la guarda (R9-185) pasaba la marca a MI respaldo, y tras
    // reiniciar `remoteTs === heldAt` lo mostraba como «su version» contra W2;
    // elegir «lo suyo» perdia W2.
    expect({
      removed: removedDelivered(uid), // CONTROL: el eco de W0 y la reversion de W2
      nube: await nubeDe(uid, 'doc-c'), // CONTROL: W0 llego a la nube
      cola, // CONTROL: W2 en cola tras un intento
      // cualquier lista publicada con MI respaldo como «su version»
      fantasma: vistos.filter(v => v.endsWith('|mi respaldo')),
      conflictos: engine.__getConflictsForTests().map(c => c.docId),
      marca: await persisted(uid),
    }).toEqual({
      removed: ['doc-c', 'doc-c'],
      nube: 'mi respaldo',
      cola: [['doc-c', 1]],
      fantasma: [],
      conflictos: [],
      marca: {unsettled: {}, conflicted: []},
    });
    engine.stop();
  });

  it('R9-190: mi respaldo leido ANTES de que el servidor confirme su subida tampoco se lleva la marca: tras reiniciar con mi edicion siguiente en espera no aparece «lo mio contra lo mio»', async () => {
    // La lectura del `removed` de mi eco puede volver antes que el ack: la
    // escritura sigue en la cola, y es su copia la que encuentra.
    const uid = 'uid-190-sin-ack';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    let ack!: () => void;
    mockSetGate = (_p, id) =>
      id === 'doc-c' ? new Promise<void>(r => (ack = r)) : undefined;
    const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
    localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W0);
    await settle();
    const enCola = engine.__getQueueForTests().map(q => q.id);
    const marca = await persisted(uid);
    // El usuario edita otra vez, y la app se cierra antes del ack.
    const W2 = {value: 'lo mio nuevo', updatedAt: T + 300_000};
    localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W2);
    engine.stop();
    mockSetGate = null;
    ack();
    await settle();
    // R9-200 — W2 ya intento una vez y fue rechazada: al reiniciar espera su
    // reintento. Vencida, el `flush` del arranque la subia antes de enganchar
    // y su eco tapaba W0 (R9-198): la prueba no veia el fantasma.
    const cola = engine.__getQueueForTests().filter(q => q.uid === uid);
    for (const q of cola) {
      (q as {attempts: number}).attempts = 1;
      (q as {lastAttemptAt?: number}).lastAttemptAt = Date.now();
    }
    const vistos = new Set<string>();
    engine.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    await engine.start(uid);
    await settle();

    // Sin reconocer la escritura en cola como propia, la marca pasaba a mi
    // respaldo mientras el ack no llegaba, y tras reiniciar con W2 en espera
    // se mostraba «lo mio nuevo | mi respaldo»: lo mio contra lo mio.
    expect({
      removed: removedDelivered(uid), // CONTROL: el eco de W0 salio de la query
      enCola, // CONTROL: W0 seguia en cola cuando volvio la lectura
      w2: cola.map(q => (q.data as Data).value), // CONTROL: W2 en espera
      marca,
      vistos: [...vistos],
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
    }).toEqual({
      removed: ['doc-c'],
      enCola: ['doc-c'],
      w2: ['lo mio nuevo'],
      marca: {unsettled: {}, conflicted: []},
      vistos: [],
      conflictos: [],
    });
    engine.stop();
  });

  it('R9-190: lo que el servidor le tomo a Ana no hace «mia» una copia de Beto con el mismo reloj', async () => {
    // El mismo milisegundo en las dos cuentas es a proposito. La escritura
    // de Ana no es de un doc en conflicto: no deja sello (R9-193), pero su
    // reloj queda en `recentAcked` (R9-194). Sin el uid en esa clave, la
    // entrada de «lo mio editado» de Beto lo llevaba y K pasaba por suya
    // (medido en S32); desde R9-207 `isOwnCopy` lee esa clave tambien, y sin
    // el uid encuentra K aunque la entrada no lo lleve (medido en S34). Los
    // sellos los vigila «R9-193: los sellos de Ana…».
    const ana = 'uid-190-ana';
    const beto = 'uid-190-beto';
    const T = Date.now() - HOUR;
    const K = T - DAY;
    const {engine, localStore} = await engineFor(ana, T);
    const deAna = {value: 'de ana', updatedAt: K};
    localStore.set('doc-c', deAna as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', deAna);
    await settle();
    const subioAna = mockDocSets.some(
      s => s.path === `users/${ana}/test` && s.id === 'doc-c',
    );
    engine.stop();
    // Beto, en el mismo telefono: conflicto L/R retenido en doc-c.
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', beto), String(T));
    localStore.set('doc-c', {
      value: 'lo mio',
      updatedAt: T + 60_000,
    } as unknown as SyncEntity<TestEntity>);
    await engine.start(beto);
    await settle();
    write(beto, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
    await settle();
    const conflicto = suyaDe(engine);
    // Beto edita y la subida falla; su otro telefono restaura un respaldo con
    // el reloj K.
    const editada = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', editada as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', editada);
    await settle();
    write(beto, 'doc-c', {value: 'respaldo de beto', updatedAt: K});
    await settle();
    mockSetShouldFail = false;
    engine.stop();
    await engine.start(beto);
    await settle();

    expect({
      subioAna, // CONTROL
      conflicto, // CONTROL
      removed: removedDelivered(beto), // CONTROL
      conflictos: suyaDe(engine),
    }).toEqual({
      subioAna: true,
      conflicto: ['lo suyo'],
      removed: ['doc-c'],
      conflictos: ['respaldo de beto'],
    });
    engine.stop();
  });

  it('R9-191: la lista de releer ilegible en un arranque: el conflicto vuelve igual, y no queda perdido tras guardar el conjunto y reiniciar', async () => {
    const uid = 'uid-191-ilegible';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    mockGetShouldFail = false;
    const releer = await rereadOf(uid);
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let arranque1: unknown;
    let avisado = false;
    try {
      getItemMock.mockImplementation((k: string) =>
        k.startsWith('@sync_reread_')
          ? Promise.reject(new Error('disco'))
          : realImpl(k),
      );
      engine.stop();
      await engine.start(uid);
      await settle();
      getItemMock.mockImplementation(realImpl);
      avisado = loggerWarnSpy.mock.calls.some(([m]) =>
        String(m).includes('conflicts to read again'),
      );
      arranque1 = suyaDe(engine);
      // Otro conflicto, resuelto en esta sesion: guarda el conjunto.
      localStore.set('doc-d', {
        value: 'd mio',
        updatedAt: T + 600_000,
      } as unknown as SyncEntity<TestEntity>);
      write(uid, 'doc-d', {value: 'd suyo', updatedAt: T + 605_000});
      await settle();
      await engine.resolveConflict('test__doc-d', 'keepMine');
      await settle();
    } finally {
      getItemMock.mockImplementation(realImpl);
    }
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: sin la lista nadie releia el doc (fuera de la query), la marca
    // quedaba en «lo suyo» clavando el piso, el guardado borraba la lista, y
    // el conflicto no volvia nunca.
    expect({
      releer, // CONTROL
      avisado, // CONTROL: la lectura de la lista fallo
      arranque1,
      conflictos: suyaDe(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      releer: ['doc-c'],
      avisado: true,
      arranque1: ['su respaldo viejo'],
      conflictos: ['su respaldo viejo'],
      local: 'lo mio',
    });
    engine.stop();
  });

  it('R9-195: la lista de CONFLICTOS ilegible con un doc en releer: el conflicto vuelve igual, y no queda perdido tras guardar el conjunto y reiniciar', async () => {
    const uid = 'uid-195-ilegible';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    mockGetShouldFail = false;
    const releer = await rereadOf(uid);
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let arranque1: unknown;
    let avisado = false;
    try {
      getItemMock.mockImplementation((k: string) =>
        k.startsWith('@sync_conflicted_')
          ? Promise.reject(new Error('disco'))
          : realImpl(k),
      );
      engine.stop();
      await engine.start(uid);
      await settle();
      getItemMock.mockImplementation(realImpl);
      avisado = loggerWarnSpy.mock.calls.some(([m]) =>
        String(m).includes('failed to read held conflicts'),
      );
      arranque1 = suyaDe(engine);
      // Otro conflicto, resuelto en esta sesion: guarda el conjunto.
      localStore.set('doc-d', {
        value: 'd mio',
        updatedAt: T + 600_000,
      } as unknown as SyncEntity<TestEntity>);
      write(uid, 'doc-d', {value: 'd suyo', updatedAt: T + 605_000});
      await settle();
      await engine.resolveConflict('test__doc-d', 'keepMine');
      await settle();
    } finally {
      getItemMock.mockImplementation(realImpl);
    }
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la lista de releer marcaba solo los docs que la de conflictos
    // decia; sin ella ninguno, nadie releia el doc (fuera de la query), y el
    // guardado del conjunto borraba las dos listas: el conflicto no volvia.
    expect({
      releer, // CONTROL
      avisado, // CONTROL: la lectura de la lista de conflictos fallo
      arranque1,
      conflictos: suyaDe(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      releer: ['doc-c'],
      avisado: true,
      arranque1: ['su respaldo viejo'],
      conflictos: ['su respaldo viejo'],
      local: 'lo mio',
    });
    engine.stop();
  });

  /** R9-196 — el conflicto L/R con L2 ya subida (su sello es propio) y L3
   *  despues: en cola (`descartada` false) o descartada tras 8 rechazos
   *  (R9-33). Devuelve el motor listo para reiniciar. */
  async function conL2SubidaYL3(uid: string, descartada: boolean) {
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    const L2 = {value: 'lo mio 2', updatedAt: T + 120_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L2);
    await settle();
    const L3 = {value: 'lo mio 3', updatedAt: T + 180_000};
    localStore.set('doc-c', L3 as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', L3);
    await settle();
    if (descartada) {
      const realNow = Date.now();
      const nowSpy = jest.spyOn(Date, 'now');
      for (let i = 1; i <= 7; i++) {
        nowSpy.mockReturnValue(realNow + i * HOUR);
        await engine.__flushForTests();
        await settle();
      }
      nowSpy.mockRestore();
    }
    mockSetShouldFail = false;
    return {engine, localStore, adapter};
  }

  /** R9-196 — reinicia con la lista de releer ilegible (R9-191: se releen
   *  todos los conflictos retenidos) y anota cada par de conflicto que el
   *  motor publica desde el reinicio. */
  async function reiniciarSinListaDeReleer(engine: SyncEngine, uid: string) {
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    const lecturas = () =>
      mockCollections.get(`users/${uid}/test`)!.doc('doc-c').get.mock.calls
        .length;
    const vistos = new Set<string>();
    engine.stop();
    const l0 = lecturas();
    engine.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    try {
      getItemMock.mockImplementation((k: string) =>
        k.startsWith('@sync_reread_')
          ? Promise.reject(new Error('disco'))
          : realImpl(k),
      );
      await engine.start(uid);
      await settle();
    } finally {
      getItemMock.mockImplementation(realImpl);
    }
    return {lecturas: lecturas() - l0, vistos};
  }

  it('R9-196: con la lista de releer ilegible, la relectura de un conflicto con mi edicion en cola no muestra «lo mio contra lo mio»', async () => {
    const uid = 'uid-196-cola';
    const {engine, localStore} = await conL2SubidaYL3(uid, false);
    const cola = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    const nube = await nubeDe(uid, 'doc-c');
    const {lecturas, vistos} = await reiniciarSinListaDeReleer(engine, uid);

    // Pre-fix (sellos solo en memoria, `ownAcked`): tras el reinicio la
    // copia leida, L2, no se reconocia como mia; la guarda le pasaba la marca
    // y su entrega llegaba a `remoteTs === heldAt`: «lo mio 3 | lo mio 2».
    expect({
      cola, // CONTROL: L3 en cola tras un intento
      nube, // CONTROL: L2 subio
      lecturas, // CONTROL: el enganche releyo el doc
      vistos: [...vistos],
      enCola: engine.__getQueueForTests().map(q => q.id),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      cola: [['doc-c', 1]],
      nube: 'lo mio 2',
      lecturas: 1,
      vistos: [],
      enCola: ['doc-c'],
      local: 'lo mio 3',
    });
    engine.stop();
  });

  it('R9-196: con la lista de releer ilegible, una copia mia leida sin nada en cola (mi edicion siguiente se descarto) no muestra «lo mio contra lo mio», ni tras otro reinicio', async () => {
    const uid = 'uid-196-descartada';
    const {engine, localStore} = await conL2SubidaYL3(uid, true);
    const cola = engine.__getQueueForTests().length;
    const nube = await nubeDe(uid, 'doc-c');
    const {lecturas, vistos} = await reiniciarSinListaDeReleer(engine, uid);
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la rama retenida tomaba toda copia leida (`fromRead`), fuera
    // cual fuera su edad, y registraba L2 contra L3; la marca quedaba en L2 y
    // volvia en cada reinicio. Lo local (L3) y la nube (L2) siguen distintos:
    // una edicion descartada que no vuelve a subir es R9-38, no esto.
    expect({
      cola, // CONTROL: L3 se descarto
      nube, // CONTROL: L2 subio
      lecturas, // CONTROL: el enganche releyo el doc
      vistos: [...vistos],
      trasOtroReinicio: engine.__getConflictsForTests().length,
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      cola: 0,
      nube: 'lo mio 2',
      lecturas: 1,
      vistos: [],
      trasOtroReinicio: 0,
      local: 'lo mio 3',
    });
    engine.stop();
  });

  it('R9-197: tras reiniciar con mi edicion en espera, la relectura del enganche muestra el conflicto con el respaldo del otro, y la subida de mi edicion no lo asienta', async () => {
    const uid = 'uid-197-releer';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const W = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    mockSetShouldFail = false;
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    mockGetShouldFail = false;
    const releer = await rereadOf(uid);
    engine.stop();
    await engine.start(uid);
    await settle();
    const trasArranque = parejas(engine);
    const cola = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    // Pasan los 30 s: el reintento de W sale en esta misma sesion.
    for (const q of engine.__getQueueForTests()) {
      (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
    }
    await engine.__flushForTests();
    await settle();

    // Pre-fix: la guarda de R9-185 movia la marca al respaldo y seguia sin
    // registrar el conflicto (tras reiniciar no esta en memoria); el eco de W
    // lo asentaba por LWW y la restauracion del otro se perdia sin elegir.
    expect({
      releer, // CONTROL: la lectura del `removed` fallo
      cola, // CONTROL: W esperaba al reiniciar
      trasArranque,
      trasSubir: parejas(engine),
      marca: (await persisted(uid)).conflicted,
      nube: await nubeDe(uid, 'doc-c'), // CONTROL: W subio
    }).toEqual({
      releer: ['doc-c'],
      cola: [['doc-c', 1]],
      trasArranque: [['lo mio editado', 'su respaldo viejo']],
      trasSubir: [['lo mio editado', 'su respaldo viejo']],
      marca: ['doc-c'],
      nube: 'lo mio editado',
    });
    engine.stop();
  });

  it('R9-197: tras reiniciar con mi borrado en espera, la relectura del enganche no revive el doc con el respaldo del otro, y la marca se queda en el', async () => {
    const uid = 'uid-197-borrado';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const previo = localStore.get('doc-c')!;
    localStore.delete('doc-c');
    mockSetShouldFail = true;
    engine.queueDelete('test', 'doc-c', previo);
    await settle();
    mockSetShouldFail = false;
    mockGetShouldFail = true;
    const X = {value: 'su respaldo viejo', updatedAt: T - DAY};
    write(uid, 'doc-c', X);
    await settle();
    mockGetShouldFail = false;
    const releer = await rereadOf(uid);
    engine.stop();
    await engine.start(uid);
    await settle();
    const marca = await persisted(uid);

    // Pre-fix de la pieza: sin copia local con la que comparar, la lectura
    // seguia hasta aplicar el respaldo (el doc resucitaba con el borrado en
    // cola, R9-176), y sin conflicto que registrar, la marca se asentaba.
    expect({
      releer, // CONTROL: la lectura del `removed` fallo
      cola: engine.__getQueueForTests().map(q => q.id), // CONTROL
      local: localStore.get('doc-c')?.value ?? null,
      marca: {en: marca.unsettled['doc-c'] - T, conflicto: marca.conflicted},
    }).toEqual({
      releer: ['doc-c'],
      cola: ['doc-c'],
      local: null,
      marca: {en: -DAY, conflicto: ['doc-c']},
    });
    engine.stop();
  });

  it('R9-199: keepTheirs en el conflicto que vuelve tras reiniciar, despues de que suba mi edicion encolada antes del reinicio, sube «lo suyo», y la eleccion sobrevive otro reinicio', async () => {
    const uid = 'uid-199-despues';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const W = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    mockSetShouldFail = false;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    engine.stop();
    await engine.start(uid);
    await settle();
    const trasArranque = parejas(engine);
    for (const q of engine.__getQueueForTests()) {
      (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
    }
    await engine.__flushForTests();
    await settle();
    const antesDeElegir = {
      cola: engine.__getQueueForTests().length,
      nube: await nubeDe(uid, 'doc-c'),
    };
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    const trasElegir = {
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    };
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la marca de «escrito aqui» (R9-161) la ponia solo
    // `queueWrite`, en memoria; W se encolo antes del reinicio y subio
    // despues, asi que keepTheirs no subia nada: la nube se quedaba con W, y
    // tras reiniciar W ganaba tambien aqui por LWW.
    expect({
      trasArranque, // CONTROL: el conflicto volvio (R9-185)
      antesDeElegir, // CONTROL: W ya subio
      trasElegir,
      trasReiniciar: {
        conflictos: engine.__getConflictsForTests().length,
        local: localStore.get('doc-c')?.value,
      },
    }).toEqual({
      trasArranque: [['lo mio editado', 'su respaldo viejo']],
      antesDeElegir: {cola: 0, nube: 'lo mio editado'},
      trasElegir: {local: 'su respaldo viejo', nube: 'su respaldo viejo'},
      trasReiniciar: {conflictos: 0, local: 'su respaldo viejo'},
    });
    engine.stop();
  });

  it('R9-189: W2 reemplaza a W1 mientras el set de W1 espera el hilo unico: suben las dos y no aparece «w2 contra w1»', async () => {
    const uid = 'uid-189-ventana';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    // Un doc que sale de la query: su lectura ocupa el hilo unico (R9-177).
    const x = {value: 'x', updatedAt: T + 50_000};
    localStore.set('docX', x);
    write(uid, 'docX', x);
    await settle();
    let soltar!: () => void;
    const gate = new Promise<void>(r => (soltar = r));
    mockGetGate = (_p, id) => (id === 'docX' ? gate : undefined);
    hardDelete(uid, 'docX', x);
    await settle();
    // W1: su push espera el hilo; W2 la reemplaza en la cola.
    const W1 = {value: 'w1', updatedAt: T + 100_000};
    localStore.set('docB', W1);
    engine.queueWrite('test', 'docB', W1);
    await settle();
    const W2 = {value: 'w2', updatedAt: T + 106_000};
    localStore.set('docB', W2);
    engine.queueWrite('test', 'docB', W2);
    soltar();
    await settle();
    await settle();
    mockGetGate = null;

    // Pre-fix: la ventana de 30 s no miraba si la copia era propia, y tomaba
    // el eco de W1 (su reloj lo lleva la entrada de W2) por un cambio del
    // otro telefono.
    expect({
      subidas: mockDocSets // CONTROL: subieron las dos (R9-184)
        .filter(s => s.id === 'docB')
        .map(s => (s.data as Data).value),
      conflictos: parejas(engine),
      local: localStore.get('docB')?.value,
    }).toEqual({subidas: ['w1', 'w2'], conflictos: [], local: 'w2'});
    engine.stop();
  });

  it('R9-174: con el conflicto en memoria, el eco de mi edicion llega con el ref del adaptador atrasado: no pasa a ser «su version», y keepTheirs aplica la del otro', async () => {
    const uid = 'uid-174-pendiente';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // La fila ya tiene E, pero el ref que lee getLocal sigue en L.
    const E = {value: 'E: mi edicion', updatedAt: T + 70_000};
    engine.queueWrite('test', 'doc-c', E);
    await settle();
    const trasEco = suyaDe(engine);
    localStore.set('doc-c', E as unknown as SyncEntity<TestEntity>);
    await engine.__flushForTests();
    await settle();
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix: el eco de E, mas nuevo que el ref atrasado, pasaba a ser «su
    // version», y «quedarme con lo suyo» se quedaba con E: R desaparecia.
    expect({
      trasEco,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({trasEco: ['lo suyo'], local: 'lo suyo', nube: 'lo suyo'});
    engine.stop();
  });

  it('R9-174: sin conflicto, el eco de mi edicion con el ref del adaptador atrasado no abre un conflicto «lo mio contra lo mio»', async () => {
    const uid = 'uid-174-ventana';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    localStore.set('doc-c', L);
    write(uid, 'doc-c', L);
    await settle();
    const vistos: string[][] = [];
    engine.subscribe(st => vistos.push(st.conflicts.map(c => c.docId)));
    const E = {value: 'E: mi edicion', updatedAt: T + 70_000};
    engine.queueWrite('test', 'doc-c', E);
    await settle();
    localStore.set('doc-c', E);
    await engine.__flushForTests();
    await settle();

    // Pre-fix: el eco de E llegaba a menos de 30 s del ref atrasado (L), con
    // otro contenido, y la ventana lo registraba como conflicto.
    expect({
      fantasma: vistos.some(v => v.includes('doc-c')),
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({fantasma: false, local: E.value, nube: E.value});
    engine.stop();
  });

  it('R9-209: con el conflicto en memoria, el borrado reemplaza a W1 mientras su set espera el hilo unico: el eco de W1 llega sin copia local, no pasa a ser «su version», y keepTheirs aplica la del otro', async () => {
    const uid = 'uid-209-sin-copia';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // Un doc que sale de la query: su lectura ocupa el hilo unico (R9-177).
    const x = {value: 'x', updatedAt: T + 50_000};
    localStore.set('docX', x as unknown as SyncEntity<TestEntity>);
    write(uid, 'docX', x);
    await settle();
    let soltar!: () => void;
    const gate = new Promise<void>(r => (soltar = r));
    mockGetGate = (_p, id) => (id === 'docX' ? gate : undefined);
    hardDelete(uid, 'docX', x);
    await settle();
    // W1: su push espera el hilo; el borrado la reemplaza en la cola.
    const W1 = {value: 'w1', updatedAt: T + 100_000};
    localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W1);
    await settle();
    localStore.delete('doc-c');
    engine.queueDelete('test', 'doc-c', W1);
    soltar();
    await settle();
    await settle();
    mockGetGate = null;
    for (let i = 0; i < 2; i++) {
      await engine.__flushForTests();
      await settle();
    }
    const trasEco = parejas(engine);
    const subidas = mockDocSets // CONTROL: subio W1 antes que la lapida
      .filter(s => s.id === 'doc-c')
      .map(
        s =>
          `${(s.data as Data).value}${(s.data as Data).deleted ? '(lapida)' : ''}`,
      );
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix: sin copia local, la rama del conflicto en memoria no
    // preguntaba si la copia era propia: el eco de W1 pasaba a ser «su
    // version», y keepTheirs revivia el doc borrado con W1.
    expect({
      subidas,
      trasEco,
      local: localStore.get('doc-c')?.value ?? null,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      subidas: ['w1', 'w1(lapida)'],
      trasEco: [['lo mio', 'lo suyo']],
      local: 'lo suyo',
      nube: 'lo suyo',
    });
    engine.stop();
  });

  // R9-211 — con lo local borrado y el conflicto en memoria, la lapida del
  // OTRO telefono no es el eco de la mia: los dos lo borraron, y no queda
  // nada que elegir. 'mia' es el control: solo mi lapida, y ahi «lo suyo»
  // sigue siendo una version viva que keepTheirs aplica.
  for (const variante of ['otro', 'mia'] as const) {
    it(`R9-211: borro aqui con el conflicto en memoria y ${variante === 'otro' ? 'el otro tambien lo borra: el conflicto se va y keepTheirs no revive nada' : 'solo sube mi lapida (control): el conflicto sigue y keepTheirs aplica «lo suyo»'}`, async () => {
      const uid = `uid-211-${variante}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore} = await conflictFor(uid, T, L, R);
      localStore.delete('doc-c');
      engine.queueDelete('test', 'doc-c', L);
      for (let i = 0; i < 2; i++) {
        await engine.__flushForTests();
        await settle();
      }
      const trasMiLapida = parejas(engine); // CONTROL: mi eco no lo toca
      if (variante === 'otro') {
        const suya = {value: 'lo suyo', deleted: true, updatedAt: T + 130_000};
        await mockCollections.get(`users/${uid}/test`)!.doc('doc-c').set(suya);
        write(uid, 'doc-c', suya);
        await settle();
      }
      const conflictos = parejas(engine);
      if (conflictos.length > 0) {
        await engine.resolveConflict('test__doc-c', 'keepTheirs');
        await settle();
        await engine.__flushForTests();
        await settle();
      }
      const snap = await mockCollections
        .get(`users/${uid}/test`)!
        .doc('doc-c')
        .get();
      const nube = snap.data() as Data;

      // Pre-fix: con `deleted` y sin copia local, la rama del conflicto en
      // memoria tomaba toda lapida por el eco de la mia: el conflicto seguia
      // mostrando «lo suyo», y keepTheirs lo revivia aqui y en la nube.
      expect({
        trasMiLapida,
        conflictos,
        local: localStore.get('doc-c')?.value ?? null,
        nube: `${nube.value}${nube.deleted ? '(lapida)' : ''}`,
      }).toEqual(
        variante === 'otro'
          ? {
              trasMiLapida: [['lo mio', 'lo suyo']],
              conflictos: [],
              local: null,
              nube: 'lo suyo(lapida)',
            }
          : {
              trasMiLapida: [['lo mio', 'lo suyo']],
              conflictos: [['lo mio', 'lo suyo']],
              local: 'lo suyo',
              nube: 'lo suyo',
            },
      );
      engine.stop();
    });
  }

  // R9-213 — R llega y espera la cadena; W2 se escribe, sube y se confirma;
  // al soltar, R se compara con W2 y abre el conflicto. La nube tiene W2, no
  // R. 'despues' es el control: R llega DESPUES del ack de W2, y la nube
  // tiene R (keepTheirs no sube nada). S200 (carril Q, #5 de revS):
  // 'despues' entrega R dos veces (el eco del `set` y la del otro), y la
  // segunda borra la marca del conflicto en memoria: quedaba verde anotando
  // SIEMPRE. 'una' la entrega una sola vez.
  for (const variante of ['antes', 'despues', 'una'] as const) {
    it(`R9-213: keepTheirs contra una copia local que el servidor ya tomo ${variante === 'antes' ? 'sube «lo suyo»: el telefono y la nube quedan iguales' : variante === 'despues' ? '(control: R llega tras el ack) no sube nada' : '(control: R llega tras el ack, una sola entrega) no sube nada'}`, async () => {
      const uid = `uid-213-${variante}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      // Un doc cuya lectura ocupa la cadena (R9-175).
      let soltar!: () => void;
      const gate = new Promise<void>(r => (soltar = r));
      let gated = true;
      adapter.getLocal = async id => {
        if (id === 'docX' && gated) await gate;
        return localStore.get(id) ?? null;
      };
      write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
      await flush();
      const R = {value: 'r', updatedAt: T + 103_000};
      if (variante === 'antes') {
        write(uid, 'docB', R);
        await flush();
      }
      const W2 = {value: 'w2', updatedAt: T + 106_000};
      localStore.set('docB', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'docB', W2);
      await settle();
      await engine.__flushForTests();
      await settle();
      if (variante === 'despues') {
        await mockCollections.get(`users/${uid}/test`)!.doc('docB').set(R);
        write(uid, 'docB', R);
        await flush();
      }
      const entregasAntes = mockDelivered.filter(d => d.id === 'docB').length;
      if (variante === 'una') {
        write(uid, 'docB', R);
        await flush();
      }
      const antesDeSoltar = {
        cola: engine.__getQueueForTests().map(q => q.id), // CONTROL: W2 confirmada
        nube: await nubeDe(uid, 'docB'),
      };
      gated = false;
      soltar();
      await settle();
      await settle();
      const conflictos = parejas(engine);
      const entregasR =
        mockDelivered.filter(d => d.id === 'docB').length - entregasAntes;
      await engine.resolveConflict('test__docB', 'keepTheirs');
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: `conflictsWrittenHere` solo anotaba lo escrito MIENTRAS el
      // conflicto estaba en memoria; W2 se tomo antes, keepTheirs creia que
      // la nube tenia R y no subia nada: el telefono en R y la nube en W2.
      expect({
        antesDeSoltar,
        conflictos,
        local: localStore.get('docB')?.value,
        nube: await nubeDe(uid, 'docB'),
        cola: engine.__getQueueForTests().map(q => q.id),
      }).toEqual({
        antesDeSoltar: {cola: [], nube: variante === 'antes' ? 'w2' : 'r'},
        conflictos: [['w2', 'r']],
        local: 'r',
        nube: 'r',
        cola: [],
      });
      if (variante === 'despues') {
        // CONTROL: con la nube ya en R, keepTheirs no sube nada.
        expect(
          mockDocSets
            .filter(s => s.id === 'docB')
            .map(s => (s.data as Data).value),
        ).toEqual(['w2', 'r']);
      }
      if (variante === 'una') {
        // R llega una vez; con la nube ya en R, keepTheirs no sube nada.
        // Anotando siempre, subía R re-sellada: ['w2', 'r'].
        expect({
          entregasR,
          subidas: mockDocSets
            .filter(s => s.id === 'docB')
            .map(s => (s.data as Data).value),
        }).toEqual({entregasR: 1, subidas: ['w2']});
      }
      engine.stop();
    });
  }

  // R9-780 — con el conflicto en memoria, R2 (del otro) llega y espera la
  // cadena; mi escritura W sube y se confirma; al soltarse, R2 pasa a ser
  // «lo suyo». La nube tiene W, no R2, y keepTheirs tiene que subir R2.
  // 'edicion': W es una edicion (S200, sonda P1 de revS). 'borrado': W es mi
  // lapida. 'ackAntes': W se confirma antes de que exista el conflicto
  // (`recentAcked`), y R1 y R2 esperan las dos. 'despues' es el control: R2
  // llega una sola vez DESPUES del ack, la nube tiene R2 y keepTheirs no sube
  // nada.
  for (const variante of [
    'edicion',
    'borrado',
    'ackAntes',
    'despues',
  ] as const) {
    it(`R9-780 (${variante}): con el conflicto en memoria, keepTheirs contra una copia del otro que espero la cadena mientras mi ${variante === 'borrado' ? 'borrado' : 'edicion'} subia ${variante === 'despues' ? '(control: la copia llega tras el ack) no sube nada' : 'sube «lo suyo»: el telefono y la nube quedan iguales'}`, async () => {
      const uid = `uid-780-${variante}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R1 = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} =
        variante === 'ackAntes'
          ? await engineFor(uid, T)
          : await conflictFor(uid, T, L, R1);
      // Un doc cuya lectura ocupa la cadena (R9-175).
      let soltar!: () => void;
      const gate = new Promise<void>(r => (soltar = r));
      let gated = true;
      adapter.getLocal = async id => {
        if (id === 'docX' && gated) await gate;
        return localStore.get(id) ?? null;
      };
      write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
      await flush();
      const W = {value: 'mio2', updatedAt: T + 210_000};
      const R2 = {value: 'suyo2', updatedAt: T + 200_000};
      if (variante === 'ackAntes') {
        // R1 a 5 s de W: abre el conflicto con la marca de R9-213.
        write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 205_000});
        await flush();
      }
      if (variante !== 'despues') {
        write(uid, 'doc-c', R2);
        await flush();
      }
      if (variante === 'borrado') {
        const previo = localStore.get('doc-c')!;
        localStore.delete('doc-c');
        engine.queueDelete('test', 'doc-c', previo);
      } else {
        localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', W);
      }
      await settle();
      await engine.__flushForTests();
      await settle();
      const subidasW = mockDocSets.filter(s => s.id === 'doc-c').length;
      if (variante === 'despues') {
        write(uid, 'doc-c', R2);
        await flush();
      }
      const antesDeSoltar = {
        cola: engine.__getQueueForTests().map(q => q.id), // CONTROL: W confirmada
        subidasW, // CONTROL: W subio
      };
      gated = false;
      soltar();
      await settle();
      await settle();
      const suya = suyaDe(engine);
      await engine.resolveConflict('test__doc-c', 'keepTheirs');
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: `conflictsWrittenHere.delete` sin nada en cola. Con W ya
      // confirmada, keepTheirs creia que la nube tenia R2 y no subia nada:
      // el telefono en «suyo2» y la nube en «mio2» (o en la lapida).
      expect({
        antesDeSoltar,
        suya,
        local: localStore.get('doc-c')?.value ?? null,
        nube: await nubeDe(uid, 'doc-c'),
        nubeBorrada:
          (
            (
              await mockCollections.get(`users/${uid}/test`)!.doc('doc-c').get()
            ).data() as {deleted?: boolean} | undefined
          )?.deleted === true,
        subidasDespues: mockDocSets
          .filter(s => s.id === 'doc-c')
          .slice(subidasW)
          .map(s => (s.data as Data).value),
      }).toEqual({
        antesDeSoltar: {cola: [], subidasW: 1},
        suya: ['suyo2'],
        local: 'suyo2',
        nube: 'suyo2',
        nubeBorrada: false,
        subidasDespues: variante === 'despues' ? [] : ['suyo2'],
      });
      engine.stop();
    });
  }

  // R9-782 — los dos arboles montados (el motor viejo y el nuevo), la misma
  // cuenta: los dos detectan el conflicto, y el usuario lo resuelve en el
  // viejo. El nuevo (el que lee la pantalla de conflictos) tiene que
  // enterarse. 'otraCuenta' es el control: el nuevo tiene la sesion de otra
  // cuenta, con su propio conflicto del mismo doc, que sigue a la vista.
  for (const eleccion of [
    'keepMine',
    'keepTheirs',
    'merge',
    'otraCuenta',
  ] as const) {
    it(`R9-782: con los dos motores montados, ${eleccion === 'otraCuenta' ? '(control: el nuevo con otra cuenta) el conflicto de la otra cuenta sigue a la vista en el nuevo' : `resolver en el viejo con ${eleccion} quita el conflicto del nuevo y de su retenido en disco, ${eleccion === 'keepTheirs' ? 'no sube nada' : 'sube una sola vez'}`}`, async () => {
      const uid = `uid-782-${eleccion}`;
      const otraUid = eleccion === 'otraCuenta' ? `${uid}-beto` : uid;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      for (const u of [uid, otraUid]) {
        await AsyncStorage.setItem(`@sync_first_push_done:${u}`, '2');
        await AsyncStorage.setItem(cursorStorageKey('test', u), String(T));
      }
      const fx = makeAdapter({getMaterialFields: () => ['value']});
      const viejo = new SyncEngine();
      viejo.register(fx.adapter);
      viejo.revive();
      await viejo.start(uid);
      await settle();
      fx.localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
      write(uid, 'doc-c', R);
      await settle();
      const nuevo = new SyncEngine();
      nuevo.register(fx.adapter);
      nuevo.revive();
      await nuevo.start(otraUid);
      await settle();
      if (eleccion === 'otraCuenta') {
        write(otraUid, 'doc-c', R);
        await settle();
      }
      const antes = {
        viejo: viejo.__getConflictsForTests().map(c => c.docId),
        nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
      };
      mockDocSets.length = 0;
      if (eleccion === 'merge') {
        await viejo.resolveConflict('test__doc-c', 'merge', {
          value: 'los dos',
          updatedAt: T,
        } as SyncEntity<Record<string, unknown>>);
      } else {
        await viejo.resolveConflict(
          'test__doc-c',
          eleccion === 'otraCuenta' ? 'keepMine' : eleccion,
        );
      }
      for (let i = 0; i < 3; i++) {
        await viejo.__flushForTests();
        await nuevo.__flushForTests();
        await settle();
      }
      const sube = mockDocSets
        .filter(s => s.id === 'doc-c' && s.path === `users/${uid}/test`)
        .map(s => (s.data as Data).value);
      // Lo que la pantalla de conflictos recibe del nuevo.
      const pantalla = nuevo.getState().conflicts.map(c => c.docId);
      // Otro conflicto, de otro doc, en la cuenta del nuevo: el nuevo
      // escribe su conjunto retenido en disco.
      fx.localStore.set('doc-d', L as unknown as SyncEntity<TestEntity>);
      write(otraUid, 'doc-d', R);
      await settle();
      const despues = {
        viejo: viejo.__getConflictsForTests().map(c => c.docId),
        nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
        pantalla,
        sube,
        retenidoNuevo: (await persisted(otraUid)).conflicted,
      };
      viejo.stop();
      nuevo.stop();
      const otro = await procesoNuevo(otraUid, fx.adapter);
      const trasReiniciar = {
        retenido: (await persisted(otraUid)).conflicted,
        conflictos: otro.__getConflictsForTests().map(c => c.docId),
      };
      otro.stop();

      // Pre-fix: el nuevo no se enteraba. Seguia mostrando el conflicto que
      // el usuario ya habia resuelto en el viejo, retenido bajo el piso, y
      // su escritura siguiente del conjunto retenido lo volvia a poner en
      // disco.
      const queda = eleccion === 'otraCuenta' ? ['doc-c', 'doc-d'] : ['doc-d'];
      expect({antes, despues, trasReiniciar}).toEqual({
        antes: {viejo: ['doc-c'], nuevo: ['doc-c']}, // CONTROL
        despues: {
          viejo: [],
          nuevo: queda,
          pantalla: eleccion === 'otraCuenta' ? ['doc-c'] : [],
          sube:
            eleccion === 'keepTheirs'
              ? []
              : [eleccion === 'merge' ? 'los dos' : 'lo mio'],
          retenidoNuevo: queda,
        },
        trasReiniciar: {retenido: queda, conflictos: queda},
      });
      if (eleccion === 'keepTheirs') {
        // La marca de «lo suyo» aplicado llega al disco (la escribe el nuevo).
        expect(
          JSON.parse((await AsyncStorage.getItem(`@sync_marks:${uid}`)) ?? '{}')
            .theirs,
        ).toBeTruthy();
      }
    });
  }

  // R9-782 — una edicion al viejo con el conflicto pendiente se reenvia al
  // nuevo, y su marca de R9-161 queda alla. keepTheirs en el viejo tiene que
  // subir «lo suyo»: la nube tiene la edicion. Con el aviso, el nuevo ya no
  // muestra el conflicto, y nadie mas lo podia arreglar.
  it('R9-782: con los dos motores montados, una edicion al viejo con el conflicto pendiente (reenviada al nuevo) y keepTheirs en el viejo: sube «lo suyo», el telefono y la nube quedan iguales', async () => {
    const uid = 'uid-782-edicion';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    const fx = makeAdapter({getMaterialFields: () => ['value']});
    const viejo = new SyncEngine();
    viejo.register(fx.adapter);
    viejo.revive();
    await viejo.start(uid);
    await settle();
    fx.localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-c', R);
    await settle();
    const nuevo = new SyncEngine();
    nuevo.register(fx.adapter);
    nuevo.revive();
    await nuevo.start(uid);
    await settle();
    const antes = {
      viejo: viejo.__getConflictsForTests().map(c => c.docId),
      nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
    };
    const W = {value: 'mio2', updatedAt: T + 300_000};
    fx.localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    viejo.queueWrite('test', 'doc-c', W);
    for (let i = 0; i < 3; i++) {
      await viejo.__flushForTests();
      await nuevo.__flushForTests();
      await settle();
    }
    const nubeAntes = await nubeDe(uid, 'doc-c');
    await viejo.resolveConflict('test__doc-c', 'keepTheirs');
    for (let i = 0; i < 3; i++) {
      await viejo.__flushForTests();
      await nuevo.__flushForTests();
      await settle();
    }

    // Pre-fix: el viejo miraba solo su marca y su cola, y la edicion estaba
    // en las del nuevo: no subia nada, el telefono en «lo suyo» y la nube en
    // «mio2».
    expect({
      antes, // CONTROL
      nubeAntes, // CONTROL: la edicion subio
      local: fx.localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
      conflictos: nuevo.__getConflictsForTests().map(c => c.docId),
    }).toEqual({
      antes: {viejo: ['doc-c'], nuevo: ['doc-c']},
      nubeAntes: 'mio2',
      local: 'lo suyo',
      nube: 'lo suyo',
      conflictos: [],
    });
    viejo.stop();
    nuevo.stop();
  });

  /** R9-782 (revS2) — entrega `data` solo al listener `idx` de la ruta (el
   *  mock: `write` entrega al ultimo, el del motor nuevo). */
  const entregarA = (uid: string, idx: number, id: string, data: Data) => {
    const coll = mockCollections.get(`users/${uid}/test`) as unknown as {
      onSnapshot: jest.Mock;
    };
    const args = coll.onSnapshot.mock.calls[idx] as unknown[];
    const cb = (typeof args[0] === 'function' ? args[0] : args[1]) as (
      s: unknown,
    ) => void;
    const copia = structuredClone(data);
    const fresh = [
      {type: 'modified', doc: {id, exists: true, data: () => copia}},
    ];
    cb({docChanges: () => fresh, size: fresh.length});
  };

  /** R9-782 (revS2) — los dos motores montados con la misma cuenta y el
   *  conflicto L/R1 en los dos. */
  async function dosMotores(uid: string) {
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R1 = {value: 'lo suyo', updatedAt: T + 65_000};
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    const fx = makeAdapter({getMaterialFields: () => ['value']});
    const viejo = new SyncEngine();
    viejo.register(fx.adapter);
    viejo.revive();
    await viejo.start(uid);
    await settle();
    const coll = mockCollections.get(`users/${uid}/test`) as unknown as {
      onSnapshot: jest.Mock;
    };
    const idxViejo = coll.onSnapshot.mock.calls.length - 1;
    fx.localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-c', R1);
    await settle();
    const nuevo = new SyncEngine();
    nuevo.register(fx.adapter);
    nuevo.revive();
    await nuevo.start(uid);
    await settle();
    const vaciar = async () => {
      for (let i = 0; i < 3; i++) {
        await viejo.__flushForTests();
        await nuevo.__flushForTests();
        await settle();
      }
    };
    return {T, fx, viejo, nuevo, idxViejo, vaciar};
  }

  // R9-782 (revS2 #1) — el nuevo ya tomo R3 (del otro) y el viejo todavia
  // la tiene en la cadena (R9-175): muestra R1. Lo que el usuario contesta en
  // el viejo es sobre R1; el conflicto de R3 sigue a la vista en el nuevo.
  // 'atrasado': R3 con el reloj del otro atrasado (mas vieja que R1).
  // 'tarde': R3 llega despues tambien al viejo.
  for (const [eleccion, caso] of [
    ['keepMine', 'nueva'],
    ['keepTheirs', 'nueva'],
    ['keepMine', 'tarde'],
    ['keepMine', 'atrasado'],
    ['keepTheirs', 'atrasado'],
  ] as const) {
    it(`R9-782 (revS2, ${caso}): con el nuevo ya en otra copia del otro, resolver en el viejo con ${eleccion} no asienta el conflicto del nuevo`, async () => {
      const uid = `uid-782-r3-${eleccion}-${caso}`;
      const {T, fx, viejo, nuevo, idxViejo, vaciar} = await dosMotores(uid);
      const R3 = {
        value: 'suyo3',
        updatedAt: caso === 'atrasado' ? T + 62_000 : Date.now() - 2000,
      };
      write(uid, 'doc-c', R3); // solo el nuevo (el ultimo listener)
      await settle();
      const antes = {viejo: suyaDe(viejo), nuevo: suyaDe(nuevo)};
      await viejo.resolveConflict('test__doc-c', eleccion);
      await vaciar();
      if (caso === 'tarde') {
        entregarA(uid, idxViejo, 'doc-c', R3);
        await settle();
        await vaciar();
      }

      // Pre-fix: el nuevo asentaba su conflicto por el id. keepMine dejaba
      // R3 solo en el arbol viejo o en ninguno; keepTheirs, el telefono en
      // «lo suyo» y la nube en R3, sin conflicto a la vista.
      expect({
        antes, // CONTROL
        viejo: suyaDe(viejo),
        nuevo: suyaDe(nuevo),
        local: fx.localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        antes: {viejo: ['lo suyo'], nuevo: ['suyo3']},
        viejo: caso === 'tarde' ? ['suyo3'] : [],
        nuevo: ['suyo3'],
        local: eleccion === 'keepMine' ? 'lo mio' : 'lo suyo',
        nube: eleccion === 'keepMine' ? 'lo mio' : 'suyo3',
      });
      viejo.stop();
      nuevo.stop();
    });
  }

  // R9-790 (revS2 #2) — la inversa de R9-782: el usuario resuelve keepMine
  // en el nuevo; el viejo (su arbol sigue montado) tiene que enterarse. Si no,
  // un keepTheirs alli (sin marca ni cola: la subida salio del nuevo) dejaba
  // el telefono en «lo suyo» y la nube en «lo mio». 'eco': el eco de la
  // subida del nuevo llega tambien al viejo antes. 'otraVersion' es el
  // control: el viejo ya muestra R3, y R3 sigue a la vista alli.
  for (const caso of ['directo', 'eco', 'otraVersion'] as const) {
    it(`R9-790 (${caso}): keepMine en el nuevo ${caso === 'otraVersion' ? '(control: el viejo ya en otra copia del otro) no asienta el conflicto del viejo' : 'quita el conflicto del viejo: un keepTheirs alli ya no deja el telefono y la nube distintos'}`, async () => {
      const uid = `uid-790-${caso}`;
      const {fx, viejo, nuevo, idxViejo, vaciar} = await dosMotores(uid);
      if (caso === 'otraVersion') {
        entregarA(uid, idxViejo, 'doc-c', {
          value: 'suyo3',
          updatedAt: Date.now() - 2000,
        });
        await settle();
      }
      const antes = {viejo: suyaDe(viejo), nuevo: suyaDe(nuevo)};
      await nuevo.resolveConflict('test__doc-c', 'keepMine');
      await vaciar();
      if (caso === 'eco') {
        entregarA(
          uid,
          idxViejo,
          'doc-c',
          fx.localStore.get('doc-c') as unknown as Data,
        );
        await settle();
      }
      const viejoTras = suyaDe(viejo);
      if (caso !== 'otraVersion') {
        await viejo.resolveConflict('test__doc-c', 'keepTheirs');
        await vaciar();
      }

      // Pre-fix: el viejo seguia mostrando «lo suyo», y su keepTheirs no
      // subia nada: el telefono en «lo suyo» y la nube en «lo mio».
      expect({
        antes, // CONTROL
        viejoTras,
        local: fx.localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        antes: {
          viejo: [caso === 'otraVersion' ? 'suyo3' : 'lo suyo'],
          nuevo: ['lo suyo'],
        },
        viejoTras: caso === 'otraVersion' ? ['suyo3'] : [],
        local: 'lo mio',
        nube: 'lo mio',
      });
      viejo.stop();
      nuevo.stop();
    });
  }

  // R9-790 (revS2 P1, sonda F) — el nuevo retiene doc-c y doc-d; el viejo
  // solo doc-c (todavia no proceso doc-d). Resuelto doc-c en el nuevo, el
  // aviso suelta doc-c en el viejo, que no escribe la cola: tampoco el
  // conjunto retenido (la clave es compartida). Escrito, el suyo pisaba el
  // del nuevo y doc-d salia del disco.
  for (const eleccion of ['keepMine', 'keepTheirs'] as const) {
    it(`R9-790 (revS2 P1, ${eleccion}): el aviso al viejo no pisa en disco el retenido del nuevo: tras reiniciar, el conflicto de doc-d sigue`, async () => {
      const uid = `uid-790-retenido-${eleccion}`;
      const {T, fx, viejo, nuevo, vaciar} = await dosMotores(uid);
      fx.localStore.set('doc-d', {
        value: 'lo mio d',
        updatedAt: T + 60_000,
      } as unknown as SyncEntity<TestEntity>);
      write(uid, 'doc-d', {value: 'lo suyo d', updatedAt: T + 65_000});
      await settle();
      const antes = {
        viejo: viejo.__getConflictsForTests().map(c => c.docId),
        nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
      };
      await nuevo.resolveConflict('test__doc-c', eleccion);
      await vaciar();
      const disco = Object.keys((await persisted(uid)).unsettled);
      viejo.stop();
      nuevo.stop();
      const otro = await procesoNuevo(uid, fx.adapter);
      const trasReiniciar = otro.__getConflictsForTests().map(c => c.docId);
      otro.stop();

      // Pre-fix: el viejo escribia su conjunto (vacio) encima: disco [], y
      // tras reiniciar (con keepMine) doc-d quedaba «lo mio d» aqui y «lo
      // suyo d» en la nube, sin conflicto.
      expect({antes, disco, trasReiniciar}).toEqual({
        antes: {viejo: ['doc-c'], nuevo: ['doc-c', 'doc-d']}, // CONTROL
        disco: ['doc-d'],
        trasReiniciar: ['doc-d'],
      });
    });
  }

  // R9-791 (revS2 P2) — el mismo pisoton desde el `resolveConflict` propio
  // del viejo. El nuevo muestra otra version de doc-c (R3: no se le asienta)
  // y retiene tambien doc-d; el viejo resuelve doc-c (R1) con keepMine. El
  // viejo suelta doc-c en memoria y no escribe el conjunto: el del nuevo
  // queda en disco. (Con la misma version el nuevo escribe despues y lo
  // tapa; en 097a2e52 caia igual: `dS2r3-791-base.out.txt`.)
  it('R9-791 (revS2 P2): keepMine en el viejo, con el nuevo en otra version y otro doc retenido, no pisa en disco el retenido del nuevo: tras reiniciar, el conflicto de doc-d sigue', async () => {
    const uid = 'uid-791-retenido';
    const {T, fx, viejo, nuevo, vaciar} = await dosMotores(uid);
    write(uid, 'doc-c', {value: 'suyo3', updatedAt: Date.now() - 2000});
    await settle();
    fx.localStore.set('doc-d', {
      value: 'lo mio d',
      updatedAt: T + 60_000,
    } as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-d', {value: 'lo suyo d', updatedAt: T + 65_000});
    await settle();
    const antes = {
      viejo: suyaDe(viejo),
      nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
    };
    await viejo.resolveConflict('test__doc-c', 'keepMine');
    await vaciar();
    const disco = Object.keys((await persisted(uid)).unsettled);
    viejo.stop();
    nuevo.stop();
    const otro = await procesoNuevo(uid, fx.adapter);
    const trasReiniciar = otro.__getConflictsForTests().map(c => c.docId);
    otro.stop();

    // Pre-fix: el viejo escribia su conjunto (vacio tras soltar doc-c):
    // disco [], y tras reiniciar doc-d quedaba «lo mio d» aqui y «lo suyo d»
    // en la nube, sin conflicto.
    expect({antes, disco, trasReiniciar}).toEqual({
      antes: {viejo: ['lo suyo'], nuevo: ['doc-c', 'doc-d']}, // CONTROL
      disco: ['doc-c', 'doc-d'],
      trasReiniciar: ['doc-d'],
    });
  });

  // R9-782 (revS2 #4, sonda C) — keepMine en el viejo: su subida reenviada
  // deja en el nuevo la marca de R9-161 (`noteOwnWrite`), y el aviso la
  // borra. Despues, un conflicto NUEVO del mismo doc en el nuevo: keepTheirs
  // alli no sube nada (la nube ya tiene «lo suyo»).
  it('R9-782 (revS2): tras resolver en el viejo, un conflicto nuevo del mismo doc en el nuevo no hereda la marca de R9-161: keepTheirs no sube nada', async () => {
    const uid = 'uid-782-marca';
    const {fx, viejo, nuevo, vaciar} = await dosMotores(uid);
    await viejo.resolveConflict('test__doc-c', 'keepMine');
    await vaciar();
    const mio = fx.localStore.get('doc-c')!;
    const R4 = {value: 'suyo4', updatedAt: (mio.updatedAt as number) + 5000};
    write(uid, 'doc-c', R4);
    await settle();
    const conflicto = suyaDe(nuevo);
    mockDocSets.length = 0;
    await nuevo.resolveConflict('test__doc-c', 'keepTheirs');
    await vaciar();

    // Sin borrar la marca en el aviso, keepTheirs subia «suyo4» re-sellada.
    expect({
      conflicto, // CONTROL
      sube: mockDocSets
        .filter(s => s.id === 'doc-c')
        .map(s => (s.data as Data).value),
      local: fx.localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({conflicto: ['suyo4'], sube: [], local: 'suyo4', nube: 'suyo4'});
    viejo.stop();
    nuevo.stop();
  });

  // R9-782 (revS2 #3, sonda D) — la cola del nuevo sin marca: W no pudo
  // subir desde el nuevo ANTES de que llegara R; los dos detectan el
  // conflicto. keepTheirs en el viejo tiene que subir «lo suyo»: W sube
  // despues.
  it('R9-782 (revS2): con la escritura del nuevo en su cola desde antes del conflicto, keepTheirs en el viejo sube «lo suyo»: el telefono y la nube quedan iguales', async () => {
    const uid = 'uid-782-cola';
    const T = Date.now() - HOUR;
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    const fx = makeAdapter({getMaterialFields: () => ['value']});
    const viejo = new SyncEngine();
    viejo.register(fx.adapter);
    viejo.revive();
    await viejo.start(uid);
    await settle();
    const coll = mockCollections.get(`users/${uid}/test`) as unknown as {
      onSnapshot: jest.Mock;
    };
    const idxViejo = coll.onSnapshot.mock.calls.length - 1;
    const nuevo = new SyncEngine();
    nuevo.register(fx.adapter);
    nuevo.revive();
    await nuevo.start(uid);
    await settle();
    const W = {value: 'lo mio', updatedAt: T + 60_000};
    fx.localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    nuevo.queueWrite('test', 'doc-c', W);
    await settle();
    mockSetShouldFail = false;
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    write(uid, 'doc-c', R);
    entregarA(uid, idxViejo, 'doc-c', R);
    await settle();
    const antes = {
      viejo: suyaDe(viejo),
      nuevo: suyaDe(nuevo),
      colaNuevo: nuevo
        .__getQueueForTests()
        .map(q => (q.data as {value?: string}).value),
    };
    await viejo.resolveConflict('test__doc-c', 'keepTheirs');
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    try {
      for (let i = 0; i < 3; i++) {
        await viejo.__flushForTests();
        await nuevo.__flushForTests();
        await settle();
      }
    } finally {
      clock.mockRestore();
    }

    // Sin mirar la cola del nuevo, keepTheirs no subia nada, y W subia
    // despues: el telefono en «lo suyo» y la nube en «lo mio».
    expect({
      antes, // CONTROL
      local: fx.localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      antes: {viejo: ['lo suyo'], nuevo: ['lo suyo'], colaNuevo: ['lo mio']},
      local: 'lo suyo',
      nube: 'lo suyo',
    });
    viejo.stop();
    nuevo.stop();
  });

  // R9-790 (revS, n2) — el aviso va a los motores MONTADOS (`mountedEngines`:
  // `revive()` agrega, `dispose()` saca), no a los arrancados: un `stop()` +
  // `start()` de la misma cuenta (el parpadeo del arranque en frío, un
  // re-enganche) no desmonta al nuevo. Si `stop()` lo sacara, el viejo
  // resolveria y el nuevo seguiria mostrando lo ya contestado.
  for (const eleccion of ['keepMine', 'keepTheirs'] as const) {
    it(`R9-790 (revS n2, ${eleccion}): tras stop()+start() del nuevo con la misma cuenta, resolver en el viejo quita el conflicto del nuevo`, async () => {
      const uid = `uid-790-stopstart-${eleccion}`;
      const {fx, viejo, nuevo, vaciar} = await dosMotores(uid);
      nuevo.stop();
      await nuevo.start(uid);
      await settle();
      const trasStart = {viejo: suyaDe(viejo), nuevo: suyaDe(nuevo)};
      await viejo.resolveConflict('test__doc-c', eleccion);
      await vaciar();

      // Con el nuevo fuera del conjunto tras su stop(), seguia mostrando «lo
      // suyo», con el telefono y la nube ya en lo resuelto.
      const resuelto = eleccion === 'keepMine' ? 'lo mio' : 'lo suyo';
      expect({
        trasStart, // CONTROL: los dos lo muestran tras el start()
        viejo: suyaDe(viejo),
        nuevo: suyaDe(nuevo),
        local: fx.localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        trasStart: {viejo: ['lo suyo'], nuevo: ['lo suyo']},
        viejo: [],
        nuevo: [],
        local: resuelto,
        nube: resuelto,
      });
      viejo.stop();
      nuevo.stop();
    });
  }

  // R9-793 — el caso de R9-236 («Fresolve») con los dos motores. Durante el
  // conflicto escribo W3 en el arbol viejo: se reenvia al nuevo, que la sube,
  // y el servidor la toma con el doc en conflicto alli (el sello de W3, en el
  // nuevo). Sigo escribiendo sin red (W4, en la cola del nuevo: lo que
  // keepMine conserva ya no es W3). Resuelvo en el viejo: el aviso asienta el
  // conflicto del nuevo, que sube lo resuelto; el eco de esa subida, que
  // suelta los sellos al asentar el doc, espera en la cadena de lotes
  // (R9-175) mas alla del ack. En esa ventana el otro telefono restaura un
  // respaldo que traia mi W3, con su reloj, a menos de 30 s de lo resuelto:
  // es una escritura suya, y el arbol nuevo tiene que mostrar el conflicto.
  for (const eleccion of ['keepMine', 'merge', 'keepTheirs'] as const) {
    it(`R9-793 (${eleccion}): resuelto en el viejo, el nuevo olvida el sello de mi escritura de durante el conflicto: con la cadena ocupada, un respaldo del otro con ese reloj se muestra como conflicto`, async () => {
      const uid = `uid-793-${eleccion}`;
      const {T, fx, viejo, nuevo, idxViejo, vaciar} = await dosMotores(uid);
      const W3 = {value: 'w3 mio', updatedAt: Date.now() - 10_000};
      fx.localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
      viejo.queueWrite('test', 'doc-c', W3);
      await vaciar();
      const subioW3 = await nubeDe(uid, 'doc-c');
      // La cadena de lotes del nuevo queda ocupada.
      let abrir!: () => void;
      const gate = new Promise<void>(r => (abrir = r));
      const getLocal = fx.adapter.getLocal.bind(fx.adapter);
      fx.adapter.getLocal = async id => {
        if (id === 'docX') await gate;
        return getLocal(id);
      };
      write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
      await flush();
      nuevo.__setOnlineForTests(false);
      const W4 = {value: 'w4 sin red', updatedAt: Date.now() - 5_000};
      fx.localStore.set('doc-c', W4 as unknown as SyncEntity<TestEntity>);
      viejo.queueWrite('test', 'doc-c', W4);
      await flush();
      if (eleccion === 'merge') {
        await viejo.resolveConflict('test__doc-c', 'merge', {
          value: 'los dos',
          updatedAt: T,
        } as SyncEntity<Record<string, unknown>>);
      } else {
        await viejo.resolveConflict('test__doc-c', eleccion);
      }
      nuevo.__setOnlineForTests(true);
      await vaciar();
      const resuelto =
        eleccion === 'keepMine'
          ? W4.value
          : eleccion === 'merge'
            ? 'los dos'
            : 'lo suyo';
      const tras = {
        pantalla: suyaDe(nuevo),
        cola: nuevo.__getQueueForTests().length,
        nube: await nubeDe(uid, 'doc-c'),
        docX: fx.localStore.get('docX')?.value ?? null,
      };
      // El otro restaura su respaldo: la nube pasa a tener W3, y los dos
      // listeners la reciben.
      write(uid, 'doc-c', {...W3}); // el nuevo (el ultimo listener)
      entregarA(uid, idxViejo, 'doc-c', W3);
      await flush();
      abrir();
      await vaciar();
      const parejasNuevo = nuevo
        .getState()
        .conflicts.map(c => [c.localVersion.value, c.remoteVersion.value]);

      // Con el sello de W3 en el nuevo (el aviso no lo olvidaba), W3 se
      // tomaba por mia al llegar: la pantalla del arbol nuevo sin nada que
      // contestar, el telefono en lo resuelto y la nube en W3, en silencio.
      expect({
        subioW3, // CONTROL
        tras, // CONTROL: lo resuelto subio y la cadena seguia ocupada
        pantalla: parejasNuevo,
        local: fx.localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        subioW3: W3.value,
        tras: {pantalla: [], cola: 0, nube: resuelto, docX: null},
        pantalla: [[resuelto, W3.value]],
        local: resuelto,
        nube: W3.value,
      });
      viejo.stop();
      nuevo.stop();
    });
  }

  it('R9-194: L1 sube, L2 a 10 s queda en cola sin red, y un proceso nuevo arranca sin red: no aparece «L2 contra L1»', async () => {
    const uid = 'uid-194-proceso';
    const T = Date.now() - HOUR;
    const {engine, localStore, adapter} = await engineFor(uid, T);
    const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
    localStore.set('doc-n', L1);
    engine.queueWrite('test', 'doc-n', L1);
    await settle();
    await engine.__flushForTests();
    await settle();
    engine.__setOnlineForTests(false);
    const L2 = {value: 'L2: sigo tecleando', updatedAt: T + 130_000};
    localStore.set('doc-n', L2);
    engine.queueWrite('test', 'doc-n', L2);
    await settle();
    engine.stop();
    const entregas = mockDelivered.length;
    const otro = await procesoNuevo(uid, adapter);

    // Pre-fix: L1 se tomo sin conflicto (sin sello), y la entrada de L2 no
    // llevaba su reloj: la ventana de 30 s tomaba L1 (mia, en la nube) por
    // un cambio del otro telefono.
    expect({
      entregada: mockDelivered // CONTROL: el enganche entrega L1
        .slice(entregas)
        .map(d => `${d.id}/${d.type}/${d.via}`),
      conflictos: parejas(otro),
      local: localStore.get('doc-n')?.value,
    }).toEqual({
      entregada: ['doc-n/added/attach'],
      conflictos: [],
      local: L2.value,
    });
    otro.stop();
  });

  it('R9-194: el reloj de la ultima escritura que el servidor le tomo a Ana no pasa a la entrada nueva de Beto del mismo doc', async () => {
    const ana = 'uid-194-ana';
    const beto = 'uid-194-beto';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(ana, T);
    const K = {value: 'de ana', updatedAt: T + 60_000};
    localStore.set('doc-n', K);
    engine.queueWrite('test', 'doc-n', K);
    await settle();
    await engine.__flushForTests();
    await settle();
    engine.__setOnlineForTests(false);
    const K2 = {value: 'de ana otra vez', updatedAt: T + 70_000};
    localStore.set('doc-n', K2);
    engine.queueWrite('test', 'doc-n', K2);
    await settle();
    const entrada = (uid: string) =>
      engine.__getQueueForTests().find(q => q.uid === uid && q.id === 'doc-n')
        ?.own ?? null;
    const deAna = entrada(ana);
    engine.stop();
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', beto), String(T));
    await engine.start(beto);
    await settle();
    engine.__setOnlineForTests(false);
    const B = {value: 'de beto', updatedAt: T + 80_000};
    localStore.set('doc-n', B);
    engine.queueWrite('test', 'doc-n', B);
    await settle();

    expect({
      nubeAna: await nubeDe(ana, 'doc-n'), // CONTROL: K subio
      deAna, // CONTROL: la entrada siguiente de Ana lleva el reloj de K
      deBeto: entrada(beto),
    }).toEqual({
      nubeAna: 'de ana',
      deAna: [K.updatedAt],
      deBeto: null,
    });
    engine.stop();
  });

  // ---- R9-207 — el eco de una escritura mia procesado despues del ack de
  // la siguiente ----

  /** R9-207 — un telefono con la cadena de lotes de `test` ocupada: el lote
   *  de `docX` espera su getLocal hasta `soltar()`, y todo lote que llega
   *  despues espera detras (R9-175). Las subidas no esperan. */
  async function cadenaOcupada(uid: string, T: number) {
    const w = await engineFor(uid, T);
    let abrir!: () => void;
    const gate = new Promise<void>(r => (abrir = r));
    w.adapter.getLocal = async id => {
      if (id === 'docX') await gate;
      return w.localStore.get(id) ?? null;
    };
    write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
    await flush();
    const vistos = new Set<string>();
    w.engine.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    const soltar = async () => {
      abrir();
      await settle();
      await settle();
    };
    return {...w, vistos, soltar};
  }

  /** R9-207 — lo que subio de `docB`, en orden. */
  const subidasDe = (id: string) =>
    mockDocSets.filter(s => s.id === id).map(s => (s.data as Data).value);

  it.each<['nueva' | 'reemplaza']>([['nueva'], ['reemplaza']])(
    'R9-207: W1 y W2 suben con la cadena de lotes ocupada y el eco de W1 se procesa despues del ack de W2 (W2 %s): no aparece «w2 contra w1»',
    async variante => {
      const uid = `uid-207-${variante}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, vistos, soltar} = await cadenaOcupada(uid, T);
      // nueva: W2 es otra entrada, despues del ack de W1; reemplaza: el ack
      // de W1 espera, y W2 la reemplaza en la cola.
      let ack!: () => void;
      if (variante === 'reemplaza') {
        mockSetGate = (_p, id) =>
          id === 'docB' ? new Promise<void>(r => (ack = r)) : undefined;
      }
      const W1 = {value: 'w1', updatedAt: T + 100_000};
      localStore.set('docB', W1);
      engine.queueWrite('test', 'docB', W1);
      await settle();
      const antesDeW2 = engine.__getQueueForTests().length;
      const W2 = {value: 'w2', updatedAt: T + 106_000};
      localStore.set('docB', W2);
      engine.queueWrite('test', 'docB', W2);
      if (variante === 'reemplaza') {
        mockSetGate = null;
        ack();
      }
      await settle();
      await engine.__flushForTests();
      await settle();
      const cola = engine.__getQueueForTests().length;
      await soltar();

      // Pre-fix: con la cola ya vacia, nada recordaba el reloj de W1, y la
      // ventana de 30 s tomaba su eco por un cambio del otro telefono.
      expect({
        antesDeW2, // CONTROL: 0 = W1 ya confirmada; 1 = W1 en la cola
        subidas: subidasDe('docB'), // CONTROL: subieron las dos
        cola, // CONTROL: las dos confirmadas antes de soltar la cadena
        vistos: [...vistos],
        conflictos: parejas(engine),
        local: localStore.get('docB')?.value,
      }).toEqual({
        antesDeW2: variante === 'nueva' ? 0 : 1,
        subidas: ['w1', 'w2'],
        cola: 0,
        vistos: [],
        conflictos: [],
        local: 'w2',
      });
      engine.stop();
    },
  );

  it('R9-207: W1, W2 y W3 suben con la cadena de lotes ocupada: los ecos de W1 y W2 no aparecen contra W3', async () => {
    const uid = 'uid-207-tres';
    const T = Date.now() - HOUR;
    const {engine, localStore, vistos, soltar} = await cadenaOcupada(uid, T);
    for (const [value, dt] of [
      ['w1', 100_000],
      ['w2', 106_000],
      ['w3', 112_000],
    ] as const) {
      const W = {value, updatedAt: T + dt};
      localStore.set('docB', W);
      engine.queueWrite('test', 'docB', W);
      await settle();
      await engine.__flushForTests();
      await settle();
    }
    const cola = engine.__getQueueForTests().length;
    await soltar();

    // La entrada de W3 lleva solo el reloj de W2 (R9-194): el de W1 queda en
    // lo que el servidor ya tomo antes. Pre-fix: «w3 | w1», luego «w3 | w2».
    expect({
      subidas: subidasDe('docB'), // CONTROL
      cola, // CONTROL
      vistos: [...vistos],
      conflictos: parejas(engine),
      local: localStore.get('docB')?.value,
    }).toEqual({
      subidas: ['w1', 'w2', 'w3'],
      cola: 0,
      vistos: [],
      conflictos: [],
      local: 'w3',
    });
    engine.stop();
  });

  it('R9-207: tras reiniciar, el primer lote espera a otro doc y W2 sube despues de el (R9-198): la copia de W1 que trajo el enganche no aparece contra W2', async () => {
    const uid = 'uid-207-enganche';
    const T = Date.now() - HOUR;
    const {engine, localStore, adapter} = await engineFor(uid, T);
    write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
    await settle();
    // W1 sube y su ack no llega; W2 la reemplaza en la cola.
    let ack!: () => void;
    mockSetGate = (_p, id) =>
      id === 'docB' ? new Promise<void>(r => (ack = r)) : undefined;
    const W1 = {value: 'w1', updatedAt: T + 100_000};
    localStore.set('docB', W1);
    engine.queueWrite('test', 'docB', W1);
    await settle();
    const W2 = {value: 'w2', updatedAt: T + 106_000};
    localStore.set('docB', W2);
    engine.queueWrite('test', 'docB', W2);
    await settle();
    const own = engine.__getQueueForTests().map(q => q.own);
    // El proceso muere, y W1 llega a la nube.
    engine.stop();
    mockSetGate = null;
    ack();
    await settle();
    const nubeAlMorir = await nubeDe(uid, 'docB');
    // Proceso nuevo: su primer lote (docX y la copia de W1) espera el
    // getLocal de docX. R9-198 — W2 ya no sube mientras tanto: espera en la
    // cola a que ese lote se aplique (antes subia y salia de la cola, y la
    // copia de W1 era «mia» solo por `ownArrived`; esa carrera, en el
    // arranque, ya no existe: la vigila la prueba de la cadena ocupada).
    let abrir!: () => void;
    const gate = new Promise<void>(r => (abrir = r));
    adapter.getLocal = async id => {
      if (id === 'docX') await gate;
      return localStore.get(id) ?? null;
    };
    const otro = await procesoNuevo(uid, adapter);
    const vistos = new Set<string>();
    otro.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    otro.__setOnlineForTests(true);
    await otro.__flushForTests();
    await settle();
    const cola = otro.__getQueueForTests().length;
    abrir();
    await settle();
    await settle();

    // La entrada de W2 lleva el reloj de W1 (R9-189). Pre-fix: «w2 | w1».
    expect({
      own, // CONTROL
      nubeAlMorir, // CONTROL
      cola, // CONTROL: W2 sigue en la cola hasta que el lote se aplica
      vistos: [...vistos],
      conflictos: parejas(otro),
      local: localStore.get('docB')?.value,
      nube: await nubeDe(uid, 'docB'),
    }).toEqual({
      own: [[W1.updatedAt]],
      nubeAlMorir: 'w1',
      cola: 1,
      vistos: [],
      conflictos: [],
      local: 'w2',
      nube: 'w2',
    });
    otro.stop();
  });

  it('R9-207: la escritura del otro llega antes que mis ecos, con la cadena de lotes ocupada: el eco de W1, 40 s anterior a W2, no la reemplaza como «su version»', async () => {
    const uid = 'uid-207-suya';
    const T = Date.now() - HOUR;
    const {engine, localStore, vistos, soltar} = await cadenaOcupada(uid, T);
    // Su lote espera la cadena, delante de los ecos de W1 y W2.
    write(uid, 'docB', {value: 'r', updatedAt: T + 135_000});
    await flush();
    for (const [value, dt] of [
      ['w1', 100_000],
      ['w2', 140_000],
    ] as const) {
      const W = {value, updatedAt: T + dt};
      localStore.set('docB', W);
      engine.queueWrite('test', 'docB', W);
      await settle();
      await engine.__flushForTests();
      await settle();
    }
    await soltar();

    // R abre el conflicto contra W2. El eco de W1 llega a la rama del
    // conflicto pendiente, a 40 s de W2 (fuera de la ventana de 30 s).
    // Pre-fix: lo tomaba por «su version», en lugar de R: «w2 | w1».
    expect({
      subidas: subidasDe('docB'), // CONTROL
      vistos: [...vistos],
      conflictos: parejas(engine),
    }).toEqual({
      subidas: ['w1', 'w2'],
      vistos: ['w2|r'],
      conflictos: [['w2', 'r']],
    });
    engine.stop();
  });

  it('R9-222: W1 y W2 suben con la cadena de lotes ocupada, y la escritura del otro llega despues de mis ecos: el eco de W1 se procesa despues y sigue siendo mio', async () => {
    const uid = 'uid-222-cadena';
    const T = Date.now() - HOUR;
    const {engine, localStore, vistos, soltar} = await cadenaOcupada(uid, T);
    for (const [value, dt] of [
      ['w1', 100_000],
      ['w2', 106_000],
    ] as const) {
      const W = {value, updatedAt: T + dt};
      localStore.set('docB', W);
      engine.queueWrite('test', 'docB', W);
      await settle();
      await engine.__flushForTests();
      await settle();
    }
    // Su lote espera la cadena, detras de los ecos de W1 y W2: al llegar,
    // la nube ya paso de mis escrituras.
    write(uid, 'docB', {value: 'r', updatedAt: T + 150_000});
    await flush();
    await soltar();

    // Sin el veredicto de la llegada: la copia del otro, llegada antes de
    // procesar los ecos, ya habia retirado el reloj de W1, y su eco, a 6 s
    // de W2, daba «w2 contra w1».
    expect({
      subidas: subidasDe('docB'), // CONTROL
      vistos: [...vistos],
      conflictos: parejas(engine),
      local: localStore.get('docB')?.value,
    }).toEqual({
      subidas: ['w1', 'w2'],
      vistos: [],
      conflictos: [],
      local: 'r',
    });
    engine.stop();
  });

  it('R9-192: con una edicion mia en cola, el respaldo del otro pasa a ser «su version» del conflicto, y keepTheirs deja local y nube en ese respaldo', async () => {
    const uid = 'uid-192-cola';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const editada = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', editada as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', editada);
    await settle();
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    mockSetShouldFail = false;
    const cola = engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    const suya = suyaDe(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix: la guarda no refrescaba el conflicto: seguia mostrando «lo
    // suyo», que la nube ya no tenia, y keepTheirs lo subia encima del
    // respaldo del otro.
    expect({
      removed: removedDelivered(uid), // CONTROL
      cola, // CONTROL: la edicion sigue en cola
      suya,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      removed: ['doc-c'],
      cola: [['doc-c', 1]],
      suya: ['su respaldo viejo'],
      local: 'su respaldo viejo',
      nube: 'su respaldo viejo',
    });
    engine.stop();
  });

  it('R9-192: si el respaldo que encuentra la guarda coincide con mi version de cuando se detecto el conflicto, el conflicto conserva el campo en disputa', async () => {
    const uid = 'uid-192-igual';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const editada = {value: 'lo mio editado', updatedAt: T + 120_000};
    localStore.set('doc-c', editada as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', editada);
    await settle();
    // El otro restaura un respaldo que trae MI version de entonces.
    write(uid, 'doc-c', {value: 'lo mio', updatedAt: T - DAY});
    await settle();
    mockSetShouldFail = false;

    // Comparada con la foto local del conflicto, esa copia no difiere en nada:
    // sin conservar los campos de antes, `differingFields` quedaba vacio (la
    // pantalla de conflictos muestra y mezcla solo esos campos: leido en
    // `app/(tabs)/conflicts.tsx`, no medido aqui).
    expect({
      removed: removedDelivered(uid), // CONTROL
      cola: engine.__getQueueForTests().map(q => [q.id, q.attempts]), // CONTROL
      conflictos: engine
        .__getConflictsForTests()
        .map(c => [c.remoteVersion.value, [...c.differingFields]]),
    }).toEqual({
      removed: ['doc-c'],
      cola: [['doc-c', 1]],
      conflictos: [['lo mio', ['value']]],
    });
    engine.stop();
  });

  it('R9-192: sin escrituras mias, el respaldo del otro leido tras el `removed` pasa a ser «su version», y keepTheirs no deja local y nube distintos', async () => {
    const uid = 'uid-192-leida';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    const suya = suyaDe(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: la rama `pending` tomaba la copia leida por un eco propio (mas
    // vieja que lo local): el conflicto seguia en «lo suyo», keepTheirs lo
    // aplicaba sin subir, y la nube se quedaba en el respaldo, bajo el piso.
    expect({
      removed: removedDelivered(uid), // CONTROL
      suya,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
      conflictos: engine.__getConflictsForTests().length,
    }).toEqual({
      removed: ['doc-c'],
      suya: ['su respaldo viejo'],
      local: 'su respaldo viejo',
      nube: 'su respaldo viejo',
      conflictos: 0,
    });
    engine.stop();
  });

  it('R9-192: la relectura del enganche lee Z; detras llega Y (entra) y el `removed` real de Z: el conflicto termina en Z, no en Y', async () => {
    const uid = 'uid-192-relectura';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    mockGetShouldFail = true;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    mockGetShouldFail = false;
    const releer = await rereadOf(uid);
    engine.stop();
    const hilo = holdRead('doc-c');
    await engine.start(uid);
    await settle();
    write(uid, 'doc-c', {value: 'Y nuevo', updatedAt: T + 400_000});
    await settle();
    write(uid, 'doc-c', {value: 'Z viejo', updatedAt: T - 3 * DAY});
    await settle();
    hilo.releaseRead();
    mockGetGate = null;
    await settle();
    const suya = suyaDe(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();

    // Pre-fix: la entrega de Y (mas nueva que lo local) quedaba como «su
    // version», y la lectura de Z (mas vieja) se descartaba: keepTheirs dejaba
    // Y en local con la nube en Z.
    expect({
      releer, // CONTROL: el enganche tenia que releer
      removed: removedDelivered(uid), // CONTROL: el de X y el REAL de Z
      suya,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      releer: ['doc-c'],
      removed: ['doc-c', 'doc-c'],
      suya: ['Z viejo'],
      local: 'Z viejo',
      nube: 'Z viejo',
    });
    engine.stop();
  });

  it('R9-186: la lectura vence el plazo: la marca queda y el proceso siguiente lo lee', async () => {
    const uid = 'uid-186-plazo';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, adapter} = await conflictFor(uid, T, L, R);
    engine.__setLookupTimeoutForTests(30);
    mockGetGate = (_p, id) =>
      id === 'doc-c' ? new Promise<void>(() => {}) : undefined;
    write(uid, 'doc-c', {value: 'su respaldo viejo', updatedAt: T - DAY});
    await settle();
    await new Promise(r => setTimeout(r, 80));
    await settle();
    const trasPlazo = {
      marca: await persisted(uid),
      releer: await rereadOf(uid),
    };
    engine.stop();
    // Otro proceso: la lectura colgada ya no ocupa el unico hilo de RNFirebase
    // (R9-177), que un stop() no libera.
    mockGetGate = null;
    mockExecutorTail = Promise.resolve();
    const otro = new SyncEngine();
    otro.register(adapter);
    await otro.start(uid);
    await settle();

    expect({
      removed: removedDelivered(uid), // CONTROL
      trasPlazo,
      conflictos: otro
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
    }).toEqual({
      removed: ['doc-c'],
      trasPlazo: {
        marca: {unsettled: {'doc-c': T + 65_000}, conflicted: ['doc-c']},
        releer: ['doc-c'],
      },
      conflictos: [['lo mio', 'su respaldo viejo']],
    });
    otro.stop();
  });

  // ---- R9-193 — «¿esta copia es mia?»: los sellos propios ----

  /** R9-193 — la lista de conflictos, como [lo mio, lo suyo]. */
  const parejas = (engine: SyncEngine) =>
    engine
      .__getConflictsForTests()
      .map(c => [c.localVersion.value, c.remoteVersion.value]);

  /** R9-193 — el proceso muere: desde `morir()`, ninguna escritura de
   *  AsyncStorage llega a disco (en el mock, `setItem` y `removeItem` pasan
   *  por `multiSet` y `multiRemove`); `morirTras(f)` muere justo despues de
   *  la primera escritura que cumple `f`. `revivir()` en un `finally`. */
  function caida() {
    type Pairs = Array<[string, string]>;
    const store = AsyncStorage as unknown as {
      multiSet: jest.Mock;
      multiRemove: jest.Mock;
    };
    const realSet = store.multiSet.getMockImplementation()!;
    const realRemove = store.multiRemove.getMockImplementation()!;
    let dead = false;
    let after: ((pairs: Pairs) => boolean) | null = null;
    store.multiSet.mockImplementation((pairs: Pairs, cb?: unknown) => {
      if (dead) return Promise.resolve(null);
      const r = realSet(pairs, cb);
      if (after?.(pairs)) {
        dead = true;
        after = null;
      }
      return r;
    });
    store.multiRemove.mockImplementation((keys: string[], cb?: unknown) =>
      dead ? Promise.resolve(null) : realRemove(keys, cb),
    );
    return {
      morir: () => {
        dead = true;
      },
      morirTras: (f: (pairs: Pairs) => boolean) => {
        after = f;
      },
      murio: () => dead,
      revivir: () => {
        store.multiSet.mockImplementation(realSet);
        store.multiRemove.mockImplementation(realRemove);
        dead = false;
        after = null;
      },
    };
  }

  /** R9-193 — el reloj de un payload, relativo a T. */
  const updatedAtRel = (data: object, T: number) =>
    ((data as Data).updatedAt as number) - T;

  /** R9-193 — la cola de una escritura de AsyncStorage, si la trae. */
  const colaEn = (pairs: Array<[string, string]>) => {
    const raw = pairs.find(([k]) => k === '@sync_queue_v1')?.[1];
    return raw === undefined
      ? undefined
      : (JSON.parse(raw) as Array<{id: string; data: Data}>);
  };

  /** R9-193 — un proceso nuevo (la memoria del anterior se perdio), sin red. */
  async function procesoNuevo(uid: string, adapter: SyncAdapter<TestEntity>) {
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    const otro = new SyncEngine();
    otro.register(adapter);
    await otro.start(uid);
    await settle();
    return otro;
  }

  it('R9-193: el otro telefono, con el reloj atrasado, escribe con la app cerrada: su copia, mas vieja que lo mio y fuera de la ventana, vuelve a mostrar el conflicto tras reiniciar', async () => {
    const uid = 'uid-193-cerrada';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    engine.stop();
    // Con la app cerrada, el otro escribe R2 con el reloj 2 min atrasado: mas
    // vieja que L, fuera de la ventana de 30 s y por encima del piso.
    const R2 = {
      value: 'R2: su reloj atrasado',
      updatedAt: L.updatedAt - 120_000,
    };
    write(uid, 'doc-c', R2);
    const entregasAntes = mockDelivered.length;
    await engine.start(uid);
    await settle();

    // Pre-fix: la rama del conflicto retenido la tomaba por una escritura mia
    // anterior; el LWW se quedaba con L, `settle` borraba la marca, y el
    // conflicto desaparecia sin que el usuario eligiera, con la nube en R2 y
    // este telefono en L.
    expect({
      entregada: mockDelivered // CONTROL: el enganche entrega R2
        .slice(entregasAntes)
        .map(d => `${d.id}/${d.type}/${d.via}`),
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
      marca: await persisted(uid),
    }).toEqual({
      entregada: ['doc-c/added/attach'],
      conflictos: [['lo mio', R2.value]],
      local: 'lo mio',
      nube: R2.value,
      marca: {unsettled: {'doc-c': R2.updatedAt}, conflicted: ['doc-c']},
    });
    engine.stop();
  });

  it('R9-181/R9-206: el eco de mi edicion no sube la marca: tras reiniciar, una escritura atrasada del otro, mas vieja que mi edicion y por encima de «lo suyo», vuelve a mostrar el conflicto', async () => {
    const uid = 'uid-206-piso';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // Sigo escribiendo: W sube y su eco llega con el conflicto en memoria.
    const W = {value: 'W: sigo escribiendo', updatedAt: T + 20 * 60_000};
    localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    // Otro doc lleva el cursor mas alla de W.
    write(uid, 'doc-z', {value: 'z', updatedAt: T + 25 * 60_000});
    await settle();
    const marca = await persisted(uid);
    engine.stop();
    // Con la app cerrada, el otro escribe R2 con el reloj atrasado: mas vieja
    // que W (y a mas de 5 min: el margen del piso), mas nueva que R.
    const R2 = {value: 'R2: su reloj atrasado', updatedAt: T + 10 * 60_000};
    write(uid, 'doc-c', R2);
    const entregasAntes = mockDelivered.length;
    await engine.start(uid);
    await settle();

    // Sin la guarda, el eco de W subia la marca a W: el piso del enganche
    // quedaba por encima de R2, que no se entregaba, y el conflicto se perdia
    // en silencio con la nube en R2 y este telefono en W. Hasta R9-206 lo
    // tapaba otra cosa: con la marca en W, su re-entrega daba «W contra W».
    expect({
      marca: marca.unsettled['doc-c'] - T, // CONTROL: la marca sigue en R
      entregada: mockDelivered
        .slice(entregasAntes)
        .filter(d => d.id === 'doc-c')
        .map(d => `${d.type}/${d.via}`),
      conflictos: parejas(engine),
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      marca: 65_000,
      entregada: ['added/attach'],
      conflictos: [[W.value, R2.value]],
      nube: R2.value,
    });
    engine.stop();
  });

  it('R9-193: sigo escribiendo y el otro, con el reloj 2 min atrasado, escribe casi a la vez: su copia mas vieja que la mia pasa a ser «su version» al llegar, y el conflicto sigue tras reiniciar', async () => {
    // El otro telefono va 2 min atrasado: R, escrita a las T+185 reales, lleva
    // T+65; el usuario sigue escribiendo aqui (L1, a las T+190), y el otro
    // escribe R2 a las T+190 reales, sellada T+70.
    const uid = 'uid-193-sigo';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const L1 = {value: 'L1: sigo escribiendo', updatedAt: T + 190_000};
    localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L1);
    await settle();
    await engine.__flushForTests();
    await settle();
    const subioL1 = mockDocSets.some(
      s =>
        s.path === `users/${uid}/test` &&
        s.id === 'doc-c' &&
        (s.data as Data).value === L1.value,
    );
    // El dano es pasajero hasta el reinicio: se anota cada lista publicada.
    const vistos: unknown[][] = [];
    engine.subscribe(st =>
      vistos.push(st.conflicts.map(c => c.remoteVersion.value)),
    );
    const R2 = {value: 'R2: su reloj atrasado', updatedAt: T + 70_000};
    write(uid, 'doc-c', R2);
    await settle();
    const alLlegar = engine
      .__getConflictsForTests()
      .map(c => c.remoteVersion.value);
    engine.stop();
    await engine.start(uid);
    await settle();

    // Pre-fix: con el conflicto en memoria, R2 (mas vieja que L1) se tomaba
    // por el eco de una escritura mia: «su version» seguia en R, que ya no
    // esta en la nube. Tras reiniciar, la rama retenida hacia lo mismo, y el
    // conflicto desaparecia con la nube en R2 y este telefono en L1.
    expect({
      subioL1, // CONTROL
      alLlegar,
      publicoR2: vistos.some(v => v.includes(R2.value)),
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
      marca: await persisted(uid),
    }).toEqual({
      subioL1: true,
      alLlegar: [R2.value],
      publicoR2: true,
      conflictos: [[L1.value, R2.value]],
      local: L1.value,
      marca: {unsettled: {'doc-c': R2.updatedAt}, conflicted: ['doc-c']},
    });
    engine.stop();
  });

  it('R9-193: con el conflicto en memoria, «quedarme con lo suyo» aplica la copia atrasada del otro que esta en la nube, no la foto R: la nube y el telefono quedan iguales', async () => {
    const uid = 'uid-193-suyo';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const R2 = {
      value: 'R2: su reloj atrasado',
      updatedAt: L.updatedAt - 120_000,
    };
    write(uid, 'doc-c', R2);
    await settle();
    const suVersion = suyaDe(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix: «su version» era R; keepTheirs aplicaba R y no subia nada (la
    // nube «ya lo tiene»): este telefono en R y la nube en R2, para siempre,
    // sin conflicto ni marca.
    expect({
      suVersion,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
      subidas: mockDocSets.filter(s => s.id === 'doc-c').length,
    }).toEqual({
      suVersion: [R2.value],
      local: R2.value,
      nube: R2.value,
      subidas: 0,
    });
    engine.stop();
  });

  it('R9-193 (control): una escritura mia encolada ANTES del conflicto, que sube despues, no pasa a ser «su version» tras reiniciar', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Con los sellos vigila
    // que el servidor, al tomarla con el conflicto ya abierto, la deje anotada.
    const uid = 'uid-193-antes';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    // L se escribe sin red: queda en la cola.
    engine.__setOnlineForTests(false);
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    localStore.set('doc-c', L);
    engine.queueWrite('test', 'doc-c', L);
    await settle();
    // El stream reconecta antes que NetInfo: llega R y hay conflicto.
    write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
    await settle();
    const conflicto = engine.__getConflictsForTests().map(c => c.docId);
    // Vuelve la red: L sube y pisa a R en la nube.
    engine.__setOnlineForTests(true);
    await settle();
    await engine.__flushForTests();
    await settle();
    // L1 se escribe sin red, y la app se cierra antes de subirla.
    engine.__setOnlineForTests(false);
    const L1 = {value: 'L1: sin subir', updatedAt: T + 120_000};
    localStore.set('doc-c', L1);
    engine.queueWrite('test', 'doc-c', L1);
    await settle();
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    engine.stop();
    await engine.start(uid);
    await settle();

    expect({
      conflicto, // CONTROL
      nube: await nubeDe(uid, 'doc-c'), // CONTROL: una copia mia, mas vieja
      cola: engine.__getQueueForTests().map(q => q.id), // CONTROL
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      conflicto: ['doc-c'],
      nube: 'lo mio',
      cola: ['doc-c'],
      conflictos: [],
      local: 'L1: sin subir',
    });
    engine.stop();
  });

  it('R9-193: el proceso muere justo despues de guardar la cola sin mi escritura ya subida, y lo que escribi despues no llego a la cola: tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Vigila que los sellos
    // no abran este fantasma: la tabla va en la MISMA escritura que la cola.
    const uid = 'uid-193-caida';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    const disco = caida();
    let otro: SyncEngine | null = null;
    try {
      const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
      // Muere justo despues de la escritura de la cola que ya no tiene L1 (la
      // del final del flush, tras el ack).
      disco.morirTras(pairs => {
        const cola = colaEn(pairs);
        return (
          cola !== undefined &&
          !cola.some(q => q.data.updatedAt === L1.updatedAt)
        );
      });
      localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L1);
      await settle();
      await engine.__flushForTests();
      await settle();
      const murioTrasSubir = disco.murio();
      // L2 llega a la base local; su cola, no.
      engine.__setOnlineForTests(false);
      const L2 = {value: 'L2: sigo tecleando', updatedAt: T + 200_000};
      localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L2);
      await settle();
      disco.morir();
      engine.stop();
      await settle();
      disco.revivir();
      otro = await procesoNuevo(uid, adapter);

      // Sin el sello de L1 en disco, la rama retenida tomaba L1 (mia, en la
      // nube) por una copia del otro: «L2 contra L1», y «quedarme con lo
      // suyo» dejaba L1 en local.
      expect({
        murioTrasSubir, // CONTROL: murio tras guardar la cola sin L1
        nube: await nubeDe(uid, 'doc-c'), // CONTROL
        cola: otro.__getQueueForTests().map(q => q.id), // CONTROL
        conflictos: parejas(otro),
        local: localStore.get('doc-c')?.value,
      }).toEqual({
        murioTrasSubir: true,
        nube: L1.value,
        cola: [],
        conflictos: [],
        local: L2.value,
      });
    } finally {
      disco.revivir();
      otro?.stop();
    }
  });

  it('R9-193: con el conflicto en memoria, el eco de una escritura mia que otra edicion reemplazo en la cola mientras subia no pasa a ser «su version»', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Vigila que los sellos
    // no abran este fantasma: la entrada nueva lleva el reloj de la que
    // reemplazo.
    const uid = 'uid-193-reemplazo';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // El ack de L1 espera: su eco llega antes, con L2 ya en local.
    let ack!: () => void;
    mockSetGate = (_p, id) =>
      id === 'doc-c' ? new Promise<void>(r => (ack = r)) : undefined;
    const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
    localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L1);
    // En el mismo instante, otra edicion reemplaza a L1 en la cola.
    const L2 = {value: 'L2: sigo tecleando', updatedAt: T + 125_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L2);
    await settle();
    const ecoL1 = mockDelivered.some(d => d.id === 'doc-c' && d.via === 'echo');
    const trasEco = suyaDe(engine);
    mockSetGate = null;
    ack();
    await settle();

    // Sin el reloj de L1 en la entrada que la reemplazo, L1 (mia, mas vieja
    // que lo local) pasaba a ser «su version».
    expect({
      ecoL1, // CONTROL: el eco de L1 llego
      trasEco,
      alFinal: suyaDe(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      ecoL1: true,
      trasEco: ['lo suyo'],
      alFinal: ['lo suyo'],
      local: L2.value,
    });
    engine.stop();
  });

  it('R9-193: tras «quedarme con lo suyo», los sellos del conflicto se van con el: en un conflicto nuevo del mismo doc, una copia del otro con el reloj de una escritura mia de entonces es «su version»', async () => {
    // El otro telefono restaura un respaldo suyo que traia MI copia W de
    // entonces, con su reloj: es una escritura suya (reescribe la nube).
    const uid = 'uid-193-olvido';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // Durante el conflicto escribo W, y sube.
    const W = {value: 'W: mi copia de entonces', updatedAt: T + 62_000};
    localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    await engine.__flushForTests();
    await settle();
    // El otro escribe despues (R2), y elijo lo suyo: la nube ya lo tiene.
    write(uid, 'doc-c', {value: 'R2', updatedAt: T + 66_000});
    await settle();
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    const trasElegir = {
      local: localStore.get('doc-c')?.value,
      subidas: mockDocSets.filter(s => s.id === 'doc-c').length,
    };
    // Conflicto nuevo. R9-663 — lo local (R2) es del otro: otra escritura
    // suya a 14 s ya no es conflicto. Sigo escribiendo (L3, sube), y el otro
    // escribe R3 a 5 s de L3.
    const L3 = {value: 'L3', updatedAt: T + 75_000};
    localStore.set('doc-c', L3 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L3);
    await settle();
    await engine.__flushForTests();
    await settle();
    write(uid, 'doc-c', {value: 'R3', updatedAt: T + 80_000});
    await settle();
    const conflicto2 = suyaDe(engine);
    // El otro restaura su respaldo: la nube pasa a tener W.
    write(uid, 'doc-c', W);
    await settle();

    // Con los sellos del conflicto anterior, W se tomaba por mia: «su
    // version» seguia en R3, que la nube ya no tiene.
    expect({
      trasElegir, // CONTROL: keepTheirs no subio nada (solo W)
      conflicto2, // CONTROL
      suVersion: suyaDe(engine),
      nube: await nubeDe(uid, 'doc-c'), // CONTROL
    }).toEqual({
      trasElegir: {local: 'R2', subidas: 1},
      conflicto2: ['R3'],
      suVersion: [W.value],
      nube: W.value,
    });
    engine.stop();
  });

  it('R9-193: un conflicto que se disuelve suelta sus sellos: en un conflicto nuevo del mismo doc, una copia del otro con el reloj de una escritura mia de entonces es «su version»', async () => {
    const uid = 'uid-193-disuelto';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const W = {value: 'W: mi copia de entonces', updatedAt: T + 62_000};
    localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    await engine.__flushForTests();
    await settle();
    // El otro escribe lo mismo que tengo: el conflicto se disuelve (R9-160).
    write(uid, 'doc-c', {value: W.value, updatedAt: T + 70_000});
    await settle();
    const disuelto = suyaDe(engine);
    // Sigo escribiendo (L3, ya sin conflicto), y el otro escribe R3 a 5 s.
    const L3 = {value: 'L3', updatedAt: T + 75_000};
    localStore.set('doc-c', L3 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L3);
    await settle();
    await engine.__flushForTests();
    await settle();
    write(uid, 'doc-c', {value: 'R3', updatedAt: T + 80_000});
    await settle();
    const conflicto2 = suyaDe(engine);
    // El otro restaura su respaldo, que trae mi W.
    write(uid, 'doc-c', W);
    await settle();

    // Con los sellos del conflicto disuelto, W se tomaba por mia: «su
    // version» seguia en R3, que la nube ya no tiene.
    expect({
      disuelto, // CONTROL
      conflicto2, // CONTROL
      suVersion: suyaDe(engine),
    }).toEqual({
      disuelto: [],
      conflicto2: ['R3'],
      suVersion: [W.value],
    });
    engine.stop();
  });

  it('R9-193: la sesion termina mientras el flush sube otra escritura: el sello de la mia ya tomada llega a disco, y al volver no aparece «lo mio contra lo mio»', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Vigila que `stop()`
    // escriba los sellos pendientes.
    const uid = 'uid-193-stop';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // Dos escrituras sin red: L1 en el doc del conflicto, y otra en doc-x.
    engine.__setOnlineForTests(false);
    const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
    localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L1);
    localStore.set('doc-x', {value: 'x', updatedAt: T + 121_000});
    engine.queueWrite('test', 'doc-x', {value: 'x', updatedAt: T + 121_000});
    await settle();
    // Vuelve la red: L1 sube, y la subida de doc-x se queda esperando.
    let ackX!: () => void;
    mockSetGate = (_p, id) =>
      id === 'doc-x' ? new Promise<void>(r => (ackX = r)) : undefined;
    engine.__setOnlineForTests(true);
    await settle();
    const subioL1 = mockDocSets.some(
      s => s.id === 'doc-c' && (s.data as Data).value === L1.value,
    );
    // La sesion termina (cerrar sesion); despues vuelve el ack de doc-x, y el
    // flush viejo guarda la cola sin L1.
    engine.stop();
    mockSetGate = null;
    ackX();
    await settle();
    const colaEnDisco = (
      JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ) as Array<{id: string}>
    ).map(q => q.id);
    // Sin sesion, una edicion solo en local, fuera de la cola: el caso sin
    // dueno de R9-38 (un proceso nuevo sin marcador; aqui, en el mismo). Con
    // L2 en cola, como la encola la app con el dueno conocido, la pieza A de
    // stop() sigue mostrando «lo mio contra lo mio» y la B no: la entrada
    // lleva el sello (R9-217, R9-226). Fuera de la cola caen las dos (R9-272).
    const L2 = {value: 'L2: sin sesion', updatedAt: T + 200_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    await engine.start(uid);
    await settle();

    // Sin guardar los sellos al terminar la sesion, el de L1 no llegaba a
    // disco, la cola ya no lo tenia, y el enganche siguiente carga la tabla de
    // disco: L1 (mia, en la nube) volvia como «su version» contra L2.
    expect({
      subioL1, // CONTROL
      colaEnDisco, // CONTROL: el flush viejo guardo la cola sin L1
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      subioL1: true,
      colaEnDisco: [],
      conflictos: [],
      local: L2.value,
    });
    engine.stop();
  });

  it('R9-193: la subida de una edicion del doc en conflicto vuelve despues de cerrar sesion: su sello llega a disco, y al volver no aparece «lo mio contra lo mio»', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Vigila que `stop()`
    // anote la escritura que se esta subiendo: su ack ya no la anota.
    const uid = 'uid-193-ack-tardio';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    // L1 sale hacia la nube; su ack espera.
    let ack!: () => void;
    mockSetGate = (_p, id) =>
      id === 'doc-c' ? new Promise<void>(r => (ack = r)) : undefined;
    const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
    localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L1);
    await settle();
    // Cierra sesion; despues vuelve el ack, y la entrada sale de la cola.
    engine.stop();
    mockSetGate = null;
    ack();
    await settle();
    const colaEnDisco = (
      JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ) as Array<{id: string}>
    ).map(q => q.id);
    // Sin sesion, una edicion solo en local, fuera de la cola: el caso sin
    // dueno de R9-38 (un proceso nuevo sin marcador; aqui, en el mismo). Con
    // L2 en cola, como la encola la app con el dueno conocido, la pieza A de
    // stop() sigue mostrando «lo mio contra lo mio» y la B no: la entrada
    // lleva el sello (R9-217, R9-226). Fuera de la cola caen las dos (R9-272).
    const L2 = {value: 'L2: sin sesion', updatedAt: T + 200_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    await engine.start(uid);
    await settle();

    // Sin anotarla al cerrar sesion, el sello de L1 no llegaba a ninguna
    // parte: L1 (mia, en la nube) volvia como «su version» contra L2.
    expect({
      nube: await nubeDe(uid, 'doc-c'), // CONTROL: L1 llego a la nube
      colaEnDisco, // CONTROL: y salio de la cola
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      nube: L1.value,
      colaEnDisco: [],
      conflictos: [],
      local: L2.value,
    });
    engine.stop();
  });

  it('R9-193: los sellos de Ana no hacen «mia» para Beto una copia de su otro telefono con el mismo reloj', async () => {
    // El mismo milisegundo en las dos cuentas es a proposito.
    const ana = 'uid-193-ana';
    const beto = 'uid-193-beto';
    const T = Date.now() - HOUR;
    // Mas viejo que lo local de Beto (L): solo un sello propio lo haria suyo.
    const K = T + 58_000;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    // Beto: conflicto L/R en doc-c, retenido; cierra sesion.
    const {engine, localStore} = await conflictFor(beto, T, L, R);
    engine.stop();
    // Ana, en el mismo telefono: conflicto en doc-c, y escribe K, que sube.
    await AsyncStorage.setItem(`@sync_first_push_done:${ana}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', ana), String(T));
    localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    await engine.start(ana);
    await settle();
    write(ana, 'doc-c', R);
    await settle();
    const conflictoAna = suyaDe(engine);
    const deAna = {value: 'de ana', updatedAt: K};
    localStore.set('doc-c', deAna as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', deAna);
    await settle();
    await engine.__flushForTests();
    await settle();
    // En disco hay una tabla de sellos con K (sea cual sea su clave).
    const tablas = await Promise.all(
      (await AsyncStorage.getAllKeys())
        .filter(k => k.startsWith('@sync_own_'))
        .map(k => AsyncStorage.getItem(k)),
    );
    const selloK = tablas.some(t => (t ?? '').includes(String(K)));
    engine.stop();
    // Beto vuelve: su conflicto retenido se vuelve a mostrar al enganchar.
    localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    await engine.start(beto);
    await settle();
    const conflictoBeto = suyaDe(engine);
    // El otro telefono de Beto escribe con el reloj K.
    write(beto, 'doc-c', {value: 'de beto', updatedAt: K});
    await settle();

    expect({
      conflictoAna, // CONTROL
      selloK, // CONTROL: el sello de Ana llego a disco
      conflictoBeto, // CONTROL
      suVersion: suyaDe(engine),
    }).toEqual({
      conflictoAna: ['lo suyo'],
      selloK: true,
      conflictoBeto: ['lo suyo'],
      suVersion: ['de beto'],
    });
    engine.stop();
  });

  it('R9-193: la entrada de la cola lleva a lo sumo 16 relojes de las que reemplazo, los mas nuevos y sin repetir', async () => {
    // Vigila el tamano de la cola, no una consecuencia para el usuario.
    const uid = 'uid-193-tope';
    const T = Date.now() - HOUR;
    const {engine} = await engineFor(uid, T);
    engine.__setOnlineForTests(false);
    // 20 ediciones sin red; la 10 se reescribe con el mismo reloj.
    for (let i = 1; i <= 20; i++) {
      engine.queueWrite('test', 'doc-t', {value: `v${i}`, updatedAt: T + i});
      if (i === 10) {
        engine.queueWrite('test', 'doc-t', {value: 'v10b', updatedAt: T + i});
      }
    }
    await settle();
    const [entrada] = engine.__getQueueForTests();

    expect({
      reloj: updatedAtRel(entrada.data, T),
      own: (entrada.own ?? []).map(s => s - T),
    }).toEqual({
      reloj: 20,
      own: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    });
    engine.stop();
  });

  it('R9-193: al enganchar, la tabla de sellos se queda solo con los conflictos retenidos: los de un doc que ya no lo esta se sueltan de disco', async () => {
    // Vigila el tamano de la tabla, no una consecuencia para el usuario.
    const uid = 'uid-193-poda';
    const T = Date.now() - HOUR;
    await AsyncStorage.setItem(
      `@sync_own_test:${uid}`,
      JSON.stringify({'doc-viejo': [T - 5_000], 'doc-c': [T + 62_000]}),
    );
    await AsyncStorage.setItem(
      unsettledStorageKey('test', uid),
      JSON.stringify({'doc-c': T + 65_000}),
    );
    await AsyncStorage.setItem(
      `@sync_conflicted_test:${uid}`,
      JSON.stringify(['doc-c']),
    );
    // R9-164 — doc-c no tiene copia en la nube: el enganche lo lee porque el
    // servidor no dijo nada de el. Encontrado ausente, se suelta con sus
    // sellos; la lectura fallida lo deja retenido, que es lo que esta prueba
    // necesita (entregado, la copia del otro retira el sello: R9-238).
    mockGetShouldFail = true;
    const {engine, localStore} = await engineFor(uid, T);
    // Cualquier escritura de la cola guarda la tabla que cambio.
    localStore.set('doc-z', {value: 'z', updatedAt: T + 300_000});
    engine.queueWrite('test', 'doc-z', {value: 'z', updatedAt: T + 300_000});
    await settle();

    expect(
      JSON.parse((await AsyncStorage.getItem(`@sync_own_test:${uid}`))!),
    ).toEqual({'doc-c': [T + 62_000]});
    engine.stop();
  });

  it('R9-193: un suscriptor que encola otra escritura al ver el ack no guarda la cola sin el sello de la mia', async () => {
    // Pasa sin R9-193 (toda copia mas vieja era mia). Vigila que el sello se
    // anote antes de avisar el estado; lo que mide es el fantasma tras morir
    // el proceso justo despues de esa escritura de la cola.
    const uid = 'uid-193-orden';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    const disco = caida();
    let otro: SyncEngine | null = null;
    try {
      const L1 = {value: 'L1: tecleo', updatedAt: T + 120_000};
      // Al ver la cola vacia tras el ack de L1, el suscriptor escribe doc-o.
      let encolo = false;
      engine.subscribe(st => {
        if (!encolo && st.pendingWrites === 0 && st.lastSyncedAt !== null) {
          const q = engine.__getQueueForTests();
          if (q.length === 0 && mockDocSets.some(s => s.id === 'doc-c')) {
            encolo = true;
            engine.queueWrite('test', 'doc-o', {value: 'o'});
          }
        }
      });
      // Muere justo despues de la primera escritura de la cola sin L1: la del
      // suscriptor.
      disco.morirTras(pairs => {
        const cola = colaEn(pairs);
        return (
          cola !== undefined &&
          !cola.some(q => q.data.updatedAt === L1.updatedAt)
        );
      });
      localStore.set('doc-c', L1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L1);
      await settle();
      await engine.__flushForTests();
      await settle();
      const L2 = {value: 'L2: sigo tecleando', updatedAt: T + 200_000};
      localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
      disco.morir();
      engine.stop();
      await settle();
      disco.revivir();
      otro = await procesoNuevo(uid, adapter);

      expect({
        encolo, // CONTROL: el suscriptor encolo doc-o tras el ack
        conflictos: parejas(otro),
      }).toEqual({encolo: true, conflictos: []});
    } finally {
      disco.revivir();
      otro?.stop();
    }
  });

  // ---- R9-208 — la tabla de sellos ilegible en un arranque ----

  const ownKeyDe = (uid: string) => `@sync_own_test:${uid}`;

  /** R9-208 — dos conflictos de la coleccion: doc-c, el de R9-196 con L3
   *  descartada (nube «lo mio 2», con sello propio; local «lo mio 3»), y
   *  doc-d, «d mio» contra «d suyo». */
  async function dosConflictos(uid: string) {
    const T = Date.now() - HOUR;
    const w = await conL2SubidaYL3(uid, true);
    w.localStore.set('doc-d', {
      value: 'd mio',
      updatedAt: T + 60_000,
    } as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-d', {value: 'd suyo', updatedAt: T + 65_000});
    await settle();
    // CONTROL: los dos conflictos, y el sello de L2 en disco.
    expect({
      conflictos: parejas(w.engine),
      tabla: await tablaDe(uid),
    }).toEqual({
      conflictos: [
        ['lo mio', 'lo suyo'],
        ['d mio', 'd suyo'],
      ],
      tabla: ['doc-c'],
    });
    return {...w, T};
  }

  /** R9-208 — las lecturas (`getItem`) de la tabla de sellos de `uid`: las
   *  primeras `fallos` fallan; con `puerta`, las siguientes esperan a que se
   *  abra. `restaurar()` en un `finally`. */
  function tablaIlegible(uid: string, fallos: number, puerta?: Promise<void>) {
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let n = 0;
    getItemMock.mockImplementation((k: string) => {
      if (k !== ownKeyDe(uid)) return realImpl(k);
      n += 1;
      if (n <= fallos) return Promise.reject(new Error('disco'));
      return puerta ? puerta.then(() => realImpl(k)) : realImpl(k);
    });
    return {restaurar: () => getItemMock.mockImplementation(realImpl)};
  }

  /** R9-208 — los docs de la tabla de sellos de `uid` en disco (lo que hay,
   *  tal cual, si no es JSON). */
  async function tablaDe(uid: string): Promise<string[] | string> {
    const raw = await AsyncStorage.getItem(ownKeyDe(uid));
    try {
      return Object.keys(raw ? (JSON.parse(raw) as Data) : {}).sort();
    } catch {
      return raw!;
    }
  }

  /** R9-208 — los valores de la cola en disco. */
  const colaEnDisco = async () =>
    (
      JSON.parse(
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
      ) as Array<{
        data: Data;
      }>
    ).map(q => q.data.value);

  /** R9-208 — el usuario escribe `value` en doc-d: sube, o su subida falla
   *  una vez y queda en cola. */
  async function escribirD(
    engine: SyncEngine,
    localStore: Map<string, SyncEntity<TestEntity>>,
    value: string,
    updatedAt: number,
    sube: boolean,
  ) {
    const d = {value, updatedAt};
    localStore.set('doc-d', d as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = !sube;
    engine.queueWrite('test', 'doc-d', d);
    await settle();
    if (sube) {
      await engine.__flushForTests();
      await settle();
    }
    mockSetShouldFail = false;
  }

  it('R9-208: con la tabla de sellos ilegible al enganchar, la subida de otro conflicto no la reescribe sin el primero: tras reiniciar no aparece «lo mio contra lo mio» en ninguno de los dos', async () => {
    const uid = 'uid-208-union';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    const tabla = tablaIlegible(uid, 1);
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      const sesion = parejas(engine);
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      const nubeD = await nubeDe(uid, 'doc-d');
      await escribirD(engine, localStore, 'd mio 3', T + 250_000, false);
      engine.stop();
      await settle();
      otro = await procesoNuevo(uid, adapter);

      // Sin R9-208, el ack de d2 guardaba la tabla cargada vacia: en disco
      // solo doc-d, y «lo mio 3 | lo mio 2» tras reiniciar. Sin releerla y
      // unirla, en disco solo doc-c, y «d mio 3 | d mio 2».
      expect({
        sesion, // CONTROL: con la tabla ilegible se ve en esa sesion (R9-193)
        nubeD, // CONTROL: d2 subio
        cola: otro.__getQueueForTests().map(q => (q.data as Data).value), // CONTROL
        tabla: await tablaDe(uid),
        conflictos: parejas(otro),
      }).toEqual({
        sesion: [
          ['lo mio 3', 'lo mio 2'],
          ['d mio', 'd suyo'],
        ],
        nubeD: 'd mio 2',
        cola: ['d mio 3'],
        tabla: ['doc-c', 'doc-d'],
        conflictos: [],
      });
    } finally {
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-208: con la tabla de sellos ilegible al enganchar, el proceso muere justo despues de guardar la cola sin la escritura subida de otro conflicto: tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    const uid = 'uid-208-caida';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    const tabla = tablaIlegible(uid, 1);
    const disco = caida();
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      // Muere justo despues de la primera escritura de la cola sin doc-d
      // (tras el ack de d2).
      disco.morirTras(pairs => {
        const cola = colaEn(pairs);
        return cola !== undefined && !cola.some(q => q.id === 'doc-d');
      });
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      const murio = disco.murio();
      // d3 llega a la base local; su cola, no.
      engine.__setOnlineForTests(false);
      const d3 = {value: 'd mio 3', updatedAt: T + 250_000};
      localStore.set('doc-d', d3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-d', d3);
      await settle();
      disco.morir();
      engine.stop();
      await settle();
      disco.revivir();
      otro = await procesoNuevo(uid, adapter);

      // Si la cola sin d2 sale antes que la tabla releida, el proceso que muere
      // entre las dos pierde el sello de d2: «d mio 3 | d mio 2». Sin R9-208,
      // la tabla salia sin doc-c: «lo mio 3 | lo mio 2».
      expect({
        murio, // CONTROL: murio tras guardar la cola sin d2
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL
        cola: otro.__getQueueForTests().map(q => q.id), // CONTROL
        conflictos: parejas(otro),
      }).toEqual({
        murio: true,
        nubeD: 'd mio 2',
        cola: [],
        conflictos: [],
      });
    } finally {
      disco.revivir();
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-208: si la tabla de sellos sigue ilegible al releerla, la cola llega a disco igual y la tabla de disco no se toca', async () => {
    const uid = 'uid-208-relee-falla';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    const antes = await AsyncStorage.getItem(ownKeyDe(uid));
    engine.stop();
    const tabla = tablaIlegible(uid, Infinity);
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      await escribirD(engine, localStore, 'd mio 3', T + 250_000, false);
      const cola = await colaEnDisco();
      engine.stop();
      await settle();
      tabla.restaurar();
      const despues = await AsyncStorage.getItem(ownKeyDe(uid));
      otro = await procesoNuevo(uid, adapter);

      // Sin escribir la cola cuando la relectura falla, en disco seguia la
      // entrada de d2 (ya subida) y no la de d3. Escrita la tabla desde lo
      // cargado, se perdia doc-c: «lo mio 3 | lo mio 2» tras reiniciar.
      // Solo mira doc-c. El sello de d2 tampoco llega a la tabla (el coste
      // aceptado); doc-d no aparece porque la entrada de d3 lleva su reloj, y
      // eso lo mide la prueba de R9-217.
      expect({
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL: d2 subio
        cola,
        tablaIntacta: despues === antes,
        fantasmaC: parejas(otro).filter(([mio]) => mio === 'lo mio 3'),
      }).toEqual({
        nubeD: 'd mio 2',
        cola: ['d mio 3'],
        tablaIntacta: true,
        fantasmaC: [],
      });
    } finally {
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-208: si la relectura de la tabla de sellos falla una vez, la escritura siguiente de la cola la vuelve a intentar: tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    const uid = 'uid-208-reintento';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    // Fallan la lectura del enganche y la primera relectura (la del ack de d2).
    const tabla = tablaIlegible(uid, 2);
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      await escribirD(engine, localStore, 'd mio 3', T + 250_000, false);
      engine.stop();
      await settle();
      otro = await procesoNuevo(uid, adapter);

      // Si la tabla deja de estar pendiente cuando la relectura falla, nada la
      // vuelve a leer: el sello de d2 no llega a disco, y «d mio 3 | d mio 2».
      expect({
        tabla: await tablaDe(uid),
        conflictos: parejas(otro),
      }).toEqual({
        tabla: ['doc-c', 'doc-d'],
        conflictos: [],
      });
    } finally {
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-208: la sesion termina mientras se relee la tabla de sellos: la cola sale con la sesion, y la edicion en espera no se pierde', async () => {
    const uid = 'uid-208-stop';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    let abrir!: () => void;
    const tabla = tablaIlegible(uid, 1, new Promise<void>(r => (abrir = r)));
    const disco = caida();
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      // El ack de d2 relee la tabla, y esa lectura no vuelve todavia.
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      await escribirD(engine, localStore, 'd mio 3', T + 250_000, false);
      const colaAntes = await colaEnDisco();
      engine.stop();
      await settle();
      const cola = await colaEnDisco();
      // El proceso muere antes de que vuelva.
      disco.morir();
      abrir();
      await settle();
      disco.revivir();
      otro = await procesoNuevo(uid, adapter);

      // Sin escribir la cola al cerrar sesion, en disco quedaba la entrada de
      // d2 (ya subida), y la de d3 no llegaba nunca.
      expect({
        colaAntes, // CONTROL: mientras se relee, la cola en disco no cambia
        cola,
        enCola: otro.__getQueueForTests().map(q => (q.data as Data).value),
      }).toEqual({
        colaAntes: ['d mio 2'],
        cola: ['d mio 3'],
        enCola: ['d mio 3'],
      });
    } finally {
      disco.revivir();
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-208: con la tabla de sellos de Ana ilegible, sus sellos no se escriben en la tabla de Beto si Beto escribe antes de enganchar', async () => {
    // Pasa sin R9-208 (`stop()` escribia todas las tablas). Vigila que
    // `stop()` no deje la de Ana pendiente para la sesion siguiente.
    const ana = 'uid-208-ana';
    const beto = 'uid-208-beto';
    const {engine, localStore, T} = await dosConflictos(ana);
    engine.stop();
    const tabla = tablaIlegible(ana, Infinity);
    try {
      await engine.start(ana);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      engine.stop();
      await settle();
      await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
      const arranque = engine.start(beto);
      engine.queueWrite('test', 'doc-b', {value: 'de beto', updatedAt: T});
      await arranque;
      await settle();

      expect({
        nubeD: await nubeDe(ana, 'doc-d'), // CONTROL: d2 de Ana subio
        tablaBeto: await AsyncStorage.getItem(ownKeyDe(beto)),
      }).toEqual({nubeD: 'd mio 2', tablaBeto: null});
      engine.stop();
    } finally {
      tabla.restaurar();
    }
  });

  it('R9-208: al releer la tabla de sellos, se queda solo con los conflictos retenidos', async () => {
    // Vigila el tamano de la tabla, no una consecuencia para el usuario.
    const uid = 'uid-208-union-poda';
    const {engine, localStore, T} = await dosConflictos(uid);
    const actual = JSON.parse((await AsyncStorage.getItem(ownKeyDe(uid)))!);
    await AsyncStorage.setItem(
      ownKeyDe(uid),
      JSON.stringify({...actual, 'doc-viejo': [T - 5_000]}),
    );
    engine.stop();
    const tabla = tablaIlegible(uid, 1);
    try {
      await engine.start(uid);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);

      expect(await tablaDe(uid)).toEqual(['doc-c', 'doc-d']);
      engine.stop();
    } finally {
      tabla.restaurar();
    }
  });

  it('R9-208: una tabla de sellos que no es JSON se lee como vacia: la subida siguiente de un conflicto la reemplaza, y tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    // Pasa sin R9-208 (el JSON roto caia en el mismo catch y la tabla se
    // reescribia). Vigila que no se tome por una lectura fallida.
    const uid = 'uid-208-basura';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    await AsyncStorage.setItem(ownKeyDe(uid), '{no json');
    engine.stop();
    await engine.start(uid);
    await settle();
    const L2 = {value: 'lo mio 2', updatedAt: T + 120_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L2);
    await settle();
    await engine.__flushForTests();
    await settle();
    const L3 = {value: 'lo mio 3', updatedAt: T + 180_000};
    localStore.set('doc-c', L3 as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', L3);
    await settle();
    mockSetShouldFail = false;
    engine.stop();
    await settle();
    const otro = await procesoNuevo(uid, adapter);

    // Tomada por ilegible, la tabla no se escribia nunca: el sello de L2 solo
    // en memoria, y «lo mio 3 | lo mio 2» tras reiniciar.
    expect({
      nube: await nubeDe(uid, 'doc-c'), // CONTROL: L2 subio
      tabla: await tablaDe(uid),
      conflictos: parejas(otro),
    }).toEqual({nube: 'lo mio 2', tabla: ['doc-c'], conflictos: []});
    otro.stop();
  });

  it('R9-208: con la lista de conflictos ilegible, la poda al enganchar no suelta los sellos: si la entrega del doc no termina en esa sesion, tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    const uid = 'uid-208-poda';
    const {engine, localStore, adapter} = await conL2SubidaYL3(uid, true);
    const T = Date.now() - HOUR;
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    // La entrega de doc-c no termina en la sesion: su getLocal espera.
    const getLocalReal = adapter.getLocal;
    let soltar!: () => void;
    const espera = new Promise<void>(r => (soltar = r));
    adapter.getLocal = async (id: string) => {
      if (id === 'doc-c') await espera;
      return getLocalReal.call(adapter, id);
    };
    engine.stop();
    let otro: SyncEngine | null = null;
    try {
      getItemMock.mockImplementation((k: string) =>
        k.startsWith('@sync_conflicted_')
          ? Promise.reject(new Error('disco'))
          : realImpl(k),
      );
      await engine.start(uid);
      await settle();
      getItemMock.mockImplementation(realImpl);
      // Una escritura sin conflicto guarda la cola.
      const z = {value: 'z', updatedAt: T + 300_000};
      localStore.set('doc-z', z as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-z', z);
      await settle();
      const tabla = await tablaDe(uid);
      engine.stop();
      const marca = (await persisted(uid)).conflicted;
      adapter.getLocal = getLocalReal;
      soltar();
      await settle();
      otro = await procesoNuevo(uid, adapter);

      // Con la poda, la escritura de la cola borraba la tabla, y la lista de
      // conflictos de disco seguia con doc-c: «lo mio 3 | lo mio 2».
      expect({
        marca, // CONTROL: la sesion no reescribio la lista de conflictos
        tabla,
        conflictos: parejas(otro),
      }).toEqual({marca: ['doc-c'], tabla: ['doc-c'], conflictos: []});
    } finally {
      getItemMock.mockImplementation(realImpl);
      adapter.getLocal = getLocalReal;
      soltar();
      otro?.stop();
    }
  });

  it('R9-215: la relectura de la tabla de sellos de la sesion anterior sigue en vuelo al enganchar otra vez: la cola de la sesion nueva llega a disco, y la edicion en espera no se pierde', async () => {
    // R9-228 — vigila un orden del mock, no del telefono: AsyncStorage nativo
    // es serial (Android envuelve su ejecutor en un `SerialExecutor`, iOS usa
    // una cola serial), y la relectura de la sesion vieja vuelve antes que
    // cualquier lectura de la nueva. Con las operaciones del mock en fila,
    // la guarda de R9-215 da lo mismo puesta o quitada (S37-A3-fifo).
    const uid = 'uid-215-relectura-vieja';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    // La tabla de sellos: falla al enganchar la sesion 1 (1); su relectura (2)
    // no vuelve hasta `abrir()`; falla otra vez al enganchar la sesion 2 (3).
    let n = 0;
    getItemMock.mockImplementation((k: string) => {
      if (k !== ownKeyDe(uid)) return realImpl(k);
      n += 1;
      if (n === 1 || n === 3) return Promise.reject(new Error('disco'));
      if (n === 2) return puerta.then(() => realImpl(k));
      return realImpl(k);
    });
    const disco = caida();
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      // El ack de d2 relee la tabla, y esa lectura no vuelve todavia.
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      engine.stop();
      await settle();
      await engine.start(uid);
      await settle();
      const sesion2 = parejas(engine);
      // doc-c, en conflicto, sube en la sesion 2: su ack difiere la cola.
      const c4 = {value: 'lo mio 4', updatedAt: T + 250_000};
      localStore.set('doc-c', c4 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', c4);
      await settle();
      await engine.__flushForTests();
      await settle();
      await escribirD(engine, localStore, 'd mio 4', T + 300_000, false);
      const cola = await colaEnDisco();
      // Vuelve la relectura de la sesion 1, y el proceso muere antes de otra
      // escritura de la cola.
      abrir();
      await settle();
      disco.morir();
      engine.stop();
      await settle();
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      otro = await procesoNuevo(uid, adapter);

      // Pre-fix: la relectura de la sesion 2 no se lanzaba mientras la de la
      // sesion 1 seguia en vuelo, y esa, al volver en otra sesion, no
      // escribia. En disco quedaba la entrada de c4 (ya subida) y no la de d4,
      // que no subia nunca.
      expect({
        sesion2, // CONTROL: la tabla tambien fallo al enganchar la sesion 2
        nubeC: await nubeDe(uid, 'doc-c'), // CONTROL: c4 subio
        cola,
        enCola: otro.__getQueueForTests().map(q => (q.data as Data).value),
      }).toEqual({
        sesion2: [['lo mio 3', 'lo mio 2']],
        nubeC: 'lo mio 4',
        cola: ['d mio 4'],
        enCola: ['d mio 4'],
      });
    } finally {
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      otro?.stop();
    }
  });

  it('R9-218: con dos tablas de sellos ilegibles, la relectura que falla en una no saca la cola sin la otra, cuya relectura sigue en vuelo: si el proceso muere tras esa escritura, el sello de la escritura subida esta en su tabla', async () => {
    const uid = 'uid-218-dos-tablas';
    const T = Date.now() - HOUR;
    // Lo que dejo una sesion anterior: en cada coleccion, un conflicto
    // retenido con un sello propio en su tabla.
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    for (const [c, id] of [
      ['test', 'doc-a'],
      ['test2', 'doc-b'],
    ]) {
      await AsyncStorage.setItem(cursorStorageKey(c, uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey(c, uid),
        JSON.stringify({[id]: T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_${c}:${uid}`,
        JSON.stringify([id]),
      );
      await AsyncStorage.setItem(
        `@sync_own_${c}:${uid}`,
        JSON.stringify({[id]: [T + 1_000]}),
      );
    }
    const a = makeAdapter({getMaterialFields: () => ['value']});
    const b = makeAdapter({
      collection: 'test2',
      getMaterialFields: () => ['value'],
    });
    // Local «lo mio», nube «lo suyo»: al enganchar, el conflicto vuelve a
    // estar en memoria.
    for (const [c, id, local, x] of [
      ['test', 'doc-a', a.localStore, 'a'],
      ['test2', 'doc-b', b.localStore, 'b'],
    ] as const) {
      local.set(id, {
        value: `${x} mio`,
        updatedAt: T + 60_000,
      } as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/${c}`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {
          type: 'modified',
          doc: {
            id,
            exists: true,
            data: () => ({value: `${x} suyo`, updatedAt: T + 65_000}),
          },
        },
      ]);
    }
    const Wa = {value: 'a mio 2', updatedAt: T + 200_000};
    const Wb = {value: 'b mio 2', updatedAt: T + 200_000};
    // Las dos tablas fallan al enganchar; al releerlas, la de `test` falla
    // otra vez y la de `test2` espera a `abrir()` y se lee.
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    const lecturas = new Map<string, number>();
    getItemMock.mockImplementation((k: string) => {
      const c =
        k === `@sync_own_test:${uid}`
          ? 'test'
          : k === `@sync_own_test2:${uid}`
            ? 'test2'
            : null;
      if (!c) return realImpl(k);
      const n = (lecturas.get(c) ?? 0) + 1;
      lecturas.set(c, n);
      if (n === 1 || c === 'test') return Promise.reject(new Error('disco'));
      return puerta.then(() => realImpl(k));
    });
    const disco = caida();
    const engine = new SyncEngine();
    try {
      engine.register(a.adapter);
      engine.register(b.adapter);
      await engine.start(uid);
      await settle();
      const sesion = engine
        .__getConflictsForTests()
        .map(c => `${c.localVersion.value} | ${c.remoteVersion.value}`);
      // Muere justo despues de la primera escritura de la cola sin las dos
      // entradas (tras el ack de Wb).
      disco.morirTras(pairs => colaEn(pairs)?.length === 0);
      a.localStore.set('doc-a', Wa as unknown as SyncEntity<TestEntity>);
      b.localStore.set('doc-b', Wb as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-a', Wa);
      engine.queueWrite('test2', 'doc-b', Wb);
      await settle();
      await engine.__flushForTests();
      await settle();
      abrir();
      await settle();
      const murio = disco.murio();
      engine.stop();
      await settle();
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      const tablaB = JSON.parse(
        (await AsyncStorage.getItem(`@sync_own_test2:${uid}`)) ?? '{}',
      ) as Record<string, number[]>;

      // Pre-fix: la relectura fallida de `test` escribia la cola ya, sin la
      // tabla de `test2`, cuya relectura seguia en vuelo; el proceso que moria
      // entonces no tenia el sello de Wb ni en la cola ni en la tabla.
      // R9-231 — solo mira doc-b. El sello de Wa tampoco llega a disco, con el
      // arreglo o sin el: la tabla de `test` falla siempre, y la cola sale sin
      // Wa en cuanto su relectura falla (el coste aceptado de R9-208, ver
      // `ownUnread`).
      // R9-234 — y solo el de Wb: su ack reemplaza el sello sembrado (R9-239),
      // y la relectura no lo vuelve a unir. Sin el arreglo de R9-218, la tabla
      // de `test2` se queda en el sembrado.
      expect({
        sesion, // CONTROL: los dos conflictos, en memoria
        murio, // CONTROL: murio tras guardar la cola sin las dos entradas
        relecturaB: lecturas.get('test2'), // CONTROL: la de test2 se pidio
        nubeB: mockDocSets // CONTROL: Wb subio
          .filter(s => s.id === 'doc-b')
          .map(s => (s.data as Data).value),
        selloB: (tablaB['doc-b'] ?? []).map(ts => ts - T),
      }).toEqual({
        sesion: ['a mio | a suyo', 'b mio | b suyo'],
        murio: true,
        relecturaB: 2,
        nubeB: ['b mio 2'],
        selloB: [200_000],
      });
    } finally {
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      engine.stop();
    }
  });

  it('R9-229: `stop()` vacia `ownGaveUp`: la tabla que Ana dejo de esperar no saca la cola de Beto sin la suya, cuando su primera escritura es el ack de una entrada de antes', async () => {
    const ana = 'uid-229-ana';
    const beto = 'uid-229-beto';
    const idW = 'doc-x';
    const T = Date.now() - HOUR;
    const sembrar = async (uid: string, c: string, ids: string[]) => {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey(c, uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey(c, uid),
        JSON.stringify(Object.fromEntries(ids.map(id => [id, T + 65_000]))),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_${c}:${uid}`,
        JSON.stringify(ids),
      );
      await AsyncStorage.setItem(
        `@sync_own_${c}:${uid}`,
        JSON.stringify(Object.fromEntries(ids.map(id => [id, [T + 1_000]]))),
      );
    };
    await sembrar(ana, 'test', ['doc-a']);
    await sembrar(ana, 'test2', ['doc-b']);
    await sembrar(beto, 'test', ['doc-x']);
    await AsyncStorage.setItem(cursorStorageKey('test2', beto), String(T));
    const a = makeAdapter({getMaterialFields: () => ['value']});
    const b = makeAdapter({
      collection: 'test2',
      getMaterialFields: () => ['value'],
    });
    for (const [uid, c, id, local] of [
      [ana, 'test', 'doc-a', a.localStore],
      [ana, 'test2', 'doc-b', b.localStore],
      [beto, 'test', 'doc-x', a.localStore],
    ] as const) {
      local.set(id, {
        value: `${id} mio`,
        updatedAt: T + 60_000,
      } as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/${c}`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {
          type: 'modified',
          doc: {
            id,
            exists: true,
            data: () => ({value: `${id} suyo`, updatedAt: T + 65_000}),
          },
        },
      ]);
    }
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    const offline = {isConnected: false, isInternetReachable: false};
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let abrirA!: () => void;
    const puertaA = new Promise<void>(r => (abrirA = r));
    // Sesion 1 (Ana): la tabla de `test` falla siempre, y la de `test2`
    // falla al enganchar y su relectura espera. Sesion 2 (Beto): su tabla
    // de `test` falla al enganchar y se lee bien despues.
    let fase = 0;
    const n2 = new Map<string, number>();
    getItemMock.mockImplementation((k: string) => {
      const m = /^@sync_own_(test2?):(.*)$/.exec(k);
      if (!m || fase === 0) return realImpl(k);
      const [, c, uid] = m;
      if (fase === 1) {
        if (uid !== ana) return realImpl(k);
        const n = (n2.get(`1${c}`) ?? 0) + 1;
        n2.set(`1${c}`, n);
        if (n === 1 || c === 'test') return Promise.reject(new Error('disco'));
        return puertaA.then(() => realImpl(k));
      }
      if (uid !== beto) return realImpl(k);
      const n = (n2.get(`2${c}`) ?? 0) + 1;
      n2.set(`2${c}`, n);
      if (n === 1) return Promise.reject(new Error('disco'));
      return realImpl(k);
    });
    const e = new SyncEngine();
    const gaveUp = () => [
      ...(e as unknown as {ownGaveUp: Set<string>}).ownGaveUp,
    ];
    const disco = caida();
    try {
      e.register(a.adapter);
      e.register(b.adapter);
      // Sesion 0 (Beto, sin red): W queda en cola.
      netInfo.fetch.mockResolvedValueOnce(offline);
      await e.start(beto);
      await settle();
      const W = {value: 'doc-x mio 2', updatedAt: T + 300_000};
      a.localStore.set(idW, W as unknown as SyncEntity<TestEntity>);
      e.queueWrite('test', idW, W);
      await settle();
      e.stop();
      await settle();
      // Sesion 1 (Ana): Wa y Wb suben; la relectura de `test` falla y deja
      // `test` en `ownGaveUp`, con la de `test2` en vuelo.
      fase = 1;
      await e.start(ana);
      await settle();
      const Wa = {value: 'a mio 2', updatedAt: T + 200_000};
      const Wb = {value: 'b mio 2', updatedAt: T + 200_000};
      a.localStore.set('doc-a', Wa as unknown as SyncEntity<TestEntity>);
      b.localStore.set('doc-b', Wb as unknown as SyncEntity<TestEntity>);
      e.queueWrite('test', 'doc-a', Wa);
      e.queueWrite('test2', 'doc-b', Wb);
      await settle();
      await e.__flushForTests();
      await settle();
      const antesDelStop = gaveUp();
      e.stop();
      await settle();
      abrirA();
      await settle();
      // Sesion 2 (Beto): engancha sin red; vuelve la red y W sube: su ack
      // es la primera escritura de la cola de la sesion.
      fase = 2;
      netInfo.fetch.mockResolvedValueOnce(offline);
      await e.start(beto);
      await settle();
      disco.morirTras(pairs => {
        const cola = colaEn(pairs);
        return cola !== undefined && !cola.some(q => q.id === idW);
      });
      e.__setOnlineForTests(true);
      await settle();
      await e.__flushForTests();
      await settle();
      const murio = disco.murio();
      e.stop();
      await settle();
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      const tabla = JSON.parse(
        (await AsyncStorage.getItem(`@sync_own_test:${beto}`)) ?? '{}',
      ) as Record<string, number[]>;

      // Sin vaciar `ownGaveUp` en `stop()`, la tabla de `test` que Ana dejo
      // de esperar seguia ahi: la cola de Beto salia sin la suya, que no se
      // habia leido, y el proceso que moria entonces no tenia el sello de W.
      // (El sembrado, `T + 1000`, se va al llegar «doc-x suyo» en el
      // enganche: R9-224.)
      expect({
        antesDelStop, // CONTROL: Ana dejo de esperar `test`
        murio, // CONTROL: murio tras guardar la cola sin W
        nubeW: await nubeDe(beto, idW), // CONTROL: W subio
        selloW: (tabla[idW] ?? []).map(ts => ts - T),
      }).toEqual({
        antesDelStop: ['test'],
        murio: true,
        nubeW: 'doc-x mio 2',
        selloW: [300_000],
      });
    } finally {
      disco.revivir();
      getItemMock.mockImplementation(realImpl);
      e.stop();
    }
  });

  // ---- R9-212 — la cola ilegible al hidratar ----

  /** R9-212 — las lecturas (`getItem`) de la cola: las primeras `fallos`
   *  fallan; con `puerta`, las siguientes esperan a que se abra. `disco()` la
   *  lee sin pasar por ellas. `restaurar()` en un `finally`.
   *  R9-260 — una lectura retenida devuelve el disco de cuando se pidio, no
   *  lo escrito mientras espera: AsyncStorage en Android corre en un ejecutor
   *  serie, y una escritura pedida durante la lectura va detras. */
  function colaIlegible(fallos: number, puerta?: Promise<void>) {
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let n = 0;
    getItemMock.mockImplementation((k: string) => {
      if (k !== '@sync_queue_v1') return realImpl(k);
      n += 1;
      if (n <= fallos) return Promise.reject(new Error('disco'));
      if (!puerta) return realImpl(k);
      const foto = realImpl(k);
      return puerta.then(() => foto);
    });
    return {
      lecturas: () => n,
      disco: async () =>
        JSON.parse(
          ((await realImpl('@sync_queue_v1')) as string | null) ?? '[]',
        ) as Array<{uid: string; id: string; own?: number[]}>,
      restaurar: () => getItemMock.mockImplementation(realImpl),
    };
  }

  /** R9-212 — las entradas de una cola, como `uid:id`. */
  const ids = (cola: Array<{uid: string; id: string}>) =>
    cola.map(e => `${e.uid}:${e.id}`);

  /** R9-212 — la edicion `value` de `id` espera en la cola de disco: se
   *  encola sin red (con cero intentos: sube en cuanto hay red). */
  async function enColaSinRed(
    uid: string,
    id: string,
    value: string,
    T: number,
  ) {
    const {engine, localStore, adapter} = await engineFor(uid, T);
    engine.__setOnlineForTests(false);
    const d = {value, updatedAt: T + 60_000};
    localStore.set(id, d as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', id, d);
    await settle();
    engine.stop();
    await settle();
    return {localStore, adapter};
  }

  /** R9-212 — el usuario escribe `value` en `id`. */
  async function escribir(
    e: SyncEngine,
    localStore: Map<string, SyncEntity<TestEntity>>,
    id: string,
    value: string,
    updatedAt: number,
  ) {
    const d = {value, updatedAt};
    localStore.set(id, d as unknown as SyncEntity<TestEntity>);
    e.queueWrite('test', id, d);
    await settle();
  }

  const valorDe = (
    localStore: Map<string, SyncEntity<TestEntity>>,
    id: string,
  ) => (localStore.get(id) as unknown as Data | undefined)?.value;

  it('R9-271: sin sesion, una lectura fallida (la de la cola o la del dueno) no deja la edicion sin subir', async () => {
    const T = Date.now() - HOUR;
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    // La cola: su primera lectura falla una vez, y el proceso termina tras
    // UNA edicion sin sesion.
    const cola = async (uid: string) => {
      const {localStore, adapter} = await enColaSinRed(
        uid,
        'doc-q',
        'q vieja',
        T,
      );
      await AsyncStorage.setItem('@local_store_owner_uid', uid);
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      const c = colaIlegible(1);
      const p1 = new SyncEngine();
      p1.register(adapter);
      p1.__setOnlineForTests(false);
      let p2: SyncEngine | null = null;
      try {
        await escribir(p1, localStore, 'doc-z', 'z', T + 300_000);
        await settle();
        const lecturas = c.lecturas();
        c.restaurar();
        // El proceso termina (stop() no escribe la cola: no hay sellos).
        p1.stop();
        await settle();
        p2 = await procesoNuevo(uid, adapter);
        p2.__setOnlineForTests(true);
        await settle();
        await p2.__flushForTests();
        await settle();
        return {
          lecturas,
          z: await nubeDe(uid, 'doc-z'),
          q: await nubeDe(uid, 'doc-q'),
        };
      } finally {
        c.restaurar();
        p1.stop();
        p2?.stop();
        await settle();
      }
    };
    // El dueno: su lectura falla `fallos` veces (la primera, retenida hasta
    // abrir); `conStart`, un start() del dueno llega mientras se lee.
    const dueno = async (uid: string, fallos: number, conStart: boolean) => {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem('@local_store_owner_uid', uid);
      const {adapter, localStore} = makeAdapter();
      const realImpl = getItemMock.getMockImplementation()!;
      let n = 0;
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      getItemMock.mockImplementation((k: string) => {
        if (k !== '@local_store_owner_uid') return realImpl(k);
        n += 1;
        if (n > fallos) return realImpl(k);
        const falla = () => Promise.reject(new Error('disco'));
        return n === 1 ? puerta.then(falla) : falla();
      });
      const e = new SyncEngine();
      e.register(adapter);
      e.__setOnlineForTests(false);
      try {
        await escribir(e, localStore, 'doc-o', 'primera', T + 1000);
        e.__setOnlineForTests(true);
        if (conStart) {
          const arranque = e.start(uid);
          await settle();
          abrir();
          await arranque;
        } else {
          abrir();
          await settle();
          await e.start(uid);
        }
        await settle();
        await e.__flushForTests();
        await settle();
        return {lecturas: n, nube: await nubeDe(uid, 'doc-o')};
      } finally {
        abrir();
        getItemMock.mockImplementation(realImpl);
        e.stop();
        await settle();
      }
    };
    const res = {
      cola: await cola('uid-271-cola'),
      duenoUnFallo: await dueno('uid-271-d1', 1, false),
      duenoConStart: await dueno('uid-271-d2', 2, true),
      duenoSiempre: await dueno('uid-271-d9', 99, false),
    };

    // Sin R9-271, «z» quedaba solo en memoria (nadie releia sin sesion) y no
    // subia nunca; la edicion cuya lectura del dueno fallaba no se encolaba,
    // tampoco con el dueno ya dicho por un start().
    expect(res).toEqual({
      cola: {lecturas: 2, z: 'z', q: 'q vieja'},
      duenoUnFallo: {lecturas: 2, nube: 'primera'},
      duenoConStart: {lecturas: 1, nube: 'primera'},
      duenoSiempre: {lecturas: 2, nube: null}, // la salida: se rinde
    });
  });

  it('R9-212: con la cola ilegible al hidratar, la primera escritura no la reescribe sin las entradas de antes, ni la propia ni la aparcada de otra cuenta', async () => {
    const T = Date.now() - HOUR;
    await enColaSinRed('uid-212-ana', 'doc-a', 'de ana', T);
    const {localStore, adapter} = await enColaSinRed(
      'uid-212-beto',
      'doc-q',
      'q',
      T,
    );
    const cola = colaIlegible(2);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo('uid-212-beto', adapter);
      const antes = {
        lecturas: cola.lecturas(),
        pendientes: p1.getState().pendingWrites,
      };
      await escribir(p1, localStore, 'doc-z', 'z', T + 300_000);

      // Sin R9-212, en disco solo la de doc-z: q y la de Ana no suben nunca.
      expect({
        // CONTROL: fallaron la hidratacion y la relectura de `start()`, y
        // mientras tanto la entrada de disco no se cuenta (`queueUnread`).
        antes,
        lecturas: cola.lecturas(), // CONTROL: la escritura la volvio a leer
        disco: ids(await cola.disco()),
        pendientes: p1.getState().pendingWrites,
      }).toEqual({
        antes: {lecturas: 2, pendientes: 0},
        lecturas: 3,
        disco: [
          'uid-212-ana:doc-a',
          'uid-212-beto:doc-q',
          'uid-212-beto:doc-z',
        ],
        pendientes: 2,
      });
    } finally {
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: una copia del otro, mas nueva, entra mientras la cola no se lee: la edicion vieja que esperaba en disco no sube encima', async () => {
    // Sin R9-212 la consecuencia es la misma (la entrada se perdia), y cae
    // solo por el control de las lecturas. Vigila la union: una entrada de
    // disco de un doc cuya copia local cambio en este proceso es mas vieja
    // que esa copia, y `set` no tiene guarda. Con la cola legible, el mismo
    // caso deja la nube en «q vieja» (otro disparador de R9-126).
    const uid = 'uid-212-remoto';
    const T = Date.now() - HOUR;
    const {localStore, adapter} = await enColaSinRed(
      uid,
      'doc-q',
      'q vieja',
      T,
    );
    const cola = colaIlegible(2);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo(uid, adapter);
      write(uid, 'doc-q', {value: 'R', updatedAt: T + 120_000});
      await settle();
      const localAntes = valorDe(localStore, 'doc-q');
      await escribir(p1, localStore, 'doc-z', 'z', T + 300_000);
      p1.__setOnlineForTests(true);
      await settle();
      await p1.__flushForTests();
      await settle();

      // Sin la marca de la copia aplicada (`queueTouched`), la entrada vieja
      // vuelve a la cola y sube: la nube queda en «q vieja» y el telefono en R.
      expect({
        lecturas: cola.lecturas(), // CONTROL: la union fue despues de R
        localAntes, // CONTROL: R entro por LWW con la cola sin leer
        nubeZ: await nubeDe(uid, 'doc-z'), // CONTROL: hubo red y subida
        nube: await nubeDe(uid, 'doc-q'),
        local: valorDe(localStore, 'doc-q'),
      }).toEqual({
        lecturas: 3,
        localAntes: 'R',
        nubeZ: 'z',
        nube: 'R',
        local: 'R',
      });
    } finally {
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: la edicion nueva del doc sube antes de que vuelva la lectura de la cola: la de disco, mas vieja, no sube despues', async () => {
    // Pasa tambien sin R9-212 (la entrada se perdia). Vigila la union, como
    // la de arriba, con la edicion que ya salio de la cola.
    const uid = 'uid-212-sube';
    const T = Date.now() - HOUR;
    const {localStore, adapter} = await enColaSinRed(
      uid,
      'doc-q',
      'q vieja',
      T,
    );
    let abrir: () => void = () => {};
    const puerta = new Promise<void>(resolve => {
      abrir = resolve;
    });
    const cola = colaIlegible(2, puerta);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo(uid, adapter);
      p1.__setOnlineForTests(true);
      await settle();
      await escribir(p1, localStore, 'doc-q', 'q nueva', T + 300_000);
      const trasSubir = {
        nube: await nubeDe(uid, 'doc-q'),
        cola: p1.__getQueueForTests().length,
      };
      abrir();
      await settle();
      await p1.__flushForTests();
      await settle();

      // Sin la marca de la edicion encolada (`queueTouched`), la entrada de
      // disco vuelve a la cola y sube encima: la nube queda en «q vieja».
      expect({
        trasSubir, // CONTROL: la edicion subio con la lectura en vuelo
        nube: await nubeDe(uid, 'doc-q'),
        local: valorDe(localStore, 'doc-q'),
        disco: ids(await cola.disco()),
      }).toEqual({
        trasSubir: {nube: 'q nueva', cola: 0},
        nube: 'q nueva',
        local: 'q nueva',
        disco: [],
      });
    } finally {
      abrir();
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: la lectura de la cola falla una sola vez al hidratar: `start()` la relee antes de enganchar, y la entrada de disco sube en esa sesion', async () => {
    const uid = 'uid-212-unavez';
    const T = Date.now() - HOUR;
    const {adapter} = await enColaSinRed(uid, 'doc-q', 'q', T);
    const cola = colaIlegible(1);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo(uid, adapter);
      const pendientes = p1.getState().pendingWrites;
      p1.__setOnlineForTests(true);
      await settle();

      // Sin la relectura de `start()`, la entrada espera en disco a la
      // primera escritura de la sesion (sin ninguna, a otro arranque), y la UI
      // dice 0 pendientes.
      expect({
        lecturas: cola.lecturas(), // CONTROL: fallo una, la segunda leyo
        pendientes,
        nube: await nubeDe(uid, 'doc-q'),
        disco: ids(await cola.disco()),
      }).toEqual({lecturas: 2, pendientes: 1, nube: 'q', disco: []});
    } finally {
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: la relectura de la cola sigue en vuelo tras el `stop()` de Ana, y Beto entra en el mismo proceso: al volver, la cola de disco conserva las dos entradas de Ana', async () => {
    // La cola es de todas las cuentas: su relectura no es de una sesion,
    // como la de la tabla de sellos (R9-215), y une tambien despues.
    const T = Date.now() - HOUR;
    const {localStore, adapter} = await enColaSinRed(
      'uid-212-ana2',
      'doc-a',
      'de ana',
      T,
    );
    await AsyncStorage.setItem('@sync_first_push_done:uid-212-beto2', '2');
    let abrir: () => void = () => {};
    const puerta = new Promise<void>(resolve => {
      abrir = resolve;
    });
    const cola = colaIlegible(2, puerta);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo('uid-212-ana2', adapter);
      await escribir(p1, localStore, 'doc-za', 'za', T + 300_000);
      p1.stop();
      await settle();
      const enVuelo = ids(await cola.disco());
      const inicio = p1.start('uid-212-beto2');
      await settle();
      abrir();
      await inicio;
      await settle();

      // Sin R9-212, en disco solo la de doc-za, desde la escritura de Ana.
      expect({
        enVuelo, // CONTROL: mientras la lectura no vuelve, nada escribe la cola
        lecturas: cola.lecturas(), // CONTROL: el `start()` de Beto espero esa
        disco: ids(await cola.disco()),
        pendientesBeto: p1.getState().pendingWrites,
      }).toEqual({
        enVuelo: ['uid-212-ana2:doc-a'],
        lecturas: 3,
        disco: ['uid-212-ana2:doc-a', 'uid-212-ana2:doc-za'],
        pendientesBeto: 0,
      });
    } finally {
      abrir();
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: la sesion termina con la relectura de la cola en vuelo y un sello de conflicto por escribir: `stop()` escribe la tabla de sellos sin la cola, y la entrada de disco no se pierde', async () => {
    const uid = 'uid-212-stop';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.__setOnlineForTests(false);
    await escribir(engine, localStore, 'doc-x', 'x vieja', T + 150_000);
    engine.stop();
    await settle();
    let abrir: () => void = () => {};
    const puerta = new Promise<void>(resolve => {
      abrir = resolve;
    });
    const cola = colaIlegible(2, puerta);
    let p1: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo(uid, adapter);
      p1.__setOnlineForTests(true);
      await settle();
      await escribirD(p1, localStore, 'd mio 2', T + 200_000, true);
      p1.stop();
      await settle();
      const trasStop = {
        disco: ids(await cola.disco()),
        tabla: await tablaDe(uid),
      };
      abrir();
      await settle();

      // Si `stop()` escribia la cola sin leerla, en disco quedaba la de
      // memoria, sin doc-x, y la lectura que volvio despues ya no la traia.
      expect({
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL: d2 subio
        trasStop,
        disco: ids(await cola.disco()),
      }).toEqual({
        nubeD: 'd mio 2',
        // La tabla, con el sello de d2.
        trasStop: {disco: ['uid-212-stop:doc-x'], tabla: ['doc-d']},
        disco: ['uid-212-stop:doc-x'],
      });
    } finally {
      abrir();
      cola.restaurar();
      p1?.stop();
    }
  });

  it('R9-212: la cola sigue ilegible al releerla para una escritura: esa escritura la saca de memoria, sin la entrada de disco; si el proceso muere despues, tras reiniciar no aparece «lo mio contra lo mio» y la edicion en espera no se pierde', async () => {
    const uid = 'uid-212-sigue';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.__setOnlineForTests(false);
    await escribir(engine, localStore, 'doc-x', 'x vieja', T + 150_000);
    engine.stop();
    await settle();
    const cola = colaIlegible(Infinity);
    const disco = caida();
    let p1: SyncEngine | null = null;
    let otro: SyncEngine | null = null;
    try {
      p1 = await procesoNuevo(uid, adapter);
      p1.__setOnlineForTests(true);
      await settle();
      await escribirD(p1, localStore, 'd mio 2', T + 200_000, true);
      await escribirD(p1, localStore, 'd mio 3', T + 250_000, false);
      const lecturas = cola.lecturas();
      disco.morir();
      p1.stop();
      await settle();
      disco.revivir();
      cola.restaurar();
      otro = await procesoNuevo(uid, adapter);

      // Sin rendirse, ninguna escritura de la sesion llegaba a disco: tras
      // reiniciar, «d mio 3 | d mio 2» (el sello de d2 no llego a la tabla), y
      // en la cola la de doc-x sin la de d3. La de doc-x se pierde: el coste
      // de rendirse (`queueUnread`), el mismo final que sin R9-212 (que cae
      // solo por las lecturas).
      expect({
        // CONTROL: la hidratacion, la de `start()` y la de la escritura de d2;
        // ninguna mas despues.
        lecturas,
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL: d2 subio
        cola: otro
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => (q.data as Data).value),
        conflictos: parejas(otro),
      }).toEqual({
        lecturas: 3,
        nubeD: 'd mio 2',
        cola: ['d mio 3'],
        conflictos: [],
      });
    } finally {
      disco.revivir();
      cola.restaurar();
      otro?.stop();
    }
  });

  it('R9-212: el usuario vuelve a editar el doc de una entrada de disco con la cola sin leer: al unirlas, la entrada nueva lleva el reloj de la de disco, como con la cola leida', async () => {
    // Mide el mecanismo, no un dano: el caso en que importa (una copia con
    // ese reloj que llega despues de la union, mientras la entrada espera) no
    // se construyo en el mock.
    const T = Date.now() - HOUR;
    const caso = async (uid: string, fallos: number) => {
      const {localStore, adapter} = await enColaSinRed(uid, 'doc-q', 'q', T);
      const cola = colaIlegible(fallos);
      let p1: SyncEngine | null = null;
      try {
        p1 = await procesoNuevo(uid, adapter);
        await escribir(p1, localStore, 'doc-q', 'q nueva', T + 300_000);
        return (await cola.disco())
          .filter(e => e.uid === uid)
          .map(e => ({id: e.id, own: (e.own ?? []).map(ts => ts - T)}));
      } finally {
        cola.restaurar();
        p1?.stop();
        await settle();
      }
    };
    const leida = await caso('uid-212-leida', 0);
    const sinLeer = await caso('uid-212-sinleer', 2);

    expect({leida, sinLeer}).toEqual({
      leida: [{id: 'doc-q', own: [60_000]}], // CONTROL: como la reemplaza
      sinLeer: [{id: 'doc-q', own: [60_000]}],
    });
  });

  it('R9-212: la cola y la tabla de sellos ilegibles en el mismo arranque: las mismas escrituras y el mismo final que con la tabla sola', async () => {
    // Las dos guardas juntas (corolario 50): la escritura espera a las dos
    // relecturas.
    const caso = async (uid: string, fallosCola: number) => {
      const {engine, localStore, adapter, T} = await dosConflictos(uid);
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, false);
      engine.stop();
      await settle();
      const tabla = tablaIlegible(uid, 1);
      const cola = colaIlegible(fallosCola);
      const escrituras: string[][] = [];
      const store = AsyncStorage as unknown as {multiSet: jest.Mock};
      const realSet = store.multiSet.getMockImplementation()!;
      store.multiSet.mockImplementation(
        (pairs: Array<[string, string]>, cb?: unknown) => {
          escrituras.push(
            pairs.map(([k, v]) =>
              k === '@sync_queue_v1'
                ? `cola ${(JSON.parse(v) as Array<{uid: string; data: Data}>)
                    .filter(q => q.uid === uid)
                    .map(q => q.data.value)
                    .join(',')}`
                : k.split(':')[0],
            ),
          );
          return realSet(pairs, cb);
        },
      );
      let p1: SyncEngine | null = null;
      let otro: SyncEngine | null = null;
      try {
        p1 = await procesoNuevo(uid, adapter);
        p1.__setOnlineForTests(true);
        await settle();
        await escribirD(p1, localStore, 'd mio 3', T + 250_000, true);
        await escribirD(p1, localStore, 'd mio 4', T + 300_000, false);
        p1.stop();
        await settle();
        store.multiSet.mockImplementation(realSet);
        cola.restaurar();
        tabla.restaurar();
        otro = await procesoNuevo(uid, adapter);
        return {
          lecturas: cola.lecturas(),
          escrituras,
          cola: otro
            .__getQueueForTests()
            .filter(q => q.uid === uid)
            .map(q => (q.data as Data).value),
          tabla: await tablaDe(uid),
          conflictos: parejas(otro),
        };
      } finally {
        store.multiSet.mockImplementation(realSet);
        cola.restaurar();
        tabla.restaurar();
        otro?.stop();
      }
    };
    const soloTabla = await caso('uid-212-tabla', 0);
    const juntas = await caso('uid-212-juntas', 2);

    // CONTROL: la cola fallo al hidratar y en `start()`, y se leyo para la
    // escritura de d3.
    expect([soloTabla.lecturas, juntas.lecturas]).toEqual([1, 3]);
    expect({
      cola: soloTabla.cola,
      tabla: soloTabla.tabla,
      conflictos: soloTabla.conflictos,
    }).toEqual({cola: ['d mio 4'], tabla: ['doc-c', 'doc-d'], conflictos: []});
    expect({...juntas, lecturas: 1}).toEqual(soloTabla);
  });

  it('R9-256: una lapida en cola y una copia del otro mas vieja que el borrado: la fila no resucita aqui, y la nube queda borrada', async () => {
    const T = Date.now() - HOUR;
    const nubeB = async (uid: string) => {
      const snap = await mockCollections
        .get(`users/${uid}/test`)!
        .doc('doc-b')
        .get();
      if (!snap.exists) return null;
      const data = snap.data() as Data & {deleted?: boolean};
      return `${data.value}${data.deleted ? ' (borrada)' : ''}`;
    };
    /** d sube; sin red, el usuario la borra; el otro escribio `R` (con
     *  `updatedAt`), y este telefono no la vio. Al volver, R llega al enganchar. */
    const caso = async (uid: string, updatedAt: number) => {
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const d = {value: 'd', updatedAt: T + 60_000};
      localStore.set('doc-b', d as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-b', d);
      await settle();
      engine.__setOnlineForTests(false);
      localStore.delete('doc-b');
      engine.queueDelete('test', 'doc-b', d);
      await settle();
      engine.stop();
      await settle();
      write(uid, 'doc-b', {value: 'R', updatedAt});
      const p1 = await procesoNuevo(uid, adapter);
      try {
        const alEnganchar = valorDe(localStore, 'doc-b') ?? null;
        p1.__setOnlineForTests(true);
        await settle();
        await p1.__flushForTests();
        await settle();
        return {
          alEnganchar,
          local: valorDe(localStore, 'doc-b') ?? null,
          nube: await nubeB(uid),
        };
      } finally {
        p1.stop();
        await settle();
      }
    };
    const vieja = await caso('uid-256-vieja', T + 120_000);
    // CONTROL: con el mismo camino, una copia MAS NUEVA que el borrado (el otro
    // la recreo despues) entra al enganchar: la copia llega, y la guarda
    // compara relojes. Lo que pasa despues con ella (la lapida sube encima) es
    // R9-126, y no se mira aqui.
    const nueva = await caso('uid-256-nueva', Date.now() + 60_000);

    // Sin R9-256, R entraba sin LWW (no hay copia local) y la fila resucitaba:
    // local R, nube borrada.
    expect({vieja, controlAlEnganchar: nueva.alEnganchar}).toEqual({
      vieja: {alEnganchar: null, local: null, nube: 'd (borrada)'},
      controlAlEnganchar: 'R',
    });
  });

  it('R9-262: la lapida de R9-256 rechazada una vez en la sesion y descartada en la siguiente: la copia del otro vuelve aqui, como en la nube; y el doc queda retenido solo mientras la lapida espera', async () => {
    const T = Date.now() - HOUR;
    const R = T + 120_000;
    /** El caso de R9-256 (R, mas vieja que el borrado, llega al enganchar).
     *  La lapida sube y el servidor la rechaza (`rechazaTras`, una vez, y la
     *  ultima en el proceso siguiente) o la toma (`sana`). */
    const caso = async (uid: string, modo: 'rechazaTras' | 'sana') => {
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const d = {value: 'd', updatedAt: T + 60_000};
      localStore.set('doc-b', d as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-b', d);
      await settle();
      engine.__setOnlineForTests(false);
      localStore.delete('doc-b');
      engine.queueDelete('test', 'doc-b', d);
      await settle();
      engine.stop();
      await settle();
      write(uid, 'doc-b', {value: 'R', updatedAt: R});
      const p1 = await procesoNuevo(uid, adapter);
      let p2: SyncEngine | null = null;
      try {
        const alEnganchar = (await persisted(uid)).unsettled;
        if (modo === 'rechazaTras') mockSetShouldFail = true;
        p1.__setOnlineForTests(true);
        await settle();
        await p1.__flushForTests();
        await settle();
        mockSetShouldFail = false;
        const enSesion = {
          cola: p1.__getQueueForTests().filter(q => q.uid === uid).length,
          local: valorDe(localStore, 'doc-b') ?? null,
          retenido: (await persisted(uid)).unsettled,
        };
        p1.stop();
        await settle();
        p2 = await procesoNuevo(uid, adapter);
        const rEnLaQuery = floorOf(uid) < R;
        if (modo === 'rechazaTras') {
          for (const q of p2.__getQueueForTests()) {
            if (q.uid !== uid) continue;
            (q as {attempts: number}).attempts = 7;
            (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
          }
          mockSetShouldFail = true;
        }
        p2.__setOnlineForTests(true);
        await settle();
        await p2.__flushForTests();
        await settle();
        mockSetShouldFail = false;
        const snap = await mockCollections
          .get(`users/${uid}/test`)!
          .doc('doc-b')
          .get();
        const nube = snap.data() as Data & {deleted?: boolean};
        return {
          alEnganchar,
          enSesion,
          rEnLaQuery,
          tras: {
            avisos: p2.getState().droppedWrites,
            local: valorDe(localStore, 'doc-b') ?? null,
            nube: `${nube.value}${nube.deleted ? ' (borrada)' : ''}`,
            retenido: (await persisted(uid)).unsettled,
          },
        };
      } finally {
        mockSetShouldFail = false;
        p1.stop();
        p2?.stop();
        await settle();
      }
    };
    const res = {
      rechazaTras: await caso('uid-262-tras', 'rechazaTras'),
      sana: await caso('uid-262-sana', 'sana'),
    };

    // Sin R9-262, la guarda asentaba R y el cursor pasaba por encima: tras
    // reiniciar, R ya no entraba en la query, la ultima reversion era un
    // `removed`, y lo local quedaba nulo con la nube en R. El coste: mientras
    // la lapida espera, cada enganche vuelve a leer R (`sana` lo suelta).
    expect(res).toEqual({
      rechazaTras: {
        alEnganchar: {'doc-b': R},
        enSesion: {
          cola: 1, // CONTROL: la lapida sigue en cola tras el primer rechazo
          local: null,
          retenido: {'doc-b': R},
        },
        rEnLaQuery: true,
        tras: {
          avisos: 1, // CONTROL: el ultimo rechazo la descarto
          local: 'R',
          nube: 'R',
          retenido: {},
        },
      },
      sana: {
        alEnganchar: {'doc-b': R},
        enSesion: {cola: 0, local: null, retenido: {}},
        rEnLaQuery: false,
        tras: {avisos: 0, local: null, nube: 'd (borrada)', retenido: {}},
      },
    });
  });

  // ---- R9-738 — la marca de una copia RECIENTE del otro llega a disco ANTES
  // de aplicarla ----
  // La marca («esta copia local es del otro», R9-663) se escribía con su lote,
  // DESPUÉS de aplicar. Un proceso que moría en el medio dejaba la copia en la
  // tienda y ninguna marca en disco: la misma copia volvía con el reloj de lo
  // local y salía por LWW sin anotarse, y la escritura siguiente del otro a
  // menos de 30 s se preguntaba, con «lo mío» = un texto que este teléfono
  // nunca escribió. Ahora la marca de una copia de menos de 10 min se escribe
  // antes, y lo local se lee otra vez después de esa escritura.

  /** R9-738 — las marcas «del otro» de la cuenta, como están en disco. */
  const marcasEnDisco = async (uid: string) => {
    const raw = await AsyncStorage.getItem(`@sync_marks:${uid}`);
    return raw === null
      ? null
      : (JSON.parse(raw) as {theirs: Record<string, number>}).theirs;
  };

  /** R9-738 — `doc-m` en la nube, con « (borrada)» si es una lápida. */
  const nubeM = async (uid: string) => {
    const snap = await mockCollections
      .get(`users/${uid}/test`)!
      .doc('doc-m')
      .get();
    if (!snap.exists) return null;
    const data = snap.data() as Data & {deleted?: boolean};
    return `${data.value}${data.deleted ? ' (borrada)' : ''}`;
  };

  /** R9-738 — la primera escritura de las marcas (la de antes de aplicar) no
   *  termina hasta `soltar()`, y las que vienen detrás esperan su turno, como
   *  en el disco real (AsyncStorage escribe de a una, en orden; en el mock,
   *  `setItem` pasa por `multiSet`). `restaurar()` en un `finally`. */
  function marcaEnEspera() {
    type Pairs = Array<[string, string]>;
    const store = AsyncStorage as unknown as {multiSet: jest.Mock};
    const real = store.multiSet.getMockImplementation()!;
    let soltar!: () => void;
    const puerta = new Promise<void>(resolve => (soltar = resolve));
    let retenida = false;
    let turno: Promise<unknown> = Promise.resolve();
    store.multiSet.mockImplementation((pairs: Pairs, cb?: unknown) => {
      if (!retenida && pairs.some(([k]) => k.startsWith('@sync_marks:'))) {
        retenida = true;
        turno = puerta;
      }
      const escrita = turno.then(() => real(pairs, cb));
      turno = escrita.catch(() => undefined);
      return escrita;
    });
    return {
      retenida: () => retenida,
      soltar,
      restaurar: () => {
        store.multiSet.mockImplementation(real);
        soltar();
      },
    };
  }

  /** R9-738 — un teléfono con N (vieja, ya sincronizada) en `doc-m`, y la
   *  copia W del otro, de ahora, con su marca esperando el disco. */
  async function copiaConLaMarcaEnEspera(uid: string) {
    const T = Date.now() - HOUR;
    const made = await engineFor(uid, T);
    const N = {value: 'N', updatedAt: T - DAY};
    made.localStore.set('doc-m', N as unknown as SyncEntity<TestEntity>);
    const espera = marcaEnEspera();
    const W = {value: 'W: del otro', updatedAt: Date.now()};
    write(uid, 'doc-m', W);
    await settle();
    // CONTROL de cada caso: la escritura espera, y W todavía no se aplicó. En
    // memoria el doc no dice «del otro» hasta que W esté en la tienda: lo que
    // hay ahí es N, y una edición hecha ahora se hace sobre N.
    const enEspera = {
      retenida: espera.retenida(),
      local: valorDe(made.localStore, 'doc-m'),
      delOtroEnMemoria:
        (
          made.engine as unknown as {theirsApplied: Map<string, number>}
        ).theirsApplied.get('test\u0000doc-m') ?? null,
    };
    return {...made, N, W, espera, enEspera};
  }

  it.each([
    [
      'de ahora: su marca ya estaba en disco, y la segunda entra por LWW',
      0,
      {marcada: true, conflictos: [], local: 'W2: del otro'},
    ],
    [
      'de hace 11 min (CONTROL del límite: se marca con su lote, como antes, y la segunda se pregunta)',
      11 * 60_000,
      {
        marcada: false,
        conflictos: [['W: del otro', 'W2: del otro']],
        local: 'W: del otro',
      },
    ],
  ])(
    'R9-738: el proceso muere justo al aplicar una copia del otro %s',
    async (_titulo, edad, esperado) => {
      const uid = `uid-738-muere-${edad}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      localStore.set('doc-m', {
        value: 'N',
        updatedAt: T - DAY,
      } as unknown as SyncEntity<TestEntity>);
      const W = {value: 'W: del otro', updatedAt: Date.now() - edad};
      const W2 = {value: 'W2: del otro', updatedAt: W.updatedAt + 5_000};
      const aplicar = adapter.applyRemoteUpsert.bind(adapter);
      const c = caida();
      let p2: SyncEngine | null = null;
      try {
        // La muerte: la fila entra en la tienda local, y desde ahí ninguna
        // escritura de AsyncStorage llega a disco. Lo escrito antes, sí.
        adapter.applyRemoteUpsert = async (id, data) => {
          await aplicar(id, data);
          c.morir();
        };
        write(uid, 'doc-m', W);
        await settle();
        const alMorir = {
          murio: c.murio(),
          local: valorDe(localStore, 'doc-m'),
          marcas: await marcasEnDisco(uid),
        };
        adapter.applyRemoteUpsert = aplicar;
        c.revivir();
        const entregasAntes = mockDelivered.length;
        p2 = new SyncEngine();
        p2.register(adapter);
        await p2.start(uid);
        await settle();
        // CONTROL: la misma copia vuelve al enganchar (el cursor no la pasó).
        const vuelve = mockDelivered
          .slice(entregasAntes)
          .filter(d => d.id === 'doc-m')
          .map(d => d.via);
        // El otro escribe otra vez, a los 5 s.
        write(uid, 'doc-m', W2);
        await settle();

        // Sin la marca antes de aplicar: `marcas: null` al morir, y la segunda
        // daba [W, W2], con lo local en W.
        expect({
          alMorir,
          vuelve,
          conflictos: parejas(p2),
          local: valorDe(localStore, 'doc-m'),
        }).toEqual({
          alMorir: {
            murio: true,
            local: W.value,
            marcas: esperado.marcada ? {'test\u0000doc-m': W.updatedAt} : null,
          },
          vuelve: ['attach'],
          conflictos: esperado.conflictos,
          local: esperado.local,
        });
      } finally {
        adapter.applyRemoteUpsert = aplicar;
        c.revivir();
        engine.stop();
        p2?.stop();
        await settle();
      }
    },
  );

  // El caso común: el otro ya había editado el doc, y su copia de antes está
  // aplicada y marcada (revisor S de la 207).
  it('R9-738: el doc ya tenía la marca de una copia ANTERIOR del otro: la pendiente de la copia nueva es la que va a disco, y tras morir al aplicarla la segunda del otro entra por LWW', async () => {
    const uid = 'uid-738-marca-previa';
    const T = Date.now() - HOUR;
    const {engine, localStore, adapter} = await engineFor(uid, T);
    localStore.set('doc-m', {
      value: 'N',
      updatedAt: T - DAY,
    } as unknown as SyncEntity<TestEntity>);
    // N1 del otro, de hace 20 min: se aplica y se marca con su lote.
    const N1 = {value: 'N1: del otro', updatedAt: Date.now() - 20 * 60_000};
    write(uid, 'doc-m', N1);
    await settle();
    await settle();
    const antes = {
      local: valorDe(localStore, 'doc-m'),
      marcas: await marcasEnDisco(uid),
    };
    const W = {value: 'W: del otro', updatedAt: Date.now()};
    const W2 = {value: 'W2: del otro', updatedAt: W.updatedAt + 5_000};
    const aplicar = adapter.applyRemoteUpsert.bind(adapter);
    const c = caida();
    let p2: SyncEngine | null = null;
    try {
      // La muerte: W entra en la tienda local, y desde ahí nada llega a disco.
      adapter.applyRemoteUpsert = async (id, data) => {
        await aplicar(id, data);
        c.morir();
      };
      write(uid, 'doc-m', W);
      await settle();
      const alMorir = {
        murio: c.murio(),
        local: valorDe(localStore, 'doc-m'),
        marcas: await marcasEnDisco(uid),
      };
      adapter.applyRemoteUpsert = aplicar;
      c.revivir();
      p2 = new SyncEngine();
      p2.register(adapter);
      await p2.start(uid);
      await settle();
      write(uid, 'doc-m', W2);
      await settle();

      // Si en el JSON gana la marca vieja del doc (la de N1) sobre la
      // pendiente: al morir el disco dice N1, y la segunda da [W, W2].
      expect({
        antes,
        alMorir,
        conflictos: parejas(p2),
        local: valorDe(localStore, 'doc-m'),
      }).toEqual({
        // CONTROL: N1 estaba aplicada y marcada en disco.
        antes: {
          local: N1.value,
          marcas: {'test\u0000doc-m': N1.updatedAt},
        },
        alMorir: {
          murio: true,
          local: W.value,
          marcas: {'test\u0000doc-m': W.updatedAt},
        },
        conflictos: [],
        local: W2.value,
      });
    } finally {
      adapter.applyRemoteUpsert = aplicar;
      c.revivir();
      engine.stop();
      p2?.stop();
      await settle();
    }
  });

  it('R9-738: el proceso muere con la marca ya en disco y ANTES de aplicar: esa marca no hace nada; la copia vuelve, se aplica, y la segunda del otro entra por LWW', async () => {
    const uid = 'uid-738-muere-antes';
    const T = Date.now() - HOUR;
    const {engine, localStore, adapter} = await engineFor(uid, T);
    localStore.set('doc-m', {
      value: 'N',
      updatedAt: T - DAY,
    } as unknown as SyncEntity<TestEntity>);
    const W = {value: 'W: del otro', updatedAt: Date.now()};
    const W2 = {value: 'W2: del otro', updatedAt: W.updatedAt + 5_000};
    const aplicar = adapter.applyRemoteUpsert.bind(adapter);
    const c = caida();
    let p2: SyncEngine | null = null;
    try {
      c.morirTras(pairs => pairs.some(([k]) => k.startsWith('@sync_marks:')));
      // Muerto, tampoco escribe en la tienda local.
      adapter.applyRemoteUpsert = async (id, data) => {
        if (!c.murio()) await aplicar(id, data);
      };
      write(uid, 'doc-m', W);
      await settle();
      const alMorir = {
        murio: c.murio(),
        local: valorDe(localStore, 'doc-m'),
        marcas: await marcasEnDisco(uid),
      };
      adapter.applyRemoteUpsert = aplicar;
      c.revivir();
      p2 = new SyncEngine();
      p2.register(adapter);
      await p2.start(uid);
      await settle();
      const alVolver = {
        local: valorDe(localStore, 'doc-m'),
        conflictos: parejas(p2),
      };
      write(uid, 'doc-m', W2);
      await settle();

      expect({
        alMorir,
        alVolver,
        conflictos: parejas(p2),
        local: valorDe(localStore, 'doc-m'),
      }).toEqual({
        // CONTROL: murió con la marca de W en disco y N en la tienda.
        alMorir: {
          murio: true,
          local: 'N',
          marcas: {'test\u0000doc-m': W.updatedAt},
        },
        alVolver: {local: W.value, conflictos: []},
        conflictos: [],
        local: W2.value,
      });
    } finally {
      adapter.applyRemoteUpsert = aplicar;
      c.revivir();
      engine.stop();
      p2?.stop();
      await settle();
    }
  });

  it.each([
    ['con red', true],
    ['SIN RED (queda en cola)', false],
  ])(
    'R9-738: mientras la marca espera el disco edito el doc AQUÍ, %s: mi edición queda y se pregunta contra la copia del otro; no la pisa, ni sube sobre ella sin preguntar',
    async (_titulo, conRed) => {
      const uid = `uid-738-edito-${conRed}`;
      const {engine, localStore, W, espera, enEspera} =
        await copiaConLaMarcaEnEspera(uid);
      try {
        if (!conRed) engine.__setOnlineForTests(false);
        const E = {value: 'E: lo edité yo', updatedAt: Date.now() + 1};
        localStore.set('doc-m', E as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-m', E);
        await settle();
        espera.soltar();
        await settle();
        await settle();
        // `sobre`: el reloj de la copia del otro sobre la que se editó, que
        // la entrada de la cola lleva desde R9-810 (otro carril de la 207).
        // Aquí ninguno: se editó sobre N. Con la marca de W ya en memoria
        // durante la espera, la entrada decía W, la copia W se daba por vista
        // y E subía sobre ella sin preguntar (medido con los dos carriles
        // unidos, carril xS de la 207, I1).
        const alSoltar = {
          conflictos: parejas(engine),
          local: valorDe(localStore, 'doc-m'),
          cola: engine
            .__getQueueForTests()
            .filter(q => q.uid === uid)
            .map(q => [
              (q.data as Data).value,
              (q as unknown as {over?: number}).over ?? null,
            ]),
        };
        engine.__setOnlineForTests(true);
        await settle();
        await engine.__flushForTests();
        await settle();

        // Sin leer lo local otra vez tras la escritura, W pisaba E en la tienda.
        expect({
          enEspera,
          alSoltar,
          local: valorDe(localStore, 'doc-m'),
          conflictos: parejas(engine),
          nube: await nubeM(uid),
          marcas: await marcasEnDisco(uid),
        }).toEqual({
          enEspera: {retenida: true, local: 'N', delOtroEnMemoria: null},
          alSoltar: {
            conflictos: [[E.value, W.value]],
            local: E.value,
            cola: conRed ? [] : [[E.value, null]],
          },
          local: E.value,
          conflictos: [[E.value, W.value]],
          nube: E.value,
          marcas: {},
        });
      } finally {
        espera.restaurar();
        engine.stop();
        await settle();
      }
    },
  );

  it('R9-738: mientras la marca espera el disco borro el doc y la lápida SUBE: la copia del otro no resucita la fila aquí', async () => {
    const uid = 'uid-738-borro';
    const {engine, localStore, N, espera, enEspera} =
      await copiaConLaMarcaEnEspera(uid);
    try {
      localStore.delete('doc-m');
      engine.queueDelete('test', 'doc-m', N);
      await settle();
      await engine.__flushForTests();
      await settle();
      const antesDeSoltar = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        nube: await nubeM(uid),
      };
      espera.soltar();
      await settle();
      await settle();

      // Sin la guarda, W entraba sin LWW (no hay copia local): la fila volvía
      // aquí con la nube borrada.
      expect({
        enEspera,
        antesDeSoltar,
        local: valorDe(localStore, 'doc-m') ?? null,
        nube: await nubeM(uid),
        conflictos: parejas(engine),
        retenido: (await persisted(uid)).unsettled,
      }).toEqual({
        enEspera: {retenida: true, local: 'N', delOtroEnMemoria: null},
        // CONTROL: la lápida ya había subido, y nada del doc quedaba en cola.
        antesDeSoltar: {cola: 0, nube: 'N (borrada)'},
        local: null,
        nube: 'N (borrada)',
        conflictos: [],
        retenido: {},
      });
    } finally {
      espera.restaurar();
      engine.stop();
      await settle();
    }
  });

  it('R9-738 (el hueco de R9-262): mientras la marca espera el disco borro el doc SIN RED: con la lápida en cola la copia queda RETENIDA, no asentada; rechazada la lápida para siempre, la copia vuelve aquí, como en la nube', async () => {
    const uid = 'uid-738-borro-sin-red';
    const {engine, localStore, adapter, N, W, espera, enEspera} =
      await copiaConLaMarcaEnEspera(uid);
    let p2: SyncEngine | null = null;
    let reloj: jest.SpyInstance | null = null;
    try {
      engine.__setOnlineForTests(false);
      localStore.delete('doc-m');
      engine.queueDelete('test', 'doc-m', N);
      await settle();
      espera.soltar();
      await settle();
      await settle();
      const alSoltar = {
        cola: engine
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => q.id),
        local: valorDe(localStore, 'doc-m') ?? null,
        retenido: (await persisted(uid)).unsettled,
      };
      // Pasan 6 min, y otro doc mueve el cursor: el piso de la query (el
      // cursor menos 5 min) queda por encima de W. Asentada, W ya no vuelve
      // en ningún enganche.
      const luego = W.updatedAt + 6 * 60_000;
      reloj = jest.spyOn(Date, 'now').mockReturnValue(luego);
      write(uid, 'doc-z', {value: 'z', updatedAt: luego});
      await settle();
      await settle();
      engine.stop();
      await settle();
      espera.restaurar();
      p2 = await procesoNuevo(uid, adapter);
      const wEnLaQuery = floorOf(uid) <= W.updatedAt;
      // La lápida, en su último intento: el servidor la rechaza y se descarta.
      for (const q of p2.__getQueueForTests()) {
        if (q.uid !== uid) continue;
        (q as {attempts: number}).attempts = 7;
        (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
      }
      mockSetShouldFail = true;
      p2.__setOnlineForTests(true);
      await settle();
      await p2.__flushForTests();
      await settle();
      mockSetShouldFail = false;

      // Con la guarda de la propuesta de la 200 (asentar siempre que la fila
      // ya no está): `retenido: {}` al soltar, W fuera de la query, y al final
      // lo local nulo con la nube en W, para siempre.
      expect({
        enEspera,
        alSoltar,
        wEnLaQuery,
        tras: {
          avisos: p2.getState().droppedWrites,
          local: valorDe(localStore, 'doc-m') ?? null,
          nube: await nubeM(uid),
          retenido: (await persisted(uid)).unsettled,
        },
      }).toEqual({
        enEspera: {retenida: true, local: 'N', delOtroEnMemoria: null},
        alSoltar: {
          cola: ['doc-m'], // CONTROL: la lápida espera en cola
          local: null,
          retenido: {'doc-m': W.updatedAt},
        },
        wEnLaQuery: true,
        tras: {
          avisos: 1, // CONTROL: el último rechazo la descartó
          local: W.value,
          nube: W.value,
          retenido: {},
        },
      });
    } finally {
      reloj?.mockRestore();
      mockSetShouldFail = false;
      espera.restaurar();
      engine.stop();
      p2?.stop();
      await settle();
    }
  });

  it('R9-738: mientras la marca espera el disco, `stop()` y entra otra cuenta: la copia no se aplica ni se pregunta en la sesión de la otra, y su marca no pasa a las marcas de la otra', async () => {
    const uid = 'uid-738-ana';
    const otra = 'uid-738-beto';
    await AsyncStorage.setItem(`@sync_first_push_done:${otra}`, '2');
    const {engine, localStore, remoteUpsertCalls, espera, enEspera} =
      await copiaConLaMarcaEnEspera(uid);
    try {
      engine.stop();
      const arranque = engine.start(otra);
      await settle();
      espera.soltar();
      await arranque;
      await settle();
      await settle();
      // La otra cuenta recibe una copia reciente de OTRO doc: escribe sus
      // marcas, y en ellas solo va la suya.
      const B = {value: 'b: de Beto', updatedAt: Date.now()};
      write(otra, 'doc-b', B);
      await settle();
      await settle();

      expect({
        enEspera,
        cuenta: engine.getState().isActive,
        local: valorDe(localStore, 'doc-m'),
        aplicadas: remoteUpsertCalls.map(c => c.id),
        conflictos: parejas(engine),
        marcasDeLaOtra: await marcasEnDisco(otra),
      }).toEqual({
        enEspera: {retenida: true, local: 'N', delOtroEnMemoria: null},
        cuenta: true, // CONTROL: la otra cuenta entró
        local: 'N',
        aplicadas: ['doc-b'],
        conflictos: [],
        marcasDeLaOtra: {'test\u0000doc-b': B.updatedAt},
      });
    } finally {
      espera.restaurar();
      engine.stop();
      await settle();
    }
  });

  it('R9-738, el coste: un lote de 20 copias recientes del otro escribe las marcas 21 veces (una por copia, antes de aplicarla, y la del lote); 20 viejas, una sola', async () => {
    const medir = async (uid: string, base: number) => {
      const {engine, localStore} = await engineFor(uid, Date.now() - 2 * HOUR);
      const store = AsyncStorage as unknown as {multiSet: jest.Mock};
      const desde = store.multiSet.mock.calls.length;
      fireRemote(
        uid,
        Array.from({length: 20}, (_, i) => ({
          type: 'modified',
          doc: {
            id: `d${i}`,
            exists: true,
            data: () => ({value: `v${i}`, updatedAt: base + i}),
          },
        })),
      );
      for (let i = 0; i < 4; i++) await settle();
      const escriturasDeMarcas = store.multiSet.mock.calls
        .slice(desde)
        .filter(([pairs]) =>
          (pairs as Array<[string, string]>).some(([k]) =>
            k.startsWith('@sync_marks:'),
          ),
        ).length;
      const aplicadas = localStore.size;
      engine.stop();
      await settle();
      return {aplicadas, escriturasDeMarcas};
    };

    expect({
      recientes: await medir('uid-738-coste-recientes', Date.now()),
      viejas: await medir('uid-738-coste-viejas', Date.now() - HOUR),
    }).toEqual({
      recientes: {aplicadas: 20, escriturasDeMarcas: 21},
      viejas: {aplicadas: 20, escriturasDeMarcas: 1},
    });
  });

  it('R9-254: una edicion hecha mientras se hidrata la cola no la reescribe sin las entradas de disco, y no sale de memoria: con la lectura sana, fallida una vez o fallida hasta rendirse', async () => {
    const T = Date.now() - HOUR;
    /** `doc-q` espera en disco; `doc-w` se escribe sin red con la lectura de
     *  la hidratacion en vuelo (`start()` ya fijo el uid); `doc-z`, despues. */
    const caso = async (uid: string, fallos: number) => {
      const {localStore, adapter} = await enColaSinRed(uid, 'doc-q', 'q', T);
      const cola = colaIlegible(fallos);
      const netInfo = jest.requireMock('@react-native-community/netinfo')
        .default as {fetch: jest.Mock};
      netInfo.fetch.mockResolvedValueOnce({
        isConnected: false,
        isInternetReachable: false,
      });
      const p1 = new SyncEngine();
      p1.register(adapter);
      p1.__setOnlineForTests(false);
      const mio = async () =>
        (await cola.disco()).filter(e => e.uid === uid).map(e => e.id);
      try {
        const arranque = p1.start(uid);
        const w = {value: 'w', updatedAt: T + 200_000};
        localStore.set('doc-w', w as unknown as SyncEntity<TestEntity>);
        p1.queueWrite('test', 'doc-w', w);
        await arranque;
        await settle();
        const trasArranque = await mio();
        await escribir(p1, localStore, 'doc-z', 'z', T + 300_000);
        return {trasArranque, lecturas: cola.lecturas(), final: await mio()};
      } finally {
        cola.restaurar();
        p1.stop();
        await settle();
        await AsyncStorage.removeItem('@sync_queue_v1');
      }
    };
    const res = {
      legible: await caso('uid-254-legible', 0),
      dos: await caso('uid-254-dos', 2),
      tres: await caso('uid-254-tres', 3),
    };

    // Sin R9-254: el `multiSet` de doc-w reescribia el disco antes de que
    // volviera la lectura (doc-q se perdia con la lectura fallida), y la
    // hidratacion sacaba a doc-w de memoria (con la lectura sana, R9-115; con
    // la fallida, desde R9-212). Con 3 fallos se rinde, y doc-q se pierde por
    // diseno (ver `queueUnread`); doc-w no.
    expect(res).toEqual({
      legible: {
        trasArranque: ['doc-q', 'doc-w'],
        lecturas: 1, // CONTROL: la lectura no fallo
        final: ['doc-q', 'doc-w', 'doc-z'],
      },
      dos: {
        trasArranque: ['doc-q'],
        lecturas: 3, // CONTROL: la hidratacion y `start()` fallaron
        final: ['doc-q', 'doc-w', 'doc-z'],
      },
      tres: {
        trasArranque: ['doc-q'],
        lecturas: 3, // CONTROL: la de la escritura de doc-z tambien
        final: ['doc-w', 'doc-z'],
      },
    });
  });

  it('R9-254 / R9-115: el usuario reedita, mientras se hidrata la cola, el doc de una entrada de disco: sube la edicion nueva, y la nube no vuelve a la vieja, vuelva la lectura antes o despues de su ack', async () => {
    const T = Date.now() - HOUR;
    /** Sin `lenta`, la subida de la edicion nueva espera a que vuelva la
     *  lectura de la hidratacion (el caso de R9-115, con la subida en vuelo);
     *  con `lenta`, la lectura tarda. R9-198 — la edicion ya no sube y sale
     *  de la cola antes de que vuelva: espera al primer snapshot del
     *  servidor, y el listener se engancha despues de esa lectura. */
    const caso = async (uid: string, lenta: boolean) => {
      const {localStore, adapter} = await enColaSinRed(
        uid,
        'doc-x',
        'viejo',
        T,
      );
      let abrirLectura: (() => void) | null = null;
      let abrirSubida: (() => void) | null = null;
      const cola = colaIlegible(
        0,
        lenta ? new Promise<void>(r => (abrirLectura = r)) : undefined,
      );
      if (!lenta) {
        const subida = new Promise<void>(r => (abrirSubida = r));
        mockSetGate = (path, id) =>
          path === `users/${uid}/test` && id === 'doc-x' ? subida : undefined;
      }
      const p1 = new SyncEngine();
      p1.register(adapter);
      try {
        const arranque = p1.start(uid);
        const x = {value: 'nuevo', updatedAt: T + 300_000};
        localStore.set('doc-x', x as unknown as SyncEntity<TestEntity>);
        p1.queueWrite('test', 'doc-x', x);
        let enColaAlVolver: number;
        if (lenta) {
          await settle();
          enColaAlVolver = p1.__getQueueForTests().length;
          abrirLectura!();
          await arranque;
        } else {
          await arranque;
          enColaAlVolver = p1.__getQueueForTests().length;
          abrirSubida!();
        }
        await settle();
        await p1.__flushForTests();
        await settle();
        return {
          enColaAlVolver,
          subidas: mockDocSets
            .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-x')
            .map(s => (s.data as Data).value),
          nube: await nubeDe(uid, 'doc-x'),
          local: valorDe(localStore, 'doc-x'),
        };
      } finally {
        (abrirLectura as (() => void) | null)?.();
        (abrirSubida as (() => void) | null)?.();
        mockSetGate = null;
        cola.restaurar();
        p1.stop();
        await settle();
        await AsyncStorage.removeItem('@sync_queue_v1');
      }
    };
    const res = {
      rapida: await caso('uid-254-rapida', false),
      lenta: await caso('uid-254-lenta', true),
    };

    // Sin R9-254 sube tambien la vieja, despues: la nube acaba en «viejo».
    // `lenta` vigilaba la marca de lo escrito antes de la primera lectura
    // (`queueTouched`) con la edicion nueva ya fuera de la cola; desde
    // R9-198 sigue en ella cuando la lectura vuelve.
    expect(res).toEqual({
      rapida: {
        enColaAlVolver: 1, // CONTROL: la edicion nueva sigue en la cola
        subidas: ['nuevo'],
        nube: 'nuevo',
        local: 'nuevo',
      },
      lenta: {
        enColaAlVolver: 1, // CONTROL: sigue en la cola (R9-198)
        subidas: ['nuevo'],
        nube: 'nuevo',
        local: 'nuevo',
      },
    });
  });

  it('R9-260: un stop() y un start() del mismo uid con la primera lectura de la cola en vuelo no piden otra: la entrada vieja del doc reeditado no vuelve a la cola ni sube encima', async () => {
    const uid = 'uid-260';
    const T = Date.now() - HOUR;
    const {localStore, adapter} = await enColaSinRed(uid, 'doc-x', 'viejo', T);
    let abrirLectura: (() => void) | null = null;
    const cola = colaIlegible(0, new Promise<void>(r => (abrirLectura = r)));
    const p1 = new SyncEngine();
    p1.register(adapter);
    try {
      // El caso `lenta` de R9-254: la lectura de la hidratacion tarda, y la
      // edicion espera en la cola (R9-198: ya no sube antes de que vuelva).
      const arranque = p1.start(uid);
      await escribir(p1, localStore, 'doc-x', 'nuevo', T + 300_000);
      const enColaAlVolver = p1.__getQueueForTests().length;
      // La sesion pasa por nulo y vuelve (`SyncEngineContext`).
      p1.stop();
      await settle();
      const arranque2 = p1.start(uid);
      await settle();
      const lecturas = cola.lecturas();
      abrirLectura!();
      await arranque;
      await arranque2;
      await settle();
      await p1.__flushForTests();
      await settle();
      expect({
        enColaAlVolver,
        lecturas,
        subidas: mockDocSets
          .filter(s => s.path === `users/${uid}/test` && s.id === 'doc-x')
          .map(s => (s.data as Data).value),
        nube: await nubeDe(uid, 'doc-x'),
        local: valorDe(localStore, 'doc-x'),
      }).toEqual({
        enColaAlVolver: 1, // CONTROL: sigue en la cola (R9-198)
        // Sin R9-260, 2: las dos lecturas ven el disco con «viejo», y la
        // segunda union ya no lo descarta. Sube despues y la nube vuelve a el.
        lecturas: 1,
        subidas: ['nuevo'],
        nube: 'nuevo',
        local: 'nuevo',
      });
    } finally {
      (abrirLectura as (() => void) | null)?.();
      cola.restaurar();
      p1.stop();
      await settle();
      await AsyncStorage.removeItem('@sync_queue_v1');
    }
  });

  it('R9-217: con la tabla de sellos ilegible toda la sesion, d2 sube y d3 queda en cola: la entrada de d3 lleva el reloj de d2, y tras reiniciar no aparece «d mio 3 contra d mio 2»', async () => {
    const uid = 'uid-217-coste';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    const tabla = tablaIlegible(uid, Infinity);
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      await escribirD(engine, localStore, 'd mio 3', T + 250_000, false);
      engine.stop();
      await settle();
      tabla.restaurar();
      otro = await procesoNuevo(uid, adapter);

      // Pre-fix: la entrada nueva de d3 llevaba en `own` solo lo de
      // `recentAcked`, y el ack de un doc en conflicto va a `ownStamps`, que
      // esa sesion no pudo escribir: el reloj de d2 no estaba en ningun disco.
      expect({
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL: d2 subio
        tabla: await tablaDe(uid), // CONTROL: la tabla de disco no cambio
        own: otro
          .__getQueueForTests()
          .map(q => [(q.data as Data).value, (q.own ?? []).map(ts => ts - T)]),
        conflictos: parejas(otro),
      }).toEqual({
        nubeD: 'd mio 2',
        tabla: ['doc-c'],
        own: [['d mio 3', [200_000]]],
        conflictos: [],
      });
    } finally {
      tabla.restaurar();
      otro?.stop();
    }
  });

  it('R9-217: Beto escribe el mismo doc antes de enganchar: su entrada no lleva el reloj de una escritura de Ana', async () => {
    // Vigila el «por uid» de los relojes de una entrada; no mide una
    // consecuencia para el usuario. Tras el `stop()`, `ownStamps` todavia es
    // el de la sesion de Ana hasta que Beto engancha la coleccion.
    const ana = 'uid-217-ana';
    const beto = 'uid-217-beto';
    const {engine, localStore, T} = await dosConflictos(ana);
    await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
    engine.stop();
    await settle();
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    const arranque = engine.start(beto);
    engine.queueWrite('test', 'doc-d', {value: 'de beto', updatedAt: T});
    const entrada = engine
      .__getQueueForTests()
      .filter(q => q.uid === beto)
      .map(q => [q.id, (q.own ?? []).map(ts => ts - T)]);
    await arranque;
    await settle();

    expect({
      nubeAna: await nubeDe(ana, 'doc-d'), // CONTROL: d2 de Ana subio
      entrada,
    }).toEqual({nubeAna: 'd mio 2', entrada: [['doc-d', []]]});
    engine.stop();
  });

  it('R9-226: la misma cuenta, con la tabla de sellos ilegible: d2 sube en una sesion, y d3 se escribe en la siguiente del mismo proceso antes de enganchar: no aparece «d mio 3 contra d mio 2»', async () => {
    // La app hace `stop()` + `start()` de la misma cuenta en el mismo
    // proceso (el tick de auth del arranque en frio, un `deleteAccount` que
    // falla).
    const uid = 'uid-226-misma';
    const {engine, localStore, adapter, T} = await dosConflictos(uid);
    engine.stop();
    const tabla = tablaIlegible(uid, Infinity);
    const vistos = new Set<string>();
    engine.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    let otro: SyncEngine | null = null;
    try {
      await engine.start(uid);
      await settle();
      await escribirD(engine, localStore, 'd mio 2', T + 200_000, true);
      engine.stop();
      await settle();
      const arranque = engine.start(uid);
      const d3 = {value: 'd mio 3', updatedAt: T + 250_000};
      localStore.set('doc-d', d3 as unknown as SyncEntity<TestEntity>);
      mockSetShouldFail = true;
      engine.queueWrite('test', 'doc-d', d3);
      const entrada = engine
        .__getQueueForTests()
        .map(q => [q.id, (q.own ?? []).map(ts => ts - T)]);
      await arranque;
      await settle();
      mockSetShouldFail = false;
      engine.stop();
      await settle();
      tabla.restaurar();
      otro = await procesoNuevo(uid, adapter);

      // Pre-fix: la guarda de R9-217 pedia que el doc fuera conflicto de la
      // sesion, y tras el `stop()` no lo era: la entrada de d3 no llevaba el
      // reloj de d2, y el enganche cambio el mapa por la tabla, que no lo
      // tiene: «d mio 3 | d mio 2» en la sesion 2 y tras reiniciar. `vistos`
      // mira solo doc-d: el «lo mio 3 | lo mio 2» de doc-c es el coste
      // aceptado de R9-208 (la tabla ilegible toda la sesion), con y sin
      // este arreglo.
      expect({
        nubeD: await nubeDe(uid, 'doc-d'), // CONTROL: d2 subio
        tabla: await tablaDe(uid), // CONTROL: la tabla no tiene doc-d
        entrada,
        vistos: [...vistos].filter(v => v.startsWith('d mio 3')),
        conflictos: parejas(otro),
      }).toEqual({
        nubeD: 'd mio 2',
        tabla: ['doc-c'],
        entrada: [['doc-d', [200_000]]],
        vistos: [],
        conflictos: [],
      });
    } finally {
      mockSetShouldFail = false;
      tabla.restaurar();
      otro?.stop();
      engine.stop();
    }
  });

  it('R9-226: en un proceso nuevo, una edicion del doc en conflicto escrita antes de enganchar no lleva sellos: la tabla de la sesion anterior dice que L2 es mia', async () => {
    // Vigila S32-table (el sello de L2 llega a la tabla) y S32-load (el
    // enganche la carga) en el unico caso en que son lo unico que lo dice: la
    // entrada nueva no lleva el reloj (el proceso no tiene mapa).
    const uid = 'uid-226-antes';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    const L2 = {value: 'lo mio 2', updatedAt: T + 120_000};
    localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L2);
    await settle();
    await engine.__flushForTests();
    await settle();
    engine.stop();
    await settle();
    const nube = await nubeDe(uid, 'doc-c');
    const tabla1 = await tablaDe(uid);
    const netInfo = jest.requireMock('@react-native-community/netinfo')
      .default as {fetch: jest.Mock};
    netInfo.fetch.mockResolvedValueOnce({
      isConnected: false,
      isInternetReachable: false,
    });
    const e2 = new SyncEngine();
    e2.register(adapter);
    // Sin red, como el telefono: L3 queda en cola.
    e2.__setOnlineForTests(false);
    const vistos = new Set<string>();
    e2.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(`${c.localVersion.value}|${c.remoteVersion.value}`),
      ),
    );
    let otro: SyncEngine | null = null;
    try {
      const arranque = e2.start(uid);
      const L3 = {value: 'lo mio 3', updatedAt: T + 180_000};
      localStore.set('doc-c', L3 as unknown as SyncEntity<TestEntity>);
      e2.queueWrite('test', 'doc-c', L3);
      const entrada = e2
        .__getQueueForTests()
        .map(q => [q.id, (q.own ?? []).map(ts => ts - T)]);
      await arranque;
      await settle();
      e2.stop();
      await settle();
      otro = await procesoNuevo(uid, adapter);

      expect({
        nube, // CONTROL: L2 subio
        tabla1, // CONTROL: su sello llego a la tabla
        entrada, // CONTROL: la entrada de L3 no lleva sellos
        vistos: [...vistos],
        conflictos: parejas(otro),
      }).toEqual({
        nube: 'lo mio 2',
        tabla1: ['doc-c'],
        entrada: [['doc-c', []]],
        vistos: [],
        conflictos: [],
      });
    } finally {
      otro?.stop();
      e2.stop();
    }
  });

  // ---- R9-216 — el respaldo del otro con una escritura mia de este proceso ----

  /** R9-216 — este telefono sube W1 sin conflicto (su eco llega); despues,
   *  conflicto «lo mio» contra «lo suyo». */
  async function w1YConflicto(uid: string) {
    const T = Date.now() - HOUR;
    const w = await engineFor(uid, T);
    const W1 = {value: 'w1 mio', updatedAt: T + 10_000};
    w.localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
    w.engine.queueWrite('test', 'doc-c', W1);
    await settle();
    await w.engine.__flushForTests();
    await settle();
    const nubeW1 = await nubeDe(uid, 'doc-c');
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    w.localStore.set('doc-c', L as unknown as SyncEntity<TestEntity>);
    write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
    await settle();
    // CONTROL: W1 subio, y el conflicto existe.
    expect({nubeW1, conflictos: parejas(w.engine)}).toEqual({
      nubeW1: 'w1 mio',
      conflictos: [['lo mio', 'lo suyo']],
    });
    return {...w, T, W1};
  }

  it('R9-216: con el conflicto en memoria, el otro restaura un respaldo con W1, que subi yo en este proceso: pasa a ser «su version», y keepTheirs deja local y nube en W1', async () => {
    const uid = 'uid-216-pendiente';
    const {engine, localStore, W1} = await w1YConflicto(uid);
    // El otro restaura su respaldo: W1, con su reloj, vuelve a la nube.
    write(uid, 'doc-c', {...W1});
    await settle();
    const suya = parejas(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();

    // Pre-fix: `recentAcked` decia «mia» a toda copia con el reloj de W1: el
    // respaldo se tomaba por el eco de W1, «su version» seguia «lo suyo», y
    // keepTheirs dejaba local «lo suyo» y nube W1.
    expect({
      suya,
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      suya: [['lo mio', 'w1 mio']],
      local: 'w1 mio',
      nube: 'w1 mio',
    });
    engine.stop();
  });

  it('R9-216: el otro restaura con la app cerrada un respaldo con W1, que subi yo en este proceso, y la cuenta vuelve a enganchar en el mismo proceso: el conflicto retenido se muestra', async () => {
    const uid = 'uid-216-retenida';
    const {engine, localStore, W1} = await w1YConflicto(uid);
    engine.stop();
    await settle();
    write(uid, 'doc-c', {...W1});
    await settle();
    await engine.start(uid);
    await settle();

    // Pre-fix: la rama retenida tomaba el respaldo por una copia propia mas
    // vieja y lo asentaba por LWW: sin conflicto, la marca fuera de disco,
    // «lo mio» solo en este telefono (nada en cola) y W1 en la nube.
    expect({
      nube: await nubeDe(uid, 'doc-c'), // CONTROL
      cola: engine.__getQueueForTests().map(q => q.id), // CONTROL
      conflictos: parejas(engine),
      marca: Object.keys((await persisted(uid)).unsettled),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      nube: 'w1 mio',
      cola: [],
      conflictos: [['lo mio', 'w1 mio']],
      marca: ['doc-c'],
      local: 'lo mio',
    });
    engine.stop();
  });

  it.each<['pendiente' | 'retenida']>([['pendiente'], ['retenida']])(
    'R9-222: el eco de W1 no llega (stop() en el mismo tick del set); con la sesion cerrada el otro escribe R, y al volver hay conflicto; el otro restaura un respaldo con W1 (rama %s): pasa a ser «su version»',
    async rama => {
      const uid = `uid-222-sineco-${rama}`;
      const T = Date.now() - HOUR;
      const {engine, localStore} = await engineFor(uid, T);
      const W1 = {value: 'w1 mio', updatedAt: T + 10_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      // El `set` de W1 ya salio (queueWrite -> flush -> set, sincronico): el
      // ack llega igual, y el eco, tras desuscribir, no.
      engine.stop();
      await settle();
      const ecosW1 = mockDelivered.filter(
        d => d.path === `users/${uid}/test` && d.id === 'doc-c',
      ).length;
      const nubeW1 = await nubeDe(uid, 'doc-c');
      localStore.set('doc-c', {
        value: 'lo mio',
        updatedAt: T + 60_000,
      } as unknown as SyncEntity<TestEntity>);
      write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 65_000});
      await settle();
      await engine.start(uid);
      await settle();
      const antes = parejas(engine);
      if (rama === 'retenida') {
        engine.stop();
        await settle();
      }
      write(uid, 'doc-c', {...W1});
      await settle();
      if (rama === 'retenida') {
        await engine.start(uid);
        await settle();
      }
      const suya = parejas(engine);
      await engine.resolveConflict('test__doc-c', 'keepTheirs');
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: `noteEcho` tomaba el respaldo por el eco de W1 (la primera
      // copia con su reloj): «su version» seguia «lo suyo» y keepTheirs dejaba
      // local «lo suyo» y nube W1 (pendiente), o el conflicto se asentaba en
      // silencio con «lo mio» solo en este telefono (retenida).
      expect({
        ecosW1, // CONTROL: el eco de W1 no llego
        nubeW1, // CONTROL: W1 subio
        antes, // CONTROL
        suya,
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        ecosW1: 0,
        nubeW1: 'w1 mio',
        antes: [['lo mio', 'lo suyo']],
        suya: [['lo mio', 'w1 mio']],
        local: 'w1 mio',
        nube: 'w1 mio',
      });
      engine.stop();
    },
  );

  it('R9-220: W1 sube; W2 se rechaza hasta rendirse y la reversion trae W1 en otro objeto, y la cuenta vuelve a enganchar: no aparece «w2 contra w1»', async () => {
    const uid = 'uid-220-rendirse';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    const publicadas = new Set<string>();
    engine.subscribe(st =>
      publicadas.add(
        JSON.stringify(
          st.conflicts.map(c => [c.localVersion.value, c.remoteVersion.value]),
        ),
      ),
    );
    const W1 = {value: 'w1 mio', updatedAt: T + 10_000};
    localStore.set('doc-r', W1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-r', W1);
    await settle();
    await engine.__flushForTests();
    await settle();
    // W2, 10 s despues: el servidor la rechaza hasta que el motor se rinde.
    mockSetShouldFail = true;
    const W2 = {value: 'w2 mio', updatedAt: T + 20_000};
    localStore.set('doc-r', W2 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-r', W2);
    await settle();
    const realNow = Date.now();
    const nowSpy = jest.spyOn(Date, 'now');
    for (let i = 1; i <= 10; i++) {
      if (engine.__getQueueForTests().length === 0) break;
      nowSpy.mockReturnValue(realNow + i * HOUR);
      await engine.__flushForTests();
      await settle();
    }
    nowSpy.mockRestore();
    mockSetShouldFail = false;
    await settle();
    const revertidas = mockDelivered.filter(
      d => d.id === 'doc-r' && d.via === 'revert',
    ).length;
    const dropped = engine.getState().droppedWrites;
    engine.stop();
    await settle();
    await engine.start(uid);
    await settle();

    // Pre-fix: solo el objeto del eco de W1 era «mio» por su reloj, y la
    // reversion y el enganche la entregan en otro: «w2 mio» contra «w1 mio»,
    // con marca. Lo que queda es el aviso de R9-33 (W2 no subio).
    expect({
      revertidas: revertidas > 0, // CONTROL: la reversion trajo W1
      dropped, // CONTROL: el motor se rindio
      publicadas: [...publicadas],
      conflictos: parejas(engine),
      local: localStore.get('doc-r')?.value,
      nube: await nubeDe(uid, 'doc-r'),
    }).toEqual({
      revertidas: true,
      dropped: 1,
      publicadas: ['[]'],
      conflictos: [],
      local: 'w2 mio',
      nube: 'w1 mio',
    });
    engine.stop();
  });

  it.each<['pendiente' | 'retenida']>([['pendiente'], ['retenida']])(
    'R9-223: con L2 ya en cola (lleva el reloj de W1), el otro escribe R y despues restaura un respaldo con W1 (rama %s): pasa a ser «su version»',
    async rama => {
      const uid = `uid-223-cola-${rama}`;
      const T = Date.now() - HOUR;
      const {engine, localStore} = await engineFor(uid, T);
      const W1 = {value: 'w1 mio', updatedAt: T + 10_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      await settle();
      await engine.__flushForTests();
      await settle();
      // Otra subida tarda en confirmarse: L2 espera detras, en la cola.
      let soltar: () => void = () => {};
      const puerta = new Promise<void>(r => (soltar = r));
      mockSetGate = (_p, id) => (id === 'otro' ? puerta : undefined);
      const O = {value: 'otro', updatedAt: T + 61_000};
      localStore.set('otro', O as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'otro', O);
      await settle();
      const L2 = {value: 'lo mio 2', updatedAt: T + 70_000};
      localStore.set('doc-c', L2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L2);
      await settle();
      const ownDeL2 = async () => {
        const raw = await AsyncStorage.getItem('@sync_queue_v1');
        return (JSON.parse(raw ?? '[]') as PendingWrite[])
          .filter(q => q.id === 'doc-c')
          .map(q => (q.own ?? []).map(t => t - T));
      };
      const ownAntes = await ownDeL2();
      write(uid, 'doc-c', {value: 'lo suyo', updatedAt: T + 75_000});
      await settle();
      const antes = parejas(engine);
      const ownTrasR = await ownDeL2();
      if (rama === 'retenida') {
        engine.stop();
        await settle();
      }
      write(uid, 'doc-c', {...W1});
      await settle();
      if (rama === 'retenida') {
        await engine.start(uid);
        await settle();
      }
      const suya = parejas(engine);
      await engine.resolveConflict('test__doc-c', 'keepTheirs');
      await settle();
      soltar();
      mockSetGate = null;
      await settle();
      await engine.__flushForTests();
      await settle();

      // Pre-fix: el `own` de L2 decia «mio» al respaldo. Pendiente: «su
      // version» seguia «lo suyo», y keepTheirs la subia encima del respaldo.
      // Retenida: el conflicto se asentaba en silencio y L2 subia despues
      // (keepMine sin que el usuario eligiera).
      expect({
        ownAntes, // CONTROL: L2 llevaba W1, en disco
        antes, // CONTROL
        ownTrasR,
        suya,
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        ownAntes: [[10_000]],
        antes: [['lo mio 2', 'lo suyo']],
        ownTrasR: [[]],
        suya: [['lo mio 2', 'w1 mio']],
        local: 'w1 mio',
        nube: 'w1 mio',
      });
      engine.stop();
    },
  );

  it.each<['pendiente' | 'nuevo']>([['pendiente'], ['nuevo']])(
    'R9-224: con el doc en conflicto subo W3 (su sello queda en `ownStamps`) y L4 espera en la cola; el otro escribe R2 y despues restaura un respaldo con W3 (rama %s): pasa a ser «su version»',
    async rama => {
      const uid = `uid-224-sellos-${rama}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
      const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
      localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W3);
      await settle();
      await engine.__flushForTests();
      await settle();
      // Otra subida tarda en confirmarse: L4 espera detras, en la cola. Con
      // lo local en W3, un respaldo con W3 es su eco (mismo reloj que lo
      // local) y la retirada no decide nada.
      let soltar: () => void = () => {};
      const puerta = new Promise<void>(r => (soltar = r));
      mockSetGate = (_p, id) => (id === 'otro' ? puerta : undefined);
      const O = {value: 'otro', updatedAt: T + 111_000};
      localStore.set('otro', O as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'otro', O);
      await settle();
      const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
      localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L4);
      await settle();
      const sellos = (
        (
          engine as unknown as {ownStamps: Map<string, Map<string, number[]>>}
        ).ownStamps
          .get('test')
          ?.get('doc-c') ?? []
      ).map(t => t - T);
      write(uid, 'doc-c', {value: 'r2 suyo', updatedAt: T + 120_000});
      await settle();
      const antes = parejas(engine);
      // Lo que encuentra un proceso que muere ahora, sin `stop()`.
      const enDisco = (
        (
          JSON.parse(
            (await AsyncStorage.getItem(`@sync_own_test:${uid}`)) ?? '{}',
          ) as Record<string, number[]>
        )['doc-c'] ?? []
      ).map(t => t - T);
      let e2: SyncEngine = engine;
      if (rama === 'pendiente') {
        write(uid, 'doc-c', {...W3});
        await settle();
      } else {
        engine.stop();
        await settle();
        write(uid, 'doc-c', {...W3});
        await settle();
        e2 = await procesoNuevo(uid, adapter);
      }
      const suya = parejas(e2);
      const local = localStore.get('doc-c')?.value;
      const nube = await nubeDe(uid, 'doc-c');
      soltar();
      mockSetGate = null;
      await settle();

      // Pre-fix: el sello de W3 decia «mio» al respaldo (la entrada de L4 ya
      // no: R9-223). Pendiente: «su version» seguia R2. Proceso nuevo (el
      // sello esta en disco): el conflicto retenido se asentaba en silencio,
      // con L4 en la cola para subir encima del respaldo.
      expect({
        sellos, // CONTROL: W3 subio con el doc en conflicto
        antes, // CONTROL
        enDisco,
        suya,
        local,
        nube,
      }).toEqual({
        sellos: [110_000],
        antes: [['lo mio', 'r2 suyo']],
        enDisco: [],
        suya:
          rama === 'pendiente'
            ? [['lo mio', 'w3 mio']]
            : [['lo mio 4', 'w3 mio']],
        local: 'lo mio 4',
        nube: 'w3 mio',
      });
      e2.stop();
    },
  );

  it.each<['pendiente' | 'nuevo']>([['pendiente'], ['nuevo']])(
    'R9-238: con el doc en conflicto subo W3 y L4 espera en la cola; el otro escribe R2 con su reloj atrasado (sale de la query y llega por la LECTURA del `removed`) y despues restaura un respaldo con W3 (rama %s): pasa a ser «su version»',
    async rama => {
      const uid = `uid-238-lectura-${rama}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
      const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
      localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W3);
      await settle();
      await engine.__flushForTests();
      await settle();
      // Otra subida tarda en confirmarse: L4 espera detras, en la cola.
      let soltar: () => void = () => {};
      const puerta = new Promise<void>(r => (soltar = r));
      mockSetGate = (_p, id) => (id === 'otro' ? puerta : undefined);
      const O = {value: 'otro', updatedAt: T + 111_000};
      localStore.set('otro', O as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'otro', O);
      await settle();
      const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
      localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L4);
      await settle();
      const desde = mockDelivered.length;
      write(uid, 'doc-c', {value: 'r2 suyo', updatedAt: T - 20 * 60_000});
      await settle();
      const entregas = mockDelivered
        .slice(desde)
        .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
        .map(d => `${d.type}:${d.via}`);
      const antes = parejas(engine);
      // Lo que encuentra un proceso que muere ahora, sin `stop()`.
      const enDisco = {
        sellos: (
          (
            JSON.parse(
              (await AsyncStorage.getItem(`@sync_own_test:${uid}`)) ?? '{}',
            ) as Record<string, number[]>
          )['doc-c'] ?? []
        ).map(t => t - T),
        own: (
          JSON.parse(
            (await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]',
          ) as PendingWrite[]
        )
          .filter(q => q.id === 'doc-c')
          .map(q => (q.own ?? []).map(t => t - T)),
      };
      let e2: SyncEngine = engine;
      if (rama === 'pendiente') {
        write(uid, 'doc-c', {...W3});
        await settle();
      } else {
        engine.stop();
        await settle();
        write(uid, 'doc-c', {...W3});
        await settle();
        e2 = await procesoNuevo(uid, adapter);
      }
      const suya = parejas(e2);
      const local = localStore.get('doc-c')?.value;
      const nube = await nubeDe(uid, 'doc-c');
      soltar();
      mockSetGate = null;
      await settle();

      // Pre-fix: la retirada de R9-223 y R9-224 solo pasaba en el callback
      // del listener, y R2 llego por la lectura: el sello de W3 y el `own` de
      // L4 decian «mio» al respaldo. Pendiente: «su version» seguia R2.
      // Proceso nuevo (los dos en disco): el conflicto retenido se asentaba en
      // silencio, con L4 en la cola para subir encima del respaldo.
      expect({
        entregas, // CONTROL: R2 llego como `removed`
        antes, // CONTROL: la lectura encontro R2
        enDisco,
        suya,
        local,
        nube,
      }).toEqual({
        entregas: ['removed:fire'],
        antes: [['lo mio', 'r2 suyo']],
        enDisco: {sellos: [], own: [[]]},
        suya:
          rama === 'pendiente'
            ? [['lo mio', 'w3 mio']]
            : [['lo mio 4', 'w3 mio']],
        local: 'lo mio 4',
        nube: 'w3 mio',
      });
      e2.stop();
    },
  );

  it.each<['pendiente' | 'nuevo']>([['pendiente'], ['nuevo']])(
    'R9-239: con el doc en conflicto subo W2 y W3, y el otro restaura un respaldo con W2 sin escribir nada antes (rama %s): pasa a ser «su version»',
    async rama => {
      const uid = `uid-239-directo-${rama}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
      for (const [value, dt] of [
        ['w2', 100_000],
        ['w3 mio', 110_000],
      ] as const) {
        const w = {value, updatedAt: T + dt};
        localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', w);
        await settle();
        await engine.__flushForTests();
        await settle();
      }
      const nubeW3 = await nubeDe(uid, 'doc-c');
      let e2: SyncEngine = engine;
      if (rama === 'pendiente') {
        write(uid, 'doc-c', {value: 'w2', updatedAt: T + 100_000});
        await settle();
      } else {
        engine.stop();
        await settle();
        write(uid, 'doc-c', {value: 'w2', updatedAt: T + 100_000});
        await settle();
        e2 = await procesoNuevo(uid, adapter);
      }
      const suya = parejas(e2);
      if (rama === 'pendiente') {
        await e2.resolveConflict('test__doc-c', 'keepTheirs');
        await settle();
        await e2.__flushForTests();
        await settle();
      }

      // Pre-fix: `ownStamps` guardaba los sellos de todos los acks del doc, y
      // el de W2 decia «mio» al respaldo. Pendiente: «su version» seguia «lo
      // suyo», y keepTheirs la subia encima del respaldo. Proceso nuevo (los
      // sellos estan en disco): el conflicto se asentaba en silencio, con
      // local W3 y nube W2.
      expect({
        nubeW3, // CONTROL: W3 subio
        suya,
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      }).toEqual({
        nubeW3: 'w3 mio',
        suya: rama === 'pendiente' ? [['lo mio', 'w2']] : [['w3 mio', 'w2']],
        local: rama === 'pendiente' ? 'w2' : 'w3 mio',
        nube: 'w2',
      });
      e2.stop();
    },
  );

  it('R9-236: el conflicto retenido se asienta con una copia MIA (el enganche entrega W3, igual a lo local); despues subo L4, y el otro restaura un respaldo con W3: dentro de los 30 s, «lo mio 4» contra «w3 mio»', async () => {
    const uid = 'uid-236-fsettle';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const mia = async (w: Data) => {
      localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', w);
      await settle();
      await engine.__flushForTests();
      await settle();
    };
    const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
    await mia(W3);
    // La misma cuenta vuelve a enganchar: sin ninguna copia ajena, el enganche
    // entrega W3 y el conflicto retenido se asienta por LWW.
    engine.stop();
    await settle();
    await engine.start(uid);
    await settle();
    const tras = {
      conflictos: parejas(engine),
      marca: Object.keys((await persisted(uid)).unsettled),
    };
    await mia({value: 'lo mio 4', updatedAt: T + 115_000});
    write(uid, 'doc-c', {...W3});
    await settle();

    // Pre-fix (sin soltar los sellos al asentarse): el sello de W3 decia
    // «mio» al respaldo: sin conflicto, con local L4 y nube W3 en silencio.
    expect({
      tras, // CONTROL: el conflicto se asento
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      tras: {conflictos: [], marca: []},
      conflictos: [['lo mio 4', 'w3 mio']],
      local: 'lo mio 4',
      nube: 'w3 mio',
    });
    engine.stop();
  });

  it('R9-236: con la cadena de lotes ocupada, keepTheirs sube R encima de W3, y el otro restaura un respaldo con W3 antes de que se procese el eco de la resolucion: dentro de los 30 s, «lo suyo» contra «w3 mio»', async () => {
    const uid = 'uid-236-fresolve';
    const T = Date.now() - 100_000;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
    const W3 = {value: 'w3 mio', updatedAt: T + 90_000};
    localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W3);
    await settle();
    await engine.__flushForTests();
    await settle();
    // La cadena de lotes queda ocupada: el eco de la resolucion llega y espera.
    let abrir!: () => void;
    const gate = new Promise<void>(r => (abrir = r));
    const getLocal = adapter.getLocal.bind(adapter);
    adapter.getLocal = async id => {
      if (id === 'docX') await gate;
      return getLocal(id);
    };
    write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
    await flush();
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    await engine.__flushForTests();
    await settle();
    const tras = {
      cola: engine.__getQueueForTests().length,
      nube: await nubeDe(uid, 'doc-c'),
      docX: localStore.get('docX')?.value ?? null,
    };
    write(uid, 'doc-c', {...W3});
    await flush();
    abrir();
    await settle();
    await settle();

    // Sin soltar los sellos al resolver: el eco de la resolucion, que los
    // suelta al asentar el doc, esperaba la cadena; el sello de W3 decia
    // «mio» al respaldo, sin conflicto, con local «lo suyo» y nube W3.
    expect({
      tras, // CONTROL: R subio y la cadena seguia ocupada
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      tras: {cola: 0, nube: 'lo suyo', docX: null},
      conflictos: [['lo suyo', 'w3 mio']],
      local: 'lo suyo',
      nube: 'w3 mio',
    });
    engine.stop();
  });

  it('R9-229: con dos tablas de sellos que fallan SIEMPRE, la relectura no entra en bucle: la escritura sale sin ellas', async () => {
    const uid = 'uid-229-bucle';
    const T = Date.now() - HOUR;
    const pares = [
      ['test', 'doc-a'],
      ['test2', 'doc-b'],
    ] as const;
    for (const [c, id] of pares) {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey(c, uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey(c, uid),
        JSON.stringify({[id]: T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_${c}:${uid}`,
        JSON.stringify([id]),
      );
    }
    const a = makeAdapter({getMaterialFields: () => ['value']});
    const b = makeAdapter({
      collection: 'test2',
      getMaterialFields: () => ['value'],
    });
    for (const [[c, id], local] of [
      [pares[0], a.localStore],
      [pares[1], b.localStore],
    ] as const) {
      local.set(id, {
        value: `${id} mio`,
        updatedAt: T + 60_000,
      } as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/${c}`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {
          type: 'modified',
          doc: {
            id,
            exists: true,
            data: () => ({value: `${id} suyo`, updatedAt: T + 65_000}),
          },
        },
      ]);
    }
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realImpl = getItemMock.getMockImplementation()!;
    let lecturas = 0;
    getItemMock.mockImplementation((k: string) => {
      if (!/^@sync_own_test2?:/.test(k)) return realImpl(k);
      lecturas += 1;
      if (lecturas >= 60) return new Promise(() => undefined);
      return Promise.reject(new Error('disco'));
    });
    const e = new SyncEngine();
    try {
      e.register(a.adapter);
      e.register(b.adapter);
      await e.start(uid);
      await settle();
      const enganche = lecturas;
      const Wa = {value: 'a mio 2', updatedAt: T + 200_000};
      const Wb = {value: 'b mio 2', updatedAt: T + 200_000};
      a.localStore.set('doc-a', Wa as unknown as SyncEntity<TestEntity>);
      b.localStore.set('doc-b', Wb as unknown as SyncEntity<TestEntity>);
      e.queueWrite('test', 'doc-a', Wa);
      e.queueWrite('test2', 'doc-b', Wb);
      await settle();
      await e.__flushForTests();
      for (let i = 0; i < 6; i++) await settle();

      // Pre-fix (la rama `waiting` sin su `return`): cada escritura volvia a
      // pedir las relecturas, y estas a escribir, un bucle caliente que mataba
      // jest por memoria. A partir de la lectura 60 la relectura no vuelve
      // nunca: el bucle se detiene ahi. Solo 60 lecturas son el bucle: 0, 2 o
      // 4 son otros defectos (la tabla leida con otra clave, la relectura
      // cortada antes), con sus pruebas. Las 5 son las de hoy, sin margen: todo
      // corre en microtareas o `setImmediate`.
      expect({
        enganche, // CONTROL: el enganche leyo las dos tablas, y fallaron
        conflictos: parejas(e), // CONTROL
        lecturas,
        cola: e.__getQueueForTests().map(q => q.id),
      }).toEqual({
        enganche: 2,
        conflictos: [
          ['doc-a mio', 'doc-a suyo'],
          ['doc-b mio', 'doc-b suyo'],
        ],
        lecturas: 5,
        cola: [],
      });
    } finally {
      getItemMock.mockImplementation(realImpl);
      e.stop();
    }
  });

  it('R9-237: W0 y W1 suben sin conflicto, y el otro restaura un respaldo con W0, una escritura mia MAS VIEJA de este proceso: dentro de los 30 s, «w1 mio» contra «w0 mio»', async () => {
    const uid = 'uid-237-viejo';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    const W0 = {value: 'w0 mio', updatedAt: T + 10_000};
    for (const w of [W0, {value: 'w1 mio', updatedAt: T + 20_000}]) {
      localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', w);
      await settle();
      await engine.__flushForTests();
      await settle();
    }
    const nubeW1 = await nubeDe(uid, 'doc-c');
    // El otro restaura su respaldo: W0, con su reloj, vuelve a la nube.
    write(uid, 'doc-c', {...W0});
    await settle();

    // Pre-fix: `recentAcked` tenia los relojes de todos los acks del doc (el
    // de W0 por su ack y por el `own` de la entrada de W1): el respaldo pasaba
    // por «mio», sin conflicto, con local W1 y nube W0 en silencio.
    expect({
      nubeW1, // CONTROL: W1 subio
      conflictos: parejas(engine),
      local: localStore.get('doc-c')?.value,
      nube: await nubeDe(uid, 'doc-c'),
    }).toEqual({
      nubeW1: 'w1 mio',
      conflictos: [['w1 mio', 'w0 mio']],
      local: 'w1 mio',
      nube: 'w0 mio',
    });
    engine.stop();
  });

  // R9-242 — W1 queda en vuelo y el usuario edita W2: la entrada de W2 lleva
  // en su `own` el reloj de W1 y el de W0. Sin red, W1 se confirma, y la
  // entrada sigue esperando. `mio`: el otro restaura W0; `otro` (CONTROL): lo
  // mismo con el reloj del otro (+1 ms). Los dos tienen que dar lo mismo.
  it('R9-242: W1 sube en vuelo mientras edito W2, y sin red W2 espera en la cola; el otro restaura un respaldo con W0: dentro de los 30 s, «w2 mio» contra «w0 mio»', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-242-${modo}`;
      const {engine, localStore} = await engineFor(uid, T);
      const W0 = {value: 'w0 mio', updatedAt: T + 10_000};
      localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W0);
      await settle();
      await engine.__flushForTests();
      await settle();
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      let n = 0;
      mockSetGate = (_p, id) =>
        id === 'doc-c' && n++ === 0 ? puerta : undefined;
      for (const w of [
        {value: 'w1 mio', updatedAt: T + 20_000},
        {value: 'w2 mio', updatedAt: T + 30_000},
      ]) {
        localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', w);
        await settle();
      }
      engine.__setOnlineForTests(false);
      abrir();
      await settle();
      const nubeW1 = await nubeDe(uid, 'doc-c');
      const own = engine
        .__getQueueForTests()
        .map(q => (q.own ?? []).map(t => t - T));
      write(uid, 'doc-c', {
        ...W0,
        updatedAt: W0.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const conflictos = parejas(engine);
      mockSetGate = null;
      engine.__setOnlineForTests(true);
      await settle();
      await engine.__flushForTests();
      await settle();
      const r = {
        nubeW1, // CONTROL: W1 subio
        own,
        conflictos,
        // W2 sube con el conflicto a la vista: keepTheirs lo deshace (R9-161).
        alFinal: [parejas(engine), await nubeDe(uid, 'doc-c')],
      };
      engine.stop();
      return r;
    };

    // Pre-fix: el ack de W1 no tocaba la entrada que la reemplazo, y su `own`
    // seguia en [W0, W1]: el respaldo con W0 pasaba por «mio» por la cola, sin
    // conflicto, y al volver la red W2 subia encima sin que nadie eligiera.
    const esperado = {
      nubeW1: 'w1 mio',
      own: [[20_000]],
      conflictos: [['w2 mio', 'w0 mio']],
      alFinal: [[['w2 mio', 'w0 mio']], 'w2 mio'],
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-242 — lo mismo con el doc en conflicto: W2 sube (sello [W2]), W3 queda
  // en vuelo y el usuario edita W4 (`own` [W2, W3]). Sin red, W3 se confirma
  // (sello [W3]). El otro restaura W2 (`mio`) o lo mismo con su reloj (+1 ms,
  // `otro`, CONTROL); despues keepTheirs, y la red vuelve.
  it('R9-242: con el doc en conflicto, W3 sube en vuelo mientras edito W4, y sin red W4 espera; el otro restaura un respaldo con W2: pasa a ser «su version», y keepTheirs deja local y nube en W2', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-242-conflicto-${modo}`;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore} = await conflictFor(uid, T, L, R);
      const W2 = {value: 'w2', updatedAt: T + 100_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      await engine.__flushForTests();
      await settle();
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      let n = 0;
      mockSetGate = (_p, id) =>
        id === 'doc-c' && n++ === 0 ? puerta : undefined;
      for (const w of [
        {value: 'w3 mio', updatedAt: T + 110_000},
        {value: 'w4 mio', updatedAt: T + 115_000},
      ]) {
        localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', w);
        await settle();
      }
      engine.__setOnlineForTests(false);
      abrir();
      await settle();
      const nubeW3 = await nubeDe(uid, 'doc-c');
      const own = engine
        .__getQueueForTests()
        .map(q => (q.own ?? []).map(t => t - T));
      write(uid, 'doc-c', {
        ...W2,
        updatedAt: W2.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const suya = parejas(engine);
      await engine.resolveConflict('test__doc-c', 'keepTheirs');
      await settle();
      mockSetGate = null;
      engine.__setOnlineForTests(true);
      await settle();
      await engine.__flushForTests();
      await settle();
      const r = {
        nubeW3, // CONTROL: W3 subio
        own,
        suya,
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      };
      engine.stop();
      return r;
    };

    // Pre-fix: la entrada de W4 seguia con `own` [W2, W3], y el respaldo con
    // W2 pasaba por «mio» por la cola: «su version» seguia «lo suyo», y
    // keepTheirs la subia encima del respaldo.
    const esperado = {
      nubeW3: 'w3 mio',
      own: [[110_000]],
      suya: [['lo mio', 'w2']],
      local: 'w2',
      nube: 'w2',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-234 — el proceso anterior dejo doc-c en conflicto retenido, el sello de
  // W3 en la tabla y L4 en la cola. Este arranca sin red y no puede leer la
  // tabla; el enganche trae R2 a doc-c (ajena: retira). `L4 sube`: L4 se
  // confirma (sello [L4]) y su escritura relee la tabla. `otro conflicto`: L4
  // no toca reintentar, y la subida de Ld (doc-d, tambien en conflicto) relee
  // la tabla. Despues el otro restaura W3 (`mio`), o lo mismo con su reloj
  // (+1 ms, `otro`, CONTROL). Los dos tienen que dar lo mismo.
  it.each<['L4 sube' | 'otro conflicto']>([['L4 sube'], ['otro conflicto']])(
    'R9-234: con la tabla de sellos ilegible al enganchar, el enganche trae R2 y despues se relee la tabla (%s): el sello de W3 no vuelve, y el respaldo con W3 pasa a ser «su version»',
    async variante => {
      const T = Date.now() - HOUR;
      const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
      const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
      const Ld = {value: 'd mio 2', updatedAt: T + 120_000};
      const otroDoc = variante === 'otro conflicto';
      const caso = async (modo: 'mio' | 'otro') => {
        const uid = `uid-234-${otroDoc ? 'd' : 'l4'}-${modo}`;
        const docs = otroDoc ? ['doc-c', 'doc-d'] : ['doc-c'];
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
        await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
        await AsyncStorage.setItem(
          unsettledStorageKey('test', uid),
          JSON.stringify(Object.fromEntries(docs.map(d => [d, T + 65_000]))),
        );
        await AsyncStorage.setItem(
          `@sync_conflicted_test:${uid}`,
          JSON.stringify(docs),
        );
        await AsyncStorage.setItem(
          `@sync_own_test:${uid}`,
          JSON.stringify({'doc-c': [W3.updatedAt]}),
        );
        const entrada = (id: string, data: Data) => ({
          uid,
          collection: 'test',
          id,
          data: {...data, deleted: false, deletedAt: null},
          queuedAt: 0,
          attempts: 0,
        });
        await AsyncStorage.setItem(
          '@sync_queue_v1',
          JSON.stringify([
            ...(otroDoc ? [entrada('doc-d', Ld)] : []),
            {
              ...entrada('doc-c', L4),
              own: [W3.updatedAt],
              ...(otroDoc ? {attempts: 1, lastAttemptAt: Date.now()} : {}),
            },
          ]),
        );
        const fx = makeAdapter({getMaterialFields: () => ['value']});
        fx.localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
        if (otroDoc) {
          fx.localStore.set('doc-d', Ld as unknown as SyncEntity<TestEntity>);
        }
        const nube = [
          {id: 'doc-c', data: {value: 'r2 suyo', updatedAt: T + 112_000}},
          {id: 'doc-d', data: {value: 'd suyo', updatedAt: T + 65_000}},
        ].filter(d => docs.includes(d.id));
        (
          mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
            __fire: (changes: unknown[]) => void;
          }
        ).__fire(
          nube.map(d => ({
            type: 'modified',
            doc: {id: d.id, exists: true, data: () => d.data},
          })),
        );
        const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
        const realImpl = getItemMock.getMockImplementation()!;
        let lecturas = 0;
        getItemMock.mockImplementation((k: string) => {
          if (k !== `@sync_own_test:${uid}`) return realImpl(k);
          lecturas += 1;
          if (lecturas === 1) return Promise.reject(new Error('disco'));
          return realImpl(k);
        });
        const e = new SyncEngine();
        try {
          e.register(fx.adapter);
          const netInfo = jest.requireMock('@react-native-community/netinfo')
            .default as {fetch: jest.Mock};
          netInfo.fetch.mockResolvedValueOnce({
            isConnected: false,
            isInternetReachable: false,
          });
          await e.start(uid);
          await settle();
          const enganche = parejas(e);
          e.__setOnlineForTests(true);
          await settle();
          await e.__flushForTests();
          await settle();
          await settle();
          const interno = e as unknown as {
            ownStamps: Map<string, Map<string, number[]>>;
          };
          const sellos = Object.fromEntries(
            [...(interno.ownStamps.get('test') ?? new Map()).entries()].map(
              ([k, v]) => [k, (v as number[]).map(t => t - T)],
            ),
          );
          const releida = lecturas;
          write(uid, 'doc-c', {
            ...W3,
            updatedAt: W3.updatedAt + (modo === 'otro' ? 1 : 0),
          });
          await settle();
          return {
            enganche, // CONTROL: R2 llego al enganchar
            releida, // CONTROL: la tabla se leyo otra vez
            sellos,
            conflictos: parejas(e),
            nube: await nubeDe(uid, 'doc-c'),
          };
        } finally {
          getItemMock.mockImplementation(realImpl);
          e.stop();
        }
      };

      // Pre-fix: la relectura unia el sello de disco de doc-c con el de
      // memoria (L4 sube: [W3, L4]), o lo traia aunque una copia del otro lo
      // hubiera retirado (otro conflicto: [W3]); el respaldo con W3 pasaba por
      // «mio», y «su version» seguia R2, una copia que la nube ya no tenia.
      const dd = otroDoc ? [['d mio 2', 'd suyo']] : [];
      const esperado = {
        enganche: [['lo mio 4', 'r2 suyo'], ...dd],
        releida: 2,
        sellos: otroDoc ? {'doc-d': [120_000]} : {'doc-c': [115_000]},
        conflictos: [['lo mio 4', 'w3 mio'], ...dd],
        nube: 'w3 mio',
      };
      expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
        mio: esperado,
        otro: esperado,
      });
    },
  );

  // R9-243 — la prueba de R9-238 (rama pendiente) con la cadena de lotes
  // ocupada por otro doc: W3 sellado y L4 en la cola. El otro escribe R2 bajo
  // el piso (llega como `removed` y espera) y restaura un respaldo con W3
  // (llega y espera). `mio`: el respaldo con W3; `otro` (CONTROL): lo mismo
  // con su reloj (+1 ms). Los dos tienen que dar lo mismo.
  it('R9-243: con la cadena de lotes ocupada, el otro escribe R2 bajo el piso y restaura un respaldo con W3 antes de que se procese el `removed`: pasa a ser «su version»', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-243-${modo}`;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
      const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
      localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W3);
      await settle();
      await engine.__flushForTests();
      await settle();
      // Otra subida tarda en confirmarse: L4 espera detras, en la cola.
      let soltar: () => void = () => {};
      const puerta = new Promise<void>(r => (soltar = r));
      mockSetGate = (_p, id) => (id === 'otro' ? puerta : undefined);
      const O = {value: 'otro', updatedAt: T + 111_000};
      localStore.set('otro', O as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'otro', O);
      await settle();
      const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
      localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L4);
      await settle();
      // La cadena de lotes queda ocupada: el de docX espera su lectura local.
      let abrir!: () => void;
      const gate = new Promise<void>(r => (abrir = r));
      const getLocal = adapter.getLocal.bind(adapter);
      adapter.getLocal = async id => {
        if (id === 'docX') await gate;
        return getLocal(id);
      };
      write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
      await flush();
      const desde = mockDelivered.length;
      write(uid, 'doc-c', {value: 'r2 suyo', updatedAt: T - 20 * 60_000});
      await settle();
      write(uid, 'doc-c', {
        ...W3,
        updatedAt: W3.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const antes = {
        entregas: mockDelivered
          .slice(desde)
          .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
          .map(d => `${d.type}:${d.via}`),
        docX: localStore.get('docX')?.value ?? null,
      };
      abrir();
      await settle();
      await settle();
      const r = {
        antes, // CONTROL: R2 (`removed`) y el respaldo llegaron y esperan
        suya: parejas(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      };
      soltar();
      mockSetGate = null;
      await settle();
      engine.stop();
      return r;
    };

    // Pre-fix: la retirada de R9-238 corria al PROCESAR la lectura del
    // `removed`, y el respaldo, que llego antes, se juzgo «mio» al llegar (el
    // sello de W3 seguia): la lectura lo encontraba a el, y «su version»
    // seguia «lo suyo», una copia que la nube ya no tenia.
    const esperado = {
      antes: {entregas: ['removed:fire', 'modified:fire'], docX: null},
      suya: [['lo mio', 'w3 mio']],
      local: 'lo mio 4',
      nube: 'w3 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  it('R9-243: con el doc en conflicto, W1 sube; restauro mi respaldo bajo el piso y el servidor lo rechaza: su eco (`removed`, con W1) no retira mis relojes, y la reversion con W1 no pasa a ser «su version»', async () => {
    const uid = 'uid-243-vuelo';
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const {engine, localStore} = await conflictFor(uid, T, L, R);
    const vistos: string[] = [];
    engine.subscribe(st =>
      vistos.push(
        ...st.conflicts.map(
          c => `${c.localVersion.value}|${c.remoteVersion.value}`,
        ),
      ),
    );
    const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
    localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W1);
    await settle();
    await engine.__flushForTests();
    await settle();
    const desde = mockDelivered.length;
    // importBackup: local y cola con el updatedAt del archivo, bajo el piso.
    const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
    localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
    mockSetShouldFail = true;
    engine.queueWrite('test', 'doc-c', W0);
    await settle();
    mockSetShouldFail = false;

    // Sin la excepcion: el eco de W0 llega con W0 en vuelo y trae W1 (la
    // ultima copia que casaba), y se tomaba por una escritura del otro que
    // saca el doc de la query: retiraba el sello de W1, y la reversion del
    // rechazo, con W1, pasaba a ser «su version».
    expect({
      entregas: mockDelivered // CONTROL: el eco de W0 y la reversion
        .slice(desde)
        .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
        .map(d => `${d.type}:${d.via}`),
      suya: parejas(engine),
      fantasma: vistos.filter(v => v.endsWith('|w1 mio')),
    }).toEqual({
      entregas: ['removed:echo', 'added:revert'],
      suya: [['lo mio', 'lo suyo']],
      fantasma: [],
    });
    engine.stop();
  });

  // R9-246 / R9-247 — W1 sube (recentAcked [W1]); W2 sale y queda en vuelo,
  // y el otro escribe R2 bajo el piso (la vista lleva W2 encima: no llega
  // nada). El servidor rechaza W2, y la reversion es un `removed` que trae W2
  // (el payload rechazado) y vuelve a R2. Retira la llegada (W1 no esta bajo
  // el piso, R9-247) o, sin ella, la lectura, que ve R2 (R9-238): la prueba
  // de las dos juntas con la cadena libre. Despues el otro restaura un
  // respaldo con W1 (`mio`), o lo mismo con su reloj (+1 ms, `otro`,
  // CONTROL). Los dos tienen que dar lo mismo.
  it('R9-246: sin conflicto, W1 sube; el servidor rechaza W2 con R2 del otro bajo el piso (la reversion vuelve a R2), y el otro restaura un respaldo con W1: dentro de los 30 s, «w2 mio» contra «w1 mio»', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-246-lectura-${modo}`;
      const {engine, localStore} = await engineFor(uid, T);
      const W1 = {value: 'w1 mio', updatedAt: T + 20_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      await settle();
      await engine.__flushForTests();
      await settle();
      let rechazar!: (e: Error) => void;
      const puerta = new Promise<void>((_r, j) => (rechazar = j));
      let n = 0;
      mockSetGate = (_p, id) =>
        id === 'doc-c' && n++ === 0 ? puerta : undefined;
      const W2 = {value: 'w2 mio', updatedAt: T + 30_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      const desde = mockDelivered.length;
      write(uid, 'doc-c', {value: 'r2 suyo', updatedAt: T - 20 * 60_000});
      await settle();
      rechazar(new Error('permission-denied'));
      await settle();
      mockSetGate = null;
      const rechazo = {
        entregas: mockDelivered
          .slice(desde)
          .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
          .map(d => `${d.type}:${d.via}`),
        nube: await nubeDe(uid, 'doc-c'),
        cola: engine
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => `${String((q.data as Data).value)}:${q.attempts}`),
      };
      write(uid, 'doc-c', {
        ...W1,
        updatedAt: W1.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const r = {
        rechazo, // CONTROL: solo llego la reversion, y la nube quedo en R2
        conflictos: parejas(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      };
      engine.stop();
      return r;
    };

    // Sin las dos retiradas, recentAcked seguia en [W1]: el respaldo con W1
    // pasaba por «mio», sin conflicto, y W2 subiria encima.
    const esperado = {
      rechazo: {
        entregas: ['removed:revert'],
        nube: 'r2 suyo',
        cola: ['w2 mio:1'],
      },
      conflictos: [['w2 mio', 'w1 mio']],
      local: 'w2 mio',
      nube: 'w1 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-246 — la retirada de la LECTURA de un `removed` (R9-238), sola: el
  // `removed` sintetico de R9-186 no trae copia, y la llegada no retira nada.
  // El proceso anterior dejo doc-c en conflicto retenido con la marca de
  // relectura (la lectura de su `removed` fallo), el sello de W3 en la tabla
  // y L4 en la cola. La retirada de la llegada escribe la tabla en el mismo
  // turno, antes de que falle la lectura: el sello sigue ahi si esa escritura
  // esperaba la relectura de la tabla de otra coleccion cuando el proceso
  // murio, si fallo, o si esta tabla no se pudo leer en ese proceso. La
  // nube tiene R2 del otro, bajo el piso. Este arranca sin red, y el enganche
  // lee doc-c: encuentra R2. Despues el otro restaura un respaldo con W3
  // (`mio`), o lo mismo con su reloj (+1 ms, `otro`, CONTROL).
  it('R9-246: el enganche relee un conflicto retenido y encuentra R2 del otro bajo el piso; despues el otro restaura un respaldo con W3: pasa a ser «su version»', async () => {
    const T = Date.now() - HOUR;
    const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
    const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
    const R2 = {value: 'r2 suyo', updatedAt: T - 20 * 60_000};
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-246-releer-${modo}`;
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({'doc-c': T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_test:${uid}`,
        JSON.stringify(['doc-c']),
      );
      await AsyncStorage.setItem(
        `@sync_reread_test:${uid}`,
        JSON.stringify(['doc-c']),
      );
      await AsyncStorage.setItem(
        `@sync_own_test:${uid}`,
        JSON.stringify({'doc-c': [W3.updatedAt]}),
      );
      await AsyncStorage.setItem(
        '@sync_queue_v1',
        JSON.stringify([
          {
            uid,
            collection: 'test',
            id: 'doc-c',
            data: {...L4, deleted: false, deletedAt: null},
            queuedAt: 0,
            attempts: 0,
          },
        ]),
      );
      const fx = makeAdapter({getMaterialFields: () => ['value']});
      fx.localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => R2}},
      ]);
      const e = new SyncEngine();
      try {
        e.register(fx.adapter);
        const netInfo = jest.requireMock('@react-native-community/netinfo')
          .default as {fetch: jest.Mock};
        netInfo.fetch.mockResolvedValueOnce({
          isConnected: false,
          isInternetReachable: false,
        });
        await e.start(uid);
        await settle();
        await settle();
        const enganche = {
          conflictos: parejas(e),
          cola: e.__getQueueForTests().filter(q => q.uid === uid).length,
        };
        write(uid, 'doc-c', {
          ...W3,
          updatedAt: W3.updatedAt + (modo === 'otro' ? 1 : 0),
        });
        await settle();
        return {
          enganche, // CONTROL: la relectura encontro R2, y L4 sigue en la cola
          suya: parejas(e),
          local: fx.localStore.get('doc-c')?.value,
          nube: await nubeDe(uid, 'doc-c'),
        };
      } finally {
        e.stop();
      }
    };

    // Sin la retirada de la lectura, el sello de W3 seguia: el respaldo con W3
    // pasaba por «mio», y «su version» seguia R2, una copia que la nube ya no
    // tenia (keepTheirs la subiria encima del respaldo).
    const esperado = {
      enganche: {conflictos: [['lo mio 4', 'r2 suyo']], cola: 1},
      suya: [['lo mio 4', 'w3 mio']],
      local: 'lo mio 4',
      nube: 'w3 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-246 — la guarda de memoria de la relectura (R9-234), sola, en el orden
  // de R9-230: el proceso anterior dejo doc-c en conflicto retenido, el sello
  // de W3 en la tabla y L4 en la cola, sin `own`. La nube tiene W3. Este
  // arranca sin red y no puede leer la tabla: el enganche entrega MI W3, que
  // no reconoce, y lo retira. L4 sube (sello [L4]) antes de que vuelva la
  // relectura, que espera; el otro restaura un respaldo con W3 (`mio`), o lo
  // mismo con su reloj (+1 ms, `otro`, CONTROL), y la app se reinicia.
  it('R9-246: con la tabla de sellos ilegible, el enganche retira mi W3; L4 sube antes de que vuelva la relectura, y el otro restaura un respaldo con W3: tras reiniciar, el conflicto «lo mio 4» contra «w3 mio» sigue', async () => {
    const T = Date.now() - HOUR;
    const W3 = {value: 'w3 mio', updatedAt: T + 110_000};
    const L4 = {value: 'lo mio 4', updatedAt: T + 115_000};
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-246-mem-${modo}`;
      let soltar!: () => void;
      const puertaLectura = new Promise<void>(r => (soltar = r));
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({'doc-c': T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_test:${uid}`,
        JSON.stringify(['doc-c']),
      );
      await AsyncStorage.setItem(
        `@sync_own_test:${uid}`,
        JSON.stringify({'doc-c': [W3.updatedAt]}),
      );
      await AsyncStorage.setItem(
        '@sync_queue_v1',
        JSON.stringify([
          {
            uid,
            collection: 'test',
            id: 'doc-c',
            data: {...L4, deleted: false, deletedAt: null},
            queuedAt: 0,
            attempts: 0,
          },
        ]),
      );
      const fx = makeAdapter({getMaterialFields: () => ['value']});
      fx.localStore.set('doc-c', L4 as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => W3}},
      ]);
      const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
      const realImpl = getItemMock.getMockImplementation()!;
      let lecturas = 0;
      getItemMock.mockImplementation((k: string) => {
        if (k !== `@sync_own_test:${uid}`) return realImpl(k);
        lecturas += 1;
        if (lecturas === 1) return Promise.reject(new Error('disco'));
        if (lecturas === 2) return puertaLectura.then(() => realImpl(k));
        return realImpl(k);
      });
      const e = new SyncEngine();
      try {
        e.register(fx.adapter);
        const netInfo = jest.requireMock('@react-native-community/netinfo')
          .default as {fetch: jest.Mock};
        netInfo.fetch.mockResolvedValueOnce({
          isConnected: false,
          isInternetReachable: false,
        });
        await e.start(uid);
        await settle();
        const enganche = {
          conflictos: parejas(e),
          own: e.__getQueueForTests().map(q => q.own ?? []),
        };
        e.__setOnlineForTests(true);
        await settle();
        await e.__flushForTests();
        await settle();
        await settle();
        soltar();
        await settle();
        await settle();
        const releida = {
          lecturas,
          cola: e.__getQueueForTests().length,
          nube: await nubeDe(uid, 'doc-c'),
        };
        write(uid, 'doc-c', {
          ...W3,
          updatedAt: W3.updatedAt + (modo === 'otro' ? 1 : 0),
        });
        await settle();
        const suya = parejas(e);
        e.stop();
        await e.start(uid);
        await settle();
        await settle();
        return {
          enganche, // CONTROL: mi W3 llego al enganchar, y L4 no lo nombra
          releida, // CONTROL: L4 subio y la tabla se leyo otra vez
          suya,
          conflictos: parejas(e),
          marca: Object.keys((await persisted(uid)).unsettled),
          local: fx.localStore.get('doc-c')?.value,
          nube: await nubeDe(uid, 'doc-c'),
        };
      } finally {
        getItemMock.mockImplementation(realImpl);
        e.stop();
      }
    };

    // Sin la guarda de memoria, la relectura unia el sello de disco de W3 con
    // el de L4 ([W3, L4]): el respaldo con W3 pasaba por «mio», asentaba el
    // doc, y tras reiniciar el conflicto desaparecia en silencio (local «lo
    // mio 4», nube «w3 mio», nada en la cola).
    const esperado = {
      enganche: {conflictos: [['lo mio 4', 'w3 mio']], own: [[]]},
      releida: {lecturas: 2, cola: 0, nube: 'lo mio 4'},
      suya: [['lo mio 4', 'w3 mio']],
      conflictos: [['lo mio 4', 'w3 mio']],
      marca: ['doc-c'],
      local: 'lo mio 4',
      nube: 'w3 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-245 — W1 sube (sin conflicto, o con el doc en conflicto); el usuario
  // restaura su respaldo W0, con el updatedAt del archivo (bajo el piso), y el
  // servidor lo rechaza una vez: la reversion trae W1, mia y mas nueva que lo
  // local, con W0 esperando en la cola. Despues la app se reinicia y W0 se
  // reintenta, ya aceptado. `rechazo`, o el mismo respaldo aceptado a la
  // primera (`sin rechazo`, CONTROL): los dos tienen que terminar igual.
  it.each<['sin conflicto' | 'con conflicto']>([
    ['sin conflicto'],
    ['con conflicto'],
  ])(
    'R9-245: (%s) W1 sube y restauro mi respaldo bajo el piso, que el servidor rechaza: la reversion con W1 no entra en lo local ni es conflicto, y tras reiniciar y reintentar, lo local y la nube quedan en mi respaldo',
    async variante => {
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const enConflicto = variante === 'con conflicto';
      const caso = async (modo: 'rechazo' | 'sin rechazo') => {
        const uid = `uid-245-${enConflicto ? 'c' : 's'}-${modo}`;
        const {engine, localStore} = enConflicto
          ? await conflictFor(uid, T, L, R)
          : await engineFor(uid, T);
        const vistos: string[] = [];
        engine.subscribe(st =>
          vistos.push(
            ...st.conflicts.map(
              c => `${c.localVersion.value}|${c.remoteVersion.value}`,
            ),
          ),
        );
        const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
        localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', W1);
        await settle();
        await engine.__flushForTests();
        await settle();
        // importBackup: local y cola con el updatedAt del archivo.
        const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
        localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
        mockSetShouldFail = modo === 'rechazo';
        engine.queueWrite('test', 'doc-c', W0);
        await settle();
        mockSetShouldFail = false;
        const subida = {
          cola: engine
            .__getQueueForTests()
            .filter(q => q.uid === uid)
            .map(q => q.attempts),
          nube: await nubeDe(uid, 'doc-c'),
        };
        const tras = {
          suya: parejas(engine),
          local: localStore.get('doc-c')?.value,
        };
        engine.stop();
        await engine.start(uid);
        await settle();
        const reinicio = {
          suya: parejas(engine),
          local: localStore.get('doc-c')?.value,
        };
        for (const q of engine.__getQueueForTests()) {
          (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
        }
        await engine.__flushForTests();
        await settle();
        const r = {
          subida, // CONTROL: con el rechazo, W0 espera y la nube sigue en W1
          tras,
          reinicio,
          mioContraMio: vistos.filter(
            v => v.endsWith('|w1 mio') || v.endsWith('|mi respaldo'),
          ),
          alFinal: {
            cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
            suya: parejas(engine),
            local: localStore.get('doc-c')?.value,
            nube: await nubeDe(uid, 'doc-c'),
          },
        };
        engine.stop();
        return r;
      };

      // Pre-fix: la reversion con W1 (mas nueva que el respaldo) entraba por
      // LWW, y el reintento de W0 dejaba lo local en «w1 mio» y la nube en «mi
      // respaldo», para siempre. Con el conflicto, tras reiniciar la rama del
      // conflicto retenido la tomaba por el otro: «mi respaldo» contra «w1
      // mio», que seguia despues del reintento.
      const esperado = (modo: 'rechazo' | 'sin rechazo') => ({
        subida:
          modo === 'rechazo'
            ? {cola: [1], nube: 'w1 mio'}
            : {cola: [], nube: 'mi respaldo'},
        tras: {
          suya: enConflicto ? [['lo mio', 'lo suyo']] : [],
          local: 'mi respaldo',
        },
        reinicio: {suya: [], local: 'mi respaldo'},
        mioContraMio: [],
        alFinal: {cola: 0, suya: [], local: 'mi respaldo', nube: 'mi respaldo'},
      });
      expect({
        rechazo: await caso('rechazo'),
        sinRechazo: await caso('sin rechazo'),
      }).toEqual({
        rechazo: esperado('rechazo'),
        sinRechazo: esperado('sin rechazo'),
      });
    },
  );

  // R9-247 — la prueba de la lectura de R9-246 con la cadena de lotes ocupada
  // por otro doc: W1 sube; W2 queda en vuelo y el otro escribe R2 bajo el
  // piso; el servidor rechaza W2. La reversion (`removed`, con W2) y el
  // respaldo del otro con W1 (`mio`), o con su reloj (+1 ms, `otro`,
  // CONTROL), llegan y esperan. Los dos tienen que dar lo mismo.
  it('R9-247: con la cadena de lotes ocupada, el servidor rechaza W2 con R2 del otro bajo el piso, y el otro restaura un respaldo con W1 antes de que se procese la reversion: dentro de los 30 s, «w2 mio» contra «w1 mio»', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-247-${modo}`;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const W1 = {value: 'w1 mio', updatedAt: T + 20_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      await settle();
      await engine.__flushForTests();
      await settle();
      // La cadena de lotes queda ocupada: el de docX espera su lectura local.
      let abrir!: () => void;
      const gate = new Promise<void>(r => (abrir = r));
      const getLocal = adapter.getLocal.bind(adapter);
      adapter.getLocal = async id => {
        if (id === 'docX') await gate;
        return getLocal(id);
      };
      write(uid, 'docX', {value: 'x', updatedAt: T + 50_000});
      await flush();
      let rechazar!: (e: Error) => void;
      const puerta = new Promise<void>((_r, j) => (rechazar = j));
      let n = 0;
      mockSetGate = (_p, id) =>
        id === 'doc-c' && n++ === 0 ? puerta : undefined;
      const W2 = {value: 'w2 mio', updatedAt: T + 30_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      const desde = mockDelivered.length;
      write(uid, 'doc-c', {value: 'r2 suyo', updatedAt: T - 20 * 60_000});
      await settle();
      rechazar(new Error('permission-denied'));
      await settle();
      mockSetGate = null;
      write(uid, 'doc-c', {
        ...W1,
        updatedAt: W1.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const antes = {
        entregas: mockDelivered
          .slice(desde)
          .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
          .map(d => `${d.type}:${d.via}`),
        docX: localStore.get('docX')?.value ?? null,
      };
      abrir();
      await settle();
      await settle();
      const r = {
        antes, // CONTROL: la reversion y el respaldo llegaron y esperan
        conflictos: parejas(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      };
      engine.stop();
      return r;
    };

    // Pre-fix: la reversion trae W2 (el payload rechazado) y no retiraba al
    // llegar; la retirada era de la lectura, y al procesarla ya encontraba el
    // respaldo, que se habia juzgado «mio» al llegar (recentAcked seguia en
    // [W1]): sin conflicto, y W2 subiria encima del respaldo del otro.
    const esperado = {
      antes: {entregas: ['removed:revert', 'modified:fire'], docX: null},
      conflictos: [['w2 mio', 'w1 mio']],
      local: 'w2 mio',
      nube: 'w1 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // R9-248 — la prueba de R9-190 (mi respaldo W0 bajo el piso, con el
  // conflicto retenido; W0 se confirma: sello [W0]) con el rechazo de W2 en su
  // octavo intento, que la DESCARTA de la cola (`descarta`), o el rechazo de
  // siempre, que la deja esperando (`rechaza`, CONTROL). La reversion es un
  // `removed` que trae W2 y vuelve a W0. Los dos tienen que dar lo mismo.
  it('R9-248: con el doc en conflicto, mi respaldo bajo el piso sube y el servidor rechaza W2 por ultima vez (la descarta): la reversion no retira el sello de mi respaldo, y no aparece «lo mio contra lo mio»', async () => {
    const T = Date.now() - HOUR;
    const L = {value: 'lo mio', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const caso = async (modo: 'descarta' | 'rechaza') => {
      const uid = `uid-248-${modo}`;
      const {engine, localStore} = await conflictFor(uid, T, L, R);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      // importBackup: local y cola con el updatedAt del archivo, bajo el piso.
      const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
      localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W0);
      await settle();
      const interno = engine as unknown as {
        ownStamps: Map<string, Map<string, number[]>>;
      };
      const sellos = () =>
        (interno.ownStamps.get('test')?.get('doc-c') ?? []).map(t => t - T);
      engine.__setOnlineForTests(false);
      const W2 = {value: 'lo mio nuevo', updatedAt: T + 300_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      if (modo === 'descarta') {
        for (const q of engine.__getQueueForTests()) {
          if (q.uid !== uid) continue;
          // MAX_RETRY_ATTEMPTS (8) - 1: este rechazo es el ultimo.
          (q as {attempts: number}).attempts = 7;
          (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
        }
      }
      const desde = mockDelivered.length;
      mockSetShouldFail = true;
      engine.__setOnlineForTests(true);
      await settle();
      await engine.__flushForTests();
      await settle();
      mockSetShouldFail = false;
      const enSesion = {
        entregas: mockDelivered // CONTROL: el eco de W2 y la reversion
          .slice(desde)
          .filter(d => d.path === `users/${uid}/test` && d.id === 'doc-c')
          .map(d => `${d.type}:${d.via}`),
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        sellos: sellos(),
        suya: parejas(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
        marca: await persisted(uid),
      };
      engine.stop();
      await engine.start(uid);
      await settle();
      const r = {
        enSesion,
        tras: parejas(engine),
        fantasma: vistos.filter(v => v.endsWith('|mi respaldo')),
      };
      engine.stop();
      return r;
    };

    // Pre-fix: descartada W2, la reversion ya no era «mia» por la cola y
    // retiraba al llegar el sello de W0; la lectura encontraba W0, que ya no
    // era «mio», y la marca pasaba a el: «lo mio | mi respaldo» en la sesion y
    // «lo mio nuevo | mi respaldo» tras reiniciar.
    const esperado = (modo: 'descarta' | 'rechaza') => ({
      enSesion: {
        entregas: ['added:echo', 'removed:revert'],
        cola: modo === 'descarta' ? 0 : 1,
        sellos: [-2 * DAY],
        suya: [['lo mio', 'lo suyo']],
        local: 'lo mio nuevo',
        nube: 'mi respaldo',
        marca: {unsettled: {}, conflicted: []},
      },
      tras: [],
      fantasma: [],
    });
    expect({
      descarta: await caso('descarta'),
      rechaza: await caso('rechaza'),
    }).toEqual({descarta: esperado('descarta'), rechaza: esperado('rechaza')});
  });

  // R9-251 — la guarda `ownUnread` de R9-247: el proceso anterior dejo doc-c en
  // conflicto retenido con la marca de relectura, el sello de mi respaldo W0
  // en la tabla (la nube es W0, bajo el piso) y W2 en la cola. Este arranca
  // sin red y no puede leer la tabla (la relectura espera): el enganche lee
  // W0, no lo reconoce, y doc-c queda en conflicto EN MEMORIA. El servidor
  // rechaza W2; la reversion (`removed`, con W2) vuelve a W0. Despues el ack
  // de Wd (doc-d, en conflicto) dispara la relectura, que vuelve DESPUES de
  // las dos retiradas, y la app se reinicia sin red. `mio`, o la nube con la
  // misma copia y +1 ms, que la tabla no tiene (`otro`, CONTROL: es del otro,
  // y el conflicto sigue).
  it('R9-251: con la tabla de sellos ilegible y doc-c en conflicto, el servidor rechaza W2 (la reversion vuelve a mi respaldo bajo el piso) y la relectura vuelve despues: tras reiniciar, mi respaldo no es «su version»', async () => {
    const T = Date.now() - HOUR;
    const W2 = {value: 'lo mio nuevo', updatedAt: T + 300_000};
    const Ld = {value: 'ld mio', updatedAt: T + 200_000};
    const Rd = {value: 'rd suyo', updatedAt: T + 210_000};
    const Wd = {value: 'wd mio', updatedAt: T + 400_000};
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-251-${modo}`;
      const sello = T - 2 * DAY;
      const W0 = {
        value: 'mi respaldo',
        updatedAt: sello + (modo === 'otro' ? 1 : 0),
      };
      let soltar!: () => void;
      const puerta = new Promise<void>(r => (soltar = r));
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({'doc-c': T + 65_000}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_test:${uid}`,
        JSON.stringify(['doc-c']),
      );
      await AsyncStorage.setItem(
        `@sync_reread_test:${uid}`,
        JSON.stringify(['doc-c']),
      );
      await AsyncStorage.setItem(
        `@sync_own_test:${uid}`,
        JSON.stringify({'doc-c': [sello]}),
      );
      await AsyncStorage.setItem(
        '@sync_queue_v1',
        JSON.stringify([
          {
            uid,
            collection: 'test',
            id: 'doc-c',
            data: {...W2, deleted: false, deletedAt: null},
            queuedAt: 0,
            attempts: 0,
          },
        ]),
      );
      const fx = makeAdapter({getMaterialFields: () => ['value']});
      fx.localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      fx.localStore.set('doc-d', Ld as unknown as SyncEntity<TestEntity>);
      (
        mockMakeCollection(`users/${uid}/test`) as MockCollRef & {
          __fire: (changes: unknown[]) => void;
        }
      ).__fire([
        {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => W0}},
      ]);
      const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
      const realImpl = getItemMock.getMockImplementation()!;
      let lecturas = 0;
      getItemMock.mockImplementation((k: string) => {
        if (k !== `@sync_own_test:${uid}`) return realImpl(k);
        lecturas += 1;
        if (lecturas === 1) return Promise.reject(new Error('disco'));
        if (lecturas === 2) return puerta.then(() => realImpl(k));
        return realImpl(k);
      });
      const e = new SyncEngine();
      const conflictos = () =>
        e
          .__getConflictsForTests()
          .map(
            c =>
              `${c.docId}: ${c.localVersion.value} | ${c.remoteVersion.value}`,
          );
      const tabla = async () => {
        const raw = (await realImpl(`@sync_own_test:${uid}`)) as string | null;
        const t = raw ? (JSON.parse(raw) as Record<string, number[]>) : {};
        return Object.fromEntries(
          Object.entries(t).map(([id, v]) => [id, v.map(x => x - T)]),
        );
      };
      const netInfo = jest.requireMock('@react-native-community/netinfo')
        .default as {fetch: jest.Mock};
      try {
        e.register(fx.adapter);
        netInfo.fetch.mockResolvedValueOnce({
          isConnected: false,
          isInternetReachable: false,
        });
        await e.start(uid);
        await settle();
        await settle();
        const enganche = conflictos();
        write(uid, 'doc-d', Rd);
        await settle();
        mockSetShouldFail = true;
        e.__setOnlineForTests(true);
        await settle();
        await e.__flushForTests();
        await settle();
        await settle();
        mockSetShouldFail = false;
        const rechazo = {lecturas, nube: await nubeDe(uid, 'doc-c')};
        fx.localStore.set('doc-d', Wd as unknown as SyncEntity<TestEntity>);
        e.queueWrite('test', 'doc-d', Wd);
        await settle();
        await e.__flushForTests();
        await settle();
        const ack = lecturas;
        e.__setOnlineForTests(false);
        soltar();
        await settle();
        await settle();
        const relectura = await tabla();
        e.stop();
        netInfo.fetch.mockResolvedValueOnce({
          isConnected: false,
          isInternetReachable: false,
        });
        await e.start(uid);
        await settle();
        await settle();
        return {
          enganche, // CONTROL: el conflicto esta en memoria
          rechazo, // CONTROL: la relectura todavia no empezo
          ack, // CONTROL: el ack de Wd la disparo
          relectura,
          tras: conflictos(),
          local: fx.localStore.get('doc-c')?.value,
        };
      } finally {
        getItemMock.mockImplementation(realImpl);
        e.stop();
      }
    };

    // Sin la guarda, la reversion retiraba al llegar y anotaba en `ownRetired`
    // el reloj de W2, que ninguna tabla tiene: la relectura descartaba el
    // sello de W0, la tabla se reescribia sin doc-c, y tras reiniciar mi
    // respaldo era «su version» (como en `otro`).
    const esperado = (modo: 'mio' | 'otro') => ({
      enganche: ['doc-c: lo mio nuevo | mi respaldo'],
      rechazo: {lecturas: 1, nube: 'mi respaldo'},
      ack: 2,
      relectura:
        modo === 'mio'
          ? {'doc-c': [-2 * DAY], 'doc-d': [400_000]}
          : {'doc-d': [400_000]},
      tras: modo === 'mio' ? [] : ['doc-c: lo mio nuevo | mi respaldo'],
      local: 'lo mio nuevo',
    });
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado('mio'),
      otro: esperado('otro'),
    });
  });

  // R9-249 — la de R9-242 con un `stop()` en medio: W0 sube; W1 sale y queda
  // en vuelo, y el usuario edita W2 (la entrada lleva `own` [W0, W1]). La
  // sesion termina con W1 en vuelo, y el servidor la confirma despues. La
  // misma cuenta vuelve a entrar sin red, y el otro restaura un respaldo con
  // W0 (`mio`), o lo mismo con su reloj (+1 ms, `otro`, CONTROL). Los dos
  // tienen que dar lo mismo.
  it('R9-249: W1 sube en vuelo mientras edito W2, y la sesion termina antes de su ack; la misma cuenta vuelve sin red, y el otro restaura un respaldo con W0: dentro de los 30 s, «w2 mio» contra «w0 mio»', async () => {
    const T = Date.now() - HOUR;
    const caso = async (modo: 'mio' | 'otro') => {
      const uid = `uid-249-${modo}`;
      const {engine, localStore} = await engineFor(uid, T);
      const W0 = {value: 'w0 mio', updatedAt: T + 10_000};
      localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W0);
      await settle();
      await engine.__flushForTests();
      await settle();
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      let n = 0;
      mockSetGate = (_p, id) =>
        id === 'doc-c' && n++ === 0 ? puerta : undefined;
      for (const w of [
        {value: 'w1 mio', updatedAt: T + 20_000},
        {value: 'w2 mio', updatedAt: T + 30_000},
      ]) {
        localStore.set('doc-c', w as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-c', w);
        await settle();
      }
      engine.stop();
      abrir();
      await settle();
      mockSetGate = null;
      const netInfo = jest.requireMock('@react-native-community/netinfo')
        .default as {fetch: jest.Mock};
      netInfo.fetch.mockResolvedValueOnce({
        isConnected: false,
        isInternetReachable: false,
      });
      await engine.start(uid);
      await settle();
      const vuelta = {
        nube: await nubeDe(uid, 'doc-c'),
        cola: engine
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => String((q.data as Data).value)),
      };
      write(uid, 'doc-c', {
        ...W0,
        updatedAt: W0.updatedAt + (modo === 'otro' ? 1 : 0),
      });
      await settle();
      const r = {
        vuelta, // CONTROL: W1 llego a la nube, y W2 espera en la cola
        conflictos: parejas(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nubeDe(uid, 'doc-c'),
      };
      engine.stop();
      return r;
    };

    // Pre-fix: el ack de W1 llegaba fuera de su sesion y el `own` de la
    // entrada aparcada seguia en [W0, W1]: el respaldo con W0 pasaba por
    // «mio», sin conflicto, y W2 subiria encima.
    const esperado = {
      vuelta: {nube: 'w1 mio', cola: ['w2 mio']},
      conflictos: [['w2 mio', 'w0 mio']],
      local: 'w2 mio',
      nube: 'w0 mio',
    };
    expect({mio: await caso('mio'), otro: await caso('otro')}).toEqual({
      mio: esperado,
      otro: esperado,
    });
  });

  // ---- R9-240 (S241) — el orden del puente de RNFirebase ----
  //
  // Medido en nativo en la sesion 240 (`detail/S230-reglas-lww.md` §19): la
  // respuesta de un `set` va directo a JS y cada snapshot se serializa entero
  // en un hilo por listener, asi que una respuesta ADELANTA a snapshots que
  // el SDK levanto antes (con cientos de docs en la vista). Los snapshots
  // guardan su orden entre ellos. `mockSnapshotLine` es esa fila.

  /** Las entregas del doc desde `desde`, como `tipo:causa`. */
  const entregasDe = (uid: string, id: string, desde = 0) =>
    mockDelivered
      .slice(desde)
      .filter(d => d.path === `users/${uid}/test` && d.id === id)
      .map(d => `${d.type}:${d.via}`);

  it('R9-240 (S241), el arnes: con la fila retenida la respuesta del `set` llega antes que su eco, y los snapshots salen en el orden en que se levantaron', async () => {
    const uid = 'uid-241-arnes';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    mockSnapshotLine = [];
    const W1 = {value: 'w1', updatedAt: T + 100_000};
    localStore.set('doc-a', W1 as unknown as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-a', W1);
    await settle();
    const antes = {
      subidas: mockDocSets.map(s => (s.data as Data).value),
      cola: engine.__getQueueForTests().length,
      entregas: entregasDe(uid, 'doc-a'),
      enFila: mockSnapshotLine.length,
    };
    write(uid, 'doc-b', {value: 'del otro', updatedAt: T + 120_000});
    const enFila = mockSnapshotLine.length;
    const sueltas = mockReleaseSnapshots();
    await settle();

    expect({
      antes,
      enFila,
      sueltas,
      a: entregasDe(uid, 'doc-a'),
      b: entregasDe(uid, 'doc-b'),
      orden: mockDelivered
        .filter(d => d.path === `users/${uid}/test`)
        .map(d => d.id),
      local: localStore.get('doc-b')?.value,
    }).toEqual({
      antes: {subidas: ['w1'], cola: 0, entregas: [], enFila: 1},
      enFila: 2,
      sueltas: 2,
      a: ['added:echo'],
      b: ['modified:fire'],
      orden: ['doc-a', 'doc-b'],
      local: 'del otro',
    });
    engine.stop();
  });

  it('R9-240 (S241) (c): el eco de W1 llega DESPUES del ack de W2: no aparece «lo mio contra lo mio», ni entonces ni con la edicion siguiente tras reiniciar', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-c-${orden}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      if (orden === 'puente') mockSnapshotLine = [];
      const desde = mockDelivered.length;
      const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
      localStore.set('doc-a', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-a', W1);
      await settle();
      const W2 = {value: 'w2 mio', updatedAt: T + 110_000};
      localStore.set('doc-a', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-a', W2);
      await settle();
      const antes = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        entregadas: entregasDe(uid, 'doc-a', desde).length,
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const durante = {
        conflictos: parejas(engine),
        local: localStore.get('doc-a')?.value,
      };
      // La edicion siguiente espera sin red, y un proceso nuevo engancha: la
      // nube trae W2, la mia (R9-194).
      engine.__setOnlineForTests(false);
      const W3 = {value: 'w3 mio', updatedAt: T + 120_000};
      localStore.set('doc-a', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-a', W3);
      await settle();
      engine.stop();
      const otro = await procesoNuevo(uid, adapter);
      const r = {
        antes,
        entregas: entregasDe(uid, 'doc-a', desde),
        durante,
        vistos: [...new Set(vistos)],
        trasReiniciar: parejas(otro),
        local: localStore.get('doc-a')?.value,
      };
      otro.stop();
      return r;
    };

    const esperado = (entregadas: number) => ({
      // CONTROL: las dos subieron; en el orden del puente, ningun eco habia
      // llegado cuando el servidor tomo W2.
      antes: {cola: 0, entregadas},
      entregas: ['added:echo', 'modified:echo', 'added:attach'],
      durante: {conflictos: [], local: 'w2 mio'},
      vistos: [],
      trasReiniciar: [],
      local: 'w3 mio',
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(2),
      puente: esperado(0),
    });
  });

  it('R9-240 (S241) (c) con el doc en conflicto: el eco de W1 tras el ack de W2 no pasa a ser «su version»', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-cc-${orden}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore} = await conflictFor(uid, T, L, R);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      if (orden === 'puente') mockSnapshotLine = [];
      const desde = mockDelivered.length;
      const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      await settle();
      const W2 = {value: 'w2 mio', updatedAt: T + 110_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      const antes = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        entregadas: entregasDe(uid, 'doc-c', desde).length,
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const r = {
        antes,
        entregas: entregasDe(uid, 'doc-c', desde),
        suya: parejas(engine),
        fantasma: [...new Set(vistos.filter(v => / mio$/.test(v)))],
        nube: await nubeDe(uid, 'doc-c'),
        local: localStore.get('doc-c')?.value,
      };
      engine.stop();
      return r;
    };

    const esperado = (entregadas: number) => ({
      antes: {cola: 0, entregadas}, // CONTROL
      entregas: ['modified:echo', 'modified:echo'], // CONTROL
      suya: [['lo mio', 'lo suyo']],
      fantasma: [],
      nube: 'w2 mio',
      local: 'w2 mio',
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(2),
      puente: esperado(0),
    });
  });

  it('R9-240 (S241) (c) con el doc en conflicto, revisor: el eco tardio de W1 no retira el sello de W2 (`ownStamps`): con la edicion siguiente tras reiniciar no aparece «lo mio contra lo mio»', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-ccr-${orden}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore, adapter} = await conflictFor(uid, T, L, R);
      if (orden === 'puente') mockSnapshotLine = [];
      const desde = mockDelivered.length;
      const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
      localStore.set('doc-c', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W1);
      await settle();
      const W2 = {value: 'w2 mio', updatedAt: T + 110_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      const antes = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        entregadas: entregasDe(uid, 'doc-c', desde).length,
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      // La edicion siguiente espera sin red, y un proceso nuevo engancha: la
      // nube trae W2, la mia.
      engine.__setOnlineForTests(false);
      const W3 = {value: 'w3 mio', updatedAt: T + 120_000};
      localStore.set('doc-c', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W3);
      await settle();
      engine.stop();
      const otro = await procesoNuevo(uid, adapter);
      const r = {
        antes,
        trasReiniciar: parejas(otro),
        local: localStore.get('doc-c')?.value,
      };
      otro.stop();
      return r;
    };

    const esperado = (entregadas: number) => ({
      antes: {cola: 0, entregadas}, // CONTROL
      trasReiniciar: [],
      local: 'w3 mio',
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(2),
      puente: esperado(0),
    });
  });

  it('S241 revisor FUZZ: orden del mock contra orden del puente', async () => {
    const N = Number(process.env.S241_FUZZ_N ?? 0);
    if (!N) return;
    const SEED0 = Number(process.env.S241_FUZZ_SEED ?? 1);
    const OPS = Number(process.env.S241_FUZZ_OPS ?? 10);
    const rng = (seed: number) => () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const caso = async (seed: number, orden0: 'mock' | 'puente' | 'largo') => {
      const orden = orden0 === 'mock' ? 'mock' : 'puente';
      const r = rng(seed);
      const r2 = rng(seed * 7919 + 13);
      const pick = <X>(xs: X[]): X => xs[Math.floor(r() * xs.length)];
      const uid = `uid-fz-${seed}-${orden0}`;
      const T = Date.now() - HOUR;
      const {engine: e0, localStore, adapter} = await engineFor(uid, T);
      let engine = e0;
      const vistos: string[] = [];
      const log: string[] = [];
      const oir = (en: SyncEngine) =>
        en.subscribe(st =>
          vistos.push(
            ...st.conflicts.map(
              c => `${c.localVersion.value}|${c.remoteVersion.value}`,
            ),
          ),
        );
      oir(engine);
      // Siembra: d1 mio, de hace dias, en la nube y bajo el piso.
      const W0 = {value: 'm0', updatedAt: T - 2 * DAY};
      localStore.set('d1', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'd1', W0);
      await settle();
      let c = T + 60_000;
      let n = 0;
      const paso = async () => {
        await settle();
        if (orden === 'puente') {
          if (orden0 === 'largo' && !fin0 && r2() < 0.5) return;
          if (orden0 === 'largo' && !fin0 && r2() < 0.3)
            mockReleaseSnapshots(1);
          else mockReleaseSnapshots();
          await settle();
        }
      };
      let fin0 = false;
      if (orden === 'puente') mockSnapshotLine = [];
      for (let i = 0; i < OPS; i++) {
        c += pick([1_000, 5_000, 20_000, 40_000]);
        const id = pick(['d1', 'd1', 'd2']);
        const op = pick([
          'mio',
          'mio',
          'mio',
          'miox2',
          'mioRech',
          'otro',
          'otro',
          'otroAtras',
          'otroBajo',
          'borro',
          'reinicio',
          'resolver',
        ]);
        n += 1;
        const sello = () =>
          Math.max(
            c,
            (localStore.get(id)?.updatedAt ?? 0) + 1,
            engine.newestKnownClock('test', id) + 1,
          );
        const editar = (v: string) => {
          const W = {value: v, updatedAt: sello()};
          c = Math.max(c, W.updatedAt);
          localStore.set(id, W as unknown as SyncEntity<TestEntity>);
          engine.queueWrite('test', id, W);
        };
        log.push(`${op}:${id}`);
        if (process.env.S241_FUZZ_DET && orden0 === 'largo')
          process.stderr.write(
            `OP ${op}:${id} c=${c - T} | fila=${mockSnapshotLine?.length} entregadas=${mockDelivered
              .filter(d => d.path === `users/${uid}/test`)
              .map(d => `${d.id}:${d.type[0]}:${d.via}`)
              .join(
                ',',
              )} | local=${JSON.stringify([...localStore.entries()].map(([k, v]) => [k, v.value, (v.updatedAt as number) - T]))} cola=${JSON.stringify(engine.__getQueueForTests().map(q => [q.id, (q.data as Data).value, q.attempts]))} conf=${JSON.stringify(parejas(engine))}\n`,
          );
        if (op === 'mio') editar(`m${n}`);
        else if (op === 'miox2') {
          editar(`m${n}a`);
          await settle();
          c += 3_000;
          editar(`m${n}b`);
        } else if (op === 'mioRech') {
          mockSetShouldFail = true;
          editar(`m${n}`);
          await settle();
          mockSetShouldFail = false;
        } else if (op === 'otro') {
          write(uid, id, {value: `o${n}`, updatedAt: c});
        } else if (op === 'otroAtras') {
          write(uid, id, {value: `o${n}`, updatedAt: c - 50_000});
        } else if (op === 'otroBajo') {
          write(uid, id, {value: `o${n}`, updatedAt: T - DAY - n});
        } else if (op === 'borro') {
          const last = localStore.get(id);
          if (last) {
            localStore.delete(id);
            engine.queueDelete('test', id, last);
          }
        } else if (op === 'reinicio') {
          await paso();
          engine.stop();
          for (const q of engine.__getQueueForTests()) {
            (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
          }
          engine = new SyncEngine();
          oir(engine);
          engine.register(adapter);
          await engine.start(uid);
        } else if (op === 'resolver') {
          const cf = engine.__getConflictsForTests()[0];
          if (cf) {
            try {
              await engine.resolveConflict(
                cf.id,
                pick(['keepMine', 'keepTheirs'] as const),
              );
            } catch {
              // nada
            }
          }
        }
        await paso();
      }
      // Cierre: todo entregado, un reinicio con reintentos, y otra vuelta.
      fin0 = true;
      await paso();
      mockSnapshotLine = null;
      engine.stop();
      for (const q of engine.__getQueueForTests()) {
        (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
      }
      engine = new SyncEngine();
      oir(engine);
      engine.register(adapter);
      await engine.start(uid);
      await settle();
      await engine.__flushForTests();
      await settle();
      const fin = {
        conflictos: parejas(engine).map(p => p.join('|')),
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        d1: [localStore.get('d1')?.value ?? null, await nubeDe(uid, 'd1')],
        d2: [localStore.get('d2')?.value ?? null, await nubeDe(uid, 'd2')],
      };
      engine.stop();
      const mioMio = [...new Set(vistos)].filter(v => /^m[^|]*\|m/.test(v));
      return {
        fin,
        mioMio,
        log,
        vistos: new Set(vistos).size,
        entregas: mockDelivered
          .filter(d => d.path === `users/${uid}/test`)
          .map(d => `${d.type[0]}:${d.via}`)
          .join(','),
      };
    };
    const hallazgos: unknown[] = [];
    const est = {
      conConflicto: 0,
      mioMioMock: 0,
      mioMioPuente: 0,
      finConConflicto: 0,
      colaFin: 0,
      diverge: 0,
      removed: 0,
      revert: 0,
    };
    for (let s = SEED0; s < SEED0 + N; s++) {
      const a = await caso(s, 'mock');
      const b = await caso(s, 'puente');
      if (a.vistos) est.conConflicto++;
      if (a.mioMio.length) est.mioMioMock++;
      if (b.mioMio.length) est.mioMioPuente++;
      if (b.fin.conflictos.length) est.finConConflicto++;
      if (b.fin.cola) est.colaFin++;
      if (
        !b.fin.conflictos.length &&
        !b.fin.cola &&
        (b.fin.d1[0] !== b.fin.d1[1] || b.fin.d2[0] !== b.fin.d2[1])
      )
        est.diverge++;
      if (/r:/.test(b.entregas)) est.removed++;
      if (/:revert/.test(b.entregas)) est.revert++;
      if (process.env.S241_FUZZ_LARGO) {
        if (process.env.S241_FUZZ_TRAZA)
          require('fs').appendFileSync(
            process.env.S241_FUZZ_TRAZA as string,
            `${s}\n`,
          );
        const l = await caso(s, 'largo');
        if (l.mioMio.length)
          hallazgos.push({
            s,
            largo: true,
            log: l.log.join(' '),
            fin: l.fin,
            mioMio: l.mioMio,
            entregas: l.entregas,
          });
      }
      const difFin = JSON.stringify(a.fin) !== JSON.stringify(b.fin);
      const difMio = b.mioMio.some(v => !a.mioMio.includes(v));
      if (difFin || difMio) {
        hallazgos.push({
          s,
          log: a.log.join(' '),
          mock: [a.fin, a.mioMio],
          puente: [b.fin, b.mioMio],
        });
      }
    }

    process.stderr.write(
      `EST ${JSON.stringify(est)}\nFUZZ ${N} casos, ${hallazgos.length} difieren\n${hallazgos.map(h => JSON.stringify(h)).join('\n')}\n`,
    );
  }, 600_000);

  it('R9-240 (S241), revisor, fila HUECO (espejo): el `removed` de una escritura del OTRO bajo el piso, levantado antes de mi edicion (sobre el piso) y entregado tras su ack, retira el sello de esa edicion: «lo mio contra lo mio» sin escritura mia bajo el piso ni conflicto retenido', async () => {
    const caso = async (
      orden: 'mock' | 'puente',
      despues: 'reinicio' | 'rechazo',
    ) => {
      const uid = `uid-241-espejo-${orden}-${despues}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      // El doc esta en la vista: mi copia de hace un rato, subida.
      const W0 = {value: 'w0 mio', updatedAt: T + 60_000};
      localStore.set('doc-e', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-e', W0);
      await settle();
      const desde = mockDelivered.length;
      if (orden === 'puente') mockSnapshotLine = [];
      // El otro (su reloj atrasado mas que el margen, o un respaldo viejo)
      // escribe el doc bajo mi piso: sale de mi query.
      write(uid, 'doc-e', {value: 'del otro, viejo', updatedAt: T - DAY});
      // Y yo lo edito antes de que ese `removed` llegue a JS.
      const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
      localStore.set('doc-e', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-e', W1);
      await settle();
      const trasW1 = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        nube: await nubeDe(uid, 'doc-e'),
        entregadas: entregasDe(uid, 'doc-e', desde),
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const entregas = entregasDe(uid, 'doc-e', desde);
      const enSesion = {
        conflictos: parejas(engine),
        local: localStore.get('doc-e')?.value,
      };
      const W2 = {value: 'w2 mio', updatedAt: T + 110_000};
      let fin: unknown;
      if (despues === 'reinicio') {
        // La edicion siguiente espera sin red, y un proceso nuevo engancha.
        engine.__setOnlineForTests(false);
        localStore.set('doc-e', W2 as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-e', W2);
        await settle();
        engine.stop();
        const otro = await procesoNuevo(uid, adapter);
        fin = parejas(otro);
        otro.stop();
      } else {
        // La edicion siguiente, y el servidor la rechaza.
        localStore.set('doc-e', W2 as unknown as SyncEntity<TestEntity>);
        mockSetShouldFail = true;
        engine.queueWrite('test', 'doc-e', W2);
        await settle();
        mockSetShouldFail = false;
        fin = parejas(engine);
        engine.stop();
      }
      return {
        trasW1,
        entregas,
        enSesion,
        fin,
        vistos: [...new Set(vistos)],
      };
    };

    const esperado = (enFila: boolean, fin: 'reinicio' | 'rechazo') => ({
      // CONTROL: W1 subio y quedo en la nube sobre la copia del otro; en el
      // orden del puente ni el `removed` del otro ni mi eco habian llegado.
      trasW1: {
        cola: 0,
        nube: 'w1 mio',
        entregadas: enFila ? [] : ['removed:fire', 'added:echo'],
      },
      entregas: ['removed:fire', 'added:echo'],
      enSesion: {conflictos: [], local: 'w1 mio'},
      // HUECO: en el orden del puente el `removed` del otro llega tras el ack
      // de W1 y retira su sello; la copia de la nube (W1, mia) pasa por ajena.
      fin: enFila ? [['w2 mio', 'w1 mio']] : [],
      // (tras reiniciar lo muestra el proceso nuevo, que `vistos` no oye)
      vistos: enFila && fin === 'rechazo' ? ['w2 mio|w1 mio'] : [],
    });
    expect({
      mockReinicio: await caso('mock', 'reinicio'),
      puenteReinicio: await caso('puente', 'reinicio'),
      mockRechazo: await caso('mock', 'rechazo'),
      puenteRechazo: await caso('puente', 'rechazo'),
    }).toEqual({
      mockReinicio: esperado(false, 'reinicio'),
      puenteReinicio: esperado(true, 'reinicio'),
      mockRechazo: esperado(false, 'rechazo'),
      puenteRechazo: esperado(true, 'rechazo'),
    });
  });

  it('R9-240 (S241), revisor, fila HUECO (espejo, `modified`): la copia del OTRO, levantada antes de mi edicion y entregada tras su ack, retira el sello de esa edicion y pasa por lo ultimo de la nube', async () => {
    const caso = async (
      orden: 'mock' | 'puente',
      // El reloj de la copia del otro frente al de mi edicion (T + 100 s).
      suReloj: 'lejos' | 'cerca' | 'adelantado',
      despues: 'reinicio' | 'rechazo' | 'keepTheirs' | 'nada',
    ) => {
      const uid = `uid-241-esp2-${orden}-${suReloj}-${despues}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      // El doc esta en la vista: mi copia de hace un rato, subida.
      const W0 = {value: 'w0 mio', updatedAt: T + 10_000};
      localStore.set('doc-e', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-e', W0);
      await settle();
      const desde = mockDelivered.length;
      if (orden === 'puente') mockSnapshotLine = [];
      // El otro escribe el doc (sobre el piso).
      const B = {
        value: 'del otro',
        updatedAt:
          T +
          (suReloj === 'lejos'
            ? 60_000
            : suReloj === 'cerca'
              ? 90_000
              : 200_000),
      };
      write(uid, 'doc-e', B);
      if (orden === 'mock') await settle();
      // Y yo lo edito: en el orden del puente, antes de que su copia llegue a
      // JS (sello de `nextUserStamp`: sobre lo que el motor conoce del doc).
      const W1 = {
        value: 'w1 mio',
        updatedAt: Math.max(
          T + 100_000,
          (localStore.get('doc-e')?.updatedAt ?? 0) + 1,
        ),
      };
      localStore.set('doc-e', W1 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-e', W1);
      await settle();
      const trasW1 = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        nube: await nubeDe(uid, 'doc-e'),
        entregadas: entregasDe(uid, 'doc-e', desde).length,
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const enSesion = {
        entregas: entregasDe(uid, 'doc-e', desde),
        conflictos: parejas(engine),
        local: localStore.get('doc-e')?.value,
        nube: await nubeDe(uid, 'doc-e'),
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
      };
      const W2 = {
        value: 'w2 mio',
        updatedAt: (localStore.get('doc-e')?.updatedAt ?? 0) + 10_000,
      };
      let fin: unknown = null;
      if (despues === 'reinicio') {
        engine.__setOnlineForTests(false);
        localStore.set('doc-e', W2 as unknown as SyncEntity<TestEntity>);
        engine.queueWrite('test', 'doc-e', W2);
        await settle();
        engine.stop();
        const otro = await procesoNuevo(uid, adapter);
        fin = parejas(otro);
        otro.stop();
      } else if (despues === 'rechazo') {
        localStore.set('doc-e', W2 as unknown as SyncEntity<TestEntity>);
        mockSetShouldFail = true;
        engine.queueWrite('test', 'doc-e', W2);
        await settle();
        mockSetShouldFail = false;
        fin = parejas(engine);
        engine.stop();
      } else if (despues === 'keepTheirs') {
        const c = engine.__getConflictsForTests()[0];
        if (c) await engine.resolveConflict(c.id, 'keepTheirs');
        await settle();
        fin = {
          local: localStore.get('doc-e')?.value,
          nube: await nubeDe(uid, 'doc-e'),
          cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
          conflictos: parejas(engine),
        };
        engine.stop();
      } else {
        engine.stop();
      }
      return {trasW1, enSesion, fin, vistos: [...new Set(vistos)]};
    };
    const r: Record<string, unknown> = {};
    for (const orden of ['mock', 'puente'] as const) {
      r[`${orden} lejos reinicio`] = await caso(orden, 'lejos', 'reinicio');
      r[`${orden} lejos rechazo`] = await caso(orden, 'lejos', 'rechazo');
      r[`${orden} cerca keepTheirs`] = await caso(orden, 'cerca', 'keepTheirs');
      r[`${orden} adelantado nada`] = await caso(orden, 'adelantado', 'nada');
    }
    // En el orden del mock la copia del otro llega antes de mi edicion: entra
    // por LWW, edito encima y no queda nada.
    const limpio = (fin: unknown) => ({
      trasW1: {cola: 0, nube: 'w1 mio', entregadas: 2}, // CONTROL
      enSesion: {
        entregas: ['modified:fire', 'modified:echo'],
        conflictos: [],
        local: 'w1 mio',
        nube: 'w1 mio',
        cola: 0,
      },
      fin,
      vistos: [],
    });
    const sinNada = {local: 'w1 mio', nube: 'w1 mio', cola: 0, conflictos: []};
    // HUECO: en el orden del puente llega tras el ack de W1, con
    // `recentAcked` en W1: pasa por lo ultimo de la nube y retira ese sello.
    const hueco = (
      enSesion: {conflictos: string[][]; local: string},
      fin: unknown,
      vistos: string[],
    ) => ({
      trasW1: {cola: 0, nube: 'w1 mio', entregadas: 0}, // CONTROL
      enSesion: {
        entregas: ['modified:fire', 'modified:echo'],
        ...enSesion,
        nube: 'w1 mio',
        cola: 0,
      },
      fin,
      vistos,
    });
    expect(r).toEqual({
      'mock lejos reinicio': limpio([]),
      'mock lejos rechazo': limpio([]),
      'mock cerca keepTheirs': limpio(sinNada),
      'mock adelantado nada': limpio(null),
      // La copia de la nube (W1, mia) pasa por ajena: «lo mio contra lo mio».
      'puente lejos reinicio': hueco(
        {conflictos: [], local: 'w1 mio'},
        [['w2 mio', 'w1 mio']],
        [],
      ),
      'puente lejos rechazo': hueco(
        {conflictos: [], local: 'w1 mio'},
        [['w2 mio', 'w1 mio']],
        ['w2 mio|w1 mio'],
      ),
      // A menos de 30 s: conflicto contra una copia que la nube ya no tiene, y
      // keepTheirs no sube nada: el telefono en «lo suyo», la nube en W1.
      'puente cerca keepTheirs': hueco(
        {conflictos: [['w1 mio', 'del otro']], local: 'w1 mio'},
        {local: 'del otro', nube: 'w1 mio', cola: 0, conflictos: []},
        ['w1 mio|del otro'],
      ),
      // Su reloj adelantado (reglas vivas: con la LWW el servidor niega W1):
      // entra por LWW sobre mi edicion, que es lo que tiene la nube.
      'puente adelantado nada': hueco(
        {conflictos: [], local: 'del otro'},
        null,
        [],
      ),
    });
  });

  it('R9-240 (S241), revisor, fila HUECO (la reversion tardia): la reversion `modified` de W1 rechazada vuelve a W0 (mia) y llega tras el ack de W2: retira el sello de W2, y la edicion siguiente muestra «lo mio contra lo mio» (todo sobre el piso, sin el otro telefono)', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-revtarde-${orden}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const W0 = {value: 'w0 mio', updatedAt: T + 60_000};
      localStore.set('doc-r', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-r', W0);
      await settle();
      const desde = mockDelivered.length;
      if (orden === 'puente') mockSnapshotLine = [];
      // W1, y el servidor la rechaza: su reversion vuelve a W0.
      const W1 = {value: 'w1 mio', updatedAt: T + 100_000};
      localStore.set('doc-r', W1 as unknown as SyncEntity<TestEntity>);
      mockSetShouldFail = true;
      engine.queueWrite('test', 'doc-r', W1);
      await settle();
      mockSetShouldFail = false;
      // W2 la reemplaza y sube.
      const W2 = {value: 'w2 mio', updatedAt: T + 105_000};
      localStore.set('doc-r', W2 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-r', W2);
      await settle();
      const trasW2 = {
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
        nube: await nubeDe(uid, 'doc-r'),
        entregadas: entregasDe(uid, 'doc-r', desde).length,
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const entregas = entregasDe(uid, 'doc-r', desde);
      const enSesion = parejas(engine);
      // La edicion siguiente espera sin red, y un proceso nuevo engancha.
      engine.__setOnlineForTests(false);
      const W3 = {value: 'w3 mio', updatedAt: T + 115_000};
      localStore.set('doc-r', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-r', W3);
      await settle();
      engine.stop();
      const otro = await procesoNuevo(uid, adapter);
      const r = {trasW2, entregas, enSesion, trasReiniciar: parejas(otro)};
      otro.stop();
      return r;
    };

    const esperado = (enFila: boolean) => ({
      // CONTROL: W2 subio; en el orden del puente nada habia llegado a JS.
      trasW2: {cola: 0, nube: 'w2 mio', entregadas: enFila ? 0 : 3},
      entregas: ['modified:echo', 'modified:revert', 'modified:echo'],
      enSesion: [],
      // HUECO: la reversion (W0, sin `hasPendingWrites`) llega con
      // `recentAcked` ya en W2 solo: pasa por ajena y retira.
      trasReiniciar: enFila ? [['w3 mio', 'w2 mio']] : [],
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(false),
      puente: esperado(true),
    });
  });

  // Lo que sigue son las filas HUECO de la sesion 241: lo que el orden del
  // puente le hace hoy a un `removed` que llega tarde (un `removed` nunca
  // trae `hasPendingWrites`), medido y FIJADO como esta. Ninguna tiene
  // productor con dano visible (`detail/S230-reglas-lww.md` §20): si una
  // cambia, es que el motor cambio ahi, y hay que mirarlo.

  it('R9-240 (S241), fila HUECO (b′) con su productor: el servidor niega una subida sobre el piso (un campo sobre el tope) de un doc cuya copia en la nube, mia y de hace dias, esta bajo el piso: el orden del puente no cambia nada de lo que se ve', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-b-real-${orden}`;
      const T = Date.now() - HOUR;
      const {engine, localStore, adapter} = await engineFor(uid, T);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      // La escena: mi copia de hace dias, en la nube y bajo el piso de hoy,
      // con su reloj anotado (`recentAcked`).
      const W0 = {value: 'w0 mio', updatedAt: T - 2 * DAY};
      localStore.set('doc-n', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-n', W0);
      await settle();
      const desde = mockDelivered.length;
      if (orden === 'puente') mockSnapshotLine = [];
      // La edito hoy, y el servidor la niega.
      const W = {value: 'w mio, sobre el tope', updatedAt: T + 300_000};
      localStore.set('doc-n', W as unknown as SyncEntity<TestEntity>);
      mockSetShouldFail = true;
      engine.queueWrite('test', 'doc-n', W);
      await settle();
      mockSetShouldFail = false;
      const trasRechazo = {
        cola: engine
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => [q.id, q.attempts]),
        entregadas: entregasDe(uid, 'doc-n', desde),
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const enSesion = {
        entregas: entregasDe(uid, 'doc-n', desde),
        conflictos: parejas(engine),
        marca: await persisted(uid),
        local: localStore.get('doc-n')?.value,
        nube: await nubeDe(uid, 'doc-n'),
      };
      // Reinicio: el reintento sube (acortada), y la edicion siguiente espera
      // sin red hasta otro proceso.
      engine.stop();
      for (const q of engine.__getQueueForTests().filter(e => e.uid === uid)) {
        (q as {lastAttemptAt?: number}).lastAttemptAt = 0;
      }
      await engine.start(uid);
      await settle();
      await engine.__flushForTests();
      await settle();
      const trasReintento = {
        conflictos: parejas(engine),
        nube: await nubeDe(uid, 'doc-n'),
        cola: engine.__getQueueForTests().filter(q => q.uid === uid).length,
      };
      engine.__setOnlineForTests(false);
      const W3 = {value: 'w3 mio', updatedAt: T + 310_000};
      localStore.set('doc-n', W3 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-n', W3);
      await settle();
      engine.stop();
      const otro = await procesoNuevo(uid, adapter);
      const r = {
        trasRechazo,
        enSesion,
        trasReintento,
        vistos: [...new Set(vistos)],
        otroProceso: parejas(otro),
        local: localStore.get('doc-n')?.value,
      };
      otro.stop();
      return r;
    };

    const esperado = (enFila: boolean) => ({
      // CONTROL: rechazada, en cola tras un intento; en el orden del puente
      // ni el eco ni la reversion habian llegado con el rechazo.
      trasRechazo: {
        cola: [['doc-n', 1]],
        entregadas: enFila ? [] : ['added:echo', 'removed:revert'],
      },
      enSesion: {
        entregas: ['added:echo', 'removed:revert'],
        conflictos: [],
        marca: {unsettled: {}, conflicted: []},
        local: 'w mio, sobre el tope',
        nube: 'w0 mio',
      },
      trasReintento: {conflictos: [], nube: 'w mio, sobre el tope', cola: 0},
      vistos: [],
      otroProceso: [],
      local: 'w3 mio',
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(false),
      puente: esperado(true),
    });
  });

  it('R9-240 (S241), fila HUECO (d) con su productor (reglas vivas): una entrada vieja de la cola, bajo el piso de hoy, sube sobre la copia del otro a menos de 30 s: con el orden del puente la marca del conflicto no se asienta hasta reiniciar, y lo que se ve es lo mismo', async () => {
    const caso = async (orden: 'mock' | 'puente') => {
      const uid = `uid-241-d-real-${orden}`;
      const T = Date.now() - HOUR;
      // Sesion 1, sin red: edito X en T; queda en la cola.
      const s1 = await engineFor(uid, T - HOUR);
      s1.engine.__setOnlineForTests(false);
      const X = {value: 'x mio', updatedAt: T};
      s1.localStore.set('doc-x', X as unknown as SyncEntity<TestEntity>);
      s1.engine.queueWrite('test', 'doc-x', X);
      await settle();
      const enCola = s1.engine
        .__getQueueForTests()
        .filter(q => q.uid === uid)
        .map(q => q.id);
      s1.engine.stop();
      // El cursor avanzo con el eco de otra nota editada sin red mas de 5 min
      // despues (leido en la 241), y el proceso murio: el piso de hoy queda
      // sobre T.
      await AsyncStorage.setItem(
        cursorStorageKey('test', uid),
        String(T + CURSOR_SAFETY_MARGIN_MS + 10_000),
      );
      // Mientras, el otro escribio X a 20 s de T, sobre ese piso.
      write(uid, 'doc-x', {value: 'x suyo', updatedAt: T + 20_000});
      const vistos: string[] = [];
      const desde = mockDelivered.length;
      if (orden === 'puente') mockSnapshotLine = [];
      const engine = new SyncEngine();
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      engine.register(s1.adapter);
      await engine.start(uid);
      await settle();
      // El primer snapshot del servidor (la copia del otro), y despues lo que
      // haga la cola.
      mockReleaseSnapshots(1);
      await settle();
      await engine.__flushForTests();
      await settle();
      const trasSubir = {
        piso: floorOf(uid) - T,
        subidas: mockDocSets
          .filter(d => d.path === `users/${uid}/test`)
          .map(d => (d.data as Data).value),
        entregadas: entregasDe(uid, 'doc-x', desde),
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const marcaDe = async () => {
        const m = await persisted(uid);
        return {
          conflicted: m.conflicted,
          unsettled: Object.entries(m.unsettled).map(([k, v]) => [k, v - T]),
        };
      };
      const enSesion = {
        entregas: entregasDe(uid, 'doc-x', desde),
        conflictos: parejas(engine),
        marca: await marcaDe(),
        local: s1.localStore.get('doc-x')?.value,
        nube: await nubeDe(uid, 'doc-x'),
      };
      engine.stop();
      await engine.start(uid);
      await settle();
      const r = {
        enCola,
        trasSubir,
        enSesion,
        vistos: [...new Set(vistos)],
        trasReiniciar: parejas(engine),
        marca: await marcaDe(),
        local: s1.localStore.get('doc-x')?.value,
        nube: await nubeDe(uid, 'doc-x'),
      };
      engine.stop();
      return r;
    };

    // En los dos ordenes, y es de R9-126 (reglas vivas, sin LWW en el
    // servidor): la entrada vieja sube sobre la copia del otro con el
    // conflicto recien detectado en pantalla, y tras reiniciar el conflicto ya
    // no esta. Con el borrador la LWW niega esa subida (T < C).
    const esperado = (enFila: boolean) => ({
      enCola: ['doc-x'], // CONTROL
      trasSubir: {
        piso: 10_000, // CONTROL: T queda bajo el piso, y la copia del otro no
        subidas: ['x mio'],
        entregadas: enFila
          ? ['added:attach']
          : ['added:attach', 'removed:echo'],
      },
      enSesion: {
        entregas: ['added:attach', 'removed:echo'],
        conflictos: [['x mio', 'x suyo']],
        // HUECO: el `removed` de mi eco llega tras su ack y retira su sello;
        // la lectura ya no reconoce mi copia y no asienta el doc: la marca
        // del conflicto (la copia del otro, T + 20 s) sigue hasta reiniciar.
        marca: enFila
          ? {conflicted: ['doc-x'], unsettled: [['doc-x', 20_000]]}
          : {conflicted: [], unsettled: []},
        local: 'x mio',
        nube: 'x mio',
      },
      vistos: ['x mio|x suyo'],
      trasReiniciar: [],
      marca: {conflicted: [], unsettled: []},
      local: 'x mio',
      nube: 'x mio',
    });
    expect({mock: await caso('mock'), puente: await caso('puente')}).toEqual({
      mock: esperado(false),
      puente: esperado(true),
    });
  });

  it('R9-240 (S241), fila HUECO (b′) y (d) sobre la forma de R9-190 (mi respaldo BAJO el piso con el conflicto retenido, que el restore ya no produce): con el orden del puente la marca pasa a mi respaldo', async () => {
    const caso = async (orden: 'mock' | 'd' | 'b' | 'bd') => {
      const uid = `uid-241-190-${orden}`;
      const T = Date.now() - HOUR;
      const L = {value: 'lo mio', updatedAt: T + 60_000};
      const R = {value: 'lo suyo', updatedAt: T + 65_000};
      const {engine, localStore} = await conflictFor(uid, T, L, R);
      const vistos: string[] = [];
      engine.subscribe(st =>
        vistos.push(
          ...st.conflicts.map(
            c => `${c.localVersion.value}|${c.remoteVersion.value}`,
          ),
        ),
      );
      const marcaDe = async () => {
        const m = await persisted(uid);
        return {
          conflicted: m.conflicted,
          unsettled: Object.entries(m.unsettled).map(([k, v]) => [k, v - T]),
        };
      };
      const desde = mockDelivered.length;
      // Como restauraba `importBackup` antes de la 230: local y cola con el
      // updatedAt del archivo, bajo el piso.
      if (orden === 'd' || orden === 'bd') mockSnapshotLine = [];
      const W0 = {value: 'mi respaldo', updatedAt: T - 2 * DAY};
      localStore.set('doc-c', W0 as unknown as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', W0);
      await settle();
      const trasW0 = {
        nube: await nubeDe(uid, 'doc-c'),
        entregadas: entregasDe(uid, 'doc-c', desde),
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      // El usuario edita otra vez, y esa subida falla: espera su reintento.
      if (orden === 'b' || orden === 'bd') mockSnapshotLine = [];
      const W2 = {value: 'lo mio nuevo', updatedAt: T + 300_000};
      localStore.set('doc-c', W2 as unknown as SyncEntity<TestEntity>);
      mockSetShouldFail = true;
      engine.queueWrite('test', 'doc-c', W2);
      await settle();
      mockSetShouldFail = false;
      const trasW2 = {
        cola: engine
          .__getQueueForTests()
          .filter(q => q.uid === uid)
          .map(q => [q.id, q.attempts]),
        entregadas: entregasDe(uid, 'doc-c', desde),
      };
      mockReleaseSnapshots();
      mockSnapshotLine = null;
      await settle();
      const entregas = entregasDe(uid, 'doc-c', desde);
      const antesDeReiniciar = {
        conflictos: parejas(engine),
        marca: await marcaDe(),
      };
      engine.stop();
      await engine.start(uid);
      await settle();
      const r = {
        trasW0,
        trasW2,
        entregas,
        antesDeReiniciar,
        fantasma: [...new Set(vistos.filter(v => v.endsWith('|mi respaldo')))],
        conflictos: parejas(engine),
        marca: await marcaDe(),
        local: localStore.get('doc-c')?.value,
      };
      engine.stop();
      return r;
    };

    const esperado = (w0EnFila: boolean, w2EnFila: boolean) => {
      const hueco = w0EnFila || w2EnFila;
      const sinMarca = {conflicted: [], unsettled: []};
      const enMiRespaldo = {
        conflicted: ['doc-c'],
        unsettled: [['doc-c', -2 * DAY]],
      };
      return {
        // CONTROL: W0 llego a la nube; en el orden del puente, su eco no
        // habia llegado cuando el servidor la tomo.
        trasW0: {
          nube: 'mi respaldo',
          entregadas: w0EnFila ? [] : ['removed:echo'],
        },
        // CONTROL: W2 rechazada, en cola tras un intento; en el orden del
        // puente, ni su eco ni su reversion habian llegado con el rechazo.
        trasW2: {
          cola: [['doc-c', 1]],
          entregadas: w2EnFila
            ? ['removed:echo']
            : ['removed:echo', 'added:echo', 'removed:revert'],
        },
        entregas: ['removed:echo', 'added:echo', 'removed:revert'],
        // En el orden del mock (R9-190): el conflicto de antes sigue en
        // memoria con «lo suyo», y su marca se fue con mi respaldo.
        // HUECO: (d) el `removed` del eco de W0 llega tras su ack y retira su
        // sello; (b′) el eco de W2 llega tras el rechazo y gasta la anotacion
        // (`rejectedAwaitingRevert`), y la reversion retira. La lectura toma
        // mi respaldo por una copia del otro.
        antesDeReiniciar: {
          conflictos: [['lo mio', hueco ? 'mi respaldo' : 'lo suyo']],
          marca: hueco ? enMiRespaldo : sinMarca,
        },
        fantasma: hueco
          ? ['lo mio|mi respaldo', 'lo mio nuevo|mi respaldo']
          : [],
        conflictos: hueco ? [['lo mio nuevo', 'mi respaldo']] : [],
        marca: hueco ? enMiRespaldo : sinMarca,
        local: 'lo mio nuevo',
      };
    };
    expect({
      mock: await caso('mock'),
      d: await caso('d'),
      b: await caso('b'),
      bd: await caso('bd'),
    }).toEqual({
      mock: esperado(false, false),
      d: esperado(true, false),
      b: esperado(false, true),
      bd: esperado(true, true),
    });
  });
});

describe('R9-175 — los lotes de una coleccion corren de a uno', () => {
  // Cada snapshot hacia `void this.handleSnapshot(...)`: los lotes corrian a la
  // vez y compartian el cursor. Mientras uno esperaba (la lectura de un
  // `removed`, un `getLocal`), otro lote corria entero y adelantaba el cursor;
  // si el primero se cortaba despues (un `stop()`, el proceso que muere), lo
  // que le faltaba aplicar quedaba bajo el piso de todo enganche siguiente.
  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await flush();
  }
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  type Data = Record<string, unknown>;

  async function engineFor(uid: string, cursor: number) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    return {engine, ...fixture};
  }
  function write(uid: string, id: string, data: Data): void {
    fireRemote(uid, [
      {type: 'modified', doc: {id, exists: true, data: () => data}},
    ]);
  }
  function hardDelete(uid: string, id: string, last: Data): void {
    fireRemote(uid, [
      {type: 'removed', doc: {id, exists: true, data: () => last}},
    ]);
  }
  function delivered(uid: string, from = 0): string[] {
    return mockDelivered
      .slice(from)
      .filter(d => d.path === `users/${uid}/test`)
      .map(d => `${d.type}:${d.id}`);
  }
  function floorOf(uid: string): number {
    return mockCollections
      .get(`users/${uid}/test`)!
      .__whereClauses.find(c => c.field === 'updatedAt')?.value as number;
  }
  async function storedCursor(uid: string): Promise<number | null> {
    const raw = await AsyncStorage.getItem(cursorStorageKey('test', uid));
    return raw == null ? null : Number(raw);
  }
  /** Minutos desde T, para leer los cursores y pisos. */
  const relTo = (T: number) => (x: number | null | undefined) =>
    x == null ? null : Math.round(((x - T) / MIN) * 1000) / 1000;

  /** Retiene la lectura del `removed` de `docId`. Al soltarla responde con la
   *  nube del mock en ese momento. */
  function holdGet(docId: string) {
    const g = {hits: 0, released: false, release: () => {}};
    let r: (() => void) | null = null;
    mockGetGate = (_p, id) => {
      if (id !== docId) return undefined;
      g.hits += 1;
      return new Promise<void>(res => {
        r = res;
      });
    };
    g.release = () => {
      if (!r) return;
      g.released = true;
      (r as () => void)();
    };
    return g;
  }

  /** El lote [removed X, modified Y] espera la lectura de X; mientras, `during`
   *  hace algo que podria mover el cursor. Despues el lote se corta (stop), se
   *  reengancha y la nube re-entrega Y si casa con el piso. */
  async function cutBatch(
    uid: string,
    during: (
      f: Awaited<ReturnType<typeof engineFor>>,
      T: number,
    ) => Promise<void>,
    before?: (
      f: Awaited<ReturnType<typeof engineFor>>,
      T: number,
    ) => Promise<void>,
  ) {
    const T = Date.now() - HOUR;
    const rel = relTo(T);
    const f = await engineFor(uid, T);
    const {engine, localStore} = f;
    await before?.(f, T);
    const conflictos = engine.__getConflictsForTests().map(c => c.docId);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(uid, 'X', x1);
    await settle();
    const g = holdGet('X');
    const y1 = {value: 'y del otro', updatedAt: T + 2 * MIN};
    const antes = mockDelivered.length;
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'X',
          exists: true,
          data: () => ({value: 'respaldo', updatedAt: T - DAY}),
        },
      },
      {type: 'modified', doc: {id: 'Y', exists: true, data: () => y1}},
    ]);
    await flush();
    const lote = delivered(uid, antes);
    await during(f, T);
    const enVuelo = {
      lecturas: g.hits,
      liberada: g.released,
      yAplicado: localStore.has('Y'),
      cursorGuardado: rel(await storedCursor(uid)),
    };
    engine.stop();
    g.release();
    await settle();
    await engine.start(uid);
    await settle();
    const piso = rel(floorOf(uid));
    write(uid, 'Y', y1);
    await settle();
    const localY = localStore.get('Y')?.value ?? null;
    engine.stop();
    return {conflictos, lote, enVuelo, piso, localY};
  }

  /** Otro lote de la misma coleccion llega durante la lectura. */
  const otherBatch = async (
    f: Awaited<ReturnType<typeof engineFor>>,
    T: number,
  ) => {
    write(f.engine.getActiveUid()!, 'W', {value: 'w', updatedAt: T + 20 * MIN});
    await settle();
  };

  it('mientras un lote espera la lectura de un `removed`, otro lote no mueve el cursor', async () => {
    const r = await cutBatch('uid-175-mec', otherBatch);
    expect(r.lote).toEqual(['removed:X', 'modified:Y']); // CONTROL: un solo lote
    expect(r.enVuelo.lecturas).toBe(1); // CONTROL
    expect(r.enVuelo.liberada).toBe(false); // CONTROL
    expect(r.enVuelo.yAplicado).toBe(false); // CONTROL
    // Antes: 20, el de W.
    expect(r.enVuelo.cursorGuardado).toBe(1);
  });

  it('cortado ese lote, lo que le faltaba vuelve al reenganchar', async () => {
    const r = await cutBatch('uid-175-cons', otherBatch);
    expect(r.enVuelo.lecturas).toBe(1); // CONTROL
    // Antes: piso 15, Y no volvia nunca.
    expect(r.localY).toBe('y del otro');
  });

  /** R9-183 — un conflicto pendiente en Z antes del lote; durante la lectura,
   *  el usuario lo resuelve con keepMine, que lleva el cursor a «ahora». */
  const conflictZ = async (
    f: Awaited<ReturnType<typeof engineFor>>,
    T: number,
  ) => {
    f.localStore.set('Z', {value: 'z mio', updatedAt: T + MIN});
    write(f.engine.getActiveUid()!, 'Z', {
      value: 'z suyo',
      updatedAt: T + MIN + 5000,
    });
    await settle();
  };
  const resolveZ = async (f: Awaited<ReturnType<typeof engineFor>>) => {
    await f.engine.resolveConflict('test__Z', 'keepMine');
    await settle();
  };

  it('R9-183: resolver OTRO conflicto con keepMine mientras un lote espera su lectura no mueve el cursor', async () => {
    const r = await cutBatch('uid-183-mec', resolveZ, conflictZ);
    expect(r.conflictos).toEqual(['Z']); // CONTROL
    expect(r.enVuelo.lecturas).toBe(1); // CONTROL
    expect(r.enVuelo.liberada).toBe(false); // CONTROL
    expect(r.enVuelo.yAplicado).toBe(false); // CONTROL
    // Antes: 60, el «ahora» de keepMine.
    expect(r.enVuelo.cursorGuardado).toBe(1);
  });

  it('R9-183: cortado el lote tras resolver otro conflicto, lo que le faltaba vuelve al reenganchar', async () => {
    const r = await cutBatch('uid-183-cons', resolveZ, conflictZ);
    expect(r.conflictos).toEqual(['Z']); // CONTROL
    expect(r.enVuelo.lecturas).toBe(1); // CONTROL
    // Antes: piso 55, Y no volvia nunca.
    expect(r.localY).toBe('y del otro');
  });

  it('R9-183: si la sesion termina con esa resolucion esperando detras del lote, su cursor no cae en la cuenta siguiente', async () => {
    const ana = 'uid-183-ana';
    const beto = 'uid-183-beto';
    const T = Date.now() - HOUR;
    const rel = relTo(T);
    const f = await engineFor(ana, T);
    const {engine, localStore} = f;
    await conflictZ(f, T);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(ana, 'X', x1);
    await settle();
    const g = holdGet('X');
    write(ana, 'X', {value: 'respaldo', updatedAt: T - DAY}); // B1: removed X
    await flush();
    await resolveZ(f);
    const control = {
      conflictos: engine.__getConflictsForTests().map(c => c.docId),
      lecturas: g.hits,
      cursorAna: rel(await storedCursor(ana)),
    };
    engine.stop();
    const betoCursor = T - 2 * HOUR;
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', beto),
      String(betoCursor),
    );
    await engine.start(beto);
    await settle();
    g.release();
    await settle();
    // Sin mirar la sesion, el cursor de Ana («ahora», el de keepMine) caia bajo
    // la clave y en la cache de Beto: su enganche siguiente ya no bajaba sus
    // propios docs de la ultima hora (la clase de R9-122.4).
    expect({
      control,
      cursorBeto: rel(await storedCursor(beto)),
      cacheBeto: rel(engine.__getCursorForTests('test')),
    }).toEqual({
      control: {conflictos: [], lecturas: 1, cursorAna: 1},
      cursorBeto: rel(betoCursor),
      cacheBeto: rel(betoCursor),
    });
    engine.stop();
  });

  it('R9-204: resuelto con keepMine mientras un lote espera su lectura, un reinicio antes de que la subida salga no vuelve a mostrar el conflicto', async () => {
    const uid = 'uid-204-reinicio';
    const T = Date.now() - HOUR;
    const f = await engineFor(uid, T);
    const {engine, localStore} = f;
    await conflictZ(f, T);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(uid, 'X', x1);
    await settle();
    const g = holdGet('X');
    write(uid, 'X', {value: 'respaldo', updatedAt: T - DAY}); // removed X
    await flush();
    await resolveZ(f);
    const control = {
      conflictos: engine.__getConflictsForTests().length,
      lecturas: g.hits,
      cola: engine.__getQueueForTests().map(q => q.id),
    };
    const vistos = new Set<string>();
    engine.stop();
    engine.subscribe(st =>
      st.conflicts.forEach(c =>
        vistos.add(
          `${c.docId}: ${(c.remoteVersion as {value?: string}).value}`,
        ),
      ),
    );
    await engine.start(uid);
    await settle();
    const trasArranque = engine.__getConflictsForTests().map(c => c.docId);
    g.release();
    await settle();

    // Pre-fix: keepMine encolaba lo mio re-sellado, pero la fila local seguia
    // con su `updatedAt` viejo; el cursor no paso de «lo suyo» (R9-183), y su
    // re-entrega tras el reinicio caia en la ventana de 30 s de esa fila: el
    // conflicto que el usuario acababa de contestar volvia.
    expect({
      control, // CONTROL: resuelto, la subida espera detras de la lectura
      trasArranque,
      vistos: [...vistos],
      localZ: localStore.get('Z')?.value,
    }).toEqual({
      control: {conflictos: 0, lecturas: 1, cola: ['Z']},
      trasArranque: [],
      vistos: [],
      localZ: 'z mio',
    });
    engine.stop();
  });

  it('lo mismo con la ventana de un `getLocal`, sin `removed` (ya existia antes de R9-124)', async () => {
    const uid = 'uid-175-getlocal';
    const T = Date.now() - HOUR;
    const {engine, localStore, adapter} = await engineFor(uid, T);
    const real = adapter.getLocal.bind(adapter);
    let hits = 0;
    let soltar: (() => void) | null = null;
    adapter.getLocal = async id => {
      if (id === 'X2' && hits === 0) {
        hits += 1;
        await new Promise<void>(res => {
          soltar = res;
        });
      }
      return real(id);
    };
    const y1 = {value: 'y del otro', updatedAt: T + 2 * MIN};
    fireRemote(uid, [
      {
        type: 'modified',
        doc: {
          id: 'X2',
          exists: true,
          data: () => ({value: 'x2', updatedAt: T + MIN}),
        },
      },
      {type: 'modified', doc: {id: 'Y', exists: true, data: () => y1}},
    ]);
    await flush();
    write(uid, 'W', {value: 'w', updatedAt: T + 20 * MIN});
    await settle();
    expect(hits).toBe(1); // CONTROL
    expect(localStore.has('Y')).toBe(false); // CONTROL
    engine.stop();
    if (soltar) (soltar as () => void)();
    await settle();
    await engine.start(uid);
    await settle();
    write(uid, 'Y', y1);
    await settle();
    expect(localStore.get('Y')?.value).toBe('y del otro');
    engine.stop();
  });

  it('un lote que espero en la cola a traves de un stop() no corre en la sesion de la cuenta siguiente', async () => {
    const ana = 'uid-175-ana';
    const beto = 'uid-175-beto';
    const T = Date.now() - HOUR;
    const rel = relTo(T);
    const {engine, localStore} = await engineFor(ana, T);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(ana, 'X', x1);
    await settle();
    const g = holdGet('X');
    write(ana, 'X', {value: 'respaldo', updatedAt: T - DAY}); // B1: removed X
    await flush();
    write(ana, 'Y', {value: 'y de ana', updatedAt: T + 30 * MIN}); // B2, en cola
    await settle();
    expect(g.hits).toBe(1); // CONTROL
    expect(localStore.has('Y')).toBe(false); // CONTROL: B2 espera detras de B1
    engine.stop();
    const betoCursor = T - 2 * HOUR;
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', beto),
      String(betoCursor),
    );
    await engine.start(beto);
    await settle();
    g.release();
    await settle();
    // Tomando la sesion al EMPEZAR el lote: la Y de Ana entraba en la sesion
    // de Beto, y su updatedAt, en el cursor de Beto.
    expect(localStore.has('Y')).toBe(false);
    expect(rel(await storedCursor(beto))).toBe(rel(betoCursor));
    engine.stop();
  });

  it('ese lote termina antes de empezar: no lee la nube desde la sesion de la cuenta siguiente', async () => {
    const ana = 'uid-175-ana2';
    const beto = 'uid-175-beto2';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(ana, T);
    for (const id of ['X', 'Q']) {
      const v = {value: id, updatedAt: T + MIN};
      localStore.set(id, v);
      write(ana, id, v);
    }
    await settle();
    const pedidas: string[] = [];
    const soltar = new Map<string, () => void>();
    mockGetGate = (_p, id) =>
      id === 'X' || id === 'Q'
        ? new Promise<void>(res => {
            pedidas.push(id);
            soltar.set(id, res);
          })
        : undefined;
    write(ana, 'X', {value: 'x vieja', updatedAt: T - DAY}); // B1: removed X
    await flush();
    write(ana, 'Q', {value: 'q vieja', updatedAt: T - DAY}); // B2: removed Q
    await settle();
    expect(pedidas).toEqual(['X']); // CONTROL: B2 espera detras de B1
    engine.stop();
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await engine.start(beto);
    await settle();
    soltar.get('X')!();
    await settle();
    expect(pedidas).toEqual(['X']);
    engine.stop();
    for (const s of soltar.values()) s();
    await settle();
  });

  it('la cuenta siguiente no espera detras de una lectura colgada de la anterior', async () => {
    const ana = 'uid-175-ana3';
    const beto = 'uid-175-beto3';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(ana, T);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(ana, 'X', x1);
    await settle();
    const g = holdGet('X'); // no vuelve durante la prueba
    write(ana, 'X', {value: 'respaldo', updatedAt: T - DAY});
    await flush();
    expect(g.hits).toBe(1); // CONTROL
    engine.stop();
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', beto), String(T));
    await engine.start(beto);
    await settle();
    write(beto, 'Z', {value: 'z de beto', updatedAt: T + 10 * MIN});
    await settle();
    expect(g.released).toBe(false); // CONTROL
    expect(localStore.get('Z')?.value).toBe('z de beto');
    engine.stop();
    g.release();
    await settle();
  });

  it('un re-enganche en la misma sesion (unregister + register) sigue esperando al lote del listener viejo', async () => {
    const r = await cutBatch('uid-175-reeng', async (f, T) => {
      f.engine.unregister('test');
      f.engine.register(f.adapter);
      await settle();
      write(f.engine.getActiveUid()!, 'W', {
        value: 'w',
        updatedAt: T + 20 * MIN,
      }); // por el listener NUEVO
      await settle();
    });
    expect(r.enVuelo.lecturas).toBe(1); // CONTROL
    expect(r.enVuelo.yAplicado).toBe(false); // CONTROL
    // Con una cola por listener, W adelantaba el cursor a 20 y Y no volvia.
    expect(r.localY).toBe('y del otro');
  });

  it('una lectura que no vuelve nunca: al vencer el plazo cuenta como fallida y los lotes de detras corren', async () => {
    const uid = 'uid-175-plazo';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    engine.__setLookupTimeoutForTests(40);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(uid, 'X', x1);
    await settle();
    const g = holdGet('X'); // no se suelta hasta el final
    write(uid, 'X', {value: 'respaldo', updatedAt: T - DAY}); // B1
    await flush();
    write(uid, 'Y', {value: 'y', updatedAt: T + 2 * MIN}); // B2
    await settle();
    expect(g.hits).toBe(1); // CONTROL
    expect(localStore.has('Y')).toBe(false); // CONTROL: B2 espera
    await sleep(120);
    await settle();
    expect(localStore.get('Y')?.value).toBe('y');
    // Como una lectura fallida: se deja lo local.
    expect(localStore.get('X')?.value).toBe('x1');
    engine.stop();
    g.release();
    await settle();
  });

  it('R9-187: un lote que lanza fuera de su guarda no para la cadena: los lotes de detras corren', async () => {
    // Hoy nada lanza fuera del `try` de `handleSnapshot`, asi que el `.catch`
    // de la cadena no se alcanza. Se queda por su costo: sin el, un lote que
    // lanzara dejaria la cadena rechazada, y ningun lote posterior de la
    // coleccion correria hasta el `stop()`, sin un aviso.
    const uid = 'uid-187-cadena';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    const lote = jest
      .spyOn(
        engine as unknown as {handleSnapshot: () => Promise<void>},
        'handleSnapshot',
      )
      .mockRejectedValueOnce(new Error('fuera de la guarda'));
    write(uid, 'doc-a', {value: 'a', updatedAt: T + MIN});
    await settle();
    write(uid, 'doc-b', {value: 'b', updatedAt: T + 2 * MIN});
    await settle();
    const lotes = lote.mock.calls.length;
    lote.mockRestore();

    // Sin el `.catch`, el rechazo del primer lote se escapa de la cadena, y jest
    // lo reporta como el fallo de esta prueba antes de llegar aqui. La cadena
    // queda rechazada, y un `.then` sobre una promesa rechazada no corre su
    // lote: ninguno de detras correria.
    expect({
      lotes, // CONTROL: el primero lanzo, y hubo otro detras
      avisado: loggerErrorSpy.mock.calls.some(([m]) =>
        String(m).includes('snapshot batch threw outside its own guard'),
      ),
      local: localStore.get('doc-b')?.value ?? null,
    }).toEqual({lotes: 2, avisado: true, local: 'b'});
    engine.stop();
  });

  it('la respuesta que llega despues del plazo se descarta', async () => {
    const uid = 'uid-175-tarde';
    const T = Date.now() - HOUR;
    const {engine, localStore, remoteDeleteCalls} = await engineFor(uid, T);
    engine.__setLookupTimeoutForTests(40);
    const x1 = {value: 'x1', updatedAt: T + MIN};
    localStore.set('X', x1);
    write(uid, 'X', x1);
    await settle();
    const g = holdGet('X');
    hardDelete(uid, 'X', x1); // la respuesta dira «no existe»
    await flush();
    write(uid, 'Y', {value: 'y', updatedAt: T + 2 * MIN});
    await settle();
    await sleep(120);
    await settle();
    expect(localStore.get('Y')?.value).toBe('y'); // CONTROL: el plazo vencio
    g.release();
    await settle();
    expect(remoteDeleteCalls).toEqual([]);
    expect(localStore.get('X')?.value).toBe('x1');
    expect(loggerErrorSpy).not.toHaveBeenCalled();
    engine.stop();
  });
});

describe('R9-663 — la ventana de 30 s es para lo que se editó AQUÍ, no para la copia que vino del otro teléfono', () => {
  // El otro teléfono guarda N y, menos de 30 s después, N2. Este aplica N
  // (LWW); al llegar N2, la ventana comparaba N2 con la copia local, que era
  // N: conflicto, con N como «lo mío» (un texto que este teléfono nunca
  // escribió), y «quedarme con lo mío» subía N sobre N2.
  async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) await flush();
  }
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  type Data = {value: string; updatedAt: number};

  /** Un teléfono con la colección ya sincronizada hasta `cursor`. */
  async function engineFor(uid: string, cursor: number, local?: Data) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    if (local) {
      fixture.localStore.set('doc-c', local as SyncEntity<TestEntity>);
    }
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    return {engine, ...fixture};
  }
  /** Una escritura del otro teléfono en la nube. */
  function write(uid: string, data: Data): void {
    fireRemote(uid, [
      {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => data}},
    ]);
  }
  /** Cada conflicto pendiente: «lo mío» contra «lo suyo». */
  const conflictos = (engine: SyncEngine) =>
    engine
      .__getConflictsForTests()
      .map(c => [c.localVersion.value, c.remoteVersion.value]);
  const nube = async (uid: string) => {
    const snap = await mockCollections
      .get(`users/${uid}/test`)!
      .doc('doc-c')
      .get();
    return snap.exists ? (snap.data() as Data).value : null;
  };

  it('dos escrituras del otro a menos de 30 s, con este teléfono en sesión: la segunda entra por LWW, sin conflicto', async () => {
    const uid = 'uid-663-dos';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T, {
      value: 'lo que había',
      updatedAt: T - DAY,
    });
    write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    const trasN = {
      local: localStore.get('doc-c')?.value,
      conflictos: conflictos(engine),
    };
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    // Antes: un conflicto con «lo mío» = N, y lo local se quedaba en N.
    expect({
      trasN,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
      subidas: mockDocSets.length,
    }).toEqual({
      trasN: {local: 'N: del otro', conflictos: []}, // CONTROL: N se aplicó
      conflictos: [],
      local: 'N2: del otro',
      subidas: 0,
    });
    engine.stop();
  });

  it.each([
    ['con su reloj', 62_000],
    ['sin mover el reloj de la fila', 60_000],
  ])(
    'CONTROL — tras aplicar N edito AQUÍ (%s), y el otro escribe a menos de 30 s: sigue siendo conflicto, con lo mío',
    async (_titulo, reloj) => {
      const uid = `uid-663-edito-${reloj}`;
      const T = Date.now() - HOUR;
      const {engine, localStore} = await engineFor(uid, T);
      write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
      await settle();
      const L = {value: 'L: lo edité yo', updatedAt: T + reloj};
      localStore.set('doc-c', L as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L);
      await settle();
      await engine.__flushForTests();
      await settle();
      const subio = await nube(uid);
      write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
      await settle();

      expect({
        subio,
        conflictos: conflictos(engine),
        local: localStore.get('doc-c')?.value,
      }).toEqual({
        subio: L.value, // CONTROL
        conflictos: [[L.value, 'N2: del otro']],
        local: L.value,
      });
      engine.stop();
    },
  );

  it('CONTROL — edito AQUÍ y la escritura todavía no llegó a la cola (la fila ya tiene mi reloj): es conflicto, con lo mío', async () => {
    const uid = 'uid-663-sin-cola';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T);
    write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    // La pantalla guardó la fila; su `queueWrite` viene después.
    const L = {value: 'L: lo edité yo', updatedAt: T + 62_000};
    localStore.set('doc-c', L as SyncEntity<TestEntity>);
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    expect({
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      conflictos: [[L.value, 'N2: del otro']],
      local: L.value,
    });
    engine.stop();
  });

  it('«quedarme con lo suyo» (sin nada mío que subir), y el otro vuelve a escribir a menos de 30 s: entra por LWW, sin conflicto nuevo', async () => {
    const uid = 'uid-663-suyo';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T, {
      value: 'L: lo mío',
      updatedAt: T + 60_000,
    });
    write(uid, {value: 'R: lo suyo', updatedAt: T + 65_000});
    await settle();
    const primero = conflictos(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    const trasElegir = {
      local: localStore.get('doc-c')?.value,
      // Al doc; el registro de la resolución va a otra colección.
      subidas: mockDocSets.filter(s => s.path === `users/${uid}/test`).length,
    };
    write(uid, {value: 'R2: lo suyo, otra vez', updatedAt: T + 70_000});
    await settle();

    // Antes: otro conflicto, con «lo mío» = R (lo que acababa de elegir del
    // otro).
    expect({
      primero,
      trasElegir,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      primero: [['L: lo mío', 'R: lo suyo']], // CONTROL: un conflicto real
      trasElegir: {local: 'R: lo suyo', subidas: 0},
      conflictos: [],
      local: 'R2: lo suyo, otra vez',
    });
    engine.stop();
  });

  it('una copia PROPIA que baja de la nube sigue siendo mía: una escritura del otro a menos de 30 s es conflicto', async () => {
    // La cola en disco con W (una restauración cuyo proceso murió antes del
    // commit, R9-668) y el almacén todavía con la copia vieja: al arrancar W
    // sube, y baja a este teléfono.
    const uid = 'uid-663-propia';
    const T = Date.now() - HOUR;
    const W = {value: 'W: lo restauré yo', updatedAt: T + 60_000};
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        {
          uid,
          collection: 'test',
          id: 'doc-c',
          data: {...W, deleted: false, deletedAt: null},
          queuedAt: T + 60_000,
          attempts: 0,
        },
      ]),
    );
    const {engine, localStore} = await engineFor(uid, T, {
      value: 'lo que había',
      updatedAt: T - DAY,
    });
    await engine.__flushForTests();
    await settle();
    const trasArrancar = {
      local: localStore.get('doc-c')?.value,
      nube: await nube(uid),
    };
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    expect({
      trasArrancar,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      trasArrancar: {local: W.value, nube: W.value}, // CONTROL: W bajó
      conflictos: [[W.value, 'N2: del otro']],
      local: W.value,
    });
    engine.stop();
  });

  // R9-663 (lo que quedaba) — la marca vivía en memoria: con un `stop()` o un
  // reinicio entre las dos entregas, la segunda volvía a dar el conflicto
  // falso. Ahora va a disco con la cola, por cuenta.
  it.each([
    ['un `stop()` y un `start()`', 'stop'],
    ['un reinicio (otro proceso)', 'reinicio'],
    ['el proceso que muere (sin `stop()`) y otro que arranca', 'muere'],
  ])(
    'con %s entre las dos entregas del otro, la segunda entra por LWW, sin conflicto',
    async (_titulo, corte) => {
      const uid = `uid-663-reinicio-${corte}`;
      const T = Date.now() - HOUR;
      const primero = await engineFor(uid, T, {
        value: 'lo que había',
        updatedAt: T - DAY,
      });
      const {adapter, localStore} = primero;
      let engine = primero.engine;
      write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
      await settle();
      // Muerto, no escribe nada más: lo que no llegó a disco se perdió.
      if (corte !== 'muere') engine.stop();
      await settle();
      if (corte !== 'stop') {
        engine = new SyncEngine();
        engine.register(adapter);
      }
      await engine.start(uid);
      await settle();
      write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
      await settle();

      // Antes: un conflicto con «lo mío» = N, y lo local se quedaba en N.
      expect({
        conflictos: conflictos(engine),
        local: localStore.get('doc-c')?.value,
        subidas: mockDocSets.length,
      }).toEqual({conflictos: [], local: 'N2: del otro', subidas: 0});
      engine.stop();
      if (corte === 'muere') primero.engine.stop();
    },
  );

  it('CONTROL — tras aplicar N, reinicio; edito AQUÍ sin red (queda en cola); otro reinicio y el otro escribe a menos de 30 s: es conflicto, con lo mío', async () => {
    const uid = 'uid-663-reinicio-pendiente';
    const T = Date.now() - HOUR;
    const primero = await engineFor(uid, T);
    const {adapter, localStore} = primero;
    write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    primero.engine.stop();
    await settle();
    let engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    await settle();
    engine.__setOnlineForTests(false);
    const L = {value: 'L: lo edité yo', updatedAt: T + 62_000};
    localStore.set('doc-c', L as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L);
    await settle();
    engine.stop();
    await settle();
    engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    engine.__setOnlineForTests(false);
    await settle();
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    expect({
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
      cola: engine
        .__getQueueForTests()
        .map(q => (q.data as {value?: string}).value),
    }).toEqual({
      conflictos: [[L.value, 'N2: del otro']],
      local: L.value,
      cola: [L.value],
    });
    engine.stop();
  });

  it.each([
    ['un `stop()` y un `start()`', false],
    ['un reinicio (otro proceso)', true],
  ])(
    'CONTROL — tras aplicar N edito AQUÍ sin mover el reloj y sube; con %s, el otro escribe a menos de 30 s: es conflicto, con lo mío',
    async (_titulo, otroProceso) => {
      const uid = `uid-663-mismo-reloj-${otroProceso}`;
      const T = Date.now() - HOUR;
      const primero = await engineFor(uid, T);
      const {adapter, localStore} = primero;
      let engine = primero.engine;
      write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
      await settle();
      const L = {value: 'L: lo edité yo', updatedAt: T + 60_000};
      localStore.set('doc-c', L as SyncEntity<TestEntity>);
      engine.queueWrite('test', 'doc-c', L);
      await settle();
      await engine.__flushForTests();
      await settle();
      const subio = await nube(uid);
      engine.stop();
      await settle();
      if (otroProceso) {
        engine = new SyncEngine();
        engine.register(adapter);
      }
      await engine.start(uid);
      await settle();
      write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
      await settle();

      expect({
        subio,
        conflictos: conflictos(engine),
        local: localStore.get('doc-c')?.value,
      }).toEqual({
        subio: L.value, // CONTROL
        conflictos: [[L.value, 'N2: del otro']],
        local: L.value,
      });
      engine.stop();
    },
  );

  it('la marca es de la cuenta: tras aplicar N con Ana, Beto en el mismo teléfono no la hereda (pregunta, como antes)', async () => {
    const ana = 'uid-663-ana';
    const beto = 'uid-663-beto';
    const T = Date.now() - HOUR;
    const primero = await engineFor(ana, T);
    const {adapter, localStore} = primero;
    write(ana, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    primero.engine.stop();
    await settle();
    await AsyncStorage.setItem(`@sync_first_push_done:${beto}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', beto), String(T));
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(beto);
    await settle();
    write(beto, {value: 'N2: de Beto', updatedAt: T + 65_000});
    await settle();

    expect({
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      conflictos: [['N: del otro', 'N2: de Beto']],
      local: 'N: del otro',
    });
    engine.stop();
  });

  it('con las marcas ilegibles al arrancar, lo que el motor no sabe lo pregunta (como antes): no lo decide en silencio', async () => {
    const uid = 'uid-663-ilegible';
    const T = Date.now() - HOUR;
    const primero = await engineFor(uid, T);
    const {adapter, localStore} = primero;
    write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    primero.engine.stop();
    await settle();
    const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
    const realGet = getItemMock.getMockImplementation()!;
    let fallidas = 0;
    getItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k.startsWith('@sync_marks:')) {
        fallidas += 1;
        throw new Error('ilegible');
      }
      return realGet(k, ...rest);
    });
    let engine: SyncEngine;
    try {
      engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();
    } finally {
      getItemMock.mockImplementation(realGet);
    }
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    expect({
      fallidas,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      fallidas: 1,
      conflictos: [['N: del otro', 'N2: del otro']],
      local: 'N: del otro',
    });
    engine.stop();
  });

  // R9-663 — a disco llegan las `MAX_MARKS` (256) marcas MÁS NUEVAS por reloj.
  // Con 257, la más vieja queda fuera: tras un reinicio esa solo pregunta
  // (como antes); la más nueva y la más vieja de las que quedan siguen
  // marcadas. Cae si el tope guarda las más viejas, o si es menor que 256.
  it('con más marcas que el tope, al disco van las MÁS NUEVAS: tras un reinicio la expulsada solo pregunta, las demás entran por LWW', async () => {
    const uid = 'uid-663-tope';
    const T = Date.now() - HOUR;
    const primero = await engineFor(uid, T);
    const {adapter, localStore} = primero;
    const N = 257;
    const reloj = (i: number) => T + 60_000 + i;
    fireRemote(
      uid,
      Array.from({length: N}, (_, i) => ({
        type: 'added',
        doc: {
          id: `doc-${i}`,
          exists: true,
          data: () => ({value: `N${i}: del otro`, updatedAt: reloj(i)}),
        },
      })),
    );
    await settle();
    const aplicadas = Array.from({length: N}, (_, i) =>
      localStore.get(`doc-${i}`),
    ).filter(Boolean).length;
    primero.engine.stop();
    await settle();
    const enDisco = Object.keys(
      JSON.parse((await AsyncStorage.getItem(`@sync_marks:${uid}`)) ?? '{}')
        .theirs ?? {},
    ).length;
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    await settle();
    // El otro vuelve a escribir, a menos de 30 s: la expulsada (0), la más
    // vieja de las que quedan (1) y la más nueva (256).
    const otraVez = [0, 1, N - 1];
    fireRemote(
      uid,
      otraVez.map(i => ({
        type: 'modified',
        doc: {
          id: `doc-${i}`,
          exists: true,
          data: () => ({value: `M${i}: del otro`, updatedAt: reloj(i) + 5_000}),
        },
      })),
    );
    await settle();

    expect({
      aplicadas,
      enDisco,
      conflictos: conflictos(engine),
      local: otraVez.map(i => localStore.get(`doc-${i}`)?.value),
    }).toEqual({
      aplicadas: N, // CONTROL
      enDisco: 256,
      conflictos: [['N0: del otro', 'M0: del otro']],
      local: ['N0: del otro', 'M1: del otro', `M${N - 1}: del otro`],
    });
    engine.stop();
  });

  it('CONTROL — tras aplicar N, otro proceso: edito AQUÍ sin mover el reloj mientras arranca (antes de leer las marcas), y el otro escribe a menos de 30 s: es conflicto, con lo mío', async () => {
    const uid = 'uid-663-edito-al-arrancar';
    const T = Date.now() - HOUR;
    const primero = await engineFor(uid, T);
    const {adapter, localStore} = primero;
    write(uid, {value: 'N: del otro', updatedAt: T + 60_000});
    await settle();
    primero.engine.stop();
    await settle();
    const engine = new SyncEngine();
    engine.register(adapter);
    const arrancando = engine.start(uid);
    const L = {value: 'L: lo edité yo', updatedAt: T + 60_000};
    localStore.set('doc-c', L as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', L);
    await arrancando;
    await settle();
    await engine.__flushForTests();
    await settle();
    const subio = await nube(uid);
    write(uid, {value: 'N2: del otro', updatedAt: T + 65_000});
    await settle();

    // Con la marca de N tomada de vuelta, N2 pisaba L en silencio.
    expect({
      subio,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      subio: L.value, // CONTROL
      conflictos: [[L.value, 'N2: del otro']],
      local: L.value,
    });
    engine.stop();
  });

  it('«quedarme con lo suyo», un `stop()` y un `start()`, y el otro vuelve a escribir a menos de 30 s: entra por LWW, sin conflicto nuevo', async () => {
    const uid = 'uid-663-suyo-corte';
    const T = Date.now() - HOUR;
    const {engine, localStore} = await engineFor(uid, T, {
      value: 'L: lo mío',
      updatedAt: T + 60_000,
    });
    write(uid, {value: 'R: lo suyo', updatedAt: T + 65_000});
    await settle();
    const primero = conflictos(engine);
    await engine.resolveConflict('test__doc-c', 'keepTheirs');
    await settle();
    engine.stop();
    await settle();
    await engine.start(uid);
    await settle();
    write(uid, {value: 'R2: lo suyo, otra vez', updatedAt: T + 70_000});
    await settle();

    expect({
      primero,
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      primero: [['L: lo mío', 'R: lo suyo']], // CONTROL: un conflicto real
      conflictos: [],
      local: 'R2: lo suyo, otra vez',
    });
    engine.stop();
  });

  // R9-689 (fusionado aquí) — lo mismo con mi PROPIA escritura: `recentAcked`
  // vivía en memoria, y la entrada de W1 escrita en el proceso siguiente no
  // llevaba el reloj de W0.
  /** `enVuelo`: la subida de W0 sigue en vuelo cuando la sesión termina
   *  (`stop()` la da por tomada), y el servidor la toma después. */
  async function w0SubeYW1EnCola(uid: string, enVuelo = false) {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    const ahora = Date.now();
    let engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    let abrir: () => void = () => {};
    if (enVuelo) {
      const puerta = new Promise<void>(r => (abrir = r));
      mockSetGate = (_p, id) => (id === 'doc-c' ? puerta : undefined);
    }
    const W0 = {value: 'W0: mía', updatedAt: ahora - 20_000};
    fixture.localStore.set('doc-c', W0 as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W0);
    await settle();
    if (!enVuelo) await engine.__flushForTests();
    await settle();
    engine.stop();
    mockSetGate = null;
    abrir();
    await settle();
    const subio = await nube(uid);
    // Proceso 2: arranca, se queda sin red, reedita a los 10 s, se cierra.
    engine = new SyncEngine();
    engine.register(fixture.adapter);
    await engine.start(uid);
    await settle();
    engine.__setOnlineForTests(false);
    const W1 = {value: 'W1: mía', updatedAt: ahora - 10_000};
    fixture.localStore.set('doc-c', W1 as SyncEntity<TestEntity>);
    engine.queueWrite('test', 'doc-c', W1);
    await settle();
    engine.stop();
    await settle();
    return {...fixture, subio, ahora, W1};
  }

  it.each([
    ['', false],
    [' (su subida en vuelo al cerrar la sesión)', true],
  ])(
    'R9-689: W0 subió%s; reinicio; sin red W1 a los 10 s queda en cola; reinicio en línea: el primer snapshot trae W0 y no hay conflicto, W1 sube',
    async (_titulo, enVuelo) => {
      const uid = `uid-689-f2-${enVuelo}`;
      const {adapter, localStore, subio, W1} = await w0SubeYW1EnCola(
        uid,
        enVuelo,
      );
      mockDocSets.length = 0;
      const engine = new SyncEngine();
      engine.register(adapter);
      await engine.start(uid);
      await settle();
      await engine.__flushForTests();
      await settle();

      // Antes: «lo mío W1» contra «lo suyo W0».
      expect({
        subio,
        conflictos: conflictos(engine),
        local: localStore.get('doc-c')?.value,
        nube: await nube(uid),
        cola: engine.__getQueueForTests().length,
      }).toEqual({
        subio: 'W0: mía', // CONTROL
        conflictos: [],
        local: W1.value,
        nube: W1.value,
        cola: 0,
      });
      engine.stop();
    },
  );

  it('CONTROL R9-689: igual, pero con la app cerrada el otro escribe O a menos de 30 s de W1: es conflicto, con W1 como lo mío', async () => {
    const uid = 'uid-689-otro';
    const {adapter, localStore, ahora, W1} = await w0SubeYW1EnCola(uid);
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start(uid);
    engine.__setOnlineForTests(false);
    await settle();
    write(uid, {value: 'O: del otro', updatedAt: ahora - 5_000});
    await settle();

    expect({
      conflictos: conflictos(engine),
      local: localStore.get('doc-c')?.value,
      cola: engine
        .__getQueueForTests()
        .map(q => (q.data as {value?: string}).value),
    }).toEqual({
      conflictos: [[W1.value, 'O: del otro']],
      local: W1.value,
      cola: [W1.value],
    });
    engine.stop();
  });
});

describe('R9-126 (1) / R9-198 — lo que espera en la cola no sube antes de que el listener aplique el primer snapshot del servidor', () => {
  // Al arrancar, el `flush` de NetInfo salía antes del `onSnapshot`, y el de
  // `start()` antes de la primera entrega. El SDK muestra esa escritura encima
  // de la copia de la nube y no entrega la copia: una edición más nueva del
  // otro teléfono se perdía debajo (la nube y este teléfono con la vieja, el
  // otro con la nueva, para siempre), y un conflicto retenido se asentaba sin
  // que el usuario eligiera.
  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await flush();
  }
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  type Data = {value: string; updatedAt: number};

  const coll = (uid: string, col = 'test') => {
    mockFirestoreFn().collection(`users/${uid}/${col}`);
    return mockCollections.get(`users/${uid}/${col}`) as MockCollRef & {
      __fire: (c: unknown[]) => void;
      __fireError: (e: Error) => void;
      __fireMetadataSync: () => void;
    };
  };
  /** Una escritura del otro teléfono en la nube. */
  function write(uid: string, data: Data, id = 'doc-c'): void {
    coll(uid).__fire([
      {type: 'modified', doc: {id, exists: true, data: () => data}},
    ]);
  }
  const nube = async (uid: string, id = 'doc-c', col = 'test') => {
    const snap = await coll(uid, col).doc(id).get();
    return snap.exists ? (snap.data() as Data).value : null;
  };
  const conflictos = (engine: SyncEngine) =>
    engine
      .__getConflictsForTests()
      .map(c => [c.localVersion.value, c.remoteVersion.value]);
  const subidas = () => mockDocSets.map(s => (s.data as Data).value);
  const marcaDe = async (uid: string) =>
    JSON.parse(
      (await AsyncStorage.getItem(unsettledStorageKey('test', uid))) ?? '{}',
    ) as Record<string, number>;
  async function yaSincronizado(uid: string, cursor: number): Promise<void> {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
  }
  /** Un proceso de este teléfono: un motor nuevo sobre el almacén `store`. */
  function proceso(store?: Map<string, SyncEntity<TestEntity>>) {
    const fixture = makeAdapter({getMaterialFields: () => ['value']});
    for (const [k, v] of store ?? []) fixture.localStore.set(k, v);
    const engine = new SyncEngine();
    engine.register(fixture.adapter);
    return {engine, ...fixture};
  }
  /** Control de la carrera: cuántos docs había ENTREGADO el enganche cuando
   *  salió cada `set` (0: la subida salió antes de la primera entrega). */
  function entregasAlSubir(): number[] {
    const vistas: number[] = [];
    mockSetGate = () => {
      vistas.push(mockDelivered.filter(d => d.via === 'attach').length);
      return undefined;
    };
    return vistas;
  }
  /** La cola en disco, como la deja un proceso que murió. */
  async function colaEnDisco(
    uid: string,
    data: Data,
    id = 'doc-c',
    collection = 'test',
  ): Promise<void> {
    await AsyncStorage.setItem(
      '@sync_queue_v1',
      JSON.stringify([
        {
          uid,
          collection,
          id,
          data: {...data, deleted: false, deletedAt: null},
          queuedAt: data.updatedAt,
          attempts: 0,
        },
      ]),
    );
  }
  /** W editada sin red en un proceso que se cierra: queda en la cola en disco,
   *  sin intentos. `N` es lo que este teléfono y la nube tenían. */
  async function editadaSinRedYCerrada(uid: string, T: number, W: Data) {
    await yaSincronizado(uid, T);
    const N = {value: 'N: lo que había', updatedAt: T - DAY};
    const p1 = proceso(new Map([['doc-c', N]]));
    write(uid, N);
    await p1.engine.start(uid);
    await settle();
    p1.engine.__setOnlineForTests(false);
    p1.localStore.set('doc-c', W);
    p1.engine.queueWrite('test', 'doc-c', W);
    await settle();
    const enCola = p1.engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    p1.engine.stop();
    await settle();
    return {store: p1.localStore, enCola};
  }

  it('una edición en cola, la app cerrada, el otro escribe DESPUÉS, y la app vuelve: lo del otro baja primero y mi edición vieja no sube encima', async () => {
    const uid = 'uid-198-despues';
    const T = Date.now() - HOUR;
    const W = {value: 'W: mío', updatedAt: T + 60_000};
    const {store, enCola} = await editadaSinRedYCerrada(uid, T, W);
    write(uid, {value: 'N2: del otro', updatedAt: T + 180_000});
    const alSubir = entregasAlSubir();
    const p2 = proceso(store);
    await p2.engine.start(uid);
    await settle();

    // Antes: W subía antes del `onSnapshot` (`alSubir: [0]`), la primera
    // entrega la traía encima de N2, y quedaban la nube y este teléfono con W
    // y el otro con N2.
    expect({
      enCola, // CONTROL: W esperaba, sin intentos
      enLinea: p2.engine.getState().isOnline, // CONTROL
      alSubir,
      local: p2.localStore.get('doc-c')?.value,
      nube: await nube(uid),
      cola: p2.engine.__getQueueForTests().map(q => q.id),
      subidas: subidas(),
      conflictos: conflictos(p2.engine),
    }).toEqual({
      enCola: [['doc-c', 0]],
      enLinea: true,
      alSubir: [],
      local: 'N2: del otro',
      nube: 'N2: del otro',
      cola: [],
      subidas: [],
      conflictos: [],
    });
    p2.engine.stop();
  });

  it('lo mismo con lo del otro a menos de 30 s de mi edición: es un conflicto, como con los dos teléfonos en línea, y mi edición sube después', async () => {
    const uid = 'uid-198-ventana';
    const T = Date.now() - HOUR;
    const W = {value: 'W: mío', updatedAt: T + 60_000};
    const {store} = await editadaSinRedYCerrada(uid, T, W);
    write(uid, {value: 'N2: del otro', updatedAt: T + 70_000});
    const alSubir = entregasAlSubir();
    const p2 = proceso(store);
    await p2.engine.start(uid);
    await settle();

    // Antes: W subía primero y N2 se perdía sin preguntar. Ahora el usuario
    // elige; W sube igual mientras tanto (R9-161), DESPUÉS de la entrega.
    expect({
      alSubir,
      conflictos: conflictos(p2.engine),
      local: p2.localStore.get('doc-c')?.value,
      subidas: subidas(),
    }).toEqual({
      alSubir: [1],
      conflictos: [['W: mío', 'N2: del otro']],
      local: 'W: mío',
      subidas: ['W: mío'],
    });
    p2.engine.stop();
  });

  /** Un conflicto L/R retenido, y una edición W de este teléfono que espera en
   *  la cola sin intentos; el proceso se cierra. */
  async function conflictoRetenidoYEdicion(uid: string, T: number) {
    await yaSincronizado(uid, T);
    const L = {value: 'lo mío', updatedAt: T + 60_000};
    const R = {value: 'lo suyo', updatedAt: T + 65_000};
    const p1 = proceso(new Map([['doc-c', L]]));
    await p1.engine.start(uid);
    await settle();
    write(uid, R);
    await settle();
    const antes = conflictos(p1.engine);
    p1.engine.__setOnlineForTests(false);
    const W = {value: 'lo mío editado', updatedAt: T + 120_000};
    p1.localStore.set('doc-c', W);
    p1.engine.queueWrite('test', 'doc-c', W);
    await settle();
    const enCola = p1.engine.__getQueueForTests().map(q => [q.id, q.attempts]);
    return {p1, antes, enCola, R};
  }

  it('R9-198: con un conflicto retenido y mi edición vencida en la cola, tras reiniciar el conflicto VUELVE (la edición ya no sube antes de que se vuelva a detectar)', async () => {
    const uid = 'uid-198-retenido';
    const T = Date.now() - HOUR;
    const {p1, antes, enCola, R} = await conflictoRetenidoYEdicion(uid, T);
    p1.engine.stop();
    await settle();
    const alSubir = entregasAlSubir();
    const p2 = proceso(p1.localStore);
    await p2.engine.start(uid);
    await settle();

    // Antes: la edición subía primero, la primera entrega la traía encima de
    // «lo suyo», y el conflicto se asentaba solo, con la marca borrada.
    expect({
      antes, // CONTROL: el conflicto existía
      enCola, // CONTROL: la edición esperaba sin intentos (vencida)
      alSubir,
      conflictos: conflictos(p2.engine),
      marca: await marcaDe(uid),
      local: p2.localStore.get('doc-c')?.value,
    }).toEqual({
      antes: [['lo mío', 'lo suyo']],
      enCola: [['doc-c', 0]],
      alSubir: [1],
      conflictos: [['lo mío editado', 'lo suyo']],
      marca: {'doc-c': R.updatedAt},
      local: 'lo mío editado',
    });
    p2.engine.stop();
  });

  it('R9-198 con R9-164: el otro reescribe el doc BAJO EL PISO con la app cerrada; el primer snapshot no lo nombra, y la lectura que lo busca corre antes de que mi edición suba: el conflicto vuelve con su respaldo', async () => {
    const uid = 'uid-198-bajo-el-piso';
    const T = Date.now() - HOUR;
    const {p1, enCola} = await conflictoRetenidoYEdicion(uid, T);
    p1.engine.stop();
    await settle();
    // Con la app cerrada: la marca sigue en «lo suyo», y el respaldo queda
    // por debajo del piso del enganche siguiente.
    const respaldo = {value: 'su respaldo viejo', updatedAt: T - DAY};
    write(uid, respaldo);
    const antesDeArrancar = mockDelivered.length;
    const lecturasAntes = coll(uid).doc('doc-c').get.mock.calls.length;
    const p2 = proceso(p1.localStore);
    await p2.engine.start(uid);
    await settle();
    await settle();

    // Soltada la cola al aplicar el primer snapshot (y no tras esa lectura),
    // la edición subía antes, la lectura la veía encima del respaldo, y el
    // conflicto se asentaba solo.
    expect({
      enCola, // CONTROL
      // CONTROL: el primer snapshot no trajo el doc, y se leyó.
      entregadoAlEnganchar: mockDelivered
        .slice(antesDeArrancar)
        .filter(d => d.via === 'attach')
        .map(d => d.id),
      lecturas: coll(uid).doc('doc-c').get.mock.calls.length - lecturasAntes,
      conflictos: conflictos(p2.engine),
      marca: await marcaDe(uid),
      local: p2.localStore.get('doc-c')?.value,
    }).toEqual({
      enCola: [['doc-c', 0]],
      entregadoAlEnganchar: [],
      lecturas: 1,
      conflictos: [['lo mío editado', 'su respaldo viejo']],
      marca: {'doc-c': respaldo.updatedAt},
      local: 'lo mío editado',
    });
    p2.engine.stop();
  });

  it('con solo la caché entregada nada sube (y el flush no gira en vacío); cuando llega el servidor, primero baja lo del otro', async () => {
    const uid = 'uid-198-cache';
    const T = Date.now() - HOUR;
    await yaSincronizado(uid, T);
    const N = {value: 'N: lo que había', updatedAt: T - DAY};
    mockAttachFromCache = true;
    const {engine, localStore} = proceso(new Map([['doc-c', N]]));
    await engine.start(uid);
    await settle();
    // Una edición hecha en ESTA sesión, en línea, antes del primer snapshot
    // del servidor: espera igual que una que venía en la cola.
    const W = {value: 'W: mío', updatedAt: T + 60_000};
    localStore.set('doc-c', W);
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    await engine.__flushForTests();
    await settle();
    const conCache = {
      enLinea: engine.getState().isOnline,
      subidas: coll(uid).doc('doc-c').set.mock.calls.length,
      pendientes: engine.getState().pendingWrites,
      cola: engine.__getQueueForTests().map(q => [q.id, q.attempts]),
    };
    // El servidor: lo que la caché no tenía.
    write(uid, {value: 'N2: del otro', updatedAt: T + 180_000});
    coll(uid).__fireMetadataSync();
    await settle();

    expect({
      conCache,
      local: localStore.get('doc-c')?.value,
      nube: await nube(uid),
      cola: engine.__getQueueForTests().map(q => q.id),
      subidas: subidas(),
    }).toEqual({
      conCache: {
        enLinea: true, // CONTROL: no es la espera de «sin red»
        subidas: 0,
        pendientes: 1,
        cola: [['doc-c', 0]],
      },
      local: 'N2: del otro',
      nube: 'N2: del otro',
      cola: [],
      subidas: [],
    });
    engine.stop();
  });

  it('la espera termina con el snapshot del servidor aunque no traiga ningún cambio: lo encolado sube', async () => {
    const uid = 'uid-198-sin-cambios';
    const T = Date.now() - HOUR;
    await yaSincronizado(uid, T);
    const W = {value: 'W: mío', updatedAt: T + 60_000};
    await colaEnDisco(uid, W);
    mockAttachFromCache = true;
    const {engine} = proceso(new Map([['doc-c', W]]));
    await engine.start(uid);
    await settle();
    const conCache = subidas();
    coll(uid).__fireMetadataSync();
    await settle();

    expect({
      conCache,
      subidas: subidas(),
      cola: engine.__getQueueForTests().length,
      pendientes: engine.getState().pendingWrites,
    }).toEqual({conCache: [], subidas: ['W: mío'], cola: 0, pendientes: 0});
    engine.stop();
  });

  it('cada sesión espera a la suya: lo editado sin sesión sube cuando la cuenta vuelve, DESPUÉS de lo que el otro escribió mientras tanto', async () => {
    const uid = 'uid-198-sin-sesion';
    const T = Date.now() - HOUR;
    await yaSincronizado(uid, T);
    const N = {value: 'N: lo que había', updatedAt: T - DAY};
    const {engine, localStore} = proceso(new Map([['doc-c', N]]));
    write(uid, N);
    await engine.start(uid);
    await settle();
    // La sesión termina (la primera ya había recibido al servidor), y el
    // usuario edita sin sesión: va a la cola de la cuenta dueña (R9-38).
    engine.stop();
    await settle();
    const W = {value: 'W: sin sesión', updatedAt: T + 60_000};
    localStore.set('doc-c', W);
    engine.queueWrite('test', 'doc-c', W);
    await settle();
    const enCola = engine.__getQueueForTests().map(q => [q.uid, q.id]);
    write(uid, {value: 'N2: del otro', updatedAt: T + 180_000});
    const alSubir = entregasAlSubir();
    await engine.start(uid);
    await settle();

    expect({
      enCola, // CONTROL
      alSubir,
      local: localStore.get('doc-c')?.value,
      nube: await nube(uid),
      subidas: subidas(),
    }).toEqual({
      enCola: [[uid, 'doc-c']],
      alSubir: [],
      local: 'N2: del otro',
      nube: 'N2: del otro',
      subidas: [],
    });
    engine.stop();
  });

  it('la escritura de otra cuenta sigue aparcada: no sube en la sesión de Beto, y al volver Ana espera a SU snapshot', async () => {
    const T = Date.now() - HOUR;
    await yaSincronizado('uid-198-ana', T);
    await yaSincronizado('uid-198-beto', T);
    const W = {value: 'W: de Ana', updatedAt: T + 60_000};
    await colaEnDisco('uid-198-ana', W);
    const {engine} = proceso(new Map([['doc-c', W]]));
    await engine.start('uid-198-beto');
    await settle();
    const conBeto = subidas();
    engine.stop();
    await settle();
    mockAttachFromCache = true;
    await engine.start('uid-198-ana');
    await settle();
    const anaConCache = subidas();
    coll('uid-198-ana').__fireMetadataSync();
    await settle();

    expect({
      conBeto,
      anaConCache,
      subidas: mockDocSets.map(s => [s.path, (s.data as Data).value]),
    }).toEqual({
      conBeto: [],
      anaConCache: [],
      subidas: [['users/uid-198-ana/test', 'W: de Ana']],
    });
    engine.stop();
  });

  describe('nada espera donde no hay a qué esperar', () => {
    it('una colección sin adapter (una entrada vieja de `reviewEvents`, R9-615) sube al arrancar, sin esperar al listener de otra', async () => {
      const uid = 'uid-198-sin-adapter';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      await colaEnDisco(
        uid,
        {value: 'evento viejo', updatedAt: T},
        'ev-1',
        'reviewEvents',
      );
      // La colección con adapter se queda con solo la caché.
      mockAttachFromCache = true;
      const {engine} = proceso();
      await engine.start(uid);
      await settle();

      expect({
        nube: await nube(uid, 'ev-1', 'reviewEvents'),
        cola: engine.__getQueueForTests().length,
      }).toEqual({nube: 'evento viejo', cola: 0});
      engine.stop();
    });

    it('el listener falla antes de traer nada del servidor: lo encolado sube, como antes', async () => {
      const uid = 'uid-198-error';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      mockAttachFromCache = true;
      const {engine} = proceso(new Map([['doc-c', W]]));
      await engine.start(uid);
      await settle();
      const conCache = subidas();
      coll(uid).__fireError(new Error('unavailable'));
      await settle();

      expect({conCache, subidas: subidas()}).toEqual({
        conCache: [],
        subidas: ['W: mío'],
      });
      engine.stop();
    });

    it('el enganche no puede ni armar la colección: lo encolado sube, como antes', async () => {
      const uid = 'uid-198-sin-listener';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      const real = mockFirestoreFn.getMockImplementation()!;
      let lanzadas = 0;
      mockFirestoreFn.mockImplementation(() => ({
        collection: jest.fn((path: string) => {
          // Solo el enganche (la primera vez que el motor pide la colección).
          if (path === `users/${uid}/test` && lanzadas === 0) {
            lanzadas += 1;
            throw new Error('collection: boom');
          }
          return mockMakeCollection(path);
        }),
      }));
      const {engine} = proceso(new Map([['doc-c', W]]));
      try {
        await engine.start(uid);
        await settle();
        await engine.__flushForTests();
        await settle();

        expect({
          lanzadas, // CONTROL: el enganche falló
          escucha: mockCollections.get(`users/${uid}/test`)?.onSnapshot.mock
            .calls.length, // CONTROL: no hay listener
          subidas: subidas(),
          cola: engine.__getQueueForTests().length,
        }).toEqual({lanzadas: 1, escucha: 0, subidas: ['W: mío'], cola: 0});
      } finally {
        mockFirestoreFn.mockImplementation(real);
        engine.stop();
      }
    });

    it('un re-enganche en la misma sesión (`unregister` + `register`) vuelve a esperar a su listener', async () => {
      const uid = 'uid-198-reenganche';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const {engine, adapter, localStore} = proceso();
      await engine.start(uid);
      await settle();
      engine.unregister('test');
      mockAttachFromCache = true;
      engine.register(adapter);
      await settle();
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      localStore.set('doc-c', W);
      engine.queueWrite('test', 'doc-c', W);
      await settle();
      const conCache = subidas();
      coll(uid).__fireMetadataSync();
      await settle();

      expect({conCache, subidas: subidas()}).toEqual({
        conCache: [],
        subidas: ['W: mío'],
      });
      engine.stop();
    });
  });

  describe('la cola por delante del almacén (R9-668): el eco de la escritura en cola misma entra en lo local', () => {
    // La cola llega al disco antes del commit de una restauración. Mientras
    // subía antes del enganche, esa escritura bajaba después a este teléfono;
    // ahora espera, su eco llega con ella todavía en la cola, y la guarda de
    // R9-245 no lo aplicaba: este teléfono con la fila vieja y la nube con la
    // restaurada.
    it('una fila que el almacén nunca tuvo (el proceso murió antes del commit): sube, y queda también en este teléfono', async () => {
      const uid = 'uid-198-sin-fila';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: lo restauré yo', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      const {engine, localStore, remoteUpsertCalls} = proceso();
      await engine.start(uid);
      await settle();

      expect({
        subidas: subidas(),
        nube: await nube(uid),
        local: localStore.get('doc-c')?.value ?? null,
        aplicadas: remoteUpsertCalls.map(c => c.data.value),
        conflictos: conflictos(engine),
      }).toEqual({
        subidas: [W.value],
        nube: W.value,
        local: W.value,
        aplicadas: [W.value],
        conflictos: [],
      });
      engine.stop();
    });

    it('una fila más vieja que la entrada en cola: sube, y este teléfono queda con ella', async () => {
      const uid = 'uid-198-fila-vieja';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: lo restauré yo', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      const {engine, localStore} = proceso(
        new Map([['doc-c', {value: 'lo que había', updatedAt: T - DAY}]]),
      );
      await engine.start(uid);
      await settle();

      expect({
        subidas: subidas(),
        local: localStore.get('doc-c')?.value,
        conflictos: conflictos(engine),
      }).toEqual({subidas: [W.value], local: W.value, conflictos: []});
      engine.stop();
    });

    it('R9-738: esa copia PROPIA, de ahora, no se anota «del otro» en disco antes de aplicarla: el proceso muere al aplicarla, y lo que el otro escribe a menos de 30 s se pregunta, con lo mío', async () => {
      const uid = 'uid-738-propia';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: lo restauré yo', updatedAt: Date.now()};
      const O = {value: 'O: del otro', updatedAt: W.updatedAt + 5_000};
      await colaEnDisco(uid, W);
      const p1 = proceso();
      // La muerte: la fila entra en el almacén, y desde ahí ninguna escritura
      // de AsyncStorage llega a disco.
      const disco = AsyncStorage as unknown as {
        multiSet: jest.Mock;
        multiRemove: jest.Mock;
      };
      const realSet = disco.multiSet.getMockImplementation()!;
      const realRemove = disco.multiRemove.getMockImplementation()!;
      let muerto = false;
      disco.multiSet.mockImplementation((pairs: unknown, cb?: unknown) =>
        muerto ? Promise.resolve(null) : realSet(pairs, cb),
      );
      disco.multiRemove.mockImplementation((keys: unknown, cb?: unknown) =>
        muerto ? Promise.resolve(null) : realRemove(keys, cb),
      );
      const aplicar = p1.adapter.applyRemoteUpsert.bind(p1.adapter);
      p1.adapter.applyRemoteUpsert = async (id, data) => {
        await aplicar(id, data);
        muerto = true;
      };
      let p2: ReturnType<typeof proceso> | null = null;
      try {
        await p1.engine.start(uid);
        await settle();
        const marcas = await AsyncStorage.getItem(`@sync_marks:${uid}`);
        const alMorir = {
          muerto,
          local: p1.localStore.get('doc-c')?.value ?? null,
          delOtro: marcas
            ? (JSON.parse(marcas) as {theirs: Record<string, number>}).theirs
            : {},
        };
        disco.multiSet.mockImplementation(realSet);
        disco.multiRemove.mockImplementation(realRemove);
        p2 = proceso(p1.localStore);
        await p2.engine.start(uid);
        await settle();
        write(uid, O);
        await settle();

        // Sin mirar de quién es la copia, la escritura previa dejaba en disco
        // «del otro» una copia de este teléfono (`delOtro` con su reloj).
        expect({
          alMorir,
          conflictos: conflictos(p2.engine),
          local: p2.localStore.get('doc-c')?.value,
        }).toEqual({
          alMorir: {muerto: true, local: W.value, delOtro: {}},
          conflictos: [[W.value, O.value]],
          local: W.value,
        });
      } finally {
        disco.multiSet.mockImplementation(realSet);
        disco.multiRemove.mockImplementation(realRemove);
        p1.engine.stop();
        p2?.engine.stop();
        await settle();
      }
    });

    it('CONTROL — el caso de siempre: el eco de una edición que el almacén YA tiene no se vuelve a aplicar, ni el de un borrado', async () => {
      const uid = 'uid-198-eco-normal';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const {engine, localStore, remoteUpsertCalls, remoteDeleteCalls} =
        proceso();
      await engine.start(uid);
      await settle();
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      localStore.set('doc-c', W);
      engine.queueWrite('test', 'doc-c', W);
      await settle();
      const trasEditar = {
        ecos: mockDelivered.filter(d => d.via === 'echo').length,
        aplicadas: remoteUpsertCalls.length,
      };
      localStore.delete('doc-c');
      engine.queueDelete('test', 'doc-c', W);
      await settle();

      expect({
        trasEditar,
        ecos: mockDelivered.filter(d => d.via === 'echo').length,
        aplicadas: remoteUpsertCalls.length,
        borradas: remoteDeleteCalls,
        cola: engine.__getQueueForTests().length,
      }).toEqual({
        trasEditar: {ecos: 1, aplicadas: 0}, // CONTROL: el eco llegó
        ecos: 2,
        aplicadas: 0,
        borradas: [],
        cola: 0,
      });
      engine.stop();
    });

    it('vecino R9-669: un borrado real leído mientras una restauración reemplaza el almacén no se lleva la fila restaurada, tampoco mientras su escritura espera sin red', async () => {
      // La prueba del carril 2 («un borrado real en la nube que llega durante
      // la transacción…») mira el final, con la escritura ya subida: ahí el
      // eco de lo restaurado repone la fila, y la espera tras la lectura de
      // un `removed` (`restoreGate`) ya no la hacía caer. Aquí la escritura
      // no sube: sin esa espera la fila restaurada se borra.
      const uid = 'uid-198-669-borrado';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const N = {value: 'N: lo que había', updatedAt: T + 60_000};
      const {engine, localStore, remoteDeleteCalls} = proceso(
        new Map([['doc-c', N]]),
      );
      write(uid, N);
      await engine.start(uid);
      await settle();
      const soltar = await engine.holdRemoteChanges();
      // Un borrado de verdad del otro teléfono, con la restauración en curso.
      coll(uid).__fire([
        {type: 'removed', doc: {id: 'doc-c', exists: true, data: () => N}},
      ]);
      await settle();
      const lecturas = coll(uid).doc('doc-c').get.mock.calls.length;
      engine.__setOnlineForTests(false);
      const W = {value: 'W: lo restauré yo', updatedAt: Date.now()};
      localStore.set('doc-c', W);
      const encolado = await engine.queueRestored(uid, [
        {collection: 'test', id: 'doc-c', data: W},
      ]);
      encolado.release();
      soltar();
      await settle();

      expect({
        lecturas, // CONTROL: el `removed` se leyó con la restauración en curso
        borradas: remoteDeleteCalls,
        local: localStore.get('doc-c')?.value ?? null,
        cola: engine.__getQueueForTests().map(q => q.id),
        subidas: subidas(),
      }).toEqual({
        lecturas: 1,
        borradas: [],
        local: W.value,
        cola: ['doc-c'],
        subidas: [],
      });
      engine.stop();
    });
  });

  describe('el arranque no espera a la limpieza de `reviewEvents` (revisor I, 2b-1)', () => {
    // `start()` esperaba a `cleanupOldReviewEvents` antes de enganchar. Su
    // consulta y sus borrados no tienen plazo, y lo encolado espera ahora al
    // listener de su colección: con la consulta sin volver nada se enganchaba,
    // y entonces nada subía, de ninguna colección, en toda la sesión.
    const VIEJO = 1000; // 1970: fuera de la ventana de 12 meses
    const rev = (uid: string) => coll(uid, 'reviewEvents');
    /** La consulta de la limpieza de `uid` espera a `soltar()`. */
    function consultaRetenida(uid: string): () => void {
      const real = rev(uid).get.getMockImplementation()!;
      let soltar!: () => void;
      const puerta = new Promise<void>(resolve => {
        soltar = resolve;
      });
      rev(uid).get.mockImplementation(async () => {
        await puerta;
        return real();
      });
      return soltar;
    }
    const borradas = () => mockDocDeletes.map(d => `${d.path}/${d.id}`);
    const escuchas = (uid: string) => coll(uid).onSnapshot.mock.calls.length;

    it('la consulta de la limpieza no vuelve nunca: se engancha igual, y lo encolado y lo editado después suben en la sesión', async () => {
      const uid = 'uid-198-limpieza-colgada';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      rev(uid).get.mockImplementation(() => new Promise(() => {}));
      const {engine, localStore} = proceso(new Map([['doc-c', W]]));
      let arrancado = false;
      void engine.start(uid).then(() => {
        arrancado = true;
      });
      await settle();
      const trasArrancar = subidas();
      const W2 = {value: 'W2: editada en la sesión', updatedAt: Date.now()};
      localStore.set('doc-d', W2);
      engine.queueWrite('test', 'doc-d', W2);
      await settle();

      expect({
        consultas: rev(uid).get.mock.calls.length, // CONTROL: se pidió, y no volvió
        arrancado,
        escuchas: escuchas(uid),
        trasArrancar,
        subidas: subidas(),
        cola: engine.__getQueueForTests().length,
      }).toEqual({
        consultas: 1,
        arrancado: true,
        escuchas: 1,
        trasArrancar: [W.value],
        subidas: [W.value, W2.value],
        cola: 0,
      });
      engine.stop();
    });

    it('la consulta tarda y vuelve con la sesión ya enganchada: lo encolado no la esperó, y la limpieza borra igual lo viejo', async () => {
      const uid = 'uid-198-limpieza-lenta';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T);
      const W = {value: 'W: mío', updatedAt: T + 60_000};
      await colaEnDisco(uid, W);
      mockCollDocs.set(`users/${uid}/reviewEvents`, [
        {id: 'viejo', data: {updatedAt: VIEJO}},
        {id: 'del-mes', data: {updatedAt: T}},
      ]);
      const soltar = consultaRetenida(uid);
      const {engine} = proceso(new Map([['doc-c', W]]));
      void engine.start(uid);
      await settle();
      const sinVolver = {
        consultas: rev(uid).get.mock.calls.length,
        subidas: subidas(),
        borradas: borradas(),
      };
      soltar();
      await settle();

      expect({
        sinVolver,
        borradas: borradas(),
        escuchas: escuchas(uid),
      }).toEqual({
        // CONTROL: subió con la consulta pedida y sin volver.
        sinVolver: {consultas: 1, subidas: [W.value], borradas: []},
        borradas: [`users/${uid}/reviewEvents/viejo`],
        escuchas: 1,
      });
      engine.stop();
    });

    it('la consulta de Ana vuelve TARDE, tras su `stop()` y con Beto en sesión: borra solo lo de Ana y la sesión de Beto queda como estaba', async () => {
      const ana = 'uid-198-limpieza-ana';
      const beto = 'uid-198-limpieza-beto';
      const T = Date.now() - HOUR;
      for (const uid of [ana, beto]) {
        await yaSincronizado(uid, T);
        mockCollDocs.set(`users/${uid}/reviewEvents`, [
          {id: 'viejo', data: {updatedAt: VIEJO}},
        ]);
      }
      const W = {value: 'W: de Beto', updatedAt: T + 60_000};
      await colaEnDisco(beto, W);
      const soltarAna = consultaRetenida(ana);
      // La de Beto no vuelve: un borrado en su ruta solo puede ser de la de Ana.
      rev(beto).get.mockImplementation(() => new Promise(() => {}));
      const {engine} = proceso(new Map([['doc-c', W]]));
      void engine.start(ana);
      await settle();
      engine.stop();
      void engine.start(beto);
      await settle();
      const conBeto = {
        consultasDeAna: rev(ana).get.mock.calls.length,
        escuchas: escuchas(beto),
        subidas: mockDocSets.map(s => [s.path, (s.data as Data).value]),
        borradas: borradas(),
      };
      soltarAna();
      await settle();

      expect({
        conBeto,
        borradas: borradas(), // CONTROL: la respuesta tardía se procesó
        escuchasDeBeto: escuchas(beto),
        escuchasDeAna: escuchas(ana),
        subidas: mockDocSets.length,
        uid: engine.getActiveUid(),
        estado: engine.getState().lastError,
      }).toEqual({
        conBeto: {
          consultasDeAna: 1,
          escuchas: 1,
          subidas: [[`users/${beto}/test`, W.value]],
          borradas: [],
        },
        borradas: [`users/${ana}/reviewEvents/viejo`],
        escuchasDeBeto: 1,
        escuchasDeAna: 1,
        subidas: 1,
        uid: beto,
        estado: null,
      });
      engine.stop();
    });
  });

  describe('el error de un listener es de ESE listener (revisor I, 2b-2)', () => {
    // El `onError` decidía «llegó tras el `stop()`» mirando si `unsubs` tenía
    // la colección. Un error lanzado DENTRO de `onSnapshot` llega antes de que
    // el enganche la anote: se ignoraba, la espera no se soltaba y la cola
    // quedaba trabada toda la sesión, sin error a la vista. Y con la sesión
    // siguiente ya enganchada `unsubs` vuelve a tenerla: el error tardío de la
    // anterior se tomaba por uno del listener nuevo.
    type OnError = (err: Error) => void;
    const onErrorDe = (args: unknown[]) =>
      (typeof args[0] === 'function' ? args[1] : args[2]) as OnError;
    const ignorados = () =>
      loggerWarnSpy.mock.calls.filter(c =>
        String(c[0]).includes('after teardown'),
      ).length;

    it.each([
      ['DENTRO de `onSnapshot`, antes de que el enganche lo anote', true],
      ['un turno después (CONTROL: como siempre)', false],
    ])(
      'el listener falla %s: el error se ve, y lo encolado y lo editado después suben',
      async (_cuando, dentro) => {
        const uid = `uid-198-error-${dentro ? 'dentro' : 'despues'}`;
        const T = Date.now() - HOUR;
        await yaSincronizado(uid, T);
        const W = {value: 'W: mío', updatedAt: T + 60_000};
        await colaEnDisco(uid, W);
        const orden: string[] = [];
        coll(uid).onSnapshot.mockImplementation((...args: unknown[]) => {
          const fallar = () => {
            orden.push('onError');
            onErrorDe(args)(new Error('permission-denied'));
          };
          if (dentro) fallar();
          else setImmediate(fallar);
          orden.push('onSnapshot vuelve');
          return () => {};
        });
        const {engine, localStore} = proceso(new Map([['doc-c', W]]));
        const vistos = new Set<string | null>();
        engine.subscribe(s => vistos.add(s.lastError));
        await engine.start(uid);
        await settle();
        const trasArrancar = subidas();
        const W2 = {value: 'W2: editada en la sesión', updatedAt: Date.now()};
        localStore.set('doc-d', W2);
        engine.queueWrite('test', 'doc-d', W2);
        await settle();

        expect({
          orden, // CONTROL: cuándo llegó el error
          errores: loggerErrorSpy.mock.calls.map(c => c[0]),
          ignorados: ignorados(),
          visto: vistos.has('permission-denied'),
          trasArrancar,
          subidas: subidas(),
          cola: engine.__getQueueForTests().length,
        }).toEqual({
          orden: dentro
            ? ['onError', 'onSnapshot vuelve']
            : ['onSnapshot vuelve', 'onError'],
          errores: ['SyncEngine: snapshot error'],
          ignorados: 0,
          visto: true,
          trasArrancar: [W.value],
          subidas: [W.value, W2.value],
          cola: 0,
        });
        engine.stop();
      },
    );

    it.each([
      ['de la misma cuenta', false],
      ['de otra cuenta', true],
    ])(
      'el error del listener de la sesión ANTERIOR llega con la nueva ya enganchada (%s): no toca nada de la nueva',
      async (_cual, otraCuenta) => {
        const ana = `uid-198-error-viejo-${otraCuenta ? 'ana' : 'sola'}`;
        const beto = otraCuenta ? 'uid-198-error-viejo-beto' : ana;
        const T = Date.now() - HOUR;
        await yaSincronizado(ana, T);
        await yaSincronizado(beto, T);
        const {engine, localStore} = proceso();
        await engine.start(ana);
        await settle();
        const errorViejo = onErrorDe(
          coll(ana).onSnapshot.mock.calls[0] as unknown[],
        );
        engine.stop();
        await settle();
        // La sesión nueva queda esperando al servidor, con una edición en cola.
        mockAttachFromCache = true;
        await engine.start(beto);
        await settle();
        const W = {value: 'W: mío', updatedAt: T + 60_000};
        localStore.set('doc-c', W);
        engine.queueWrite('test', 'doc-c', W);
        await settle();
        const escuchas =
          coll(ana).onSnapshot.mock.calls.length +
          (otraCuenta ? coll(beto).onSnapshot.mock.calls.length : 0);
        errorViejo(new Error('permission-denied'));
        await settle();
        const trasElErrorViejo = {
          lastError: engine.getState().lastError,
          errores: loggerErrorSpy.mock.calls.length,
          ignorados: ignorados(),
          subidas: subidas(),
        };
        coll(beto).__fireMetadataSync();
        await settle();

        expect({escuchas, trasElErrorViejo, subidas: subidas()}).toEqual({
          escuchas: 2, // CONTROL: el error es del primer listener, no del vivo
          trasElErrorViejo: {
            lastError: null,
            errores: 0,
            ignorados: 1,
            subidas: [], // la espera de la sesión nueva sigue
          },
          subidas: [W.value], // CONTROL: su listener vive y la suelta
        });
        engine.stop();
      },
    );
  });

  describe('R9-126 — la reconexión DENTRO de la sesión: tras volver a la caché, la cola espera otra vez al servidor', () => {
    // Ya en sesión (la cola salió con el primer snapshot del servidor), se cae
    // la red: el SDK lo dice con un snapshot `fromCache: true`. Edito W; el
    // otro escribe N2 después. Al volver, el flush de NetInfo subía W antes de
    // que llegara la entrega de N2: la nube con W, este teléfono y el otro con
    // N2, en silencio.

    /** El listener del SDK sin red: lo que entregaría queda retenido hasta
     *  `soltar`; `meta` le manda un snapshot sin cambios con `fromCache`. */
    function sdkConPausa(uid: string) {
      const c = coll(uid);
      const orig = c.onSnapshot.getMockImplementation()!;
      const st = {
        pausa: false,
        retenidas: [] as unknown[],
        cbs: [] as Array<(s: unknown) => void>,
      };
      c.onSnapshot.mockImplementation((...args: unknown[]) => {
        const i = typeof args[0] === 'function' ? 0 : 1;
        const real = args[i] as (s: unknown) => void;
        st.cbs.push(real);
        const a2 = [...args];
        a2[i] = (s: unknown) => {
          if (st.pausa) st.retenidas.push(s);
          else real(s);
        };
        return orig(...a2);
      });
      const ultimo = () => st.cbs[st.cbs.length - 1];
      const meta = (fromCache: boolean, cb = ultimo()) =>
        cb({docChanges: () => [], size: 0, metadata: {fromCache}});
      /** Suelta lo retenido al último listener, con `metadata`. */
      const soltar = (fromCache: boolean) => {
        st.pausa = false;
        for (const s of st.retenidas.splice(0)) {
          ultimo()({...(s as object), metadata: {fromCache}});
        }
      };
      return {st, meta, soltar};
    }
    const red = (online: boolean) => {
      for (const l of [...mockNetListeners]) {
        l({isConnected: online, isInternetReachable: online});
      }
    };

    /** (revS) El SDK con su estado: toda entrega lleva `metadata` (la del
     *  estado, `cache`). `caer()`: el SDK dice caché y retiene lo de la nube
     *  (fire/attach; el eco propio pasa); `volver()`: suelta lo retenido como
     *  del servidor (o un `false` sin cambios si no hay nada). */
    function sdkConEstado(uid: string) {
      type Snap = {
        docChanges: () => unknown[];
        metadata?: {fromCache: boolean};
      };
      const c = coll(uid);
      const orig = c.onSnapshot.getMockImplementation()!;
      const st = {
        cache: false,
        retener: false,
        retenidas: [] as Snap[],
        cbs: [] as Array<(s: unknown) => void>,
      };
      c.onSnapshot.mockImplementation((...args: unknown[]) => {
        const i = typeof args[0] === 'function' ? 0 : 1;
        const real = args[i] as (s: unknown) => void;
        st.cbs.push(real);
        const a2 = [...args];
        a2[i] = (s0: unknown) => {
          const s = s0 as Snap;
          const via =
            s.docChanges().length > 0
              ? mockDelivered[mockDelivered.length - 1]?.via
              : 'vacio';
          if (st.retener && (via === 'fire' || via === 'attach')) {
            st.retenidas.push(s);
            return;
          }
          real({...s, metadata: s.metadata ?? {fromCache: st.cache}});
        };
        return orig(...a2);
      });
      const ultimo = () => st.cbs[st.cbs.length - 1];
      const crudo = (fromCache: boolean, cb = ultimo()) =>
        cb({docChanges: () => [], size: 0, metadata: {fromCache}});
      const meta = (fromCache: boolean) => {
        st.cache = fromCache;
        crudo(fromCache);
      };
      const caer = () => {
        meta(true);
        st.retener = true;
      };
      const volver = () => {
        st.retener = false;
        st.cache = false;
        const held = st.retenidas.splice(0);
        if (held.length === 0) return meta(false);
        for (const s of held) ultimo()({...s, metadata: {fromCache: false}});
      };
      const nuevaSesion = () => {
        st.cache = false;
        st.retener = false;
        st.retenidas.length = 0;
      };
      return {st, meta, crudo, caer, volver, nuevaSesion};
    }
    const estado = (engine: SyncEngine) => ({
      pend: engine.getState().pendingWrites,
      cola: engine.__getQueueForTests().map(q => {
        const d = q.data as {value?: string; deleted?: boolean};
        return `${q.collection}/${q.id}=${d.deleted ? 'LAPIDA' : d.value}`;
      }),
    });
    const empujar = async (engine: SyncEngine, n = 2) => {
      for (let i = 0; i < n; i++) {
        await settle();
        await engine.__flushForTests();
      }
      await settle();
    };
    /** Arranca con N en la nube y en local, ya del servidor. */
    async function arrancar(uid: string, T: number) {
      await yaSincronizado(uid, T - DAY);
      const sdk = sdkConEstado(uid);
      const N = {value: 'N', updatedAt: T};
      write(uid, N);
      const p = proceso(new Map([['doc-c', N]]));
      const otra = makeAdapter({
        collection: 'otra',
        getMaterialFields: () => ['value'],
      } as Partial<SyncAdapter<TestEntity>>);
      p.engine.register(otra.adapter);
      await p.engine.start(uid);
      await settle();
      mockDocSets.length = 0;
      return {sdk, N, ...p};
    }
    const W_ = (T: number) => ({value: 'W', updatedAt: T + 60_000});
    const N2_ = (T: number) => ({value: 'N2', updatedAt: T + 180_000});

    for (const como of [
      'N2 con el servidor',
      'N2 en la caché, después el servidor',
    ] as const) {
      it(`el flush de NetInfo no sube W antes de la entrega del servidor (${como}): la nube queda con N2, la del otro`, async () => {
        const uid = `uid-126-reconexion-${como === 'N2 con el servidor' ? 'a' : 'b'}`;
        const T = Date.now() - HOUR;
        await yaSincronizado(uid, T - DAY);
        const N = {value: 'N: lo que había', updatedAt: T};
        const sdk = sdkConPausa(uid);
        write(uid, N);
        const {engine, localStore} = proceso(new Map([['doc-c', N]]));
        await engine.start(uid);
        await settle();
        red(false);
        sdk.meta(true);
        sdk.st.pausa = true;
        const W = {value: 'W: mío, sin red', updatedAt: T + 60_000};
        localStore.set('doc-c', W);
        engine.queueWrite('test', 'doc-c', W);
        await settle();
        write(uid, {value: 'N2: del otro, después', updatedAt: T + 180_000});
        red(true);
        await settle();
        await engine.__flushForTests();
        await settle();
        const alVolver = subidas();
        if (como === 'N2 con el servidor') {
          sdk.soltar(false);
        } else {
          sdk.soltar(true);
          await settle();
          sdk.meta(false);
        }
        await settle();
        await engine.__flushForTests();
        await settle();

        // Pre-fix: W subía al volver la red (alVolver [W]), antes de la
        // entrega: la nube con W, este teléfono con N2.
        expect({
          alVolver,
          local: localStore.get('doc-c')?.value,
          nube: await nube(uid),
          cola: engine.__getQueueForTests().map(q => q.id),
          subidas: subidas(),
        }).toEqual({
          alVolver: [],
          local: 'N2: del otro, después',
          nube: 'N2: del otro, después',
          cola: [],
          subidas: [],
        });
        engine.stop();
      });
    }

    it('una suelta de la cola que esperaba en la cadena desde antes de la caché no sube W antes del lote siguiente del servidor', async () => {
      const uid = 'uid-126-reconexion-cadena';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T - DAY);
      const sdk = sdkConPausa(uid);
      const N = {value: 'N', updatedAt: T};
      write(uid, N);
      write(uid, {value: 'x', updatedAt: T}, 'doc-x');
      const {engine, localStore, adapter} = proceso(new Map([['doc-c', N]]));
      // El primer lote del servidor espera (el getLocal de doc-x), y la suelta
      // de la cola, detrás de él en la cadena.
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      const getLocal = adapter.getLocal.bind(adapter);
      adapter.getLocal = async id => {
        if (id === 'doc-x') await puerta;
        return getLocal(id);
      };
      await engine.start(uid);
      await settle();
      const W = {value: 'W', updatedAt: T + 60_000};
      localStore.set('doc-c', W);
      engine.queueWrite('test', 'doc-c', W);
      await settle();
      sdk.meta(true);
      sdk.st.pausa = true;
      write(uid, {value: 'N2', updatedAt: T + 180_000});
      sdk.soltar(false);
      await flush();
      abrir();
      await settle();
      await engine.__flushForTests();
      await settle();

      // Sin anular la suelta vieja: corría tras el primer lote, antes del de
      // N2, y W subía: la nube con W, este teléfono con N2.
      expect({
        local: localStore.get('doc-c')?.value,
        nube: await nube(uid),
        subidas: subidas(),
      }).toEqual({local: 'N2', nube: 'N2', subidas: []});
      engine.stop();
    });

    // revS2, S4 — la OTRA suelta: la del servidor que vuelve tras la caché
    // también espera en la cadena detrás de su lote, y aquí la segunda caída
    // llega antes de que corra. La de arriba solo fija la ficha de la suelta
    // del primer servidor: sin la ficha en esta, pasaba todo.
    it('dos caídas: la suelta del servidor que volvió, en la cadena desde antes de la segunda caché, no sube W antes del lote siguiente', async () => {
      const uid = 'uid-126-reconexion-s4';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T - DAY);
      const sdk = sdkConPausa(uid);
      const N = {value: 'N', updatedAt: T};
      write(uid, N);
      const {engine, localStore, adapter} = proceso(new Map([['doc-c', N]]));
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      const getLocal = adapter.getLocal.bind(adapter);
      let frenar = false;
      let frenadas = 0;
      adapter.getLocal = async id => {
        if (frenar && id === 'doc-x') {
          frenadas += 1;
          await puerta;
        }
        return getLocal(id);
      };
      await engine.start(uid);
      await settle(); // el primer servidor: la cola libre
      mockDocSets.length = 0;
      sdk.meta(true); // la primera caída
      const W = {value: 'W', updatedAt: T + 60_000};
      localStore.set('doc-c', W);
      engine.queueWrite('test', 'doc-c', W);
      await settle();
      const caida1 = subidas();
      frenar = true;
      sdk.st.pausa = true;
      write(uid, {value: 'x', updatedAt: T + 10}, 'doc-x');
      sdk.soltar(false); // el servidor, con un lote que espera; la suelta, detrás
      await flush();
      sdk.meta(true); // la segunda caída
      sdk.st.pausa = true;
      write(uid, {value: 'N2', updatedAt: T + 180_000});
      abrir();
      await settle();
      await engine.__flushForTests();
      await settle();
      const trasAbrir = subidas();
      sdk.soltar(false); // N2, del servidor
      await settle();
      await engine.__flushForTests();
      await settle();

      // Sin la ficha en esa suelta: corría tras el lote de doc-x, ya en la
      // segunda caché, y W subía (`trasAbrir` [W]): nube W sobre N2.
      expect({
        frenadas, // CONTROL: el lote de doc-x esperó
        caida1,
        trasAbrir,
        local: localStore.get('doc-c')?.value,
        nube: await nube(uid),
        subidas: subidas(),
        cola: engine.__getQueueForTests().map(q => q.id),
      }).toEqual({
        frenadas: 1,
        caida1: [],
        trasAbrir: [],
        local: 'N2',
        nube: 'N2',
        subidas: [],
        cola: [],
      });
      engine.stop();
    });

    it('con los dos árboles montados: lo editado en el viejo (en la cola del nuevo) no sube antes de la entrega del servidor', async () => {
      const uid = 'uid-126-reconexion-dos';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T - DAY);
      const N = {value: 'N', updatedAt: T};
      write(uid, N);
      const sdk = sdkConPausa(uid);
      const fx = makeAdapter({getMaterialFields: () => ['value']});
      fx.localStore.set('doc-c', N as unknown as SyncEntity<TestEntity>);
      const viejo = new SyncEngine();
      viejo.register(fx.adapter);
      viejo.revive();
      await viejo.start(uid);
      await settle();
      const nuevo = new SyncEngine();
      nuevo.register(fx.adapter);
      nuevo.revive();
      await nuevo.start(uid);
      await settle();
      const [cbViejo, cbNuevo] = sdk.st.cbs;
      red(false);
      sdk.meta(true, cbViejo);
      sdk.meta(true, cbNuevo);
      sdk.st.pausa = true;
      const W = {value: 'W', updatedAt: T + 60_000};
      fx.localStore.set('doc-c', W as unknown as SyncEntity<TestEntity>);
      viejo.queueWrite('test', 'doc-c', W);
      await settle();
      const N2 = {value: 'N2', updatedAt: T + 180_000};
      write(uid, N2);
      red(true);
      await settle();
      await viejo.__flushForTests();
      await nuevo.__flushForTests();
      await settle();
      const alVolver = subidas();
      sdk.soltar(false); // al último: el nuevo
      const copia = structuredClone(N2);
      cbViejo({
        docChanges: () => [
          {
            type: 'modified',
            doc: {id: 'doc-c', exists: true, data: () => copia},
          },
        ],
        size: 1,
        metadata: {fromCache: false},
      });
      await settle();
      await viejo.__flushForTests();
      await nuevo.__flushForTests();
      await settle();

      expect({
        colaNuevo: alVolver.length === 0 ? 'esperaba' : 'subió', // CONTROL de la carrera
        alVolver,
        local: fx.localStore.get('doc-c')?.value,
        nube: await nube(uid),
        subidas: subidas(),
      }).toEqual({
        colaNuevo: 'esperaba',
        alVolver: [],
        local: 'N2',
        nube: 'N2',
        subidas: [],
      });
      viejo.stop();
      nuevo.stop();
      viejo.dispose();
      nuevo.dispose();
    });

    it('sin el servidor la cola espera (pendiente, no se pierde), y sube cuando el servidor vuelve; un error del listener también la suelta', async () => {
      for (const salida of ['servidor', 'error'] as const) {
        const uid = `uid-126-reconexion-espera-${salida}`;
        const T = Date.now() - HOUR;
        await yaSincronizado(uid, T - DAY);
        const sdk = sdkConPausa(uid);
        const {engine, localStore} = proceso();
        await engine.start(uid);
        await settle();
        red(false);
        sdk.meta(true);
        const W = {value: `W ${salida}`, updatedAt: T + 60_000};
        localStore.set('doc-c', W);
        engine.queueWrite('test', 'doc-c', W);
        await settle();
        red(true);
        await settle();
        await engine.__flushForTests();
        await settle();
        const esperando = {
          enLinea: engine.getState().isOnline,
          pendientes: engine.getState().pendingWrites,
          subidas: subidas(),
        };
        if (salida === 'servidor') sdk.meta(false);
        else coll(uid).__fireError(new Error('unavailable'));
        await settle();
        await engine.__flushForTests();
        await settle();

        expect({
          salida,
          esperando,
          nube: await nube(uid),
          pendientes: engine.getState().pendingWrites,
        }).toEqual({
          salida,
          esperando: {enLinea: true, pendientes: 1, subidas: []},
          nube: W.value,
          pendientes: 0,
        });
        engine.stop();
        mockDocSets.length = 0;
      }
    });

    // revS, F9 — el arranque de producción: el primer snapshot llega de la
    // caché y después el servidor; recién entonces el corte. Las pruebas de
    // arriba arrancan con el servidor primero: sin `sync.serverSeen` en la
    // guarda pasaban igual, y con la caché primero la pieza se apagaba.
    it('arrancando como en producción (caché, después servidor), el corte de después también retiene W hasta el servidor', async () => {
      const uid = 'uid-126-reconexion-f9';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T - DAY);
      const sdk = sdkConEstado(uid);
      const N = {value: 'N', updatedAt: T};
      write(uid, N);
      const {engine, localStore} = proceso(new Map([['doc-c', N]]));
      mockAttachFromCache = true;
      await engine.start(uid);
      await settle();
      mockAttachFromCache = false;
      sdk.meta(false);
      await settle();
      mockDocSets.length = 0;
      red(false);
      sdk.caer();
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await settle();
      write(uid, N2_(T));
      red(true);
      await empujar(engine);
      const alVolver = {subidas: subidas(), ...estado(engine)};
      sdk.volver();
      await empujar(engine);

      // Con la guarda sin `serverSeen`, la caché del arranque gastaba la
      // bajada: el corte de después no retenía nada, y W subía al volver
      // (nube W, local N2).
      expect({
        alVolver,
        fin: {subidas: subidas(), ...estado(engine)},
        local: localStore.get('doc-c')?.value,
        nube: await nube(uid),
      }).toEqual({
        alVolver: {subidas: [], pend: 1, cola: ['test/doc-c=W']},
        fin: {subidas: [], pend: 0, cola: []},
        local: 'N2',
        nube: 'N2',
      });
      engine.stop();
    });

    // revS, G8 — el flush ya tomó la foto [doc-1, doc-c, otras colecciones]
    // y doc-1 está en vuelo cuando el SDK dice caché. El resto de la foto de
    // `test` no sale hasta el servidor; las otras colecciones (con su
    // listener al día, o sin adapter) salen igual.
    for (const caso of [
      'N2 del otro',
      'sin N2: W sube con el servidor',
    ] as const) {
      it(`un lote ya fotografiado cuando llega la caché: lo de la colección no sube hasta el servidor (${caso}); las otras colecciones sí`, async () => {
        const uid = `uid-126-reconexion-g8-${caso === 'N2 del otro' ? 'n2' : 'w'}`;
        const T = Date.now() - HOUR;
        const {sdk, engine, localStore} = await arrancar(uid, T);
        let soltar!: () => void;
        const espera = new Promise<void>(res => (soltar = res));
        mockSetGate = (_p, id) => (id === 'doc-1' ? espera : undefined);
        red(false);
        engine.queueWrite('test', 'doc-1', {value: 'uno', updatedAt: T + 1});
        localStore.set('doc-c', W_(T));
        engine.queueWrite('test', 'doc-c', W_(T));
        engine.queueWrite('otra', 'doc-o', {value: 'WO', updatedAt: T + 2});
        engine.queueWrite('sinadapter', 'doc-s', {
          value: 'WS',
          updatedAt: T + 3,
        });
        await settle();
        red(true); // la foto: [doc-1, doc-c, doc-o, doc-s]; doc-1 en vuelo
        await settle();
        sdk.caer();
        if (caso === 'N2 del otro') write(uid, N2_(T));
        await settle();
        soltar();
        await empujar(engine);
        const trasElAck = {subidas: subidas(), ...estado(engine)};
        sdk.volver();
        await empujar(engine);
        mockSetGate = null;

        // Sin volver a mirar la espera en el bucle del flush, doc-c (de la
        // foto) subía tras el ack de doc-1: nube W sobre N2.
        const conN2 = caso === 'N2 del otro';
        expect({
          trasElAck,
          fin: {subidas: subidas(), ...estado(engine)},
          local: localStore.get('doc-c')?.value,
          nube: await nube(uid),
        }).toEqual({
          trasElAck: {
            subidas: ['uno', 'WO', 'WS'],
            pend: 1,
            cola: ['test/doc-c=W'],
          },
          fin: {
            subidas: conN2 ? ['uno', 'WO', 'WS'] : ['uno', 'WO', 'WS', 'W'],
            pend: 0,
            cola: [],
          },
          local: conN2 ? 'N2' : 'W',
          nube: conN2 ? 'N2' : 'W',
        });
        engine.stop();
      });
    }

    // revS2, S9 — lo mismo SIN el flush a mano. `empujar` llama a
    // `__flushForTests()` tras el ack y tras el `false`, y con él pasaban un
    // `return` en lugar del `continue` del bucle (el resto de la foto
    // esperaba al tick de 60 s) y una suelta del servidor que no llamara a
    // `flush()` (lo retenido, igual).
    it('un lote ya fotografiado cuando llega la caché, sin flush a mano: las otras colecciones suben solas tras el ack, y lo retenido sube solo con el servidor', async () => {
      const uid = 'uid-126-reconexion-s9';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(uid, T);
      let soltar!: () => void;
      const espera = new Promise<void>(res => (soltar = res));
      mockSetGate = (_p, id) => (id === 'doc-1' ? espera : undefined);
      red(false);
      engine.queueWrite('test', 'doc-1', {value: 'uno', updatedAt: T + 1});
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      engine.queueWrite('otra', 'doc-o', {value: 'WO', updatedAt: T + 2});
      engine.queueWrite('sinadapter', 'doc-s', {value: 'WS', updatedAt: T + 3});
      await settle();
      red(true); // la foto: [doc-1, doc-c, doc-o, doc-s]; doc-1 en vuelo
      await settle();
      sdk.caer();
      await settle();
      soltar();
      await settle(); // sin `__flushForTests()`
      await settle();
      const trasElAck = {subidas: subidas(), ...estado(engine)};
      const enDisco = (
        JSON.parse((await AsyncStorage.getItem('@sync_queue_v1')) ?? '[]') as {
          id: string;
        }[]
      ).map(q => q.id);
      sdk.volver();
      await settle(); // sin `__flushForTests()`
      await settle();
      mockSetGate = null;

      expect({
        trasElAck,
        enDisco,
        fin: {subidas: subidas(), ...estado(engine)},
      }).toEqual({
        trasElAck: {
          subidas: ['uno', 'WO', 'WS'],
          pend: 1,
          cola: ['test/doc-c=W'],
        },
        enDisco: ['doc-c'],
        fin: {subidas: ['uno', 'WO', 'WS', 'W'], pend: 0, cola: []},
      });
      engine.stop();
    });

    // revS2, S10 — el push en vuelo al llegar la caché es de OTRA colección.
    // En las de arriba es de la misma: mirar la colección del primero de la
    // foto (y no la de cada entrada) las pasaba, y aquí sube W sobre N2.
    it('un lote ya fotografiado cuando llega la caché, con el push en vuelo de OTRA colección: lo de la colección en caché no sube hasta el servidor', async () => {
      const uid = 'uid-126-reconexion-s10';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(uid, T);
      let soltar!: () => void;
      const espera = new Promise<void>(res => (soltar = res));
      mockSetGate = (_p, id) => (id === 'doc-o' ? espera : undefined);
      red(false);
      engine.queueWrite('otra', 'doc-o', {value: 'WO', updatedAt: T + 2});
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await settle();
      red(true); // la foto: [doc-o, doc-c]; doc-o en vuelo
      await settle();
      sdk.caer();
      write(uid, N2_(T));
      await settle();
      soltar();
      await empujar(engine);
      const trasElAck = {subidas: subidas(), ...estado(engine)};
      sdk.volver();
      await empujar(engine);
      mockSetGate = null;

      expect({
        trasElAck,
        fin: {subidas: subidas(), ...estado(engine)},
        local: localStore.get('doc-c')?.value,
        nube: await nube(uid),
      }).toEqual({
        trasElAck: {subidas: ['WO'], pend: 1, cola: ['test/doc-c=W']},
        fin: {subidas: ['WO'], pend: 0, cola: []},
        local: 'N2',
        nube: 'N2',
      });
      engine.stop();
    });

    // revS, G3 — una lápida en cola tampoco sube antes del servidor.
    it('una lápida en cola durante la caché no pisa N2 del otro', async () => {
      const uid = 'uid-126-reconexion-g3';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore, N} = await arrancar(uid, T);
      red(false);
      sdk.caer();
      localStore.delete('doc-c');
      engine.queueDelete('test', 'doc-c', N);
      await settle();
      write(uid, {value: 'N2', updatedAt: Date.now() + 60_000});
      red(true);
      await empujar(engine);
      const alVolver = {subidas: mockDocSets.length, ...estado(engine)};
      sdk.volver();
      await empujar(engine, 3);
      const snap = await coll(uid).doc('doc-c').get();

      // Sin la espera, la lápida subía al volver: nube «N (lápida)» sobre N2.
      expect({
        alVolver,
        fin: {subidas: mockDocSets.length, ...estado(engine)},
        local: localStore.get('doc-c')?.value ?? null,
        nube: snap.exists
          ? {
              value: (snap.data() as Data).value,
              deleted: (snap.data() as {deleted?: boolean}).deleted === true,
            }
          : null,
        conflictos: conflictos(engine),
      }).toEqual({
        alVolver: {subidas: 0, pend: 1, cola: ['test/doc-c=LAPIDA']},
        fin: {subidas: 0, pend: 0, cola: []},
        local: 'N2',
        nube: {value: 'N2', deleted: false},
        conflictos: [],
      });
      engine.stop();
    });

    // revS, G6 — el proceso muere con W retenida; el otro escribe N2 (el
    // listener muerto no lo recibe). El proceso nuevo arranca con W en la
    // cola del disco y no hace ningún `set` antes del servidor.
    it('el proceso muere con la cola retenida: el siguiente no sube W antes del primer snapshot del servidor', async () => {
      const uid = 'uid-126-reconexion-g6';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(uid, T);
      red(false);
      sdk.caer();
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await settle();
      red(true);
      await empujar(engine);
      const sesion = {subidas: subidas(), ...estado(engine)};
      const enDisco = (
        (await AsyncStorage.getItem('@sync_queue_v1')) ?? ''
      ).includes('doc-c');
      // Muere (sin stop()). El otro escribe N2; arranca un proceso nuevo.
      write(uid, N2_(T));
      await settle();
      sdk.nuevaSesion();
      const vistas = entregasAlSubir();
      const p = proceso(new Map([['doc-c', W_(T)]]));
      await p.engine.start(uid);
      await empujar(p.engine, 3);
      mockSetGate = null;

      expect({
        sesion,
        enDisco, // CONTROL: W llegó al disco
        setsAntesDelServidor: vistas, // ningún `set` en este proceso
        fin: {subidas: subidas(), ...estado(p.engine)},
        local: p.localStore.get('doc-c')?.value,
        nube: await nube(uid),
        conflictos: conflictos(p.engine),
      }).toEqual({
        sesion: {subidas: [], pend: 1, cola: ['test/doc-c=W']},
        enDisco: true,
        setsAntesDelServidor: [],
        fin: {subidas: [], pend: 0, cola: []},
        local: 'N2',
        nube: 'N2',
        conflictos: [],
      });
      p.engine.stop();
      engine.stop();
    });

    // revS, G7 — un push ya en vuelo cuando llega la caché sale (no hay
    // vuelta atrás: es la pieza 3 de R9-126); lo escrito después espera.
    it('con un push en vuelo cuando llega la caché, ese sale y lo escrito después espera al servidor', async () => {
      const uid = 'uid-126-reconexion-g7';
      const T = Date.now() - HOUR;
      const {sdk, engine} = await arrancar(uid, T);
      let soltar!: () => void;
      const espera = new Promise<void>(r => (soltar = r));
      mockSetGate = (_p, id) => (id === 'doc-1' ? espera : undefined);
      engine.queueWrite('test', 'doc-1', {value: 'uno', updatedAt: T + 1});
      await settle();
      sdk.meta(true);
      engine.queueWrite('test', 'doc-2', {value: 'dos', updatedAt: T + 2});
      await settle();
      soltar();
      await empujar(engine);
      const conCache = {subidas: subidas(), ...estado(engine)};
      sdk.meta(false);
      await empujar(engine);
      mockSetGate = null;

      expect({
        conCache,
        fin: {subidas: subidas(), ...estado(engine)},
      }).toEqual({
        conCache: {subidas: ['uno'], pend: 1, cola: ['test/doc-2=dos']},
        fin: {subidas: ['uno', 'dos'], pend: 0, cola: []},
      });
      engine.stop();
    });

    // revS, F7 — cambio de cuenta con la cola de Ana retenida, y un
    // «servidor» tardío del listener de Ana: nada de Ana sube en la sesión de
    // Beto, y lo de Beto sube.
    it('cambio de cuenta con lo de Ana retenido: nada cruza, ni con un «servidor» tardío del listener de Ana', async () => {
      const ana = 'uid-126-reconexion-f7-ana';
      const beto = 'uid-126-reconexion-f7-beto';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(ana, T);
      await yaSincronizado(beto, T - DAY);
      sdk.meta(true);
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await empujar(engine);
      const antes = {subidas: subidas(), ...estado(engine)};
      engine.stop();
      await engine.start(beto);
      await empujar(engine);
      engine.queueWrite('test', 'doc-b', {value: 'WB', updatedAt: Date.now()});
      await empujar(engine);
      sdk.crudo(false, sdk.st.cbs[0]); // el listener de Ana, tarde
      await empujar(engine);

      expect({
        antes,
        sets: mockDocSets.map(s => `${s.path}/${s.id}`),
        cola: engine.__getQueueForTests().map(q => `${q.uid}:${q.id}`),
        nubeAna: await nube(ana),
      }).toEqual({
        antes: {subidas: [], pend: 1, cola: ['test/doc-c=W']},
        sets: [`users/${beto}/test/doc-b`],
        cola: [`${ana}:doc-c`],
        nubeAna: 'N',
      });
      engine.stop();
    });

    // revS2, S3b — lo mismo con Beto SOLO en caché. En la de arriba Beto ya
    // está al día y el «servidor» tardío de Ana no fija nada: una suelta que
    // escribiera en el `sync` del mapa (el de Beto) y no en el de su cierre
    // (el de Ana) la pasaba. Aquí soltaría la cola de Beto antes de su
    // servidor.
    it('cambio de cuenta con Beto solo en caché: el «servidor» tardío del listener de Ana no suelta lo de Beto, que sube con su servidor', async () => {
      const ana = 'uid-126-reconexion-s3b-ana';
      const beto = 'uid-126-reconexion-s3b-beto';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(ana, T);
      await yaSincronizado(beto, T - DAY);
      sdk.meta(true);
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await empujar(engine);
      engine.stop();
      mockAttachFromCache = true;
      await engine.start(beto);
      await empujar(engine);
      engine.queueWrite('test', 'doc-b', {value: 'WB', updatedAt: Date.now()});
      await empujar(engine);
      const betoEnCache = mockDocSets.map(s => `${s.path}/${s.id}`);
      sdk.crudo(false, sdk.st.cbs[0]); // el listener de Ana, tarde
      await empujar(engine);
      red(false);
      red(true);
      await empujar(engine);
      const tardio = mockDocSets.map(s => `${s.path}/${s.id}`);
      mockAttachFromCache = false;
      coll(beto).__fireMetadataSync(); // el servidor de Beto
      await settle();
      await settle();

      // Con la suelta escribiendo por el mapa: `tardio` ya traía doc-b.
      expect({
        betoEnCache,
        tardio,
        fin: mockDocSets.map(s => `${s.path}/${s.id}`),
        cola: engine.__getQueueForTests().map(q => `${q.uid}:${q.id}`),
      }).toEqual({
        betoEnCache: [],
        tardio: [],
        fin: [`users/${beto}/test/doc-b`],
        cola: [`${ana}:doc-c`],
      });
      engine.stop();
    });

    // revS2, hallazgo 5 — el listener falla y DESPUÉS le llega un snapshot de
    // la caché. El SDK no entrega nada tras el error; el puente sí puede (por
    // lectura de RNFirebase, sin medir en el aparato: uno entregado justo
    // antes del error cruza tarde, y JS no quita la suscripción). Ese `true`
    // volvía a bajar la espera de un listener del que ya no llega ningún
    // `false`: lo escrito después quedaba en cola toda la sesión.
    const trasElFallo = [
      'con la espera reabierta, y nada después (control: el error suelta)',
      'con la espera reabierta, y un `true` tardío',
      'con la espera reabierta, y el eco de lo soltado en caché',
      'con la cola libre, y un `true` tardío',
    ] as const;
    for (const [i, caso] of trasElFallo.entries()) {
      it(`un listener que falló no vuelve a retener la cola: ${caso}`, async () => {
        const reabierta = caso.startsWith('con la espera reabierta');
        const uid = `uid-126-reconexion-fallo-${i}`;
        const T = Date.now() - HOUR;
        const {sdk, engine, localStore} = await arrancar(uid, T);
        if (reabierta) {
          sdk.caer();
          localStore.set('doc-c', W_(T));
          engine.queueWrite('test', 'doc-c', W_(T));
          await empujar(engine);
        }
        const antes = {subidas: subidas(), ...estado(engine)};
        // El eco de lo que el error suelta lleva el `fromCache` del estado de
        // `sdkConEstado`: solo en su caso llega «en caché».
        if (!caso.includes('el eco')) sdk.st.cache = false;
        coll(uid).__fireError(new Error('unavailable'));
        await settle(); // sin `__flushForTests()`: el error suelta solo
        await settle();
        const trasElError = {subidas: subidas(), ...estado(engine)};
        if (caso.includes('`true` tardío')) {
          sdk.crudo(true);
          await settle();
        }
        engine.queueWrite('test', 'doc-e', {value: 'E', updatedAt: T + 9});
        await settle();
        await settle();
        const sola = {subidas: subidas(), ...estado(engine)};
        red(false);
        red(true);
        await empujar(engine);

        // Sin la marca `failed`: E quedaba en cola (`pend` 1), sola y también
        // con NetInfo fuera y dentro y el flush a mano.
        const W = reabierta ? ['W'] : [];
        expect({
          antes,
          trasElError,
          sola,
          fin: {subidas: subidas(), ...estado(engine)},
        }).toEqual({
          antes: reabierta
            ? {subidas: [], pend: 1, cola: ['test/doc-c=W']}
            : {subidas: [], pend: 0, cola: []},
          trasElError: {subidas: W, pend: 0, cola: []},
          sola: {subidas: [...W, 'E'], pend: 0, cola: []},
          fin: {subidas: [...W, 'E'], pend: 0, cola: []},
        });
        engine.stop();
      });
    }

    // La otra entrada al mismo hueco: el listener falla sin haber visto al
    // servidor, y los tardíos son un `false` (que marca `serverSeen`) y
    // después un `true`.
    it('un listener que falló sin haber visto al servidor tampoco: un `false` y un `true` tardíos no retienen la cola', async () => {
      const uid = 'uid-126-reconexion-fallo-frio';
      const T = Date.now() - HOUR;
      await yaSincronizado(uid, T - DAY);
      const sdk = sdkConEstado(uid);
      const {engine} = proceso();
      mockAttachFromCache = true;
      await engine.start(uid);
      await settle();
      mockAttachFromCache = false;
      engine.queueWrite('test', 'doc-c', W_(T));
      await empujar(engine);
      const frio = {subidas: subidas(), ...estado(engine)};
      coll(uid).__fireError(new Error('unavailable'));
      await settle();
      await settle();
      const trasElError = {subidas: subidas(), ...estado(engine)};
      sdk.crudo(false);
      await settle();
      sdk.crudo(true);
      await settle();
      engine.queueWrite('test', 'doc-e', {value: 'E', updatedAt: T + 9});
      await settle();
      await settle();
      const sola = {subidas: subidas(), ...estado(engine)};
      red(false);
      red(true);
      await empujar(engine);

      // Sin la marca: E quedaba en cola.
      expect({
        frio,
        trasElError,
        sola,
        fin: {subidas: subidas(), ...estado(engine)},
      }).toEqual({
        frio: {subidas: [], pend: 1, cola: ['test/doc-c=W']},
        trasElError: {subidas: ['W'], pend: 0, cola: []},
        sola: {subidas: ['W', 'E'], pend: 0, cola: []},
        fin: {subidas: ['W', 'E'], pend: 0, cola: []},
      });
      engine.stop();
    });

    // Control (pasa también sin la marca; cae si la marca deja de ser del
    // listener que falló): el listener de la sesión siguiente retiene y
    // suelta como siempre.
    it('la marca es del listener que falló: tras stop() y start(), el nuevo retiene con su caché y suelta con su servidor', async () => {
      const uid = 'uid-126-reconexion-fallo-nuevo';
      const T = Date.now() - HOUR;
      const {sdk, engine, localStore} = await arrancar(uid, T);
      coll(uid).__fireError(new Error('unavailable'));
      await settle();
      engine.stop();
      sdk.nuevaSesion();
      await engine.start(uid);
      await settle();
      mockDocSets.length = 0;
      sdk.caer();
      localStore.set('doc-c', W_(T));
      engine.queueWrite('test', 'doc-c', W_(T));
      await empujar(engine);
      red(false);
      red(true);
      await empujar(engine);
      const retenida = {subidas: subidas(), ...estado(engine)};
      sdk.volver();
      await settle(); // sin `__flushForTests()`
      await settle();

      expect({
        listeners: sdk.st.cbs.length,
        retenida,
        fin: {subidas: subidas(), ...estado(engine)},
      }).toEqual({
        listeners: 2,
        retenida: {subidas: [], pend: 1, cola: ['test/doc-c=W']},
        fin: {subidas: ['W'], pend: 0, cola: []},
      });
      engine.stop();
    });
  });
});

describe('R9-705 — una lectura local del arranque que no vuelve: el arranque queda incompleto y la pide otra vez', () => {
  const QUEUE = '@sync_queue_v1';
  const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
  const multiSetMock = AsyncStorage.multiSet as unknown as jest.Mock;
  const realGet = getItemMock.getMockImplementation()!;
  afterEach(() => {
    getItemMock.mockImplementation(realGet);
    jest.useRealTimers();
  });
  // Solo el plazo es falso: el arnés vive de `setImmediate`.
  const plazosFalsos = () =>
    jest.useFakeTimers({
      doNotFake: [
        'Date',
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
      ],
    });
  const entrada = (uid: string, id: string, value: string, t: number) => ({
    uid,
    collection: 'test',
    id,
    data: {value, updatedAt: t, deleted: false, deletedAt: null},
    queuedAt: t,
    attempts: 0,
  });
  const subidas = (uid: string) =>
    mockDocSets
      .filter(d => d.path === `users/${uid}/test`)
      .map(d => `${d.id}=${(d.data as {value: string}).value}`)
      .sort();
  /** La primera lectura de `key` no vuelve (hasta `soltar`, con lo que había
   *  en disco al pedirla); las siguientes leen el disco. */
  const primeraSinVolver = (key: string) => {
    let pedidas = 0;
    let soltar: (() => Promise<void>) | null = null;
    getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
      if (k !== key) return realGet(k, ...rest);
      pedidas += 1;
      if (pedidas > 1) return realGet(k, ...rest);
      const leido = realGet(k, ...rest) as Promise<string | null>;
      return new Promise(resolve => {
        soltar = async () => resolve(await leido);
      });
    });
    return {pedidas: () => pedidas, soltar: () => soltar!()};
  };
  const escrituras = () =>
    multiSetMock.mock.calls
      .flatMap(([pairs]) => pairs as Array<[string, string]>)
      .filter(([k]) => k === QUEUE)
      .map(([, v]) =>
        (JSON.parse(v) as PendingWrite[])
          .map(q => q.id)
          .sort()
          .join(','),
      );
  const sembrar = async (uid: string) => {
    const T = Date.now() - 60 * 60 * 1000;
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      QUEUE,
      JSON.stringify([entrada(uid, 'n1', 'en cola', T)]),
    );
    const made = makeAdapter();
    made.localStore.set('n1', {value: 'en cola', updatedAt: T} as never);
    return made;
  };
  const editar = (
    e: SyncEngine,
    localStore: Map<string, SyncEntity<TestEntity>>,
  ) => {
    const d2 = {value: 'editada', updatedAt: Date.now()};
    localStore.set('n2', d2 as never);
    e.queueWrite('test', 'n2', d2);
  };

  it.each([
    ['dropped', (uid: string) => droppedStorageKey(uid)],
    ['queue', () => QUEUE],
    ['cursor', (uid: string) => cursorStorageKey('test', uid)],
  ])(
    'no vuelve la lectura «%s»: al vencer el plazo la pide otra vez, y lo encolado y lo editado suben',
    async (nombre, clave) => {
      plazosFalsos();
      const uid = `uid-705-${nombre}`;
      const {adapter, localStore} = await sembrar(uid);
      multiSetMock.mockClear();
      const lectura = primeraSinVolver(clave(uid));
      const e = new SyncEngine();
      e.register(adapter);
      let arrancado = false;
      void e.start(uid).then(() => {
        arrancado = true;
      });
      await drain();
      editar(e, localStore);
      await drain();
      const antes = {arrancado, subidas: subidas(uid), incompleto: false};
      await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
      antes.incompleto = e.__isStartIncompleteForTests();
      const aviso = loggerWarnSpy.mock.calls.some(
        ([m]) =>
          m ===
          'SyncEngine: a local read of the start did not come back, trying again',
      );
      await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
      await drain();
      await drain();
      expect({
        antes,
        aviso,
        pedidas: lectura.pedidas(),
        arrancado,
        incompleto: e.__isStartIncompleteForTests(),
        subidas: subidas(uid),
        // La primera escritura de la cola lleva la entrada del disco (n1):
        // nunca se escribió desde memoria en su lugar.
        primera: escrituras()[0],
      }).toEqual({
        antes: {arrancado: false, subidas: [], incompleto: true},
        aviso: true,
        pedidas: 2,
        arrancado: true,
        incompleto: false,
        subidas: ['n1=en cola', 'n2=editada'],
        primera: 'n1,n2',
      });
      e.stop();
    },
  );

  it('la cola: mientras no se leyó, lo editado espera y no pisa el disco; la lectura tardía no vuelve a meter lo que ya subió', async () => {
    plazosFalsos();
    const uid = 'uid-705-tardia';
    const {adapter, localStore} = await sembrar(uid);
    multiSetMock.mockClear();
    const lectura = primeraSinVolver(QUEUE);
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    editar(e, localStore);
    await drain();
    const disco = JSON.parse(
      (await realGet(QUEUE)) as string,
    ) as PendingWrite[];
    const mientras = {
      escrituras: escrituras(),
      disco: disco.map(q => q.id).join(','),
    };
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    const primera = escrituras()[0];
    // La primera lectura vuelve ahora, con la cola que había al pedirla.
    await lectura.soltar();
    await drain();
    await drain();
    expect({
      mientras,
      primera,
      cola: e.__getQueueForTests().map(q => q.id),
      subidas: mockDocSets
        .filter(d => d.path === `users/${uid}/test`)
        .map(d => d.id)
        .sort(),
    }).toEqual({
      mientras: {escrituras: [], disco: 'n1'},
      primera: 'n1,n2', // se escribe con lo leído, no en su lugar
      cola: [],
      subidas: ['n1', 'n2'], // una vez cada una
    });
    e.stop();
  });

  // S198 (revisor 20, P2) — las marcas de R9-663 se piden otra vez como la
  // cola: la primera que vuelve es la que cuenta. La tardía traía la marca
  // «suya» de un doc que edité después: se reponía, y la escritura del otro a
  // menos de 30 s pisaba lo mío callada (LWW), sin conflicto.
  it.each([
    ['la lectura tardía de las marcas vuelve', true],
    ['CONTROL: no vuelve nunca', false],
  ])(
    'las marcas: %s tras mi edición (mismo reloj) que ya subió; el otro escribe a menos de 30 s: conflicto',
    async (_t, suelta) => {
      const uid = `uid-705-marcas-${suelta}`;
      const T = Date.now() - 60 * 60 * 1000;
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const {adapter, localStore} = makeAdapter({
        getMaterialFields: () => ['value'],
      });
      const write = (data: {value: string; updatedAt: number}) =>
        fireRemote(uid, [
          {
            type: 'modified',
            doc: {id: 'doc-c', exists: true, data: () => data},
          },
        ]);
      // Proceso 1: aplica N del otro (su marca, a disco).
      const p1 = new SyncEngine();
      p1.register(adapter);
      await p1.start(uid);
      await drain();
      write({value: 'N: del otro', updatedAt: T + 60_000});
      await drain();
      p1.stop();
      await drain();
      const marcasDisco = await realGet(`@sync_marks:${uid}`);
      // Proceso 2: la primera lectura de las marcas no vuelve a tiempo.
      plazosFalsos();
      const lectura = primeraSinVolver(`@sync_marks:${uid}`);
      const e = new SyncEngine();
      e.register(adapter);
      void e.start(uid);
      await drain();
      await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
      await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
      await drain();
      await drain();
      // Edito aquí sin mover el reloj, y sube.
      const L = {value: 'L: lo edité yo', updatedAt: T + 60_000};
      localStore.set('doc-c', L as SyncEntity<TestEntity>);
      e.queueWrite('test', 'doc-c', L);
      await drain();
      await e.__flushForTests();
      await drain();
      const cola = e.__getQueueForTests().length;
      if (suelta) await lectura.soltar();
      await drain();
      write({value: 'N2: del otro', updatedAt: T + 65_000});
      await drain();
      expect({
        marcasDisco: marcasDisco !== null,
        pedidas: lectura.pedidas(),
        cola,
        conflictos: e
          .__getConflictsForTests()
          .map(c => [c.localVersion.value, c.remoteVersion.value]),
        local: localStore.get('doc-c')?.value,
      }).toEqual({
        marcasDisco: true,
        pedidas: 2,
        cola: 0,
        conflictos: [[L.value, 'N2: del otro']],
        local: L.value,
      });
      e.stop();
    },
  );

  // S198 — lo mismo con un stop() y un start() de la misma cuenta en medio:
  // la lectura tardía es de la sesión que terminó, y vuelve en la nueva antes
  // que la de esta.
  it('las marcas: la lectura tardía de una sesión que terminó no cuenta en la siguiente de la misma cuenta', async () => {
    const uid = 'uid-705-marcas-sesion';
    const T = Date.now() - 60 * 60 * 1000;
    const MARKS = `@sync_marks:${uid}`;
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
    const {adapter, localStore} = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    const write = (data: {value: string; updatedAt: number}) =>
      fireRemote(uid, [
        {type: 'modified', doc: {id: 'doc-c', exists: true, data: () => data}},
      ]);
    const p1 = new SyncEngine();
    p1.register(adapter);
    await p1.start(uid);
    await drain();
    write({value: 'N: del otro', updatedAt: T + 60_000});
    await drain();
    p1.stop();
    await drain();
    // Las lecturas 1.ª y 3.ª de las marcas, retenidas hasta soltarlas.
    plazosFalsos();
    let pedidas = 0;
    const soltar: Array<() => Promise<void>> = [];
    getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
      if (k !== MARKS) return realGet(k, ...rest);
      pedidas += 1;
      if (pedidas !== 1 && pedidas !== 3) return realGet(k, ...rest);
      const leido = realGet(k, ...rest) as Promise<string | null>;
      return new Promise(resolve => {
        soltar.push(async () => resolve(await leido));
      });
    });
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    // Edito sin mover el reloj, y sube.
    const L = {value: 'L: lo edité yo', updatedAt: T + 60_000};
    localStore.set('doc-c', L as SyncEntity<TestEntity>);
    e.queueWrite('test', 'doc-c', L);
    await drain();
    await e.__flushForTests();
    await drain();
    const cola = e.__getQueueForTests().length;
    // La misma cuenta sale y vuelve; su lectura (la 3.ª) queda en camino.
    e.stop();
    await drain();
    void e.start(uid);
    await drain();
    await soltar[0]!(); // la 1.ª, de la sesión que terminó
    await drain();
    await soltar[1]!(); // la 3.ª, de esta
    await drain();
    await drain();
    write({value: 'N2: del otro', updatedAt: T + 65_000});
    await drain();
    expect({
      pedidas,
      cola,
      conflictos: e
        .__getConflictsForTests()
        .map(c => [c.localVersion.value, c.remoteVersion.value]),
      local: localStore.get('doc-c')?.value,
    }).toEqual({
      pedidas: 3,
      cola: 0,
      conflictos: [[L.value, 'N2: del otro']],
      local: L.value,
    });
    e.stop();
  });

  // S198 (revisor de S6c, Q5-Q7) — la cola ilegible (R9-212) con una lectura
  // que el plazo dejó en camino. Una relectura que falla con una edición
  // esperando escribía la cola desde memoria, aunque otra lectura de la cola
  // siguiera en camino: la entrada de disco salía sin subir, y la lectura en
  // camino, al volver bien, se descartaba. En 73a7c6f9 (sin plazo) subía.
  /** Las lecturas de la cola, por número (1-based): `fallar` rechaza,
   *  `colgar` no vuelve nunca, `retener` vuelve con `soltar` (con lo que había
   *  en disco al pedirla, o rechazada con `soltar(true)`); `resto` dice qué
   *  hacen las demás. */
  const lecturasDeCola = (o: {
    fallar?: number[];
    colgar?: number[];
    retener?: number[];
    resto: 'leer' | 'fallar';
  }) => {
    let pedidas = 0;
    const soltar: Array<(fallo: boolean) => Promise<void>> = [];
    getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
      if (k !== QUEUE) return realGet(k, ...rest);
      pedidas += 1;
      if (o.colgar?.includes(pedidas)) return new Promise(() => {});
      if (o.retener?.includes(pedidas)) {
        const leido = realGet(k, ...rest) as Promise<string | null>;
        return new Promise((resolve, reject) => {
          soltar.push(async fallo =>
            fallo ? reject(new Error('ilegible')) : resolve(await leido),
          );
        });
      }
      if (o.fallar?.includes(pedidas) || o.resto === 'fallar') {
        return Promise.reject(new Error('ilegible'));
      }
      return realGet(k, ...rest);
    });
    return {
      pedidas: () => pedidas,
      soltar: (fallo = false) => soltar.shift()!(fallo),
    };
  };
  const disco = async () =>
    (JSON.parse((await realGet(QUEUE)) as string) as PendingWrite[])
      .map(q => q.id)
      .sort();
  const escritaDeMemoria = () =>
    loggerErrorSpy.mock.calls.some(
      ([m]) =>
        m ===
        'SyncEngine: the queue on disk could not be read, it is written without its entries',
    );
  /** Arranca con la cola de `sembrar`, edita n2 y deja pasar el plazo y el
   *  reintento del arranque. */
  const arrancarConPlazo = async (uid: string) => {
    const {adapter, localStore} = await sembrar(uid);
    loggerErrorSpy.mockClear();
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    editar(e, localStore);
    await drain();
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    return {e, localStore};
  };

  it('la cola: falla la 1.ª lectura, la relectura del arranque tarda, la del reintento falla con la edición esperando: no se escribe de memoria, y la tardía, al volver, se une', async () => {
    plazosFalsos();
    const uid = 'uid-705-q7';
    // Todas fallan menos la 2.ª (la relectura del arranque), que tarda.
    const lecturas = lecturasDeCola({retener: [2], resto: 'fallar'});
    const {e} = await arrancarConPlazo(uid);
    const antes = {
      subidas: subidas(uid),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    };
    await lecturas.soltar();
    await drain();
    await drain();
    await e.__flushForTests();
    await drain();
    expect({
      antes,
      subidas: subidas(uid),
      cola: e.__getQueueForTests().map(q => q.id),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      // Sin el arreglo: disco [] y escrita de memoria; n1 no sube nunca.
      antes: {subidas: ['n2=editada'], disco: ['n1'], deMemoria: false},
      subidas: ['n1=en cola', 'n2=editada'],
      cola: [],
      disco: [],
      deMemoria: false,
    });
    e.stop();
  });

  it.each([
    ['las siguientes se leen: la próxima escritura la une', 'leer' as const],
    [
      'las siguientes fallan también: lo editado sube, la cola no se escribe',
      'fallar' as const,
    ],
  ])(
    'la cola: falla la 1.ª, la relectura del arranque no vuelve nunca, la del reintento falla con la edición esperando; %s',
    async (_t, resto) => {
      plazosFalsos();
      const uid = `uid-705-q5-${resto}`;
      const lecturas = lecturasDeCola({fallar: [1, 3], colgar: [2], resto});
      const {e} = await arrancarConPlazo(uid);
      await e.__flushForTests();
      await drain();
      expect({
        pedidas: lecturas.pedidas() > 3,
        subidas: subidas(uid),
        cola: e.__getQueueForTests().map(q => q.id),
        disco: await disco(),
        deMemoria: escritaDeMemoria(),
      }).toEqual(
        // Sin el arreglo, los dos: n2 sube, disco [] y escrita de memoria (n1
        // sale sin subir).
        resto === 'leer'
          ? {
              pedidas: true,
              subidas: ['n1=en cola', 'n2=editada'],
              cola: [],
              disco: [],
              deMemoria: false,
            }
          : {
              // Lo que se resigna: con una lectura que no vuelve, la cola
              // queda sin escribir (n1 en disco, n2 solo en la nube).
              pedidas: true,
              subidas: ['n2=editada'],
              cola: [],
              disco: ['n1'],
              deMemoria: false,
            },
      );
      e.stop();
    },
  );

  it('la cola: la 1.ª lectura tarda y la del reintento falla, y las relecturas también: la 1.ª, al volver bien, se une', async () => {
    plazosFalsos();
    const uid = 'uid-705-primera-tardia';
    // Todas fallan menos la 1.ª (la de hidratar), que tarda.
    const lecturas = lecturasDeCola({retener: [1], resto: 'fallar'});
    const {e} = await arrancarConPlazo(uid);
    const antes = {
      subidas: subidas(uid),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    };
    await lecturas.soltar();
    await drain();
    await drain();
    await e.__flushForTests();
    await drain();
    expect({
      antes,
      subidas: subidas(uid),
      cola: e.__getQueueForTests().map(q => q.id),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      antes: {subidas: ['n2=editada'], disco: ['n1'], deMemoria: false},
      subidas: ['n1=en cola', 'n2=editada'],
      cola: [],
      disco: [],
      deMemoria: false,
    });
    e.stop();
  });

  // S199 (revPila #3, mutante M9) — la unión tardía no depende de que una
  // edición la espere: sin edición, la 1.ª lectura, al volver bien, se une
  // igual, y lo encolado del disco sube en la misma sesión.
  it('la cola: la 1.ª lectura tarda, la del reintento y las relecturas fallan, SIN edición esperando: la 1.ª, al volver bien, se une igual', async () => {
    plazosFalsos();
    const uid = 'uid-705-primera-tardia-sin-edicion';
    const lecturas = lecturasDeCola({retener: [1], resto: 'fallar'});
    const {adapter} = await sembrar(uid);
    loggerErrorSpy.mockClear();
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    await e.__flushForTests();
    await drain();
    const antes = {
      subidas: subidas(uid),
      cola: e.__getQueueForTests().map(q => q.id),
      disco: await disco(),
    };
    await lecturas.soltar();
    await drain();
    await drain();
    await e.__flushForTests();
    await drain();
    expect({
      antes,
      subidas: subidas(uid),
      cola: e.__getQueueForTests().map(q => q.id),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      // Sin unirse (M9): n1 no sube en la sesión, y el disco no cambia.
      antes: {subidas: [], cola: [], disco: ['n1']},
      subidas: ['n1=en cola'],
      cola: [],
      disco: [],
      deMemoria: false,
    });
    e.stop();
  });

  // La regla de R9-212 se posterga, no se anula: si la lectura en camino
  // vuelve fallada también, la cola se escribe de memoria, como en la base.
  it('CONTROL R9-212 (postergada): la relectura del arranque tarda y vuelve FALLADA, con la edición esperando: se escribe de memoria', async () => {
    plazosFalsos();
    const uid = 'uid-705-tardia-fallada';
    const lecturas = lecturasDeCola({retener: [2], resto: 'fallar'});
    const {e} = await arrancarConPlazo(uid);
    const antes = {disco: await disco(), deMemoria: escritaDeMemoria()};
    await lecturas.soltar(true);
    await drain();
    await drain();
    expect({
      antes,
      subidas: subidas(uid),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      antes: {disco: ['n1'], deMemoria: false},
      subidas: ['n2=editada'],
      disco: [],
      deMemoria: true,
    });
    e.stop();
  });

  it('la cola: la 1.ª lectura tarda y vuelve FALLADA tras una edición sin red que esperaba la relectura (fallida también): la edición llega al disco (R9-212, postergada)', async () => {
    plazosFalsos();
    const uid = 'uid-705-primera-fallada';
    const lecturas = lecturasDeCola({retener: [1], resto: 'fallar'});
    const {adapter, localStore} = await sembrar(uid);
    loggerErrorSpy.mockClear();
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    e.__setOnlineForTests(false);
    editar(e, localStore);
    await drain();
    const antes = {disco: await disco(), deMemoria: escritaDeMemoria()};
    await lecturas.soltar(true);
    await drain();
    await drain();
    expect({
      antes,
      subidas: subidas(uid),
      cola: e.__getQueueForTests().map(q => q.id),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      antes: {disco: ['n1'], deMemoria: false},
      subidas: [],
      cola: ['n2'],
      // Sin red, n2 solo en memoria si nada la escribe: un proceso que muere
      // la perdía. En la base se escribía de memoria en el acto.
      disco: ['n2'],
      deMemoria: true,
    });
    e.stop();
  });

  it('CONTROL (R9-212 / R9-258, como antes): falla la 1.ª y falla la relectura del arranque con la edición esperando: se escribe de memoria', async () => {
    const uid = 'uid-705-q6';
    const {adapter, localStore} = await sembrar(uid);
    loggerErrorSpy.mockClear();
    let pedidas = 0;
    let fallar: (() => void) | null = null;
    getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
      if (k !== QUEUE) return realGet(k, ...rest);
      pedidas += 1;
      if (pedidas === 1) return Promise.reject(new Error('ilegible'));
      if (pedidas === 2) {
        return new Promise((_r, reject) => {
          fallar = () => reject(new Error('ilegible'));
        });
      }
      return realGet(k, ...rest);
    });
    const e = new SyncEngine();
    e.register(adapter);
    void e.start(uid);
    await drain();
    editar(e, localStore);
    await drain();
    fallar!();
    await drain();
    await drain();
    await drain();
    expect({
      pedidas,
      subidas: subidas(uid),
      disco: await disco(),
      deMemoria: escritaDeMemoria(),
    }).toEqual({
      pedidas: 2,
      subidas: ['n2=editada'],
      disco: [],
      deMemoria: true,
    });
    e.stop();
  });
});

describe('R9-597 / R9-598— el bulk push: su salto no se gasta sin escribirse, y no corre en la sesión de otra cuenta', () => {
  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await flush();
  }
  const HOUR = 60 * 60 * 1000;
  type Data = {value: string; updatedAt: number};
  const coll = (uid: string) => {
    mockFirestoreFn().collection(`users/${uid}/test`);
    return mockCollections.get(`users/${uid}/test`) as MockCollRef & {
      __fire: (c: unknown[]) => void;
    };
  };
  const nube = async (uid: string, id: string) => {
    const snap = await coll(uid).doc(id).get();
    return snap.exists ? (snap.data() as Data).value : null;
  };
  const flag = (uid: string) =>
    AsyncStorage.getItem(`@sync_first_push_done:${uid}`);
  const subioA = (uid: string) =>
    mockDocSets.filter(d => d.path === `users/${uid}/test`).map(d => d.id);
  const setItemMock = AsyncStorage.setItem as unknown as jest.Mock;
  let realSet: (...a: unknown[]) => Promise<void>;
  beforeEach(() => {
    realSet = setItemMock.getMockImplementation()!;
  });
  afterEach(() => {
    setItemMock.mockImplementation(realSet);
  });
  /** El `setItem` del flag de `uid` falla mientras `falla()` diga que sí. */
  function flagFalla(uid: string, falla: () => boolean): void {
    setItemMock.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === `@sync_first_push_done:${uid}` && falla()) {
        throw new Error('disco');
      }
      return realSet(k, ...rest);
    });
  }

  // R9-597 — el salto (del borrado de cuenta, o del «Solo iniciar sesión»)
  // se soltaba en memoria ANTES de su `setItem('skip')`: si la escritura
  // fallaba, el start siguiente de esa cuenta subía lo recién borrado o lo
  // que la persona no quiso migrar (la sonda c2 de la S157).
  it('R9-597 — con el `setItem` del flag fallido, el start siguiente de la misma cuenta salta igual', async () => {
    const caso = async (
      uid: string,
      armar: (e: SyncEngine) => void,
    ): Promise<unknown> => {
      const engine = new SyncEngine();
      const {adapter, localStore} = makeAdapter();
      localStore.set('only-local', {value: 'x', updatedAt: 1});
      engine.register(adapter);
      armar(engine);
      let falla = true;
      flagFalla(uid, () => falla);
      await engine.start(uid);
      await drain();
      await engine.__flushForTests();
      await drain();
      const primera = {flag: await flag(uid), subio: subioA(uid).length};
      falla = false;
      engine.stop();
      await settle();
      await engine.start(uid);
      await drain();
      await engine.__flushForTests();
      await drain();
      const segunda = {flag: await flag(uid), subio: subioA(uid).length};
      engine.stop();
      await settle();
      return {primera, segunda};
    };
    expect({
      borrado: await caso('uid-597-borrado', e =>
        e.queueSkipAfterAccountDeletion(),
      ),
      soloIniciar: await caso('uid-597-solo', e =>
        e.queueSkipNextBulkPush('uid-597-solo'),
      ),
      // Sin uid (el inicio de sesión aún en vuelo): repuesto para la cuenta
      // que lo tomó, no para cualquiera.
      soloIniciarSinUid: await caso('uid-597-sinuid', e =>
        e.queueSkipNextBulkPush(),
      ),
    }).toEqual({
      borrado: {
        primera: {flag: null, subio: 0}, // CONTROL: la escritura falló
        segunda: {flag: 'skip', subio: 0},
      },
      soloIniciar: {
        primera: {flag: null, subio: 0},
        segunda: {flag: 'skip', subio: 0},
      },
      soloIniciarSinUid: {
        primera: {flag: null, subio: 0},
        segunda: {flag: 'skip', subio: 0},
      },
    });
  });

  it('R9-597 — el salto repuesto tras la escritura fallida sigue siendo de esa cuenta: otra no lo toma', async () => {
    const engine = new SyncEngine();
    const {adapter, localStore} = makeAdapter();
    localStore.set('only-local', {value: 'x', updatedAt: 1});
    engine.register(adapter);
    engine.queueSkipNextBulkPush();
    let falla = true;
    flagFalla('uid-597-a', () => falla);
    await engine.start('uid-597-a');
    await drain();
    await engine.__flushForTests();
    await drain();
    falla = false;
    engine.stop();
    await settle();
    await engine.start('uid-597-b');
    await drain();
    await engine.__flushForTests();
    await drain();
    const otra = {flag: await flag('uid-597-b'), subio: subioA('uid-597-b')};
    engine.stop();
    await settle();
    await engine.start('uid-597-a');
    await drain();
    await engine.__flushForTests();
    await drain();
    expect({
      otra,
      laQueLoTomo: {flag: await flag('uid-597-a'), subio: subioA('uid-597-a')},
    }).toEqual({
      otra: {flag: '2', subio: ['only-local']},
      laQueLoTomo: {flag: 'skip', subio: []},
    });
    engine.stop();
  });

  // R9-598 — `start(u1)` en vuelo, `stop()`, `start(u2)`: la continuación de
  // `start(u1)` lanzaba el bulk push de u1 en la sesión de u2 (esperaba a su
  // listener y filtraba con sus relojes): doc-1 de u1 no subía nunca, con la
  // marca de u1 en '2' (la sonda a2-2e de la S159).
  it('R9-598 — el bulk push de un `start()` viejo no corre en la sesión de otra cuenta, y queda para el próximo `start()` de la suya', async () => {
    const u1 = 'uid-598-1';
    const u2 = 'uid-598-2';
    const T = Date.now() - HOUR;
    coll(u2).__fire([
      {
        type: 'modified',
        doc: {
          id: 'doc-1',
          exists: true,
          data: () => ({value: 'N2', updatedAt: T + 120_000}),
        },
      },
    ]);
    mockDocSets.length = 0;
    const {adapter, localStore} = makeAdapter();
    localStore.set('doc-1', {value: 'V', updatedAt: T + 60_000});
    localStore.set('doc-2', {value: 'L', updatedAt: T});
    const engine = new SyncEngine();
    engine.register(adapter);
    const p1 = engine.start(u1);
    engine.stop();
    const p2 = engine.start(u2);
    await Promise.all([p1, p2]);
    await settle();
    await engine.__flushForTests();
    await settle();
    const enLaSesionDeU2 = {
      flagU1: await flag(u1),
      subioU1: subioA(u1),
      flagU2: await flag(u2),
    };
    engine.stop();
    await settle();
    await engine.start(u1);
    await settle();
    await engine.__flushForTests();
    await settle();
    expect({
      enLaSesionDeU2,
      u1Vuelve: {
        flag: await flag(u1),
        doc1: await nube(u1, 'doc-1'),
        doc2: await nube(u1, 'doc-2'),
        local1: localStore.get('doc-1')?.value,
      },
    }).toEqual({
      enLaSesionDeU2: {
        flagU1: null, // pendiente: nada de u1 corrió en la sesión de u2
        subioU1: [],
        flagU2: '2', // CONTROL: el de u2 corrió
      },
      // doc-1 sube a u1 (sin el arreglo: `null` para siempre). Con lo que el
      // almacén tiene al volver u1: el listener de u2 le aplicó N2 en su
      // sesión. De quién es el almacén lo guardan AuthContext y su reclamo,
      // no esta prueba del motor solo.
      u1Vuelve: {flag: '2', doc1: 'N2', doc2: 'L', local1: 'N2'},
    });
    engine.stop();
  });

  it('R9-598 — el salto de u1 no lo gasta su `start()` viejo: lo toma el próximo `start(u1)`', async () => {
    const u1 = 'uid-598-skip-1';
    const u2 = 'uid-598-skip-2';
    const {adapter, localStore} = makeAdapter();
    localStore.set('only-local', {value: 'x', updatedAt: 1});
    const engine = new SyncEngine();
    engine.register(adapter);
    engine.queueSkipNextBulkPush(u1);
    const p1 = engine.start(u1);
    engine.stop();
    const p2 = engine.start(u2);
    await Promise.all([p1, p2]);
    await settle();
    await engine.__flushForTests();
    await settle();
    const enLaSesionDeU2 = await flag(u1);
    engine.stop();
    await settle();
    await engine.start(u1);
    await settle();
    await engine.__flushForTests();
    await settle();
    expect({
      enLaSesionDeU2,
      u1Vuelve: {flag: await flag(u1), subio: subioA(u1)},
    }).toEqual({
      enLaSesionDeU2: null,
      u1Vuelve: {flag: 'skip', subio: []},
    });
    engine.stop();
  });

  // R9-122 punto 3 (la raíz de R9-598), con la misma cuenta: el `start()`
  // viejo no lanza un segundo bulk push en la sesión del nuevo.
  it('R9-598 / R9-122.3 — `start(u)` en vuelo, `stop()`, `start(u)`: un solo bulk push, el de la sesión viva', async () => {
    const uid = 'uid-598-misma';
    const {adapter, localStore} = makeAdapter();
    let pulls = 0;
    const contado = {
      ...adapter,
      async pullAllLocal() {
        pulls += 1;
        return adapter.pullAllLocal();
      },
    };
    localStore.set('a', {value: 'a', updatedAt: 1});
    const engine = new SyncEngine();
    engine.register(contado);
    const p1 = engine.start(uid);
    engine.stop();
    const p2 = engine.start(uid);
    await Promise.all([p1, p2]);
    await settle();
    await engine.__flushForTests();
    await settle();
    expect({
      pulls,
      flag: await flag(uid),
      subio: subioA(uid),
    }).toEqual({pulls: 1, flag: '2', subio: ['a']});
    engine.stop();
  });
});

// R9-122 punto 3, el resto: un `stop()` durante un `start()` en vuelo dejaba
// NetInfo suscrito y el tick periódico vivo en un motor parado (medido por S4:
// `net: true`, `timer: true`, `isActive: false`). La continuación de ese
// `start()` ya no los arma.
describe('R9-122.3 — un `start()` cuya sesión terminó no suscribe NetInfo ni arranca el tick', () => {
  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i++) await flush();
  }
  const realSet = global.setInterval;
  const realClear = global.clearInterval;
  let vivos: Set<ReturnType<typeof setInterval>>;
  let setSpy: jest.SpyInstance;
  let clearSpy: jest.SpyInstance;
  beforeEach(() => {
    vivos = new Set();
    setSpy = jest.spyOn(global, 'setInterval').mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      const t = realSet(fn, ms);
      vivos.add(t);
      return t;
    }) as unknown as typeof setInterval);
    clearSpy = jest.spyOn(global, 'clearInterval').mockImplementation(((
      t: ReturnType<typeof setInterval>,
    ) => {
      vivos.delete(t);
      realClear(t);
    }) as unknown as typeof clearInterval);
  });
  afterEach(() => {
    for (const t of vivos) realClear(t);
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('`start()` en vuelo, `stop()`, y el `start()` termina: 0 suscripciones a NetInfo y 0 timers', async () => {
    const {adapter} = makeAdapter();
    const engine = new SyncEngine();
    engine.register(adapter);
    const p = engine.start('uid-122-3');
    engine.stop();
    await p;
    await settle();
    expect({
      net: mockNetListeners.length,
      timers: vivos.size,
      isActive: engine.getState().isActive,
    }).toEqual({net: 0, timers: 0, isActive: false});
  });

  it('CONTROL: un `start()` normal suscribe NetInfo y arranca el tick; `stop()` los suelta', async () => {
    const {adapter} = makeAdapter();
    const engine = new SyncEngine();
    engine.register(adapter);
    await engine.start('uid-122-3-normal');
    await settle();
    const vivo = {net: mockNetListeners.length, timers: vivos.size};
    engine.stop();
    expect({
      vivo,
      parado: {net: mockNetListeners.length, timers: vivos.size},
    }).toEqual({vivo: {net: 1, timers: 1}, parado: {net: 0, timers: 0}});
  });
});

describe('S199 (R9-705 / R9-255) — la cola sin leer toda la sesión, y el proceso que muere', () => {
  jest.setTimeout(60_000);
  const QUEUE = '@sync_queue_v1';
  const getItemMock = AsyncStorage.getItem as unknown as jest.Mock;
  const realGet = getItemMock.getMockImplementation()!;
  afterEach(() => {
    getItemMock.mockImplementation(realGet);
    jest.useRealTimers();
  });
  // Solo el plazo es falso: el arnés vive de `setImmediate`.
  const plazosFalsos = () =>
    jest.useFakeTimers({
      doNotFake: [
        'Date',
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
      ],
    });
  const entrada = (
    uid: string,
    id: string,
    value: string,
    t: number,
    deleted = false,
  ) => ({
    uid,
    collection: 'test',
    id,
    data: {value, updatedAt: t, deleted, deletedAt: deleted ? t : null},
    queuedAt: t,
    attempts: 0,
  });
  type Lecturas = {
    fallar?: number[];
    colgar?: number[];
    /** Tardan hasta `soltar()`, y vuelven con lo que había al pedirlas. */
    retener?: number[];
    resto: 'leer' | 'fallar';
  };
  /** La 1.ª lectura de la cola falla, la 2.ª no vuelve nunca, las demás
   *  fallan: la cola queda sin leer toda la sesión. */
  const COLGADA: Lecturas = {fallar: [1], colgar: [2], resto: 'fallar'};
  /** Todas fallan, ninguna cuelga (R9-212). */
  const FALLAN: Lecturas = {resto: 'fallar'};
  const lecturasDeCola = (o: Lecturas) => {
    let pedidas = 0;
    const soltar: Array<() => Promise<void>> = [];
    getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
      if (k !== QUEUE) return realGet(k, ...rest);
      pedidas += 1;
      if (o.colgar?.includes(pedidas)) return new Promise(() => {});
      if (o.retener?.includes(pedidas)) {
        const leido = realGet(k, ...rest) as Promise<string | null>;
        return new Promise(resolve => {
          soltar.push(async () => resolve(await leido));
        });
      }
      if (o.fallar?.includes(pedidas) || o.resto === 'fallar') {
        return Promise.reject(new Error('ilegible'));
      }
      return realGet(k, ...rest);
    });
    return {soltar: () => soltar.shift()!()};
  };
  const nube = async (uid: string, ids: string[]) => {
    const c = mockCollections.get(`users/${uid}/test`);
    const out: Record<string, string | null> = {};
    for (const id of ids) {
      const s = c ? await c.doc(id).get() : null;
      const d =
        s && s.exists
          ? (s.data() as {value?: string; deleted?: boolean})
          : null;
      out[id] = d === null ? null : d.deleted ? 'BORRADO' : (d.value ?? '?');
    }
    return out;
  };
  const subidasDesde = (uid: string, desde: number) =>
    mockDocSets
      .slice(desde)
      .filter(d => d.path === `users/${uid}/test`)
      .map(d => d.id)
      .sort();
  const bandera = (uid: string) =>
    realGet(`@sync_first_push_done:${uid}`) as Promise<string | null>;
  const lista = (uid: string) =>
    realGet(`@sync_first_push_retry:${uid}`) as Promise<string | null>;

  /** Un proceso con la cola sin leer: arranca (el plazo de `start()` vence y
   *  lo pide otra vez), corre `op`, y muere sin escribir nada más. */
  async function procesoQueMuere(o: {
    uid: string;
    adapter: SyncAdapter<TestEntity>;
    lecturas: Lecturas;
    op?: (e: SyncEngine) => void | Promise<void>;
    retenerSubidas?: boolean;
  }): Promise<SyncEngine> {
    plazosFalsos();
    if (o.retenerSubidas) mockSetGate = () => new Promise<void>(() => {});
    lecturasDeCola(o.lecturas);
    const e = new SyncEngine();
    e.register(o.adapter);
    void e.start(o.uid);
    await drain();
    await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
    await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
    await drain();
    await drain();
    await o.op?.(e);
    await drain();
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
    await drain();
    await e.__flushForTests();
    await drain();
    // Muere el proceso: el motor viejo ya no hace nada.
    const viejo = e as unknown as {
      unsubs: Map<string, () => void>;
      flushTimer: ReturnType<typeof setInterval> | null;
      persistQueue: () => Promise<boolean>;
      flush: () => Promise<void>;
    };
    for (const off of viejo.unsubs.values()) off();
    if (viejo.flushTimer) clearInterval(viejo.flushTimer);
    viejo.persistQueue = async () => false;
    viejo.flush = async () => {};
    getItemMock.mockImplementation(realGet);
    mockSetGate = null;
    jest.useRealTimers();
    return e;
  }
  /** El proceso siguiente: SQLite (`localStore`) y AsyncStorage siguen. */
  async function procesoSiguiente(
    uid: string,
    localStore: Map<string, SyncEntity<TestEntity>>,
    overrides: Partial<SyncAdapter<TestEntity>> = {},
  ) {
    const nuevo = makeAdapter(overrides);
    for (const [k, v] of localStore) nuevo.localStore.set(k, v);
    const e2 = new SyncEngine();
    e2.register(nuevo.adapter);
    await e2.start(uid);
    await drain();
    await drain();
    await e2.__flushForTests();
    await drain();
    await drain();
    return {e2, local: nuevo.localStore};
  }

  describe('#1 — el bulk push con la cola sin leer no se da por hecho', () => {
    const FILAS = ['a', 'b', 'c'];
    const sembrar = async (
      uid: string,
      o: {bandera?: string; lista?: string[]} = {},
    ) => {
      const T = Date.now() - 60 * 60 * 1000;
      if (o.bandera) {
        await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, o.bandera);
      }
      if (o.lista) {
        await AsyncStorage.setItem(
          `@sync_first_push_retry:${uid}`,
          JSON.stringify(o.lista),
        );
      }
      await AsyncStorage.setItem(
        QUEUE,
        JSON.stringify([entrada(uid, 'n1', 'en cola', T)]),
      );
      const made = makeAdapter();
      made.localStore.set('n1', {value: 'en cola', updatedAt: T} as never);
      for (const id of FILAS) {
        made.localStore.set(id, {
          value: `fila ${id}`,
          updatedAt: T - 1000,
        } as never);
      }
      return made;
    };

    it('B1: la lectura de la cola colgada y las subidas sin volver: la bandera no se escribe, y el proceso siguiente sube las filas', async () => {
      const uid = 'uid-s199-b1';
      const made = await sembrar(uid);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        retenerSubidas: true,
      });
      const antes = {
        bandera: await bandera(uid),
        nube: await nube(uid, FILAS),
      };
      const {e2} = await procesoSiguiente(uid, made.localStore);
      expect({
        antes,
        despues: {nube: await nube(uid, FILAS), bandera: await bandera(uid)},
      }).toEqual({
        antes: {bandera: null, nube: {a: null, b: null, c: null}},
        despues: {
          nube: {a: 'fila a', b: 'fila b', c: 'fila c'},
          bandera: '2',
        },
      });
      e2.stop();
    });

    it('la lista de reintento (bandera «2»): con la cola sin leer queda en disco, y el proceso siguiente sube las filas', async () => {
      const uid = 'uid-s199-lista';
      const made = await sembrar(uid, {bandera: '2', lista: ['test']});
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        retenerSubidas: true,
      });
      const antes = {bandera: await bandera(uid), lista: await lista(uid)};
      const {e2} = await procesoSiguiente(uid, made.localStore);
      expect({
        antes,
        despues: {nube: await nube(uid, FILAS), lista: await lista(uid)},
      }).toEqual({
        antes: {bandera: '2', lista: '["test"]'},
        despues: {
          nube: {a: 'fila a', b: 'fila b', c: 'fila c'},
          lista: null,
        },
      });
      e2.stop();
    });

    it('B2: la repetición es idempotente: lo que ya subió no vuelve a subir', async () => {
      const uid = 'uid-s199-b2';
      const made = await sembrar(uid);
      await procesoQueMuere({uid, adapter: made.adapter, lecturas: COLGADA});
      const antes = {
        bandera: await bandera(uid),
        nube: await nube(uid, FILAS),
      };
      const desde = mockDocSets.length;
      const {e2} = await procesoSiguiente(uid, made.localStore);
      expect({
        antes,
        // n1 sube otra vez desde la entrada del disco (la misma; R9-255).
        subidas: subidasDesde(uid, desde),
        nube: await nube(uid, FILAS),
        bandera: await bandera(uid),
      }).toEqual({
        antes: {bandera: null, nube: {a: 'fila a', b: 'fila b', c: 'fila c'}},
        subidas: ['n1'],
        nube: {a: 'fila a', b: 'fila b', c: 'fila c'},
        bandera: '2',
      });
      e2.stop();
    });

    it('B2: la repetición no pisa: una copia más nueva o un borrado en la nube entre los dos procesos se quedan', async () => {
      const uid = 'uid-s199-b2-pisa';
      const made = await sembrar(uid);
      await procesoQueMuere({uid, adapter: made.adapter, lecturas: COLGADA});
      const antes = await bandera(uid);
      // El otro aparato, con este proceso muerto (nadie escucha).
      const t = Date.now();
      fireRemote(uid, [
        {
          type: 'modified',
          doc: {
            id: 'a',
            exists: true,
            data: () => ({value: 'del otro', updatedAt: t}),
          },
        },
        {
          type: 'modified',
          doc: {
            id: 'b',
            exists: true,
            data: () => ({
              value: 'fila b',
              updatedAt: t,
              deleted: true,
              deletedAt: t,
            }),
          },
        },
      ]);
      const desde = mockDocSets.length;
      const {e2, local} = await procesoSiguiente(uid, made.localStore);
      expect({
        antes,
        subidas: subidasDesde(uid, desde),
        nube: await nube(uid, FILAS),
        local: FILAS.map(id => local.get(id)?.value ?? null),
      }).toEqual({
        antes: null,
        subidas: ['n1'],
        nube: {a: 'del otro', b: 'BORRADO', c: 'fila c'},
        local: ['del otro', null, 'fila c'],
      });
      e2.stop();
    });

    it('B3 (R9-212, sin colgar): la repetición une las filas con las entradas del disco: una subida por doc', async () => {
      const uid = 'uid-s199-b3';
      const made = await sembrar(uid);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: {fallar: [1, 2], resto: 'fallar'},
        retenerSubidas: true,
      });
      const antes = await bandera(uid);
      const desde = mockDocSets.length;
      const {e2} = await procesoSiguiente(uid, made.localStore);
      expect({
        antes,
        subidas: subidasDesde(uid, desde),
        nube: await nube(uid, FILAS),
      }).toEqual({
        antes: null,
        subidas: ['a', 'b', 'c', 'n1'],
        nube: {a: 'fila a', b: 'fila b', c: 'fila c'},
      });
      e2.stop();
    });

    it('con la cola sin leer y nada que encolar (la nube ya tiene cada fila a su reloj), la bandera se escribe', async () => {
      const uid = 'uid-s199-nada';
      const made = await sembrar(uid);
      mockMakeCollection(`users/${uid}/test`);
      fireRemote(
        uid,
        [...made.localStore].map(([id, d]) => ({
          type: 'modified',
          doc: {id, exists: true, data: () => d},
        })),
      );
      const desde = mockDocSets.length;
      await procesoQueMuere({uid, adapter: made.adapter, lecturas: COLGADA});
      expect({
        bandera: await bandera(uid),
        subidas: subidasDesde(uid, desde),
      }).toEqual({bandera: '2', subidas: []});
    });

    it('B1 con `stop()` y `start()` en el mismo proceso: el segundo bulk push no encola nada (la subida en vuelo ya se ve en la nube), y la bandera se escribe sin perder la fila', async () => {
      const uid = 'uid-s199-b1-reinicio';
      const T = Date.now() - 60 * 60 * 1000;
      // Una sola fila (la subida es de a una: toda la fila queda en vuelo), y
      // en el disco una entrada de otro doc.
      await AsyncStorage.setItem(
        QUEUE,
        JSON.stringify([entrada(uid, 'z', 'otra', T)]),
      );
      const made = makeAdapter();
      made.localStore.set('a', {value: 'fila a', updatedAt: T} as never);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        retenerSubidas: true,
        op: async e => {
          e.stop();
          void e.start(uid);
          await drain();
          await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
          await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
          await drain();
          await drain();
        },
      });
      const antes = await bandera(uid);
      const {e2} = await procesoSiguiente(uid, made.localStore);
      // La subida en vuelo ya está en la vista de la nube (el arnés la aplica
      // al emitirla; en el aparato, el SDK guarda sus escrituras pendientes).
      expect({antes, nube: await nube(uid, ['a'])}).toEqual({
        antes: '2',
        nube: {a: 'fila a'},
      });
      e2.stop();
    });

    it('CONTROL: con la cola leída, la bandera se escribe en la misma sesión', async () => {
      const uid = 'uid-s199-control';
      const made = await sembrar(uid);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: {resto: 'leer'},
      });
      expect(await bandera(uid)).toBe('2');
    });
  });

  describe('#2 (R9-255) — con la cola sin leer, el cursor no llega al disco y la copia re-bajada saca la entrada vieja', () => {
    const MIN = 60 * 1000;
    const HORA = 60 * MIN;
    const material = {getMaterialFields: () => ['value']};
    const copia = (id: string, value: string, t: number, deleted = false) => ({
      type: 'modified',
      doc: {
        id,
        exists: true,
        data: () => ({
          value,
          updatedAt: t,
          ...(deleted ? {deleted: true, deletedAt: t} : {}),
        }),
      },
    });
    const cursor = (uid: string) =>
      realGet(cursorStorageKey('test', uid)) as Promise<string | null>;
    /** El cursor en `T`, la cola del disco, y la fila local de cada entrada
     *  que no es un borrado. */
    const sembrar = async (
      uid: string,
      T: number,
      disco: Array<[string, string, number, boolean?]>,
    ) => {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      await AsyncStorage.setItem(
        QUEUE,
        JSON.stringify(
          disco.map(([id, v, t, del]) => entrada(uid, id, v, t, del === true)),
        ),
      );
      const made = makeAdapter(material);
      for (const [id, v, t, del] of disco) {
        if (!del) made.localStore.set(id, {value: v, updatedAt: t} as never);
      }
      mockMakeCollection(`users/${uid}/test`);
      return made;
    };
    const editarSinRed = (
      e: SyncEngine,
      localStore: Map<string, SyncEntity<TestEntity>>,
      id: string,
    ) => {
      e.__setOnlineForTests(false);
      const d = {value: 'editada', updatedAt: Date.now()};
      localStore.set(id, d as never);
      e.queueWrite('test', id, d);
    };

    it.each([
      ['C1: una lectura que no vuelve, las demás fallan', 'c1', COLGADA],
      ['C3: todas fallan, sin edición (R9-212; main igual)', 'c3', FALLAN],
    ])(
      '%s: la copia del otro aplicada no la pisa la entrada vieja del disco tras morir',
      async (_t, tag, lecturas) => {
        const uid = `uid-s199-${tag}`;
        const T = Date.now() - 3 * HORA;
        const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
        await procesoQueMuere({
          uid,
          adapter: made.adapter,
          lecturas,
          op: () =>
            fireRemote(uid, [
              copia('n1', 'del otro', T + 5 * MIN),
              copia('doc-b', 'b', T + HORA),
            ]),
        });
        const antes = {
          cursor: await cursor(uid),
          local: made.localStore.get('n1')?.value,
        };
        const desde = mockDocSets.length;
        const {e2, local} = await procesoSiguiente(
          uid,
          made.localStore,
          material,
        );
        expect({
          antes,
          nube: await nube(uid, ['n1', 'doc-b']),
          local: ['n1', 'doc-b'].map(id => local.get(id)?.value ?? null),
          subidas: subidasDesde(uid, desde),
          conflictos: e2.__getConflictsForTests().length,
          disco: await realGet(QUEUE),
        }).toEqual({
          // Sin el arreglo: el cursor en T + 1 h, y la nube «vieja».
          antes: {cursor: String(T), local: 'del otro'},
          nube: {n1: 'del otro', 'doc-b': 'b'},
          local: ['del otro', 'b'],
          subidas: [],
          conflictos: 0,
          disco: '[]',
        });
        e2.stop();
      },
    );

    it('la entrada vieja en disco, la copia del otro aplicada y una edición sin red solo en memoria: tras morir, la nube se queda con la del otro y el local con la edición', async () => {
      const uid = 'uid-s199-entre';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: async e => {
          fireRemote(uid, [
            copia('n1', 'del otro', T + 5 * MIN),
            copia('doc-b', 'b', T + HORA),
          ]);
          await drain();
          editarSinRed(e, made.localStore, 'n1');
        },
      });
      const desde = mockDocSets.length;
      const {e2, local} = await procesoSiguiente(
        uid,
        made.localStore,
        material,
      );
      expect({
        nube: await nube(uid, ['n1']),
        local: local.get('n1')?.value ?? null,
        subidas: subidasDesde(uid, desde),
        conflictos: e2.__getConflictsForTests().length,
      }).toEqual({
        // La edición no sube (la cola no se escribió: lo resignado de S6d).
        nube: {n1: 'del otro'},
        local: 'editada',
        subidas: [],
        conflictos: 0,
      });
      e2.stop();
    });

    it('un borrado viejo en el disco y la copia más nueva del otro aplicada: tras morir, el borrado no la tumba en la nube', async () => {
      const uid = 'uid-s199-lapida';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n4', 'vieja', T + MIN, true]]);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: () =>
          fireRemote(uid, [
            copia('n4', 'del otro', T + 5 * MIN),
            copia('doc-b', 'b', T + HORA),
          ]),
      });
      const {e2, local} = await procesoSiguiente(
        uid,
        made.localStore,
        material,
      );
      expect({
        nube: await nube(uid, ['n4']),
        local: local.get('n4')?.value ?? null,
      }).toEqual({nube: {n4: 'del otro'}, local: 'del otro'});
      e2.stop();
    });

    it('lo que se paga: un doc bajado y borrado sin red en la sesión que muere vuelve al teléfono (el borrado nunca llegó a la nube)', async () => {
      const uid = 'uid-s199-borrado';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'en cola', T + MIN]]);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: async e => {
          fireRemote(uid, [
            copia('n3', 'del otro', T + 5 * MIN),
            copia('doc-b', 'b', T + HORA),
          ]);
          await drain();
          e.__setOnlineForTests(false);
          made.localStore.delete('n3');
          e.queueDelete('test', 'n3');
        },
      });
      const antes = made.localStore.get('n3')?.value ?? null;
      const {e2, local} = await procesoSiguiente(
        uid,
        made.localStore,
        material,
      );
      expect({
        antes,
        nube: await nube(uid, ['n3']),
        local: local.get('n3')?.value ?? null,
      }).toEqual({
        // Sin el arreglo: el teléfono sin n3 y la nube con n3, para siempre.
        antes: null,
        nube: {n3: 'del otro'},
        local: 'del otro',
      });
      e2.stop();
    });

    it('lo mismo con la edición dentro de 30 s de la copia del otro: el conflicto (falso, sin las marcas) se muestra, y la entrada vieja no sube', async () => {
      const uid = 'uid-s199-ventana';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: async e => {
          fireRemote(uid, [
            copia('n1', 'del otro', Date.now() - 10 * 1000),
            copia('doc-b', 'b', T + HORA),
          ]);
          await drain();
          editarSinRed(e, made.localStore, 'n1');
        },
      });
      const desde = mockDocSets.length;
      const {e2, local} = await procesoSiguiente(
        uid,
        made.localStore,
        material,
      );
      expect({
        nube: await nube(uid, ['n1']),
        local: local.get('n1')?.value ?? null,
        subidas: subidasDesde(uid, desde),
        // Las marcas de R9-663 no llegaron al disco (la cola sin leer): la
        // copia del otro, re-bajada, se pregunta (R9-738, un conflicto falso,
        // no uno perdido).
        conflictos: e2
          .__getConflictsForTests()
          .map(c => [c.localVersion.value, c.remoteVersion.value]),
      }).toEqual({
        // Sin la caída en la rama del conflicto: la nube «vieja», n1 subida.
        nube: {n1: 'del otro'},
        local: 'editada',
        subidas: [],
        conflictos: [['editada', 'del otro']],
      });
      e2.stop();
    });

    it('la cola leída tarde en la sesión: el cursor del disco espera al lote siguiente que lo mueve', async () => {
      plazosFalsos();
      const uid = 'uid-s199-tarde';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'en cola', T + MIN]]);
      // Falla la 1.ª; la relectura del arranque tarda; las demás fallan.
      const lect = lecturasDeCola({fallar: [1], retener: [2], resto: 'fallar'});
      const e = new SyncEngine();
      e.register(made.adapter);
      void e.start(uid);
      await drain();
      await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
      await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
      await drain();
      await drain();
      fireRemote(uid, [copia('doc-b', 'b', T + HORA)]);
      await drain();
      const sinLeer = await cursor(uid);
      await lect.soltar();
      await drain();
      await drain();
      const leida = await cursor(uid);
      fireRemote(uid, [copia('doc-c', 'c', T + 2 * HORA)]);
      await drain();
      expect({sinLeer, leida, despues: await cursor(uid)}).toEqual({
        sinLeer: String(T),
        leida: String(T),
        despues: String(T + 2 * HORA),
      });
      e.stop();
    });

    /** El proceso siguiente con la cola también sin leer al re-bajar las
     *  copias: la 1.ª lectura falla, y la cola se lee después (`lecturas`),
     *  con `antes` corrido antes de soltar la lectura retenida. */
    async function procesoSiguienteTarde(
      uid: string,
      localStore: Map<string, SyncEntity<TestEntity>>,
      lecturas: Lecturas,
      antes?: (e: SyncEngine) => void,
    ) {
      plazosFalsos();
      const lect = lecturasDeCola(lecturas);
      const nuevo = makeAdapter(material);
      for (const [k, v] of localStore) nuevo.localStore.set(k, v);
      const e2 = new SyncEngine();
      e2.register(nuevo.adapter);
      void e2.start(uid);
      await drain();
      await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
      await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
      await drain();
      await drain();
      const sinLeer = e2.__getQueueForTests().length;
      antes?.(e2);
      await drain();
      if (lecturas.retener?.length) await lect.soltar();
      await drain();
      await drain();
      await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
      await drain();
      await e2.__flushForTests();
      await drain();
      await drain();
      getItemMock.mockImplementation(realGet);
      jest.useRealTimers();
      return {e2, local: nuevo.localStore, sinLeer};
    }
    /** La relectura del arranque tarda hasta después de re-bajar las copias. */
    const TARDE: Lecturas = {fallar: [1], retener: [2], resto: 'fallar'};
    /** Fallan la 1.ª y la 2.ª; la 3.ª, que pide una edición de otro doc, lee. */
    const TERCERA: Lecturas = {fallar: [1, 2], resto: 'leer'};
    const editarOtro = (e: SyncEngine) =>
      e.queueWrite('test', 'z', {value: 'z', updatedAt: Date.now()});

    it.each([
      ['C1, y el siguiente lee tarde', 'c1t', COLGADA, TARDE],
      ['C3, y el siguiente lee tarde', 'c3t', FALLAN, TARDE],
      ['C1, y el siguiente lee a la 3.ª', 'c13', COLGADA, TERCERA],
      ['C3, y el siguiente lee a la 3.ª', 'c33', FALLAN, TERCERA],
    ])(
      '%s: la copia del otro re-bajada con la cola sin leer saca la entrada vieja del disco al leerla',
      async (_t, tag, lecturas, siguiente) => {
        const uid = `uid-s199-a-${tag}`;
        const T = Date.now() - 3 * HORA;
        const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
        await procesoQueMuere({
          uid,
          adapter: made.adapter,
          lecturas,
          op: () =>
            fireRemote(uid, [
              copia('n1', 'del otro', T + 5 * MIN),
              copia('doc-b', 'b', T + HORA),
            ]),
        });
        const desde = mockDocSets.length;
        const {e2, local, sinLeer} = await procesoSiguienteTarde(
          uid,
          made.localStore,
          siguiente,
          siguiente === TERCERA ? editarOtro : undefined,
        );
        expect({
          sinLeer,
          nube: await nube(uid, ['n1', 'doc-b']),
          local: local.get('n1')?.value ?? null,
          subidas: subidasDesde(uid, desde).filter(id => id !== 'z'),
          conflictos: e2.__getConflictsForTests().length,
          disco: await realGet(QUEUE),
        }).toEqual({
          sinLeer: 0,
          // Sin el arreglo: la nube «vieja», n1 subida, sin conflicto.
          nube: {n1: 'del otro', 'doc-b': 'b'},
          local: 'del otro',
          subidas: [],
          conflictos: 0,
          disco: '[]',
        });
        e2.stop();
      },
    );

    it.each([
      [
        'empate de relojes (sin la cola, la copia del otro no se ve propia: conflicto, como antes)',
        'empate',
        5 * MIN,
        5 * MIN,
        [['mía', 'del otro']],
      ],
      [
        'la copia del otro más vieja que la edición',
        'vieja',
        10 * MIN,
        5 * MIN,
        [],
      ],
      [
        'la copia del otro más nueva, dentro de 30 s (conflicto)',
        'conflicto',
        5 * MIN,
        5 * MIN + 10 * 1000,
        [['mía', 'del otro']],
      ],
    ])(
      'la cola leída tarde no saca una edición propia sin subir: %s',
      async (_t, tag, mia, delOtro, conflictos) => {
        const uid = `uid-s199-a-${tag}`;
        const T = Date.now() - 3 * HORA;
        const made = await sembrar(uid, T, [['n1', 'mía', T + mia]]);
        fireRemote(uid, [copia('n1', 'del otro', T + delOtro)]);
        const desde = mockDocSets.length;
        const {e2, local} = await procesoSiguienteTarde(
          uid,
          made.localStore,
          TARDE,
        );
        expect({
          subidas: subidasDesde(uid, desde),
          local: local.get('n1')?.value ?? null,
          conflictos: e2
            .__getConflictsForTests()
            .map(c => [c.localVersion.value, c.remoteVersion.value]),
        }).toEqual({subidas: ['n1'], local: 'mía', conflictos});
        e2.stop();
      },
    );

    it('la cola leída tarde no saca la entrada de otra cuenta del mismo doc', async () => {
      const uid = 'uid-s199-a-cuenta';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
      const ajena = entrada('uid-s199-a-otra', 'n1', 'ajena', T + MIN);
      await AsyncStorage.setItem(
        QUEUE,
        JSON.stringify([...JSON.parse((await realGet(QUEUE))!), ajena]),
      );
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: () =>
          fireRemote(uid, [
            copia('n1', 'del otro', T + 5 * MIN),
            copia('doc-b', 'b', T + HORA),
          ]),
      });
      const {e2} = await procesoSiguienteTarde(uid, made.localStore, TARDE);
      expect({
        nube: await nube(uid, ['n1']),
        disco: JSON.parse((await realGet(QUEUE))!),
      }).toEqual({nube: {n1: 'del otro'}, disco: [ajena]});
      e2.stop();
    });

    const retenidos = (uid: string) =>
      realGet(unsettledStorageKey('test', uid)) as Promise<string | null>;

    it.each([
      ['C1', 'c1', COLGADA, false],
      ['C3', 'c3', FALLAN, false],
      ['C1, y el siguiente lee tarde', 'c1t', COLGADA, true],
    ])(
      '%s: un retenido bajo el cursor que se aplica y se suelta en la sesión que muere sigue en la lista del disco, y la entrada vieja no sube',
      async (_t, tag, lecturas, tarde) => {
        const uid = `uid-s199-b-${tag}`;
        const T = Date.now() - 3 * HORA;
        const made = await sembrar(uid, T, [['n1', 'vieja', T - 2 * HORA]]);
        // Retenido antes en T - 1 h, con la copia del otro ya en la nube.
        await AsyncStorage.setItem(
          unsettledStorageKey('test', uid),
          JSON.stringify({n1: T - HORA}),
        );
        fireRemote(uid, [copia('n1', 'del otro', T - HORA)]);
        await procesoQueMuere({
          uid,
          adapter: made.adapter,
          lecturas,
          op: () => fireRemote(uid, [copia('doc-b', 'b', T + HORA)]),
        });
        const antes = {
          retenidos: await retenidos(uid),
          local: made.localStore.get('n1')?.value ?? null,
        };
        const desde = mockDocSets.length;
        const {e2, local} = tarde
          ? await procesoSiguienteTarde(uid, made.localStore, TARDE)
          : await procesoSiguiente(uid, made.localStore, material);
        expect({
          antes,
          nube: await nube(uid, ['n1']),
          local: local.get('n1')?.value ?? null,
          subidas: subidasDesde(uid, desde),
          disco: await realGet(QUEUE),
          retenidos: await retenidos(uid),
        }).toEqual({
          // Sin el arreglo: la lista borrada del disco, y la nube «vieja».
          antes: {
            retenidos: JSON.stringify({n1: T - HORA}),
            local: 'del otro',
          },
          nube: {n1: 'del otro'},
          local: 'del otro',
          subidas: [],
          disco: '[]',
          // Con la cola leída, el doc re-bajado se suelta, y la lista se
          // escribe. Re-bajado con la cola todavía sin leer, se suelta en
          // memoria y sigue en el disco hasta la próxima escritura de la lista
          // (lo que se paga: el arranque siguiente lo vuelve a leer).
          retenidos: tarde ? JSON.stringify({n1: T - HORA}) : null,
        });
        e2.stop();
      },
    );

    it('un conflicto retenido bajo el cursor que se resuelve («la del otro») con la cola sin leer sigue en la lista del disco, y la edición vieja no sube tras morir', async () => {
      const uid = 'uid-s199-b-conflicto';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'mía', T - HORA - MIN]]);
      // Un conflicto retenido de un proceso anterior (R9-160), en T - 1 h.
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({n1: T - HORA}),
      );
      await AsyncStorage.setItem(
        `@sync_conflicted_test:${uid}`,
        JSON.stringify(['n1']),
      );
      fireRemote(uid, [copia('n1', 'del otro', T - HORA)]);
      let visto = 0;
      await procesoQueMuere({
        uid,
        adapter: made.adapter,
        lecturas: COLGADA,
        op: async e => {
          const cs = e.__getConflictsForTests();
          visto = cs.length;
          await e.resolveConflict(cs[0].id, 'keepTheirs');
          await drain();
          fireRemote(uid, [copia('doc-b', 'b', T + HORA)]);
        },
      });
      expect(visto).toBe(1);
      const antes = {
        retenidos: await retenidos(uid),
        local: made.localStore.get('n1')?.value ?? null,
      };
      const desde = mockDocSets.length;
      const {e2, local} = await procesoSiguiente(
        uid,
        made.localStore,
        material,
      );
      expect({
        antes,
        nube: await nube(uid, ['n1']),
        local: local.get('n1')?.value ?? null,
        subidas: subidasDesde(uid, desde),
        conflictos: e2.__getConflictsForTests().length,
      }).toEqual({
        // Sin el arreglo: la lista borrada, y la nube «mía» (elegida «la del
        // otro»).
        antes: {
          retenidos: JSON.stringify({n1: T - HORA}),
          local: 'del otro',
        },
        nube: {n1: 'del otro'},
        local: 'del otro',
        subidas: [],
        conflictos: 0,
      });
      e2.stop();
    });

    it('la cola leída tarde en la sesión: el retenido soltado sale de la lista del disco con la próxima escritura de la lista', async () => {
      plazosFalsos();
      const uid = 'uid-s199-b-alcanza';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'vieja', T - 2 * HORA]]);
      made.localStore.set('n5', {value: 'mía', updatedAt: Date.now()} as never);
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({n1: T - HORA}),
      );
      fireRemote(uid, [copia('n1', 'del otro', T - HORA)]);
      const lect = lecturasDeCola(TARDE);
      const e = new SyncEngine();
      e.register(made.adapter);
      void e.start(uid);
      await drain();
      await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
      await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
      await drain();
      await drain();
      const sinLeer = await retenidos(uid);
      await lect.soltar();
      await drain();
      await drain();
      const leida = await retenidos(uid);
      // Un conflicto (dentro de 30 s, distinto) retiene otro doc: la lista
      // se escribe con la cola leída.
      fireRemote(uid, [copia('n5', 'del otro', Date.now())]);
      await drain();
      await drain();
      const despues = JSON.parse((await retenidos(uid)) ?? '{}');
      expect({
        sinLeer,
        leida,
        despues: Object.keys(despues),
        local: made.localStore.get('n1')?.value ?? null,
      }).toEqual({
        sinLeer: JSON.stringify({n1: T - HORA}),
        leida: JSON.stringify({n1: T - HORA}),
        despues: ['n5'],
        local: 'del otro',
      });
      e.stop();
    });

    it('el retenido soltado con la cola sin leer en una sesión que se detiene no pasa a la lista de la cuenta siguiente', async () => {
      plazosFalsos();
      const uid = 'uid-s199-b-stop';
      const otra = 'uid-s199-b-stop-otra';
      const T = Date.now() - 3 * HORA;
      const made = await sembrar(uid, T, [['n1', 'vieja', T - 2 * HORA]]);
      await AsyncStorage.setItem(
        unsettledStorageKey('test', uid),
        JSON.stringify({n1: T - HORA}),
      );
      fireRemote(uid, [copia('n1', 'del otro', T - HORA)]);
      await AsyncStorage.setItem(`@sync_first_push_done:${otra}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', otra), String(T));
      mockMakeCollection(`users/${otra}/test`);
      // La cola sin leer en las dos sesiones (es del proceso, no de la cuenta).
      lecturasDeCola(COLGADA);
      const e = new SyncEngine();
      e.register(made.adapter);
      const arrancar = async (u: string) => {
        void e.start(u);
        await drain();
        await jest.advanceTimersByTimeAsync(START_READ_TIMEOUT_MS);
        await jest.advanceTimersByTimeAsync(START_RETRY_BASE_DELAY_MS);
        await drain();
        await drain();
      };
      await arrancar(uid);
      const enLaPrimera = {
        local: made.localStore.get('n1')?.value ?? null,
        retenidos: await retenidos(uid),
      };
      e.stop();
      made.localStore.set('n5', {value: 'mía', updatedAt: Date.now()} as never);
      await arrancar(otra);
      // Un conflicto (dentro de 30 s, distinto) retiene un doc de la otra
      // cuenta: su lista se escribe con la cola todavía sin leer.
      fireRemote(otra, [copia('n5', 'del otro', Date.now())]);
      await drain();
      await drain();
      expect({
        enLaPrimera,
        conflictos: e.__getConflictsForTests().length,
        otra: Object.keys(JSON.parse((await retenidos(otra)) ?? '{}')),
      }).toEqual({
        enLaPrimera: {
          local: 'del otro',
          retenidos: JSON.stringify({n1: T - HORA}),
        },
        conflictos: 1,
        // Sin la limpieza en stop(): ['n1', 'n5'], n1 de la cuenta anterior.
        otra: ['n5'],
      });
      e.stop();
    });

    it.each([
      [
        'la copia más vieja que la local primero, la igual después',
        'vieja-igual',
        'intermedia',
        'del otro',
      ],
      [
        'la igual primero, la más vieja que la local después',
        'igual-vieja',
        'del otro',
        'intermedia',
      ],
    ])(
      'dos caídas del mismo doc con la cola sin leer: el piso es la más alta (%s)',
      async (_t, tag, primera, segunda) => {
        const uid = `uid-s199-a-pisos-${tag}`;
        const T = Date.now() - 3 * HORA;
        // La entrada vieja en disco, y la copia del otro ya aplicada en local
        // (un proceso anterior murió con la cola sin leer).
        const made = await sembrar(uid, T, [['n1', 'vieja', T + MIN]]);
        made.localStore.set('n1', {
          value: 'del otro',
          updatedAt: T + 5 * MIN,
        } as never);
        // Igual a la local: piso T + 5 min. Más vieja (sobre el cursor y bajo
        // la entrada): LWW se queda con la local, piso T + 30 s.
        const copias: Record<string, number> = {
          'del otro': T + 5 * MIN,
          intermedia: T + 30 * 1000,
        };
        fireRemote(uid, [copia('n1', primera, copias[primera])]);
        const desde = mockDocSets.length;
        const {e2, local} = await procesoSiguienteTarde(
          uid,
          made.localStore,
          TARDE,
          () => fireRemote(uid, [copia('n1', segunda, copias[segunda])]),
        );
        expect({
          nube: await nube(uid, ['n1']),
          local: local.get('n1')?.value ?? null,
          subidas: subidasDesde(uid, desde),
          conflictos: e2.__getConflictsForTests().length,
          disco: await realGet(QUEUE),
        }).toEqual({
          // Con el piso más bajo (T + 30 s), la entrada (T + 1 min) se une y
          // sube: la nube «vieja».
          nube: {n1: segunda},
          local: 'del otro',
          subidas: [],
          conflictos: 0,
          disco: '[]',
        });
        e2.stop();
      },
    );
  });
});
