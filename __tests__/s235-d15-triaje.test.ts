/**
 * R9-949 (S234) — CONVERTIDA al arreglo (la espera a la nube + el piso por
 * doc + el aviso): las filas HUECO dan vuelta (ver el bloque «HUECO M4»), y
 * la opcion A, que aqui se emulaba, es ahora el codigo real. Lo de abajo
 * cuenta lo medido ANTES.
 * S234 (M4) — SONDA, sin tocar `src/`: el restore de un respaldo CON cuenta
 * cuando nada en el aparato conoce la copia de la nube adelantada (+10 min:
 * el otro aparato con el reloj adelantado, o este atrasado). Es el caso que
 * el arreglo decidido de `R9-949` («sellar lo restaurado por encima de lo que
 * el motor conoce del doc») no cubre. Cinco casos (a, b1, b2, c, d; ver
 * `m4`), con la LWW emulada (`mockRuleLww`, `firestore.rules.draft`) y con
 * las reglas de hoy, mas los vecinos que deciden entre las opciones y dos
 * opciones emuladas con `Date.now` durante el import (A y F).
 * Informe: `DOCS/REVIEW_2026-09/_scratch/S234-informes/M4-sin-saber.md`.
 *
 * El arnes (Firestore emulado, el almacen real sobre node:sqlite, `telefono`,
 * `enNube`, `elOtro`, `respaldo`, `reintentar`, `foto`) es el de
 * `s233-sondas-pliegue-restore.test.ts` (lineas 1-1017), con cuatro cosas
 * nuevas en el mock: `mockPrimeraRetenida` y `__entregarServidor` (el
 * primer snapshot espera al test), `mockOcultos` (lo que la cache no tiene),
 * `__caida` y `__nubeCallada` (la red cae y el otro escribe sin que este
 * aparato se entere), y `mockLecturas` (las lecturas puntuales). `foto` se
 * limita a los ids que se le piden. `S234_VER=1` imprime cada fila.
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
/** S234 (M4) — when true, a new listener delivers NOTHING by itself: its
 *  first snapshot waits for the test (`__entregarServidor`), as on a slow
 *  network or before the SDK reaches the server. Reset in beforeEach. */
let mockPrimeraRetenida = false;
/** S234 (M4) — docs of the cloud the device has never seen: the first
 *  snapshot of a listener that comes from the cache (`mockAttachFromCache`)
 *  leaves them out. Reset in beforeEach. */
const mockOcultos = new Set<string>();
/** S234 (M4) — the point reads of a doc (`doc.get()`) issued: each one is a
 *  billed read. Reset in beforeEach. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- el contador de lecturas puntuales (D15), para depurar
let mockLecturas = 0;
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
            mockLecturas += 1;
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
      if (mockPrimeraRetenida)
        return () => {
          snapshotCb = null;
        };
      setImmediate(() => {
        if (snapshotCb !== cb) return;
        const initial: MockChange[] = [];
        const ids = new Set([...serverDocs.keys(), ...ownInFlight.keys()]);
        for (const docId of ids) {
          // S234 (M4) — a cache that never saw the doc.
          if (mockAttachFromCache && mockOcultos.has(docId)) continue;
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
  /** S234 (M4) — the server answers the listener: every doc of the view
   *  the listener does not hold yet (or holds with other data), with
   *  `fromCache: false`, even when empty (the SDK raises it with metadata
   *  changes; the first snapshot always). */
  (coll as MockCollRef & {__entregarServidor: () => void}).__entregarServidor =
    () => {
      const changes: MockChange[] = [];
      const ids = new Set([...serverDocs.keys(), ...ownInFlight.keys()]);
      for (const docId of ids) {
        const change = viewChange(docId);
        if (change) changes.push(change);
      }
      deliver(changes, 'fire', {fromCache: false}, true);
    };
  /** S234 (M4) — the view went back to the cache (the connection dropped):
   *  an event with no change, `fromCache: true`. */
  (coll as MockCollRef & {__caida: () => void}).__caida = () => {
    if (!metadataChanges) return;
    deliver([], 'fire', {fromCache: true}, true);
  };
  /** S234 (M4) — the other device wrote the doc to the cloud and this one
   *  heard nothing (offline): the cloud's copy, with no delivery. */
  (
    coll as MockCollRef & {__nubeCallada: (id: string, data: unknown) => void}
  ).__nubeCallada = (id: string, data: unknown) => {
    serverDocs.set(id, data);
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
  __setRestoreServerWaitForTests,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';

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
  mockPrimeraRetenida = false;
  mockOcultos.clear();
  mockLecturas = 0;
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
// S233 — los ayudantes de las sondas
// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Data = Record<string, unknown>;
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
  __entregarServidor: () => void;
  __caida: () => void;
  __nubeCallada: (id: string, data: unknown) => void;
};
const PATH_N = (uid: string) => `users/${uid}/notes`;
const collN = (uid: string): Coll => {
  mockFirestoreFn().collection(PATH_N(uid));
  return mockCollections.get(PATH_N(uid)) as Coll;
};

