/**
 * S235 — ENSAYO del respaldo minimo (R9-949), antes de importar en el AVD con
 * la cuenta REAL de Victor. Solo mide (no cambia `src/`).
 *
 * Un archivo v2 con UNA sola seccion sincronizada y 1 fila nueva (con
 * «S235»), y TODAS las demas secciones AUSENTES (no vacias). Con cuenta: el
 * motor REAL con sesion, los adapters REALES de notas y subrayados, la
 * `BibleDatabase` REAL (node:sqlite) y la nube simulada del arnes de
 * `s234-sonda-m2-lapidas` (LWW en las reglas). Favoritos y el mazo de memoria
 * tienen su adapter dentro de un Context de React: aqui, uno de prueba con
 * la misma lectura y escritura (SQLite `favorites`, AsyncStorage
 * `@memory_deck`).
 *
 * Antes del import hay filas previas en local Y en la nube en las cuatro
 * colecciones sincronizadas, y en local en las no sincronizadas (logros: el
 * servicio simulado; progreso, review events, preferencias, claves `local`).
 *
 * Lo que mide cada candidata (solo `bible.highlights`, solo
 * `bible.favorites`, solo `memory.memoryDeck`, solo `bible.notes`): lo que
 * recibe `queueRestored` (escrituras, lapidas, el pliegue `notesFold`), lo
 * que queda en cada seccion local y en la nube, y el borrado posterior desde
 * la app (la llamada de la pantalla: una lapida normal).
 *
 * El arnes (hasta la raya «S235») es el de `s234-sonda-m2-lapidas.test.ts`
 * (lineas 37-807). `S235_VER=1` imprime lo medido.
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
import {readFileSync} from 'fs';
import {join} from 'path';
import {DatabaseSync} from 'node:sqlite';
import bibleDB, {BibleDatabase, type NotesFold} from '@lib/database';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {setSyncEngine} from '../src/lib/sync/instance';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {
  notesSyncAdapter,
  NOTES_VERSE_KEY_FLAG,
  __resetNotesFoldedForTests,
  buildNoteRemotePayload,
} from '../src/lib/sync/adapters/notes';
import {
  highlightsSyncAdapter,
  buildHighlightRemotePayload,
} from '../src/lib/sync/adapters/highlights';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  importBackup,
  parseBackupPayload,
  BACKUP_FORMAT_VERSION,
} from '../src/services/BackupService';
import {verseNoteId} from '../src/lib/notes/verseNoteKey';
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
// S235 — el ensayo del respaldo minimo
// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Data = Record<string, unknown>;
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
};
type Col = 'favorites' | 'notes' | 'highlights' | 'memoryCards';
const COLS: Col[] = ['favorites', 'notes', 'highlights', 'memoryCards'];
const UID = 'cuenta-real';
const iso = (ms: number) => new Date(ms).toISOString();
/** El id del doc en Firestore (`SyncEngine.toDocId`: una `/` no cabe; las
 *  cartas del mazo, `Psalms/117/2`, van como `Psalms~117~2`). */
