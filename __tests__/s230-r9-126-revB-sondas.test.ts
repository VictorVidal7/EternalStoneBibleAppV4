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

// =============================================================
// revB (S230) — SONDAS del revisor. El arnes de arriba es el de
// `s230-r9-126-negacion.test.ts` (lineas 1-905), sin cambios.
// Cada fila MIDE: imprime la foto y fija lo medido.
// =============================================================

const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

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

async function telefonoConNfut(uid: string) {
  const T = Date.now();
  const tel = await telefono(uid, T - 5 * MIN);
  const FUT = T + 10 * MIN;
  otro(uid, 'doc', copia('Nfut', FUT));
  await settle(30);
  expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
  return {...tel, T, FUT, uid};
}

const out = (titulo: string, o: unknown) =>
  process.stdout.write(`\n[revB] ${titulo}\n${JSON.stringify(o, null, 1)}\n`);

/** Un tic del flush periodico: el reloj avanza `ms` y se pide un flush. */
async function tic(engine: SyncEngine, ms: number): Promise<void> {
  const real = Date.now();
  adelanto += ms;
  const spy = jest.spyOn(Date, 'now').mockReturnValue(real + adelanto);
  try {
    await engine.__flushForTests();
    await settle(30);
  } finally {
    spy.mockRestore();
  }
}

