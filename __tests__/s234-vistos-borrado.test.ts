/**
 * S234 — los dos VISTOS de sync de la 233 que Victor decidio cerrar
 * (`DOCS/REVIEW_2026-09/detail/VISTOS-SIN-NUMERO.md`, «De la sesion 233»):
 *
 *  - D12-F2 (`R9-939`): un anuncio de borrado que no pudo leer la fila
 *    heredaba el `deleteSeen` de un borrado anterior todavia anunciado, y
 *    la lapida que reconstruye `settleIntents` quedaba por debajo de una
 *    copia adelantada aplicada entre los dos anuncios (la puerta de
 *    `withdraw` no se da: fila VISTO S234);
 *  - el borrado anunciado ANTES de mi edicion (`R9-939`, la familia de
 *    `R9-937`): la lapida reconstruida empataba con mi edicion ya subida
 *    (reloj adelantado) o quedaba POR DEBAJO de ella (reloj en hora).
 *
 * El arnes (hasta la raya «S234») es el de `s231-d2-sondas-sellos.test.ts`
 * (lineas 30-994), sin los `import` ni los ayudantes que aqui no se usan. Los
 * `jest.mock` piden sus variables `mock*` en el mismo archivo: por eso es
 * una copia.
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
// S231 (carril P2) — las sondas. Cada fila MIDE y fija lo medido.
// `S231_VER=1` imprime la foto de cada fila.
// =============================================================

const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

const {INTENTS_STORAGE_KEY} = jest.requireActual<
  typeof import('../src/lib/sync/intents')
>('../src/lib/sync/intents');

const intencionesEnDisco = async (): Promise<Array<Record<string, unknown>>> =>
  JSON.parse((await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]');

const REGLAS = [
  ['reglas de hoy', false],
  ['reglas LWW', true],
] as const;

/** Lo que espera en la cola, con los relojes enteros. */
const enCola = (engine: SyncEngine) =>
  engine.__getQueueForTests().map(q => ({
    id: q.id,
    borrada: (q.data as Data).deleted === true,
    t: reloj(q.data),
    over: q.over,
  }));

// =============================================================
// S234 — las filas. Las «R9-939», vistas fallar con `src/` en `b015a970`;
// la guarda y el VISTO pasan con y sin el arreglo.
// =============================================================

const ahoraReal = Date.now.bind(Date);

/** El arranque del proceso siguiente sobre la misma tienda y el mismo disco:
 *  lo que reconstruye `settleIntents`, y lo que pasa despues. */
async function arrancar(f: Fixture, uid: string) {
  const p2 = new SyncEngine();
  p2.register(f.adapter);
  await p2.start(uid);
  const cola = enCola(p2);
  await settle(30);
  await reintentar(p2, 9);
  return {p2, cola};
}

// -------------------------------------------------------------
// R9-939 (S234, Duet D12-F2) — el borrado que no pudo leer la fila
// -------------------------------------------------------------

