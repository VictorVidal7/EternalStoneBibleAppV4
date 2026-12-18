/**
 * S235 (medidor de sync) — SONDA, solo mide: dos VISTOS de la sesion 234 que
 * estaban por lectura o sin causa, ahora con fila (ver
 * `DOCS/REVIEW_2026-09/detail/VISTOS-SIN-NUMERO.md`, «De la sesion 234").
 *
 *  - V1 (`R9-939`, por lectura): `ownClock` de `settleIntents` no mira
 *    `ownStamps`. Mi edicion acusada mientras el doc era un conflicto va a
 *    `ownStamps`, no a `recentAcked`; con el borrado anunciado antes y el
 *    proceso muerto, la lapida reconstruida al arrancar queda por debajo de
 *    esa edicion.
 *  - V2 (`R9-949`, M2 `E2|dos|true`): un conflicto «mio / suyo» de ANTES del
 *    import sobrevive al restore.
 *
 * Cada fila fija la conducta de HOY y lleva su control (el mismo escenario
 * sin el conflicto).
 *
 * S238 — V1 es `R9-957`, ARREGLADO: `ownClock` suma `ownStamps`. Las dos
 * filas «con conflicto» se dieron vuelta a lo del CONTROL (la lapida en E + 1
 * en los tres lados; vistas en rojo antes del arreglo) y tienen vecinos: la
 * muerte de verdad (el disco de antes de `stop()`) y el HUECO de la tabla
 * ilegible al arrancar (`R9-208`). Lo de abajo, «MEDIDO (S235)», es V1 como
 * era.
 *
 * MEDIDO (S235). V1 SE DA: con el conflicto, la lapida reconstruida sale con
 * la hora del anuncio (`at`), 2 s por debajo de mi edicion E acusada (sin el
 * conflicto, E + 1; con el proceso vivo, `queueDelete` tambien E + 1). Reglas
 * de hoy: la nube la toma y el otro telefono, que tiene E, la ignora: la nota
 * vive alli para siempre, sin aviso. LWW: 8 `set()` negados, `droppedWrites`
 * 1 (el aviso) y la nota borrada vuelve aqui. V2 SE DA (el conflicto queda,
 * retenido bajo el piso del cursor), pero sin perdida: la pantalla lee la
 * fila de ahora como «mio» (el texto del respaldo) y las dos elecciones dejan
 * este telefono y la nube iguales (`conflictsWrittenHere`: la escritura del
 * restore marca el conflicto y «suyo» se sube). El arnes (hasta la raya «S235») es el de
 * `s234-sonda-m2-lapidas.test.ts` (lineas 37-807: el motor real, los
 * adapters reales de notas y subrayados, la `BibleDatabase` real sobre
 * node:sqlite, la LWW emulada con `mockRuleLww`). `S235_VER=1` imprime la
 * foto de cada fila.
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

// =============================================================
// S233 — el almacen REAL de la app (de `s192-r9-126-restaurar-a-la-cuenta`)
// =============================================================

jest.mock('@lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});
jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {
    AchievementService: jest.fn().mockImplementation(() => instance),
    __mockInstance: instance,
  };
});

// Imports AFTER jest.mock so the lazy require captures the mock module.
import {DatabaseSync} from 'node:sqlite';
import bibleDB, {BibleDatabase} from '@lib/database';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {setSyncEngine} from '../src/lib/sync/instance';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {
  notesSyncAdapter,
  NOTES_VERSE_KEY_FLAG,
  __resetNotesFoldedForTests,
} from '../src/lib/sync/adapters/notes';
import {highlightsSyncAdapter} from '../src/lib/sync/adapters/highlights';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

/** Los motores que arrancaron en la fila: `afterEach` los para antes de
 *  soltar el freno (ver `mockFrenar`). */
const mockMotores = new Set<SyncEngine>();
const mockStartReal = SyncEngine.prototype.start;
jest.spyOn(SyncEngine.prototype, 'start').mockImplementation(function (
  this: SyncEngine,
  uid: string,
) {
  mockMotores.add(this);
  return mockStartReal.call(this, uid);
});

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});