// R9-936 (S233) — era HUECO: sin fila, el sello era el de ahora
// (`nextUpdatedAt(null)`), por detras de la lapida del otro; con LWW la
// re-creacion desaparecia SIN aviso (la lapida del otro explicaba la
// negacion). El motor no la recordaba: al aplicarla borra la marca del doc
// (`theirsApplied`). Ahora la anota aparte (`tombstonesAhead`, una lapida
// entregada con el reloj por delante del de aqui) y el servicio sella sobre
// ella (`nextUserStamp`).
describe('revB S1 — re-crear un doc de clave natural tras la LAPIDA DEL OTRO con el reloj adelantado (R9-936)', () => {
  afterEach(() => setSyncEngine(null));

  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    '%s: la re-creacion, sellada sobre la lapida (FUT + 1), sube y queda aqui y en la nube',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-revb-s1-${lww}`);
      const FUT = Date.now() + 10 * MIN;
      // El otro aparato (reloj +10 min) borra el doc: la lapida entra aqui.
      otro(r.uid, 'doc', lapida('C0', FUT));
      await settle(30);
      expect(r.localStore.has('doc')).toBe(false);
      // La persona vuelve a crear el doc AHORA (resaltar otra vez el
      // versiculo): no hay fila; el sello va por delante de la lapida.
      setSyncEngine(r.engine);
      const sello = nextUserStamp('test', 'doc', null);
      setSyncEngine(null);
      expect(sello).toBe(FUT + 1);
      editar(r.engine, r, 'doc', copia('otra vez', sello));
      await settle(30);
      const f1 = foto(r.engine, r, r.uid, 'doc', r.T);
      await reintentar(r.engine, 2);
      const f2 = foto(r.engine, r, r.uid, 'doc', r.T);
      out(`S1 ${_n}`, {tras: f1, final: f2});
      expect(f2).toMatchObject({
        local: 'otra vez',
        nube: 'otra vez',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(FUT + 1);
      r.engine.stop();
    },
  );
});

/** Otro proceso de la app sobre la misma tienda y el mismo disco. */
async function reiniciarRevB(r: {
  engine: SyncEngine;
  adapter: Fixture['adapter'];
  uid: string;
}): Promise<SyncEngine> {
  r.engine.stop();
  await settle();
  const otra = new SyncEngine();
  otra.register(r.adapter);
  await otra.start(r.uid);
  await settle(30);
  return otra;
}

describe('R9-936 (S233) — re-crear tras una lapida adelantada: despues de reiniciar, y con la marca propia retirada', () => {
  afterEach(() => setSyncEngine(null));

  /** El sello de la persona (`nextUserStamp`) con `engine` como el activo. */
  const selloCon = (engine: SyncEngine): number => {
    setSyncEngine(engine);
    try {
      return nextUserStamp('test', 'doc', null);
    } finally {
      setSyncEngine(null);
    }
  };

  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    'lapida AJENA, recrear DESPUES de reiniciar (%s): el oyente vuelve a entregar la lapida (el piso esta en «ahora») y la re-creacion va por delante',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-s233-ajena-reinicio-${lww}`);
      const FUT = Date.now() + 10 * MIN;
      otro(r.uid, 'doc', lapida('C0', FUT));
      await settle(30);
      expect(r.localStore.has('doc')).toBe(false);
      const otra = await reiniciarRevB(r);
      const sello = selloCon(otra);
      expect(sello).toBe(FUT + 1);
      editar(otra, r, 'doc', copia('otra vez', sello));
      await settle(30);
      await reintentar(otra, 2);
      expect(foto(otra, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'otra vez',
        nube: 'otra vez',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      otra.stop();
    },
  );

  it('lapida AJENA y el RELEVO de motores (R9-711): el motor nuevo, ya con la sesion y antes de que su oyente entregue nada, la conoce (pregunta a los motores montados de la cuenta)', async () => {
    mockRuleLww = true;
    const r = await telefonoConC0('u-s233-relevo');
    r.engine.revive();
    const FUT = Date.now() + 10 * MIN;
    otro(r.uid, 'doc', lapida('C0', FUT));
    await settle(30);
    expect(r.localStore.has('doc')).toBe(false);
    const nuevo = new SyncEngine();
    nuevo.register(r.adapter);
    nuevo.revive();
    const arranque = nuevo.start(r.uid);
    // CONTROL: el nuevo no tiene nada propio del doc todavia.
    expect(nuevo.__getQueueForTests()).toEqual([]);
    expect(selloCon(nuevo)).toBe(FUT + 1);
    await arranque;
    await settle(30);
    r.engine.dispose();
    nuevo.stop();
  });

  // Verificacion de cierre S233: `newestKnownClock` es publica y dice «0
  // cuando no hay, o una vez que la hora real la paso». Sin la poda de
  // `tombstoneAheadOf` el sello de `nextUserStamp` no cambia (con el reloj
  // detras de «ahora» da «ahora»), pero la puerta seguia dando la lapida.
  it('VERIF S233 — la lapida adelantada se olvida cuando la hora real la pasa: la puerta deja de darla, tambien de vuelta en la hora de antes', async () => {
    mockRuleLww = true;
    const r = await telefonoConC0('u-s233-verif-poda');
    const FUT = Date.now() + 10 * MIN;
    otro(r.uid, 'doc', lapida('C0', FUT));
    await settle(30);
    // CONTROL: antes de esa hora, la puerta la da.
    expect(r.engine.newestKnownClock('test', 'doc')).toBe(FUT);
    const pasada = jest.spyOn(Date, 'now').mockReturnValue(FUT + 1);
    try {
      expect(r.engine.newestKnownClock('test', 'doc')).toBeLessThan(FUT);
    } finally {
      pasada.mockRestore();
    }
    // Podada, no solo filtrada: con la hora de antes ya no vuelve.
    expect(r.engine.newestKnownClock('test', 'doc')).toBeLessThan(FUT);
    r.engine.stop();
  });

  // VISTO S233 (verificacion de cierre, por lectura y medido aqui): la poda
  // y el filtro de `noteTombstoneAhead` usan `clock <= Date.now()`. En el
  // milisegundo en que la hora real IGUALA a la lapida, la puerta ya la
  // olvido y el sello es «ahora» = el reloj de la lapida, no uno por delante
  // (`nextUpdatedAt(FUT, FUT)` daria FUT + 1). La regla LWW lo deja pasar
  // (`>=`); el otro aparato ve el mismo reloj: la familia del empate de
  // `R9-937`. Ventana de 1 ms. Fija lo de hoy; no es un arreglo.
  it('VISTO S233 — en el milisegundo en que la hora real iguala a la lapida adelantada, el sello del alta es ESE reloj (no uno por delante)', async () => {
    mockRuleLww = true;
    const r = await telefonoConC0('u-s233-visto-igual');
    const FUT = Date.now() + 10 * MIN;
    otro(r.uid, 'doc', lapida('C0', FUT));
    await settle(30);
    expect(selloCon(r.engine)).toBe(FUT + 1);
    const igual = jest.spyOn(Date, 'now').mockReturnValue(FUT);
    try {
      expect(selloCon(r.engine)).toBe(FUT);
    } finally {
      igual.mockRestore();
    }
    r.engine.stop();
  });

  // Verificacion de cierre S233: el relevo pregunta a los motores montados
  // de la MISMA cuenta. Un motor montado de otra cuenta responde con su
  // propia clave (`${uid}\u0000...`): sin el filtro de cuenta, su lapida
  // sellaba la edicion de esta.
  it('VERIF S233 — el relevo NO pregunta a un motor montado de OTRA cuenta: su lapida adelantada no cuenta aqui', async () => {
    mockRuleLww = true;
    const r = await telefonoConC0('u-s233-verif-cuenta-a');
    r.engine.revive();
    const FUT = Date.now() + 10 * MIN;
    otro(r.uid, 'doc', lapida('C0', FUT));
    await settle(30);
    // CONTROL: el motor de la cuenta A la conoce.
    expect(r.engine.newestKnownClock('test', 'doc')).toBe(FUT);
    const nuevo = new SyncEngine();
    nuevo.register(r.adapter);
    nuevo.revive();
    const arranque = nuevo.start('u-s233-verif-cuenta-b');
    try {
      expect(nuevo.newestKnownClock('test', 'doc')).toBe(0);
      expect(selloCon(nuevo)).toBeLessThan(FUT);
    } finally {
      await arranque.catch(() => undefined);
      await settle(30);
      r.engine.dispose();
      nuevo.dispose();
    }
  });

  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    'lapida PROPIA (FUT + 1, sobre una copia +10 min), recrear DESPUES de reiniciar (%s): la re-creacion va por delante de ella',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConNfut(`u-s233-propia-reinicio-${lww}`);
      const last = r.localStore.get('doc');
      r.localStore.delete('doc');
      r.engine.queueDelete('test', 'doc', last);
      await settle(30);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      const otra = await reiniciarRevB(r);
      const sello = selloCon(otra);
      expect(sello).toBe(r.FUT + 2);
      editar(otra, r, 'doc', copia('otra vez', sello));
      await settle(30);
      await reintentar(otra, 2);
      expect(foto(otra, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'otra vez',
        nube: 'otra vez',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      otra.stop();
    },
  );

  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    'lapida PROPIA (FUT + 1) y despues una copia del otro que retira mis relojes (su lapida con FUT) (%s): la re-creacion va por delante de las dos',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConNfut(`u-s233-propia-retirada-${lww}`);
      const last = r.localStore.get('doc');
      r.localStore.delete('doc');
      r.engine.queueDelete('test', 'doc', last);
      await settle(30);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      // El otro aparato tambien borra, con su reloj: una copia suya del doc
      // llega (`retireOwn` se lleva lo que la nube me tomo).
      otro(r.uid, 'doc', lapida('Nfut', r.FUT));
      await settle(30);
      const sello = selloCon(r.engine);
      expect(sello).toBe(r.FUT + 2);
      editar(r.engine, r, 'doc', copia('otra vez', sello));
      await settle(30);
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'otra vez',
        nube: 'otra vez',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      r.engine.stop();
    },
  );
});

