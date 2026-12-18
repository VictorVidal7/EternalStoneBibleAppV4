/**
 * S238 (verificador tercero) — R9-957 (`0df8351e`): `ownClock` de
 * `settleIntents` suma `ownStamps` (mi edicion acusada mientras el doc era un
 * conflicto). Filas que matan los mutantes que sobrevivian a las del autor
 * (`s235-sonda-vistos.test.ts`, bloque «S235 V1 — R9-957»):
 *
 *  - de varios sellos de la tabla, el MAYOR (no el ultimo ni el primero);
 *  - un sello igual a `at` (mi lapida acusada con el doc en conflicto) no
 *    sube la reconstruida: el filtro `> intent.at` (no `>=`, no sin filtro);
 *  - otro doc u otra coleccion con sellos mas altos no la suben;
 *  - con la lista de conflictos ilegible (`R9-208`) la tabla se carga igual;
 *  - la guarda `ownStampsUid === uid`: un `stop()` + `start()` de la misma
 *    cuenta mientras el attach lee el disco (el parpadeo de arranque, `R9-37`)
 *    deja en memoria la tabla de la cuenta ANTERIOR cuando se sella;
 *
 * y dos HUECOS medidos (conducta de hoy, sin arreglar): ese mismo parpadeo
 * sin cuenta anterior sella sin la tabla propia, y el set de retenidos
 * ilegible deja la tabla sin leer; en los dos la lapida sale con la hora del
 * anuncio, por debajo de mi edicion.
 *
 * El disco se siembra a mano (lo que un proceso que murio deja: la intencion
 * del borrado, el set de retenidos, la lista de conflictos y la tabla de
 * `ownStamps`) y se mira la lapida que el arranque pone en la cola.
 *
 * El arnes (hasta la raya «VERIF S238») es el de
 * `s234-verif-borrado-intend.test.ts` (lineas 20-850): los `jest.mock` piden
 * sus variables `mock*` en el mismo archivo, por eso es una copia.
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
import {
  SyncEngine,
  cursorStorageKey,
  unsettledStorageKey,
} from '../src/lib/sync/SyncEngine';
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

const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

const {INTENTS_STORAGE_KEY} = jest.requireActual<
  typeof import('../src/lib/sync/intents')
>('../src/lib/sync/intents');

const intencionesEnDisco = async (): Promise<Array<Record<string, unknown>>> =>
  JSON.parse((await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]');

/** Lo que espera en la cola, con los relojes enteros. */
const enCola = (engine: SyncEngine) =>
  engine.__getQueueForTests().map(q => ({
    id: q.id,
    borrada: (q.data as Data).deleted === true,
    t: reloj(q.data),
    over: q.over,
  }));

const ahoraReal = Date.now.bind(Date);
// =============================================================
// VERIF S234 (tercero) — las filas
// =============================================================

/** La cuenta `uid` ya sincronizo en este aparato (sin subida inicial). */
async function cuentaLista(uid: string, cursor: number): Promise<void> {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
}

// =============================================================
// VERIF S238 (tercero) — R9-957: las filas
// =============================================================

const SEG = 1000;

/** Lo privado del motor que estas filas miran. */
interface Privado957 {
  ownStamps: Map<string, Map<string, number[]>>;
  ownStampsUid: Map<string, string>;
}
const priv = (e: SyncEngine) => e as unknown as Privado957;

/** El mock de `AsyncStorage.getItem` (ya es un `jest.fn`: se le cambia la
 *  implementacion y se le repone la de antes, como en `s235-sonda-vistos`). */
const getItemMock = AsyncStorage.getItem as jest.MockedFunction<
  (k: string) => Promise<string | null>
>;

/** Cambia `getItem` para la clave `clave` mientras corre `fn`: `'falla'` la
 *  rechaza; `'retiene'` deja cada lectura en una puerta (`puertas`). */