/** expo-sqlite sobre node:sqlite (el de `s192`). */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.raw.exec(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.exec('BEGIN');
    try {
      await fn();
      this.raw.exec('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

async function freshDevice(db: BibleDatabase): Promise<NodeSqlite> {
  const sqlite = new NodeSqlite();
  (db as unknown as {db: NodeSqlite}).db = sqlite;
  await (db as unknown as {createSchema(): Promise<void>}).createSchema();
  (db as unknown as {initialized: boolean}).initialized = true;
  (db as unknown as {notesFoldedHere: boolean}).notesFoldedHere = false;
  return sqlite;
}

const flush = () => new Promise(r => setImmediate(r));
async function settle(n = 12): Promise<void> {
  for (let i = 0; i < n; i++) await flush();
}

let sqlite: NodeSqlite;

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
  __resetNotesFoldedForTests();
  setAchievementServiceInstance(null);
  sqlite = await freshDevice(bibleDB);
  // La tabla de subrayados la crea su servicio (el import la vacia).
  await highlightsSyncAdapter.getLocal('x');
});

afterEach(async () => {
  for (const motor of mockMotores) motor.stop();
  mockMotores.clear();
  setSyncEngine(null);
  mockSoltarFreno();
  for (let i = 0; i < 10; i++) await flush();
});

// =============================================================
// S235 — los ayudantes comunes
// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Data = Record<string, unknown>;
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
};

const collP = (path: string): Coll => {
  mockFirestoreFn().collection(path);
  return mockCollections.get(path) as Coll;
};

/** Deja pasar `veces` esperas (1 h cada una: mas que el tope de 30 min) y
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
      await settle(30);
    }
  } finally {
    spy.mockRestore();
  }
}

const out = (titulo: string, o: unknown): void => {
  if (process.env.S235_VER !== '1') return;
  process.stdout.write(`\n[s235] ${titulo}\n${JSON.stringify(o)}\n`);
};

/** Los `set()` de una coleccion, en corto, con los relojes por `s`. */
const setsDe = (path: string, s: (n: unknown) => string | null) =>
  mockSetAttempts
    .filter(a => a.path === path)
    .map(a => `${a.id}@${s(a.updatedAt)}:${a.result || 'en-vuelo'}`);

// =============================================================
// S235 V1 — `R9-939`: `ownClock` no mira `ownStamps`
// =============================================================

interface TestEntity {
  value: string;
}

/** La tienda de un telefono de la coleccion `test` (la de las filas R9-939
 *  de la 234), con `value` como campo material. */
function tiendaT() {
  const localStore = new Map<string, SyncEntity<TestEntity>>();
  const adapter: SyncAdapter<TestEntity> = {
    collection: 'test',
    async getLocal(id) {
      return localStore.get(id) ?? null;
    },
    async applyRemoteUpsert(id, data) {
      localStore.set(id, data);
    },
    async applyRemoteDelete(id) {
      localStore.delete(id);
    },
    async pullAllLocal() {
      return [...localStore.entries()].map(([id, data]) => ({id, data}));
    },
    getMaterialFields: () => ['value'],
  };
  return {adapter, localStore};
}
type TiendaT = ReturnType<typeof tiendaT>;

const PATH_T = (uid: string) => `users/${uid}/test`;

const copia = (value: string, updatedAt: number): Data => ({
  value,
  updatedAt,
  deleted: false,
  deletedAt: null,
});

const verT = (d: unknown): string | null => {
  const o = d as Data | undefined | null;
  if (!o) return null;
  return o.deleted === true ? `LAPIDA(${String(o.value)})` : String(o.value);
};

const relojT = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

/** Un telefono con `test` sincronizada hasta `cursor`. */
async function telefonoT(uid: string, cursor: number, t?: TiendaT) {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('test', uid), String(cursor));
  const tienda = t ?? tiendaT();
  const engine = new SyncEngine();
  engine.register(tienda.adapter);
  await engine.start(uid);
  await settle(30);
  return {engine, ...tienda};
}