describe('revB S2 — dos aparatos sellan X + 1 sobre la misma copia adelantada', () => {
  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    'edicion aqui (X+1, ya en la nube) y edicion del otro con X+1 y otro contenido (%s)',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConNfut(`u-revb-s2-${lww}`);
      editar(
        r.engine,
        r,
        'doc',
        copia('E mio', nextUpdatedAt(reloj(r.localStore.get('doc')))),
      );
      await settle(30);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      // El tercer aparato tambien tenia Nfut y edito sin haber visto E.
      otro(r.uid, 'doc', copia('O del otro', r.FUT + 1));
      await settle(30);
      await reintentar(r.engine, 2);
      const f = foto(r.engine, r, r.uid, 'doc', r.T);
      out(`S2 edicion/edicion ${_n}`, f);
      // MEDIDO: aqui queda lo mio, la nube lo del otro, sin conflicto.
      expect(f).toMatchObject({
        local: 'E mio',
        nube: 'O del otro',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      r.engine.stop();
    },
  );

  it('edicion aqui (X+1) y LAPIDA del otro con X+1: aqui sigue viva, la nube borrada', async () => {
    const r = await telefonoConNfut('u-revb-s2-lap');
    editar(
      r.engine,
      r,
      'doc',
      copia('E mio', nextUpdatedAt(reloj(r.localStore.get('doc')))),
    );
    await settle(30);
    otro(r.uid, 'doc', lapida('Nfut', r.FUT + 1));
    await settle(30);
    await reintentar(r.engine, 2);
    const f = foto(r.engine, r, r.uid, 'doc', r.T);
    out('S2 edicion/lapida', f);
    expect(f).toMatchObject({
      local: 'E mio',
      nube: 'LAPIDA(Nfut)',
      cola: [],
      conflictos: [],
    });
    r.engine.stop();
  });

  it('CONTROL (base): con el sello de antes (Date.now()) la misma carrera se decide por reloj', async () => {
    // Con las reglas de HOY: con LWW el propio sello de la base se niega.
    mockRuleLww = false;
    const r = await telefonoConNfut('u-revb-s2-ctl');
    const t1 = Date.now();
    editar(r.engine, r, 'doc', copia('E mio', t1));
    await settle(30);
    otro(r.uid, 'doc', copia('O del otro', t1 + 2_000));
    await settle(30);
    const f = foto(r.engine, r, r.uid, 'doc', r.T);
    out('S2 control', f);
    // MEDIDO: los dos aparatos atrasados respecto de X se ven: conflicto.
    expect(f).toMatchObject({
      local: 'E mio',
      nube: 'O del otro',
      conflictos: ['doc: mio=E mio suyo=O del otro'],
      sets: ['doc@0:ok'],
    });
    r.engine.stop();
  });

  it.each([
    ['el sello nuevo: los dos X + 1', true],
    ['CONTROL, el sello de la base: cada uno su Date.now()', false],
  ] as const)(
    'orden inverso (reglas de hoy), mi edicion aun en cola cuando llega la del otro, y vuelve la red — %s',
    async (_n, nuevo) => {
      mockRuleLww = false;
      const r = await telefonoConNfut(`u-revb-s2-inv-${nuevo}`);
      r.engine.__setOnlineForTests(false);
      const t1 = Date.now();
      editar(r.engine, r, 'doc', copia('E mio', nuevo ? r.FUT + 1 : t1));
      await settle();
      otro(r.uid, 'doc', copia('O del otro', nuevo ? r.FUT + 1 : t1 + 2_000));
      await settle(30);
      r.engine.__setOnlineForTests(true);
      await settle(30);
      await reintentar(r.engine, 2);
      const f = foto(r.engine, r, r.uid, 'doc', r.T);
      out(`S2 inverso ${_n}`, f);
      if (nuevo) {
        // MEDIDO: lo mio pisa lo del otro en la nube, sin conflicto aqui; el
        // otro aparato (su fila en X + 1) ignora mi copia: quedan distintos.
        expect(f).toMatchObject({
          local: 'E mio',
          nube: 'E mio',
          cola: [],
          conflictos: [],
        });
      } else {
        expect(f.conflictos).toEqual(['doc: mio=E mio suyo=O del otro']);
      }
      r.engine.stop();
    },
  );
});

