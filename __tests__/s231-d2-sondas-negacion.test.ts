/**
 * S231 (carril P1) — sondas de cinco hallazgos del informe D2 de Duet sobre
 * el camino del motor ante `permission-denied` (S230, R9-126): H1, H3, B1,
 * B2 y B3. El informe se hizo SOLO por lectura; aqui cada secuencia corre.
 *
 * Cada hallazgo tiene su bloque, con un comentario delante que dice si es
 * CIERTO o FALSO en `6d0359b5`, que queda (local, nube, cola, avisos), si
 * muerde con las reglas vivas de hoy, y que fila de la 230 lo fijaba ya (si
 * alguna). Un hallazgo cierto queda como fila VERDE que fija la conducta de
 * hoy («HUECO D2-..»): el dia que el motor se arregle, esa fila cae y hay
 * que darla vuelta. Nada aqui toca `src/`.
 *
 * Resumen:
 *  - H1: CIERTO (y el mismo hueco existe hoy, con las reglas vivas, por
 *    `resolveConflict`).
 *  - H3: el paso es cierto; el desenlace del informe, no (el take-back
 *    aplica la copia). Queda un hueco de sesion con el oyente muerto.
 *  - B1: CIERTO como conducta; no pierde nada en silencio.
 *  - B2: CIERTO (un rechazo sin manejar); sin efecto en los datos salvo la
 *    lectura gastada.
 *  - B3: FALSO.
 *
 * El arnes (el mock de Firestore con `mockRuleLww`, que emula la regla LWW
 * del borrador, y los ayudantes) es copia de
 * `s230-r9-126-negacion.test.ts`: un mock de jest no se puede importar desde
 * otro archivo de pruebas.
 *
 * S233 (carril D) — H1 (`R9-941`, y su hermano), H3 (`R9-942`) y B2
 * (`R9-944`) se arreglaron en `src/`: sus filas HUECO se dieron vuelta y
 * dicen la conducta nueva («ARREGLADO R9-9xx»); el comentario de cada
 * bloque dice que cambio.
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
import {setSyncEngine} from '../src/lib/sync/instance';
import {nextUserStamp} from '../src/lib/sync/userStamp';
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

const ORDENES = [
  ['el rechazo antes que el take-back', false],
  ['el take-back antes que el rechazo', true],
] as const;
function erroresDe(engine: SyncEngine): Array<string | null> {
  const vistos: Array<string | null> = [];
  engine.subscribe(st => {
    if (st.lastError !== null) vistos.push(st.lastError);
  });
  return vistos;
}

// =============================================================
// S231 (carril P1) — las sondas. Ayudantes copiados de la 230
// (`telefonoConC0`, `negarElPrimero`, `conElReloj`, `lecturaEnCamino`,
// `wYNBajoElPiso`) y de `SyncEngine.test.ts` (`marcaEnEspera`).

const DAY = 24 * HOUR;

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

/** Niega (por otra causa) solo el primer `set()` de `id`. */
function negarElPrimero(id: string): void {
  let primera = true;
  mockDenyOther = (_p, docId) => {
    if (docId !== id || !primera) return false;
    primera = false;
    return true;
  };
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

/** Las lecturas de `id` quedan EN CAMINO hasta `abrir()`. */
function lecturaEnCamino(id: string): {abrir: () => void} {
  let abrir!: () => void;
  const puerta = new Promise<void>(res => (abrir = res));
  mockGetGate = (_p, docId) => (docId === id ? puerta : undefined);
  return {abrir};
}

/** d2: W y N bajo el piso (W < N < piso), con el listener VIVO: ni el eco
 *  ni el take-back llegan, y nada entrega N. W queda negada y marcada. */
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

/** R9-738 — la primera escritura de las marcas (la de antes de aplicar) no
 *  termina hasta `soltar()`, y las que vienen detras esperan su turno, como
 *  en el disco real. `restaurar()` en un `finally`. */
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

/** Otro proceso con la misma tienda y el mismo disco. NO reescribe el
 *  cursor (`telefono()` si lo hace: con el, el reinicio seria otro). */
async function procesoNuevo(
  uid: string,
  f: Pick<Fixture, 'adapter'>,
): Promise<SyncEngine> {
  const engine = new SyncEngine();
  engine.register(f.adapter);
  await engine.start(uid);
  await settle(30);
  return engine;
}

/** El piso de la query del oyente enganchado (`updatedAt >= piso`). */
const piso = (uid: string): number =>
  coll(uid).__whereClauses[0]?.value as number;

/** El cursor de la coleccion, en memoria y en disco, en ms desde `T`. */
async function cursores(engine: SyncEngine, uid: string, T: number) {
  const raw = await AsyncStorage.getItem(cursorStorageKey('test', uid));
  return {
    memoria: (engine.__getCursorForTests('test') ?? 0) - T,
    disco: raw === null ? null : Number(raw) - T,
  };
}

/** `stop()`, otro proceso, y lo que ese proceso recibe de `x-doc`. */
async function reiniciarYMirarX(r: {
  engine: SyncEngine;
  adapter: Fixture['adapter'];
  localStore: Fixture['localStore'];
  uid: string;
  T: number;
}) {
  r.engine.stop();
  await settle();
  const p2 = await procesoNuevo(r.uid, r);
  return {
    p2,
    tras: {
      piso: piso(r.uid) - r.T,
      xLocal: ver(r.localStore.get('x-doc')),
      xNube: ver(coll(r.uid).__cloud('x-doc')),
      xEntregas: mockDelivered.filter(d => d.id === 'x-doc').length,
    },
  };
}

// -------------------------------------------------------------
// D2-H1 — CIERTO en la 231; ARREGLADO en la 233 (`R9-941`).
//
// El hueco (231). `readDenied` pasaba la copia que leyo por
// `handleSnapshot`, y `handleSnapshot` movia el cursor de la coleccion al
// reloj de esa copia. El cursor da por entregado todo lo anterior a el, y
// eso solo es verdad para lo que trae el oyente. Con el oyente muerto (su
// error llego al motor y no hay re-enganche hasta el proximo `start()`), un
// doc X que el otro escribio despues de la muerte y mas de 5 min antes que
// la copia leida quedaba bajo el piso del enganche siguiente.
//   local: sin X, para siempre (hasta que el otro vuelva a escribir X);
//   nube: X; cola: vacia; avisos: ninguno (`droppedWrites` 0, sin
//   `lastError`).
// Ninguna fila de la 230 lo fijaba: la «e» (oyente muerto, la lectura trae
// N) no mira el cursor ni reinicia; ninguno de los dos archivos s230 llama
// a `__getCursorForTests`.
//
// Reglas vivas: NO por este camino (sin negacion no hay lectura: fila
// «vivas»). Pero el mismo hueco existia por otra puerta, sin ninguna
// negacion: `resolveConflict` (keepMine) movia el cursor a «ahora» tambien
// con el oyente muerto (filas «HERMANO»).
//
// S233 — el arreglo. (1) La copia de `readDenied` no mueve el cursor
// (`handleSnapshot`, `pointRead`), haya oyente o no: todo lo demas de la
// entrega (LWW, la ventana, `settleDenied`, lo retenido) igual. (2) El
// avance de `resolveConflict` no corre con el oyente de la coleccion caido
// (`ServerSync.down`); con el oyente vivo, igual que antes (por la cadena,
// R9-183). Las filas HUECO, la de OTRA causa y las HERMANO se dieron
// vuelta: el cursor se queda y X llega al reiniciar. La CONTROL keepTheirs
// tambien cambia: antes el cursor iba al reloj de «lo suyo» (60 s); ahora
// se queda en 0 (X llegaba antes y llega ahora). Fila nueva, la union de
// las dos mitades: el conflicto que arma la copia LEIDA (dentro de 30 s de
// W) y su resolucion con el oyente caido.
// -------------------------------------------------------------

/** El oyente muere. Despues el otro escribe X (T + 1 min) en `x-doc` y C
 *  (T + 10 min) en `doc`: ninguna de las dos llega aqui. W (por omision
 *  T + 2 min), editada aqui, sube. El cursor de partida es T (piso
 *  T - 5 min): X esta SOBRE el piso de partida, un re-enganche la traeria. */
async function oyenteMuertoXyC(
  uid: string,
  negarPorOtraCausa = false,
  wAt = 2 * MIN,
) {
  const T = Date.now() - 20 * MIN;
  const tel = await telefono(uid, T);
  const pisoInicial = piso(uid) - T;
  coll(uid).__kill(new Error('unavailable'));
  await settle();
  otro(uid, 'x-doc', copia('X', T + MIN));
  otro(uid, 'doc', copia('C', T + 10 * MIN));
  await settle();
  if (negarPorOtraCausa) negarElPrimero('doc');
  editar(tel.engine, tel, 'doc', copia('W', T + wAt));
  await settle(30);
  return {...tel, T, uid, pisoInicial};
}

describe('S231 D2-H1 — la lectura puntual de una negada (`readDenied`) y el cursor de la coleccion', () => {
  it('ARREGLADO R9-941 (D2-H1, regla LWW): con el oyente muerto, la lectura trae C y entra por LWW, pero el cursor NO se mueve; tras reiniciar, X (del otro, 9 min antes que C) llega', async () => {
    const r = await oyenteMuertoXyC('u-h1');
    expect(r.pisoInicial).toBe(-5 * MIN);
    // Negada: como cualquier push fallido. El cursor, donde estaba.
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'C',
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      sets: ['doc@120:negada-vieja'],
      entregas: [],
      lecturas: 0,
    });
    expect(await cursores(r.engine, r.uid, r.T)).toEqual({
      memoria: 0,
      disco: 0,
    });
    // D11-F4 (S233): el oyente murio y la sesion lo dice (`lastError`; la
    // negacion ya lo piso con el suyo).
    const antes = r.engine.getState();
    expect(antes.lastError).not.toBeNull();
    // El primer reintento: la lectura trae C, que entra por LWW, y W sale.
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'C',
      nube: 'C',
      cola: [],
      conflictos: [],
      droppedWrites: 0,
      entregas: [],
      aplicados: ['C'],
      lecturas: 1,
    });
    // D11-F4 (S233): la lectura de un doc no es la palabra del oyente: ni
    // borra el error ni dice «sincronizado ahora» (antes: `lastError` null y
    // `lastSyncedAt` de ahora, con el oyente muerto).
    expect(r.engine.getState()).toMatchObject({
      lastError: antes.lastError,
      lastSyncedAt: antes.lastSyncedAt,
    });
    // R9-941: una lectura de un doc no dice nada de los otros; el cursor,
    // donde estaba (en la 231 pasaba a C, en memoria y en disco).
    expect(await cursores(r.engine, r.uid, r.T)).toEqual({
      memoria: 0,
      disco: 0,
    });
    const {p2, tras} = await reiniciarYMirarX(r);
    expect(tras).toEqual({
      piso: -5 * MIN,
      xLocal: 'X',
      xNube: 'X',
      xEntregas: 1,
    });
    expect(p2.getState()).toMatchObject({
      droppedWrites: 0,
      pendingWrites: 0,
      lastError: null,
    });
    p2.stop();
  });

  it('CONTROL de D2-H1: la misma secuencia con la lectura FALLIDA: el cursor no se mueve, y tras reiniciar X llega', async () => {
    const r = await oyenteMuertoXyC('u-h1-control');
    mockGetShouldFail = true;
    await reintentar(r.engine, 1);
    mockGetShouldFail = false;
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      lecturas: 1,
    });
    expect(await cursores(r.engine, r.uid, r.T)).toEqual({
      memoria: 0,
      disco: 0,
    });
    const {p2, tras} = await reiniciarYMirarX(r);
    expect(tras).toEqual({
      piso: -5 * MIN,
      xLocal: 'X',
      xNube: 'X',
      xEntregas: 1,
    });
    p2.stop();
  });

  it('D2-H1 con las reglas VIVAS (sin negacion nunca): W sube sobre C, no hay lectura, el cursor no se mueve, y tras reiniciar X llega', async () => {
    mockRuleLww = false;
    const r = await oyenteMuertoXyC('u-h1-vivas');
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'W',
      cola: [],
      sets: ['doc@120:ok'],
      lecturas: 0,
    });
    expect(await cursores(r.engine, r.uid, r.T)).toEqual({
      memoria: 0,
      disco: 0,
    });
    const {p2, tras} = await reiniciarYMirarX(r);
    expect(tras).toEqual({
      piso: -5 * MIN,
      xLocal: 'X',
      xNube: 'X',
      xEntregas: 1,
    });
    p2.stop();
  });

  // El camino no mira POR QUE se nego: cualquier `permission-denied` con
  // `code`, mas una lectura que vuelve con una copia mas nueva del otro.
  // RAZONADO, no medido: con las reglas vivas `read` y `write` comparten la
  // misma condicion, asi que lo que niega el `set()` niega el `get()` del
  // mismo instante; pero la lectura sale 30 s o mas despues, y una negacion
  // pasajera (el token) pudo haber pasado. Aqui lo arma el mock
  // (`mockDenyOther`), no una regla.
  it('ARREGLADO R9-941 (D2-H1) sin la regla LWW, con una negacion por OTRA causa y la lectura que SI vuelve (armado por el mock, no por una regla): C entra, el cursor no se mueve, y X llega', async () => {
    mockRuleLww = false;
    const r = await oyenteMuertoXyC('u-h1-otra', true);
    expect(foto(r.engine, r, r.uid, 'doc', r.T).sets).toEqual([
      'doc@120:negada-otra',
    ]);
    await reintentar(r.engine, 1);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'C',
      nube: 'C',
      cola: [],
      droppedWrites: 0,
      lecturas: 1,
    });
    expect(await cursores(r.engine, r.uid, r.T)).toEqual({
      memoria: 0,
      disco: 0,
    });
    const {p2, tras} = await reiniciarYMirarX(r);
    expect(tras).toEqual({
      piso: -5 * MIN,
      xLocal: 'X',
      xNube: 'X',
      xEntregas: 1,
    });
    p2.stop();
  });

  // El hermano, con las reglas vivas y sin ninguna negacion: el avance de
  // `resolveConflict`. En la 231, keepMine llevaba el cursor a «ahora» y X
  // quedaba bajo el piso; keepTheirs, al reloj de «lo suyo» (60 s), y X
  // llegaba. Desde la 233, con el oyente caido no avanza ninguna de las dos.
  it.each(['keepMine', 'keepTheirs'] as const)(
    'ARREGLADO R9-941 (HERMANO de D2-H1) con las reglas VIVAS: un conflicto resuelto con el oyente muerto (%s) no mueve el cursor, y X llega',
    async eleccion => {
      mockRuleLww = false;
      const uid = `u-h1-hermano-${eleccion}`;
      const T = Date.now() - 20 * MIN;
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      f0.localStore.set(
        'doc',
        copia('L', T + 50_000) as unknown as SyncEntity<TestEntity>,
      );
      const tel = await telefono(uid, T, f0);
      otro(uid, 'doc', copia('R', T + 60_000));
      await settle(30);
      expect(foto(tel.engine, tel, uid, 'doc', T).conflictos).toEqual([
        'doc: mio=L suyo=R',
      ]);
      coll(uid).__kill(new Error('unavailable'));
      await settle();
      otro(uid, 'x-doc', copia('X', T + 2 * MIN));
      await settle();
      expect((await cursores(tel.engine, uid, T)).memoria).toBe(0);
      await tel.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      expect(await cursores(tel.engine, uid, T)).toEqual({
        memoria: 0,
        disco: 0,
      });
      const {p2, tras} = await reiniciarYMirarX({...tel, uid, T});
      expect(tras).toEqual({
        piso: -5 * MIN,
        xLocal: 'X',
        xNube: 'X',
        xEntregas: 1,
      });
      expect(p2.getState()).toMatchObject({
        droppedWrites: 0,
        lastError: null,
      });
      p2.stop();
    },
  );

  // S233 — la union de las dos mitades. W (T + 10 min - 10 s) negada por
  // vieja; la lectura trae C (T + 10 min), DENTRO de los 30 s de W: no entra
  // por LWW, levanta el conflicto «mio=W / suyo=C» (y W sale de la cola:
  // `settleDenied`). «Lo suyo» no lo trajo el oyente: si el avance de
  // `resolveConflict` solo se recortara al reloj de «lo suyo» (y no se
  // saltara con el oyente caido), keepTheirs llevaba el cursor a C y X
  // quedaba bajo el piso igual (en main, keepMine a «ahora» y keepTheirs a
  // C: las dos pierden X).
  it.each(['keepMine', 'keepTheirs'] as const)(
    'R9-941 (S233), la union: con el oyente muerto, la lectura de la negada trae C dentro de los 30 s de W y levanta el conflicto; resuelto con %s, el cursor no se mueve, y tras reiniciar X llega',
    async eleccion => {
      const r = await oyenteMuertoXyC(
        `u-h1-union-${eleccion}`,
        false,
        10 * MIN - 10_000,
      );
      expect(foto(r.engine, r, r.uid, 'doc', r.T).sets).toEqual([
        'doc@590:negada-vieja',
      ]);
      await reintentar(r.engine, 1);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W',
        nube: 'C',
        cola: [],
        conflictos: ['doc: mio=W suyo=C'],
        droppedWrites: 0,
        lecturas: 1,
      });
      await r.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      expect(await cursores(r.engine, r.uid, r.T)).toEqual({
        memoria: 0,
        disco: 0,
      });
      const {p2, tras} = await reiniciarYMirarX(r);
      expect(tras).toEqual({
        piso: -5 * MIN,
        xLocal: 'X',
        xNube: 'X',
        xEntregas: 1,
      });
      p2.stop();
    },
  );
});