async function conLectura<R>(
  clave: string,
  modo: 'falla' | 'retiene',
  fn: (puertas: Array<() => void>) => Promise<R>,
): Promise<R> {
  const leer = getItemMock.getMockImplementation();
  if (!leer) throw new Error('el mock de AsyncStorage.getItem cambio');
  const puertas: Array<() => void> = [];
  getItemMock.mockImplementation(k => {
    if (k !== clave) return leer(k);
    if (modo === 'falla') return Promise.reject(new Error('disco'));
    return new Promise<string | null>(res => puertas.push(() => res(leer(k))));
  });
  try {
    return await fn(puertas);
  } finally {
    getItemMock.mockImplementation(leer);
  }
}

const ownKey = (col: string, uid: string) => `@sync_own_${col}:${uid}`;
const conflictedKey = (col: string, uid: string) =>
  `@sync_conflicted_${col}:${uid}`;

/**
 * Lo que deja en disco un proceso de `uid` que murio (el escenario de
 * `R9-957`): el borrado de `doc` anunciado en `T` sobre la fila M
 * (`deleteSeen` = M = T - 20 s; la fila ya no esta), y, por coleccion, el set
 * de retenidos, la lista de conflictos y la tabla de `ownStamps`.
 */
async function sembrar(
  uid: string,
  T: number,
  porColeccion: Record<
    string,
    {held: string[]; conflictos: string[]; own: Record<string, number[]>}
  >,
  intencion: Record<string, unknown> | null = {},
): Promise<void> {
  const M = T - 20 * SEG;
  if (intencion) {
    const prev = JSON.parse(
      (await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]',
    ) as unknown[];
    await AsyncStorage.setItem(
      INTENTS_STORAGE_KEY,
      JSON.stringify([
        ...prev,
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          before: M,
          at: T,
          deleteSeen: M,
          ...intencion,
        },
      ]),
    );
  }
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  for (const [col, d] of Object.entries(porColeccion)) {
    await AsyncStorage.setItem(cursorStorageKey(col, uid), String(T - 5 * MIN));
    if (d.held.length > 0) {
      await AsyncStorage.setItem(
        unsettledStorageKey(col, uid),
        JSON.stringify(
          Object.fromEntries(d.held.map(id => [id, T - 10 * SEG])),
        ),
      );
    }
    if (d.conflictos.length > 0) {
      await AsyncStorage.setItem(
        conflictedKey(col, uid),
        JSON.stringify(d.conflictos),
      );
    }
    if (Object.keys(d.own).length > 0) {
      await AsyncStorage.setItem(ownKey(col, uid), JSON.stringify(d.own));
    }
  }
}

/** Las lapidas de `uid` en la cola, con su reloj relativo a `T` (ms). */
const lapidas = (e: SyncEngine, uid: string, T: number) =>
  e
    .__getQueueForTests()
    .filter(q => q.uid === uid)
    .map(q => ({
      id: q.id,
      borrada: (q.data as Data).deleted === true,
      t: (reloj(q.data) ?? 0) - T,
    }));

/** La copia de la nube de `id` en la coleccion `col` de `uid`, antes de que
 *  nadie escuche (el attach la entrega). Sin ella el attach lee el conflicto
 *  retenido, no lo encuentra y lo da por borrado (sus sellos se van). */
