/**
 * R9-126 (S230) — the cloud DENIES a write because it is older than its copy.
 *
 * The rules about to be published apply LWW on the server: a `create` or an
 * `update` whose `updatedAt` is LOWER than the cloud doc's is denied with
 * `permission-denied` (`>=` passes). These rows pin what the engine does with
 * that answer, with the error in its REAL shape (`code:
 * 'firestore/permission-denied'`, as RNFirebase rejects) and, as a control,
 * with the bare `Error('permission-denied')` the neighbouring tests reject
 * with, which has to go on exactly as before (R9-33).
 *
 * Harness copied from `s158-r9-126-bulk-espera.test.ts` through the probe of
 * lane F2 (S230), with three changes in the mock's `set()` (see `mockRuleLww`,
 * `mockRevertFirst`, `mockDenyOther`):
 *  - the write reaches the server when its gate lets it go (not when it is
 *    issued), and the rule is evaluated there against the cloud's copy;
 *  - the rejection can deliver its take-back BEFORE the promise rejects (the
 *    order is not measured on Android: every row that depends on it runs in
 *    both);
 *  - a denial for another reason (the cloud holds nothing newer).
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

/** S230 — the server applies LWW in its rules (see the header). On in every
 *  row; reset in beforeEach. */
let mockRuleLww = true;
/** S230 — when true, a rejected `set()` delivers its take-back and lets the
 *  engine handle it BEFORE the promise rejects. Reset in beforeEach. */
let mockRevertFirst = false;
/** S230 — when it returns true for a (path, id), that `set()` is denied for a
 *  reason other than the clock. Reset in beforeEach. */
let mockDenyOther: ((path: string, id: string) => boolean) | null = null;
/** S230 — like `mockDenyOther`, with the bare `Error('permission-denied')`
 *  (no `code`) the neighbouring tests reject with. Reset in beforeEach. */
let mockDenyBare: ((path: string, id: string) => boolean) | null = null;
/** S230 — every `set()` issued, and how the server answered it. */
const mockSetAttempts: Array<{
  path: string;
  id: string;
  updatedAt: number;
  result: string;
}> = [];
/** S230 — the error RNFirebase rejects a denied write with. */
function mockDenied(): Error {
  const err = new Error(
    '[firestore/permission-denied] The caller does not have permission to execute the specified operation.',
  );
  (err as Error & {code?: string}).code = 'firestore/permission-denied';
  return err;
}

/** S230 (carril E2) — el freno del arnes. Un bucle del motor (leer o subir
 *  el mismo doc sin fin) corre solo en microtareas: no deja turno ni al reloj
 *  de jest ni a la fila, y el worker moria sin llegar a ninguna asercion.
 *  Pasados `MOCK_TOPE` `get()` o `set()` del mismo doc en una fila, el
 *  siguiente espera a `mockFreno`: el bucle se para, la fila sigue y cae por
 *  lo que afirma. Ninguna fila llega a ese numero (la que mas, 9 lecturas y
 *  9 subidas de un doc). `afterEach` para los motores y despues lo suelta
 *  (una lectura lleva un plazo, y su reloj seguiria vivo). */
const MOCK_TOPE = 60;
let mockFreno: Promise<void> = Promise.resolve();
let mockSoltarFreno: () => void = () => undefined;
const mockVueltas = new Map<string, number>();
function mockFrenar(clave: string): Promise<void> | undefined {
  const n = (mockVueltas.get(clave) ?? 0) + 1;
  mockVueltas.set(clave, n);
  return n > MOCK_TOPE ? mockFreno : undefined;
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
            return {write, inFlight, echoed};
          };
          // R9-177 — behind a read still waiting on the server, if any.
          const {write, inFlight, echoed} =
            mockExecutorTurns > 0
              ? await mockOnExecutor(async () => issue())
              : issue();
          const answered = () => {
            inFlight.splice(inFlight.indexOf(write), 1);
            if (inFlight.length === 0) ownInFlight.delete(id);
          };
          const ts = (d: unknown): number => {
            const v = (d as {updatedAt?: unknown} | undefined)?.updatedAt;
            return typeof v === 'number' ? v : 0;
          };
          const attempt = {path, id, updatedAt: ts(write.data), result: ''};
          mockSetAttempts.push(attempt);
          try {
            const gate = mockSetGate?.(path, id);
            if (gate) await gate;
            const freno = mockFrenar(`set ${path}/${id}`);
            if (freno) await freno;
            // The echo lands before the ack even when nothing holds the push:
            // on the SDK the ack is a round trip away.
            if (echoed) await new Promise(resolve => setImmediate(resolve));
            // R9-33 — lets a test make every push fail, which is the only way
            // to exercise the retry/backoff/give-up path at all.
            if (mockSetShouldFail) {
              attempt.result = 'negada-otra';
              throw new Error('permission-denied');
            }
            // S230 — a denial for another reason (size cap, a collection the
            // rules do not list, the token), with the SDK's code.
            if (mockDenyBare?.(path, id)) {
              attempt.result = 'negada-otra';
              throw new Error('permission-denied');
            }
            if (mockDenyOther?.(path, id)) {
              attempt.result = 'negada-otra';
              throw mockDenied();
            }
            // S230 — the write reaches the server NOW (it was in flight until
            // its gate let it go). The rule: an `update` whose `updatedAt` is
            // lower than the cloud's is denied; `>=` passes; a `create` passes.
            const cloud = serverDocs.get(id) as
              Record<string, unknown> | undefined;
            if (
              mockRuleLww &&
              cloud !== undefined &&
              ts(write.data) < ts(cloud)
            ) {
              attempt.result = 'negada-vieja';
              throw mockDenied();
            }
            attempt.result = 'ok';
            serverDocs.set(
              id,
              write.merge ? {...(cloud ?? {}), ...write.data} : write.data,
            );
          } catch (err) {
            // Rejected: the server never applied it, and the SDK drops it from
            // its view. The listener sees the doc go back to the cloud's copy:
            // `modified`, `added` if the write had dropped it below the floor,
            // or `removed` if the cloud never had it.
            answered();
            if (mockRevertFirst) {
              // S230 — the take-back crosses the bridge BEFORE the rejection
              // (not measured on RNFirebase: both orders are probed), and the
              // engine handles it whole before the promise rejects.
              const cb = snapshotCb;
              const change = cb ? viewChange(id) : null;
              if (cb && change) deliver([change], 'revert');
              for (let i = 0; i < 12; i++) {
                await new Promise(resolve => setImmediate(resolve));
              }
            } else {
              // The rejection reaches the caller first.
              raiseOwn(id, 'revert');
            }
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
            const freno = mockFrenar(`get ${path}/${id}`);
            if (freno) await freno;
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
  // S230 — the cloud's copy of a doc, without a read; and a listener that
  // died: its error reaches the engine and it delivers nothing more.
  (coll as MockCollRef & {__cloud: (id: string) => unknown}).__cloud = (
    id: string,
  ) => serverDocs.get(id);
  (coll as MockCollRef & {__kill: (err: Error) => void}).__kill = (
    err: Error,
  ) => {
    snapshotCb = null;
    errorCb?.(err);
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
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {nextUpdatedAt} from '../src/lib/sync/timeUtils';
import {setSyncEngine} from '../src/lib/sync/instance';
import {nextUserStamp} from '../src/lib/sync/userStamp';
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

/** S230 (carril E2) — los motores que arrancaron en la fila: `afterEach`
 *  los para antes de soltar el freno (ver `mockFrenar`). */
const mockMotores = new Set<SyncEngine>();
const mockStartReal = SyncEngine.prototype.start;
jest.spyOn(SyncEngine.prototype, 'start').mockImplementation(function (
  this: SyncEngine,
  uid: string,
) {
  mockMotores.add(this);
  return mockStartReal.call(this, uid);
});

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
  mockVueltas.clear();
  mockFreno = new Promise<void>(res => (mockSoltarFreno = res));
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
  mockRuleLww = true;
  mockRevertFirst = false;
  mockDenyOther = null;
  mockDenyBare = null;
  mockSetAttempts.length = 0;
  adelanto = 0;
  __resetFirestoreCacheForTests();
  __resetNetInfoCacheForTests();
  mockFirestoreFn.mockClear();
  loggerErrorSpy.mockClear();
  loggerWarnSpy.mockClear();
});

afterEach(async () => {
  for (const motor of mockMotores) motor.stop();
  mockMotores.clear();
  mockSoltarFreno();
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
});

// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const PATH = (uid: string) => `users/${uid}/test`;
type Data = Record<string, unknown>;
type Fixture = ReturnType<typeof makeAdapter>;
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
  __kill: (err: Error) => void;
};

const coll = (uid: string): Coll => {
  mockFirestoreFn().collection(PATH(uid));
  return mockCollections.get(PATH(uid)) as Coll;
};

async function settle(n = 10): Promise<void> {
  for (let i = 0; i < n; i++) await flush();
}

/** Una copia viva, con los campos que `writeEntity` sube. */
const copia = (value: string, updatedAt: number): Data => ({
  value,
  updatedAt,
  deleted: false,
  deletedAt: null,
});
const lapida = (value: string, updatedAt: number): Data => ({
  value,
  updatedAt,
  deleted: true,
  deletedAt: updatedAt,
});

