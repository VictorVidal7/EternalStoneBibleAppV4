/**
 * S233 (carril G) — D11-F3: el sello de una lapida con DOS motores montados
 * de la misma cuenta (el arbol viejo y el nuevo, R9-761). Lo que se escribe
 * en el motor viejo va a la cola del nuevo (`forwardWrites`) tal cual; las
 * marcas de lo que subio (`ownStamps`, `recentAcked`, la cola) y la
 * intencion del borrado (`noteIntent` se reenvia, R9-761) viven en el nuevo.
 * `queueDelete` y `batchEntity` sellaban solo con lo que conoce el motor que
 * llama, y la lapida salia POR DEBAJO de mi edicion subida desde el nuevo:
 * el otro aparato la ignoraba (reglas de hoy) o el servidor la negaba (LWW)
 * y el doc volvia. `resolveConflict` ya miraba al escritor
 * (`sameAccountWriter`, R9-782).
 *
 * MEDIDO antes del arreglo (cfa9f69c, y lo mismo con el `src/lib/sync` de
 * d8097c61: ANTERIOR a la 233): a-e sellaban con la hora de ahora
 * (lapida - FUT = -599 986 ms); con LWW la nube negaba 8 veces, W volvia a
 * la fila local y quedaba el aviso (`droppedWrites` 1). El CONTROL (el
 * borrado en el nuevo) ya daba FUT + 1.
 * ARREGLADO (D11-F3): la lapida se sella tambien sobre lo que conoce el motor
 * al que va (`forwardTarget`): `newestClockOf` y, en `queueDelete`, el
 * `seen` de su intencion (fila d).
 * NO cubria el relevo al reves (lector S1: el anuncio en el viejo y el
 * borrado en un nuevo montado sin sesion, que no reenvia a nadie): R9-951,
 * arreglado en la S234 (abajo).
 *
 * Dos motores DIRECTOS (`new SyncEngine()` + `register` + `revive()` +
 * `start`, el mismo adaptador: la misma tienda), como `dosMotores` de
 * `s230-r9-126-negacion.test.ts` y las sondas del lector «dos motores»
 * (S1, S2). El mock de Firestore tiene UN oyente por coleccion: el del motor
 * que se engancho ultimo (el nuevo); el viejo no oye nada despues.
 *
 * El arnes de Firestore (hasta la raya «S233») es el de
 * `s231-d2-sondas-sellos.test.ts` (lineas 30-652), sin cambios; la nube
 * niega un `updatedAt` menor que el de su copia (`mockRuleLww`).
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
import {setSyncEngine} from '../src/lib/sync/instance';
import {nextUserStamp} from '../src/lib/sync/userStamp';
import {
  HELD_WRITES_ACCOUNT,
  STORE_CLAIM_KEY,
} from '../src/lib/sync/localStoreOwner';
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

// =============================================================
// S233 (carril G) — lo de abajo es de esta sonda.
// =============================================================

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

interface TestEntity {
  value: string;
}

function makeAdapter(): {
  adapter: SyncAdapter<TestEntity>;
  localStore: Map<string, SyncEntity<TestEntity>>;
} {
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
      return Array.from(localStore.entries()).map(([id, data]) => ({
        id,
        data,
      }));
    },
    getMaterialFields: () => ['value'],
  };
  return {adapter, localStore};
}

const flush = () => new Promise(r => setImmediate(r));
async function settle(n = 10): Promise<void> {
  for (let i = 0; i < n; i++) await flush();
}

const creados: SyncEngine[] = [];
function motor(adapter: SyncAdapter<TestEntity>): SyncEngine {
  const e = new SyncEngine();
  e.register(adapter);
  e.revive();
  creados.push(e);
  return e;
}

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
});

afterEach(async () => {
  for (const m of mockMotores) m.stop();
  mockMotores.clear();
  // Desmontados: un motor montado de esta fila no recibe lo de la siguiente.
  for (const e of creados.splice(0)) e.dispose();
  mockSoltarFreno();
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
});

const MIN = 60_000;
const PATH = (uid: string) => `users/${uid}/test`;
type Data = Record<string, unknown>;
type Coll = MockCollRef & {__cloud: (id: string) => unknown};
const coll = (uid: string): Coll => {
  mockFirestoreFn().collection(PATH(uid));
  return mockCollections.get(PATH(uid)) as Coll;
};
const copia = (value: string, updatedAt: number): Data => ({
  value,
  updatedAt,
  deleted: false,
  deletedAt: null,
});
function otro(uid: string, id: string, data: Data): void {
  (coll(uid) as unknown as {__fire: (c: unknown[]) => void}).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}
const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};
const ver = (d: unknown): string | null => {
  const o = d as Data | undefined | null;
  if (!o) return null;
  return o.deleted === true ? `LAPIDA(${String(o.value)})` : String(o.value);
};
/** Lo que espera en la cola del motor (la de la cuenta), sin `over`. */
const enCola = (engine: SyncEngine) =>
  engine.__getQueueForTests().map(q => ({
    id: q.id,
    borrada: (q.data as Data).deleted === true,
    t: reloj(q.data),
  }));