describe('R9-939 (S234, Duet D12-F2) — un anuncio de borrado sin lectura sobre otro borrado anunciado', () => {
  /** La fila A (reloj en hora). El primer borrado se anuncia (lee A) y su
   *  llamador sigue en lo suyo (no llego a `queueDelete`). Llega la copia
   *  +10 min del otro aparato (`rebase`: `before` = FUT). El segundo borrado
   *  se anuncia sin poder leer la fila, el llamador la quita y el proceso
   *  muere antes de los dos `queueDelete`. */
  async function dosBorrados(uid: string) {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('A', T - MIN));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('A');
    await tel.engine.intend('test', 'doc', true);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    jest
      .spyOn(tel.adapter, 'getLocal')
      .mockRejectedValueOnce(new Error('lectura'));
    await tel.engine.intend('test', 'doc', true);
    tel.localStore.delete('doc');
    tel.engine.stop();
    await settle();
    return {...tel, T, FUT};
  }

  // Antes (medido, `b015a970`): el segundo anuncio heredaba el `deleteSeen`
  // del primero (A, T - 1 min) y la lapida reconstruida salia con la hora
  // del anuncio, POR DEBAJO de la copia +10 min que estaba en la fila cuando
  // se anuncio. Reglas de hoy: la nube la tomaba y el aparato que escribio
  // Nfut la ignoraba (divergencia callada). LWW: 8 negadas, el aviso
  // (`droppedWrites` 1) y el doc volvia. Ahora el anuncio sin lectura toma la
  // fila mas nueva que la intencion conoce (`before`, FUT): FUT + 1.
  it.each(REGLAS)(
    'R9-939 (S234), el segundo borrado sin lectura y la copia +10 min entre los dos anuncios: la lapida reconstruida va por delante de esa copia (FUT + 1) y la nube la toma — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const uid = `u-s234-d12-${lww}`;
      const r = await dosBorrados(uid);
      const disco = await intencionesEnDisco();
      const {p2, cola} = await arrancar(r, uid);
      // La conducta primero (el reloj de la lapida), la forma en disco despues.
      expect(cola).toEqual([
        {id: 'doc', borrada: true, t: r.FUT + 1, over: r.FUT},
      ]);
      expect(foto(p2, r, uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      expect(disco).toEqual([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          before: r.FUT,
          at: expect.any(Number),
          deleteSeen: r.FUT,
        },
      ]);
      p2.stop();
    },
  );

  // R9-939 (S234): lo mismo cuando el PRIMER anuncio no leyo fila
  // (`deleteSeen` = null, la ronda 3): la copia +10 min llego antes del
  // segundo anuncio, asi que tambien va por delante de ella (FUT + 1), como
  // el camino vivo (el llamador pasa la copia que borra). Con `null` a
  // secas salia con la hora del anuncio, por debajo de esa copia.
  it.each(REGLAS)(
    'R9-939 (S234), el primer borrado anunciado SIN fila, la copia +10 min y el segundo sin lectura: la lapida reconstruida va por delante de esa copia (FUT + 1) — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const uid = `u-s234-d12-null-${lww}`;
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const tel = await telefono(uid, T - 5 * MIN);
      expect(tel.localStore.get('doc')).toBeUndefined();
      await tel.engine.intend('test', 'doc', true);
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
      jest
        .spyOn(tel.adapter, 'getLocal')
        .mockRejectedValueOnce(new Error('lectura'));
      await tel.engine.intend('test', 'doc', true);
      tel.localStore.delete('doc');
      tel.engine.stop();
      await settle();
      expect(await intencionesEnDisco()).toEqual([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          before: FUT,
          at: expect.any(Number),
          deleteSeen: FUT,
        },
      ]);
      const {p2, cola} = await arrancar(tel, uid);
      expect(cola).toEqual([{id: 'doc', borrada: true, t: FUT + 1, over: FUT}]);
      expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
      });
      expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      p2.stop();
    },
  );

  // Guarda (S234): solo un BORRADO sin lectura sube `deleteSeen`. Una
  // EDICION que se une despues de la copia +10 min lo deja como lo leyo el
  // borrado (A): la persona no borro esa copia, y la lapida reconstruida
  // sale con la hora del anuncio, como el camino vivo (`copied`) y como la
  // fila de la ronda 3 («el anuncio del borrado sin fila y la copia +10 min
  // despues», `s231-d2-sondas-sellos`).
  it('R9-939 (S234), guarda: una edicion unida despues de la copia +10 min no sube `deleteSeen`; la lapida reconstruida sale con la hora del anuncio del borrado', async () => {
    mockRuleLww = false;
    const uid = 'u-s234-d12-edicion';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('A', T - MIN));
    await settle(30);
    await tel.engine.intend('test', 'doc', true);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    await tel.engine.intend('test', 'doc');
    tel.localStore.delete('doc');
    tel.engine.stop();
    await settle();
    const disco = await intencionesEnDisco();
    expect(disco).toEqual([
      {
        uid,
        collection: 'test',
        id: 'doc',
        deleted: true,
        before: FUT,
        at: expect.any(Number),
        deleteSeen: T - MIN,
      },
    ]);
    const p2 = new SyncEngine();
    p2.register(tel.adapter);
    await p2.start(uid);
    expect(enCola(p2)).toEqual([
      {id: 'doc', borrada: true, t: disco[0].at, over: FUT},
    ]);
    p2.stop();
  });

  // VISTO S234 (medido): la otra puerta de D12-F2, el primer borrado
  // RETIRADO (`intendOrWithdraw` + `withdraw`), no se da: la copia +10 min
  // escribe la cola y esa escritura olvida la intencion retirada
  // (`covered`), aun con una escritura del disco fallida en medio. Ningun
  // llamador de hoy retira un borrado (`HighlightService` retira una
  // edicion). Lo que queda es otro hueco, anterior a la 233: un anuncio de
  // borrado NUEVO que no pudo leer la fila no tenia ni `before` ni
  // `deleteSeen`, y la lapida reconstruida salia con la hora del anuncio,
  // por debajo de la copia +10 min: la copia ganaba (aqui y en la nube) y el
  // borrado se perdia, sin aviso (`cola`: `t` = `at`; `local` y `nube`:
  // 'Nfut'; ningun `set()`).
  // R9-958 (S238), ARREGLADO: el anuncio que no pudo leer la fila toma la
  // marca de la copia del otro aplicada en ella (`theirsApplied`), que es
  // la que la persona borra, y la deja en `deleteSeen`: FUT + 1.
  it.each(REGLAS)(
    'R9-958 (S238; era VISTO S234), el primer borrado retirado: la intencion se olvida con la copia +10 min; el segundo borrado sin lectura va por delante de esa copia (FUT + 1) y la nube lo toma — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const uid = `u-s234-retirado-${lww}`;
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const tel = await telefono(uid, T - 5 * MIN);
      otro(uid, 'doc', copia('A', T - MIN));
      await settle(30);
      const h = tel.engine.intendOrWithdraw('test', 'doc', true);
      await h.turn;
      h.withdraw();
      jest
        .spyOn(AsyncStorage, 'multiSet')
        .mockRejectedValueOnce(new Error('disco'));
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(await intencionesEnDisco()).toEqual([]);
      jest
        .spyOn(tel.adapter, 'getLocal')
        .mockRejectedValueOnce(new Error('lectura'));
      await tel.engine.intend('test', 'doc', true);
      tel.localStore.delete('doc');
      tel.engine.stop();
      await settle();
      const disco = await intencionesEnDisco();
      expect(disco).toEqual([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          at: expect.any(Number),
          deleteSeen: FUT,
        },
      ]);
      const {p2, cola} = await arrancar(tel, uid);
      expect(cola).toEqual([
        {id: 'doc', borrada: true, t: FUT + 1, over: undefined},
      ]);
      expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(uid).__cloud('doc'))).toBe(FUT + 1);
      expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      p2.stop();
    },
  );
});