/** El otro telefono escribe en la nube. */
function otro(uid: string, id: string, data: Data): void {
  coll(uid).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

/** Un telefono con la coleccion sincronizada hasta `cursor`. */
async function telefono(uid: string, cursor: number, fixture?: Fixture) {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
  const f = fixture ?? makeAdapter({getMaterialFields: () => ['value']});
  const engine = new SyncEngine();
  engine.register(f.adapter);
  await engine.start(uid);
  await settle();
  return {engine, ...f};
}

/** El proximo `set()` de `id` queda EN VUELO hasta `soltar()`. */
function enVuelo(id: string): {soltar: () => void} {
  let soltar!: () => void;
  const gate = new Promise<void>(r => (soltar = r));
  let used = false;
  mockSetGate = (_path, docId) => {
    if (docId !== id || used) return undefined;
    used = true;
    return gate;
  };
  return {soltar};
}

function editar(
  engine: SyncEngine,
  f: Pick<Fixture, 'localStore'>,
  id: string,
  data: Data,
): void {
  f.localStore.set(id, data as unknown as SyncEntity<TestEntity>);
  engine.queueWrite('test', id, data);
}

/** Borra `id` aqui: la lapida lleva el reloj `at`. */
function borrar(
  engine: SyncEngine,
  f: Pick<Fixture, 'localStore'>,
  id: string,
  at: number,
): void {
  const last = f.localStore.get(id);
  f.localStore.delete(id);
  const spy = jest.spyOn(Date, 'now').mockReturnValue(at);
  try {
    engine.queueDelete('test', id, last);
  } finally {
    spy.mockRestore();
  }
}

const ver = (d: unknown): string | null => {
  const o = d as Data | undefined | null;
  if (!o) return null;
  return o.deleted === true ? `LAPIDA(${String(o.value)})` : String(o.value);
};

/** La foto de una fila. Los relojes, en segundos desde `T`. */
function foto(
  engine: SyncEngine,
  f: Fixture,
  uid: string,
  id: string,
  T: number,
) {
  const s = (n: unknown) =>
    typeof n === 'number' ? Math.round((n - T) / 1000) : null;
  const st = engine.getState();
  return {
    local: ver(f.localStore.get(id)),
    nube: ver(coll(uid).__cloud(id)),
    cola: engine.__getQueueForTests().map(q => ({
      id: q.id,
      de: q.uid === uid ? 'yo' : q.uid,
      v: ver(q.data),
      t: s((q.data as Data).updatedAt),
      attempts: q.attempts,
      espera: q.lastAttemptAt !== undefined,
      ...(q.over !== undefined ? {over: s(q.over)} : {}),
    })),
    conflictos: engine
      .__getConflictsForTests()
      .map(
        c =>
          `${c.docId}: mio=${ver(c.localVersion)} suyo=${ver(c.remoteVersion)}`,
      ),
    droppedWrites: st.droppedWrites,
    pendingWrites: st.pendingWrites,
    lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
    sets: mockSetAttempts
      .filter(a => a.path === PATH(uid))
      .map(a => `${a.id}@${s(a.updatedAt)}:${a.result || 'en-vuelo'}`),
    entregas: mockDelivered
      .filter(d => d.id === id)
      .map(d => `${d.type}/${d.via}`),
    aplicados: f.remoteUpsertCalls.map(c => ver(c.data)),
    borrados: f.remoteDeleteCalls.length,
    // Las lecturas puntuales del doc (`get()`): cada una se factura.
    lecturas: coll(uid).doc(id).get.mock.calls.length,
  };
}

/** Deja pasar `veces` esperas (cada una, 1 h: mas que el tope de 30 min) y
 *  pide un flush en cada una. */
let adelanto = 0;
async function reintentar(engine: SyncEngine, veces: number): Promise<void> {
  const real = Date.now();
  const spy = jest.spyOn(Date, 'now');
  try {
    for (let i = 1; i <= veces; i++) {
      adelanto += HOUR;
      spy.mockReturnValue(real + adelanto);
      await engine.__flushForTests();
      await settle();
    }
  } finally {
    spy.mockRestore();
  }
}

/** Los `set()` de la cuenta, por resultado. */
function sets(uid: string) {
  const mios = mockSetAttempts.filter(a => a.path === PATH(uid));
  const n = (r: string) => mios.filter(a => a.result === r).length;
  return {
    ok: n('ok'),
    vieja: n('negada-vieja'),
    otra: n('negada-otra'),
  };
}

/** W editada aqui y EN VUELO; el otro escribe N; el servidor responde a W.
 *  `dN`: segundos de N despues de W (W lleva T + 60 s). */
async function wEnVueloYN(opts: {
  uid: string;
  dN: number;
  valorN?: string;
  primeroTakeBack?: boolean;
}) {
  const T = Date.now() - 5 * MIN;
  const tel = await telefono(opts.uid, T);
  const g = enVuelo('doc');
  editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
  await settle();
  otro(opts.uid, 'doc', copia(opts.valorN ?? 'N', T + 60_000 + opts.dN * 1000));
  await settle();
  mockRevertFirst = opts.primeroTakeBack === true;
  g.soltar();
  await settle(30);
  return {...tel, T, uid: opts.uid};
}

const ORDENES = [
  ['el rechazo antes que el take-back', false],
  ['el take-back antes que el rechazo', true],
] as const;

describe('R9-126 (S230) — negada por vieja: lo que ya convergia (caracterizacion)', () => {
  it('a: W en vuelo, N del otro FUERA de la ventana, el rechazo primero: LWW toma N y la entrada sale (opcion C), sin aviso', async () => {
    const r = await wEnVueloYN({uid: 'u-a1', dN: 60});
    const esperado = {
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      aplicados: ['N'],
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it.each(ORDENES)(
    'c: N con el MISMO contenido que W, dentro de la ventana (%s): sin conflicto, N entra y la entrada sale',
    async (_orden, primeroTakeBack) => {
      const r = await wEnVueloYN({
        uid: `u-c-${primeroTakeBack}`,
        dN: 10,
        valorN: 'W',
        primeroTakeBack,
      });
      await reintentar(r.engine, 2);
      const f = foto(r.engine, r, r.uid, 'doc', r.T);
      expect(f).toMatchObject({
        local: 'W',
        nube: 'W',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      // La copia local es la del otro (su reloj), no la mia.
      expect(r.localStore.get('doc')?.updatedAt).toBe(r.T + 70_000);
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
      r.engine.stop();
    },
  );

  it('d1: W bajo el piso y N sobre el piso: el eco es un `removed` y el take-back un `added`; N entra y la entrada sale', async () => {
    const uid = 'u-d1';
    const T = Date.now() - 5 * MIN;
    otro(uid, 'doc', copia('C0', T - MIN));
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    f0.localStore.set(
      'doc',
      copia('C0', T - MIN) as unknown as SyncEntity<TestEntity>,
    );
    const tel = await telefono(uid, T, f0);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
    await settle();
    otro(uid, 'doc', copia('N', T + 60_000));
    await settle();
    g.soltar();
    await settle(30);
    await reintentar(tel.engine, 2);
    const f = foto(tel.engine, tel, uid, 'doc', T);
    expect(f).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(f.entregas).toEqual(
      expect.arrayContaining(['removed/echo', 'added/revert']),
    );
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('g: la negacion vuelve despues de un `stop()` con OTRA cuenta dentro: no toca la entrada ni el estado de esa cuenta; al volver la suya, N entra y la entrada sale', async () => {
    const uid = 'u-g';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    tel.engine.stop();
    await settle();
    await AsyncStorage.setItem('@sync_first_push_done:u-g-otra', '2');
    await tel.engine.start('u-g-otra');
    await settle();
    g.soltar();
    await settle(30);
    // Con la otra cuenta dentro: la entrada, intacta (ni intento ni espera),
    // y nada de esto en SU estado.
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [{id: 'doc', de: 'yo', v: 'W', attempts: 0, espera: false}],
      droppedWrites: 0,
      pendingWrites: 0,
      lastError: null,
    });
    tel.engine.stop();
    await settle();
    await tel.engine.start(uid);
    await settle(30);
    await reintentar(tel.engine, 2);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    // La entrada no volvio a subir: la copia de N llego antes (R9-126 (1)).
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('h3: una EDICION negada porque la nube tiene una lapida mas nueva (a 10 s): el borrado entra y la entrada sale', async () => {
    const uid = 'u-h3';
    const T = Date.now() - 5 * MIN;
    otro(uid, 'doc', copia('C0', T - MIN));
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    f0.localStore.set(
      'doc',
      copia('C0', T - MIN) as unknown as SyncEntity<TestEntity>,
    );
    const tel = await telefono(uid, T, f0);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    otro(uid, 'doc', lapida('C0', T + 70_000));
    await settle();
    g.soltar();
    await settle(30);
    await reintentar(tel.engine, 2);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(C0)',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      borrados: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('reinicio: la escritura que quedo en la cola del SDK se niega y llega SOLO el take-back (sin rechazo): con N fuera de la ventana, N entra y la entrada del motor sale sin subir', async () => {
    const uid = 'u-r1';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    // El proceso muere con W en vuelo: en la cola del motor (disco) y en la
    // del SDK. El que arranca despues no recibe la promesa de ese `set()`.
    tel.engine.stop();
    await settle();
    mockAttachFromCache = true;
    const otra = new SyncEngine();
    otra.register(tel.adapter);
    await otra.start(uid);
    await settle();
    expect(otra.__getQueueForTests().map(q => ver(q.data))).toEqual(['W']);
    g.soltar();
    await settle(30);
    const f = foto(otra, tel, uid, 'doc', T);
    expect(f).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    // Un solo `set()`: el del proceso anterior. El de este no llego a salir.
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    otra.stop();
  });
});

/** Los `lastError` que el estado llego a mostrar desde ahora. */
function erroresDe(engine: SyncEngine): Array<string | null> {
  const vistos: Array<string | null> = [];
  engine.subscribe(st => {
    if (st.lastError !== null) vistos.push(st.lastError);
  });
  return vistos;
}

describe('R9-126 (S230) — negada y YA explicada: la entrada salio de la cola o una re-edicion la reemplazo', () => {
  it('a (el take-back antes que el rechazo): la entrada ya salio por la opcion C; el rechazo no deja `lastError`', async () => {
    const uid = 'u-a2';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const errores = erroresDe(tel.engine);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    mockRevertFirst = true;
    g.soltar();
    await settle(30);
    await reintentar(tel.engine, 2);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(errores).toEqual([]);
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('h2 (R9-203, el take-back antes que el rechazo): la lapida negada ya salio; sin `lastError`', async () => {
    const r = await telefonoConC0('u-h2');
    const errores = erroresDe(r.engine);
    const g = enVuelo('doc');
    borrar(r.engine, r, 'doc', r.T + 60_000);
    await settle();
    otro(r.uid, 'doc', copia('N', r.T + 120_000));
    await settle();
    mockRevertFirst = true;
    g.soltar();
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(errores).toEqual([]);
    r.engine.stop();
  });

  it.each(ORDENES)(
    'f (%s): W2, mas nueva que N, reemplaza a W en vuelo: no hereda ni el intento ni la espera de la negada, y sube en ese mismo flush',
    async (_orden, primeroTakeBack) => {
      const uid = `u-f-${primeroTakeBack}`;
      const T = Date.now() - 5 * MIN;
      const tel = await telefono(uid, T);
      const errores = erroresDe(tel.engine);
      const g = enVuelo('doc');
      editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
      await settle();
      otro(uid, 'doc', copia('N', T + 120_000));
      await settle();
      editar(tel.engine, tel, 'doc', copia('W2', T + 240_000));
      await settle();
      mockRevertFirst = primeroTakeBack;
      g.soltar();
      await settle(30);
      // Sin esperar ningun backoff ni pedir otro flush.
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'W2',
        nube: 'W2',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
        sets: ['doc@60:negada-vieja', 'doc@240:ok'],
      });
      expect(errores).toEqual([]);
      tel.engine.stop();
    },
  );

  it('la misma fila encolada OTRA vez durante el push (otro objeto, el mismo reloj) no es una re-edicion: la negacion cuenta su intento y su espera, y no vuelve a subir en el acto', async () => {
    const r = await telefonoConC0('u-misma');
    mockDenyOther = (_p, id) => id === 'doc';
    const g = enVuelo('doc');
    const W = copia('W', r.T + 60_000);
    editar(r.engine, r, 'doc', W);
    await settle();
    editar(r.engine, r, 'doc', {...W});
    await settle();
    g.soltar();
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      sets: ['doc@60:negada-otra'],
    });
    r.engine.stop();
  });

  it('j (el take-back antes que el rechazo): la primera entrada del lote, negada y ya fuera de la cola, no corta el lote: la segunda sube en ese flush', async () => {
    const uid = 'u-j-tb';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    mockRevertFirst = true;
    g.soltar();
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 0,
      lastError: null,
      sets: ['doc@60:negada-vieja', 'otro-doc@61:ok'],
    });
    expect(ver(coll(uid).__cloud('otro-doc'))).toBe('Z');
    tel.engine.stop();
  });
});

describe('R9-126 (S230) — negada, esperando explicacion: la copia mas nueva del otro la saca de la cola', () => {
  it('b (el rechazo antes que el take-back): N DENTRO de la ventana: queda el conflicto «mio / suyo» y la entrada sale, sin aviso; ningun `set()` mas en ocho esperas', async () => {
    const r = await wEnVueloYN({uid: 'u-b1', dN: 10});
    const esperado = {
      local: 'W',
      nube: 'N',
      cola: [],
      conflictos: ['doc: mio=W suyo=N'],
      droppedWrites: 0,
      pendingWrites: 0,
      lastError: null,
      aplicados: [],
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 8);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it('b + keepMine: lo elegido vuelve a subir, con un reloj nuevo, y la nube lo toma', async () => {
    const r = await wEnVueloYN({uid: 'u-b3', dN: 10});
    await r.engine.resolveConflict('test__doc', 'keepMine');
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'W',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it('b + keepTheirs: N entra aqui y nada sube (la nube ya la tiene)', async () => {
    const r = await wEnVueloYN({uid: 'u-b4', dN: 10});
    await r.engine.resolveConflict('test__doc', 'keepTheirs');
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(r.localStore.get('doc')?.updatedAt).toBe(r.T + 70_000);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it('j (el rechazo antes que el take-back): la explicacion pide un flush, y la segunda entrada del lote sube sin esperar otro', async () => {
    const uid = 'u-j-rz';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    // Dentro de la ventana: la opcion C no corre (hay conflicto), y sin la
    // pieza la entrada seguia en la cola con su espera.
    otro(uid, 'doc', copia('N', T + 70_000));
    await settle();
    g.soltar();
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      conflictos: ['doc: mio=W suyo=N'],
      droppedWrites: 0,
      lastError: null,
      sets: ['doc@60:negada-vieja', 'otro-doc@61:ok'],
    });
    expect(ver(coll(uid).__cloud('otro-doc'))).toBe('Z');
    tel.engine.stop();
  });

  it('j, con el flush que la negacion corto todavia escribiendo la cola cuando llega la explicacion: ese flush vuelve a pedir al terminar, y la segunda entrada sube', async () => {
    const uid = 'u-j-lento';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    otro(uid, 'doc', copia('N', T + 70_000));
    await settle();
    // Desde aqui, la cola tarda en llegar al disco.
    let abrir!: () => void;
    const puerta = new Promise<void>(r => (abrir = r));
    // `multiSet` ya es un `jest.fn` (el mock de AsyncStorage): se le cambia
    // la implementacion y se le devuelve la suya, sin `spyOn`.
    const multiSet = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = multiSet.getMockImplementation() as (
      pairs: unknown,
    ) => Promise<void>;
    multiSet.mockImplementation(async (pairs: unknown) => {
      await puerta;
      return real(pairs);
    });
    try {
      g.soltar();
      await settle(30);
      // CONTROL: la explicacion llego (la entrada salio) con el flush aun
      // en curso, y `otro-doc` no subio todavia.
      expect(tel.engine.__getQueueForTests().map(q => q.id)).toEqual([
        'otro-doc',
      ]);
      expect(coll(uid).__cloud('otro-doc')).toBeUndefined();
      abrir();
      await settle(30);
    } finally {
      multiSet.mockImplementation(real);
    }
    expect(ver(coll(uid).__cloud('otro-doc'))).toBe('Z');
    expect(tel.engine.__getQueueForTests()).toEqual([]);
    tel.engine.stop();
  });

  it('k: negada por la MISMA copia sobre la que se hizo (`over`, el reloj del otro adelantado y la edicion sellada con el de ahora): no cuenta como explicada; sigue por R9-33 y se pierde CON aviso, no en silencio', async () => {
    const uid = 'u-k';
    const T = Date.now();
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('Nfut', T + 9 * MIN));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    // Una edicion con el sello de antes (`Date.now()`): una entrada que quedo
    // en la cola de la version anterior, o un llamador sin `nextUpdatedAt`.
    editar(tel.engine, tel, 'doc', copia('W', Date.now()));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'Nfut',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true, over: 540}],
      droppedWrites: 0,
    });
    await reintentar(tel.engine, 6);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 7}],
      droppedWrites: 0,
    });
    await reintentar(tel.engine, 1);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'Nfut',
      nube: 'Nfut',
      cola: [],
      droppedWrites: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 8, otra: 0});
    tel.engine.stop();
  });
});