const iso = (ms: number) => new Date(ms).toISOString();
const VNOTE = 'vnote:John:3:16';
const J316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';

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

/** La fila local de una nota, como la escribe `applyRemoteNote`. */
const notaLocal = (id: string, note: string, updatedAt: number) => ({
  id,
  book: 'John',
  chapter: 3,
  verse: 16,
  text: J316,
  note,
  createdAt: iso(updatedAt - DAY),
  updatedAt: iso(updatedAt),
});

/** El otro aparato (o uno viejo) escribio el doc en la nube. */
function enNube(uid: string, id: string, data: Data): void {
  collN(uid).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

/** El telefono: el motor real con el adapter real de notas, la cuenta ya
 *  sincronizada hasta `cursor`. */
async function telefono(uid: string, cursor: number): Promise<SyncEngine> {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('notes', uid), String(cursor));
  const engine = new SyncEngine();
  engine.register(notesSyncAdapter as never);
  setSyncEngine(engine);
  await engine.start(uid);
  await settle(30);
  return engine;
}

/** Deja pasar `veces` esperas (1 h cada una: mas que el tope de 30 min, y
 *  mas que el adelanto de 10 min) y pide un flush en cada una. */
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

/** La foto: relojes en segundos desde `T`. */
function foto(engine: SyncEngine, uid: string, T: number, ids: string[]) {
  const s = (n: unknown) =>
    typeof n === 'number' ? Math.round((n - T) / 1000) : null;
  const nota = (d: unknown) => {
    const o = d as Data | undefined | null;
    if (!o) return null;
    return o.deleted === true
      ? `LAPIDA@${s(o.updatedAt)}`
      : `${String(o.note)}@${s(o.updatedAt)}`;
  };
  const filas = sqlite.raw
    .prepare('SELECT id, note, updated_at FROM notes ORDER BY id')
    .all() as Array<{id: string; note: string; updated_at: string}>;
  const st = engine.getState();
  return {
    local: Object.fromEntries(
      filas
        .filter(f => ids.includes(f.id))
        .map(f => [f.id, `${f.note}@${s(Date.parse(f.updated_at))}`]),
    ),
    nube: Object.fromEntries(ids.map(id => [id, nota(collN(uid).__cloud(id))])),
    cola: engine
      .__getQueueForTests()
      .filter(q => ids.includes(q.id))
      .map(q => `${q.id}=${nota(q.data)} x${q.attempts}`),
    conflictos: engine
      .__getConflictsForTests()
      .map(
        c =>
          `${c.docId}: mio=${nota(c.localVersion)} suyo=${nota(c.remoteVersion)}`,
      ),
    droppedWrites: st.droppedWrites,
    lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
    sets: mockSetAttempts
      .filter(a => a.path === PATH_N(uid) && ids.includes(a.id))
      .map(a => `${a.id}@${s(a.updatedAt)}:${a.result || 'en-vuelo'}`),
  };
}

/** Un respaldo con solo notas (las otras secciones, vacias). */
function respaldo(
  notas: Array<{id: string; note: string; updatedAt: number}>,
): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: iso(Date.now() - DAY),
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: notas.map(n => ({
        id: n.id,
        book: 'John',
        chapter: 3,
        verse: 16,
        text: J316,
        note: n.note,
        createdAt: iso(n.updatedAt - DAY),
        updatedAt: iso(n.updatedAt),
      })),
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

// =============================================================
// REVISOR S234 — sondas propias (no son parte de la rama)
// =============================================================
const ver = (titulo: string, o: unknown): void => {
  process.stdout.write(`\n[rev] ${titulo}\n${JSON.stringify(o, null, 1)}\n`);
};

/** El aparato tiene la vieja (T - 2 h); la nube, la copia +10 min que este
 *  aparato NO recibio; el oyente de notas FALLA (antes o durante la espera
 *  del import). */
// =============================================================
// D15 (S235) — sondas del lector adversario. El arnés de arriba es el de
// `s234-r9-949-oyente-caido.test.ts`, copiado tal cual.
// =============================================================
type CollK = Coll & {__kill: (e: Error) => void};

/** El aparato tiene la vieja (T - 2 h); la nube, la copia +10 min, que el
 *  servidor YA entregó y el motor aplicó (la espera no tiene nada que esperar). */