function sets(uid: string) {
  const mios = mockSetAttempts.filter(a => a.path === PATH(uid));
  const n = (r: string) => mios.filter(a => a.result === r).length;
  return {ok: n('ok'), vieja: n('negada-vieja')};
}

/**
 * El viejo arranca, despues el nuevo (lee la cola en disco y pasa a
 * escribirla: lo del viejo se le reenvia). Mi edicion W, con el reloj +10
 * min (FUT), hecha en el VIEJO: va a la cola del nuevo y sube desde alli.
 * CONTROL de la premisa: la nube tiene W en FUT y el viejo no tiene cola.
 */
async function dosMotoresConW(uid: string) {
  const T = Date.now();
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  await AsyncStorage.setItem(
    cursorStorageKey('test', uid),
    String(T - 5 * MIN),
  );
  const f = makeAdapter();
  const viejo = motor(f.adapter);
  await viejo.start(uid);
  await settle();
  const nuevo = motor(f.adapter);
  await nuevo.start(uid);
  await settle(30);
  const FUT = T + 10 * MIN;
  const w = copia('W', FUT);
  f.localStore.set('doc', w as unknown as SyncEntity<TestEntity>);
  viejo.queueWrite('test', 'doc', w);
  await settle(30);
  expect(viejo.__getQueueForTests()).toEqual([]);
  expect(nuevo.__getQueueForTests()).toEqual([]);
  expect(ver(coll(uid).__cloud('doc'))).toBe('W');
  expect(reloj(coll(uid).__cloud('doc'))).toBe(FUT);
  return {...f, T, FUT, viejo, nuevo};
}

/** Saca la cola del nuevo a la nube (LWW) y devuelve lo que queda. */
async function subir(r: {nuevo: SyncEngine}, uid: string) {
  r.nuevo.__setOnlineForTests(true);
  for (let i = 0; i < 3; i++) {
    await r.nuevo.__flushForTests();
    await settle();
  }
  return {nube: ver(coll(uid).__cloud('doc')), cola: enCola(r.nuevo)};
}

describe('D11-F3 (S233) — la lapida hecha en el motor VIEJO, con mi edicion +10 min subida desde el NUEVO', () => {
  it('a (sonda D11-b): `queueDelete` sin lastKnown en el viejo: la lapida va un paso por delante de W, y la nube la toma', async () => {
    const uid = 'u-f3a';
    const r = await dosMotoresConW(uid);
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(r.viejo.__getQueueForTests()).toEqual([]);
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
    expect(sets(uid)).toEqual({ok: 2, vieja: 0});
  });

  it('b: con el anuncio (`intend`) hecho en el viejo (se reenvia al nuevo): lo mismo', async () => {
    const uid = 'u-f3b';
    const r = await dosMotoresConW(uid);
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
  });

  it('c (lector S2): el viejo DESMONTADO (`dispose`, una pantalla lo guardo) y el anuncio en el nuevo: la lapida reenviada va un paso por delante de W', async () => {
    const uid = 'u-f3c';
    const r = await dosMotoresConW(uid);
    r.viejo.dispose();
    r.nuevo.__setOnlineForTests(false);
    await r.nuevo.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(r.viejo.__getQueueForTests()).toEqual([]);
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
  });

  it('d: la intencion del NUEVO leyo W y despues se aplico una copia mas nueva del otro (`copied`): la lapida del viejo va sobre lo que leyo el anuncio (`seen`, del nuevo), no sobre esa copia', async () => {
    const uid = 'u-f3d';
    const r = await dosMotoresConW(uid);
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    await r.nuevo.intend('test', 'doc', true);
    // La copia del otro aparato llega DESPUES del anuncio (al oyente del
    // nuevo) y se aplica sobre la fila.
    otro(uid, 'doc', copia('N2', r.FUT + MIN));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('N2');
    r.localStore.delete('doc');
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
  });

  it('e (`batchEntity`): una lapida de lote (`queueWrites`, `deleted`) en el viejo: un paso por delante de W, y la nube la toma', async () => {
    const uid = 'u-f3e';
    const r = await dosMotoresConW(uid);
    r.nuevo.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.viejo.queueWrites([
      {collection: 'test', id: 'doc', data: {}, deleted: true},
    ]);
    await settle();
    expect(r.viejo.__getQueueForTests()).toEqual([]);
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
  });

  it('CONTROL: el mismo borrado hecho en el NUEVO ya iba un paso por delante de W', async () => {
    const uid = 'u-f3ctl';
    const r = await dosMotoresConW(uid);
    r.nuevo.__setOnlineForTests(false);
    r.localStore.delete('doc');
    r.nuevo.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
  });
});