function nube(uid: string, col: string, id: string, data: Data): void {
  mockFirestoreFn().collection(`users/${uid}/${col}`);
  (mockCollections.get(`users/${uid}/${col}`) as Coll).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

/** Los `set()` de `test/doc` de `uid`: reloj relativo a `T` y respuesta. */
const subidas = (uid: string, T: number) =>
  mockSetAttempts
    .filter(a => a.path === PATH(uid) && a.id === 'doc')
    .map(a => `${a.updatedAt - T}:${a.result}`);

/** Un proceso nuevo de `uid` arranca sobre el disco sembrado. */
async function arrancar(uid: string): Promise<SyncEngine> {
  const f = makeAdapter({getMaterialFields: () => ['value']});
  const e = new SyncEngine();
  e.register(f.adapter);
  await e.start(uid);
  return e;
}

describe('VERIF S238 — R9-957: que sellos de `ownStamps` suben la lapida reconstruida', () => {
  beforeEach(() => {
    mockRuleLww = false;
  });

  // Q5 — varios sellos en la tabla (un desarrollo viejo escribio mas de uno;
  // `loadUnsettled` los carga todos, sin ordenar): el MAYOR, en el medio.
  it('de varios sellos, el mayor (ni el ultimo ni el primero): la lapida sale T + 5 s + 1', async () => {
    const uid = 'u-v957-max';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {
        held: ['doc'],
        conflictos: ['doc'],
        own: {doc: [T + 2 * SEG, T + 5 * SEG, T + 3 * SEG]},
      },
    });
    const e = await arrancar(uid);
    expect(lapidas(e, uid, T)).toEqual([
      {id: 'doc', borrada: true, t: 5 * SEG + 1},
    ]);
    e.stop();
  });

  // Q2 — mi lapida, acusada con el doc en conflicto (va a `ownStamps`) con
  // el reloj del anuncio, y la intencion todavia en disco: como con
  // `recentAcked` (`s214-r9-891`, `s234-verif`), no pasa el filtro
  // `> intent.at`: sale otra lapida con el MISMO reloj.
  it('un sello igual a `at` no sube la lapida: sale en T (la misma que la acusada)', async () => {
    const uid = 'u-v957-igual';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {held: ['doc'], conflictos: ['doc'], own: {doc: [T]}},
    });
    const e = await arrancar(uid);
    expect(lapidas(e, uid, T)).toEqual([{id: 'doc', borrada: true, t: 0}]);
    e.stop();
  });

  // Q6 — otro doc de la coleccion con un sello mas alto (T + 9 s): no sube
  // esta lapida.
  it('otro doc de la coleccion con un sello mas alto no la sube: sale T + 2 s + 1', async () => {
    const uid = 'u-v957-otro-doc';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {
        held: ['doc', 'doc2'],
        conflictos: ['doc', 'doc2'],
        own: {doc: [T + 2 * SEG], doc2: [T + 9 * SEG]},
      },
    });
    const e = await arrancar(uid);
    expect(lapidas(e, uid, T)).toEqual([
      {id: 'doc', borrada: true, t: 2 * SEG + 1},
    ]);
    e.stop();
  });

  // Q6 — el mismo id en OTRA coleccion, con un sello mas alto en memoria
  // cuando se sella: no sube esta lapida. `otra` se adjunta primero; alli
  // mi edicion O (T + 9 s) sube con el conflicto de `otra/doc` abierto (su
  // acuse va a `ownStamps` de `otra`); despues se registra `test` y su
  // attach reconstruye la lapida.
  it('el mismo id en otra coleccion con un sello mas alto no la sube: sube T + 2 s + 1', async () => {
    const uid = 'u-v957-otra-col';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {held: ['doc'], conflictos: ['doc'], own: {doc: [T + 2 * SEG]}},
      otra: {held: [], conflictos: [], own: {}},
    });
    nube(uid, 'test', 'doc', copia('E mio', T + 2 * SEG));
    const otra = makeAdapter({
      collection: 'otra',
      getMaterialFields: () => ['value'],
    });
    const e = new SyncEngine();
    e.register(otra.adapter);
    await e.start(uid);
    await settle();
    const escribir = (data: Data) => {
      otra.localStore.set('doc', data as unknown as SyncEntity<TestEntity>);
      e.queueWrite('otra', 'doc', data);
    };
    escribir(copia('M mio', T - 20 * SEG));
    await settle(30);
    nube(uid, 'otra', 'doc', copia('S suyo', T - 10 * SEG));
    await settle(30);
    escribir(copia('O mio', T + 9 * SEG));
    await settle(30);
    // Control: el sello de `otra/doc` esta en memoria, de esta cuenta.
    expect({
      dueno: priv(e).ownStampsUid.get('otra'),
      sello: priv(e).ownStamps.get('otra')?.get('doc'),
    }).toEqual({dueno: uid, sello: [T + 9 * SEG]});
    const f = makeAdapter({getMaterialFields: () => ['value']});
    e.register(f.adapter);
    await settle(30);
    expect(subidas(uid, T)).toEqual([`${2 * SEG + 1}:ok`]);
    e.stop();
  });

  // Q3 — `R9-208`: la lista de conflictos ilegible; los sellos de los docs
  // retenidos se cargan igual (`kept`), y suben la lapida.
  it('con la lista de conflictos ilegible, la tabla se carga igual: sale T + 2 s + 1', async () => {
    const uid = 'u-v957-conflictos-ilegibles';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {held: ['doc'], conflictos: ['doc'], own: {doc: [T + 2 * SEG]}},
    });
    const e = await conLectura(conflictedKey('test', uid), 'falla', () =>
      arrancar(uid),
    );
    expect(lapidas(e, uid, T)).toEqual([
      {id: 'doc', borrada: true, t: 2 * SEG + 1},
    ]);
    e.stop();
  });
});