async function telefonoAlDia(uid: string, lww: boolean) {
  mockRuleLww = lww;
  const T = Date.now();
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  await bibleDB.applyRemoteNote(
    notaLocal(VNOTE, 'V: la vieja', T - 2 * HOUR),
    true,
  );
  enNube(uid, VNOTE, notaRemota('N: de la nube', T + 10 * MIN));
  const engine = await telefono(uid, T - 30 * MIN);
  await settle(30);
  return {engine, T};
}

describe('D15 — sondas', () => {
  it('D15-a: el oyente cae DESPUES de haber aplicado el snapshot del servidor: el import avisa «no se pudo confirmar» aunque lo restaurado gana', async () => {
    const uid = 'u-d15-a';
    const {engine, T} = await telefonoAlDia(uid, true);
    const antes = foto(engine, uid, T, [VNOTE]);
    (collN(uid) as CollK).__kill(
      Object.assign(new Error('unavailable'), {code: 'firestore/unavailable'}),
    );
    await settle(30);
    __setRestoreServerWaitForTests(400);
    let res;
    try {
      res = await importBackup(
        respaldo([{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}]),
      );
    } finally {
      __setRestoreServerWaitForTests(null);
    }
    await settle(30);
    await reintentar(engine, 2);
    const final = foto(engine, uid, T, [VNOTE]);
    ver('D15-a', {antes, res, final});
    expect(antes.local).toEqual({[VNOTE]: 'N: de la nube@600'});
    expect(res).toHaveProperty('cloudUnconfirmed', true);
    expect(final.local).toEqual({[VNOTE]: 'W: del respaldo@600'});
    expect(final.nube).toEqual({[VNOTE]: 'W: del respaldo@600'});
  });

  it.each([true, false])(
    'D15-b: una copia +20 min llega entre el fin de la espera y el freno (en `onPhase(restoring)`): el piso no la ve (LWW %s)',
    async lww => {
      const uid = `u-d15-b-${lww}`;
      const {engine, T} = await telefonoAlDia(uid, lww);
      const res = await importBackup(
        respaldo([{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}]),
        {
          onPhase: f => {
            if (f === 'restoring') {
              enNube(uid, VNOTE, notaRemota('N2: del otro', T + 20 * MIN));
            }
          },
        },
      );
      const alVolver = foto(engine, uid, T, [VNOTE]);
      await settle(30);
      await reintentar(engine, 9);
      const final = foto(engine, uid, T, [VNOTE]);
      ver(`D15-b lww=${lww}`, {res, alVolver, final});
      expect(res).not.toHaveProperty('cloudUnconfirmed');
      // Lo restaurado se selló sobre la +10 min (601), no sobre la +20 min
      // que ya había llegado al oyente.
      expect(alVolver.local).toEqual({[VNOTE]: 'W: del respaldo@600'});
      // Aquí, la copia +20 min gana (se aplica al soltar el freno).
      expect(final.local).toEqual({[VNOTE]: 'N2: del otro@1200'});
      // En la nube: con la LWW, la +20 min (la subida del respaldo, negada,
      // sale sin aviso); con las reglas de hoy, lo restaurado (600) PISA a la
      // +20 min: la nube y los dos aparatos quedan distintos (R9-126).
      expect(final.nube).toEqual({
        [VNOTE]: lww ? 'N2: del otro@1200' : 'W: del respaldo@600',
      });
      expect(final.droppedWrites).toBe(0);
    },
  );

  it('D15-c: la sesion cambia a OTRA cuenta durante la espera: el import falla entero (nada escrito) y el freno se suelta', async () => {
    const uid = 'u-d15-c';
    mockRuleLww = true;
    const T = Date.now();
    await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
    await bibleDB.applyRemoteNote(
      notaLocal(VNOTE, 'V: la vieja', T - 2 * HOUR),
      true,
    );
    mockPrimeraRetenida = true;
    const engine = await telefono(uid, T - 30 * MIN);
    __setRestoreServerWaitForTests(400);
    let error: unknown = null;
    let res: unknown = null;
    try {
      res = await importBackup(
        respaldo([{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}]),
        {
          onPhase: f => {
            if (f === 'awaitingCloud') {
              engine.stop();
              void engine.start('u-d15-c-otra');
            }
          },
        },
      ).catch(e => {
        error = e;
        return null;
      });
    } finally {
      __setRestoreServerWaitForTests(null);
      mockPrimeraRetenida = false;
    }
    await settle(30);
    const local = foto(engine, uid, T, [VNOTE]).local;
    const cola = engine.__getQueueForTests().map(q => `${q.uid}:${q.id}`);
    // El freno: una entrega para la cuenta nueva se aplica (no queda frenada).
    ver('D15-c', {res, error: String(error), local, cola});
    expect(res).toBeNull();
    expect(String(error)).not.toBe('null');
    expect(local).toEqual({[VNOTE]: 'V: la vieja@-7200'});
    expect(cola).toEqual([]);
    // El freno se soltó.
    expect(
      (engine as unknown as {restoresHolding: number}).restoresHolding,
    ).toBe(0);
  });
});