describe('revB S3 — una negada MARCADA sigue cortando el lote', () => {
  it('tres entradas viejas bajo el piso (N del otro tambien bajo el piso) y una edicion fresca detras', async () => {
    const uid = 'u-revb-s3';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    tel.engine.__setOnlineForTests(false);
    for (const id of ['d1', 'd2', 'd3']) {
      editar(tel.engine, tel, id, copia('W', T - 20 * MIN));
    }
    editar(tel.engine, tel, 'fresca', copia('F', Date.now()));
    await settle();
    for (const id of ['d1', 'd2', 'd3']) {
      otro(uid, id, copia('N', T - 10 * MIN));
    }
    await settle();
    tel.engine.__setOnlineForTests(true);
    await settle(30);
    const pasos: unknown[] = [];
    const paso = (n: string) =>
      pasos.push({
        n,
        fresca: ver(coll(uid).__cloud('fresca')),
        cola: tel.engine.__getQueueForTests().map(q => `${q.id}:${q.attempts}`),
        sets: mockSetAttempts.length,
        lecturas: ['d1', 'd2', 'd3'].map(
          id => coll(uid).doc(id).get.mock.calls.length,
        ),
        lastError: tel.engine.getState().lastError?.slice(0, 20) ?? null,
      });
    paso('tras volver la red');
    for (let i = 1; i <= 4 && coll(uid).__cloud('fresca') === undefined; i++) {
      await tic(tel.engine, 60_000);
      paso(`tic ${i} (+60 s)`);
    }
    out('S3', pasos);
    // MEDIDO: la primera negada (marcada) corta el lote; la fresca espera al
    // flush siguiente (el periodico, 60 s). En la base no subia en 4 tics.
    expect(pasos[0]).toMatchObject({fresca: null, sets: 1});
    expect(pasos[1]).toMatchObject({fresca: 'F'});
    tel.engine.stop();
  });
});