// =============================================================
// R9-951 (S234) — el relevo AL REVES. Lo que sabe del doc el motor VIEJO
// (con sesion; todavia es el que escribe la cola) y lo que se pide al NUEVO:
// montado y ya la instancia (`getSyncEngine`), pero sin sesion y sin haber
// leido la cola. `forwardTarget` (D11-F3) y `sameAccountWriter` miran solo
// hacia un motor MAS NUEVO, y `newestKnownClock` (R9-936, R9-943) daba 0 sin
// sesion, antes de recorrer `mountedEngines`.
// MEDIDO antes del arreglo (filas «HUECO S233-revF», `df8a029d`, verdes en
// b015a970): la lapida salia con la hora de AHORA (599 986 ms bajo FUT) y,
// al arrancar el nuevo, el doc borrado VOLVIA sin un `set`, sin aviso ni
// error; el alta salia con la hora de ahora, por debajo de la lapida ajena.
// ARREGLO: con `uid` null, el motor pregunta a los motores montados con la
// sesion de la cuenta de la tienda (`ownerEngines`, `storeOwner`), nunca a
// los de otra cuenta: en `queueDelete`, una vez leido el dueno (en la cadena
// de `enqueue`, `restamp`; `deleteClockOf` de esos motores); en
// `newestKnownClock`, si el dueno ya se leyo (lo lee cualquier anuncio o
// escritura en ese motor; `newestClockOf` y `tombstoneAheadOf` de esos).
// MEDIDO y NO hecho: anotar la lapida adelantada (`noteTombstoneAhead`) en el
// motor donde se encola (el candidato del revisor). Las filas «PROPIA» y
// «reenviada» pasan con y sin esa nota: el eco de la lapida, entregado al
// oyente del motor que la subio, la anota ahi.
// Pide dos arboles montados a la vez (R9-781, nunca medido en el aparato).
// =============================================================
describe('R9-951 (S234) — el relevo al reves: el saber en el motor viejo, la escritura en el nuevo montado sin sesion', () => {
  afterEach(() => setSyncEngine(null));

  /** Un solo motor arrancado (el viejo), con la sesion de `uid` y la tienda
   *  de `dueno` (la de `uid`, salvo en el CONTROL de otra cuenta). */
  async function viejoSolo(uid: string, dueno: string = uid) {
    const T = Date.now();
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(T - 5 * MIN),
    );
    // La tienda es de la cuenta: sin esto, lo escrito sin sesion no se
    // encola para nadie (R9-38) y la fila no mide el relevo.
    await AsyncStorage.setItem('@local_store_owner_uid', dueno);
    const f = makeAdapter();
    const viejo = motor(f.adapter);
    await viejo.start(uid);
    await settle();
    return {...f, T, FUT: T + 10 * MIN, viejo};
  }

  const lapidaDe = (value: string, t: number): Data => ({
    ...copia(value, t),
    deleted: true,
    deletedAt: t,
  });

  /** El sello de la persona (`nextUserStamp`) con `engine` como instancia. */
  const selloCon = (engine: SyncEngine, prev: number | null = null): number => {
    setSyncEngine(engine);
    return nextUserStamp('test', 'doc', prev);
  };

  /** El borrado de la fila 1: el anuncio en el viejo (lee Nfut, +10 min) y
   *  el borrado en el nuevo, montado sin sesion durante el borrado. */
  async function borradoAlReves(uid: string) {
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('Nfut', r.FUT));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    r.viejo.__setOnlineForTests(false);
    // `seen` = FUT queda en el viejo (es el que escribe la cola).
    await r.viejo.intend('test', 'doc', true);
    const nuevo = motor(r.adapter);
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    return {...r, nuevo};
  }

  /** Arranca el nuevo y saca su cola a la nube (LWW). */
  async function arrancarYSubir(nuevo: SyncEngine, uid: string) {
    await nuevo.start(uid);
    await settle(30);
    for (let i = 0; i < 3; i++) {
      await nuevo.__flushForTests();
      await settle();
    }
  }

  it('R9-951 (S234): lapida (lector S1): el anuncio en el viejo lee la copia +10 min y el borrado se hace en el nuevo sin sesion: la lapida va un paso por delante de la copia y, al arrancar el nuevo, la nube la toma (el doc no vuelve)', async () => {
    const uid = 'u-r9951-lapida';
    const r = await borradoAlReves(uid);
    expect(enCola(r.viejo)).toEqual([]);
    // Antes del arreglo: la hora de AHORA, 599 986 ms por debajo de FUT.
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    await arrancarYSubir(r.nuevo, uid);
    // Antes del arreglo: la copia entregada al enganchar sacaba la lapida
    // (mas vieja) de la cola sin un `set`, y Nfut volvia aqui, sin aviso.
    expect(ver(coll(uid).__cloud('doc'))).toBe('LAPIDA(Nfut)');
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
    expect(r.localStore.has('doc')).toBe(false);
    expect(enCola(r.nuevo)).toEqual([]);
    expect(sets(uid)).toEqual({ok: 1, vieja: 0});
    expect(r.nuevo.getState()).toMatchObject({
      droppedWrites: 0,
      lastError: null,
      conflicts: [],
    });
  });

  it('R9-951 (S234): la puerta (R9-936): la lapida ajena +10 min la recibio el viejo; con el nuevo sin sesion como instancia y el anuncio del alta hecho en el (lee el dueno de la tienda), el alta va un paso por delante de la lapida y la nube la toma', async () => {
    const uid = 'u-r9951-puerta';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', lapidaDe('X', r.FUT));
    await settle(30);
    // CONTROL: con el viejo (con sesion) como instancia, un paso por delante.
    expect(selloCon(r.viejo)).toBe(r.FUT + 1);
    // El relevo: el nuevo se monta y pasa a ser la instancia, sin sesion.
    // El alta se anuncia antes de sellar (`HighlightService.addHighlight`).
    const nuevo = motor(r.adapter);
    r.viejo.__setOnlineForTests(false);
    await nuevo.intend('test', 'doc');
    // Antes del arreglo: la hora de ahora (`newestKnownClock` daba 0).
    const sello = selloCon(nuevo);
    expect(sello).toBe(r.FUT + 1);
    const alta = copia('otra vez', sello);
    r.localStore.set('doc', alta as unknown as SyncEntity<TestEntity>);
    nuevo.queueWrite('test', 'doc', alta);
    await settle(30);
    await arrancarYSubir(nuevo, uid);
    expect(ver(coll(uid).__cloud('doc'))).toBe('otra vez');
    expect(ver(r.localStore.get('doc'))).toBe('otra vez');
    expect(enCola(nuevo)).toEqual([]);
    expect(sets(uid)).toEqual({ok: 1, vieja: 0});
  });

  it('R9-951 (S234): la fila d al reves: el anuncio del viejo leyo Nfut y despues se aplico ahi una copia mas nueva del otro (`copied`): la lapida hecha en el nuevo sin sesion va sobre lo que leyo el anuncio (`seen`, `deleteClockOf` del viejo), no sobre esa copia', async () => {
    const uid = 'u-r9951-seen';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('Nfut', r.FUT));
    await settle(30);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    otro(uid, 'doc', copia('N2', r.FUT + MIN));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('N2');
    // CONTROL: sin `seen`, el viejo no da ninguno de los dos relojes.
    expect(r.viejo.newestKnownClock('test', 'doc')).toBeLessThan(r.FUT);
    const nuevo = motor(r.adapter);
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    expect(enCola(nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
  });

  it('R9-951 (S234): «lo suyo» +10 min del conflicto que espera en el viejo cuenta en la edicion hecha en el nuevo sin sesion (R9-943, `newestClockOf` del viejo)', async () => {
    const uid = 'u-r9951-conflicto';
    const r = await viejoSolo(uid);
    const L = copia('L', r.T - 20_000);
    r.localStore.set('doc', L as unknown as SyncEntity<TestEntity>);
    r.viejo.queueWrite('test', 'doc', L);
    await settle(30);
    otro(uid, 'doc', copia('R', r.T - 10_000));
    await settle(30);
    otro(uid, 'doc', copia('R2', r.FUT));
    await settle(30);
    // CONTROL: el conflicto espera en el viejo, y la fila es «lo mio».
    expect(r.viejo.getState().conflicts).toHaveLength(1);
    expect(ver(r.localStore.get('doc'))).toBe('L');
    expect(selloCon(r.viejo, r.T - 20_000)).toBe(r.FUT + 1);
    const nuevo = motor(r.adapter);
    await nuevo.intend('test', 'doc');
    expect(selloCon(nuevo, r.T - 20_000)).toBe(r.FUT + 1);
  });

  it('R9-951 (S234): la lapida PROPIA hecha en el nuevo sin sesion (FUT + 1): arrancado, despues de que una copia del otro retira mis relojes (su lapida con FUT), la re-creacion va por delante de las dos', async () => {
    const uid = 'u-r9951-propia';
    const r = await borradoAlReves(uid);
    await arrancarYSubir(r.nuevo, uid);
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
    otro(uid, 'doc', lapidaDe('Nfut', r.FUT));
    await settle(30);
    expect(selloCon(r.nuevo)).toBe(r.FUT + 2);
  });

  // CONTROL (pasa tambien con el `src/` de b015a970): la nota de
  // `queueDelete` en el viejo sin sesion no se hace, y no hace falta: el eco
  // de la lapida la anota en el nuevo.
  it('R9-951 (S234) CONTROL: la lapida reenviada desde un viejo DESMONTADO (sin sesion, fila c de D11-F3): despues de que una copia del otro retira mis relojes, la re-creacion va por delante de ella', async () => {
    const uid = 'u-r9951-reenviada';
    const r = await dosMotoresConW(uid);
    r.viejo.dispose();
    r.nuevo.__setOnlineForTests(false);
    await r.nuevo.intend('test', 'doc', true);
    r.localStore.delete('doc');
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
    expect(await subir(r, uid)).toEqual({nube: 'LAPIDA(W)', cola: []});
    otro(uid, 'doc', lapidaDe('W', r.FUT));
    await settle(30);
    expect(selloCon(r.nuevo)).toBe(r.FUT + 2);
  });

  it('R9-951 (S234) CONTROL: un motor montado de OTRA cuenta no cuenta: con su copia +10 min y su lapida adelantada, el borrado y el alta hechos en el nuevo sin sesion (la tienda es de otra cuenta) van con la hora de ahora, como antes', async () => {
    const uidB = 'u-r9951-otra-b';
    const duenoA = 'u-r9951-otra-a';
    const r = await viejoSolo(uidB, duenoA);
    otro(uidB, 'doc', copia('Nfut', r.FUT));
    otro(uidB, 'doc2', lapidaDe('X', r.FUT));
    await settle(30);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    // CONTROL: el viejo (cuenta B) conoce las dos.
    expect(r.viejo.newestKnownClock('test', 'doc')).toBe(r.FUT);
    expect(r.viejo.newestKnownClock('test', 'doc2')).toBe(r.FUT);
    const nuevo = motor(r.adapter);
    const antes = Date.now();
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    const cola = nuevo
      .__getQueueForTests()
      .map(q => ({uid: q.uid, id: q.id, t: reloj(q.data)}));
    expect(cola).toEqual([{uid: duenoA, id: 'doc', t: expect.any(Number)}]);
    expect(cola[0].t).toBeGreaterThanOrEqual(antes);
    expect(cola[0].t).toBeLessThan(r.FUT);
    // El dueno ya se leyo (el borrado): la puerta no pregunta a B.
    expect(nuevo.newestKnownClock('test', 'doc2')).toBe(0);
    setSyncEngine(nuevo);
    const sello = nextUserStamp('test', 'doc2', null);
    expect(sello).toBeGreaterThanOrEqual(antes);
    expect(sello).toBeLessThan(r.FUT);
  });

  // LIMITE R9-951 (S234): la puerta pregunta a los motores de la cuenta de la
  // tienda solo cuando el nuevo ya leyo el dueno (`loadStoreOwner`: lo lee el
  // primer anuncio o escritura en el). Leerlo al montar (`revive`) lo dejaria
  // fijado en memoria en medio del reclamo de `AuthContext` (que reescribe las
  // claves en cada arranque con cuenta) y podria quedar en
  // `HELD_WRITES_ACCOUNT` hasta el `start()`. Los servicios anuncian antes de
  // sellar, salvo los que sellan antes del `await intend` (VISTOS de la 233:
  // `[chapter].tsx`, `lectio.tsx`, `addCard`): la primera alta en el nuevo
  // sin sesion, ahi, va con la hora de ahora. Fija lo de hoy.
  it('LIMITE R9-951 (S234): sin anuncio ni escritura en el nuevo (el dueno de la tienda sin leer), la puerta da 0 y el alta va con la hora de ahora', async () => {
    const uid = 'u-r9951-limite';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', lapidaDe('X', r.FUT));
    await settle(30);
    const nuevo = motor(r.adapter);
    const antes = Date.now();
    expect(nuevo.newestKnownClock('test', 'doc')).toBe(0);
    const sello = selloCon(nuevo);
    expect(sello).toBeGreaterThanOrEqual(antes);
    expect(sello).toBeLessThan(r.FUT);
  });

  // S234 (verificador de R9-951, un tercero) — filas que matan mutantes que
  // las de arriba dejaban vivos (`verif-R9-951`, tabla de mutantes).

  // Mata «el sello que baja»: `restamp` con `known + 1` aunque `known` vaya
  // por detras del sello de la llamada (la hora de ahora).
  it('R9-951 (S234, verif): el viejo conoce una copia VIEJA (T - 20 s): la lapida hecha en el nuevo sin sesion no baja a ese reloj, va con la hora de ahora', async () => {
    const uid = 'u-r9951-baja';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('V', r.T - 20_000));
    await settle(30);
    expect(ver(r.localStore.get('doc'))).toBe('V');
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    const nuevo = motor(r.adapter);
    const antes = Date.now();
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    const cola = enCola(nuevo);
    expect(cola).toEqual([{id: 'doc', borrada: true, t: expect.any(Number)}]);
    expect(cola[0].t).toBeGreaterThanOrEqual(antes);
    await arrancarYSubir(nuevo, uid);
    expect(ver(coll(uid).__cloud('doc'))).toBe('LAPIDA(V)');
    expect(r.localStore.has('doc')).toBe(false);
  });

  // Mata «el reloj igual»: `known > stamp` en vez de `nextUpdatedAt(known,
  // stamp)`. Con el reloj del viejo IGUAL al sello de la llamada, la lapida va
  // un paso por delante (la regla de `nextUpdatedAt`), no empatada.
  it('R9-951 (S234, verif): el LIMITE del empate: el viejo conoce el reloj K y el borrado en el nuevo sin sesion se hace en el mismo milisegundo K: la lapida va con K + 1', async () => {
    const uid = 'u-r9951-empate';
    const r = await viejoSolo(uid);
    const K = Date.now() + 5_000;
    const reloj0 = jest.spyOn(Date, 'now').mockReturnValue(K);
    try {
      otro(uid, 'doc', copia('K', K));
      await settle(30);
      expect(ver(r.localStore.get('doc'))).toBe('K');
      r.viejo.__setOnlineForTests(false);
      await r.viejo.intend('test', 'doc', true);
      const nuevo = motor(r.adapter);
      r.localStore.delete('doc');
      nuevo.queueDelete('test', 'doc');
      await settle(30);
      expect(enCola(nuevo)).toEqual([{id: 'doc', borrada: true, t: K + 1}]);
    } finally {
      reloj0.mockRestore();
    }
  });

  // Mata «el dueno retenido pregunta a cualquiera»: con el dueno de la tienda
  // sin saber (`HELD_WRITES_ACCOUNT`: la clave del reclamo y la marca no
  // coinciden), lo escrito sin sesion espera la respuesta del proximo
  // ingreso (R9-664) y no se sella sobre lo que sabe un motor con sesion: esa
  // cuenta puede no ser la que lo adopte.
  it('R9-951 (S234, verif): el dueno RETENIDO (HELD): el borrado y el alta hechos en el nuevo sin sesion no preguntan al viejo (con sesion): van con la hora de ahora', async () => {
    const uid = 'u-r9951-held';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('Nfut', r.FUT));
    otro(uid, 'doc2', lapidaDe('X', r.FUT));
    await settle(30);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    // CONTROL: el viejo conoce las dos.
    expect(r.viejo.newestKnownClock('test', 'doc')).toBe(r.FUT);
    expect(r.viejo.newestKnownClock('test', 'doc2')).toBe(r.FUT);
    // El reclamo a medias: el dueno no se puede saber.
    await AsyncStorage.setItem(STORE_CLAIM_KEY, 'u-r9951-held-otra');
    const nuevo = motor(r.adapter);
    const antes = Date.now();
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    const cola = nuevo
      .__getQueueForTests()
      .map(q => ({uid: q.uid, id: q.id, t: reloj(q.data)}));
    expect(cola).toEqual([
      {uid: HELD_WRITES_ACCOUNT, id: 'doc', t: expect.any(Number)},
    ]);
    expect(cola[0].t).toBeGreaterThanOrEqual(antes);
    expect(cola[0].t).toBeLessThan(r.FUT);
    expect(nuevo.newestKnownClock('test', 'doc2')).toBe(0);
    const sello = selloCon(nuevo);
    expect(sello).toBeGreaterThanOrEqual(antes);
    expect(sello).toBeLessThan(r.FUT);
  });

  // Mata «solo el primero»: con DOS motores viejos montados de la cuenta, el
  // sello toma el maximo de los dos, no el del primero montado.
  it('R9-951 (S234, verif): dos motores viejos de la cuenta montados (el primero no sabe nada del doc): la lapida en el nuevo sin sesion va sobre lo que sabe el segundo', async () => {
    const uid = 'u-r9951-dos-viejos';
    const r = await viejoSolo(uid);
    const viejo2 = motor(r.adapter);
    await viejo2.start(uid);
    await settle(30);
    // El oyente es el del ultimo enganchado (viejo2): la copia llega ahi.
    otro(uid, 'doc', copia('Nfut', r.FUT));
    await settle(30);
    viejo2.__setOnlineForTests(false);
    r.viejo.__setOnlineForTests(false);
    await viejo2.intend('test', 'doc', true);
    // CONTROL: el segundo (el que escribe la cola) sabe el doc. (El primero
    // lo ve en `newestKnownClock` por `sameAccountWriter`, no en su
    // `deleteClockOf`, que es lo que pregunta `restamp`.)
    expect(viejo2.newestKnownClock('test', 'doc')).toBe(r.FUT);
    const nuevo = motor(r.adapter);
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    await settle(30);
    expect(enCola(nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
  });

  // HUECO S234-verif — MEDIDO con el arreglo puesto (1f4ac32e), verde: fija
  // lo de hoy, no lo deseado. Si se arregla, darlas vuelta.
  // (A) `restamp` se evalua en la cadena de `enqueue`, una vez leido el
  // dueno: un viejo DESMONTADO entre la llamada y esa lectura ya no esta en
  // `mountedEngines` (y `stop()` le borro el `uid`), y la lapida sale con la
  // hora de ahora: lo de R9-951 otra vez. La ventana es la lectura del dueno
  // (o los turnos de la cadena delante); aqui, el `dispose` en el mismo tick.
  it('HUECO S234-verif (A): el viejo desmontado entre el borrado en el nuevo sin sesion y la lectura del dueno: la lapida sale con la hora de ahora y el doc vuelve', async () => {
    const uid = 'u-r9951-hueco-a';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('Nfut', r.FUT));
    await settle(30);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    const nuevo = motor(r.adapter);
    r.localStore.delete('doc');
    nuevo.queueDelete('test', 'doc');
    r.viejo.dispose();
    await settle(30);
    const cola = enCola(nuevo);
    expect(cola).toEqual([{id: 'doc', borrada: true, t: expect.any(Number)}]);
    expect(cola[0].t).toBeLessThan(r.FUT);
    await arrancarYSubir(nuevo, uid);
    expect(ver(coll(uid).__cloud('doc'))).toBe('Nfut');
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    expect(enCola(nuevo)).toEqual([]);
    expect(sets(uid)).toEqual({ok: 0, vieja: 0});
    expect(nuevo.getState()).toMatchObject({droppedWrites: 0, lastError: null});
  });

  // (B) `batchEntity` (la lapida de lote: `queueWrites`/`queueRestored` con
  // `deleted`) no tiene el `restamp`: la fila e de D11-F3 al reves. Con el
  // reloj de la fila en `data` (lo que pasa `pushNotesFold`) va bien; con
  // `data: {}` sale con la hora de ahora y el doc vuelve. Desde R9-949 (S234)
  // `BackupService` manda el piso del id viejo en `data` (salvo que no haya
  // ninguno sano): esta fila llama al motor directo.
  it('HUECO S234-verif (B): la lapida de lote sin reloj en el nuevo sin sesion sale con la hora de ahora y el doc vuelve; con el reloj de la fila, un paso por delante', async () => {
    const uid = 'u-r9951-hueco-b';
    const r = await viejoSolo(uid);
    otro(uid, 'doc', copia('Nfut', r.FUT));
    otro(uid, 'doc2', copia('Mfut', r.FUT));
    await settle(30);
    r.viejo.__setOnlineForTests(false);
    await r.viejo.intend('test', 'doc', true);
    await r.viejo.intend('test', 'doc2', true);
    const nuevo = motor(r.adapter);
    r.localStore.delete('doc');
    r.localStore.delete('doc2');
    nuevo.queueWrites([
      {collection: 'test', id: 'doc', data: {}, deleted: true},
      {collection: 'test', id: 'doc2', data: {updatedAt: r.FUT}, deleted: true},
    ]);
    await settle(30);
    const cola = enCola(nuevo);
    expect(cola).toHaveLength(2);
    expect(cola.find(q => q.id === 'doc')?.t).toBeLessThan(r.FUT);
    expect(cola.find(q => q.id === 'doc2')?.t).toBe(r.FUT + 1);
    await arrancarYSubir(nuevo, uid);
    expect(ver(coll(uid).__cloud('doc'))).toBe('Nfut');
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    expect(ver(coll(uid).__cloud('doc2'))).toBe('LAPIDA(Mfut)');
    expect(r.localStore.has('doc2')).toBe(false);
  });
});