// =============================================================
// S235 — TRIAJE de D15 (agente Opus): controles y filas que deciden la clase
// de cada hallazgo. Fijan la conducta de HOY en verde. Informe:
// `DOCS/REVIEW_2026-09/_scratch/S235-d15-triaje/triaje-D15.md`.
// =============================================================
const W = (T: number) =>
  respaldo([{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}]);

describe('S235 triaje D15', () => {
  it('D15-a CONTROL: el mismo aparato al dia, SIN oyente caido: no hay aviso y lo restaurado gana', async () => {
    const uid = 'u-t15-a0';
    const {engine, T} = await telefonoAlDia(uid, true);
    __setRestoreServerWaitForTests(400);
    let res;
    try {
      res = await importBackup(W(T));
    } finally {
      __setRestoreServerWaitForTests(null);
    }
    await settle(30);
    await reintentar(engine, 2);
    const final = foto(engine, uid, T, [VNOTE]);
    ver('T15-a0', {res, final});
    expect(res).not.toHaveProperty('cloudUnconfirmed');
    expect(final.local).toEqual({[VNOTE]: 'W: del respaldo@600'});
    expect(final.nube).toEqual({[VNOTE]: 'W: del respaldo@600'});
  });

  it.each([true, false])(
    'D15-a DISEÑO: el oyente cae DESPUES de ponerse al dia y el otro escribe +20 min sin que este aparato lo oiga: el aviso es lo unico que lo dice (LWW %s)',
    async lww => {
      const uid = `u-t15-a1-${lww}`;
      const {engine, T} = await telefonoAlDia(uid, lww);
      (collN(uid) as CollK).__kill(
        Object.assign(new Error('unavailable'), {
          code: 'firestore/unavailable',
        }),
      );
      await settle(30);
      collN(uid).__nubeCallada(VNOTE, notaRemota('N2: del otro', T + 20 * MIN));
      __setRestoreServerWaitForTests(400);
      let res;
      try {
        res = await importBackup(W(T));
      } finally {
        __setRestoreServerWaitForTests(null);
      }
      await settle(30);
      await reintentar(engine, 9);
      const final = foto(engine, uid, T, [VNOTE]);
      ver(`T15-a1 lww=${lww}`, {res, final});
      // Lo que daria «caido DESPUES de ponerse al dia = confirmado» (el arreglo
      // que sugiere D15): sin el aviso, la LWW pierde lo restaurado sin
      // `droppedWrites`; con las reglas de hoy lo restaurado pisa a N2.
      expect(res).toHaveProperty('cloudUnconfirmed', true);
      expect(final.local).toEqual({
        [VNOTE]: lww ? 'N2: del otro@1200' : 'W: del respaldo@600',
      });
      expect(final.nube).toEqual(final.local);
      expect(final.droppedWrites).toBe(0);
    },
  );

  // [momento, LWW, local al volver, local al final, nube al final]
  it.each([
    ['awaitingCloud', true, 'W@1200', 'W@1200', 'W@1200'],
    ['restoring', true, 'W@600', 'N2@1200', 'N2@1200'],
    ['despues', true, 'W@600', 'N2@1200', 'N2@1200'],
    ['awaitingCloud', false, 'W@1200', 'W@1200', 'W@1200'],
    ['restoring', false, 'W@600', 'N2@1200', 'W@600'],
    ['despues', false, 'W@600', 'W@600', 'W@600'],
  ] as const)(
    'D15-b: la copia +20 min del otro llega en %s (LWW %s): antes de la espera el piso la ve; en la ventana de D15, como despues del import (D14-4)',
    async (momento, lww, alVolverEsperado, localEsperado, nubeEsperada) => {
      const uid = `u-t15-b-${momento}-${lww}`;
      const {engine, T} = await telefonoAlDia(uid, lww);
      const n2 = () =>
        enNube(uid, VNOTE, notaRemota('N2: del otro', T + 20 * MIN));
      const res = await importBackup(W(T), {
        onPhase: f => {
          if (f === momento) n2();
        },
      });
      if (momento === 'despues') n2();
      const alVolver = foto(engine, uid, T, [VNOTE]);
      await settle(30);
      await reintentar(engine, 9);
      const final = foto(engine, uid, T, [VNOTE]);
      ver(`T15-b ${momento} lww=${lww}`, {res, alVolver, final});
      const txt = (o: Record<string, string | null>) =>
        o[VNOTE]?.replace(': del respaldo', '').replace(': del otro', '');
      expect(res).not.toHaveProperty('cloudUnconfirmed');
      expect(txt(alVolver.local)).toBe(alVolverEsperado);
      expect(txt(final.local)).toBe(localEsperado);
      expect(txt(final.nube)).toBe(nubeEsperada);
      expect(final.droppedWrites).toBe(0);
      expect(final.conflictos).toEqual([]);
    },
  );

  const tarjeta = (verseKey: string, updatedAt: number) => ({
    verseKey,
    bookName: 'John',
    chapter: 3,
    verse: 16,
    text: 't',
    version: 'RVR1960',
    box: 2,
    dueAt: '2026-12-01T00:00:00.000Z',
    addedAt: '2026-01-01T00:00:00.000Z',
    lastReviewedAt: null,
    reviewCount: 1,
    lapseCount: 0,
    ease: 2.5,
    updatedAt,
  });

  // [titulo, clave del mazo en disco (null: sin mazo), clave en el archivo,
  //  el mazo local despues, lo subido]
  it.each([
    [
      'CONTROL sin mazo en disco: sin piso, el reloj del restore',
      null,
      'John/3/16',
      {'John/3/16': 'John/3/16@0'},
      ['John~3~16@0'], // el id del doc en la nube: `/` → `~`
    ],
    [
      'CONTROL clave = verseKey: el piso del disco (+10 min)',
      'John/3/16',
      'John/3/16',
      {'John/3/16': 'John/3/16@600'},
      ['John~3~16@600'], // el id del doc en la nube: `/` → `~`
    ],
    [
      'D15-6 tal cual (el archivo trae otra clave): el piso se encuentra igual',
      'John/3/16',
      'X/9/9',
      {'X/9/9': 'John/3/16@600'},
      ['John~3~16@600'], // el id del doc en la nube: `/` → `~`
    ],
    [
      'RESIDUO (el disco ya trae otra clave de un import editado a mano): sin piso',
      'X/9/9',
      'John/3/16',
      {'John/3/16': 'John/3/16@0'},
      ['John~3~16@0'], // el id del doc en la nube: `/` → `~`
    ],
  ] as const)(
    'D15-6 %s',
    async (_t, enDisco, clave, mazoEsperado, subidoEsperado) => {
      const uid = `u-t15-6-${String(enDisco)}-${clave}`;
      mockRuleLww = true;
      const T = Date.now();
      // El mazo del aparato, como lo escribe la app: la clave es el verseKey,
      // con la copia +10 min.
      if (enDisco) {
        await AsyncStorage.setItem(
          '@memory_deck',
          JSON.stringify({[enDisco]: tarjeta('John/3/16', T + 10 * MIN)}),
        );
      }
      const engine = await telefono(uid, T - 30 * MIN);
      const payload = {
        ...W(T),
        bible: {...W(T).bible, notes: []},
        memory: {memoryDeck: {[clave]: tarjeta('John/3/16', T - DAY)}},
      } as unknown as BackupPayload;
      __setRestoreServerWaitForTests(200);
      let res;
      try {
        res = await importBackup(payload);
      } finally {
        __setRestoreServerWaitForTests(null);
      }
      const mazo = JSON.parse(
        (await AsyncStorage.getItem('@memory_deck')) ?? '{}',
      ) as Record<string, {verseKey: string; updatedAt: number}>;
      const s = (n: number) => Math.round((n - T) / 1000);
      const local = Object.fromEntries(
        Object.entries(mazo).map(([k, c]) => [
          k,
          `${c.verseKey}@${s(c.updatedAt)}`,
        ]),
      );
      const cola = engine
        .__getQueueForTests()
        .filter(q => q.collection === 'memoryCards')
        .map(q => `${q.id}@${s((q.data as {updatedAt: number}).updatedAt)}`);
      await settle(30);
      const subido = mockSetAttempts
        .filter(a => a.path === `users/${uid}/memoryCards`)
        .map(a => `${a.id}@${s(a.updatedAt)}`);
      ver(`T15-6 ${String(enDisco)} ${clave}`, {res, local, cola, subido});
      expect(local).toEqual(mazoEsperado);
      expect([...new Set([...cola, ...subido])]).toEqual(subidoEsperado);
    },
  );
});