// -------------------------------------------------------------
// S233 (verificacion de cierre de R9-941) — la vida de `ServerSync.down`.
//
// `down` va en el `ServerSync` de cada enganche: lo pone el error del oyente
// o el enganche que no llega a armar la coleccion («sin oyente esta
// sesion»). No se borra nunca a mano: se va con su `ServerSync`. Un
// enganche nuevo arma uno nuevo (con `down` en false), `stop()` vacia el
// mapa y `unregister()` saca la entrada. Tras el error de un oyente nada se
// re-engancha en la misma sesion (`unsubs` sigue con la coleccion) hasta el
// proximo `start()`. Las filas HERMANO y la union fijan que con el oyente
// caido el avance de `resolveConflict` no corre; estas fijan lo demas:
//  - LIMPIA: caido -> `stop()` -> `start()` del MISMO motor (misma cuenta u
//    otra): con el oyente vivo otra vez, el avance de `resolveConflict` SI
//    corre (un `down` que sobreviviera dejaria el cursor atras: lecturas de
//    mas en cada enganche, nunca un cambio perdido).
//    Se mide con keepTheirs: con el oyente vivo, keepMine sube su copia y
//    su eco (el oyente lo entrega) lleva el cursor al mismo «ahora», con o
//    sin el avance; esa fila no distingue un `down` pegado.
//  - SIN OYENTE: la coleccion no se arma en el enganche (`collection()`
//    lanza); despues si, y la lectura de una negada levanta el conflicto:
//    keepMine no mueve el cursor, y X llega al reiniciar.
//  - RE-ENGANCHE: ese mismo enganche fallido, y `register()` otra vez en la
//    misma sesion: el oyente nuevo esta vivo, y el avance SI corre
//    (keepTheirs, por lo mismo).
//  - A SU TURNO: el avance espera en la cadena detras de un lote que lee;
//    el oyente cae mientras espera: no corre (se mira cuando le toca, no
//    al encolarlo).
// -------------------------------------------------------------