/** El otro telefono escribe en la nube. */
function otroT(uid: string, id: string, data: Data): void {
  collP(PATH_T(uid)).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

function editarT(engine: SyncEngine, t: TiendaT, id: string, d: Data): void {
  t.localStore.set(id, d as unknown as SyncEntity<TestEntity>);
  engine.queueWrite('test', id, d);
}

const {INTENTS_STORAGE_KEY} = jest.requireActual<
  typeof import('../src/lib/sync/intents')
>('../src/lib/sync/intents');

const intencionesEnDisco = async (): Promise<Array<Record<string, unknown>>> =>
  JSON.parse((await AsyncStorage.getItem(INTENTS_STORAGE_KEY)) ?? '[]');

/** Lo privado del motor que la sonda lee (solo lectura). */
interface PrivadoV1 {
  recentAcked: Map<string, number[]>;
  ownStamps: Map<string, Map<string, number[]>>;
}

/**
 * El OTRO telefono de la cuenta (el que tiene mi edicion E en su tienda) se
 * engancha desde cero: recibe lo que hay en la nube. Su propio AsyncStorage.
 */
async function elOtroT(uid: string, tienda: Record<string, Data>) {
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    const t = tiendaT();
    for (const [id, d] of Object.entries(tienda)) {
      t.localStore.set(id, d as unknown as SyncEntity<TestEntity>);
    }
    const e = new SyncEngine();
    e.register(t.adapter);
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('test', uid), '0');
    await e.start(uid);
    await settle(30);
    const conflictos = e.__getConflictsForTests().length;
    e.stop();
    await settle();
    return {doc: verT(t.localStore.get('doc')), conflictos};
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
}

/**
 * El escenario de `R9-939` (S234, «el borrado anunciado ANTES de mi
 * edicion»), con o sin un conflicto abierto en el doc:
 *
 *  1. mi copia M (T - 20 s) sube y el servidor la toma;
 *  2. (`conConflicto`) el otro telefono escribe S (T - 10 s, dentro de los
 *     30 s y con otro `value`): el conflicto «M / S» queda abierto;
 *  3. el borrado se anuncia (`at` = T; la fila es M, `deleteSeen` = M);
 *  4. mi edicion se anuncia despues y se escribe con la hora de despues
 *     (E = T + 2 s, el reloj EN HORA), sube y el servidor la toma;
 *  5. el llamador del borrado quita la fila y el proceso muere antes de
 *     `queueDelete`.
 *
 * Arranca el proceso siguiente sobre la misma tienda y el mismo disco.
 */