// -------------------------------------------------------------
// R9-958 (S238) — un borrado anunciado SIN poder leer la fila
// -------------------------------------------------------------

describe('R9-958 (S238) — un borrado anunciado sin poder leer la fila, con una intencion NUEVA', () => {
  type Caso = {
    /** Cuanto adelanta el reloj del otro aparato. */
    fut: number;
    /** La copia adelantada llega antes o despues del anuncio. */
    copia: 'antes' | 'despues';
    /** `stop`: el proceso se cierra en orden; `real`: muere (el disco es
     *  el de antes de `stop()`); `vivo`: sigue y llama a `queueDelete`. */
    fin: 'stop' | 'real' | 'vivo';
    /** La fila de antes: la copia A del otro (con su marca), mi edicion
     *  acusada (sin marca), o mi edicion ANUNCIADA y sin escribir todavia
     *  (el borrado se une a esa intencion, que no tiene `deleteSeen`). */
    fila?: 'suya' | 'mia' | 'mia-anunciada';
    /** El anuncio se hace con la sesion cerrada. */
    sinSesion?: boolean;
  };

  /**
   * La fila es A (T - 1 min). Con `copia: 'antes'`, el otro aparato escribe
   * Nfut (su reloj adelantado) y se aplica: es la fila que la persona ve y
   * borra. El borrado se anuncia sin poder leer la fila. Con `copia:
   * 'despues'`, Nfut llega ahora: la persona no la vio. El llamador quita la
   * fila y el proceso termina (o sigue, `vivo`).
   */
  async function sinLectura(uid: string, lww: boolean, c: Caso) {
    mockRuleLww = lww;
    const T = Date.now();
    const FUT = T + c.fut;
    const tel = await telefono(uid, T - 5 * MIN);
    if (c.fila === 'mia') {
      editar(tel.engine, tel, 'doc', copia('A', T - MIN));
    } else {
      otro(uid, 'doc', copia('A', T - MIN));
    }
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('A');
    expect(tel.engine.__getQueueForTests()).toEqual([]);
    if (c.fila === 'mia-anunciada') await tel.engine.intend('test', 'doc');
    if (c.copia === 'antes') {
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    }
    if (c.sinSesion) {
      tel.engine.stop();
      await settle();
    }
    jest
      .spyOn(tel.adapter, 'getLocal')
      .mockRejectedValueOnce(new Error('lectura'));
    await tel.engine.intend('test', 'doc', true);
    if (c.copia === 'despues') {
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    }
    const disco = await intencionesEnDisco();
    tel.localStore.delete('doc');
    if (c.fin === 'vivo') {
      tel.engine.queueDelete('test', 'doc');
      const cola = enCola(tel.engine);
      await settle(30);
      await reintentar(tel.engine, 9);
      return {tel, p: tel.engine, T, FUT, disco, cola};
    }
    const antes =
      c.fin === 'real'
        ? await AsyncStorage.multiGet(await AsyncStorage.getAllKeys())
        : null;
    tel.engine.stop();
    await settle();
    if (antes) {
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(
        antes.filter((p): p is [string, string] => p[1] !== null),
      );
    }
    const {p2, cola} = await arrancar(tel, uid);
    return {tel, p: p2, T, FUT, disco, cola};
  }

  const FINES = [
    ['el proceso se cierra', 'stop', 10 * MIN],
    ['el proceso muere', 'real', 10 * MIN],
    ['el proceso muere, el reloj del otro +2 h', 'real', 2 * HOUR],
  ] as const;

  // La copia adelantada estaba en la fila al anunciar el borrado: la persona
  // la borro. Antes (medido en `0df8351e`, las seis): la intencion en disco
  // no llevaba ningun reloj de la fila, la lapida reconstruida salia con la
  // hora del anuncio, la copia entregada de nuevo la sacaba de la cola y el
  // doc volvia aqui, sin `set()` y sin aviso. La marca de la copia ya estaba
  // en disco al morir (tambien a +2 h, fuera de `MARK_FIRST_MS`).
  describe.each(REGLAS)(
    'la copia adelantada llega ANTES del anuncio — %s',
    (_n, lww) => {
      it.each(FINES)(
        '%s: la lapida reconstruida va por delante de esa copia (FUT + 1), la nube la toma y el doc no vuelve',
        async (_m, fin, fut) => {
          const uid = `u-s238-antes-${fin}-${fut}-${lww}`;
          const r = await sinLectura(uid, lww, {fut, copia: 'antes', fin});
          expect(r.disco).toEqual([
            {
              uid,
              collection: 'test',
              id: 'doc',
              deleted: true,
              at: expect.any(Number),
              deleteSeen: r.FUT,
            },
          ]);
          expect(r.cola).toEqual([
            {id: 'doc', borrada: true, t: r.FUT + 1, over: undefined},
          ]);
          expect(foto(r.p, r.tel, uid, 'doc', r.T)).toMatchObject({
            local: null,
            nube: 'LAPIDA(Nfut)',
            cola: [],
            conflictos: [],
            droppedWrites: 0,
            lastError: null,
          });
          expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
          expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
          r.p.stop();
        },
      );

      // CONTROL (pasa con y sin el arreglo): el camino vivo ya sellaba sobre
      // la marca (`newestClockOf`).
      it('CONTROL, el proceso vive (`queueDelete`): FUT + 1', async () => {
        const uid = `u-s238-antes-vivo-${lww}`;
        const r = await sinLectura(uid, lww, {
          fut: 10 * MIN,
          copia: 'antes',
          fin: 'vivo',
        });
        expect(r.cola).toEqual([
          {id: 'doc', borrada: true, t: r.FUT + 1, over: r.FUT},
        ]);
        expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
        expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
        r.p.stop();
      });
    },
  );

  // La copia adelantada llega DESPUES del anuncio: la persona no la vio, y
  // el camino vivo no sella sobre ella (`copied`; la ronda 2 de `R9-939`).
  // Antes (medido en `0df8351e`): sin `deleteSeen`, el arranque tomaba la
  // intencion por una de antes del campo y caia a `before`, que `rebase`
  // ya habia movido a FUT: la lapida salia en FUT + 1 y borraba en todos
  // lados, sin aviso, una copia que nadie eligio borrar. Ahora el anuncio
  // deja `deleteSeen` (la marca de A, o `null` si la fila era mia) y el
  // arranque hace lo mismo que el camino vivo: la hora del anuncio.
  describe.each([
    ['la fila era la copia A del otro', 'suya'],
    ['la fila era mi edicion acusada (sin marca)', 'mia'],
    [
      'unido a mi edicion anunciada (una intencion sin `deleteSeen`)',
      'mia-anunciada',
    ],
  ] as const)(
    'la copia adelantada llega DESPUES del anuncio; %s',
    (_n, fila) => {
      const visto = (T: number) => (fila === 'mia' ? null : T - MIN);

      it.each([
        ['el proceso se cierra', 'stop'],
        ['el proceso muere', 'real'],
      ] as const)(
        '%s, reglas de hoy: la lapida reconstruida sale con la hora del anuncio, por debajo de esa copia, como el camino vivo',
        async (_m, fin) => {
          const uid = `u-s238-despues-${fila}-${fin}-hoy`;
          const r = await sinLectura(uid, false, {
            fut: 10 * MIN,
            copia: 'despues',
            fin,
            fila,
          });
          expect(r.disco).toEqual([
            {
              uid,
              collection: 'test',
              id: 'doc',
              deleted: true,
              before: r.FUT,
              at: expect.any(Number),
              deleteSeen: visto(r.T),
            },
          ]);
          const at = r.disco[0].at as number;
          expect(at).toBeLessThan(r.FUT);
          expect(r.cola).toEqual([
            {id: 'doc', borrada: true, t: at, over: r.FUT},
          ]);
          expect(reloj(coll(uid).__cloud('doc'))).toBe(at);
          expect(sets(uid)).toMatchObject({vieja: 0, otra: 0});
          r.p.stop();
        },
      );

      it('el proceso muere, reglas LWW: la lapida se niega (el aviso) y la copia que la persona no vio sigue', async () => {
        const uid = `u-s238-despues-${fila}-real-lww`;
        const r = await sinLectura(uid, true, {
          fut: 10 * MIN,
          copia: 'despues',
          fin: 'real',
          fila,
        });
        const at = r.disco[0].at as number;
        expect(r.cola).toEqual([
          {id: 'doc', borrada: true, t: at, over: r.FUT},
        ]);
        expect(foto(r.p, r.tel, uid, 'doc', r.T)).toMatchObject({
          local: 'Nfut',
          nube: 'Nfut',
          cola: [],
          droppedWrites: 1,
        });
        expect(sets(uid)).toMatchObject({vieja: 8, otra: 0});
        r.p.stop();
      });

      // CONTROL (pasa con y sin el arreglo): lo que hace el camino vivo.
      it('CONTROL, el proceso vive (`queueDelete`), LWW: la lapida sale con el reloj de ahora, se niega y la copia sigue', async () => {
        const uid = `u-s238-despues-${fila}-vivo-lww`;
        const r = await sinLectura(uid, true, {
          fut: 10 * MIN,
          copia: 'despues',
          fin: 'vivo',
          fila,
        });
        expect(r.cola).toHaveLength(1);
        expect(r.cola[0].t).toBeLessThan(r.FUT);
        expect(foto(r.p, r.tel, uid, 'doc', r.T)).toMatchObject({
          local: 'Nfut',
          nube: 'Nfut',
          droppedWrites: 1,
        });
        r.p.stop();
      });
    },
  );

  // HUECO, fijado como esta: sin sesion el motor no tiene marcas (`stop()`
  // las vacia; `newestClockOf` tampoco las mira) y el anuncio deja
  // `deleteSeen` en `null`: la lapida reconstruida sale con la hora del
  // anuncio y la copia adelantada vuelve, como antes de `R9-958`. El camino
  // vivo sin sesion hace lo mismo.
  it('HUECO R9-958 (S238), el anuncio con la sesion cerrada: sin marca, `deleteSeen` es `null`, la lapida sale con la hora del anuncio y la copia adelantada vuelve sin aviso', async () => {
    const uid = 'u-s238-sin-sesion';
    const r = await sinLectura(uid, true, {
      fut: 10 * MIN,
      copia: 'antes',
      fin: 'stop',
      sinSesion: true,
    });
    expect(r.disco).toEqual([
      {
        uid,
        collection: 'test',
        id: 'doc',
        deleted: true,
        at: expect.any(Number),
        deleteSeen: null,
      },
    ]);
    expect(r.cola).toEqual([
      {id: 'doc', borrada: true, t: r.disco[0].at, over: undefined},
    ]);
    expect(foto(r.p, r.tel, uid, 'doc', r.T)).toMatchObject({
      local: 'Nfut',
      nube: 'Nfut',
      cola: [],
      droppedWrites: 0,
    });
    expect(sets(uid)).toEqual({ok: 0, vieja: 0, otra: 0});
    r.p.stop();
  });
});