/** `firestoreFn().collection(PATH(uid))` lanza mientras `fallar()` diga que
 *  si. `restaurar()` en un `finally`. */
function coleccionQueFalla(uid: string, fallar: () => boolean) {
  const real = mockFirestoreFn.getMockImplementation()!;
  mockFirestoreFn.mockImplementation(() => ({
    collection: jest.fn((path: string) => {
      if (path === PATH(uid) && fallar()) throw new Error('No Firebase App');
      return mockMakeCollection(path);
    }),
  }));
  return {restaurar: () => mockFirestoreFn.mockImplementation(real)};
}

/** L aqui (`mio`, T + `tMio`) y R del otro (T + `tMio` + 10 s): conflicto. */
async function conflictoVivo(
  engine: SyncEngine,
  f: Fixture,
  uid: string,
  id: string,
  T: number,
  tMio: number,
) {
  f.localStore.set(
    id,
    copia(`L-${id}`, T + tMio) as unknown as SyncEntity<TestEntity>,
  );
  otro(uid, id, copia(`R-${id}`, T + tMio + 10_000));
  await settle(30);
  return engine
    .__getConflictsForTests()
    .map(
      c =>
        `${c.docId}: mio=${ver(c.localVersion)} suyo=${ver(c.remoteVersion)}`,
    );
}

describe('S233 — R9-941: la vida de `ServerSync.down`', () => {
  it.each(['misma cuenta', 'otra cuenta'] as const)(
    'LIMPIA: el oyente cae (keepTheirs no mueve el cursor), `stop()` y `start()` del MISMO motor (%s): con el oyente vivo, keepTheirs SI lleva el cursor al reloj de «lo suyo»',
    async cuenta => {
      mockRuleLww = false;
      const uid = `u-down-limpia-${cuenta === 'misma cuenta' ? 'a' : 'b'}`;
      const T = Date.now() - 20 * MIN;
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      const tel = await telefono(uid, T, f0);
      // CONTROL: caido, keepTheirs no avanza (las filas HERMANO).
      const antes = await conflictoVivo(tel.engine, tel, uid, 'doc', T, 50_000);
      coll(uid).__kill(new Error('unavailable'));
      await settle();
      await tel.engine.resolveConflict('test__doc', 'keepTheirs');
      await settle(30);
      const control = {antes, cursor: await cursores(tel.engine, uid, T)};
      tel.engine.stop();
      await settle();
      const uid2 = cuenta === 'misma cuenta' ? uid : `${uid}-2`;
      if (uid2 !== uid) {
        await AsyncStorage.setItem(`@sync_first_push_done:${uid2}`, '2');
        await AsyncStorage.setItem(cursorStorageKey('test', uid2), String(T));
      }
      await tel.engine.start(uid2);
      await settle(30);
      const despues = await conflictoVivo(
        tel.engine,
        tel,
        uid2,
        'doc2',
        T,
        2 * MIN,
      );
      const cAlEnganchar = await cursores(tel.engine, uid2, T);
      await tel.engine.resolveConflict('test__doc2', 'keepTheirs');
      await settle(30);
      const c2 = await cursores(tel.engine, uid2, T);
      expect({control, despues}).toEqual({
        control: {
          antes: ['doc: mio=L-doc suyo=R-doc'],
          cursor: {memoria: 0, disco: 0},
        },
        despues: ['doc2: mio=L-doc2 suyo=R-doc2'],
      });
      // Al re-enganchar: la misma cuenta recibe R-doc (60 s, ya asentada
      // aqui) y el cursor pasa a ella; la otra cuenta empieza en T.
      const enganche = cuenta === 'misma cuenta' ? 60_000 : 0;
      expect(cAlEnganchar).toEqual({memoria: enganche, disco: enganche});
      // El `down` del oyente caido se fue con su `ServerSync` (`stop()`
      // vacia el mapa): el avance corre, al reloj de R-doc2 (2 min + 10 s),
      // en memoria y en disco. Con un `down` pegado, se quedaba donde
      // estaba.
      expect(c2).toEqual({memoria: 130_000, disco: 130_000});
      tel.engine.stop();
    },
  );

  it('SIN OYENTE: la coleccion no se arma al enganchar; despues si, y la lectura de la negada levanta el conflicto: keepMine no mueve el cursor, y X llega al reiniciar', async () => {
    const uid = 'u-down-sin-oyente';
    const T = Date.now() - 20 * MIN;
    let fallar = true;
    const cf = coleccionQueFalla(uid, () => fallar);
    try {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const f = makeAdapter({getMaterialFields: () => ['value']});
      const engine = new SyncEngine();
      engine.register(f.adapter);
      await engine.start(uid);
      await settle();
      fallar = false;
      const enganches = coll(uid).onSnapshot.mock.calls.length;
      otro(uid, 'x-doc', copia('X', T + MIN));
      otro(uid, 'doc', copia('C', T + 10 * MIN));
      editar(engine, f, 'doc', copia('W', T + 10 * MIN - 10_000));
      await settle(30);
      const r = {engine, ...f, uid, T};
      const f1 = foto(engine, f, uid, 'doc', T);
      await reintentar(engine, 1);
      const f2 = foto(engine, f, uid, 'doc', T);
      await engine.resolveConflict('test__doc', 'keepMine');
      await settle(30);
      const cursor = {
        memoria: engine.__getCursorForTests('test') ?? null,
        disco: (await cursores(engine, uid, T)).disco,
      };
      const {p2, tras} = await reiniciarYMirarX(r);
      // CONTROL: no hubo oyente; la negada y su lectura, como en la union.
      expect(enganches).toBe(0);
      expect(f1).toMatchObject({
        local: 'W',
        nube: 'C',
        sets: ['doc@590:negada-vieja'],
        lecturas: 0,
      });
      expect(f2).toMatchObject({
        local: 'W',
        nube: 'C',
        cola: [],
        conflictos: ['doc: mio=W suyo=C'],
        droppedWrites: 0,
        lecturas: 1,
      });
      // `down` puesto por el enganche que no armo la coleccion: keepMine no
      // avanza (el cursor ni se cargo en memoria), y X llega al reiniciar.
      expect(cursor).toEqual({memoria: null, disco: 0});
      expect(tras).toEqual({
        piso: -5 * MIN,
        xLocal: 'X',
        xNube: 'X',
        xEntregas: 1,
      });
      p2.stop();
    } finally {
      cf.restaurar();
    }
  });

  it('RE-ENGANCHE: la coleccion no se arma al enganchar; `register()` otra vez en la misma sesion engancha un oyente vivo, y keepTheirs SI lleva el cursor al reloj de «lo suyo»', async () => {
    mockRuleLww = false;
    const uid = 'u-down-reengancha';
    const T = Date.now() - 20 * MIN;
    let fallar = true;
    const cf = coleccionQueFalla(uid, () => fallar);
    try {
      await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
      await AsyncStorage.setItem(cursorStorageKey('test', uid), String(T));
      const f = makeAdapter({getMaterialFields: () => ['value']});
      const engine = new SyncEngine();
      engine.register(f.adapter);
      await engine.start(uid);
      await settle();
      fallar = false;
      const enganches0 = coll(uid).onSnapshot.mock.calls.length;
      engine.register(f.adapter);
      await settle(30);
      const enganches1 = coll(uid).onSnapshot.mock.calls.length;
      const cs = await conflictoVivo(engine, f, uid, 'doc', T, 2 * MIN);
      const cAntes = await cursores(engine, uid, T);
      await engine.resolveConflict('test__doc', 'keepTheirs');
      await settle(30);
      const c = await cursores(engine, uid, T);
      // CONTROL: el primer enganche no llego al oyente; el segundo, si.
      expect({enganches0, enganches1, cs}).toEqual({
        enganches0: 0,
        enganches1: 1,
        cs: ['doc: mio=L-doc suyo=R-doc'],
      });
      // El `ServerSync` del oyente nuevo no hereda el `down` del enganche
      // fallido: el avance corre, al reloj de R-doc (2 min + 10 s).
      expect(cAntes).toEqual({memoria: 0, disco: 0});
      expect(c).toEqual({memoria: 130_000, disco: 130_000});
      engine.stop();
    } finally {
      cf.restaurar();
    }
  });

  it.each(['cae', 'sigue vivo'] as const)(
    'A SU TURNO: keepMine espera en la cadena detras de un lote que lee un `removed`; el oyente %s mientras espera',
    async oyente => {
      mockRuleLww = false;
      const uid = `u-down-turno-${oyente === 'cae' ? 'cae' : 'vivo'}`;
      const T = Date.now() - 20 * MIN;
      otro(uid, 'h', copia('H', T + 30_000));
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      const tel = await telefono(uid, T, f0);
      const cs = await conflictoVivo(tel.engine, tel, uid, 'doc', T, 50_000);
      const g = lecturaEnCamino('h');
      otro(uid, 'h', copia('H0', T - DAY));
      await settle();
      const lecturasH = coll(uid).doc('h').get.mock.calls.length;
      // keepMine fija su «ahora» al resolver; el avance, a su turno.
      const desde = Date.now() - T;
      await tel.engine.resolveConflict('test__doc', 'keepMine');
      const hasta = Date.now() - T;
      await settle();
      const cEsperando = await cursores(tel.engine, uid, T);
      if (oyente === 'cae') coll(uid).__kill(new Error('unavailable'));
      await settle();
      otro(uid, 'x-doc', copia('X', T + 2 * MIN));
      await settle();
      g.abrir();
      mockGetGate = null;
      await settle(30);
      const c = await cursores(tel.engine, uid, T);
      // CONTROL: el conflicto, la lectura de h en camino, y el avance de
      // keepMine esperando detras (R9-183): el cursor, en H (30 s).
      expect({cs, lecturasH, cEsperando}).toEqual({
        cs: ['doc: mio=L-doc suyo=R-doc'],
        lecturasH: 1,
        cEsperando: {memoria: 30_000, disco: 30_000},
      });
      if (oyente === 'sigue vivo') {
        // Con el oyente vivo, a su turno el avance corre: «ahora».
        expect(c.disco).toBe(c.memoria);
        expect(c.memoria).toBeGreaterThanOrEqual(desde);
        expect(c.memoria).toBeLessThanOrEqual(hasta);
        tel.engine.stop();
        return;
      }
      // `down` se mira cuando le toca, no al encolar: el oyente cayo mientras
      // esperaba, y el cursor se queda en H. X (escrita tras la caida) llega
      // al reiniciar.
      expect(c).toEqual({memoria: 30_000, disco: 30_000});
      const {p2, tras} = await reiniciarYMirarX({...tel, uid, T});
      expect(tras).toEqual({
        piso: 30_000 - 5 * MIN,
        xLocal: 'X',
        xNube: 'X',
        xEntregas: 1,
      });
      p2.stop();
    },
  );
});