async function v1(
  uid: string,
  conConflicto: boolean,
  lww: boolean,
  vivo = false,
  vecino: 'ninguno' | 'muerteReal' | 'tablaIlegible' = 'ninguno',
) {
  mockRuleLww = lww;
  let ahora = Date.now();
  const spy = jest.spyOn(Date, 'now').mockImplementation(() => ahora);
  const T = ahora;
  const s = (n: unknown) =>
    typeof n === 'number' ? `${Math.round((n - T) / 100) / 10}s` : null;
  let E = 0;
  let alAcusar: Record<string, unknown> = {};
  let tienda: TiendaT;
  try {
    const tel = await telefonoT(uid, T - 5 * MIN);
    tienda = tel;
    editarT(tel.engine, tel, 'doc', copia('M mio', T - 20_000));
    await settle(30);
    if (conConflicto) {
      otroT(uid, 'doc', copia('S suyo', T - 10_000));
      await settle(30);
    }
    const conflictosAntes = tel.engine.__getConflictsForTests().length;
    await tel.engine.intend('test', 'doc', true);
    ahora += 1000;
    await tel.engine.intend('test', 'doc');
    ahora += 1000;
    E = ahora;
    editarT(tel.engine, tel, 'doc', copia('E mio', E));
    await settle(30);
    const p = tel.engine as unknown as PrivadoV1;
    // Donde quedo el acuse de E: `recentAcked` o `ownStamps`.
    alAcusar = {
      conflictosAntes,
      nube: verT(collP(PATH_T(uid)).__cloud('doc')),
      relojNube: s(relojT(collP(PATH_T(uid)).__cloud('doc'))),
      recentAcked: (p.recentAcked.get(`${uid}\u0000test\u0000doc`) ?? []).map(
        s,
      ),
      ownStamps: (p.ownStamps.get('test')?.get('doc') ?? []).map(s),
    };
    tel.localStore.delete('doc');
    if (vivo) {
      // `vivo`: el proceso NO muere; el llamador del borrado sigue y llama a
      // `queueDelete` con la copia que leyo su pantalla (M), como el camino
      // de hoy. La comparacion: `newestClockOf` si mira `ownStamps`.
      tel.engine.queueDelete('test', 'doc', copia('M mio', T - 20_000));
      await settle(30);
    }
    // `muerteReal` (S238): el proceso muere de verdad; nada de lo que
    // `stop()` escribe llega al disco (la foto es de antes de `stop()`).
    const foto =
      vecino === 'muerteReal'
        ? await AsyncStorage.multiGet(await AsyncStorage.getAllKeys())
        : null;
    tel.engine.stop();
    await settle();
    if (foto) {
      await AsyncStorage.clear();
      await AsyncStorage.multiSet(
        foto.filter((p): p is [string, string] => p[1] !== null),
      );
    }
    ahora += 1000;
  } finally {
    spy.mockRestore();
  }
  // `tablaIlegible` (S238, `R9-208`): el arranque no puede leer la tabla de
  // `ownStamps` de la coleccion.
  // (`getItem` ya es un mock: se le repone su implementacion, no
  // `mockRestore`, que la dejaria sin ninguna para las filas siguientes.)
  const getItem = AsyncStorage.getItem as jest.MockedFunction<
    (k: string) => Promise<string | null>
  >;
  const leer = getItem.getMockImplementation();
  if (vecino === 'tablaIlegible') {
    if (!leer) throw new Error('el mock de AsyncStorage.getItem cambio');
    getItem.mockImplementation(k =>
      k === `@sync_own_test:${uid}`
        ? Promise.reject(new Error('disco'))
        : leer(k),
    );
  }
  const disco = (await intencionesEnDisco()).map(i => ({
    deleted: i.deleted,
    at: s(i.at),
    deleteSeen: s(i.deleteSeen),
  }));
  const p2 = new SyncEngine();
  p2.register(tienda!.adapter);
  await p2.start(uid);
  if (vecino === 'tablaIlegible' && leer) getItem.mockImplementation(leer);
  // Lo que el arranque ya leyo del disco cuando reconstruyo la lapida (la
  // tabla de `ownStamps` se lee en `loadUnsettled`, antes de
  // `resolveIntents`): el reloj de E esta ahi, y `ownClock` no lo mira.
  const ownStampsAlArrancar = (
    (p2 as unknown as PrivadoV1).ownStamps.get('test')?.get('doc') ?? []
  ).map(s);
  // La lapida reconstruida: su reloj, y cuanto queda de mi edicion E (ms).
  const cola = p2.__getQueueForTests().map(q => ({
    v: verT(q.data),
    t: s(relojT(q.data)),
    menosE: (relojT(q.data) ?? 0) - E,
  }));
  await settle(30);
  await reintentar(p2, 9);
  const st = p2.getState();
  const despues = {
    local: verT(tienda!.localStore.get('doc')),
    nube: verT(collP(PATH_T(uid)).__cloud('doc')),
    relojNube: s(relojT(collP(PATH_T(uid)).__cloud('doc'))),
    cola: p2.__getQueueForTests().map(q => `${verT(q.data)} x${q.attempts}`),
    conflictos: p2
      .__getConflictsForTests()
      .map(c => `mio=${verT(c.localVersion)} suyo=${verT(c.remoteVersion)}`),
    droppedWrites: st.droppedWrites,
    lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
    sets: setsDe(PATH_T(uid), s),
  };
  p2.stop();
  await settle();
  // El otro telefono, con mi edicion E en su tienda.
  const otro = await elOtroT(uid, {doc: copia('E mio', E)});
  return {alAcusar, disco, ownStampsAlArrancar, cola, despues, otro};
}