describe('revB S4 — negadas por vieja contra MI propia copia mas nueva (R9-243), varias, con una edicion fresca detras', () => {
  it('tres docs', async () => {
    const uid = 'u-revb-s4';
    const T = Date.now() - 5 * MIN;
    const tel = await telefono(uid, T);
    for (const id of ['d1', 'd2', 'd3']) {
      editar(tel.engine, tel, id, copia('W1 mio', T + 60_000));
    }
    await settle(30);
    tel.engine.__setOnlineForTests(false);
    for (const id of ['d1', 'd2', 'd3']) {
      editar(tel.engine, tel, id, copia('viejo', T - 2 * MIN));
    }
    editar(tel.engine, tel, 'fresca', copia('F', Date.now()));
    await settle();
    tel.engine.__setOnlineForTests(true);
    await settle(30);
    const pasos: unknown[] = [];
    const paso = (n: string) =>
      pasos.push({
        n,
        fresca: ver(coll(uid).__cloud('fresca')),
        cola: tel.engine.__getQueueForTests().map(q => `${q.id}:${q.attempts}`),
        sets: sets(uid),
        dropped: tel.engine.getState().droppedWrites,
        local: ['d1', 'd2', 'd3'].map(id => ver(tel.localStore.get(id))),
      });
    paso('tras volver la red');
    let i = 0;
    while (i < 200 && tel.engine.__getQueueForTests().length > 0) {
      i++;
      await tic(tel.engine, 60_000);
      if (i <= 6 || tel.engine.__getQueueForTests().length === 0) {
        paso(`tic ${i} (+60 s)`);
      }
    }
    out('S4', pasos);
    // MEDIDO: 24 negadas (8 por doc) y 3 avisos; la fresca no sube en el
    // primer tic (sube en el 6; en la base, en el 72); al final lo local
    // vuelve a MI copia de la nube.
    expect(pasos[1]).toMatchObject({fresca: null});
    expect(pasos[pasos.length - 1]).toMatchObject({
      fresca: 'F',
      cola: [],
      sets: {ok: 4, vieja: 24, otra: 0},
      dropped: 3,
      local: ['W1 mio', 'W1 mio', 'W1 mio'],
    });
    tel.engine.stop();
  });
});

describe('revB S5 — el rechazo llega con el take-back A MEDIO manejar (esperando getLocal)', () => {
  it.each([
    ['N fuera de la ventana', 120_000],
    ['N dentro de la ventana', 70_000],
  ] as const)('%s', async (_n, dN) => {
    const uid = `u-revb-s5-${dN}`;
    const T = Date.now() - 5 * MIN;
    let puerta: Promise<void> | null = null;
    let abrir!: () => void;
    const store = new Map<string, SyncEntity<TestEntity>>();
    const f0 = makeAdapter({
      getMaterialFields: () => ['value'],
    });
    const realGetLocal = f0.adapter.getLocal.bind(f0.adapter);
    f0.adapter.getLocal = async (id: string) => {
      if (puerta && id === 'doc') await puerta;
      return realGetLocal(id);
    };
    void store;
    const tel = await telefono(uid, T, f0);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    otro(uid, 'doc', copia('N', T + dN));
    await settle();
    mockRevertFirst = true;
    puerta = new Promise<void>(res => (abrir = res));
    g.soltar();
    await settle(40);
    const f1 = foto(tel.engine, tel, uid, 'doc', T);
    abrir();
    puerta = null;
    await settle(40);
    const f2 = foto(tel.engine, tel, uid, 'doc', T);
    const zTras = ver(coll(uid).__cloud('otro-doc'));
    await reintentar(tel.engine, 1);
    const f3 = foto(tel.engine, tel, uid, 'doc', T);
    out(`S5 ${_n}`, {
      conElTakeBackEsperando: f1,
      trasAbrir: f2,
      otroDocTrasAbrir: zTras ?? null,
      trasUnReintento: f3,
    });
    tel.engine.stop();
  });
});

describe('revB S6 — el rechazo, el take-back a la copia VIEJA de la cache, y N llega despues (orden que el mock de la negada-vieja no produce)', () => {
  it.each([
    ['N dentro de la ventana', 70_000],
    ['N fuera de la ventana', 180_000],
  ] as const)('%s', async (_n, dN) => {
    const r = await telefonoConC0(`u-revb-s6-${dN}`);
    let primera = true;
    mockDenyOther = (_p, id) => {
      if (id !== 'doc' || !primera) return false;
      primera = false;
      return true;
    };
    editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
    await settle(30);
    const f1 = foto(r.engine, r, r.uid, 'doc', r.T);
    otro(r.uid, 'doc', copia('N', r.T + dN));
    await settle(30);
    const f2 = foto(r.engine, r, r.uid, 'doc', r.T);
    await reintentar(r.engine, 2);
    const f3 = foto(r.engine, r, r.uid, 'doc', r.T);
    out(`S6 ${_n}`, {trasElRechazo: f1, trasN: f2, final: f3});
    expect(f3.cola).toEqual([]);
    expect(f3.droppedWrites).toBe(0);
    r.engine.stop();
  });
});