// -------------------------------------------------------------
// D2-H3 — CIERTO EN EL PASO, FALSO EN EL DESENLACE que el informe da;
// ARREGLADO en la 233 (`R9-942`).
//
// El paso es cierto: en el camino «marca primero» (R9-738), con la lapida
// de un borrado hecho durante la espera del disco NEGADA y marcada, la
// llamada recursiva corre `settleDenied` (la lapida sale de la cola) y
// despues el corte R9-738 (`markedOver && !local && !hasQueuedWrite`) da la
// copia por asentada SIN aplicarla.
//
// Dos cosas que el informe no dice:
//  1. Precondicion: la lapida lleva el reloj de ahora (`newestClockOf` no
//     ve a C mientras su marca espera el disco), asi que solo se niega si C
//     tiene el reloj POR DELANTE del de aqui (y a menos de 10 min, que es
//     `MARK_FIRST_MS`). Con los relojes en hora la lapida sube (fila
//     CONTROL).
//  2. El desenlace «local: borrado; nube: C vivo» no es el final con el
//     oyente vivo: el take-back del `set()` negado trae C otra vez, detras
//     en la misma cadena, sin fila local (`markedOver` = null, el corte no
//     lo frena), y C se aplica. Queda lo que el diseno pide para una lapida
//     negada por vieja (fila h1 de la 230): el doc vuelve con C, sin aviso.
//
// HUECO D2-H3 (lo que queda de el). Solo si el take-back no llega (el
// oyente muere entre la entrega de C y el borrado):
//   local: borrado; nube: C vivo; cola: vacia; avisos: ninguno;
//   por el resto de la sesion. El reinicio lo cura: el cursor se recorta a
//   «ahora» y C esta por delante, sobre el piso; vuelve y se aplica. Eso
//   vale mientras nada lleve el cursor mas de 5 min por delante de C antes
//   de reiniciar (con el oyente muerto, solo D2-H1 o su hermano).
// Ninguna fila de la 230 lo fija (ninguno de los dos archivos retiene la
// escritura de `@sync_marks`). Las mas cercanas, en `SyncEngine.test.ts`:
// «R9-738: mientras la marca espera el disco borro el doc y la lapida
// SUBE» y «(el hueco de R9-262) ... SIN RED», las dos sin negacion.
//
// Reglas vivas: NO. Sin negacion la lapida sube y el corte hace lo suyo
// (fila «vivas»).
//
// S233 — el arreglo: el corte R9-738 se mira ANTES de `settleDenied`. Con
// la lapida negada todavia en la cola, el corte no se toma; despues
// `settleDenied` la saca y C entra como sin nada en cola, en la misma
// entrega retenida. Con el oyente muerto, C se aplica (la fila HUECO, dada
// vuelta). Con el oyente vivo, el desenlace es el mismo (C, sin aviso) pero
// C entra antes: en la entrega retenida, no con el take-back (que la
// encuentra aqui, mismo reloj); cambia la `traza` de esas filas. Fila
// nueva: C a 20 s (el eco de la lapida, dentro de 30 s de C).
// -------------------------------------------------------------

/** N (vieja, sincronizada) aqui y en la nube. Llega C del otro, con el
 *  reloj `adelantoC` ms por delante del de aqui: su marca espera el disco.
 *  Entonces el usuario borra el doc. */