// =============================================================
// S238 — verificacion de tercero de R9-958 (`verif-R9-958`): dos motores.
// `noteIntent` reenvia el anuncio al motor que escribe la cola (el nuevo) y
// la marca que lee es la de ESE motor; la copia adelantada la aplico el
// viejo (los dos oyentes la reciben; el primero la aplica y el segundo la
// encuentra igual y no la marca).
// =============================================================
describe('S238-verif R9-958 — dos motores: la copia adelantada la aplico el VIEJO, el anuncio sin lectura se reenvia al NUEVO', () => {
  /** Los dos motores arrancados; la copia Nfut (+10 min) entregada primero
   *  al oyente del VIEJO (la aplica, su marca) y despues al del nuevo (igual
   *  a la fila: ni la aplica ni la marca). El borrado se anuncia en el
   *  viejo, sin poder leer la fila, y el llamador la quita. */
  async function copiaEnElViejo(uid: string) {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('test', uid),
      String(T - 5 * MIN),
    );
    const f = makeAdapter();
    const viejo = motor(f.adapter);
    await viejo.start(uid);
    await settle();
    const oyenteViejo = coll(uid).onSnapshot.mock.calls.length - 1;
    const nuevo = motor(f.adapter);
    await nuevo.start(uid);
    await settle(30);
    const cb = (coll(uid).onSnapshot.mock.calls[oyenteViejo] as unknown[]).find(
      a => typeof a === 'function',
    ) as (s: unknown) => void;
    const nfut = copia('Nfut', FUT);
    cb({
      docChanges: () => [
        {type: 'modified', doc: {id: 'doc', exists: true, data: () => nfut}},
      ],
      size: 1,
    });
    await settle(30);
    expect(ver(f.localStore.get('doc'))).toBe('Nfut');
    otro(uid, 'doc', nfut);
    await settle(30);
    viejo.__setOnlineForTests(false);
    nuevo.__setOnlineForTests(false);
    jest
      .spyOn(f.adapter, 'getLocal')
      .mockRejectedValueOnce(new Error('lectura'));
    await viejo.intend('test', 'doc', true);
    const disco = JSON.parse(
      (await AsyncStorage.getItem('@sync_intents_v1')) ?? '[]',
    ) as Array<Record<string, unknown>>;
    f.localStore.delete('doc');
    return {...f, T, FUT, viejo, nuevo, disco};
  }

  // HUECO S238-verif (medido): R9-958 sigue abierto con dos motores. El
  // anuncio se reenvia al nuevo y la marca que lee es la del nuevo, que no
  // aplico la copia: `deleteSeen` null. El camino vivo sella por delante de
  // la copia (FUT + 1: `queueDelete` del viejo mira su `deleteClockOf`, con
  // su marca); el arranque, con la hora del anuncio, POR DEBAJO: la copia
  // entregada de nuevo saca la lapida de la cola y el doc que la persona
  // borro vuelve, sin `set()` y sin aviso (el dano (a) de R9-958). No rompe
  // los invariantes 1 y 2 (queda por debajo del vivo, no por encima).
  // Pide dos arboles montados con los dos oyentes vivos (R9-781, nunca
  // medido en el aparato), la lectura de la fila fallida y la muerte antes
  // de `queueDelete`. Fijado como esta.
  it('HUECO S238-verif R9-958, dos motores: la copia adelantada la aplico el viejo y el anuncio sin lectura se reenvia al nuevo (sin esa marca): `deleteSeen` null; el camino vivo va por delante de la copia (FUT + 1)', async () => {
    const r = await copiaEnElViejo('u-s238v-dos-vivo');
    expect(r.disco).toEqual([
      {
        uid: 'u-s238v-dos-vivo',
        collection: 'test',
        id: 'doc',
        deleted: true,
        at: expect.any(Number),
        deleteSeen: null,
      },
    ]);
    r.viejo.queueDelete('test', 'doc');
    await settle();
    expect(enCola(r.viejo)).toEqual([]);
    expect(enCola(r.nuevo)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
  });

  it('HUECO S238-verif R9-958, dos motores: el proceso muere antes de `queueDelete`: la lapida reconstruida sale con la hora del anuncio, por debajo de la copia, y el doc que la persona borro vuelve sin aviso', async () => {
    const uid = 'u-s238v-dos-muere';
    const r = await copiaEnElViejo(uid);
    const at = r.disco[0].at as number;
    expect(at).toBeLessThan(r.FUT);
    const antes = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
    r.viejo.dispose();
    r.nuevo.dispose();
    await settle();
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(
      antes.filter((p): p is [string, string] => p[1] !== null),
    );
    const p3 = motor(r.adapter);
    await p3.start(uid);
    expect(enCola(p3)).toEqual([{id: 'doc', borrada: true, t: at}]);
    await settle(30);
    for (let i = 0; i < 3; i++) {
      await p3.__flushForTests();
      await settle();
    }
    expect(ver(coll(uid).__cloud('doc'))).toBe('Nfut');
    expect(ver(r.localStore.get('doc'))).toBe('Nfut');
    expect(enCola(p3)).toEqual([]);
    expect(sets(uid)).toEqual({ok: 0, vieja: 0});
    expect(p3.getState().droppedWrites).toBe(0);
  });
});