// -------------------------------------------------------------
// R9-939 (S234) — el borrado anunciado ANTES de mi edicion
// -------------------------------------------------------------

describe('R9-939 (S234) — el borrado anunciado ANTES de mi edicion, que sube antes de que muera el proceso', () => {
  /** El borrado se anuncia sobre la fila A (`at` = t1, `deleteSeen` = A);
   *  mi edicion se anuncia despues, se escribe con la hora de despues
   *  (t1 + 2 s, el reloj EN HORA) y se manda; el llamador del borrado quita
   *  la fila y el proceso muere antes de `queueDelete`. `enVuelo`: el
   *  servidor toma mi edicion pero el proceso muere antes del acuse (la cola
   *  en disco todavia la tiene). */
  async function borradoAntesDeMiEdicion(uid: string, enVueloAlMorir: boolean) {
    let ahora = ahoraReal();
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => ahora);
    const T = ahora;
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('A', T - MIN));
    await settle(30);
    await tel.engine.intend('test', 'doc', true);
    ahora += 1000;
    await tel.engine.intend('test', 'doc');
    ahora += 1000;
    const E = ahora;
    const vuelo = enVueloAlMorir ? enVuelo('doc') : null;
    editar(tel.engine, tel, 'doc', copia('E mio', E));
    await settle(30);
    tel.localStore.delete('doc');
    // El proceso muere: nada de lo que escribiria despues llega al disco (ni
    // lo que `stop()` anota de la escritura en vuelo, ni la cola sin ella al
    // oir el acuse). El servidor si la toma.
    const muerto = vuelo
      ? await AsyncStorage.multiGet(await AsyncStorage.getAllKeys())
      : null;
    tel.engine.stop();
    await settle();
    if (vuelo && muerto) {
      vuelo.soltar();
      await settle(30);
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(
        muerto.filter((p): p is [string, string] => p[1] !== null),
      );
    }
    expect(ver(coll(uid).__cloud('doc'))).toBe('E mio');
    expect(reloj(coll(uid).__cloud('doc'))).toBe(E);
    ahora += 1000;
    return {...tel, T, E, spy};
  }

  // Antes (medido, `b015a970`): la lapida reconstruida se sellaba sobre
  // `deleteSeen` (A) con la hora del anuncio del borrado: t1, POR DEBAJO de
  // mi edicion ya subida (E = t1 + 2 s). Reglas de hoy: la nube la tomaba y
  // un aparato que aplico mi edicion la ignoraba. LWW: negada, el aviso y el
  // doc volvia. Con el reloj adelantado era el empate FUT + 1 (la fila de
  // `s231-d2-sondas-sellos`). Ahora tambien sobre lo mio que el servidor
  // tomo (`recentAcked`) o que la cola todavia tiene: E + 1, como el camino
  // vivo (`queueDelete`).
  it.each([
    ['acusada', false, false],
    ['acusada', true, false],
    ['en vuelo al morir', false, true],
    ['en vuelo al morir', true, true],
  ] as const)(
    'R9-939 (S234), reloj en hora, mi edicion %s (LWW %s): la lapida reconstruida va por delante de mi edicion (E + 1) y la nube la toma',
    async (_n, lww, vuelo) => {
      mockRuleLww = lww;
      const uid = `u-s234-inverso-${lww}-${vuelo}`;
      const r = await borradoAntesDeMiEdicion(uid, vuelo);
      try {
        const disco = await intencionesEnDisco();
        expect(disco).toEqual([
          {
            uid,
            collection: 'test',
            id: 'doc',
            deleted: true,
            before: r.T - MIN,
            at: r.T,
            deleteSeen: r.T - MIN,
          },
        ]);
        const p2 = new SyncEngine();
        p2.register(r.adapter);
        await p2.start(uid);
        expect(enCola(p2)).toEqual([
          // En vuelo: la entrada de mi edicion seguia en la cola en disco, y la
          // lapida toma su lugar (y su `over`, la fila A).
          {
            id: 'doc',
            borrada: true,
            t: r.E + 1,
            over: vuelo ? r.T - MIN : undefined,
          },
        ]);
        await settle(30);
        expect(foto(p2, r, uid, 'doc', r.T)).toMatchObject({
          local: null,
          nube: 'LAPIDA(E mio)',
          cola: [],
          droppedWrites: 0,
          lastError: null,
        });
        expect(reloj(coll(uid).__cloud('doc'))).toBe(r.E + 1);
        expect(sets(uid)).toMatchObject({vieja: 0, otra: 0});
        p2.stop();
      } finally {
        r.spy.mockRestore();
      }
    },
  );
});