describe('R9-126 (S230) — negada con la explicacion ya en pantalla: el conflicto que levanto el take-back', () => {
  it('b (el take-back antes que el rechazo): N DENTRO de la ventana levanto el conflicto con W todavia en cola; al llegar el rechazo la entrada sale en el acto, sin `lastError`, sin lectura y sin aviso', async () => {
    const uid = 'u-b2';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const errores = erroresDe(tel.engine);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    otro(uid, 'doc', copia('N', T + 70_000));
    await settle();
    mockRevertFirst = true;
    g.soltar();
    await settle(30);
    const esperado = {
      local: 'W',
      nube: 'N',
      cola: [],
      conflictos: ['doc: mio=W suyo=N'],
      droppedWrites: 0,
      pendingWrites: 0,
      lastError: null,
      lecturas: 0,
    };
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
    expect(errores).toEqual([]);
    await reintentar(tel.engine, 8);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it.each([
    ['keepMine', 'W', {ok: 1, vieja: 1, otra: 0}],
    ['keepTheirs', 'N', {ok: 0, vieja: 1, otra: 0}],
  ] as const)(
    'b (el take-back antes que el rechazo) + %s: queda %s aqui y en la nube',
    async (eleccion, queda, subidas) => {
      const r = await wEnVueloYN({
        uid: `u-b2-${eleccion}`,
        dN: 10,
        primeroTakeBack: true,
      });
      await r.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: queda,
        nube: queda,
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(sets(r.uid)).toEqual(subidas);
      r.engine.stop();
    },
  );

  it.each(ORDENES)(
    'reinicio con N DENTRO de la ventana: el take-back del `set()` del proceso anterior levanta el conflicto; el push de este proceso se niega (%s) y la entrada sale, sin aviso',
    async (_orden, primeroTakeBack) => {
      const uid = `u-r2-${primeroTakeBack}`;
      const T = Date.now() - 5 * MIN;
      const tel = await telefono(uid, T);
      const g = enVuelo('doc');
      editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
      await settle();
      otro(uid, 'doc', copia('N', T + 70_000));
      await settle();
      tel.engine.stop();
      await settle();
      // El proceso nuevo: su cola espera al servidor (R9-126 (1)).
      mockAttachFromCache = true;
      const otra = new SyncEngine();
      otra.register(tel.adapter);
      await otra.start(uid);
      await settle();
      expect(foto(otra, tel, uid, 'doc', T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 0}],
        conflictos: [],
        sets: ['doc@60:en-vuelo'],
      });
      const errores = erroresDe(otra);
      // El take-back del `set()` anterior es la primera entrega del servidor
      // en este proceso: levanta el conflicto y suelta la cola, y el push de
      // este proceso sale en seguida y se niega.
      mockRevertFirst = primeroTakeBack;
      g.soltar();
      await settle(30);
      await reintentar(otra, 8);
      expect(foto(otra, tel, uid, 'doc', T)).toMatchObject({
        local: 'W',
        nube: 'N',
        cola: [],
        conflictos: ['doc: mio=W suyo=N'],
        droppedWrites: 0,
        lastError: null,
        lecturas: 0,
      });
      expect(errores).toEqual([]);
      // El `set()` del proceso anterior y el de este: ninguno mas.
      expect(sets(uid)).toEqual({ok: 0, vieja: 2, otra: 0});
      otra.stop();
    },
  );
});

/** d2: W y N bajo el piso (W < N < piso), con el listener VIVO: ni el eco
 *  ni el take-back llegan, y nada entrega N. */
async function wYNBajoElPiso(uid: string) {
  const T = Date.now() - 5 * MIN;
  const tel = await telefono(uid, T);
  const g = enVuelo('doc');
  editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
  await settle();
  otro(uid, 'doc', copia('N', T - 10 * MIN));
  await settle();
  g.soltar();
  await settle(30);
  return {...tel, T, uid};
}

describe('R9-126 (S230) — negada y nada la explica: UNA lectura del doc antes del primer reintento', () => {
  it('d2: W y N bajo el piso, el listener no entrega nada: la lectura trae N, que entra por LWW, y la entrada sale sin aviso', async () => {
    const r = await wYNBajoElPiso('u-d2');
    // Tras la negacion: como cualquier push fallido, y todavia sin lectura.
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      entregas: [],
      lecturas: 0,
    });
    await reintentar(r.engine, 1);
    const esperado = {
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      aplicados: ['N'],
      lecturas: 1,
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it('e: el listener murio y no llega ninguna entrega: la lectura trae N', async () => {
    const uid = 'u-e';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    coll(uid).__kill(new Error('unavailable'));
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    g.soltar();
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      lecturas: 0,
    });
    await reintentar(tel.engine, 8);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      aplicados: ['N'],
      lecturas: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('d2 con N DENTRO de la ventana de W: la lectura deja el conflicto «mio / suyo» y la entrada sale', async () => {
    const uid = 'u-d2-ventana';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
    await settle();
    otro(uid, 'doc', copia('N', T - 20 * MIN + 10_000));
    await settle();
    g.soltar();
    await settle(30);
    await reintentar(tel.engine, 8);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      conflictos: ['doc: mio=W suyo=N'],
      droppedWrites: 0,
      lecturas: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    tel.engine.stop();
  });

  it('mientras se lee, el resto del lote sube: la lectura no corta el flush', async () => {
    const r = await wYNBajoElPiso('u-d2-lote');
    r.engine.__setOnlineForTests(false);
    editar(r.engine, r, 'otro-doc', copia('Z', r.T + 61_000));
    await settle();
    r.engine.__setOnlineForTests(true);
    await settle();
    // El flush de la red: `doc` espera su backoff, `otro-doc` sube.
    expect(ver(coll(r.uid).__cloud('otro-doc'))).toBe('Z');
    editar(r.engine, r, 'tercero', copia('Y', r.T + 62_000));
    r.engine.__setOnlineForTests(false);
    await settle();
    r.engine.__setOnlineForTests(true);
    await reintentar(r.engine, 1);
    expect(ver(coll(r.uid).__cloud('tercero'))).toBe('Y');
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      cola: [],
      lecturas: 1,
    });
    r.engine.stop();
  });

  it('la lectura FALLA: nada cambia, y la entrada sigue por R9-33 (ocho negadas y el aviso); no se vuelve a leer', async () => {
    const r = await wYNBajoElPiso('u-d2-falla');
    mockGetShouldFail = true;
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      lecturas: 1,
    });
    mockGetShouldFail = false;
    await reintentar(r.engine, 6);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      droppedWrites: 1,
      lecturas: 1,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 8, otra: 0});
    r.engine.stop();
  });

  it('la lectura no vuelve en su plazo: cuenta como fallida, y la entrada se reintenta', async () => {
    const r = await wYNBajoElPiso('u-d2-plazo');
    r.engine.__setLookupTimeoutForTests(20);
    let abrir!: () => void;
    const puerta = new Promise<void>(res => (abrir = res));
    mockGetGate = (_p, id) => (id === 'doc' ? puerta : undefined);
    // La espera de la entrada ya paso (el reloj, una hora adelante) durante
    // toda la fila: `reintentar` lo devuelve al terminar.
    const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + HOUR);
    try {
      await r.engine.__flushForTests();
      await settle();
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 1}],
        sets: ['doc@-1200:negada-vieja'],
        lecturas: 1,
      });
      await new Promise(res => setTimeout(res, 60));
      // El plazo vencio: la entrada vuelve a estar en turno. Su `set()` sale
      // detras de la lectura, que sigue ocupando el ejecutor (R9-177).
      abrir();
      await settle(30);
    } finally {
      spy.mockRestore();
    }
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      droppedWrites: 0,
      lecturas: 1,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 2, otra: 0});
    r.engine.stop();
  });

  it.each([
    ['i, otra causa', false],
    ['h4 (R9-203), una lapida por otra causa', true],
  ] as const)(
    '%s: la lectura no encuentra nada mas nuevo; UNA sola en las ocho negadas, y despues como antes',
    async (_fila, esLapida) => {
      const r = await telefonoConC0(`u-otra-${esLapida}`);
      mockDenyOther = (_p, id) => id === 'doc';
      if (esLapida) borrar(r.engine, r, 'doc', r.T + 60_000);
      else editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle(30);
      expect(foto(r.engine, r, r.uid, 'doc', r.T).lecturas).toBe(0);
      await reintentar(r.engine, 7);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: esLapida ? 'C0' : 'W',
        nube: 'C0',
        cola: [],
        droppedWrites: 1,
        lecturas: 1,
      });
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 8});
      r.engine.stop();
    },
  );

  it('R9-243: mi respaldo, mas viejo que MI copia de la nube, negado: una copia propia no lo explica; sigue por R9-33 y no pasa a ganar', async () => {
    const r = await telefonoConC0('u-243');
    const W1 = copia('W1 mio', r.T + 60_000);
    editar(r.engine, r, 'doc', W1);
    await settle(30);
    expect(ver(coll(r.uid).__cloud('doc'))).toBe('W1 mio');
    // importBackup: lo local y la cola con el reloj del archivo.
    editar(r.engine, r, 'doc', copia('mi respaldo', r.T - 2 * MIN));
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'mi respaldo',
      nube: 'W1 mio',
      cola: [{id: 'doc', v: 'mi respaldo', attempts: 1, espera: true}],
      droppedWrites: 0,
    });
    await reintentar(r.engine, 6);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'mi respaldo',
      nube: 'W1 mio',
      cola: [{id: 'doc', v: 'mi respaldo', attempts: 7}],
      droppedWrites: 0,
    });
    await reintentar(r.engine, 1);
    const f = foto(r.engine, r, r.uid, 'doc', r.T);
    expect(f).toMatchObject({
      nube: 'W1 mio',
      cola: [],
      conflictos: [],
      droppedWrites: 1,
      lecturas: 1,
    });
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 8, otra: 0});
    // Lo que queda aqui al rendirse, MEDIDO: ver el informe de la S230.
    expect(f.local).toBe('W1 mio');
    r.engine.stop();
  });
});

/** Un telefono con C0 (de antes, sobre el piso) en la nube y aqui. */
async function telefonoConC0(uid: string) {
  const T = Date.now() - 5 * MIN;
  otro(uid, 'doc', copia('C0', T - MIN));
  const f0 = makeAdapter({getMaterialFields: () => ['value']});
  f0.localStore.set(
    'doc',
    copia('C0', T - MIN) as unknown as SyncEntity<TestEntity>,
  );
  const tel = await telefono(uid, T, f0);
  return {...tel, T, uid};
}