describe('S235 V1 — R9-957: la lapida reconstruida y `ownStamps` (mi edicion acusada con el doc en conflicto)', () => {
  it.each([
    ['con conflicto, reglas de hoy', true, false, false],
    ['con conflicto, reglas LWW', true, true, false],
    ['CONTROL sin conflicto, reglas de hoy', false, false, false],
    ['CONTROL sin conflicto, reglas LWW', false, true, false],
    [
      'COMPARACION con conflicto, el proceso vive (`queueDelete`), LWW',
      true,
      true,
      true,
    ],
  ] as const)('S235 V1 — %s', async (titulo, conConflicto, lww, vivo) => {
    const clave = `${conConflicto}|${lww}|${vivo}`;
    const r = await v1(`u-s235-v1-${clave}`, conConflicto, lww, vivo);
    out(`V1 ${clave} ${titulo}`, r);
    expect(r).toEqual(JSON.parse(MEDIDO_V1[clave]));
  });

  // R9-957 (S238) — `ownClock` suma `ownStamps`: las dos filas «con
  // conflicto» de arriba pasaron a lo del CONTROL (la lapida en E + 1 en los
  // tres lados). Sus vecinos:

  // La muerte de verdad: nada de lo que `stop()` escribe llega al disco. La
  // tabla de `ownStamps` ya estaba (va con la escritura de la cola que quita
  // la entrada acusada), y la lista de conflictos tambien.
  it.each([
    ['reglas de hoy', false],
    ['reglas LWW', true],
  ] as const)(
    'R9-957 (S238), la muerte de verdad (el disco de antes de `stop()`): la lapida sale en E + 1 — %s',
    async (_n, lww) => {
      const r = await v1(
        `u-s238-r957-real-${lww}`,
        true,
        lww,
        false,
        'muerteReal',
      );
      out(`R9-957 muerte real ${lww}`, r);
      expect(r).toEqual(JSON.parse(MEDIDO_V1[`true|${lww}|false`]));
    },
  );

  // HUECO (`R9-208`), fijado como esta: la tabla no se pudo leer al
  // arrancar; el mapa esta vacio cuando se reconstruye la lapida y sale como
  // antes de `R9-957`, 2 s por debajo de mi edicion E. Ademas, sin la tabla,
  // E entregada de nuevo cuenta como la copia del otro: mas nueva que la
  // lapida, la saca de la cola antes de subir (ningun `set()`) y repone la
  // fila. El borrado se deshace aqui SIN aviso; los tres lados quedan iguales
  // (E). Pide a la vez todo lo de `R9-957` y una lectura fallida del disco.
  it('HUECO R9-957 (S238), la tabla de `ownStamps` ilegible al arrancar: la lapida sale con la hora del anuncio, no sube y mi edicion vuelve, sin aviso (LWW)', async () => {
    const r = await v1(
      'u-s238-r957-ilegible',
      true,
      true,
      false,
      'tablaIlegible',
    );
    out('R9-957 tabla ilegible', r);
    expect(r.ownStampsAlArrancar).toEqual([]);
    expect(r.cola).toEqual([{v: 'LAPIDA(undefined)', t: '0s', menosE: -2000}]);
    expect(r.despues).toEqual({
      local: 'E mio',
      nube: 'E mio',
      relojNube: '2s',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      sets: ['doc@-20s:ok', 'doc@2s:ok'],
    });
    expect(r.otro).toEqual({doc: 'E mio', conflictos: 0});
  });
});

/** Lo esperado por fila de V1, como JSON: `conConflicto|lww|vivo`. Relojes
 *  en segundos desde `T` (el anuncio del borrado); `menosE`, en ms. Las
 *  filas sin conflicto y la del proceso vivo, MEDIDAS en la 235; las dos con
 *  conflicto, desde `R9-957` (S238), lo del CONTROL: `cola`, `despues` y
 *  `otro` iguales a los de la fila sin conflicto. */
const MEDIDO_V1: Record<string, string> = {
  'true|false|false':
    '{"alAcusar":{"conflictosAntes":1,"nube":"E mio","relojNube":"2s","recentAcked":[],"ownStamps":["2s"]},"disco":[{"deleted":true,"at":"0s","deleteSeen":"-20s"}],"ownStampsAlArrancar":["2s"],"cola":[{"v":"LAPIDA(undefined)","t":"2s","menosE":1}],"despues":{"local":null,"nube":"LAPIDA(E mio)","relojNube":"2s","cola":[],"conflictos":[],"droppedWrites":0,"lastError":null,"sets":["doc@-20s:ok","doc@2s:ok","doc@2s:ok"]},"otro":{"doc":null,"conflictos":0}}',
  'true|true|false':
    '{"alAcusar":{"conflictosAntes":1,"nube":"E mio","relojNube":"2s","recentAcked":[],"ownStamps":["2s"]},"disco":[{"deleted":true,"at":"0s","deleteSeen":"-20s"}],"ownStampsAlArrancar":["2s"],"cola":[{"v":"LAPIDA(undefined)","t":"2s","menosE":1}],"despues":{"local":null,"nube":"LAPIDA(E mio)","relojNube":"2s","cola":[],"conflictos":[],"droppedWrites":0,"lastError":null,"sets":["doc@-20s:ok","doc@2s:ok","doc@2s:ok"]},"otro":{"doc":null,"conflictos":0}}',
  'false|false|false':
    '{"alAcusar":{"conflictosAntes":0,"nube":"E mio","relojNube":"2s","recentAcked":["2s"],"ownStamps":[]},"disco":[{"deleted":true,"at":"0s","deleteSeen":"-20s"}],"ownStampsAlArrancar":[],"cola":[{"v":"LAPIDA(undefined)","t":"2s","menosE":1}],"despues":{"local":null,"nube":"LAPIDA(E mio)","relojNube":"2s","cola":[],"conflictos":[],"droppedWrites":0,"lastError":null,"sets":["doc@-20s:ok","doc@2s:ok","doc@2s:ok"]},"otro":{"doc":null,"conflictos":0}}',
  'false|true|false':
    '{"alAcusar":{"conflictosAntes":0,"nube":"E mio","relojNube":"2s","recentAcked":["2s"],"ownStamps":[]},"disco":[{"deleted":true,"at":"0s","deleteSeen":"-20s"}],"ownStampsAlArrancar":[],"cola":[{"v":"LAPIDA(undefined)","t":"2s","menosE":1}],"despues":{"local":null,"nube":"LAPIDA(E mio)","relojNube":"2s","cola":[],"conflictos":[],"droppedWrites":0,"lastError":null,"sets":["doc@-20s:ok","doc@2s:ok","doc@2s:ok"]},"otro":{"doc":null,"conflictos":0}}',
  'true|true|true':
    '{"alAcusar":{"conflictosAntes":1,"nube":"E mio","relojNube":"2s","recentAcked":[],"ownStamps":["2s"]},"disco":[],"ownStampsAlArrancar":["2s"],"cola":[],"despues":{"local":null,"nube":"LAPIDA(M mio)","relojNube":"2s","cola":[],"conflictos":[],"droppedWrites":0,"lastError":null,"sets":["doc@-20s:ok","doc@2s:ok","doc@2s:ok"]},"otro":{"doc":null,"conflictos":0}}',
};