async function borroConLaMarcaEnEspera(opts: {
  uid: string;
  adelantoC: number;
  primeroTakeBack?: boolean;
  matarElOyente?: boolean;
  /** S233 — una edicion de otro doc, encolada detras de la lapida (sin
   *  red al borrar): sube en la misma pasada que la lapida. */
  detras?: Data;
}) {
  const {uid} = opts;
  const T = Date.now() - HOUR;
  const f0 = makeAdapter({getMaterialFields: () => ['value']});
  const N = copia('N', T - DAY);
  f0.localStore.set('doc', N as unknown as SyncEntity<TestEntity>);
  otro(uid, 'doc', N);
  // Cada vez que el motor decide una copia de la nube lee la fila
  // (`getLocal`, al entrar en `applyRemoteChangeNow`): la traza dice en que
  // entrega se aplico C.
  const traza: string[] = [];
  const {getLocal, applyRemoteUpsert, applyRemoteDelete} = f0.adapter;
  f0.adapter.getLocal = async id => {
    traza.push('leer');
    return getLocal(id);
  };
  f0.adapter.applyRemoteUpsert = async (id, data) => {
    traza.push(`aplicar ${ver(data)}`);
    return applyRemoteUpsert(id, data);
  };
  f0.adapter.applyRemoteDelete = async id => {
    traza.push('borrar');
    return applyRemoteDelete(id);
  };
  const tel = await telefono(uid, T, f0);
  const espera = marcaEnEspera();
  const C = copia('C', Date.now() + opts.adelantoC);
  otro(uid, 'doc', C);
  await settle();
  const enEspera = {
    retenida: espera.retenida(),
    local: ver(tel.localStore.get('doc')),
    aplicados: tel.remoteUpsertCalls.length,
  };
  if (opts.matarElOyente) coll(uid).__kill(new Error('unavailable'));
  const last = tel.localStore.get('doc');
  tel.localStore.delete('doc');
  mockRevertFirst = opts.primeroTakeBack === true;
  if (opts.detras) tel.engine.__setOnlineForTests(false);
  tel.engine.queueDelete('test', 'doc', last);
  if (opts.detras) {
    editar(tel.engine, tel, 'otro-doc', opts.detras);
    await settle();
    tel.engine.__setOnlineForTests(true);
  }
  await settle(30);
  return {...tel, T, uid, C, espera, enEspera, traza};
}

describe('S231 D2-H3 — `settleDenied` antes del corte R9-738, en el camino «marca primero»', () => {
  it.each(ORDENES)(
    'D2-H3 con el oyente VIVO (%s), desde R9-942 (S233): la lapida negada sale de la cola y la entrega retenida aplica C (el take-back la encuentra aqui): el doc vuelve, aqui como en la nube, sin aviso',
    async (_orden, primeroTakeBack) => {
      const r = await borroConLaMarcaEnEspera({
        uid: `u-h3-${primeroTakeBack}`,
        adelantoC: 2 * MIN,
        primeroTakeBack,
      });
      try {
        expect(r.enEspera).toEqual({retenida: true, local: 'N', aplicados: 0});
        // La lapida, con el reloj de ahora (por detras de C), negada; C, su
        // eco y su take-back esperan en la cadena detras del lote retenido.
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: null,
          nube: 'C',
          cola: [{id: 'doc', v: 'LAPIDA(N)', attempts: 1, espera: true}],
          entregas: ['modified/fire', 'modified/echo', 'modified/revert'],
          aplicados: [],
          lecturas: 0,
        });
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
        r.espera.soltar();
        await settle(30);
        const esperado = {
          local: 'C',
          nube: 'C',
          cola: [],
          conflictos: [],
          droppedWrites: 0,
          pendingWrites: 0,
          lastError: null,
          aplicados: ['C'],
          lecturas: 0,
        };
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
        // En que entrega se aplico C. Las dos primeras lecturas de la fila
        // son la entrega retenida, antes y despues de la marca: desde
        // R9-942 C se aplica ahi (en la 231, ahi no se aplicaba nada y C
        // entraba despues de tres lecturas MAS, con el take-back). Las dos
        // de despues son el eco y el take-back, que no aplican nada.
        expect(r.traza).toEqual(['leer', 'leer', 'aplicar C', 'leer', 'leer']);
        await reintentar(r.engine, 8);
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
      } finally {
        r.espera.restaurar();
        r.engine.stop();
      }
    },
  );

  it('ARREGLADO R9-942 (D2-H3, regla LWW, y el oyente MUERE entre la entrega de C y el borrado: no hay take-back): la lapida sale de la cola y la entrega retenida aplica C; aqui y en la nube C, sin aviso; el reinicio no cambia nada', async () => {
    const r = await borroConLaMarcaEnEspera({
      uid: 'u-h3-muerto',
      adelantoC: 2 * MIN,
      matarElOyente: true,
    });
    let p2: SyncEngine | null = null;
    try {
      expect(r.enEspera).toEqual({retenida: true, local: 'N', aplicados: 0});
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'C',
        cola: [{id: 'doc', v: 'LAPIDA(N)', attempts: 1, espera: true}],
        entregas: ['modified/fire'],
      });
      r.espera.soltar();
      await settle(30);
      // `settleDenied` saco la lapida y C entro. En la 231 el corte R9-738
      // daba la copia por asentada sin aplicarla (local null, aplicados []
      // y la traza ['leer', 'leer']), y asi quedaba toda la sesion.
      const esperado = {
        local: 'C',
        nube: 'C',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        pendingWrites: 0,
        lastError: null,
        aplicados: ['C'],
        borrados: 0,
        lecturas: 0,
      };
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      expect(r.traza).toEqual(['leer', 'leer', 'aplicar C']);
      await reintentar(r.engine, 8);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
      // El cursor paso por C solo hasta «ahora»: C, con el reloj por
      // delante, sigue sobre el piso del enganche siguiente.
      const c = (r.C.updatedAt as number) - r.T;
      expect((await cursores(r.engine, r.uid, r.T)).memoria).toBeLessThan(c);
      r.engine.stop();
      await settle();
      r.espera.restaurar();
      p2 = await procesoNuevo(r.uid, r);
      expect(piso(r.uid) - r.T).toBeLessThan(c);
      expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'C',
        nube: 'C',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        aplicados: ['C'],
      });
    } finally {
      r.espera.restaurar();
      r.engine.stop();
      p2?.stop();
    }
  });

  // S233 — C a 20 s: el eco de la lapida (reloj de ahora) llega con C ya
  // aplicada aqui, y dentro de los 30 s de ella. Es una copia de este
  // aparato, y mas vieja: no levanta conflicto ni borra C.
  it.each(ORDENES)(
    'R9-942 (S233), D2-H3 con el oyente VIVO (%s) y C a 20 s: la entrega retenida aplica C, y el eco de la lapida (dentro de los 30 s) no la toca: C, sin conflicto y sin aviso',
    async (_orden, primeroTakeBack) => {
      const r = await borroConLaMarcaEnEspera({
        uid: `u-h3-20s-${primeroTakeBack}`,
        adelantoC: 20_000,
        primeroTakeBack,
      });
      try {
        expect(r.enEspera).toEqual({retenida: true, local: 'N', aplicados: 0});
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: null,
          cola: [{id: 'doc', v: 'LAPIDA(N)', attempts: 1, espera: true}],
        });
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
        r.espera.soltar();
        await settle(30);
        const esperado = {
          local: 'C',
          nube: 'C',
          cola: [],
          conflictos: [],
          droppedWrites: 0,
          pendingWrites: 0,
          lastError: null,
          aplicados: ['C'],
          borrados: 0,
          lecturas: 0,
        };
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
        // C entra en la entrega retenida; el eco y el take-back, sin aplicar.
        expect(r.traza).toEqual(['leer', 'leer', 'aplicar C', 'leer', 'leer']);
        await reintentar(r.engine, 8);
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 1, otra: 0});
      } finally {
        r.espera.restaurar();
        r.engine.stop();
      }
    },
  );

  // S233 (verificacion de cierre de R9-942) — `settleDenied` tambien en la
  // llamada recursiva. Sin el, el desenlace del doc es el mismo: la lapida,
  // mas vieja que C, sale igual por la opcion C de R9-126 y C entra. Lo que
  // se pierde es el flush que `settleDenied` pide (`askFlush`): la negacion
  // de la lapida corto la pasada, y la edicion de otro doc encolada detras
  // se quedaba esperando su reintento (con el oyente vivo tambien: el
  // take-back ya no encuentra la lapida y no pide nada).
  it.each([
    [`VIVO, ${ORDENES[0][0]}`, ORDENES[0][1], false],
    [`VIVO, ${ORDENES[1][0]}`, ORDENES[1][1], false],
    ['oyente MUERTO', false, true],
  ] as const)(
    'R9-942 (S233), D2-H3 con otra edicion detras de la lapida (%s): la entrega retenida saca la lapida y pide el flush; la otra edicion sube sin esperar su reintento',
    async (_caso, primeroTakeBack, matarElOyente) => {
      const r = await borroConLaMarcaEnEspera({
        uid: `u-h3-detras-${primeroTakeBack}-${matarElOyente}`,
        adelantoC: 2 * MIN,
        primeroTakeBack,
        matarElOyente,
        detras: copia('Z', Date.now()),
      });
      try {
        expect(r.enEspera).toEqual({retenida: true, local: 'N', aplicados: 0});
        // La lapida, negada, corto la pasada: Z no se intento.
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: null,
          nube: 'C',
          cola: [
            {id: 'doc', v: 'LAPIDA(N)', attempts: 1, espera: true},
            {id: 'otro-doc', v: 'Z', attempts: 0, espera: false},
          ],
        });
        r.espera.soltar();
        await settle(30);
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: 'C',
          nube: 'C',
          cola: [],
          conflictos: [],
          droppedWrites: 0,
          lastError: null,
          aplicados: ['C'],
          lecturas: 0,
        });
        expect(ver(coll(r.uid).__cloud('otro-doc'))).toBe('Z');
        expect(sets(r.uid)).toEqual({ok: 1, vieja: 1, otra: 0});
      } finally {
        r.espera.restaurar();
        r.engine.stop();
      }
    },
  );

  it.each([
    [
      'CONTROL (regla LWW, C con el reloj de aqui): la lapida no va por detras de C',
      true,
      0,
    ],
    [
      'reglas VIVAS (C con el reloj +2 min): nada se niega, la lapida sube por detras de C',
      false,
      2 * MIN,
    ],
  ] as const)(
    'D2-H3, %s: la lapida SUBE, el corte R9-738 deja la copia sin aplicar, y aqui y en la nube queda borrado',
    async (_fila, lww, adelantoC) => {
      mockRuleLww = lww;
      const r = await borroConLaMarcaEnEspera({
        uid: `u-h3-sube-${lww}`,
        adelantoC,
      });
      try {
        expect(r.enEspera).toEqual({retenida: true, local: 'N', aplicados: 0});
        r.espera.soltar();
        await settle(30);
        // La entrega retenida (dos lecturas, sin aplicar: el corte) y el
        // eco de la lapida.
        expect(r.traza).toEqual(['leer', 'leer', 'leer']);
        await reintentar(r.engine, 2);
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: null,
          nube: 'LAPIDA(N)',
          cola: [],
          conflictos: [],
          droppedWrites: 0,
          lastError: null,
          aplicados: [],
          lecturas: 0,
        });
        expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      } finally {
        r.espera.restaurar();
        r.engine.stop();
      }
    },
  );
});