describe('R9-126 (S230) — negada por OTRA causa (la nube no tiene nada mas nuevo): como antes (R9-33)', () => {
  it.each([
    ['con las reglas de hoy', false],
    ['con la regla LWW viva', true],
  ] as const)(
    'i (%s): ocho `set()` negados con espera, el aviso al rendirse, y lo local se queda con W',
    async (_reglas, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-i-${lww}`);
      mockDenyOther = (_p, id) => id === 'doc';
      const errores: Array<string | null> = [];
      r.engine.subscribe(st => errores.push(st.lastError));
      editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle(30);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W',
        nube: 'C0',
        cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
        droppedWrites: 0,
      });
      expect(errores.some(e => e?.includes('permission-denied'))).toBe(true);
      await reintentar(r.engine, 6);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 7, espera: true}],
        droppedWrites: 0,
      });
      await reintentar(r.engine, 1);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W',
        nube: 'C0',
        cola: [],
        conflictos: [],
        droppedWrites: 1,
      });
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 8});
      r.engine.stop();
    },
  );
});

describe('R9-203 (S230) — una LAPIDA que la nube niega', () => {
  it('h1: negada porque el otro edito despues (el rechazo primero): el doc vuelve con la copia nueva y la lapida sale de la cola, sin aviso', async () => {
    const r = await telefonoConC0('u-h1');
    const g = enVuelo('doc');
    borrar(r.engine, r, 'doc', r.T + 60_000);
    await settle();
    expect(r.localStore.has('doc')).toBe(false);
    otro(r.uid, 'doc', copia('N', r.T + 120_000));
    await settle();
    g.soltar();
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      aplicados: ['N'],
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    r.engine.stop();
  });

  it('h4: negada por OTRA causa (la copia de la nube es mas vieja): el doc reaparece UNA sola vez, al rendirse, con el aviso', async () => {
    const r = await telefonoConC0('u-h4');
    mockDenyOther = (_p, id) => id === 'doc';
    borrar(r.engine, r, 'doc', r.T + 60_000);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'C0',
      cola: [{id: 'doc', v: 'LAPIDA(C0)', attempts: 1, espera: true}],
      droppedWrites: 0,
      aplicados: [],
    });
    await reintentar(r.engine, 6);
    // Siete rechazos, y cada take-back trae C0: no reaparece mientras la
    // lapida espera (R9-256).
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      cola: [{id: 'doc', v: 'LAPIDA(C0)', attempts: 7, espera: true}],
      droppedWrites: 0,
      aplicados: [],
    });
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'C0',
      nube: 'C0',
      cola: [],
      conflictos: [],
      droppedWrites: 1,
      aplicados: ['C0'],
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 8});
    r.engine.stop();
  });
});

describe('R9-126 (S230) — un error SIN `code` sigue por el camino de antes (R9-33, R9-34)', () => {
  it('ocho rechazos con espera, el lote cortado en cada uno, y el aviso de «cambio perdido» al rendirse', async () => {
    const uid = 'u-sin-code';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    mockDenyBare = (_p, id) => id === 'doc';
    const errores: Array<string | null> = [];
    tel.engine.subscribe(st => errores.push(st.lastError));
    tel.engine.__setOnlineForTests(true);
    await settle(30);
    // El primer rechazo cuenta un intento, deja la espera y corta el lote:
    // `otro-doc` no salio en ese flush.
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      cola: [
        {id: 'doc', attempts: 1, espera: true},
        {id: 'otro-doc', attempts: 0, espera: false},
      ],
      droppedWrites: 0,
      sets: ['doc@60:negada-otra'],
    });
    expect(errores).toContain('permission-denied');
    await reintentar(tel.engine, 6);
    // Cada reintento vuelve a cortar el lote en `doc`: `otro-doc` sigue sin
    // salir mientras `doc` falla.
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      cola: [
        {id: 'doc', attempts: 7, espera: true},
        {id: 'otro-doc', attempts: 0, espera: false},
      ],
      droppedWrites: 0,
    });
    await reintentar(tel.engine, 1);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: null,
      cola: [{id: 'otro-doc', attempts: 0, espera: false}],
      droppedWrites: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 0, otra: 8});
    await reintentar(tel.engine, 1);
    expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 8});
    tel.engine.stop();
  });

  it('una re-edicion durante el push hereda el intento y la espera de la que fallo (R9-34)', async () => {
    const uid = 'u-sin-code-f';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    let rechazar!: (e: Error) => void;
    const puerta = new Promise<void>((_r, j) => (rechazar = j));
    let n = 0;
    mockSetGate = (_p, id) => (id === 'doc' && n++ === 0 ? puerta : undefined);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    editar(tel.engine, tel, 'doc', copia('W2', T + 90_000));
    await settle();
    const errores: Array<string | null> = [];
    tel.engine.subscribe(st => errores.push(st.lastError));
    rechazar(new Error('permission-denied'));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      cola: [{id: 'doc', v: 'W2', attempts: 1, espera: true}],
    });
    expect(errores).toContain('permission-denied');
    expect(mockSetAttempts.filter(a => a.id === 'doc')).toHaveLength(1);
    tel.engine.stop();
  });
});

/** El reloj de un doc, aqui o en la nube. */
const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

/** Un telefono que ya aplico Nfut, la copia del otro con el reloj 10 min
 *  ADELANTADO. `FUT`: ese reloj. */
async function telefonoConNfut(uid: string) {
  const T = Date.now();
  const tel = await telefono(uid, T - 5 * MIN);
  const FUT = T + 10 * MIN;
  otro(uid, 'doc', copia('Nfut', FUT));
  await settle(30);
  expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
  return {...tel, T, FUT, uid};
}

describe('R9-126 (S230) — el sello de la lapida de un borrado hecho ahora', () => {
  it('sobre una copia del otro con el reloj +10 min: la lapida lleva un reloj MAYOR que el de la copia, sube, y el doc no vuelve', async () => {
    const r = await telefonoConNfut('u-s-lap');
    const last = r.localStore.get('doc');
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', last);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    r.engine.stop();
  });

  it.each([
    ['viejo (la copia que tenia la pantalla)', true],
    ['ausente', false],
  ] as const)(
    'con el `lastKnown` %s y la copia del otro aplicada en esta sesion: el reloj base sale de la marca del motor, no del llamador',
    async (_caso, conViejo) => {
      const r = await telefonoConNfut(`u-s-lap-marca-${conViejo}`);
      r.localStore.delete('doc');
      r.engine.queueDelete(
        'test',
        'doc',
        conViejo ? copia('C0', r.T - MIN) : undefined,
      );
      await settle(30);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        cola: [],
        droppedWrites: 0,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect((coll(r.uid).__cloud('doc') as Data).deleted).toBe(true);
      expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      r.engine.stop();
    },
  );

  it.each([
    ['viejo', true],
    ['ausente', false],
  ] as const)(
    'con el `lastKnown` %s y la fila local con el reloj +10 min de un proceso anterior (el motor no tiene marca del doc): el reloj base sale de la intencion (`intend`), que leyo la fila',
    async (_caso, conViejo) => {
      const uid = `u-s-lap-intend-${conViejo}`;
      const T = Date.now();
      const FUT = T + 10 * MIN;
      // La nube y la fila local ya tienen Nfut: nada que aplicar al
      // enganchar (el mismo reloj), y ninguna marca en esta sesion.
      otro(uid, 'doc', copia('Nfut', FUT));
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      f0.localStore.set(
        'doc',
        copia('Nfut', FUT) as unknown as SyncEntity<TestEntity>,
      );
      const tel = await telefono(uid, T - 5 * MIN, f0);
      expect(tel.remoteUpsertCalls).toEqual([]);
      // Como los llamadores: la intencion antes de borrar la fila.
      await tel.engine.intend('test', 'doc', true);
      tel.localStore.delete('doc');
      tel.engine.queueDelete(
        'test',
        'doc',
        conViejo ? copia('C0', T - MIN) : undefined,
      );
      await settle(30);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: null,
        cola: [],
        droppedWrites: 0,
      });
      expect(reloj(coll(uid).__cloud('doc'))).toBe(FUT + 1);
      expect((coll(uid).__cloud('doc') as Data).deleted).toBe(true);
      expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      tel.engine.stop();
    },
  );

  it('con un reinicio en el medio: la lapida espera sin red con su reloj; al volver, la copia +10 min llega otra vez y NO revive el doc; la lapida sube', async () => {
    const r = await telefonoConNfut('u-s-lap-reinicio');
    r.engine.__setOnlineForTests(false);
    const last = r.localStore.get('doc');
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', last);
    await settle();
    expect(
      r.engine.__getQueueForTests().map(q => reloj(q.data) === r.FUT + 1),
    ).toEqual([true]);
    r.engine.stop();
    await settle();
    const otra = new SyncEngine();
    otra.register(r.adapter);
    await otra.start(r.uid);
    await settle(30);
    expect(foto(otra, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    otra.stop();
  });

  it('una lapida de lote (`queueWrites`, el pliegue de notas: `data: {}`) no nombra ninguna copia: lleva el reloj de ahora, como antes', async () => {
    const r = await telefonoConNfut('u-s-lap-lote');
    r.engine.__setOnlineForTests(false);
    const antes = Date.now();
    r.engine.queueWrites([
      {collection: 'test', id: 'id-viejo', data: {}, deleted: true},
    ]);
    await settle();
    const t = reloj(r.engine.__getQueueForTests()[0].data) as number;
    expect(t).toBeGreaterThanOrEqual(antes);
    expect(t).toBeLessThanOrEqual(Date.now());
    r.engine.stop();
  });

  // R9-936 (S233) — era HUECO. Tras borrar sobre una copia +10 min, la nube
  // tiene MI lapida con ese reloj + 1. Si la persona vuelve a crear el doc
  // antes de que la hora real lo alcance, no hay fila previa de donde sacar
  // el reloj; el servicio sella sobre el reloj mas nuevo que el motor conoce
  // del doc (`nextUserStamp`: mi lapida, que el servidor tomo), y la
  // re-creacion sube. Antes salia con el de ahora y la nube la negaba contra
  // mi propia lapida: ocho intentos y el aviso (R9-33).
  it('re-crear el doc despues de esa lapida, sellado sobre ella (`nextUserStamp`, R9-936): sube y la nube la toma, sin negacion ni aviso', async () => {
    const r = await telefonoConNfut('u-s-lap-recrear');
    const last = r.localStore.get('doc');
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', last);
    await settle(30);
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    setSyncEngine(r.engine);
    const sello = nextUserStamp('test', 'doc', null);
    setSyncEngine(null);
    expect(sello).toBe(r.FUT + 2);
    editar(r.engine, r, 'doc', copia('otra vez', sello));
    await settle(30);
    const esperado = {
      local: 'otra vez',
      nube: 'otra vez',
      cola: [],
      droppedWrites: 0,
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
    r.engine.stop();
  });
});

/** Un conflicto «L mio / R suyo» y, mientras espera, el otro escribe R2 con
 *  el reloj 10 min ADELANTADO: «lo suyo» pasa a ser R2. */
async function conflictoConSuyoAdelantado(uid: string) {
  const T = Date.now();
  const tel = await telefono(uid, T - 5 * MIN);
  editar(tel.engine, tel, 'doc', copia('L', T - 20_000));
  await settle(30);
  otro(uid, 'doc', copia('R', T - 10_000));
  await settle(30);
  const FUT = T + 10 * MIN;
  otro(uid, 'doc', copia('R2', FUT));
  await settle(30);
  expect(foto(tel.engine, tel, uid, 'doc', T).conflictos).toEqual([
    'doc: mio=L suyo=R2',
  ]);
  return {...tel, T, FUT, uid};
}

describe('R9-126 (S230) — el sello de `resolveConflict` sobre «lo suyo» con el reloj +10 min', () => {
  it('keepMine: la fila local y la entrada llevan el MISMO reloj, mayor que el de «lo suyo»; sube y la nube lo toma; una segunda edicion despues tambien', async () => {
    const r = await conflictoConSuyoAdelantado('u-s-mine');
    r.engine.__setOnlineForTests(false);
    await r.engine.resolveConflict('test__doc', 'keepMine');
    await settle();
    const cola = r.engine.__getQueueForTests();
    expect(cola.map(q => ver(q.data))).toEqual(['L']);
    expect(reloj(cola[0].data)).toBe(r.FUT + 1);
    expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 1);
    r.engine.__setOnlineForTests(true);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'L',
      nube: 'L',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    // La segunda edicion, sellada como la sellan los servicios (carril S).
    editar(
      r.engine,
      r,
      'doc',
      copia('L2', nextUpdatedAt(reloj(r.localStore.get('doc')))),
    );
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'L2',
      nube: 'L2',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
    expect(sets(r.uid).vieja).toBe(0);
    r.engine.stop();
  });

  it('merge: lo fusionado lleva un reloj mayor que el de «lo suyo», aqui y en la entrada, y sube', async () => {
    const r = await conflictoConSuyoAdelantado('u-s-merge');
    await r.engine.resolveConflict('test__doc', 'merge', {
      ...copia('L+R2', r.T),
    } as unknown as SyncEntity<Record<string, unknown>>);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'L+R2',
      nube: 'L+R2',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
    });
    expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 1);
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid).vieja).toBe(0);
    r.engine.stop();
  });

  it('keepTheirs cuando sube (edite otra vez mientras el conflicto esperaba): «lo suyo» vuelve a subir con un reloj mayor que el suyo y que el de mi edicion', async () => {
    const r = await conflictoConSuyoAdelantado('u-s-theirs');
    r.engine.__setOnlineForTests(false);
    // Mi edicion de despues, sellada sobre la fila local (no sobre «lo suyo»).
    editar(r.engine, r, 'doc', copia('L3', Date.now()));
    await settle();
    await r.engine.resolveConflict('test__doc', 'keepTheirs');
    await settle();
    const cola = r.engine.__getQueueForTests();
    expect(cola.map(q => ver(q.data))).toEqual(['R2']);
    expect(reloj(cola[0].data)).toBe(r.FUT + 1);
    expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 1);
    r.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'R2',
      nube: 'R2',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid).vieja).toBe(0);
    r.engine.stop();
  });

  it('keepMine con un reinicio en el medio (resuelto sin red): la eleccion NO se pierde; «lo suyo» llega otra vez y, a 1 ms de la fila, vuelve a preguntar', async () => {
    const r = await conflictoConSuyoAdelantado('u-s-mine-reinicio');
    r.engine.__setOnlineForTests(false);
    await r.engine.resolveConflict('test__doc', 'keepMine');
    await settle();
    r.engine.stop();
    await settle();
    const otra = new SyncEngine();
    otra.register(r.adapter);
    await otra.start(r.uid);
    await settle(30);
    const f = foto(otra, r, r.uid, 'doc', r.T);
    // Lo elegido sigue aqui y subio. Con el sello de antes (`Date.now()`),
    // «lo suyo» entraba por LWW sobre la eleccion, en silencio.
    expect(f).toMatchObject({
      local: 'L',
      nube: 'L',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    // MEDIDO: el conflicto vuelve (R9-204 lo evita solo a mas de 30 s).
    expect(f.conflictos).toEqual(['doc: mio=L suyo=R2']);
    otra.stop();
  });

  // MEDIDO, y de la base (la ventana de 30 s): el sello «uno mas que lo
  // suyo» cae a 1 ms de la copia del otro aparato, que es SU escritura. Alli
  // lo elegido aqui llega dentro de su ventana, y le pregunta.
  it('del lado del OTRO aparato: su escritura en X ya subio, y lo que aqui se eligio llega con X + 1 y otro contenido: alli es un conflicto', async () => {
    const uid = 'u-s-otro-lado';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    editar(tel.engine, tel, 'doc', copia('R2', T + 60_000));
    await settle(30);
    expect(ver(coll(uid).__cloud('doc'))).toBe('R2');
    otro(uid, 'doc', copia('L', T + 60_001));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'R2',
      nube: 'L',
      conflictos: ['doc: mio=R2 suyo=L'],
    });
    tel.engine.stop();
  });
});

// =============================================================
// S230, carril E2 — los huecos que dos pasadas de mutacion dejaron a la
// vista: condiciones del cambio que se podian quitar sin que cayera ninguna
// prueba. Cada fila nombra la condicion que fija, y cae por su asercion
// cuando esa condicion falta.
// =============================================================

/** Un conflicto «L mio / R suyo» a la vista en `id`: L estaba en la tienda
 *  (de un proceso anterior) y R, del otro, llega a 10 s. */
async function conflictoALaVista(uid: string, id = 'doc') {
  const T = Date.now() - 5 * MIN;
  const f0 = makeAdapter({getMaterialFields: () => ['value']});
  f0.localStore.set(
    id,
    copia('L', T + 50_000) as unknown as SyncEntity<TestEntity>,
  );
  const tel = await telefono(uid, T, f0);
  otro(uid, id, copia('R', T + 60_000));
  await settle(30);
  expect(foto(tel.engine, tel, uid, id, T).conflictos).toEqual([
    `${id}: mio=L suyo=R`,
  ]);
  return {...tel, T, uid};
}

/** Tope de vueltas: desde el `set()` numero `tope + 1` de `id`, el `set()`
 *  no vuelve. Corta un bucle de subidas (que no deja turno al reloj de
 *  jest) para que la fila caiga por su asercion. */
function topeDeSets(id: string, tope: number): void {
  let n = 0;
  mockSetGate = (_p, docId) =>
    docId === id && ++n > tope ? new Promise<void>(() => {}) : undefined;
}

/** Niega (por otra causa) solo el primer `set()` de `id`. */
function negarElPrimero(id: string): void {
  let primera = true;
  mockDenyOther = (_p, docId) => {
    if (docId !== id || !primera) return false;
    primera = false;
    return true;
  };
}

describe('huecos E2 (pieza 2c) — negada con un conflicto a la vista: la entrada sale SOLO si «lo suyo» de ESE doc explica la negacion', () => {
  it('1a: «lo suyo» es MAS VIEJO que la entrada negada (edite despues, y la nube la niega por otra causa): no la explica; cuenta su intento y su espera, deja `lastError` y no vuelve a subir en el acto', async () => {
    const r = await conflictoALaVista('u-h1a');
    const errores = erroresDe(r.engine);
    mockDenyOther = (_p, id) => id === 'doc';
    // Sin el termino, la entrada ni sale (no es mas vieja que «lo suyo») ni
    // cuenta su intento: el flush la vuelve a subir en el acto, sin fin.
    topeDeSets('doc', 3);
    editar(r.engine, r, 'doc', copia('W', r.T + 120_000));
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'R',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      conflictos: ['doc: mio=L suyo=R'],
      droppedWrites: 0,
      sets: ['doc@120:negada-otra'],
    });
    expect(errores.some(e => e?.includes('permission-denied'))).toBe(true);
    r.engine.stop();
  });

  // Solo por coincidencia de reloj: el motor nunca anota como «lo suyo» una
  // copia que reconoce como propia, asi que para que lo sea despues hace
  // falta una escritura mia con ese mismo milisegundo.
  it('1b: «lo suyo» lleva el reloj de una escritura MIA (R9-243: una copia propia no explica): mi respaldo negado sigue por R9-33 y se pierde CON aviso, no en silencio', async () => {
    const r = await conflictoALaVista('u-h1b');
    r.engine.__setOnlineForTests(false);
    // Una edicion mia con el MISMO reloj que «lo suyo», y encima mi
    // respaldo, con el reloj de su archivo: la entrada lleva aquel en `own`.
    editar(r.engine, r, 'doc', copia('W1', r.T + 60_000));
    editar(r.engine, r, 'doc', copia('mi respaldo', r.T - 2 * MIN));
    await settle();
    r.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'mi respaldo',
      nube: 'R',
      cola: [{id: 'doc', v: 'mi respaldo', attempts: 1, espera: true}],
      conflictos: ['doc: mio=L suyo=R'],
      droppedWrites: 0,
      sets: ['doc@-120:negada-vieja'],
    });
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'mi respaldo',
      nube: 'R',
      cola: [],
      droppedWrites: 1,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 8, otra: 0});
    r.engine.stop();
  });

  // Hace falta que «lo suyo» VUELVA a la copia ya aplicada con un conflicto
  // a la vista (el otro escribe R con el reloj atrasado y despues repone
  // Nfut): sin conflicto pendiente, esa copia no levanta ninguno (R9-810).
  it('1c: «lo suyo» es la MISMA copia sobre la que se hizo la edicion (`over`): no la explica; sigue por R9-33 y se pierde CON aviso', async () => {
    const uid = 'u-h1c';
    const T = Date.now();
    const tel = await telefono(uid, T - 5 * MIN);
    const X = T + 10 * MIN;
    otro(uid, 'doc', copia('Nfut', X));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    tel.engine.__setOnlineForTests(false);
    // La edicion, con el sello de antes (`Date.now()`), sobre Nfut.
    editar(tel.engine, tel, 'doc', copia('W', Date.now()));
    await settle();
    otro(uid, 'doc', copia('R', Date.now() + 5_000));
    await settle(30);
    otro(uid, 'doc', copia('Nfut', X));
    await settle(30);
    // CONTROL: «lo suyo» es la copia de `over`, y la entrada espera.
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 0, over: 600}],
      conflictos: ['doc: mio=W suyo=Nfut'],
      sets: [],
    });
    tel.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'Nfut',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true, over: 600}],
      conflictos: ['doc: mio=W suyo=Nfut'],
      droppedWrites: 0,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    await reintentar(tel.engine, 7);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'Nfut',
      cola: [],
      droppedWrites: 1,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 8, otra: 0});
    tel.engine.stop();
  });

  it('2: el conflicto a la vista es de OTRO doc de la coleccion: no saca la entrada negada de este; cuenta su intento y, al rendirse, da su aviso', async () => {
    const r = await conflictoALaVista('u-h2');
    const errores = erroresDe(r.engine);
    mockDenyOther = (_p, id) => id === 'otro-doc';
    // Mas vieja que «lo suyo» del conflicto de `doc`.
    editar(r.engine, r, 'otro-doc', copia('Z', r.T + 10_000));
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'otro-doc', r.T)).toMatchObject({
      local: 'Z',
      cola: [{id: 'otro-doc', v: 'Z', attempts: 1, espera: true}],
      conflictos: ['doc: mio=L suyo=R'],
      droppedWrites: 0,
      sets: ['otro-doc@10:negada-otra'],
    });
    expect(errores.some(e => e?.includes('permission-denied'))).toBe(true);
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'otro-doc', r.T)).toMatchObject({
      local: 'Z',
      nube: null,
      cola: [],
      droppedWrites: 1,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 8});
    r.engine.stop();
  });

  it('6: la entrada que sale por el conflicto a la vista NO corta el lote ni carga su negacion a la de al lado: esa sube en el mismo flush, sin intento, sin espera y sin `lastError`', async () => {
    const uid = 'u-h6';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const errores = erroresDe(tel.engine);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    // Dentro de la ventana, y el take-back antes que el rechazo: el
    // conflicto ya esta a la vista cuando el rechazo llega.
    otro(uid, 'doc', copia('N', T + 70_000));
    await settle();
    mockRevertFirst = true;
    g.soltar();
    await settle(30);
    // Sin pedir otro flush ni dejar pasar ninguna espera.
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      conflictos: ['doc: mio=W suyo=N'],
      droppedWrites: 0,
      pendingWrites: 0,
      lastError: null,
      sets: ['doc@60:negada-vieja', 'otro-doc@61:ok'],
    });
    expect(ver(coll(uid).__cloud('otro-doc'))).toBe('Z');
    expect(errores).toEqual([]);
    tel.engine.stop();
  });
});

describe('huecos E2 (pieza 3) — la marca de una negada es de SU payload', () => {
  it.each([
    ['con la regla LWW viva', true, 'N', 'negada-vieja'],
    ['con las reglas de hoy', false, 'W2', 'ok'],
  ] as const)(
    '4 (%s): W negada y marcada; la re-edito sin red (W2) y llega N, mas nueva que W2 y dentro de su ventana: W2 NO sale de la cola por la marca de W, y sube cuando vuelve la red',
    async (_reglas, lww, nube, resultado) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-h4-${lww}`);
      negarElPrimero('doc');
      editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle(30);
      // CONTROL: negada y marcada.
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
        sets: ['doc@60:negada-otra'],
      });
      r.engine.__setOnlineForTests(false);
      editar(r.engine, r, 'doc', copia('W2', r.T + 90_000));
      await settle();
      otro(r.uid, 'doc', copia('N', r.T + 100_000));
      await settle(30);
      // W2 nunca se nego: sigue en la cola, pendiente, con el conflicto.
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W2',
        cola: [{id: 'doc', v: 'W2', attempts: 0, espera: false}],
        conflictos: ['doc: mio=W2 suyo=N'],
        pendingWrites: 1,
        sets: ['doc@60:negada-otra'],
      });
      r.engine.__setOnlineForTests(true);
      await settle(30);
      // Y sube: con LWW en las reglas la nube la niega (y el conflicto, ya a
      // la vista, la saca); con las de hoy, la nube la toma.
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W2',
        nube,
        cola: [],
        conflictos: ['doc: mio=W2 suyo=N'],
        droppedWrites: 0,
        sets: ['doc@60:negada-otra', `doc@90:${resultado}`],
      });
      r.engine.stop();
    },
  );
});