// =============================================================
// S235 V2 — `R9-949`: un conflicto de ANTES del import sobrevive al restore
// =============================================================

const iso = (ms: number) => new Date(ms).toISOString();
const VNOTE = 'vnote:John:3:16';
const J316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const PATH_N = (uid: string) => `users/${uid}/notes`;

/** El doc de una nota en la nube, como lo sube el adapter. */
const notaRemota = (note: string, updatedAt: number): Data => ({
  book: 'John',
  chapter: 3,
  verse: 16,
  text: J316,
  note,
  createdAt: updatedAt - DAY,
  updatedAt,
  deleted: false,
  deletedAt: null,
});

/** Un respaldo con una nota de Juan 3:16 (lo demas, vacio). */
function respaldo(note: string, updatedAt: number): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: iso(Date.now() - DAY),
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: [
        {
          id: VNOTE,
          book: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          note,
          createdAt: iso(updatedAt - DAY),
          updatedAt: iso(updatedAt),
        },
      ],
      highlights: [],
      lastReadPosition: null,
    },
    user: {
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    achievements: null,
    memory: {memoryDeck: {}},
    prep: {},
  } as unknown as BackupPayload;
}

function motorNuevo(): SyncEngine {
  const engine = new SyncEngine();
  engine.register(notesSyncAdapter as never);
  engine.register(highlightsSyncAdapter as never);
  setSyncEngine(engine);
  return engine;
}

/** Lo privado del motor que la sonda lee (solo lectura). */
interface PrivadoV2 {
  ownStamps: Map<string, Map<string, number[]>>;
  conflictsWrittenHere: Set<string>;
  unsettled: Map<string, Map<string, {conflict?: boolean}>>;
}

/**
 * El otro telefono de la cuenta, con la nota `S` en su tienda, se engancha
 * desde cero y recibe lo que hay en la nube. Su propio AsyncStorage.
 */
async function elOtroN(
  uid: string,
  tienda: Record<string, Data>,
  v: (d: unknown) => string | null,
) {
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    const t = new Map<string, Data>(Object.entries(tienda));
    const e = new SyncEngine();
    e.register({
      collection: 'notes',
      async getLocal(id: string) {
        return (t.get(id) as never) ?? null;
      },
      async applyRemoteUpsert(id: string, data: Data) {
        t.set(id, data);
      },
      async applyRemoteDelete(id: string) {
        t.delete(id);
      },
      async pullAllLocal() {
        return [...t.entries()].map(([id, data]) => ({id, data}));
      },
      getMaterialFields: () => ['note', 'text'],
    } as never);
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('notes', uid), '0');
    await e.start(uid);
    await settle(30);
    const conflictos = e
      .__getConflictsForTests()
      .map(c => `mio=${v(c.localVersion)} suyo=${v(c.remoteVersion)}`);
    e.stop();
    await settle();
    return {doc: v(t.get(VNOTE)), conflictos};
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
}