// -------------------------------------------------------------
// D2-B1 — CIERTO como conducta; no pierde nada en silencio.
//
// HUECO D2-B1. Una entrada negada por OTRA causa (aqui `mockDenyOther`: un
// tope, la coleccion, el token) sale de la cola sin intento, sin
// `lastError` y sin aviso cuando hay una copia del otro MAS NUEVA que ella:
// (a) «lo suyo» de un conflicto ya a la vista (el catch de `flush`), o
// (b) una copia que llega despues (`settleDenied`). Ninguna de las dos
// ramas distingue la causa: solo miran `explainsDenial`.
//   local: mi version («lo mio» del conflicto), o la copia nueva si entro
//     por LWW; nube: la copia del otro; cola: vacia; avisos: ninguno.
// Por que no es perdida: la entrada es mas vieja que la copia de la nube,
// asi que con la regla LWW se negaria igual, para siempre; el desenlace es
// el de «negada por vieja» (filas b de la 230). Y lo que queda no es
// silencio: el conflicto sigue a la vista y keepMine sube la FILA de ahora
// con reloj nuevo (si la otra causa sigue, ahi cuenta sus ocho intentos y
// da su aviso), o LWW tomo la copia nueva, que es lo que la opcion C ya
// hacia antes de la 230.
// (c) es la forma literal del informe: el conflicto ya esta a la vista y
// la edicion viene despues, por detras de «lo suyo» (eso pide el reloj del
// otro adelantado: es el H7 del informe, que aqui no se abre). La entrada
// sale igual, y el conflicto sigue mostrando la version VIEJA como «lo
// mio» (L) con la fila ya en W: keepMine sube W; keepTheirs la pisa.
// Filas de la 230 que fijan los casos de al lado: «1a» («lo suyo» MAS
// VIEJO que la negada: no sale), «1b», «1c», «2» y «4». La (b) YA la fija
// revB S6 (la misma secuencia, pensada como una negada-vieja en otro
// orden; afirma solo `cola: []` y `droppedWrites: 0`, con la regla LWW).
// La (a) y la (c) no las fija ninguna.
//
// Reglas vivas: la rama corre igual (no mira las reglas), pero hace falta
// un `permission-denied` con `code` en un `set()`, que las reglas vivas
// solo dan con el token caido. Lo que cambia frente a antes de la 230, en
// (a) y en (b) dentro de la ventana: la entrada se reintentaba y, pasada la
// causa, subia SOBRE la copia del otro; ahora sale y decide el conflicto.
// -------------------------------------------------------------