describe('revB S7 — `stop()` y `start()` de la MISMA cuenta con la lectura de la negada en camino', () => {
  it('la lectura vuelve en la sesion siguiente', async () => {
    const r = await wYNBajoElPisoRevB('u-revb-s7');
    let abrir!: () => void;
    const puerta = new Promise<void>(res => (abrir = res));
    mockGetGate = (_p, id) => (id === 'doc' ? puerta : undefined);
    await tic(r.engine, 60_000);
    const f1 = foto(r.engine, r, r.uid, 'doc', r.T);
    r.engine.stop();
    await settle();
    await r.engine.start(r.uid);
    await settle(30);
    const f2 = foto(r.engine, r, r.uid, 'doc', r.T);
    abrir();
    mockGetGate = null;
    await settle(40);
    const f3 = foto(r.engine, r, r.uid, 'doc', r.T);
    const pasos: unknown[] = [];
    for (let i = 1; i <= 4; i++) {
      await tic(r.engine, 60_000);
      const f = foto(r.engine, r, r.uid, 'doc', r.T);
      pasos.push({
        i,
        local: f.local,
        cola: f.cola,
        sets: f.sets,
        lecturas: f.lecturas,
        dropped: f.droppedWrites,
      });
    }
    out('S7', {
      leyendo: {cola: f1.cola, lecturas: f1.lecturas},
      trasStart: {local: f2.local, cola: f2.cola, sets: f2.sets},
      trasVolverLaLectura: {
        local: f3.local,
        cola: f3.cola,
        aplicados: f3.aplicados,
        sets: f3.sets,
      },
      pasos,
    });
    // MEDIDO: la sesion nueva vuelve a negar, vuelve a leer (2 lecturas) y
    // converge. Sin el `deniedWaiting.clear()` de `stop()` (mutacion E15,
    // que ninguna prueba del autor mata) no hay segunda lectura y la entrada
    // sigue a sus ocho negadas con lo local en W.
    const fin = foto(r.engine, r, r.uid, 'doc', r.T);
    expect(fin).toMatchObject({
      local: 'N',
      nube: 'N',
      cola: [],
      droppedWrites: 0,
      lecturas: 2,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 2, otra: 0});
    r.engine.stop();
  });
});