/** Tope de vueltas: desde la lectura numero `tope + 1` de `id`, el `get()`
 *  no vuelve hasta `soltar()` (ver `topeDeSets`; una lectura lleva un
 *  plazo, y sin soltarla su reloj seguiria vivo al terminar la fila). */
function topeDeLecturas(id: string, tope: number): {soltar: () => void} {
  let n = 0;
  let soltar!: () => void;
  const retenida = new Promise<void>(res => (soltar = res));
  mockGetGate = (_p, docId) =>
    docId === id && ++n > tope ? retenida : undefined;
  return {soltar};
}

/** Las lecturas de `id` quedan EN CAMINO hasta `abrir()`. */
function lecturaEnCamino(id: string): {abrir: () => void} {
  let abrir!: () => void;
  const puerta = new Promise<void>(res => (abrir = res));
  mockGetGate = (_p, docId) => (docId === id ? puerta : undefined);
  return {abrir};
}

/** Corre `fn` con el reloj `ms` adelante (las esperas de la cola, pasadas). */
async function conElReloj<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

/** Los `set()` PEDIDOS de `id` (salgan o no detras de una lectura). */
const pedidos = (uid: string, id: string): number =>
  coll(uid).doc(id).set.mock.calls.length;

/** Los relojes propios (`own`) que lleva la entrada de `id`, desde `T`. */
const ownDe = (engine: SyncEngine, id: string, T: number): number[] | null => {
  const q = engine.__getQueueForTests().find(e => e.id === id);
  return q ? (q.own ?? []).map(t => Math.round((t - T) / 1000)) : null;
};