describe('S231 D2-B1 — una negada por OTRA causa, mas vieja que una copia del otro', () => {
  it.each([
    ['la regla LWW', 'keepMine', true],
    ['la regla LWW', 'keepTheirs', true],
    ['las reglas de hoy', 'keepMine', false],
    ['las reglas de hoy', 'keepTheirs', false],
  ] as const)(
    'HUECO D2-B1 (a), con %s: W en cola bajo un conflicto «mio=W / suyo=N» (N mas nueva) y negada por OTRA causa: sale en el acto, sin intento, sin `lastError`, sin lectura y sin aviso; el conflicto queda, y %s decide',
    async (_reglas, eleccion, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-b1a-${lww}-${eleccion}`);
      const errores = erroresDe(r.engine);
      r.engine.__setOnlineForTests(false);
      editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle();
      otro(r.uid, 'doc', copia('N', r.T + 70_000));
      await settle(30);
      // CONTROL: el conflicto a la vista, con W todavia en cola.
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        cola: [{id: 'doc', v: 'W', attempts: 0, espera: false}],
        conflictos: ['doc: mio=W suyo=N'],
        sets: [],
      });
      mockDenyOther = (_p, id) => id === 'doc';
      r.engine.__setOnlineForTests(true);
      await settle(30);
      const esperado = {
        local: 'W',
        nube: 'N',
        cola: [],
        conflictos: ['doc: mio=W suyo=N'],
        droppedWrites: 0,
        pendingWrites: 0,
        lastError: null,
        sets: ['doc@60:negada-otra'],
        lecturas: 0,
      };
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      expect(errores).toEqual([]);
      await reintentar(r.engine, 8);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      // El usuario decide. La otra causa sigue negando.
      await r.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      await reintentar(r.engine, 8);
      if (eleccion === 'keepMine') {
        // Lo elegido sube con reloj nuevo, y AHI la otra causa cuenta sus
        // ocho intentos y da su aviso (R9-33).
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: 'W',
          nube: 'N',
          cola: [],
          conflictos: [],
          droppedWrites: 1,
        });
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 9});
      } else {
        expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
          local: 'N',
          nube: 'N',
          cola: [],
          conflictos: [],
          droppedWrites: 0,
          lastError: null,
        });
        expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 1});
      }
      r.engine.stop();
    },
  );

  it.each([
    ['la regla LWW', 10, true],
    ['las reglas de hoy', 10, false],
    ['la regla LWW', 120, true],
    ['las reglas de hoy', 120, false],
  ] as const)(
    'HUECO D2-B1 (b), con %s: W negada por OTRA causa y marcada; llega N del otro, %s s mas nueva: `settleDenied` saca a W sin aviso (a 10 s queda el conflicto; a 120 s N entra por LWW)',
    async (_reglas, dN, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConC0(`u-b1b-${lww}-${dN}`);
      negarElPrimero('doc');
      editar(r.engine, r, 'doc', copia('W', r.T + 60_000));
      await settle(30);
      // CONTROL: negada por otra causa, con su intento y su espera.
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'W',
        nube: 'C0',
        cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
        sets: ['doc@60:negada-otra'],
      });
      otro(r.uid, 'doc', copia('N', r.T + 60_000 + dN * 1000));
      await settle(30);
      const esperado = {
        local: dN === 10 ? 'W' : 'N',
        nube: 'N',
        cola: [],
        conflictos: dN === 10 ? ['doc: mio=W suyo=N'] : [],
        droppedWrites: 0,
        pendingWrites: 0,
        lastError: null,
        sets: ['doc@60:negada-otra'],
        lecturas: 0,
      };
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      // Y no vuelve a subir: la otra causa ya paso (solo negaba el primero),
      // y aun asi W no llega a la nube.
      await reintentar(r.engine, 8);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      r.engine.stop();
    },
  );
  it.each([
    ['keepMine', 'W', {ok: 1, vieja: 0, otra: 1}],
    ['keepTheirs', 'R', {ok: 0, vieja: 0, otra: 1}],
  ] as const)(
    'HUECO D2-B1 (c), la forma del informe: el conflicto «mio=L / suyo=R» ya a la vista, DESPUES edito (W, por detras de R) y la nube la niega por OTRA causa: W sale sin aviso y el conflicto sigue mostrando L con la fila en W; %s deja %s aqui y en la nube',
    async (eleccion, queda, subidas) => {
      const uid = `u-b1c-${eleccion}`;
      const T = Date.now() - 5 * MIN;
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      f0.localStore.set(
        'doc',
        copia('L', T + 50_000) as unknown as SyncEntity<TestEntity>,
      );
      const tel = await telefono(uid, T, f0);
      otro(uid, 'doc', copia('R', T + 60_000));
      await settle(30);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'L',
        cola: [],
        conflictos: ['doc: mio=L suyo=R'],
      });
      const errores = erroresDe(tel.engine);
      negarElPrimero('doc');
      editar(tel.engine, tel, 'doc', copia('W', T + 55_000));
      await settle(30);
      const esperado = {
        local: 'W',
        nube: 'R',
        cola: [],
        conflictos: ['doc: mio=L suyo=R'],
        droppedWrites: 0,
        pendingWrites: 0,
        lastError: null,
        sets: ['doc@55:negada-otra'],
        lecturas: 0,
      };
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
      expect(errores).toEqual([]);
      await reintentar(tel.engine, 2);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject(esperado);
      await tel.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      await reintentar(tel.engine, 2);
      // keepMine sube la fila de AHORA (W), no la que el conflicto mostraba.
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: queda,
        nube: queda,
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(sets(uid)).toEqual(subidas);
      tel.engine.stop();
    },
  );
  // R9-943 (S233) — la forma de (c) que un servicio puede armar. El sello a
  // mano de (c) (W en T + 55 s, por detras de R en T + 60 s, los dos en el
  // pasado) no lo da ningun servicio, ni antes de la 233: sobre relojes
  // sanos el sello es «ahora». W queda por detras de «lo suyo» solo con
  // «lo suyo» adelantado (R2 + 10 min, la forma de D2-H7), y ahi la edicion
  // se sella sobre lo que el motor conoce (`nextUserStamp`): FUT + 1. La
  // negada por OTRA causa ya no sale sin aviso: queda en la cola con su
  // intento, sube al reintentar, y la persona decide el conflicto.
  it.each([
    ['keepMine', 'W'],
    ['keepTheirs', 'R2'],
  ] as const)(
    'D2-B1 (c) con «lo suyo» adelantado (R2 + 10 min), W sellada por el servicio (R9-943: FUT + 1) y negada por OTRA causa: no sale; reintenta, sube, y %s deja %s aqui y en la nube con FUT + 2',
    async (eleccion, queda) => {
      const uid = `u-b1c-h7-${eleccion}`;
      const T = Date.now() - 5 * MIN;
      const FUT = Date.now() + 10 * MIN;
      const f0 = makeAdapter({getMaterialFields: () => ['value']});
      f0.localStore.set(
        'doc',
        copia('L', T + 50_000) as unknown as SyncEntity<TestEntity>,
      );
      const tel = await telefono(uid, T, f0);
      otro(uid, 'doc', copia('R', T + 60_000));
      await settle(30);
      otro(uid, 'doc', copia('R2', FUT));
      await settle(30);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'L',
        cola: [],
        conflictos: ['doc: mio=L suyo=R2'],
      });
      negarElPrimero('doc');
      setSyncEngine(tel.engine);
      const w = nextUserStamp('test', 'doc', T + 50_000);
      setSyncEngine(null);
      expect(w).toBe(FUT + 1);
      editar(tel.engine, tel, 'doc', copia('W', w));
      await settle(30);
      // Negada por la otra causa y NO explicada (W va por delante de R2):
      // espera en la cola con su intento.
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'W',
        nube: 'R2',
        cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
        conflictos: ['doc: mio=L suyo=R2'],
        droppedWrites: 0,
      });
      await reintentar(tel.engine, 2);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: 'W',
        nube: 'W',
        cola: [],
        conflictos: ['doc: mio=L suyo=R2'],
        droppedWrites: 0,
        lastError: null,
      });
      await tel.engine.resolveConflict('test__doc', eleccion);
      await settle(30);
      await reintentar(tel.engine, 2);
      expect(foto(tel.engine, tel, uid, 'doc', T)).toMatchObject({
        local: queda,
        nube: queda,
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect((coll(uid).__cloud('doc') as {updatedAt: number}).updatedAt).toBe(
        FUT + 2,
      );
      tel.engine.stop();
    },
  );
});

// -------------------------------------------------------------
// D2-B3 — FALSO.
//
// El informe: «`flushAgain` relanza un flush que puede gastar un intento
// mas en una entrada cuyo ultimo error no fue de permisos [...] sin esperar
// el backoff». No pasa: el flush que `flushAgain` (o `askFlush`) relanza
// arma su lote con `isDue`, como cualquier otro, y `flushableCount` cuenta
// igual. Una entrada que acaba de fallar tiene `lastAttemptAt` = ahora y
// 30 s de espera (`retryDelayMs(1)`): no entra. Medido en las tres formas
// en que el pedido puede cruzarse con el fallo de red de la de al lado: la
// lectura de la negada que vuelve (Sa), la explicacion que llega con el
// push de la otra en vuelo (Sb), y una negacion explicada mas tarde, con la
// otra ya en su espera (Sb, segundo tramo). En las tres, B lleva UN
// `set()`. Lo que si cambia la 230 (y esta bien): tras una negacion
// explicada, la entrada de al lado con 0 intentos sube sin esperar otro
// flush (filas «j» y «10e» de la 230; revB S3).
//
// Reglas vivas: tampoco (y sin negacion `flushAgain` nunca se pide).
// -------------------------------------------------------------

/** El error de un `set()` que no llega (sin red para el SDK). */
const noDisponible = (): Error => {
  const err = new Error('[firestore/unavailable] The service is unavailable.');
  (err as Error & {code?: string}).code = 'firestore/unavailable';
  return err;
};

/** Los `set()` de `id` que llegaron a pedirse al SDK. */
const subidasDe = (uid: string, id: string): number =>
  mockSetAttempts.filter(a => a.path === PATH(uid) && a.id === id).length;

/** Los intentos y la espera de la entrada de `id`; null si no esta. */
const entrada = (engine: SyncEngine, id: string) => {
  const q = engine.__getQueueForTests().find(e => e.id === id);
  return q
    ? {attempts: q.attempts, espera: q.lastAttemptAt !== undefined}
    : null;
};

const pideOtroFlush = (engine: SyncEngine): boolean =>
  (engine as unknown as {flushAgain: boolean}).flushAgain;

describe('S231 D2-B3 — el flush que `flushAgain` relanza y la espera de la entrada de al lado', () => {
  it('D2-B3 (Sa) FALSO: D negada con su lectura en camino y B que falla por red en la MISMA pasada; la lectura vuelve, explica a D y pide un flush: B no sube otra vez (un solo `set()`, un intento, su espera intacta)', async () => {
    const r = await wYNBajoElPiso('u-b3a');
    // B se encola sin red, para entrar en la misma pasada que la lectura.
    r.engine.__setOnlineForTests(false);
    editar(r.engine, r, 'b-doc', copia('B', r.T + 61_000));
    await settle();
    mockSetGate = (_p, id) =>
      id === 'b-doc' ? Promise.reject(noDisponible()) : undefined;
    const lectura = lecturaEnCamino('doc');
    // El reloj, fijo una hora adelante todo el tramo: la espera de D ya
    // paso, y la de B (30 s desde su fallo) no pasa nunca.
    await conElReloj(HOUR, async () => {
      r.engine.__setOnlineForTests(true);
      await settle(30);
      // La pasada: D pide su lectura y sigue; el `set()` de B sale detras
      // de la lectura (un solo ejecutor, R9-177).
      expect({
        lecturas: coll(r.uid).doc('doc').get.mock.calls.length,
        d: entrada(r.engine, 'doc'),
        b: entrada(r.engine, 'b-doc'),
        subidasB: subidasDe(r.uid, 'b-doc'),
      }).toEqual({
        lecturas: 1,
        d: {attempts: 1, espera: true},
        b: {attempts: 0, espera: false},
        subidasB: 0,
      });
      lectura.abrir();
      await settle(30);
      await r.engine.__flushForTests();
      await settle(30);
    });
    expect({
      d: entrada(r.engine, 'doc'),
      local: ver(r.localStore.get('doc')),
      b: entrada(r.engine, 'b-doc'),
      subidasB: subidasDe(r.uid, 'b-doc'),
      subidasD: subidasDe(r.uid, 'doc'),
      pide: pideOtroFlush(r.engine),
    }).toEqual({
      d: null,
      local: 'N',
      b: {attempts: 1, espera: true},
      subidasB: 1,
      subidasD: 1,
      pide: false,
    });
    r.engine.stop();
  });

  it('D2-B3 (Sb) FALSO: la explicacion de D llega con el push de B en vuelo (`flushAgain` queda pedido) y B falla por red: la cola del flush no la vuelve a subir; ni despues, cuando otra negacion se explica con B en su espera; pasada la espera, B se reintenta', async () => {
    const r = await wYNBajoElPiso('u-b3b');
    let fallar!: (e: Error) => void;
    const enVueloB = new Promise<void>((_res, rej) => (fallar = rej));
    enVueloB.catch(() => undefined);
    let puertaDoc: Promise<void> | undefined;
    mockSetGate = (_p, id) =>
      id === 'b-doc' ? enVueloB : id === 'doc' ? puertaDoc : undefined;
    editar(r.engine, r, 'b-doc', copia('B', r.T + 61_000));
    await settle();
    expect({
      d: entrada(r.engine, 'doc'),
      b: entrada(r.engine, 'b-doc'),
      subidasB: subidasDe(r.uid, 'b-doc'),
      pide: pideOtroFlush(r.engine),
    }).toEqual({
      d: {attempts: 1, espera: true},
      b: {attempts: 0, espera: false},
      subidasB: 1,
      pide: false,
    });
    // La explicacion de D: una copia del otro sobre el piso, mas nueva.
    otro(r.uid, 'doc', copia('N2', r.T + 30_000));
    await settle(30);
    expect({
      d: entrada(r.engine, 'doc'),
      local: ver(r.localStore.get('doc')),
      pide: pideOtroFlush(r.engine),
    }).toEqual({d: null, local: 'N2', pide: true});
    // B falla por red, con el pedido de otro flush pendiente.
    fallar(noDisponible());
    await settle(30);
    expect({
      b: entrada(r.engine, 'b-doc'),
      subidasB: subidasDe(r.uid, 'b-doc'),
      pide: pideOtroFlush(r.engine),
    }).toEqual({b: {attempts: 1, espera: true}, subidasB: 1, pide: false});

    // Segundo tramo: con B en su espera, otra negacion de `doc` (W3, en
    // vuelo cuando el otro escribe N3) se explica con su take-back y pide
    // un flush.
    let soltarDoc!: () => void;
    puertaDoc = new Promise<void>(res => (soltarDoc = res));
    editar(r.engine, r, 'doc', copia('W3', r.T + 35_000));
    await settle();
    puertaDoc = undefined;
    otro(r.uid, 'doc', copia('N3', r.T + 5 * MIN));
    await settle();
    soltarDoc();
    await settle(30);
    expect({
      d: entrada(r.engine, 'doc'),
      local: ver(r.localStore.get('doc')),
      subidasD: subidasDe(r.uid, 'doc'),
      b: entrada(r.engine, 'b-doc'),
      subidasB: subidasDe(r.uid, 'b-doc'),
    }).toEqual({
      d: null,
      local: 'N3',
      subidasD: 2,
      b: {attempts: 1, espera: true},
      subidasB: 1,
    });
    // Pasada su espera, B se reintenta como siempre (y vuelve a fallar).
    await reintentar(r.engine, 1);
    expect({
      b: entrada(r.engine, 'b-doc'),
      subidasB: subidasDe(r.uid, 'b-doc'),
    }).toEqual({b: {attempts: 2, espera: true}, subidasB: 2});
    r.engine.stop();
  });
});

// -------------------------------------------------------------
// D2-B2 — CIERTO (el rechazo queda sin manejar); sin efecto en los datos.
// ARREGLADO en la 233 (`R9-944`).
//
// HUECO D2-B2. En `readDenied`, `firestoreFn().collection(...)` esta antes
// del `try`. Si `firestoreFn()` lanza, la promesa de `readDenied` se
// rechaza; `flush` la suelta con `void ....finally(...)`, sin `catch`: la
// promesa que devuelve `.finally()` se rechaza y nadie la maneja.
//   local, nube: sin cambio; cola: la entrada sigue, y el `finally` SI
//   corre (deja de «leer» y pide un flush: se reintenta en el acto, se
//   niega otra vez y cuenta su intento); avisos: ninguno propio, ni el
//   `warn` de «could not read». La lectura queda GASTADA sin haberse hecho
//   (`read` se marca antes): esa entrada sigue por R9-33 (ocho negadas y el
//   aviso) aunque la nube tenga la copia que la explicaba.
// En jest el rechazo suelto tumba la fila: MEDIDO en la 231 con esta misma
// fila sin el manejador que le pone el espia («No Firebase App», cargado a
// la fila en curso con todas sus afirmaciones ya pasadas). No queda como
// fila: `it.failing` no sirve (el rechazo llega despues de que jest decide
// que la fila «paso»). En el aparato, Hermes solo lo anota.
// Ninguna fila de la 230 lo fija; la mas cercana, «la lectura FALLA», va
// por el `get()` que rechaza, que SI tiene `catch`.
//
// Reglas vivas: en teoria si (hace falta una negacion con `code`, de la
// causa que sea, para llegar a `readDenied`). RAZONADO, no medido: no se
// ve como se arma en el aparato, porque `firestoreFn()` es la misma
// llamada que `pushOne` hizo con exito para ese mismo `set()` al menos
// 30 s antes. Aqui lo arma el mock, lanzando UNA vez.
//
// S233 — el arreglo: `firestoreFn().collection(...)` dentro del `try`. Un
// throw ahi es una lectura que fallo: el `warn` de «could not read», la
// promesa se cumple, y la lectura queda GASTADA como con un `get()` que
// falla (fila CONTROL de D2-H1): la entrada sigue por R9-33. Devolverla
// (`read = false`) haria que el flush que pide el `finally` la encontrara
// otra vez sin intento ni espera, y volviera a `readDenied` en el acto
// mientras `firestoreFn()` siga lanzando. La fila HUECO, dada vuelta; el
// espia se queda: sin el arreglo, la fila cae por `rechazos`.
// -------------------------------------------------------------

type Lector = (this: SyncEngine, ...args: unknown[]) => Promise<void>;

describe('S231 D2-B2 — `readDenied` cuando `firestoreFn()` lanza', () => {
  it('ARREGLADO R9-944 (D2-B2): si `firestoreFn()` lanza, la promesa que `flush` suelta se CUMPLE; ningun `get()`, el `warn` de «could not read»; el `finally` corre y la entrada se reintenta, con la lectura gastada como la de un `get()` fallido: sigue por R9-33 hasta el aviso', async () => {
    const r = await wYNBajoElPiso('u-b2');
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      cola: [{id: 'doc', v: 'W', attempts: 1, espera: true}],
      lecturas: 0,
    });
    // Se observa la promesa que devuelve `.finally()`, que es la que `flush`
    // suelta: aqui se le pone el unico manejador que tiene (sin el arreglo,
    // y sin el, jest tumba la fila: ver arriba).
    const proto = SyncEngine.prototype as unknown as {readDenied: Lector};
    const real = proto.readDenied;
    const rechazos: string[] = [];
    let sueltas = 0;
    const espia = jest.spyOn(proto, 'readDenied').mockImplementation(function (
      this: SyncEngine,
      ...args: unknown[]
    ) {
      const p = real.apply(this, args);
      const alFinal = p.finally.bind(p);
      p.finally = (fn?: (() => void) | null) => {
        const suelta = alFinal(fn);
        sueltas += 1;
        suelta.catch((e: unknown) => rechazos.push(String(e)));
        return suelta;
      };
      return p;
    });
    try {
      // Desde aqui, ni `coll()` ni `foto()` hasta que el motor la gaste:
      // las dos llaman a `mockFirestoreFn()`.
      mockFirestoreFn.mockImplementationOnce(() => {
        throw new Error('No Firebase App');
      });
      await reintentar(r.engine, 1);
      await settle(30);
    } finally {
      espia.mockRestore();
    }
    expect({sueltas, rechazos}).toEqual({sueltas: 1, rechazos: []});
    expect(
      loggerWarnSpy.mock.calls
        .filter(c =>
          String(c[0]).includes('could not read the doc of a denied write'),
        )
        .map(c => (c[1] as {error?: string}).error),
    ).toEqual(['No Firebase App']);
    // El `finally` corrio: la entrada volvio a subir en el acto (negada).
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [{id: 'doc', v: 'W', attempts: 2, espera: true}],
      droppedWrites: 0,
      sets: ['doc@-1200:negada-vieja', 'doc@-1200:negada-vieja'],
      lecturas: 0,
    });
    // La lectura quedo gastada (como la de un `get()` que falla): ya no se
    // pide, y N (que explicaba la negacion) no llega nunca.
    await reintentar(r.engine, 6);
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'W',
      nube: 'N',
      cola: [],
      droppedWrites: 1,
      lecturas: 0,
    });
    expect(sets(r.uid)).toEqual({ok: 0, vieja: 8, otra: 0});
    r.engine.stop();
  });
});