async function wYNBajoElPisoRevB(uid: string) {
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

describe('revB S8 — el rechazo llega con el take-back A MEDIO aplicar (esperando applyRemoteUpsert)', () => {
  it('N fuera de la ventana: la opcion C saca la entrada, y el resto del lote?', async () => {
    const uid = 'u-revb-s8';
    const T = Date.now() - 5 * MIN;
    let puerta: Promise<void> | null = null;
    let abrir!: () => void;
    const f0 = makeAdapter({getMaterialFields: () => ['value']});
    const realUpsert = f0.adapter.applyRemoteUpsert.bind(f0.adapter);
    f0.adapter.applyRemoteUpsert = async (id, data) => {
      if (puerta && id === 'doc') await puerta;
      return realUpsert(id, data);
    };
    const tel = await telefono(uid, T, f0);
    tel.engine.__setOnlineForTests(false);
    editar(tel.engine, tel, 'doc', copia('W', T + 60_000));
    editar(tel.engine, tel, 'otro-doc', copia('Z', T + 61_000));
    await settle();
    const g = enVuelo('doc');
    tel.engine.__setOnlineForTests(true);
    await settle();
    // N vieja para MARK_FIRST (mas de su margen) y fuera de la ventana.
    otro(uid, 'doc', copia('N', T + 180_000));
    await settle();
    mockRevertFirst = true;
    puerta = new Promise<void>(res => (abrir = res));
    g.soltar();
    await settle(40);
    const f1 = foto(tel.engine, tel, uid, 'doc', T);
    abrir();
    puerta = null;
    await settle(40);
    const f2 = foto(tel.engine, tel, uid, 'doc', T);
    out('S8', {
      aMedioAplicar: {cola: f1.cola, lastError: f1.lastError, sets: f1.sets},
      trasAplicar: {
        local: f2.local,
        cola: f2.cola,
        lastError: f2.lastError,
        sets: f2.sets,
        otroDoc: ver(coll(uid).__cloud('otro-doc')),
      },
    });
    // MEDIDO: la entrada negada sale por la opcion C, pero nadie pide el
    // flush que la negacion corto: `otro-doc` espera al periodico.
    expect(f2).toMatchObject({local: 'N', lastError: null});
    expect(f2.cola.map(q => q.id)).toEqual(['otro-doc']);
    expect(coll(uid).__cloud('otro-doc')).toBeUndefined();
    tel.engine.stop();
  });
});

describe('revB S9 — una copia adelantada aplicada DESPUES de anunciar el borrado (`intend`) y antes de borrar la fila', () => {
  it.each([
    [
      'el llamador lee la fila despues del turno (clearHighlight): lastKnown = la copia nueva',
      true,
    ],
    [
      'el llamador tomo la foto antes del intend (favoritos, notas): lastKnown = la copia vieja',
      false,
    ],
  ] as const)('%s', async (_n, leeDespues) => {
    const r = await telefonoConC0(`u-revb-s9-${leeDespues}`);
    const FUT = Date.now() + 10 * MIN;
    const antes = r.localStore.get('doc');
    await r.engine.intend('test', 'doc', true);
    otro(r.uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    const fila = r.localStore.get('doc');
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', leeDespues ? fila : antes);
    await settle(30);
    await reintentar(r.engine, 2);
    const f = foto(r.engine, r, r.uid, 'doc', r.T);
    out(`S9 ${_n}`, {
      local: f.local,
      nube: f.nube,
      relojNube: (reloj(coll(r.uid).__cloud('doc')) ?? 0) - FUT,
      cola: f.cola,
      sets: f.sets,
      dropped: f.droppedWrites,
    });
    if (leeDespues) {
      // MEDIDO: la lapida se sella SOBRE la copia aplicada despues del
      // anuncio (el comentario de `newestClockOf` dice «never»).
      expect(f).toMatchObject({local: null, nube: 'LAPIDA(Nfut)', cola: []});
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(FUT + 1);
    } else {
      // MEDIDO: la lapida sale con el reloj de ahora y `over` = la copia
      // adelantada: negada, no explicada (`over`), y sigue a sus 8 intentos.
      expect(f).toMatchObject({
        local: null,
        nube: 'Nfut',
        cola: [{id: 'doc', v: 'LAPIDA(C0)', attempts: 3, over: 900}],
        droppedWrites: 0,
      });
    }
    r.engine.stop();
  });
});

// -------------------------------------------------------------
// S233 — verificacion de R9-938 (`WriteIntent.seen`)
// -------------------------------------------------------------

describe('S233 — `seen` es del doc (el ULTIMO anuncio), no de cada escritura', () => {
  // VISTO S233 (lectura, medido): con dos anuncios del doc en vuelo y una
  // copia +10 min aplicada ENTRE los dos, el segundo lee esa copia y la deja
  // en `seen`. La lapida del PRIMER llamador (foto antes del intend, como en
  // S9 «favoritos, notas») se sella entonces SOBRE una copia que llego
  // DESPUES de su propio anuncio: sube con FUT + 1 y borra la copia. En S9,
  // con un solo anuncio, esa misma lapida sale con el reloj de ahora y se
  // niega. Antes de R9-938 (738ed2b6 revertido, medido): con el segundo
  // anuncio de una edicion que no escribe, la lapida salia con el reloj de
  // ahora y se negaba (la nube quedaba con Nfut); con un doble borrado, la
  // primera se negaba y la segunda subia con FUT + 1 (`over` de la cola). Es
  // el lado conservador (alguien de este proceso SI vio la copia antes de
  // que se borrara la fila), pero mas ancho que lo que dice `seen`.
  it.each([
    ['el segundo es una edicion que no escribe (`withdraw`)', false],
    [
      'el segundo es otro borrado (doble toque: los dos llamadores borran)',
      true,
    ],
  ] as const)(
    'S233 — dos anuncios en vuelo, una copia entre medio (solo un borrado pone `seen`): %s',
    async (_n, doble) => {
      const r = await telefonoConC0(`u-s233-dos-${doble}`);
      const FUT = Date.now() + 10 * MIN;
      const antes = r.localStore.get('doc');
      await r.engine.intend('test', 'doc', true);
      otro(r.uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(r.localStore.get('doc'))).toBe('Nfut');
      const segundo = r.engine.intendOrWithdraw('test', 'doc', doble);
      await segundo.turn;
      r.engine.__setOnlineForTests(false);
      r.localStore.delete('doc');
      r.engine.queueDelete('test', 'doc', antes);
      await settle();
      // S233 (el revisor de sync): solo un BORRADO pone `seen`. Con el
      // segundo anuncio de una edicion, la lapida del primero ya no se sella
      // sobre la copia que llego despues de su anuncio: sale con el reloj de
      // ahora y se niega, como S9 (la nube conserva Nfut).
      expect(
        r.engine.__getQueueForTests().map(q => reloj(q.data)! - FUT < 0),
      ).toEqual([!doble]);
      if (doble) r.engine.queueDelete('test', 'doc', antes);
      else segundo.withdraw();
      await settle();
      r.engine.__setOnlineForTests(true);
      await settle(30);
      await reintentar(r.engine, 2);
      if (!doble) {
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: null,
          nube: 'Nfut',
        });
        expect(reloj(coll(r.uid).__cloud('doc'))).toBe(FUT);
        r.engine.stop();
        return;
      }
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(C0)',
        cola: [],
        droppedWrites: 0,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(FUT + 2);
      expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      r.engine.stop();
    },
  );

  // R9-938 (S233): sin intencion vieja (la intencion es nueva: `add` sin
  // `prev`), la copia que leyo el anuncio sella la lapida aunque despues
  // llegue otra (+11 min, `copied`): FUT + 1, por DEBAJO de esa otra (como
  // S9, no se sella sobre lo aplicado despues) y negada. Sin el `seen` de la
  // intencion nueva el llamador sin `lastKnown` sellaba con el reloj de
  // ahora: tambien negada; cambia el reloj de la lapida, no el destino.
  it('R9-938 (S233): intencion NUEVA, sin `lastKnown`: la lapida va sobre la fila que leyo el anuncio (FUT + 1), por debajo de la copia aplicada despues (+11 min)', async () => {
    const r = await telefonoConNfut('u-s233-nueva');
    await r.engine.intend('test', 'doc', true);
    otro(r.uid, 'doc', copia('N2', r.FUT + MIN));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('N2');
    r.engine.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc');
    await settle();
    expect(
      r.engine
        .__getQueueForTests()
        .map(q => [
          (q.data as Data).deleted,
          reloj(q.data)! - r.FUT,
          q.over! - r.FUT,
        ]),
    ).toEqual([[true, 1, MIN]]);
    r.engine.__setOnlineForTests(true);
    await settle(30);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'N2',
    });
    r.engine.stop();
  });
});

