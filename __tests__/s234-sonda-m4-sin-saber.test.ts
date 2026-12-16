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
import {LOCAL_STORE_OWNER_KEY} from '../src/lib/sync/localStoreOwner';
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

/**
 * El OTRO aparato (de la misma cuenta) se engancha desde cero y recibe lo que
 * hay en la nube, con su copia local `copias` (`id` → doc). El telefono ya
 * esta parado (el mock tiene un oyente por coleccion). Su propio AsyncStorage:
 * el del telefono se guarda y se repone.
 */
async function elOtro(
  uid: string,
  copias: Record<string, Data>,
): Promise<Record<string, string | string[]>> {
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(cursorStorageKey('notes', uid), '0');
    const tienda = new Map<string, Data>(Object.entries(copias));
    const e = new SyncEngine();
    e.register({
      collection: 'notes',
      async getLocal(id: string) {
        return (tienda.get(id) as never) ?? null;
      },
      async applyRemoteUpsert(id: string, data: Data) {
        tienda.set(id, data);
      },
      async applyRemoteDelete(id: string) {
        tienda.delete(id);
      },
      async pullAllLocal() {
        return [...tienda.entries()].map(([id, data]) => ({id, data}));
      },
      getMaterialFields: () => ['note', 'text'],
    } as never);
    await e.start(uid);
    await settle(30);
    // Un conflicto «mio / suyo» que se le levanta (la persona lo ve).
    const conflictos = e
      .__getConflictsForTests()
      .map(
        c =>
          `${c.docId}: mio=${String((c.localVersion as Data | null)?.note)} suyo=${String((c.remoteVersion as Data | null)?.note)}`,
      );
    e.stop();
    await settle();
    return {
      ...Object.fromEntries(
        [...tienda.entries()].map(([id, d]) => [id, String(d.note)]),
      ),
      conflictos,
    };
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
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
// S234 (M4) — el restore con cuenta cuando NADA en el aparato conoce la
// copia adelantada de la nube
// =============================================================

const EXITO = {
  formatVersion: 2,
  restoredSections: ['favorites', 'notes', 'highlights', 'memoryDeck'],
  failedSections: [],
  asyncStorageWriteFailed: false,
};

type Caso = 'a' | 'b1' | 'b2' | 'c' | 'd';

/**
 * Un restore con cuenta de una nota (`VNOTE`, reloj del archivo T - 1 dia)
 * con la copia de la nube en `nubeAt` (el otro aparato), que este aparato
 * NO recibio todavia al restaurar:
 *  - a: sesion iniciada, el oyente no entrego su primer snapshot (la red
 *    lenta); despues el servidor contesta;
 *  - b1: la app arranco sin red: el oyente entrega la cache (`fromCache`),
 *    que no tiene la copia; despues vuelve la red;
 *  - b2: con la sesion ya al dia, se cae la red (la vista vuelve a la
 *    cache), el otro aparato escribe mientras tanto; despues vuelve la red;
 *  - c: sin sesion (el motor parado), solo el dueno del almacen, y sin fila
 *    local del doc; despues la persona inicia sesion;
 *  - d: un aparato nuevo recien logueado (sin marca del bulk push, sin
 *    cursor, sin fila), antes de la primera entrega; despues el servidor.
 * En a, b1 y b2 el aparato tiene la version vieja de la nota (T - 2 h).
 */
interface Opciones {
  /** La opcion A, emulada: el servidor contesta ANTES del import. */
  esperar?: boolean;
  /** Y el import sella por encima de lo que el motor conoce del doc (lo que
   *  pide `R9-949`), emulado con `Date.now` durante el import. */
  sellarSobre?: boolean;
  /** La hora del aparato cuando llega la copia, desde T (la red vuelve
   *  despues). */
  ahoraAlLlegar?: number;
  /** La opcion F, emulada: el import sella en T + `sellarEn` (un margen
   *  hacia el futuro), sin mirar nada. */
  sellarEn?: number;
  /** Las esperas de 1 h despues de la llegada (por omision, 2). */
  esperas?: number;
  /** Otras tantas notas en el respaldo (versiculos distintos). */
  muchas?: number;
  /** R9-949 — el servidor NO contesta mientras el import espera: vence el
   *  plazo (acortado a 300 ms). */
  sinEntregar?: boolean;
}

async function m4(
  caso: Caso,
  uid: string,
  lww: boolean,
  nubeAt: number,
  op: Opciones = {},
) {
  mockRuleLww = lww;
  const T = Date.now();
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  const vieja = T - 2 * HOUR;
  const nueva = notaRemota('N: de la nube', nubeAt);
  if (caso === 'a' || caso === 'b1' || caso === 'b2') {
    await bibleDB.applyRemoteNote(notaLocal(VNOTE, 'V: la vieja', vieja), true);
  }
  let engine: SyncEngine;
  if (caso === 'b2') {
    enNube(uid, VNOTE, notaRemota('V: la vieja', vieja));
    engine = await telefono(uid, T - 30 * MIN);
    collN(uid).__caida();
    await settle(30);
    collN(uid).__nubeCallada(VNOTE, nueva);
  } else {
    // Sin oyente: la nube la tiene, el aparato no se entera.
    enNube(uid, VNOTE, nueva);
    if (caso === 'a') {
      mockPrimeraRetenida = true;
      engine = await telefono(uid, T - 30 * MIN);
    } else if (caso === 'b1') {
      mockAttachFromCache = true;
      mockOcultos.add(VNOTE);
      engine = await telefono(uid, T - 30 * MIN);
    } else if (caso === 'c') {
      await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(
        cursorStorageKey('notes', uid),
        String(T - 30 * MIN),
      );
      engine = new SyncEngine();
      engine.register(notesSyncAdapter as never);
      setSyncEngine(engine);
    } else {
      mockPrimeraRetenida = true;
      engine = new SyncEngine();
      engine.register(notesSyncAdapter as never);
      setSyncEngine(engine);
      await engine.start(uid);
      await settle(30);
    }
  }
  const ids = [VNOTE];
  if (op.esperar) {
    collN(uid).__entregarServidor();
    await settle(30);
  }
  const lecturasAntes = mockLecturas;
  // Lo que el motor sabe del doc al restaurar (lo que usaria `R9-949`).
  const sabia = engine.newestKnownClock('notes', VNOTE);
  const cuenta = await engine.queueAccount();
  const archivo = respaldo([
    {id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY},
  ]);
  for (let i = 0; i < (op.muchas ?? 0); i++) {
    const chapter = 1 + Math.floor(i / 20);
    const verse = 1 + (i % 20);
    (archivo.bible.notes as unknown as Data[]).push({
      id: `vnote:Genesis:${chapter}:${verse}`,
      book: 'Genesis',
      chapter,
      verse,
      text: 't',
      note: `W${i}`,
      createdAt: iso(T - 2 * DAY),
      updatedAt: iso(T - DAY - i),
    });
  }
  const sello = op.sellarSobre
    ? jest.spyOn(Date, 'now').mockReturnValue(Math.max(T, sabia + 1))
    : op.sellarEn
      ? jest.spyOn(Date, 'now').mockReturnValue(T + op.sellarEn)
      : null;
  let res;
  const fases: string[] = [];
  // R9-949 (S234) — el import espera a la nube (`awaitServerCaughtUp`):
  // salvo `sinEntregar`, el servidor contesta MIENTRAS espera (c no espera:
  // sin sesion). Con `sinEntregar`, el plazo (acortado) vence.
  const entregar = !op.sinEntregar && !op.esperar && caso !== 'c';
  if (op.sinEntregar) __setRestoreServerWaitForTests(300);
  try {
    const importando = importBackup(archivo, {
      onPhase: f => fases.push(f),
    });
    if (entregar) {
      await settle(30);
      collN(uid).__entregarServidor();
    }
    res = await importando;
  } finally {
    sello?.mockRestore();
    __setRestoreServerWaitForTests(null);
  }
  await settle(30);
  const lecturasDelImport = mockLecturas - lecturasAntes;
  const alRestaurar = foto(engine, uid, T, ids);
  // Llega la copia: el servidor contesta, vuelve la red, o inicia sesion.
  const reloj = op.ahoraAlLlegar
    ? jest.spyOn(Date, 'now').mockReturnValue(T + op.ahoraAlLlegar)
    : null;
  try {
    if (caso === 'c') {
      await engine.start(uid);
    } else {
      collN(uid).__entregarServidor();
    }
    await settle(30);
  } finally {
    reloj?.mockRestore();
  }
  const alLlegar = foto(engine, uid, T, ids);
  await reintentar(engine, op.esperas ?? 2);
  const final = foto(engine, uid, T, ids);
  // Lo que costo en lecturas: las puntuales (`doc.get()`) y los docs que
  // entrego el oyente de este aparato (cada uno, una lectura facturada).
  const costo = {
    lecturasDelImport,
    lecturas: mockLecturas,
    entregados: mockDelivered.filter(
      d => d.path === PATH_N(uid) && d.via !== 'echo' && d.via !== 'ack',
    ).length,
    subidas: mockSetAttempts.filter(a => a.path === PATH_N(uid)).length,
  };
  engine.stop();
  await settle();
  mockPrimeraRetenida = false;
  mockAttachFromCache = false;
  const otro = await elOtro(uid, {[VNOTE]: nueva});
  // Solo el doc de la sonda (las `muchas` llegan todas).
  const otroAparato = {[VNOTE]: otro[VNOTE], conflictos: otro.conflictos};
  return {
    res,
    fases,
    cuenta: cuenta === uid ? 'la cuenta' : cuenta,
    sabia: sabia === 0 ? 0 : Math.round((sabia - T) / 1000),
    alRestaurar,
    alLlegar,
    final,
    otroAparato,
    costo,
  };
}

const outM4 = (titulo: string, o: unknown): void => {
  if (process.env.S234_VER !== '1') return;
  process.stdout.write(`\n[s234] ${titulo}\n${JSON.stringify(o, null, 1)}\n`);
};

// -------------------------------------------------------------
// HUECO M4 — MEDIDO en la 234, antes de `R9-949`: en los cinco casos el
// restore se perdia CALLADO, con la LWW y con las reglas de hoy por igual: la
// entrada restaurada (@0) esperaba en la cola sin subir (`awaitsServer`,
// `R9-198`), y cuando la copia +10 min llegaba, el LWW del cliente la aplicaba
// sobre lo restaurado y sacaba la entrada (`dropQueuedOlderThan`). Ningun
// `set()`, ni aviso; `importBackup` decia exito.
// R9-949 (S234) — ARREGLADO con la espera (decision de Victor: «esperar a la
// nube + aviso»): el import espera, con plazo, a que cada coleccion tenga el
// snapshot del servidor aplicado (`awaitServerCaughtUp`), y recien entonces
// sella por encima de lo que se sabe. En a, b1, b2 y d el servidor contesta
// durante la espera: lo restaurado sube con FUT + 1 y gana aqui y en la nube;
// el otro aparato, a 1 ms, levanta el conflicto «mio / suyo» (la consecuencia
// aceptada). Sin sesion (c) no hay a quien esperar: el restore sigue como
// antes (se pierde al llegar la copia) y lo DICE (`cloudUnconfirmed`). Igual
// cuando el plazo vence (la fila «plazo vencido»).
// -------------------------------------------------------------

const FASES = ['awaitingCloud', 'restoring'];

/** R9-949 — lo que queda cuando el servidor contesto durante la espera: lo
 *  restaurado gana aqui y en la nube desde el import. */
function ganaIgual() {
  const f = {
    local: {[VNOTE]: 'W: del respaldo@600'},
    nube: {[VNOTE]: 'W: del respaldo@600'},
    cola: [],
    conflictos: [],
    droppedWrites: 0,
    lastError: null,
    sets: [`${VNOTE}@600:ok`],
  };
  return {
    res: EXITO,
    fases: FASES,
    cuenta: 'la cuenta',
    sabia: 0,
    alRestaurar: f,
    alLlegar: f,
    final: f,
    otroAparato: {
      [VNOTE]: 'N: de la nube',
      conflictos: [`${VNOTE}: mio=N: de la nube suyo=W: del respaldo`],
    },
  };
}

/** Lo que deja la copia de la nube cuando nadie la supo al restaurar (sin
 *  sesion, o el plazo vencido): se pierde como antes, pero CON aviso. */
function perdido(nube: string) {
  const foto0 = (local: string, cola: string[]) => ({
    local: {[VNOTE]: local},
    nube: {[VNOTE]: nube},
    cola,
    conflictos: [],
    droppedWrites: 0,
    lastError: null,
    sets: [],
  });
  return {
    res: {...EXITO, cloudUnconfirmed: true},
    fases: FASES,
    cuenta: 'la cuenta',
    sabia: 0,
    alRestaurar: foto0('W: del respaldo@0', [`${VNOTE}=W: del respaldo@0 x0`]),
    alLlegar: foto0(nube, []),
    final: foto0(nube, []),
    otroAparato: {[VNOTE]: 'N: de la nube', conflictos: []},
  };
}

const sinCosto = (o: Record<string, unknown>) => {
  const {costo: _costo, ...resto} = o;
  return resto;
};

const CASOS: Array<[Caso, string]> = [
  ['a', 'sesion iniciada, antes de la primera entrega del oyente'],
  ['b1', 'la app arranco sin red (el oyente entrega la cache, sin la copia)'],
  ['b2', 'se cayo la red con la sesion al dia; el otro escribio entretanto'],
  ['d', 'un aparato nuevo recien logueado, antes de la primera entrega'],
];

describe('S234 M4 — el restore con cuenta cuando nada en el aparato conoce la copia +10 min', () => {
  for (const [caso, que] of CASOS) {
    it(`R9-949 (S234): M4 ${caso} (${que}), reglas LWW: el import espera al servidor, sella por encima de la copia y gana aqui y en la nube; 0 lecturas puntuales`, async () => {
      const T = Date.now();
      const r = await m4(caso, `u-${caso}-lww`, true, T + 10 * MIN);
      outM4(`${caso} LWW`, r);
      expect(sinCosto(r)).toEqual(ganaIgual());
      expect(r.costo.lecturasDelImport).toBe(0);
      expect(r.costo.lecturas).toBe(0);
      expect(r.costo.entregados).toBe(1);
    });

    it(`R9-949 (S234): M4 ${caso}, reglas de hoy: lo mismo`, async () => {
      const T = Date.now();
      const r = await m4(caso, `u-${caso}-hoy`, false, T + 10 * MIN);
      outM4(`${caso} hoy`, r);
      expect(sinCosto(r)).toEqual(ganaIgual());
    });
  }

  it.each([
    ['reglas LWW', true],
    ['reglas de hoy', false],
  ] as const)(
    'R9-949 (S234): M4 c (sin sesion, solo el dueno del almacen), %s: no hay a quien esperar; el restore sigue, se pierde al llegar la copia y lo dice (`cloudUnconfirmed`)',
    async (_n, lww) => {
      const T = Date.now();
      const r = await m4('c', `u-c-${lww}`, lww, T + 10 * MIN);
      outM4(`c ${_n}`, r);
      expect(sinCosto(r)).toEqual(perdido('N: de la nube@600'));
    },
  );

  it('R9-949 (S234): M4 a, el PLAZO VENCE sin que el servidor conteste: el restore sigue con lo que sabe, lo dice (`cloudUnconfirmed`), y la copia que llega despues gana', async () => {
    const T = Date.now();
    const r = await m4('a', 'u-a-plazo', true, T + 10 * MIN, {
      sinEntregar: true,
    });
    outM4('a plazo', r);
    expect(sinCosto(r)).toEqual(perdido('N: de la nube@600'));
  });

  for (const [caso] of [...CASOS, ['c', ''] as [Caso, string]]) {
    it(`CONTROL S234 M4 ${caso}, reglas LWW, la copia de la nube sana (- 1 h): el restore gana aqui, en la nube y en el otro aparato`, async () => {
      const T = Date.now();
      const r = await m4(caso, `u-${caso}-ctl`, true, T - HOUR);
      outM4(`${caso} control`, r);
      expect(r.final.local).toEqual({[VNOTE]: 'W: del respaldo@0'});
      expect(r.final.nube).toEqual({[VNOTE]: 'W: del respaldo@0'});
      expect(r.final.droppedWrites).toBe(0);
      expect(r.otroAparato).toEqual({
        [VNOTE]: 'W: del respaldo',
        conflictos: [],
      });
      expect(r.res?.cloudUnconfirmed).toBe(caso === 'c' ? true : undefined);
    });
  }

  it('R9-949 (S234): el tamaño no cambia nada: con 1 000 notas mas en el respaldo, la espera no cuesta lecturas y el doc de la copia +10 min gana', async () => {
    const T = Date.now();
    const r = await m4('a', 'u-a-mil', true, T + 10 * MIN, {muchas: 1000});
    outM4('a mil', r);
    expect(r.final.nube).toEqual({[VNOTE]: 'W: del respaldo@600'});
    expect(r.costo.lecturasDelImport).toBe(0);
    expect(r.costo.lecturas).toBe(0);
    expect(r.costo.entregados).toBe(1);
  });
});

// -------------------------------------------------------------
// Los vecinos que decidian entre las opciones, y la opcion F emulada sin
// tocar `src/` (con `Date.now` durante el import). ORDEN: las filas que
// emulan un sello mueven `lastRestoreTop` (de modulo, `BackupService`) hacia
// adelante; van al final del archivo. La opcion A, que aqui se emulaba, es
// ahora el arreglo (`R9-949`): sus filas pasaron arriba.
// -------------------------------------------------------------

describe('S234 M4 — los vecinos y las opciones, emuladas', () => {
  it('R9-949 (S234): VECINO b2 con relojes SANOS: el otro edita DESPUES del restore (T + 5 min) y la red vuelve a T + 20 min (el plazo vence antes): la edicion posterior gana, por LWW, y el import lo avisa', async () => {
    const T = Date.now();
    const r = await m4('b2', 'u-b2-sano', true, T + 5 * MIN, {
      ahoraAlLlegar: 20 * MIN,
      sinEntregar: true,
    });
    outM4('b2 sano', r);
    expect(sinCosto(r)).toEqual(perdido('N: de la nube@300'));
  });

  it('R9-949 (S234): VECINO, el motor YA sabe (el servidor contesto antes del import; la copia con marca): el restore sella por encima y gana sin una negacion; antes, 8 negaciones y el aviso (`droppedWrites` 1)', async () => {
    const T = Date.now();
    const r = await m4('a', 'u-a-sabe', true, T + 10 * MIN, {
      esperar: true,
      esperas: 9,
    });
    outM4('a sabe', r);
    expect(r.sabia).toBe(600);
    expect(r.alRestaurar.sets).toEqual([`${VNOTE}@600:ok`]);
    expect(r.final).toEqual({
      local: {[VNOTE]: 'W: del respaldo@600'},
      nube: {[VNOTE]: 'W: del respaldo@600'},
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      sets: [`${VNOTE}@600:ok`],
    });
    expect(r.costo.lecturas).toBe(0);
    expect(r.otroAparato).toEqual({
      [VNOTE]: 'N: de la nube',
      conflictos: [`${VNOTE}: mio=N: de la nube suyo=W: del respaldo`],
    });
  });

  it('R9-949 (S234): VECINO, lo mismo con las reglas de hoy: sube con FUT + 1 (antes @0, que el otro aparato ignoraba: la pieza (2) de R9-126)', async () => {
    const T = Date.now();
    const r = await m4('a', 'u-a-sabe-hoy', false, T + 10 * MIN, {
      esperar: true,
    });
    outM4('a sabe hoy', r);
    expect(r.final.nube).toEqual({[VNOTE]: 'W: del respaldo@600'});
    expect(r.final.sets).toEqual([`${VNOTE}@600:ok`]);
    expect(r.otroAparato).toEqual({
      [VNOTE]: 'N: de la nube',
      conflictos: [`${VNOTE}: mio=N: de la nube suyo=W: del respaldo`],
    });
  });

  // F = sellar con un margen hacia el futuro (T + 1 h), sin mirar nada.
  it('S234 M4 — OPCION F emulada (T + 1 h), c sin sesion: cierra el caso (el restore gana en los tres lados, sin conflicto)', async () => {
    const T = Date.now();
    const r = await m4('c', 'u-c-F', true, T + 10 * MIN, {sellarEn: HOUR});
    outM4('c F', r);
    expect(r.final.local).toEqual({[VNOTE]: 'W: del respaldo@3600'});
    expect(r.final.nube).toEqual({[VNOTE]: 'W: del respaldo@3600'});
    expect(r.otroAparato).toEqual({[VNOTE]: 'W: del respaldo', conflictos: []});
  });

  it('S234 M4 — RIESGO de F: con relojes SANOS (b2) pisa, callado y en los dos aparatos, la edicion que el otro hizo DESPUES del restore', async () => {
    const T = Date.now();
    const r = await m4('b2', 'u-b2-F', true, T + 5 * MIN, {
      sellarEn: HOUR,
      ahoraAlLlegar: 20 * MIN,
    });
    outM4('b2 sano F', r);
    expect(r.final).toEqual({
      local: {[VNOTE]: 'W: del respaldo@3600'},
      nube: {[VNOTE]: 'W: del respaldo@3600'},
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
      sets: [`${VNOTE}@3600:ok`],
    });
    expect(r.otroAparato).toEqual({[VNOTE]: 'W: del respaldo', conflictos: []});
  });
});