describe('huecos E2 (pieza 4) — la lectura puntual de una negada', () => {
  it('5a: UNA sola lectura por payload: cuando vuelve sin explicar nada, el flush que pide SUBE la entrada (no la vuelve a leer)', async () => {
    const r = await telefonoConC0('u-h5a');
    mockDenyOther = (_p, id) => id === 'doc';
    // Sin el «ya leida», cada lectura que vuelve pide un flush que lee otra
    // vez, sin fin y sin que la entrada vuelva a subir.
    const tope = topeDeLecturas('doc', 3);
    try {
      editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle(30);
      await reintentar(r.engine, 1);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
        sets: ['doc@60:negada-otra', 'doc@60:negada-otra'],
        lecturas: 1,
      });
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 4, espera: true}],
        lecturas: 1,
      });
    } finally {
      r.engine.stop();
      tope.soltar();
      await settle();
    }
  });

  it('5b: un payload NUEVO negado tiene SU lectura: no hereda la «ya gastada» del anterior', async () => {
    const uid = 'u-h5b';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    await settle();
    // El listener murio: solo una lectura puede traer N.
    coll(uid).__kill(new Error('unavailable'));
    otro(uid, 'doc', copia('N', T + 120_000));
    await settle();
    g.soltar();
    await settle(30);
    // La lectura de W falla: gastada.
    mockGetShouldFail = true;
    await reintentar(tel.engine, 1);
    mockGetShouldFail = false;
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      lecturas: 1,
    });
    // La re-edito: W2 es otro payload, y la nube tambien lo niega.
    editar(tel.engine, tel, 'doc', copia('W2', T + 80_000));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      cola: [{id: 'doc', v: 'W2', attempts: 1, espera: true}],
      sets: [
        'doc@60:negada-vieja',
        'doc@60:negada-vieja',
        'doc@80:negada-vieja',
      ],
      lecturas: 1,
    });
    await reintentar(tel.engine, 1);
    const esperado = {
      local: 'N',
      nube: 'N',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lecturas: 2,
    };
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
    await reintentar(tel.engine, 7);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
    expect(sets(uid)).toEqual({ok: 0, vieja: 3, otra: 0});
    tel.engine.stop();
  });

  it('5c: la lectura es de la negada y de nadie mas: la re-edicion que la reemplazo (nunca negada) sube sin lectura', async () => {
    const r = await telefonoConC0('u-h5c');
    negarElPrimero('doc');
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    r.engine.__setOnlineForTests(false);
    editar(r.engine, r, 'doc', copia('W2', r.T + 90_000));
    await settle();
    r.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W2',
      nube: 'W2',
      cola: [],
      sets: ['doc@60:negada-otra', 'doc@90:ok'],
      lecturas: 0,
    });
    r.engine.stop();
  });

  it('5d: con la lectura de W en camino, la re-edicion W2 NO la espera (su `set()` se pide ya), y la copia que la lectura trae no se usa para W2: W2 se niega, y tiene su propia lectura', async () => {
    const r = await wYNBajoElPiso('u-h5d');
    const lectura = lecturaEnCamino('doc');
    await conElReloj(HOUR, async () => {
      await r.engine.__flushForTests();
      await settle();
    });
    // CONTROL: la lectura de W, en camino; W no volvio a subir.
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 1}],
      lecturas: 1,
    });
    expect(pedidos(r.uid, 'doc')).toBe(1);
    // Mas vieja que N todavia (a 5 min: fuera de la ventana).
    editar(r.engine, r, 'doc', copia('W2', r.T - 15 * MIN));
    await settle();
    expect(pedidos(r.uid, 'doc')).toBe(2);
    lectura.abrir();
    await settle(30);
    // La lectura de W volvio con N, pero la que espera es W2: nada se hace
    // con esa copia. El `set()` de W2 (salio detras de la lectura, R9-177)
    // se niega, y cuenta.
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W2',
      nube: 'N',
      cola: [{id: 'doc', v: 'W2', attempts: 1, espera: true}],
      aplicados: [],
      sets: ['doc@-1200:negada-vieja', 'doc@-900:negada-vieja'],
      lecturas: 1,
    });
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 0,
      aplicados: ['N'],
      lecturas: 2,
    });
    r.engine.stop();
  });

  it('5f: la lectura trae una copia del otro MAS VIEJA que la negada (a 10 s): no explica nada y no se hace nada con ella (ni conflicto); la entrada sigue por R9-33', async () => {
    const uid = 'u-h5f';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    // Bajo el piso las dos: el listener no entrega ni C ni el eco de W.
    otro(uid, 'doc', copia('C', T - 20 * MIN - 10_000));
    await settle();
    mockDenyOther = (_p, id) => id === 'doc';
    editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
    await settle(30);
    await reintentar(tel.engine, 1);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'C',
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      conflictos: [],
      aplicados: [],
      lecturas: 1,
    });
    tel.engine.stop();
  });

  it('5g: la copia que trae la lectura pasa por la cadena de la coleccion (R9-175): espera a la tanda que esta a medio aplicar', async () => {
    const uid = 'u-h5g';
    const T = Date.now() - 5 * MIN;
    let puerta: Promise<void> | null = null;
    let abrir!: () => void;
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    const upsert = f0.adapter.applyRemoteUpsert.bind(f0.adapter);
    f0.adapter.applyRemoteUpsert = async (id, data) => {
      if (puerta && id === 'otro-doc') await puerta;
      return upsert(id, data);
    };
    const tel = await telefono(uid, T, f0);
    const g = enVuelo('doc');
    editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
    await settle();
    otro(uid, 'doc', copia('N', T - 10 * MIN));
    await settle();
    g.soltar();
    await settle(30);
    // Una tanda del listener (otro doc), a medio aplicar.
    puerta = new Promise<void>(res => (abrir = res));
    otro(uid, 'otro-doc', copia('Z', T + 60_000));
    await settle();
    await conElReloj(HOUR, async () => {
      await tel.engine.__flushForTests();
      await settle(30);
      // La lectura ya volvio, y su copia espera su turno.
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'W',
        cola: [{id: 'doc', v: 'W', attempts: 1}],
        aplicados: [],
        lecturas: 1,
      });
      abrir();
      puerta = null;
      await settle(30);
    });
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 0,
      aplicados: ['Z', 'N'],
      lecturas: 1,
    });
    tel.engine.stop();
  });

  /** Mi W1 (bajo el piso) ya subio; el otro escribe N despues, tambien bajo
   *  el piso; y mi respaldo W, mas viejo que N, se niega: la entrada lleva
   *  el reloj de W1 en `own`. */
  async function respaldoNegadoConOwn(uid: string) {
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    editar(tel.engine, tel, 'doc', copia('W1', T - 25 * MIN));
    await settle(30);
    expect(ver(coll(uid).__cloud('doc'))).toBe('W1');
    otro(uid, 'doc', copia('N', T - 10 * MIN));
    await settle();
    editar(tel.engine, tel, 'doc', copia('W', T - 20 * MIN));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      entregas: [],
      lecturas: 0,
    });
    expect(ownDe(tel.engine, 'doc', T)).toEqual([-1500]);
    return {...tel, T, uid};
  }

  it('5h: la lectura vuelve en la sesion SIGUIENTE (la misma cuenta): no toca nada de esa sesion; la entrada conserva sus relojes propios', async () => {
    const r = await respaldoNegadoConOwn('u-h5h');
    const lectura = lecturaEnCamino('doc');
    await conElReloj(HOUR, async () => {
      await r.engine.__flushForTests();
      await settle();
    });
    expect(foto(r.engine, r, r.uid, 'doc', r.T).lecturas).toBe(1);
    r.engine.stop();
    await settle();
    await r.engine.start(r.uid);
    await settle(30);
    lectura.abrir();
    mockGetGate = null;
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 1}],
      aplicados: [],
      lecturas: 1,
    });
    expect(ownDe(r.engine, 'doc', r.T)).toEqual([-1500]);
    r.engine.stop();
  });

  it('5i: la copia del otro que trae la lectura cuenta como LLEGADA (`noteArrived`): mis relojes de antes se retiran, y mi edicion siguiente no los lleva', async () => {
    const r = await respaldoNegadoConOwn('u-h5i');
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      aplicados: ['N'],
      lecturas: 1,
    });
    r.engine.__setOnlineForTests(false);
    editar(r.engine, r, 'doc', copia('W3', r.T + 60_000));
    await settle();
    expect(ownDe(r.engine, 'doc', r.T)).toEqual([]);
    r.engine.stop();
  });

  it('5j: la lectura de la sesion ANTERIOR, al volver, no pide ningun flush en esta: la entrada no sube por ella', async () => {
    const r = await wYNBajoElPiso('u-h5j');
    const lectura = lecturaEnCamino('doc');
    await conElReloj(HOUR, async () => {
      await r.engine.__flushForTests();
      await settle();
    });
    expect(foto(r.engine, r, r.uid, 'doc', r.T).lecturas).toBe(1);
    r.engine.stop();
    await settle();
    await r.engine.start(r.uid);
    await settle(30);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
    // Con la espera de la entrada ya pasada: un flush la subiria.
    await conElReloj(2 * HOUR, async () => {
      lectura.abrir();
      mockGetGate = null;
      await settle(30);
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
      expect(pedidos(r.uid, 'doc')).toBe(1);
    });
    r.engine.stop();
  });
});

describe('huecos E2 (pieza 3) — la marca de una negada no sobrevive a lo que la cierra', () => {
  it.each([
    ['la misma cuenta vuelve', false],
    ['con otra cuenta en el medio', true],
  ] as const)(
    '3 (%s): `stop()` se lleva la marca con su lectura gastada: en la sesion siguiente la negada vuelve a tener SU lectura, que trae N',
    async (_caso, conOtra) => {
      const r = await wYNBajoElPiso(`u-h3-${conOtra}`);
      mockGetShouldFail = true;
      await reintentar(r.engine, 1);
      mockGetShouldFail = false;
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
        lecturas: 1,
      });
      r.engine.stop();
      await settle();
      if (conOtra) {
        await AsyncStorage.setItem('@sync_first_push_done:u-h3-otra', '2');
        await r.engine.start('u-h3-otra');
        await settle();
        r.engine.stop();
        await settle();
      }
      await r.engine.start(r.uid);
      await settle(30);
      // Negada otra vez (la marca es nueva), y a su primer reintento, leida.
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'N',
        nube: 'N',
        cola: [],
        droppedWrites: 0,
        aplicados: ['N'],
        lecturas: 2,
      });
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 3, otra: 0});
      r.engine.stop();
    },
  );

  it('10a: la nube TOMA la entrada: su marca se va; el mismo respaldo encolado otra vez (el mismo reloj) y negado tiene su lectura', async () => {
    const r = await telefonoConC0('u-h10a');
    let negar = true;
    mockDenyOther = (_p, id) => id === 'doc' && negar;
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 2}],
      lecturas: 1,
    });
    negar = false;
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      nube: 'W',
      cola: [],
      lecturas: 1,
    });
    negar = true;
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    // Negada sin leer antes (la marca de la otra vez no esta)...
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      lecturas: 1,
    });
    // ... y leida a su primer reintento.
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      lecturas: 2,
    });
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 4});
    r.engine.stop();
  });

  it('10b: el motor se RINDE (ocho negadas, la lectura fallo): su marca se va; el mismo respaldo encolado otra vez tiene su lectura, que ahora trae N', async () => {
    const r = await wYNBajoElPiso('u-h10b');
    mockGetShouldFail = true;
    await reintentar(r.engine, 7);
    mockGetShouldFail = false;
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      droppedWrites: 1,
      lecturas: 1,
    });
    editar(r.engine, r, 'doc', copia('W', r.T - 20 * MIN));
    await settle(30);
    await reintentar(r.engine, 1);
    const esperado = {
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 1,
      aplicados: ['N'],
      lecturas: 2,
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 9, otra: 0});
    r.engine.stop();
  });

  it('10c: la negacion se EXPLICA (la lectura trae la lapida del otro): su marca se va; el mismo respaldo encolado otra vez y negado tiene su lectura, y vuelve a salir sin aviso', async () => {
    const r = await telefonoConC0('u-h10c');
    const g = enVuelo('doc');
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle();
    // El listener murio: solo una lectura puede traer el borrado del otro.
    coll(r.uid).__kill(new Error('unavailable'));
    otro(r.uid, 'doc', lapida('C0', r.T + 120_000));
    await settle();
    g.soltar();
    await settle(30);
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(C0)',
      cola: [],
      droppedWrites: 0,
      lecturas: 1,
    });
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      lecturas: 1,
    });
    await reintentar(r.engine, 1);
    const esperado = {
      local: null,
      nube: 'LAPIDA(C0)',
      cola: [],
      droppedWrites: 0,
      lecturas: 2,
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    await reintentar(r.engine, 7);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 2, otra: 0});
    r.engine.stop();
  });

  it('10d: una re-edicion REEMPLAZA a la negada y llega una copia del doc: la marca de la negada se va; el mismo respaldo encolado otra vez y negado tiene su lectura', async () => {
    const r = await telefonoConC0('u-h10d');
    mockDenyOther = (_p, id) => id === 'doc';
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 2}],
      lecturas: 1,
    });
    r.engine.__setOnlineForTests(false);
    editar(r.engine, r, 'doc', copia('W2', r.T + 90_000));
    await settle();
    // Una copia del otro, vieja (su reloj atrasado): no cambia nada aqui.
    otro(r.uid, 'doc', copia('C1', r.T - 30_000));
    await settle(30);
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle();
    r.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      conflictos: [],
      lecturas: 1,
    });
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      lecturas: 2,
    });
    r.engine.stop();
  });
});

/** La entrada de `id` en la cola de `uid`: si es una lapida, y su reloj. */
function enCola(
  engine: SyncEngine,
  uid: string,
  id: string,
): {borrada: boolean; t: number | null} | null {
  const q = engine
    .__getQueueForTests()
    .find(e => e.uid === uid && e.collection === 'test' && e.id === id);
  if (!q) return null;
  return {borrada: (q.data as Data).deleted === true, t: reloj(q.data)};
}

/** La lectura del dueno de la tienda queda retenida hasta `soltar()`: lo
 *  que se escribe mientras espera en la cadena del dueno (R9-38). */
function retenerAlDueno(): {soltar: () => void; restaurar: () => void} {
  const {STORE_CLAIM_KEY} = jest.requireActual<
    typeof import('../src/lib/sync/localStoreOwner')
  >('../src/lib/sync/localStoreOwner');
  const getItem = AsyncStorage.getItem as unknown as jest.Mock;
  const real = getItem.getMockImplementation() as (
    ...a: unknown[]
  ) => Promise<string | null>;
  let soltar!: () => void;
  const retenida = new Promise<void>(res => (soltar = res));
  getItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key === STORE_CLAIM_KEY) await retenida;
    return real(key, ...rest);
  });
  return {
    soltar,
    restaurar: () => {
      soltar();
      getItem.mockImplementation(real);
    },
  };
}