/**
 * El escenario minimo de V2: la nota de Juan 3:16 es M aqui (T - 20 s,
 * escrita en un proceso anterior: el motor no tiene marca de ella) y, con
 * `conConflicto`, el otro telefono escribe S (T - 10 s, otro texto, dentro de
 * los 30 s): el conflicto «M / S» queda abierto. La persona restaura un
 * respaldo con su nota W (de ayer), con la sesion viva. Despues, con
 * `eleccion`, resuelve el conflicto desde la pantalla de conflictos.
 */
async function v2(
  uid: string,
  conConflicto: boolean,
  eleccion: 'ninguna' | 'keepMine' | 'keepTheirs',
) {
  mockRuleLww = true;
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  const T = Date.now();
  const n = (x: unknown): string | null => {
    if (typeof x !== 'number' || !Number.isFinite(x)) return null;
    if (x === 0) return 'nada';
    if (x >= T && x - T < 30_000) return 'ahora';
    return `${Math.round((x - T) / 1000)}s`;
  };
  const v = (d: unknown): string | null => {
    const o = d as Data | undefined | null;
    if (!o) return null;
    const t = n(o.updatedAt);
    return o.deleted === true ? `LAPIDA@${t}` : `${String(o.note)}@${t}`;
  };
  const fila = (): string | null => {
    const f = sqlite.raw
      .prepare('SELECT note, updated_at FROM notes WHERE id = ?')
      .get(VNOTE) as {note: string; updated_at: string} | undefined;
    return f ? `${f.note}@${n(Date.parse(f.updated_at))}` : null;
  };
  await notesSyncAdapter.applyRemoteUpsert(
    VNOTE,
    notaRemota('M: la mia', T - 20_000) as never,
  );
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  for (const c of ['notes', 'highlights']) {
    await AsyncStorage.setItem(cursorStorageKey(c, uid), String(T - 30 * MIN));
  }
  const engine = motorNuevo();
  await engine.start(uid);
  await settle(30);
  if (conConflicto) {
    collP(PATH_N(uid)).__fire([
      {
        type: 'modified',
        doc: {
          id: VNOTE,
          exists: true,
          data: () => notaRemota('S: la suya', T - 10_000),
        },
      },
    ]);
    await settle(30);
  }
  const conflictos = () =>
    engine
      .__getConflictsForTests()
      .map(c => `mio=${v(c.localVersion)} suyo=${v(c.remoteVersion)}`);
  const antes = {fila: fila(), conflictos: conflictos()};
  const res = await importBackup(respaldo('W: del respaldo', T - DAY));
  await settle(30);
  await reintentar(engine, 2);
  const p = engine as unknown as PrivadoV2;
  const c0 = engine.__getConflictsForTests()[0];
  const tras = {
    exito: res.failedSections.length === 0 && !res.asyncStorageWriteFailed,
    fila: fila(),
    nube: v(collP(PATH_N(uid)).__cloud(VNOTE)),
    conflictos: conflictos(),
    // Lo que la pantalla de conflictos muestra como «mio» (lee la fila de
    // ahora: `readCurrentLocal`) y como «suyo» (`remoteVersion`).
    pantalla: c0
      ? {
          mio: v(await engine.readCurrentLocal(c0.id)),
          suyo: v(c0.remoteVersion),
        }
      : null,
    ownStamps: (p.ownStamps.get('notes')?.get(VNOTE) ?? []).map(n),
    writtenHere: c0 ? p.conflictsWrittenHere.has(c0.id) : null,
    retenido: p.unsettled.get('notes')?.get(VNOTE)?.conflict === true,
    cola: engine.__getQueueForTests().map(q => `${v(q.data)} x${q.attempts}`),
    sets: setsDe(PATH_N(uid), n),
  };
  let resuelto: Record<string, unknown> | null = null;
  if (c0 && eleccion !== 'ninguna') {
    mockSetAttempts.length = 0;
    await engine.resolveConflict(c0.id, eleccion);
    await settle(30);
    await reintentar(engine, 2);
    const st = engine.getState();
    resuelto = {
      fila: fila(),
      nube: v(collP(PATH_N(uid)).__cloud(VNOTE)),
      conflictos: conflictos(),
      droppedWrites: st.droppedWrites,
      lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
      sets: setsDe(PATH_N(uid), n),
    };
  }
  engine.stop();
  await settle();
  // El otro telefono (el que escribio S) recibe lo que hay en la nube.
  const otro = await elOtroN(
    uid,
    conConflicto ? {[VNOTE]: notaRemota('S: la suya', T - 10_000)} : {},
    v,
  );
  return {antes, tras, resuelto, otro};
}