// -------------------------------------------------------------
// S238 — verificacion de tercero de R9-958 (`verif-R9-958`): el caso que
// el encargo mas temia. Con R9-958, un borrado anunciado SIN lectura deja
// en `seen` la marca de la copia del otro aplicada en la fila. Con dos
// anuncios en vuelo y la copia +10 min ENTRE los dos, la lapida del PRIMER
// llamador (foto antes del intend, como revB S9 «favoritos, notas») se
// sella sobre esa copia, que llego DESPUES de su propio anuncio. Es lo mismo
// que ya hacia un segundo borrado que SI lee la fila (S233, «dos anuncios en
// vuelo… doble»: el lado conservador, alguien de este proceso vio la copia
// antes de que se borrara la fila). Antes de R9-958 (medido con `src/` de
// 0df8351e): la del primero salia con el reloj de ahora (negada) y la del
// segundo con FUT + 1. Un solo anuncio (S9) sigue sin sellar encima.
// -------------------------------------------------------------
describe('S238-verif R9-958 — S233 «dos anuncios en vuelo» con el SEGUNDO borrado sin lectura', () => {
  it('S238-verif: la copia +10 min entre los dos anuncios, el segundo no pudo leer la fila: las dos lapidas van sobre la copia (FUT + 1, FUT + 2), como cuando el segundo SI la lee', async () => {
    const r = await telefonoConC0('u-s238v-dos-sin-lectura');
    const FUT = Date.now() + 10 * MIN;
    const antes = r.localStore.get('doc');
    await r.engine.intend('test', 'doc', true);
    otro(r.uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    jest
      .spyOn(r.adapter, 'getLocal')
      .mockRejectedValueOnce(new Error('lectura'));
    await r.engine.intend('test', 'doc', true);
    r.engine.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.engine.queueDelete('test', 'doc', antes);
    await settle();
    expect(
      r.engine.__getQueueForTests().map(q => reloj(q.data)! - FUT),
    ).toEqual([1]);
    r.engine.queueDelete('test', 'doc', antes);
    await settle();
    r.engine.__setOnlineForTests(true);
    await settle(30);
    await reintentar(r.engine, 2);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(C0)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(FUT + 2);
    expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    r.engine.stop();
  });
});