describe('huecos E2 (sellos) — `newestClockOf`: cada fuente del reloj, cuando es la UNICA que conoce el mas alto', () => {
  it('7a: `lastKnownData` sola (las tarjetas: nada mas sabe del doc): la lapida va un paso por delante de la copia que el llamador paso', async () => {
    const uid = 'u-h7a';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    tel.engine.__setOnlineForTests(false);
    tel.engine.queueDelete('test', 'doc', copia('X', FUT));
    await settle();
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
    tel.engine.stop();
  });

  it('7b: el reloj de lo que ESPERA EN LA COLA (una edicion sin subir): la lapida que la reemplaza va por delante', async () => {
    const uid = 'u-h7b';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', FUT));
    await settle();
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    // CONTROL: de otro doc no toma nada.
    tel.engine.queueDelete('test', 'otro-doc');
    await settle();
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
    expect(enCola(tel.engine, uid, 'otro-doc')?.t).toBeLessThanOrEqual(
      Date.now(),
    );
    tel.engine.stop();
  });

  it('7c: el `over` de lo que espera en la cola (la copia +10 min del otro, bajo una edicion sellada con el reloj de aqui): la lapida va por delante de ESA copia', async () => {
    const r = await telefonoConNfut('u-h7c');
    r.engine.__setOnlineForTests(false);
    const W = copia('W', Date.now());
    editar(r.engine, r, 'doc', W);
    await settle();
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', W);
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.stop();
  });

  it('7d: los relojes `own` de lo que espera en la cola (una edicion +10 min, reemplazada por un respaldo con el reloj de su archivo): la lapida va por delante de aquella', async () => {
    const uid = 'u-h7d';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W1', FUT));
    editar(tel.engine, tel, 'doc', copia('respaldo', T - 2 * MIN));
    await settle();
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
    tel.engine.stop();
  });

  it('7e: lo que ESPERA AL DUENO (`waitingWrites`: la edicion todavia no entro en la cola): la lapida va por delante de ella, y no de la de otro doc', async () => {
    const uid = 'u-h7e';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(T - 5 * MIN),
    );
    const f = makeAdapter({getMaterialFields: () => ['value']});
    const engine = new SyncEngine();
    engine.register(f.adapter);
    const dueno = retenerAlDueno();
    try {
      // Una escritura sin sesion retiene la cadena del dueno; las de la
      // sesion esperan detras (R9-38).
      engine.queueWrite('test', 'sin-sesion', copia('X', T));
      await settle();
      await engine.start(uid);
      await settle();
      engine.__setOnlineForTests(false);
      editar(engine, f, 'doc', copia('W', FUT));
      f.localStore.delete('doc');
      engine.queueDelete('test', 'doc');
      engine.queueDelete('test', 'otro-doc');
      await settle();
      // CONTROL: todo espera.
      expect(engine.__getQueueForTests()).toEqual([]);
      dueno.soltar();
      await settle();
      expect(enCola(engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
      expect(enCola(engine, uid, 'otro-doc')?.t).toBeLessThanOrEqual(
        Date.now(),
      );
    } finally {
      dueno.restaurar();
      engine.stop();
    }
  });

  it('7f: lo ultimo que la nube TOMO (`recentAcked`): mi edicion +10 min ya subio y nada mas la recuerda; la lapida va por delante, sube, y el doc no vuelve', async () => {
    const uid = 'u-h7f';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    editar(tel.engine, tel, 'doc', copia('W', FUT));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      nube: 'W',
      cola: [],
    });
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    await settle(30);
    await reintentar(tel.engine, 2);
    expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
      local: null,
      cola: [],
      droppedWrites: 0,
    });
    expect(coll(uid).__cloud('doc')).toMatchObject({
      deleted: true,
      updatedAt: FUT + 1,
    });
    expect(sets(uid)).toEqual({ok: 2, vieja: 0, otra: 0});
    tel.engine.stop();
  });

  it('7g: los sellos propios de un doc en CONFLICTO (`ownStamps`: mi edicion +10 min subio con el conflicto a la vista): la lapida va por delante', async () => {
    const r = await conflictoALaVista('u-h7g');
    const FUT = Date.now() + 10 * MIN;
    editar(r.engine, r, 'doc', copia('W', FUT));
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      nube: 'W',
      cola: [],
      conflictos: ['doc: mio=L suyo=R'],
    });
    r.engine.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
    r.engine.stop();
  });

  it('7h: esos sellos son de SU cuenta: con otra cuenta arrancando (su tabla todavia sin leer), su lapida del mismo doc no toma el reloj de la cuenta anterior', async () => {
    const r = await conflictoALaVista('u-h7h-a');
    const FUT = Date.now() + 10 * MIN;
    editar(r.engine, r, 'doc', copia('W', FUT));
    await settle(30);
    expect(ver(coll(r.uid).__cloud('doc'))).toBe('W');
    r.engine.stop();
    await settle();
    const B = 'u-h7h-b';
    await AsyncStorage.setItem(`@sync_first_push_done:${B}`, '2');
    const getItem = AsyncStorage.getItem as unknown as jest.Mock;
    const real = getItem.getMockImplementation() as (
      ...a: unknown[]
    ) => Promise<string | null>;
    let abrir!: () => void;
    const puerta = new Promise<void>(res => (abrir = res));
    getItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key === cursorStorageKey('test', B)) await puerta;
      return real(key, ...rest);
    });
    try {
      const arranque = r.engine.start(B);
      await settle();
      r.engine.queueDelete('test', 'doc');
      await settle();
      const mia = enCola(r.engine, B, 'doc');
      expect(mia?.borrada).toBe(true);
      expect(mia?.t).toBeLessThanOrEqual(Date.now());
      abrir();
      await arranque;
    } finally {
      abrir();
      getItem.mockImplementation(real);
      r.engine.stop();
    }
  });

  it('7i: el lado LOCAL del conflicto («lo mio», con el reloj por delante de «lo suyo»): la lapida va por delante de los dos', async () => {
    const uid = 'u-h7i';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    // La fila, de un proceso anterior: el motor no tiene nada mas de ella.
    f0.localStore.set(
      'doc',
      copia('L', FUT) as unknown as SyncEntity<TestEntity>,
    );
    const tel = await telefono(uid, T - 5 * MIN, f0);
    otro(uid, 'doc', copia('R', FUT - 10_000));
    await settle(30);
    expect(foto(tel.engine, tel, uid, 'doc', T).conflictos).toEqual([
      'doc: mio=L suyo=R',
    ]);
    tel.engine.__setOnlineForTests(false);
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
    tel.engine.stop();
  });

  it('7j: SIN sesion, la cuenta es la duena de la tienda (`storeOwner`): la lapida hecha con la sesion cerrada va por delante de la edicion que quedo en su cola', async () => {
    const uid = 'u-h7j';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', FUT));
    await settle();
    tel.engine.stop();
    await settle();
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: true, t: FUT + 1});
  });
});

/** Dos motores montados con la misma cuenta (el arbol viejo y el nuevo,
 *  R9-761) y el conflicto «L mio / R suyo» en los dos. Lo que se escribe en
 *  el viejo va a la cola del nuevo. */
async function dosMotores(uid: string) {
  const T = Date.now() - 5 * MIN;
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
  const f = makeAdapter({getMaterialFields: () => ['value']});
  const viejo = new SyncEngine();
  viejo.register(f.adapter);
  viejo.revive();
  await viejo.start(uid);
  await settle();
  f.localStore.set(
    'doc',
    copia('L', T + 50_000) as unknown as SyncEntity<TestEntity>,
  );
  otro(uid, 'doc', copia('R', T + 60_000));
  await settle(30);
  const nuevo = new SyncEngine();
  nuevo.register(f.adapter);
  nuevo.revive();
  await nuevo.start(uid);
  await settle(30);
  expect({
    viejo: viejo.__getConflictsForTests().map(c => c.docId),
    nuevo: nuevo.__getConflictsForTests().map(c => c.docId),
  }).toEqual({viejo: ['doc'], nuevo: ['doc']});
  const vaciar = async () => {
    for (let i = 0; i < 3; i++) {
      await viejo.__flushForTests();
      await nuevo.__flushForTests();
      await settle();
    }
  };
  return {...f, T, uid, viejo, nuevo, vaciar};
}

describe('huecos E2 (sellos) — `resolveConflict`: el reloj de lo elegido cuando algo va POR DELANTE de los dos lados del conflicto', () => {
  it('8a keepMine: la FILA va por delante (la edite con el conflicto a la vista y esa edicion esta en la cola del motor nuevo; el viejo solo la conoce por la fila): lo elegido va un paso por delante de la fila', async () => {
    const r = await dosMotores('u-h8a');
    const FUT = Date.now() + 10 * MIN;
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    r.localStore.set(
      'doc',
      copia('W', FUT) as unknown as SyncEntity<TestEntity>,
    );
    r.viejo.queueWrite('test', 'doc', copia('W', FUT));
    await settle();
    // CONTROL: la edicion esta en la cola del nuevo; el viejo no la tiene.
    expect(r.viejo.__getQueueForTests()).toEqual([]);
    expect(enCola(r.nuevo, r.uid, 'doc')).toEqual({borrada: false, t: FUT});
    await r.viejo.resolveConflict('test__doc', 'keepMine');
    await settle();
    expect(reloj(r.localStore.get('doc'))).toBe(FUT + 1);
    expect(enCola(r.nuevo, r.uid, 'doc')).toEqual({borrada: false, t: FUT + 1});
    r.viejo.stop();
    r.nuevo.stop();
  });

  it('8b keepTheirs: el motor COMPARTIDO va por delante (mi edicion +10 min, hecha en el viejo, subio desde el nuevo): «lo suyo» vuelve a subir con un reloj mayor que el de esa edicion, y la nube lo toma', async () => {
    const r = await dosMotores('u-h8b');
    const FUT = Date.now() + 10 * MIN;
    r.localStore.set(
      'doc',
      copia('W', FUT) as unknown as SyncEntity<TestEntity>,
    );
    r.viejo.queueWrite('test', 'doc', copia('W', FUT));
    await r.vaciar();
    expect(ver(coll(r.uid).__cloud('doc'))).toBe('W');
    await r.viejo.resolveConflict('test__doc', 'keepTheirs');
    await r.vaciar();
    expect({
      fila: [ver(r.localStore.get('doc')), reloj(r.localStore.get('doc'))],
      nube: [
        ver(coll(r.uid).__cloud('doc')),
        reloj(coll(r.uid).__cloud('doc')),
      ],
      cola: r.nuevo.__getQueueForTests().length,
      conflictos: r.nuevo.__getConflictsForTests().length,
    }).toEqual({
      fila: ['R', FUT + 1],
      nube: ['R', FUT + 1],
      cola: 0,
      conflictos: 0,
    });
    expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
    r.viejo.stop();
    r.nuevo.stop();
  });

  it('8c merge: LO FUSIONADO va por delante (la pantalla lo sello sobre una fila +10 min): lo que se escribe y sube va un paso por delante de ese reloj', async () => {
    const r = await conflictoALaVista('u-h8c');
    const FUT = Date.now() + 10 * MIN;
    r.engine.__setOnlineForTests(false);
    await r.engine.resolveConflict('test__doc', 'merge', {
      ...copia('L+R', FUT),
    } as unknown as SyncEntity<Record<string, unknown>>);
    await settle();
    expect(reloj(r.localStore.get('doc'))).toBe(FUT + 1);
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: false,
      t: FUT + 1,
    });
    r.engine.stop();
  });
});