describe('S235 V2 — R9-949: un conflicto «mio / suyo» de ANTES del import sobrevive al restore', () => {
  it.each([
    ['con conflicto, sin elegir', true, 'ninguna'],
    ['con conflicto, la persona elige «suyo»', true, 'keepTheirs'],
    ['con conflicto, la persona elige «mio»', true, 'keepMine'],
    ['CONTROL sin conflicto', false, 'ninguna'],
  ] as const)('S235 V2 — %s', async (titulo, conConflicto, eleccion) => {
    const clave = `${conConflicto}|${eleccion}`;
    const r = await v2(
      `u-s235-v2-${conConflicto}-${eleccion}`,
      conConflicto,
      eleccion,
    );
    out(`V2 ${clave} ${titulo}`, r);
    expect(r).toEqual(JSON.parse(MEDIDO_V2[clave]));
  });
});

/** Lo MEDIDO por fila de V2 (S235), como JSON: `conConflicto|eleccion`.
 *  Relojes: `ahora` (de `T` a `T` + 30 s: el del restore y lo que se sella
 *  despues), o segundos desde `T`. */
const MEDIDO_V2: Record<string, string> = {
  'true|ninguna':
    '{"antes":{"fila":"M: la mia@-20s","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"]},"tras":{"exito":true,"fila":"W: del respaldo@ahora","nube":"W: del respaldo@ahora","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"],"pantalla":{"mio":"W: del respaldo@ahora","suyo":"S: la suya@-10s"},"ownStamps":["ahora"],"writtenHere":true,"retenido":true,"cola":[],"sets":["vnote:John:3:16@ahora:ok"]},"resuelto":null,"otro":{"doc":"S: la suya@-10s","conflictos":["mio=S: la suya@-10s suyo=W: del respaldo@ahora"]}}',
  'true|keepTheirs':
    '{"antes":{"fila":"M: la mia@-20s","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"]},"tras":{"exito":true,"fila":"W: del respaldo@ahora","nube":"W: del respaldo@ahora","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"],"pantalla":{"mio":"W: del respaldo@ahora","suyo":"S: la suya@-10s"},"ownStamps":["ahora"],"writtenHere":true,"retenido":true,"cola":[],"sets":["vnote:John:3:16@ahora:ok"]},"resuelto":{"fila":"S: la suya@ahora","nube":"S: la suya@ahora","conflictos":[],"droppedWrites":0,"lastError":null,"sets":["vnote:John:3:16@ahora:ok"]},"otro":{"doc":"S: la suya@ahora","conflictos":[]}}',
  'true|keepMine':
    '{"antes":{"fila":"M: la mia@-20s","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"]},"tras":{"exito":true,"fila":"W: del respaldo@ahora","nube":"W: del respaldo@ahora","conflictos":["mio=M: la mia@-20s suyo=S: la suya@-10s"],"pantalla":{"mio":"W: del respaldo@ahora","suyo":"S: la suya@-10s"},"ownStamps":["ahora"],"writtenHere":true,"retenido":true,"cola":[],"sets":["vnote:John:3:16@ahora:ok"]},"resuelto":{"fila":"W: del respaldo@ahora","nube":"W: del respaldo@ahora","conflictos":[],"droppedWrites":0,"lastError":null,"sets":["vnote:John:3:16@ahora:ok"]},"otro":{"doc":"S: la suya@-10s","conflictos":["mio=S: la suya@-10s suyo=W: del respaldo@ahora"]}}',
  'false|ninguna':
    '{"antes":{"fila":"M: la mia@-20s","conflictos":[]},"tras":{"exito":true,"fila":"W: del respaldo@ahora","nube":"W: del respaldo@ahora","conflictos":[],"pantalla":null,"ownStamps":[],"writtenHere":null,"retenido":false,"cola":[],"sets":["vnote:John:3:16@ahora:ok"]},"resuelto":null,"otro":{"doc":"W: del respaldo@ahora","conflictos":[]}}',
};