describe('VERIF S238 — R9-957: la guarda `ownStampsUid === uid` (el parpadeo de arranque)', () => {
  beforeEach(() => {
    mockRuleLww = false;
  });

  /**
   * Q1. El mismo motor tuvo la sesion de A (su tabla de `test` en memoria,
   * con un sello de `doc` a FUT = T + 10 min; `stop()` la deja ahi). Arranca
   * B: su attach lee el set de retenidos y, mientras, `stop()` + `start(B)`
   * (el parpadeo de `SyncEngineContext`, `R9-37`). Ese primer attach sigue:
   * su `loadUnsettled` no reemplaza el mapa (la sesion ya es otra) y
   * `settleIntents` reconstruye la lapida de B con la tabla de A en memoria.
   * La guarda la deja fuera: la lapida sale con la hora del anuncio, no FUT + 1.
   */
  it('la tabla de la cuenta anterior en memoria no sube la lapida de B: sale en T, no FUT + 1', async () => {
    const A = 'u-v957-guarda-a';
    const B = 'u-v957-guarda-b';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    await sembrar(
      A,
      T,
      {
        test: {held: ['doc'], conflictos: ['doc'], own: {doc: [FUT]}},
      },
      null,
    );
    // `rescued`: la sesion de A la conserva (`keepFor`, `kept`).
    await sembrar(
      B,
      T,
      {test: {held: [], conflictos: [], own: {}}},
      {
        rescued: null,
      },
    );
    // La sesion de A: mi copia M sube, el otro aparato escribe S (el
    // conflicto queda abierto) y mi edicion FUT sube: su acuse va a
    // `ownStamps` (`noteOwnAcked`). `stop()` deja el mapa en memoria.
    const f = makeAdapter({getMaterialFields: () => ['value']});
    const e = new SyncEngine();
    e.register(f.adapter);
    await e.start(A);
    await settle();
    editar(e, f, 'doc', copia('M mio', T - 20 * SEG));
    await settle(30);
    otro(A, 'doc', copia('S suyo', T - 10 * SEG));
    await settle(30);
    editar(e, f, 'doc', copia('A mio', FUT));
    await settle(30);
    expect({
      dueno: priv(e).ownStampsUid.get('test'),
      sello: priv(e).ownStamps.get('test')?.get('doc'),
      intencion: (await intencionesEnDisco()).map(i => [i.uid, i.kept]),
    }).toEqual({dueno: A, sello: [FUT], intencion: [[B, true]]});
    // B no tiene la fila (la tienda es de la cuenta que arranca).
    f.localStore.delete('doc');
    await conLectura(unsettledStorageKey('test', B), 'retiene', async p => {
      const p1 = e.start(B);
      await settle();
      expect(p.length).toBe(1);
      e.stop();
      const p2 = e.start(B);
      await settle();
      expect(p.length).toBe(2);
      p[0]();
      await settle(30);
      // Control: cuando se sello, la tabla en memoria era la de A.
      const alSellar = {
        dueno: priv(e).ownStampsUid.get('test'),
        subidas: subidas(B, T),
      };
      p[1]();
      await p1;
      await p2;
      await settle(30);
      expect({alSellar, subidas: subidas(B, T)}).toEqual({
        alSellar: {dueno: A, subidas: ['0:ok']},
        subidas: ['0:ok'],
      });
    });
    e.stop();
  });

  /**
   * HUECO S238-verif (medido, sin arreglar): el mismo parpadeo, sin cuenta
   * anterior, y con lo de `R9-957` en disco (mi edicion E = T + 2 s acusada
   * con el doc en conflicto). El primer attach sella sin tabla (su
   * `loadUnsettled` no la puso en memoria; el segundo todavia lee): la
   * lapida sale con la hora del anuncio, 2 s por debajo de E, como antes de
   * `R9-957`; y queda asi en la cola cuando el segundo attach carga la
   * tabla. El control, sin parpadeo: E + 1.
   */
  it.each([
    ['CONTROL sin parpadeo', false, 2 * SEG + 1],
    ['HUECO S238-verif, con parpadeo', true, 0],
  ] as const)(
    'R9-957 y el parpadeo de arranque — %s',
    async (_n, parpadeo, esperado) => {
      const uid = `u-v957-parpadeo-${parpadeo}`;
      const T = Date.now();
      await sembrar(uid, T, {
        test: {held: ['doc'], conflictos: ['doc'], own: {doc: [T + 2 * SEG]}},
      });
      nube(uid, 'test', 'doc', copia('E mio', T + 2 * SEG));
      if (!parpadeo) {
        const e = await arrancar(uid);
        expect(lapidas(e, uid, T)).toEqual([
          {id: 'doc', borrada: true, t: esperado},
        ]);
        await settle(30);
        expect(subidas(uid, T)).toEqual([`${esperado}:ok`]);
        e.stop();
        return;
      }
      const f = makeAdapter({getMaterialFields: () => ['value']});
      const e = new SyncEngine();
      e.register(f.adapter);
      await conLectura(unsettledStorageKey('test', uid), 'retiene', async p => {
        const p1 = e.start(uid);
        await settle();
        expect(p.length).toBe(1);
        e.stop();
        const p2 = e.start(uid);
        await settle();
        expect(p.length).toBe(2);
        p[0]();
        await flush();
        const alSellar = {
          tabla: priv(e).ownStamps.get('test')?.get('doc') ?? null,
          cola: lapidas(e, uid, T),
        };
        p[1]();
        await p1;
        await p2;
        await settle(30);
        expect({
          alSellar,
          despues: {
            cola: lapidas(e, uid, T),
            subidas: subidas(uid, T),
            nube: ver(coll(uid).__cloud('doc')),
            local: ver(f.localStore.get('doc')),
            intenciones: (await intencionesEnDisco()).length,
          },
        }).toEqual({
          alSellar: {
            tabla: null,
            cola: [{id: 'doc', borrada: true, t: esperado}],
          },
          // La lapida en T sube (reglas de hoy, la nube la toma) por debajo
          // de E: el otro telefono, que tiene E, la ignora (la divergencia
          // callada de `R9-957`). (Con otro orden de los turnos, medido
          // mientras se escribia la fila, E entregada por el attach antes de
          // la tabla contaba como la copia del otro y sacaba la lapida de la
          // cola: el borrado se deshacia aqui, sin aviso.)
          despues: {
            cola: [],
            subidas: ['0:ok'],
            nube: 'LAPIDA(E mio)',
            local: null,
            intenciones: 0,
          },
        });
      });
      e.stop();
    },
  );

  /**
   * HUECO S238-verif (medido, sin arreglar): el set de retenidos ilegible
   * al arrancar. `loadUnsettled` solo lee la tabla de `ownStamps` si hay
   * retenidos: con el set ilegible no la lee (ni la marca ilegible,
   * `ownUnread`), y la lapida sale con la hora del anuncio, por debajo de E.
   * Familia del HUECO del autor (la tabla ilegible, `R9-208`).
   */
  it('HUECO S238-verif, el set de retenidos ilegible: la tabla no se lee y la lapida sale en T, por debajo de E (T + 2 s)', async () => {
    const uid = 'u-v957-set-ilegible';
    const T = Date.now();
    await sembrar(uid, T, {
      test: {held: ['doc'], conflictos: ['doc'], own: {doc: [T + 2 * SEG]}},
    });
    const e = await conLectura(unsettledStorageKey('test', uid), 'falla', () =>
      arrancar(uid),
    );
    expect({
      tabla: priv(e).ownStamps.get('test')?.get('doc') ?? null,
      cola: lapidas(e, uid, T),
    }).toEqual({tabla: null, cola: [{id: 'doc', borrada: true, t: 0}]});
    e.stop();
  });
});