const docId = (id: string): string => id.replace(/\//g, '~');

const collC = (c: Col): Coll => {
  mockFirestoreFn().collection(`users/${UID}/${c}`);
  return mockCollections.get(`users/${UID}/${c}`) as Coll;
};
/** El otro aparato escribio el doc en la nube (o ya estaba). */
function enLaNube(c: Col, id: string, data: Data): void {
  collC(c).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

// ---- los archivos que se entregan (los mismos bytes que se importan) ----

const DIR = join(
  __dirname,
  '..',
  'DOCS',
  'REVIEW_2026-09',
  '_scratch',
  'S235-r949',
);
type Seccion = 'highlights' | 'favorites' | 'memoryDeck' | 'notes';
const archivo = (s: Seccion): string =>
  readFileSync(join(DIR, `respaldo-${s}.json`), 'utf8');

/** La coleccion de sync de cada seccion, y el id del doc nuevo. */
const NUEVO: Record<Seccion, {col: Col; id: string}> = {
  highlights: {col: 'highlights', id: 'Psalms:117:2'},
  favorites: {col: 'favorites', id: 'fav_S235_prueba'},
  memoryDeck: {col: 'memoryCards', id: 'Psalms/117/2'},
  notes: {col: 'notes', id: verseNoteId('Psalms', 117, 2)},
};

// ---- lo que el telefono (el AVD con la cuenta) ya tiene ----

interface Previos {
  favs: Array<Data & {id: string}>;
  notas: Array<Data & {id: string}>;
  subs: Array<Data & {verseId: string}>;
  cartas: Array<Data & {verseKey: string}>;
}

function previos(P: number): Previos {
  const n12 = [1, 2];
  return {
    favs: n12.map(n => ({
      id: `fav_prev_${n}`,
      verseId: `Genesis_1_${n}`,
      book: 'Genesis',
      chapter: 1,
      verse: n,
      text: `t${n}`,
      category: 'other',
      rating: 5,
      tags: [],
      note: null,
      createdAt: P - DAY,
      updatedAt: P,
    })),
    notas: n12.map(n => ({
      id: verseNoteId('Genesis', 1, n),
      book: 'Genesis',
      chapter: 1,
      verse: n,
      text: `t${n}`,
      note: `nota previa ${n}`,
      createdAt: iso(P - DAY),
      updatedAt: iso(P),
      version: 'RVR1960',
      verseEnd: null,
    })),
    subs: n12.map(n => ({
      id: `highlight_prev_${n}`,
      verseId: `Genesis:1:${n}`,
      bookId: 'Genesis',
      chapter: 1,
      verse: n,
      color: 'blue',
      createdAt: P - DAY,
      updatedAt: P,
    })),
    cartas: n12.map(n => ({
      verseKey: `Genesis/1/${n}`,
      bookName: 'Genesis',
      chapter: 1,
      verse: n,
      text: `t${n}`,
      version: 'RVR1960',
      box: 3,
      dueAt: iso(P + DAY),
      addedAt: iso(P - DAY),
      lastReviewedAt: iso(P),
      reviewCount: 4,
      lapseCount: 0,
      ease: 2.5,
      updatedAt: P,
    })),
  };
}

/** Lo NO sincronizado en AsyncStorage (progreso, planes, busquedas,
 *  preferencias, tema, y claves `local`). */
const NO_SINCRONIZADAS: Record<string, string> = {
  readingProgress: '{"Genesis":{"1":100}}',
  '@reading_plan_progress': '{"plan1":{"completedDays":[1,2]}}',
  '@reading_plan_read_chapters': '{"plan1":["Genesis 1"]}',
  '@bible_search_history': '["amor"]',
  '@reader_side_by_side': '1',
  '@reader_preferences': '{"fontSize":20}',
  '@app_theme_mode': 'dark',
  '@app_color_theme': 'ocean',
  '@memory_daily_goal': '7',
  '@app_language': 'es',
  '@bible_version': 'RVR1960',
  '@prayer_log': '[{"id":"p1"}]',
};

const favRemoto = (f: Data): Data => ({
  ...f,
  deleted: false,
  deletedAt: null,
});

async function sembrar(prev: Previos): Promise<void> {
  const ins = (sql: string, ...v: unknown[]) =>
    sqlite.raw.prepare(sql).run(...(v as never[]));
  for (const f of prev.favs) {
    ins(
      `INSERT INTO favorites (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      f.id,
      f.verseId,
      f.book,
      f.chapter,
      f.verse,
      f.text,
      f.category,
      f.rating,
      JSON.stringify(f.tags),
      null,
      f.createdAt,
      f.updatedAt,
    );
    enLaNube('favorites', f.id, favRemoto(f));
  }
  for (const n of prev.notas) {
    ins(
      `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at, version, verse_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      n.id,
      n.book,
      n.chapter,
      n.verse,
      n.text,
      n.note,
      n.createdAt,
      n.updatedAt,
      n.version,
      null,
    );
    enLaNube('notes', n.id, {
      ...buildNoteRemotePayload(n as never),
      deleted: false,
      deletedAt: null,
    });
  }
  for (const h of prev.subs) {
    ins(
      `INSERT INTO highlights (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      h.id,
      h.verseId,
      h.bookId,
      h.chapter,
      h.verse,
      h.color,
      null,
      null,
      h.createdAt,
      h.updatedAt,
    );
    enLaNube('highlights', h.verseId, {
      ...buildHighlightRemotePayload(h as never),
      deleted: false,
      deletedAt: null,
    });
  }
  const mazo: Record<string, Data> = {};
  for (const c of prev.cartas) {
    mazo[c.verseKey] = c;
    enLaNube('memoryCards', docId(c.verseKey), favRemoto(c));
  }
  await AsyncStorage.setItem('@memory_deck', JSON.stringify(mazo));
  // Lo no sincronizado en SQLite: review events y el ultimo punto de lectura.
  for (const n of [1, 2]) {
    ins(
      `INSERT INTO review_events (id, verse_key, book_name, grade, box_before, box_after, interval_days, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      `rev_prev_${n}`,
      `Genesis/1/${n}`,
      'Genesis',
      'good',
      2,
      3,
      4,
      prev.cartas[0].updatedAt as number,
    );
  }
  ins(
    `INSERT OR REPLACE INTO reading_progress (id, book_name, chapter, verse, timestamp)
     VALUES (1, 'Genesis', 1, 2, ?)`,
    iso(prev.cartas[0].updatedAt as number),
  );
  await AsyncStorage.multiSet(Object.entries(NO_SINCRONIZADAS));
}

// ---- los adapters de favoritos y del mazo (en la app viven en un Context) ----

type FilaFav = {
  id: string;
  verse_id: string;
  book_name: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};
const favDeFila = (r: FilaFav): Data => ({
  id: r.id,
  verseId: r.verse_id,
  book: r.book_name,
  chapter: r.chapter,
  verse: r.verse,
  text: r.text,
  category: r.category,
  rating: r.rating,
  tags: r.tags ? JSON.parse(r.tags) : [],
  note: r.note ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const adapterFavoritos = {
  collection: 'favorites',
  async getLocal(id: string) {
    const r = sqlite.raw
      .prepare('SELECT * FROM favorites WHERE id = ?')
      .get(id) as FilaFav | undefined;
    return r ? favDeFila(r) : null;
  },
  async applyRemoteUpsert(id: string, d: Data) {
    sqlite.raw
      .prepare(
        `INSERT OR REPLACE INTO favorites (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        d.verseId as string,
        d.book as string,
        d.chapter as number,
        d.verse as number,
        d.text as string,
        d.category as string,
        d.rating as number,
        JSON.stringify(d.tags ?? []),
        (d.note as string | null) ?? null,
        d.createdAt as number,
        d.updatedAt as number,
      );
  },
  async applyRemoteDelete(id: string) {
    sqlite.raw.prepare('DELETE FROM favorites WHERE id = ?').run(id);
  },
  async pullAllLocal() {
    const rows = sqlite.raw
      .prepare('SELECT * FROM favorites')
      .all() as FilaFav[];
    return rows.map(r => ({id: r.id, data: favDeFila(r)}));
  },
  getMaterialFields: () => ['note', 'category', 'rating', 'tags'],
};
async function leerMazo(): Promise<Record<string, Data>> {
  return JSON.parse((await AsyncStorage.getItem('@memory_deck')) ?? '{}');
}
const adapterMazo = {
  collection: 'memoryCards',
  async getLocal(id: string) {
    const c = (await leerMazo())[id];
    return c ? {...c} : null;
  },
  async applyRemoteUpsert(id: string, d: Data) {
    const m = await leerMazo();
    m[id] = {...d};
    delete m[id].deleted;
    delete m[id].deletedAt;
    await AsyncStorage.setItem('@memory_deck', JSON.stringify(m));
  },
  async applyRemoteDelete(id: string) {
    const m = await leerMazo();
    delete m[id];
    await AsyncStorage.setItem('@memory_deck', JSON.stringify(m));
  },
  async pullAllLocal() {
    return Object.values(await leerMazo()).map(c => ({
      id: c.verseKey as string,
      data: c,
    }));
  },
  getMaterialFields: () => [],
};

/** El telefono: el motor real con sesion, las cuatro colecciones, la cuenta
 *  ya sincronizada hasta `cursor` (o con los cursores que ya tiene). */
async function telefono(cursor: number | null): Promise<SyncEngine> {
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  if (cursor !== null) {
    for (const c of COLS) {
      await AsyncStorage.setItem(cursorStorageKey(c, UID), String(cursor));
    }
  }
  const engine = new SyncEngine();
  engine.register(notesSyncAdapter as never);
  engine.register(highlightsSyncAdapter as never);
  engine.register(adapterFavoritos as never);
  engine.register(adapterMazo as never);
  setSyncEngine(engine);
  await engine.start(UID);
  await settle(30);
  return engine;
}

// ---- la foto ----

const ids = (sql: string): string[] =>
  (sqlite.raw.prepare(sql).all() as Array<{id: string}>).map(r => r.id);

async function fotoLocal() {
  const asyncNoSync = Object.fromEntries(
    await AsyncStorage.multiGet(Object.keys(NO_SINCRONIZADAS)),
  );
  return {
    favorites: ids('SELECT id FROM favorites ORDER BY id'),
    notes: ids('SELECT id FROM notes ORDER BY id'),
    highlights: ids('SELECT verse_id AS id FROM highlights ORDER BY verse_id'),
    memoryDeck: Object.keys(await leerMazo()).sort(),
    reviewEvents: ids('SELECT id FROM review_events ORDER BY id'),
    lastReadPosition: sqlite.raw
      .prepare('SELECT book_name, chapter, verse FROM reading_progress')
      .all(),
    asyncNoSync,
  };
}

/** La copia de la nube de cada doc previo (por coleccion). */
function fotoNube(prev: Previos): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of prev.favs)
    out[`favorites/${f.id}`] = collC('favorites').__cloud(f.id);
  for (const n of prev.notas)
    out[`notes/${n.id}`] = collC('notes').__cloud(n.id);
  for (const h of prev.subs) {
    out[`highlights/${h.verseId}`] = collC('highlights').__cloud(h.verseId);
  }
  for (const c of prev.cartas) {
    out[`memoryCards/${docId(c.verseKey)}`] = collC('memoryCards').__cloud(
      docId(c.verseKey),
    );
  }
  return structuredClone(out);
}

/** Lo que la nube tomo (`set()` aceptados) de la cuenta, en corto. */
const subidas = () =>
  mockDocSets
    .filter(s => s.path.startsWith(`users/${UID}/`))
    .map(
      s =>
        `${s.path.split('/')[2]}/${s.id}${(s.data as Data).deleted === true ? ' LAPIDA' : ''}`,
    );

type Escritura = {
  collection: string;
  id: string;
  data: object;
  deleted?: boolean;
};

/** El import real del texto del archivo, como `DataSettings.performImport`
 *  (`parseBackupPayload` + `importBackup`), con lo que recibe
 *  `queueRestored` y el pliegue de notas. */
async function importar(engine: SyncEngine, texto: string) {
  let fold: NotesFold | null = null;
  const origFold = bibleDB.foldVerseNotesInTransaction.bind(bibleDB);
  const spyFold = jest
    .spyOn(bibleDB, 'foldVerseNotesInTransaction')
    .mockImplementation(async bumpTo => {
      fold = await origFold(bumpTo);
      return fold;
    });
  const recibido: Escritura[][] = [];
  const origQR = engine.queueRestored.bind(engine);
  const spyQR = jest
    .spyOn(engine, 'queueRestored')
    .mockImplementation(async (cuenta, w) => {
      recibido.push([...w]);
      return origQR(cuenta, w);
    });
  try {
    const res = await importBackup(parseBackupPayload(texto));
    await settle(30);
    await engine.__flushForTests();
    await settle(30);
    const f = fold as NotesFold | null;
    const todas = recibido.flat();
    return {
      res,
      llamadasQueueRestored: recibido.length,
      escrituras: todas
        .filter(w => !w.deleted)
        .map(w => `${w.collection}/${w.id}`),
      lapidas: todas.filter(w => w.deleted).map(w => `${w.collection}/${w.id}`),
      pliegue: f
        ? {written: f.written.map(n => n.id), removedIds: f.removedIds}
        : null,
    };
  } finally {
    spyFold.mockRestore();
    spyQR.mockRestore();
  }
}

/** El borrado desde la app, la misma llamada que la pantalla de cada uno:
 *  `app/(tabs)/highlights.tsx` (`removeHighlight` = `intend` + DELETE, y
 *  `queueDelete`), `app/(tabs)/notes.tsx` (`intend` + `removeNote` +
 *  `queueDelete`), `FavoritesContext.removeFavorite` (`intend` +
 *  `removeFavorite` + `queueDelete`), `MemoryDeckContext.removeCard` (el mazo
 *  sin la carta + `queueDelete`). */
async function borrarDesdeLaApp(engine: SyncEngine, s: Seccion): Promise<void> {
  const {id} = NUEVO[s];
  if (s === 'highlights') {
    const r = sqlite.raw
      .prepare('SELECT * FROM highlights WHERE verse_id = ?')
      .get(id) as Data;
    await engine.intend('highlights', id, true);
    sqlite.raw.prepare('DELETE FROM highlights WHERE verse_id = ?').run(id);
    engine.queueDelete(
      'highlights',
      id,
      buildHighlightRemotePayload({
        id: r.id,
        verseId: r.verse_id,
        bookId: r.book_id,
        chapter: r.chapter,
        verse: r.verse,
        color: r.color,
        category: r.category ?? undefined,
        note: r.note ?? undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      } as never),
    );
  } else if (s === 'notes') {
    const r = sqlite.raw
      .prepare(
        `SELECT id, book_name as book, chapter, verse, verse_text as text, note,
                created_at as createdAt, updated_at as updatedAt, version, verse_end as verseEnd
         FROM notes WHERE id = ?`,
      )
      .get(id) as Data;
    await engine.intend('notes', id, true);
    await bibleDB.removeNote(id);
    engine.queueDelete('notes', id, buildNoteRemotePayload(r as never));
  } else if (s === 'favorites') {
    const r = sqlite.raw
      .prepare('SELECT * FROM favorites WHERE id = ?')
      .get(id) as FilaFav;
    await engine.intend('favorites', id, true);
    await bibleDB.removeFavorite(id);
    engine.queueDelete('favorites', id, favDeFila(r));
  } else {
    const m = await leerMazo();
    const carta = m[id];
    delete m[id];
    await AsyncStorage.setItem('@memory_deck', JSON.stringify(m));
    engine.queueDelete('memoryCards', id, {...carta});
  }
  await settle(30);
  await engine.__flushForTests();
  await settle(30);
}

const VER = process.env.S235_VER === '1';
const ver = (titulo: string, o: unknown) => {
  if (VER)
    process.stdout.write(`\n== ${titulo}\n${JSON.stringify(o, null, 2)}\n`);
};

const logros = () =>
  (
    jest.requireMock('../src/lib/achievements/AchievementService') as {
      __mockInstance: {restoreBackup: jest.Mock};
    }
  ).__mockInstance.restoreBackup;

/** El escenario entero de una candidata: el telefono con todo sembrado,
 *  el import del archivo, el borrado desde la app y un reinicio. */
async function ensayo(s: Seccion, texto = archivo(s)) {
  const T0 = Date.now();
  const P = T0 - 2 * DAY;
  const prev = previos(P);
  await sembrar(prev);
  const engine = await telefono(P + HOUR);
  logros().mockClear();
  const antesLocal = await fotoLocal();
  const antesNube = fotoNube(prev);
  mockDocSets.length = 0;

  const imp = await importar(engine, texto);
  const despuesLocal = await fotoLocal();
  const despuesNube = fotoNube(prev);
  const {col, id} = NUEVO[s];
  const nuevoEnLaNube = collC(col).__cloud(docId(id)) as Data | undefined;
  const subidasImport = subidas();
  const logrosTocados = logros().mock.calls.length;

  mockDocSets.length = 0;
  await borrarDesdeLaApp(engine, s);
  const trasBorrar = collC(col).__cloud(docId(id)) as Data | undefined;
  const subidasBorrado = subidas();
  const nubeTrasBorrar = fotoNube(prev);

  // Reinicio de la app (los cursores que el motor dejo): ¿vuelven las filas
  // de la seccion que el import reemplazo en local?
  engine.stop();
  await settle();
  const engine2 = await telefono(null);
  const trasReinicio = await fotoLocal();
  engine2.stop();
  await settle();

  const out = {
    imp,
    antesLocal,
    despuesLocal,
    nubeIntacta: JSON.stringify(despuesNube) === JSON.stringify(antesNube),
    nubeIntactaTrasBorrar:
      JSON.stringify(nubeTrasBorrar) === JSON.stringify(antesNube),
    nuevoEnLaNube,
    subidasImport,
    logrosTocados,
    trasBorrar,
    subidasBorrado,
    trasReinicio,
    droppedWrites: engine.getState().droppedWrites,
    conflictos: engine.__getConflictsForTests().length,
  };
  ver(s, out);
  return out;
}

/** Lo que queda igual en local fuera de la seccion de la candidata. */
function fueraDe(
  foto: Awaited<ReturnType<typeof fotoLocal>>,
  s: Seccion,
): Record<string, unknown> {
  const {[s]: _quitada, ...resto} = foto as Record<string, unknown>;
  return resto;
}

describe('S235 — lo obligatorio en el archivo', () => {
  it('solo `formatVersion` (numero, 1..2) es obligatorio: sin el, como texto o mayor, el import no arranca', () => {
    expect(() => parseBackupPayload('{}')).toThrow(/formatVersion/);
    expect(() => parseBackupPayload('{"formatVersion":"2"}')).toThrow(
      /formatVersion/,
    );
    expect(() => parseBackupPayload('{"formatVersion":3}')).toThrow(
      /newer app version/,
    );
    expect(BACKUP_FORMAT_VERSION).toBe(2);
    // Sin `user`, `meta`, `app`, `generatedAt`, `achievements`, `prep`,
    // `local`: pasa.
    expect(parseBackupPayload('{"formatVersion":2}')).toEqual({
      formatVersion: 2,
    });
  });

  it('un archivo con solo `formatVersion: 2`, con cuenta: no restaura NADA, no encola nada y no toca nada (la pantalla dice «nada restaurado»)', async () => {
    const T0 = Date.now();
    const prev = previos(T0 - 2 * DAY);
    await sembrar(prev);
    const engine = await telefono(T0 - 2 * DAY + HOUR);
    const antesLocal = await fotoLocal();
    const antesNube = fotoNube(prev);
    mockDocSets.length = 0;
    const imp = await importar(engine, '{"formatVersion":2}');
    expect(imp.res).toEqual({
      formatVersion: 2,
      restoredSections: [],
      failedSections: [],
      asyncStorageWriteFailed: false,
    });
    expect(imp.escrituras).toEqual([]);
    expect(imp.lapidas).toEqual([]);
    expect(await fotoLocal()).toEqual(antesLocal);
    expect(fotoNube(prev)).toEqual(antesNube);
    expect(subidas()).toEqual([]);
  });
});

describe('S235 — cada candidata, con cuenta (motor con sesion) y todo sembrado', () => {
  it.each<Seccion>(['highlights', 'favorites', 'memoryDeck', 'notes'])(
    'solo `%s`: 1 escritura, 0 lapidas; fuera de su seccion nada cambia (local y nube); en su seccion la nube queda intacta y en LOCAL se REEMPLAZA (las previas se van del aparato y no vuelven al reiniciar); el borrado desde la app sube una lapida normal',
    async s => {
      const {col, id} = NUEVO[s];
      const r = await ensayo(s);
      // (1) lo que recibe queueRestored
      expect(r.imp.llamadasQueueRestored).toBe(1);
      expect(r.imp.escrituras).toEqual([`${col}/${id}`]);
      expect(r.imp.lapidas).toEqual([]);
      if (s === 'notes') {
        expect(r.imp.pliegue).toEqual({written: [], removedIds: []});
      } else {
        expect(r.imp.pliegue).toBeNull();
      }
      expect(r.imp.res).toEqual({
        formatVersion: 2,
        restoredSections: [s],
        failedSections: [],
        asyncStorageWriteFailed: false,
      });
      // la nube: subio el doc nuevo, solo el; lo previo, igual
      expect(r.subidasImport).toEqual([`${col}/${docId(id)}`]);
      expect(r.nuevoEnLaNube?.deleted).toBe(false);
      expect(JSON.stringify(r.nuevoEnLaNube)).toContain('S235');
      expect(r.nubeIntacta).toBe(true);
      // local fuera de la seccion: igual (logros: el servicio no se llamo)
      expect(fueraDe(r.despuesLocal, s)).toEqual(fueraDe(r.antesLocal, s));
      expect(r.logrosTocados).toBe(0);
      // local EN la seccion: REEMPLAZADA (solo la fila nueva)
      expect((r.antesLocal as Record<string, unknown>)[s]).toHaveLength(2);
      expect((r.despuesLocal as Record<string, unknown>)[s]).toEqual([id]);
      // (3) el borrado: una lapida normal, sobre el reloj de lo restaurado
      expect(r.subidasBorrado).toEqual([`${col}/${docId(id)} LAPIDA`]);
      expect(r.trasBorrar?.deleted).toBe(true);
      expect(r.trasBorrar?.updatedAt as number).toBeGreaterThan(
        r.nuevoEnLaNube?.updatedAt as number,
      );
      expect(r.nubeIntactaTrasBorrar).toBe(true);
      expect(r.droppedWrites).toBe(0);
      expect(r.conflictos).toBe(0);
      // y las previas de la seccion NO vuelven al aparato al reiniciar
      expect((r.trasReinicio as Record<string, unknown>)[s]).toEqual([]);
    },
  );
});

describe('S235 — controles: la prueba distingue', () => {
  it('CONTROL: la misma candidata (`highlights`) con un archivo que SI trae `"notes": []` borra las notas del aparato (REPLACE con nada), sin lapidas: la nube las conserva', async () => {
    const texto = JSON.parse(archivo('highlights'));
    texto.bible.notes = [];
    const r = await ensayo('highlights', JSON.stringify(texto));
    expect(r.imp.res.restoredSections).toEqual(['notes', 'highlights']);
    expect(r.antesLocal.notes).toHaveLength(2);
    expect(r.despuesLocal.notes).toEqual([]);
    expect(r.imp.escrituras).toEqual(['highlights/Psalms:117:2']);
    expect(r.imp.lapidas).toEqual([]);
    expect(r.nubeIntacta).toBe(true);
  });

  it('CONTROL: `null` no es «ausente» en todas: `"memoryDeck": null` VACIA el mazo del aparato; `"notes": null` deja las notas (las cuatro de SQLite miran `Array.isArray`; el mazo, `!== undefined`)', async () => {
    const texto = JSON.parse(archivo('highlights'));
    texto.bible.notes = null;
    texto.memory = {memoryDeck: null};
    const r = await ensayo('highlights', JSON.stringify(texto));
    expect(r.imp.res.restoredSections).toEqual(['highlights', 'memoryDeck']);
    expect(r.despuesLocal.notes).toEqual(r.antesLocal.notes);
    expect(r.antesLocal.memoryDeck).toHaveLength(2);
    expect(r.despuesLocal.memoryDeck).toEqual([]);
    expect(r.imp.escrituras).toEqual(['highlights/Psalms:117:2']);
    expect(r.imp.lapidas).toEqual([]);
    expect(r.nubeIntacta).toBe(true);
  });

  it('CONTROL: `notes` con un id que NO es el del versiculo (`nota_S235_prueba`): el pliegue lo cambia por la `vnote:` y encola una LAPIDA del id del archivo (no es segura)', async () => {
    const texto = JSON.parse(archivo('notes'));
    texto.bible.notes[0].id = 'nota_S235_prueba';
    const T0 = Date.now();
    const prev = previos(T0 - 2 * DAY);
    await sembrar(prev);
    const engine = await telefono(T0 - 2 * DAY + HOUR);
    mockDocSets.length = 0;
    const imp = await importar(engine, JSON.stringify(texto));
    ver('notes con id viejo', {imp, subidas: subidas()});
    expect(imp.pliegue).toEqual({
      written: ['vnote:Psalms:117:2'],
      removedIds: ['nota_S235_prueba'],
    });
    expect(imp.escrituras).toEqual(['notes/vnote:Psalms:117:2']);
    expect(imp.lapidas).toEqual(['notes/nota_S235_prueba']);
  });
});