// -------------------------------------------------------------
// S238 — verificacion de tercero de R9-958 (`verif-R9-958`). Filas que
// matan mutantes que las del autor dejaban vivos, y dos HUECOS medidos.
// -------------------------------------------------------------

describe('S238-verif R9-958 — un borrado anunciado sin poder leer la fila: lo que las filas del autor no miraban', () => {
  // Mata el revert de `seen` en la intencion NUEVA (`add`, `{seen: mark}`)
  // por conducta (antes solo la forma, en `s238-…-intents`). La copia
  // adelantada Nfut en la fila, el borrado anunciado sin lectura y OTRA
  // copia (N2, +11 min) aplicada DESPUES del anuncio (`copied`: el camino
  // vivo deja fuera `before` y la marca). `queueDelete` sin lastKnown sella
  // sobre la marca que el anuncio leyo (FUT + 1), por DEBAJO de N2, como el
  // anuncio que SI lee la fila (`s230-r9-126-revB-sondas`, «R9-938 (S233):
  // intencion NUEVA, sin lastKnown»). Sin el `seen`, la hora de ahora.
  it('S238-verif: intencion NUEVA sin lectura, Nfut en la fila y N2 (+11 min) aplicada despues del anuncio: `queueDelete` sin lastKnown va sobre la marca leida al anunciar (FUT + 1), por debajo de N2, como el anuncio que lee', async () => {
    mockRuleLww = true;
    const uid = 'u-s238v-seen-nueva';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    jest
      .spyOn(tel.adapter, 'getLocal')
      .mockRejectedValueOnce(new Error('lectura'));
    await tel.engine.intend('test', 'doc', true);
    otro(uid, 'doc', copia('N2', FUT + MIN));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('N2');
    expect(await intencionesEnDisco()).toEqual([
      {
        uid,
        collection: 'test',
        id: 'doc',
        deleted: true,
        before: FUT + MIN,
        at: expect.any(Number),
        deleteSeen: FUT,
      },
    ]);
    tel.engine.__setOnlineForTests(false);
    tel.localStore.delete('doc');
    tel.engine.queueDelete('test', 'doc');
    await settle();
    expect(enCola(tel.engine)).toEqual([
      {id: 'doc', borrada: true, t: FUT + 1, over: FUT + MIN},
    ]);
    tel.engine.stop();
  });

  // Mata «la marca de `marksSeen`» (la vista en ESTA sesion) en vez de
  // `theirsApplied`: la copia adelantada se aplico en el proceso ANTERIOR
  // (su marca se lee del disco al arrancar, `loadMarks`) y en este la
  // lectura de la fila falla desde el arranque (la entrega de esa copia no
  // llega a `marksSeen`) hasta el anuncio. El proceso muere antes de
  // `queueDelete`: la lapida reconstruida va por delante de esa copia
  // (FUT + 1), como iria la del camino vivo (`newestClockOf` mira
  // `theirsApplied`). Con `marksSeen`: `deleteSeen` null, la hora del
  // anuncio, y la copia que la persona borro volvia sin aviso.
  it('S238-verif: la copia adelantada aplicada en el proceso ANTERIOR (su marca, del disco) y la fila ilegible desde el arranque hasta el anuncio: la lapida reconstruida va por delante (FUT + 1) y el doc no vuelve', async () => {
    mockRuleLww = true;
    const uid = 'u-s238v-marca-disco';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    tel.engine.stop();
    await settle();
    const lectura = jest
      .spyOn(tel.adapter, 'getLocal')
      .mockRejectedValue(new Error('lectura'));
    const p1 = new SyncEngine();
    p1.register(tel.adapter);
    await p1.start(uid);
    await settle(30);
    await p1.intend('test', 'doc', true);
    lectura.mockRestore();
    const disco = await intencionesEnDisco();
    expect(disco).toEqual([
      {
        uid,
        collection: 'test',
        id: 'doc',
        deleted: true,
        at: expect.any(Number),
        deleteSeen: FUT,
      },
    ]);
    tel.localStore.delete('doc');
    p1.stop();
    await settle();
    const {p2, cola} = await arrancar(tel, uid);
    expect(cola).toEqual([
      {id: 'doc', borrada: true, t: FUT + 1, over: undefined},
    ]);
    expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
    p2.stop();
  });

  // Mata la guarda de `noteIntent` quitada o sin comparar la cuenta
  // (`this.uid !== null` solo): el anuncio de A espera su lectura de la fila
  // (que falla) mientras la sesion pasa a B, que tiene la marca de SU copia
  // del mismo doc (+30 min). Con la guarda, la intencion de A no lleva nada
  // de B (`deleteSeen` null) y la lapida que reconstruye el arranque de A
  // sale con la hora del anuncio. Sin ella, `deleteSeen` = la marca de B y la
  // lapida de A salia con el reloj de B + 1 (invariante 3: nada cruza
  // cuentas).
  it('S238-verif: el anuncio de A espera su lectura mientras la sesion pasa a B (con la marca de su copia del mismo doc): la intencion de A no lleva la marca de B y su lapida reconstruida sale con la hora del anuncio', async () => {
    mockRuleLww = true;
    const A = 'u-s238v-cuenta-a';
    const B = 'u-s238v-cuenta-b';
    const T = Date.now();
    const FUTB = T + 30 * MIN;
    const tel = await telefono(B, T - 5 * MIN);
    otro(B, 'doc', copia('NB', FUTB));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('NB');
    tel.engine.stop();
    await settle();
    await AsyncStorage.setItem(`@sync_first_push_done:${A}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', A),
      String(T - 5 * MIN),
    );
    await tel.engine.start(A);
    await settle(30);
    let soltar!: () => void;
    const puerta = new Promise<void>(r => (soltar = r));
    jest.spyOn(tel.adapter, 'getLocal').mockImplementationOnce(async () => {
      await puerta;
      throw new Error('lectura');
    });
    const anuncio = tel.engine.intend('test', 'doc', true);
    await settle();
    tel.engine.stop();
    await settle();
    await tel.engine.start(B);
    await settle(30);
    soltar();
    await anuncio;
    await settle();
    expect(await intencionesEnDisco()).toEqual([
      {
        uid: A,
        collection: 'test',
        id: 'doc',
        deleted: true,
        at: expect.any(Number),
        deleteSeen: null,
      },
    ]);
    const at = (await intencionesEnDisco())[0].at as number;
    tel.engine.stop();
    await settle();
    tel.localStore.delete('doc');
    const p2 = new SyncEngine();
    p2.register(tel.adapter);
    await p2.start(A);
    expect(enCola(p2)).toEqual([
      {id: 'doc', borrada: true, t: at, over: undefined},
    ]);
    p2.stop();
  });

  // Mata «la marca leida en `noteIntent` ANTES de `getLocal`» (pasada como
  // valor): la copia adelantada se aplica MIENTRAS el anuncio espera su
  // lectura de la fila (que falla). Sin intencion en la lista, `rebase` no
  // se entera; la marca si, y el camino vivo sella sobre ella
  // (`newestClockOf`: sin `copied`). El arranque hace lo mismo (FUT + 1).
  // Leida antes, `deleteSeen` era la marca de A y la lapida reconstruida
  // salia con la hora del anuncio: la copia volvia, sin aviso.
  // OJO: es una copia que llego DURANTE el anuncio (la persona tocaba
  // «borrar» sobre A); vivo y arranque sellan los dos sobre ella.
  it.each([
    ['el proceso vive (`queueDelete`)', 'vivo'],
    ['el proceso muere', 'muere'],
  ] as const)(
    'S238-verif: la copia adelantada se aplica mientras el anuncio espera su lectura (que falla); %s: la lapida va por delante de esa copia (FUT + 1)',
    async (_n, fin) => {
      mockRuleLww = true;
      const uid = `u-s238v-copia-durante-${fin}`;
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const tel = await telefono(uid, T - 5 * MIN);
      otro(uid, 'doc', copia('A', T - MIN));
      await settle(30);
      let soltar!: () => void;
      const puerta = new Promise<void>(r => (soltar = r));
      jest.spyOn(tel.adapter, 'getLocal').mockImplementationOnce(async () => {
        await puerta;
        throw new Error('lectura');
      });
      const anuncio = tel.engine.intend('test', 'doc', true);
      await settle();
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
      soltar();
      await anuncio;
      expect(await intencionesEnDisco()).toEqual([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          at: expect.any(Number),
          deleteSeen: FUT,
        },
      ]);
      tel.localStore.delete('doc');
      if (fin === 'vivo') {
        tel.engine.__setOnlineForTests(false);
        tel.engine.queueDelete('test', 'doc');
        expect(enCola(tel.engine)).toEqual([
          {id: 'doc', borrada: true, t: FUT + 1, over: FUT},
        ]);
        tel.engine.stop();
        return;
      }
      tel.engine.stop();
      await settle();
      const {p2, cola} = await arrancar(tel, uid);
      expect(cola).toEqual([
        {id: 'doc', borrada: true, t: FUT + 1, over: undefined},
      ]);
      expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
      });
      expect(reloj(coll(uid).__cloud('doc'))).toBe(FUT + 1);
      p2.stop();
    },
  );

  // HUECO S238-verif (igual que el camino vivo; anterior a R9-958 en el
  // vivo, R9-958 lo lleva al arranque). La marca se escribe al disco ANTES
  // de aplicar la copia (`MARK_FIRST_MS`); el proceso muere en medio: la
  // copia Nfut (+5 min) nunca estuvo en la fila (A), pero su marca se lee al
  // arrancar (`loadMarks`). En este proceso la copia no se puede aplicar
  // (la entrega la retiene) y la persona borra A con la lectura de la fila
  // fallida. Vivo o muerto, la lapida va por delante de Nfut (FUT + 1): la
  // nube la toma y Nfut, que nadie vio aqui, se borra en todos lados, sin
  // aviso. El camino vivo ya lo hacia (`newestClockOf` mira `theirsApplied`,
  // no `marksSeen`); el arranque queda IGUAL, no peor. Fijado como esta.
  it.each([
    ['el proceso vive (`queueDelete`)', 'vivo'],
    ['el proceso muere', 'muere'],
  ] as const)(
    'HUECO S238-verif: la marca en disco de una copia que nunca se aplico (MARK_FIRST, el proceso murio en medio) y el borrado sin lectura de la fila de antes; %s: la lapida va por delante de esa copia (FUT + 1) y la borra en todos lados',
    async (_n, fin) => {
      mockRuleLww = true;
      const uid = `u-s238v-marca-sin-copia-${fin}`;
      const T = Date.now();
      const FUT = T + 5 * MIN;
      const f = makeAdapter({getMaterialFields: () => ['value']});
      const real = f.adapter.applyRemoteUpsert.bind(f.adapter);
      let puerta: Promise<void> | null = null;
      let falla = false;
      f.adapter.applyRemoteUpsert = async (id, data) => {
        if (id === 'doc' && puerta) await puerta;
        if (id === 'doc' && falla) throw new Error('no se aplica');
        return real(id, data);
      };
      const tel = await telefono(uid, T - 5 * MIN, f);
      otro(uid, 'doc', copia('A', T - MIN));
      await settle(30);
      expect(ver(f.localStore.get('doc'))).toBe('A');
      let soltar!: () => void;
      puerta = new Promise<void>(r => (soltar = r));
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      // El proceso muere aqui: la marca de Nfut en disco, la copia sin aplicar.
      const muerto = await AsyncStorage.multiGet(
        await AsyncStorage.getAllKeys(),
      );
      expect(
        JSON.parse(
          muerto.find(p => p[0] === `@sync_marks:${uid}`)?.[1] ?? '{}',
        ),
      ).toMatchObject({theirs: {'test\u0000doc': FUT}});
      falla = true;
      puerta = null;
      soltar();
      tel.engine.stop();
      await settle();
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(
        muerto.filter((p): p is [string, string] => p[1] !== null),
      );
      const p1 = new SyncEngine();
      p1.register(f.adapter);
      await p1.start(uid);
      await settle(30);
      expect(ver(f.localStore.get('doc'))).toBe('A');
      p1.__setOnlineForTests(false);
      jest
        .spyOn(f.adapter, 'getLocal')
        .mockRejectedValueOnce(new Error('lectura'));
      await p1.intend('test', 'doc', true);
      expect((await intencionesEnDisco())[0]).toMatchObject({
        deleted: true,
        deleteSeen: FUT,
      });
      f.localStore.delete('doc');
      let p: SyncEngine = p1;
      if (fin === 'vivo') {
        p1.queueDelete('test', 'doc');
        expect(enCola(p1)).toEqual([
          {id: 'doc', borrada: true, t: FUT + 1, over: undefined},
        ]);
        falla = false;
        p1.__setOnlineForTests(true);
        await settle(30);
        await reintentar(p1, 9);
      } else {
        const antes = await AsyncStorage.multiGet(
          await AsyncStorage.getAllKeys(),
        );
        p1.stop();
        await settle();
        await AsyncStorage.clear();
        await AsyncStorage.multiSet(
          antes.filter((q): q is [string, string] => q[1] !== null),
        );
        falla = false;
        const r = await arrancar(tel, uid);
        expect(r.cola).toEqual([
          {id: 'doc', borrada: true, t: FUT + 1, over: undefined},
        ]);
        p = r.p2;
      }
      expect(foto(p, tel, uid, 'doc', T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
        aplicados: ['A'],
      });
      expect(reloj(coll(uid).__cloud('doc'))).toBe(FUT + 1);
      p.stop();
    },
  );
});