describe('huecos E2 (sello 1b) — la copia aplicada despues de anunciar: solo cuenta el anuncio de ESTE proceso', () => {
  /** Una intencion de un proceso anterior que este arranque no pudo
   *  asentar (la fila no se pudo leer), y despues la copia +10 min del otro
   *  aplicada sobre la fila. `antesDeLaCopia` corre antes de esa copia. */
  async function conIntencionVieja(
    uid: string,
    antesDeLaCopia?: (
      tel: Awaited<ReturnType<typeof telefono>>,
    ) => Promise<void>,
  ) {
    const {INTENTS_STORAGE_KEY} = jest.requireActual<
      typeof import('../src/lib/sync/intents')
    >('../src/lib/sync/intents');
    const T = Date.now();
    const FUT = T + 10 * MIN;
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: false,
          before: T - MIN,
          at: T - 30_000,
        },
      ]),
    );
    let falla = true;
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    f0.localStore.set(
      'doc',
      copia('C0', T - MIN) as unknown as SyncEntity<TestEntity>,
    );
    const getLocal = f0.adapter.getLocal.bind(f0.adapter);
    f0.adapter.getLocal = async (id: string) => {
      if (falla && id === 'doc') throw new Error('la fila no se pudo leer');
      return getLocal(id);
    };
    const tel = await telefono(uid, T - 5 * MIN, f0);
    falla = false;
    await antesDeLaCopia?.(tel);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    return {...tel, T, FUT, uid};
  }

  it('9: una intencion de un proceso ANTERIOR (nadie la va a encolar) no esconde la copia +10 min aplicada despues: la lapida de un borrado hecho ahora va por delante de esa copia', async () => {
    const r = await conIntencionVieja('u-h9');
    r.engine.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.stop();
  });

  // R9-938 (S233), ARREGLADO. Era un hueco medido por el carril E2 (S231):
  // el termino `live` solo cubre a quien borra SIN anunciar. Los llamadores
  // anuncian (`intend`), y ese anuncio se une a la intencion vieja: la deja
  // viva y con su `copied` (`IntentLog.add`; el `pending` de la escritura
  // del proceso anterior no baja nunca, asi que la copia lo marco). El motor
  // tomaba entonces la copia +10 min, que la persona ya veia al borrar, por
  // una aplicada DESPUES del anuncio, y no sellaba sobre ella: la lapida
  // salia con el reloj de AHORA, la nube la negaba ocho veces y el doc
  // volvia, con aviso. Ahora la lapida de `queueDelete` va tambien por
  // delante de la fila que leyo su anuncio (`WriteIntent.seen`): esa copia
  // estaba ANTES del anuncio. Una copia aplicada despues sigue sin sellarse
  // encima (revB S9, «foto antes del intend»). No era una regresion: antes
  // del sello toda lapida llevaba el reloj de ahora.
  it('9b R9-938: con esa intencion vieja, el borrado que SI se anuncia (`intend`), sin la fila de ahora como `lastKnown`, va por delante de la copia que borra (FUT + 1): sube, y el doc no vuelve', async () => {
    const r = await conIntencionVieja('u-h9b');
    r.engine.__setOnlineForTests(false);
    await r.engine.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.__setOnlineForTests(true);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    r.engine.stop();
  });

  // R9-938, la otra puerta: una edicion de ESTE proceso se une primero a la
  // intencion vieja (la deja `live`) y entra a la cola; despues llega la
  // copia +10 min, y despues el borrado anunciado, sin `lastKnown`.
  it('9d R9-938: con esa intencion vieja, una edicion anunciada que ya entro a la cola ANTES de la copia no esconde esa copia: el borrado anunciado despues va por delante de ella (FUT + 1), sube, y el doc no vuelve', async () => {
    const r = await conIntencionVieja('u-h9d', async tel => {
      await tel.engine.intend('test', 'doc');
      const e = copia('E', Date.now());
      tel.localStore.set('doc', e as unknown as SyncEntity<TestEntity>);
      tel.engine.queueWrite('test', 'doc', e);
      await settle(30);
      expect(ver(coll('u-h9d').__cloud('doc'))).toBe('E');
      expect(tel.engine.__getQueueForTests()).toEqual([]);
    });
    r.engine.__setOnlineForTests(false);
    await r.engine.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.__setOnlineForTests(true);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    // Un `ok` es el de la edicion.
    expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
    r.engine.stop();
  });

  it('9c CONTROL de 9b: el mismo borrado anunciado, con la fila de ahora como `lastKnown` (el llamador la lee despues de su turno): la lapida va por delante de la copia, sube, y el doc no vuelve', async () => {
    const r = await conIntencionVieja('u-h9c');
    await r.engine.intend('test', 'doc', true);
    const fila = r.localStore.get('doc');
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', fila);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    r.engine.stop();
  });

  // R9-938 (S233): `seen` es la lectura del ULTIMO anuncio que leyo algo. Un
  // segundo anuncio que no pudo leer la fila (`getLocal` falla: `before`
  // ausente) no la borra: la lapida sigue por delante de la copia que leyo
  // el primero.
  it('9e R9-938: con esa intencion vieja, dos borrados anunciados y el segundo no pudo leer la fila: la lapida sigue por delante de la copia que leyo el primero (FUT + 1)', async () => {
    const r = await conIntencionVieja('u-h9e');
    r.engine.__setOnlineForTests(false);
    await r.engine.intend('test', 'doc', true);
    const getLocal = r.adapter.getLocal;
    r.adapter.getLocal = async () => {
      throw new Error('la fila no se pudo leer');
    };
    await r.engine.intend('test', 'doc', true);
    r.adapter.getLocal = getLocal;
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.stop();
  });

  // R9-958 (S238): UN solo borrado anunciado, que no pudo leer la fila. La
  // intencion vieja ya tiene `copied` (la copia +10 min se aplico sobre
  // ella), asi que `newestClockOf` deja fuera la marca, y sin lectura no
  // habia `seen`: la lapida salia con el reloj de AHORA, por debajo de la
  // copia que la persona borra (LWW: negada, el aviso y el doc volvia).
  // Ahora el anuncio sin lectura toma en `seen` la marca de la copia del
  // otro aplicada en la fila (`theirsApplied`).
  it('9h R9-958: con esa intencion vieja, un borrado anunciado que no pudo leer la fila va por delante de la copia del otro aplicada en ella (FUT + 1): sube, y el doc no vuelve', async () => {
    const r = await conIntencionVieja('u-h9h');
    r.engine.__setOnlineForTests(false);
    const getLocal = r.adapter.getLocal;
    r.adapter.getLocal = async () => {
      throw new Error('la fila no se pudo leer');
    };
    await r.engine.intend('test', 'doc', true);
    r.adapter.getLocal = getLocal;
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
    r.engine.__setOnlineForTests(true);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    r.engine.stop();
  });

  // R9-938 (S233), SIN sesion: la cuenta es la duena de la tienda
  // (`storeOwner`, como 7j). El anuncio se anota para ella y la lapida lee
  // su `seen` con la misma cuenta.
  it('9f R9-938: con esa intencion vieja y la sesion cerrada (la cuenta es la duena de la tienda), el borrado anunciado va por delante de la copia que borra (FUT + 1)', async () => {
    const r = await conIntencionVieja('u-h9f');
    r.engine.__setOnlineForTests(false);
    r.engine.stop();
    await settle();
    await r.engine.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({
      borrada: true,
      t: r.FUT + 1,
    });
  });

  // R9-938 (S233): un anuncio que lee «sin fila» deja `seen` en `null`, y
  // no hereda la lectura de uno anterior. Aqui: un borrado anunciado (lee
  // Nfut) cuyo llamador borra la fila y se retira sin encolar, y despues
  // otro borrado anunciado sobre la fila que ya no esta, sin `lastKnown`:
  // su lapida sale con el reloj de ahora (nada de lo que el motor sabe lo
  // pone por delante: `copied` deja fuera la intencion y la marca). Fija la
  // conducta, no dice que sea la mejor.
  it('9g R9-938: con esa intencion vieja, el anuncio que lee «sin fila» no hereda la copia que leyo uno anterior: la lapida sale con el reloj de ahora', async () => {
    const r = await conIntencionVieja('u-h9g');
    r.engine.__setOnlineForTests(false);
    const primero = r.engine.intendOrWithdraw('test', 'doc', true);
    await primero.turn;
    r.localStore.delete('doc');
    primero.withdraw();
    await r.engine.intend('test', 'doc', true);
    const antes = Date.now();
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')?.borrada).toBe(true);
    const t = enCola(r.engine, r.uid, 'doc')?.t ?? 0;
    expect(t).toBeGreaterThanOrEqual(antes);
    expect(t).toBeLessThan(r.FUT);
  });
});

describe('huecos E2 (flushAgain) — el pedido de «otro flush» es de la sesion que lo hizo', () => {
  it('10e: un flush de la sesion ANTERIOR que termina tarde no se lleva el pedido que la explicacion le dejo al flush de esta: la segunda entrada del lote sube', async () => {
    const uid = 'u-h10e';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    // Sesion 1: un push que no vuelve.
    let soltarViejo!: () => void;
    const viejo = new Promise<void>(res => (soltarViejo = res));
    let soltarDoc!: () => void;
    const enVueloDoc = new Promise<void>(res => (soltarDoc = res));
    const usados = new Set<string>();
    mockSetGate = (_p, id) => {
      if (usados.has(id)) return undefined;
      if (id === 'viejo') {
        usados.add(id);
        return viejo;
      }
      if (id === 'doc') {
        usados.add(id);
        return enVueloDoc;
      }
      return undefined;
    };
    editar(tel.engine, tel, 'viejo', copia('V', T + 30_000));
    await settle();
    tel.engine.stop();
    await settle();
    // Sesion 2 (la misma cuenta): `viejo` sube otra vez, y esta vez vuelve.
    await tel.engine.start(uid);
    await settle(30);
    expect(tel.engine.__getQueueForTests()).toEqual([]);
    expect(
      mockSetAttempts.map(a => `${a.id}:${a.result || 'en-vuelo'}`),
    ).toEqual(['viejo:en-vuelo', 'viejo:ok']);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    tel.engine.__setOnlineForTests(true);
    await settle();
    otro(uid, 'doc', copia('N', T + 70_000));
    await settle();
    // Desde aqui, la cola tarda en llegar al disco (como en «j, lento»).
    let abrir!: () => void;
    const puerta = new Promise<void>(res => (abrir = res));
    let lento = true;
    const multiSet = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = multiSet.getMockImplementation() as (
      pairs: unknown,
    ) => Promise<void>;
    multiSet.mockImplementation(async (pairs: unknown) => {
      if (lento) await puerta;
      return real(pairs);
    });
    try {
      soltarDoc();
      await settle(30);
      // CONTROL: la explicacion llego con el flush de esta sesion todavia
      // escribiendo la cola, y `otro-doc` no subio.
      expect(tel.engine.__getQueueForTests().map(q => q.id)).toEqual([
        'otro-doc',
      ]);
      expect(coll(uid).__cloud('otro-doc')).toBeUndefined();
      // El push de la sesion anterior vuelve ahora, y su flush termina (su
      // escritura de la cola no espera).
      lento = false;
      soltarViejo();
      await settle(30);
      // CONTROL: volvio (la nube lo tomo), y `otro-doc` sigue esperando al
      // flush de esta sesion.
      expect(
        mockSetAttempts.filter(a => a.id === 'viejo').map(a => a.result),
      ).toEqual(['ok', 'ok']);
      expect(coll(uid).__cloud('otro-doc')).toBeUndefined();
      abrir();
      await settle(30);
    } finally {
      abrir();
      multiSet.mockImplementation(real);
    }
    expect(ver(coll(uid).__cloud('otro-doc'))).toBe('Z');
    expect(tel.engine.__getQueueForTests()).toEqual([]);
    tel.engine.stop();
  });
});

// -------------------------------------------------------------
// S233 — la puerta `newestKnownClock` (R9-936, R9-943): el reloj mas nuevo
// que el motor conoce de un doc, para el sello de una edicion de la persona
// (`nextUserStamp`). Solo la consultan los servicios; sin sesion o sin motor,
// el sello es el de antes.
// -------------------------------------------------------------

describe('S233 — la puerta `newestKnownClock` y `nextUserStamp`', () => {
  afterEach(() => setSyncEngine(null));

  it('con un conflicto a la vista y «lo suyo» +10 min: la puerta da ese reloj, y el sello de la persona va un paso por delante', async () => {
    const r = await conflictoConSuyoAdelantado('u-puerta-conflicto');
    expect(r.engine.newestKnownClock('test', 'doc')).toBe(r.FUT);
    setSyncEngine(r.engine);
    expect(nextUserStamp('test', 'doc', reloj(r.localStore.get('doc')))).toBe(
      r.FUT + 1,
    );
    // De otro doc no sabe nada: el sello es el de ahora.
    expect(r.engine.newestKnownClock('test', 'otro-doc')).toBe(0);
    r.engine.stop();
  });

  it('`queueWrite` (`writeEntity`) NO la usa: lo que se encola lleva el reloj que trae, aunque el motor conozca uno mayor', async () => {
    const r = await conflictoConSuyoAdelantado('u-puerta-write');
    r.engine.__setOnlineForTests(false);
    const ahora = Date.now();
    editar(r.engine, r, 'doc', copia('L2', ahora));
    await settle();
    expect(enCola(r.engine, r.uid, 'doc')).toEqual({borrada: false, t: ahora});
    r.engine.stop();
  });

  it('SIN sesion: la puerta da 0 aunque la cola del dueno de la tienda tenga el doc con el reloj +10 min; el sello es el de antes', async () => {
    const uid = 'u-puerta-sin-sesion';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', FUT));
    await settle();
    tel.engine.stop();
    await settle();
    // CONTROL: la edicion +10 min sigue en la cola, para el dueno.
    expect(enCola(tel.engine, uid, 'doc')).toEqual({borrada: false, t: FUT});
    expect(tel.engine.newestKnownClock('test', 'doc')).toBe(0);
    setSyncEngine(tel.engine);
    const sello = nextUserStamp('test', 'doc', null);
    expect(sello).toBeLessThanOrEqual(Date.now());
    expect(sello).toBeGreaterThanOrEqual(T);
  });

  it('sin motor, o con un doble sin la puerta: el sello es `nextUpdatedAt` de la fila, como antes', () => {
    const ahora = Date.now();
    const FUT = ahora + 10 * MIN;
    expect(nextUserStamp('test', 'doc', FUT, ahora)).toBe(FUT + 1);
    expect(nextUserStamp('test', 'doc', null, ahora)).toBe(ahora);
    setSyncEngine({queueWrite: jest.fn()} as unknown as SyncEngine);
    expect(nextUserStamp('test', 'doc', FUT, ahora)).toBe(FUT + 1);
    expect(nextUserStamp('test', 'doc', undefined, ahora)).toBe(ahora);
    // Un reloj que no es numero no esconde al otro.
    setSyncEngine({
      newestKnownClock: () => NaN,
    } as unknown as SyncEngine);
    expect(nextUserStamp('test', 'doc', FUT, ahora)).toBe(FUT + 1);
    setSyncEngine({
      newestKnownClock: () => FUT,
    } as unknown as SyncEngine);
    expect(nextUserStamp('test', 'doc', NaN, ahora)).toBe(FUT + 1);
  });

  it('el motor VIEJO (R9-761) pregunta tambien al nuevo que escribe la cola (R9-782): una edicion +10 min que solo esta en la cola del nuevo cuenta', async () => {
    const r = await dosMotores('u-puerta-compartido');
    const FUT = Date.now() + 10 * MIN;
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    r.localStore.set(
      'doc',
      copia('W', FUT) as unknown as SyncEntity<TestEntity>,
    );
    r.viejo.queueWrite('test', 'doc', copia('W', FUT));
    await settle();
    // CONTROL: la edicion esta en la cola del nuevo; el viejo no la tiene.
    expect(r.viejo.__getQueueForTests()).toEqual([]);
    expect(enCola(r.nuevo, r.uid, 'doc')).toEqual({borrada: false, t: FUT});
    expect(r.viejo.newestKnownClock('test', 'doc')).toBe(FUT);
    r.viejo.stop();
    r.nuevo.stop();
  });
});
