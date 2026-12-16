/**
 * S231 (carril P2) — SONDAS de cuatro hallazgos del informe D2 (la segunda
 * lectura de R9-126, hecha SOLO por lectura): H4, H5, H6 y H7. Cada fila
 * CORRE la secuencia exacta del informe contra `6d0359b5` y FIJA lo medido.
 * Nada de esto arregla el motor: una fila «HUECO D2-Hn» esta verde con la
 * conducta de hoy, y su comentario dice que queda en local, en la nube, en la
 * cola y en los avisos. Cuando el motor se arregle, esas filas caen y se
 * reescriben con lo que deberia pasar.
 *
 * Dos preguntas por hallazgo:
 *  - ¿muerde con las reglas VIVAS (sin negaciones: `mockRuleLww = false`), o
 *    solo con las del borrador (`firestore.rules.draft`, LWW en el servidor)?
 *    Con las vivas lo que cuenta es la divergencia entre aparatos: las filas
 *    «el OTRO aparato» corren el motor como ese aparato y le entregan lo que
 *    este dejo en la nube;
 *  - ¿lo TRAE el sello de la 230 (`nextUpdatedAt`) o ya estaba con
 *    `Date.now()` a secas? Las filas CONTROL entregan los relojes de antes.
 *
 * El arnes (hasta la raya «S231») es el de `s230-r9-126-negacion.test.ts`
 * (lineas 23-947), sin cambios salvo los ayudantes que aqui no se usan y los
 * `import` de lo real que las sondas de H5 y H6 corren (`HighlightService`,
 * `BibleDatabase`, `pushNotesFold`, sobre sql.js y node:sqlite). Los
 * `jest.mock` piden sus variables `mock*` en el mismo archivo: por eso es
 * una copia, como en `s230-r9-126-revB-sondas.test.ts`.
 *
 * B4 (la carrera lectura-escritura de `updateFavorite` / `setHighlightColor`)
 * no tiene fila: se contesto por lectura (informe del carril).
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
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';
import initSqlJs, {SqlJsDatabase, SqlJsStaticApi} from 'sql.js/dist/sql-asm.js';
import {DatabaseSync} from 'node:sqlite';
import {BibleDatabase} from '../src/lib/database';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {HighlightColor, type Highlight} from '../src/lib/highlights';
import {buildHighlightRemotePayload} from '../src/lib/sync/adapters/highlights';
import {pushNotesFold} from '../src/lib/sync/adapters/notes';
import {setSyncEngine} from '../src/lib/sync/instance';
import {nextUserStamp} from '../src/lib/sync/userStamp';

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
// S231 (carril P2) — las sondas. Cada fila MIDE y fija lo medido.
// `S231_VER=1` imprime la foto de cada fila.
// =============================================================

const reloj = (d: unknown): number | null => {
  const v = (d as Data | undefined | null)?.updatedAt;
  return typeof v === 'number' ? v : null;
};

const out = (titulo: string, o: unknown): void => {
  if (process.env.S231_VER !== '1') return;
  process.stdout.write(`\n[s231] ${titulo}\n${JSON.stringify(o, null, 1)}\n`);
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

/** Un telefono (reloj en hora) con la copia `Nfut` del otro aparato, que
 *  lleva el reloj 10 min por delante, aplicada en esta sesion. */
async function telefonoConNfut(uid: string) {
  const T = Date.now();
  const tel = await telefono(uid, T - 5 * MIN);
  const FUT = T + 10 * MIN;
  otro(uid, 'doc', copia('Nfut', FUT));
  await settle(30);
  expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
  return {...tel, T, FUT, uid};
}

/** Otro proceso de la app sobre la misma tienda y el mismo disco. */
async function reiniciar(r: {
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

/** Lo que espera en la cola, con los relojes enteros. */
const enCola = (engine: SyncEngine) =>
  engine.__getQueueForTests().map(q => ({
    id: q.id,
    borrada: (q.data as Data).deleted === true,
    t: reloj(q.data),
    over: q.over,
  }));

// -------------------------------------------------------------
// D2-H4 — el cierre entre `intend` y la cola
// -------------------------------------------------------------

/** De donde sale la fila +10 min que la persona borra:
 *  - `marca`: la copia del otro aparato, aplicada en la sesion que muere (el
 *    motor guarda su marca, `theirsApplied`, en disco);
 *  - `sin-marca`: la misma copia, pero la fila ya estaba de un proceso
 *    anterior y el motor no tiene marca del doc (la siembra de la negacion,
 *    «la fila local con el reloj +10 min de un proceso anterior»);
 *  - `propia`: MI edicion sobre esa copia, con el sello de la 230 (FUT + 1),
 *    ya subida, en un proceso anterior;
 *  - `propia-antes`: lo mismo con el sello de ANTES de la 230 (`Date.now()`). */
type Fila = 'marca' | 'sin-marca' | 'propia' | 'propia-antes';

/** El llamador anuncia el borrado (`intend`), borra la fila (si
 *  `filaBorrada`) y el proceso MUERE antes de `queueDelete`: en disco queda
 *  la intencion y ninguna entrada. */
async function cierreTrasIntend(uid: string, fila: Fila, filaBorrada = true) {
  const T = Date.now();
  const FUT = T + 10 * MIN;
  let tel: Awaited<ReturnType<typeof telefono>>;
  let relojFila = FUT;
  if (fila === 'sin-marca') {
    otro(uid, 'doc', copia('Nfut', FUT));
    const f = makeAdapter({getMaterialFields: () => ['value']});
    f.localStore.set(
      'doc',
      copia('Nfut', FUT) as unknown as SyncEntity<TestEntity>,
    );
    tel = await telefono(uid, T - 5 * MIN, f);
    expect(tel.remoteUpsertCalls).toEqual([]);
  } else {
    tel = await telefono(uid, T - 5 * MIN);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
    if (fila === 'propia' || fila === 'propia-antes') {
      // `propia-antes`: 1 ms antes de ahora, para que el anuncio (`at`) quede
      // ESTRICTAMENTE por encima (con el mismo ms, R9-939 sella `at + 1`).
      relojFila = fila === 'propia' ? nextUpdatedAt(FUT) : Date.now() - 1;
      editar(tel.engine, tel, 'doc', copia('E mio', relojFila));
      await settle(30);
      expect(reloj(coll(uid).__cloud('doc'))).toBe(relojFila);
      tel = {...tel, engine: await reiniciar({...tel, uid})};
    }
  }
  if (fila === 'propia') expect(relojFila).toBe(FUT + 1);
  await tel.engine.intend('test', 'doc', true);
  if (filaBorrada) tel.localStore.delete('doc');
  // El proceso muere aqui: nadie llama a `queueDelete`.
  expect(tel.engine.__getQueueForTests()).toEqual([]);
  tel.engine.stop();
  await settle();
  const disco = await intencionesEnDisco();
  // CONTROL de la premisa: la intencion guarda el reloj de la fila
  // (`before`) y la hora del anuncio (`at`), por DEBAJO de aquel (salvo en
  // `propia-antes`, donde la fila lleva un reloj de «ahora»).
  expect(disco).toEqual([
    {
      uid,
      collection: 'test',
      id: 'doc',
      deleted: true,
      before: relojFila,
      at: expect.any(Number),
      // R9-939 (S233): la fila que leyo el anuncio del borrado, en disco.
      deleteSeen: relojFila,
    },
  ]);
  const at = disco[0].at as number;
  expect(at).toBeGreaterThanOrEqual(T);
  expect(at).toBeLessThan(FUT);
  if (fila !== 'propia-antes') expect(at).toBeLessThan(relojFila);
  return {...tel, T, FUT, uid, at, relojFila};
}

// D2-H4 — CIERTO en su premisa (S231): la lapida que `settleIntents`
// reconstruia llevaba `intent.at` (la hora del anuncio) y no el reloj de la
// fila que borra, asi que quedaba por DEBAJO de esa fila cuando llevaba el
// reloj adelantado.
// ¿Lo traia la 230? (a) y (b), NO: la fila adelantada es la copia del OTRO, y
// antes de la 230 el camino sin cierre (`queueDelete`) sellaba igual, con
// `Date.now()`. (c), SI en su forma: la fila adelantada es MIA, y lleva
// FUT + 1 porque la sello la 230 (el CONTROL de (c), con el sello de antes).
// NO es 9b / 9c de la negacion (alla el proceso esta vivo y sella
// `queueDelete`), ni la fila «con un reinicio en el medio» (alla la lapida ya
// estaba en la cola en disco). Con relojes sanos la conducta ya esta fijada:
// `s207-r9-205-intencion-motor`, «borrado: la lapida sube al reiniciar»
// (`lastPushClock === intent.at`).
// R9-939 (S233), ARREGLADO: `settleIntents` sella la lapida con
// `nextUpdatedAt(intent.before, intent.at)` (`before`: el reloj de la fila
// cuando se anuncio el borrado, o el de una copia aplicada despues; si el
// borrado se unio a una intencion que esperaba, el de la fila de antes de la
// primera escritura: ahi la lapida puede empatar con mi edicion, sin medir
// en una fila). Las tres filas fijan la conducta nueva: la lapida va un paso por delante de la fila
// que borra, sube con las dos reglas, y el doc no vuelve. Con relojes sanos
// (`before < at`) sigue dando `intent.at` (CONTROL de (c)).
describe('D2-H4 — el proceso muere entre `intend` y la cola, con la fila +10 min', () => {
  // R9-939 (a). La fila es la copia del otro, aplicada en la sesion que
  // muere: la lapida sale con `over` = esa copia y el reloj FUT + 1. Sube con
  // las dos reglas (antes: con las de hoy, el reloj de ahora, que el otro
  // aparato ignoraba; con LWW, ocho negaciones, el aviso y el doc de vuelta).
  it.each(REGLAS)(
    'R9-939 (a): la fila es la copia del otro (con marca): la lapida reconstruida lleva FUT + 1 y sube — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await cierreTrasIntend(`u-h4-marca-${lww}`, 'marca');
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      const g = enVuelo('doc');
      await p2.start(r.uid);
      await settle(30);
      expect(enCola(p2)).toEqual([
        {id: 'doc', borrada: true, t: r.FUT + 1, over: r.FUT},
      ]);
      g.soltar();
      await settle(30);
      out(`R9-939 (a) ${lww}`, foto(p2, r, r.uid, 'doc', r.T));
      expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      expect(await intencionesEnDisco()).toEqual([]);
      p2.stop();
    },
  );

  // R9-939 (b). La fila ya estaba y el motor no tiene marca del doc: la
  // lapida sale SIN `over`, con FUT + 1. Antes llevaba el reloj de ahora, y
  // la primera entrega del oyente (la copia +10 min, mas nueva que ella) la
  // sacaba de la cola y reponia la fila antes de que subiera: el borrado se
  // deshacia solo, sin aviso, con las dos reglas (en el orden de este arnes).
  // Ahora esa copia es la que la lapida borra (mas vieja que ella).
  it.each(REGLAS)(
    'R9-939 (b): la fila ya estaba (sin marca): la lapida reconstruida lleva FUT + 1, la copia que entrega el oyente no la deshace, y sube — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await cierreTrasIntend(`u-h4-sin-${lww}`, 'sin-marca');
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      await p2.start(r.uid);
      expect(enCola(p2)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 1}]);
      await settle(30);
      out(`R9-939 (b) ${lww}`, foto(p2, r, r.uid, 'doc', r.T));
      expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      expect(await intencionesEnDisco()).toEqual([]);
      p2.stop();
    },
  );

  // R9-939 (c). La fila es MI edicion sobre la copia adelantada, con el
  // sello de la 230 (FUT + 1), ya subida: la lapida sale sin `over`, con
  // FUT + 2, y sube con las dos reglas. Antes llevaba el reloj de ahora: con
  // las de hoy quedaba por debajo de mi edicion (todo aparato que la aplico
  // la conservaba); con LWW, negada contra mi propia copia, el aviso, y el
  // doc de vuelta.
  it.each(REGLAS)(
    'R9-939 (c): la fila es mi edicion con el sello FUT + 1: la lapida reconstruida lleva FUT + 2 y sube — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await cierreTrasIntend(`u-h4-propia-${lww}`, 'propia');
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      const g = enVuelo('doc');
      await p2.start(r.uid);
      await settle(30);
      expect(enCola(p2)).toEqual([{id: 'doc', borrada: true, t: r.FUT + 2}]);
      g.soltar();
      await settle(30);
      out(`R9-939 (c) ${lww}`, foto(p2, r, r.uid, 'doc', r.T));
      expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(E mio)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
      // Un `ok` es el de mi edicion, en el proceso anterior.
      expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
      p2.stop();
    },
  );

  // CONTROL de (c): con el sello de antes de la 230 mi edicion llevaba el
  // reloj de ahora, la intencion (`at`) quedaba por encima, y la lapida
  // reconstruida subia bien. (Aquella edicion la ignoraba el aparato
  // adelantado: el hueco viejo de R9-126, pieza 2, que la 230 cerro.) Con
  // R9-939 (S233) sigue igual: con relojes sanos la lapida lleva `intent.at`.
  it('CONTROL de (c), el sello de antes (`Date.now()`) en mi edicion, reglas de hoy: la lapida reconstruida queda por ENCIMA de la fila y de la nube, y sube', async () => {
    mockRuleLww = false;
    const r = await cierreTrasIntend('u-h4-propia-antes', 'propia-antes');
    expect(r.at).toBeGreaterThan(r.relojFila);
    const p2 = new SyncEngine();
    p2.register(r.adapter);
    await p2.start(r.uid);
    await settle(30);
    expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(E mio)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.at);
    p2.stop();
  });

  // R9-939 (S233, ronda 2): la copia +10 min llega DESPUES del anuncio
  // del borrado y antes de borrar la fila (la intencion la toma: `rebase`,
  // `before` = FUT), y el proceso muere. La lapida reconstruida se sella
  // sobre la fila que leyo el anuncio del borrado (`deleteSeen`, C0), no
  // sobre esa copia: sale con `intent.at` y `over` = FUT, como en el camino
  // vivo (`queueDelete` no sella sobre una copia aplicada despues del
  // anuncio: revB S9, «foto antes del intend»). Con las reglas de hoy sube
  // con un reloj por debajo de la copia; con LWW se niega ocho veces, aviso,
  // y el doc vuelve. A PROPOSITO (decision del principal, S233): el arranque
  // da el mismo sello que el camino vivo. En la ronda 1 iba por delante de
  // la copia (FUT + 1) y el borrado ganaba.
  it.each(REGLAS)(
    'R9-939, la copia +10 min llega DESPUES del anuncio y antes de borrar la fila: la lapida reconstruida NO va por delante de ella (lleva la hora del anuncio, como el camino vivo, revB S9) — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const uid = `u-h4-despues-${lww}`;
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const tel = await telefono(uid, T - 5 * MIN);
      otro(uid, 'doc', copia('C0', T - MIN));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('C0');
      await tel.engine.intend('test', 'doc', true);
      otro(uid, 'doc', copia('Nfut', FUT));
      await settle(30);
      expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
      tel.localStore.delete('doc');
      // El proceso muere aqui: nadie llama a `queueDelete`.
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
          deleteSeen: T - MIN,
        },
      ]);
      const at = (await intencionesEnDisco())[0].at as number;
      const p2 = new SyncEngine();
      p2.register(tel.adapter);
      const g = enVuelo('doc');
      await p2.start(uid);
      await settle(30);
      expect(enCola(p2)).toEqual([
        {id: 'doc', borrada: true, t: at, over: FUT},
      ]);
      g.soltar();
      await settle(30);
      if (!lww) {
        expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
          local: null,
          nube: 'LAPIDA(Nfut)',
          cola: [],
          droppedWrites: 0,
          lastError: null,
        });
        expect(reloj(coll(uid).__cloud('doc'))).toBe(at);
        expect(sets(uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      } else {
        await reintentar(p2, 8);
        expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
          local: 'Nfut',
          nube: 'Nfut',
          cola: [],
          droppedWrites: 1,
        });
        expect(sets(uid)).toEqual({ok: 0, vieja: 8, otra: 0});
      }
      p2.stop();
    },
  );

  it('CONTROL: murio ANTES de borrar la fila: no se reconstruye nada, y la intencion se va', async () => {
    const r = await cierreTrasIntend('u-h4-fila', 'marca', false);
    const p2 = new SyncEngine();
    p2.register(r.adapter);
    await p2.start(r.uid);
    expect(enCola(p2)).toEqual([]);
    await settle(30);
    expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
      local: 'Nfut',
      nube: 'Nfut',
      cola: [],
      sets: [],
    });
    expect(await intencionesEnDisco()).toEqual([]);
    p2.stop();
  });
});

// -------------------------------------------------------------
// El OTRO aparato (para «¿muerde con las reglas vivas?»)
// -------------------------------------------------------------

const ahoraReal = Date.now.bind(Date);

type Relojes = {T: number; FUT: number};

/** El motor como el OTRO aparato: su reloj va `skew` ms por delante del de
 *  verdad, su cursor esta en su «ahora» (el piso del oyente: 5 min menos) y
 *  escribio `Nfut` con su reloj (`FUT`); la nube lo tomo. Despues recibe,
 *  una por una, las `entregas` que ESTE aparato dejo en la nube (`T` es la
 *  hora de verdad). Devuelve lo que tiene tras cada una, y tras reiniciar.
 *  `conConflicto` (S233): un conflicto tras una entrega no corta la fila;
 *  se devuelven los que quedan a la vista, tras cada una y tras reiniciar. */
async function elOtroAparato(
  uid: string,
  skew: number,
  entregas: (t: Relojes) => Data[],
  conConflicto = false,
) {
  const spy = jest
    .spyOn(Date, 'now')
    .mockImplementation(() => ahoraReal() + skew);
  try {
    const FUT = Date.now();
    const T = FUT - skew;
    const tel = await telefono(uid, FUT);
    editar(tel.engine, tel, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(coll(uid).__cloud('doc'))).toBe('Nfut');
    expect(tel.engine.__getQueueForTests()).toEqual([]);
    const locales: Array<string | null> = [];
    const conflictos: string[][] = [];
    const pasos: unknown[] = [];
    for (const d of entregas({T, FUT})) {
      otro(uid, 'doc', d);
      await settle(30);
      const f = foto(tel.engine, tel, uid, 'doc', T);
      expect(f.cola).toEqual([]);
      if (!conConflicto) expect(f.conflictos).toEqual([]);
      conflictos.push(f.conflictos);
      locales.push(f.local);
      pasos.push({
        llega: ver(d),
        local: f.local,
        entregas: f.entregas,
        lecturas: f.lecturas,
      });
    }
    const otra = await reiniciar({...tel, uid});
    const fin = foto(otra, tel, uid, 'doc', T);
    otra.stop();
    out(`el otro aparato ${uid}`, {pasos, trasReiniciar: fin.local});
    return {
      locales,
      conflictos,
      trasReiniciar: fin.local,
      conflictosTrasReiniciar: fin.conflictos,
      nube: fin.nube,
    };
  } finally {
    spy.mockRestore();
  }
}

// Con las reglas de hoy nada se niega: lo que cuenta es si el otro aparato
// (el del reloj adelantado, que tiene su copia `Nfut` en FUT) toma o ignora
// lo que este dejo en la nube. `Date.now()` de ESE motor va adelantado.
describe('el OTRO aparato (reloj adelantado) recibe lo que este dejo en la nube con las reglas de hoy', () => {
  const SKEWS = [
    ['2 min (dentro del margen del cursor)', 2 * MIN],
    [
      '10 min (fuera del margen: la copia vieja llega como `removed` y se lee)',
      10 * MIN,
    ],
  ] as const;

  // D2-H5, reglas de hoy, con el otro aparato ESCUCHANDO: FALSO («el otro
  // dispositivo lo ignora» dice el informe). Toma mi lapida (FUT + 1 > FUT),
  // se queda sin fila, y sin fila toma la re-creacion aunque su reloj sea
  // menor que el de la lapida: los dos aparatos terminan iguales. Esto lo
  // ARREGLA el sello de la 230 (el CONTROL de abajo).
  it.each(SKEWS)(
    'D2-H5 con los sellos de la 230 (lapida FUT + 1, re-creacion con el reloj de ahora): las toma las dos y CONVERGE — adelanto de %s',
    async (_s, skew) => {
      mockRuleLww = false;
      const r = await elOtroAparato(`u-otro-230-${skew}`, skew, t => [
        lapida('Nfut', t.FUT + 1),
        copia('otra vez', t.T + 1000),
      ]);
      expect(r.locales).toEqual([null, 'otra vez']);
      expect(r).toMatchObject({trasReiniciar: 'otra vez', nube: 'otra vez'});
    },
  );

  // Antes de la 230 la lapida llevaba el reloj de ahora: el otro aparato la
  // ignoraba, y a la re-creacion tambien. Es tambien lo que le llega hoy por
  // D2-H4 (a) y (c) hasta R9-939 y por D2-H6 hasta R9-940 (S233; una lapida
  // con el reloj de ahora): primer paso de esta fila. Hoy esas lapidas llevan
  // FUT + 1 (o FUT + 2), el primer paso de la fila de arriba.
  it.each(SKEWS)(
    'CONTROL, los sellos de antes (lapida y re-creacion con el reloj de ahora): ignora las dos y se queda con su copia — adelanto de %s',
    async (_s, skew) => {
      mockRuleLww = false;
      const r = await elOtroAparato(`u-otro-antes-${skew}`, skew, t => [
        lapida('Nfut', t.T + 500),
        copia('otra vez', t.T + 1000),
      ]);
      expect(r.locales).toEqual(['Nfut', 'Nfut']);
      expect(r).toMatchObject({trasReiniciar: 'Nfut', nube: 'otra vez'});
    },
  );

  // Era HUECO D2-H7 / D2-H5 (apagado durante el borrado): le llegaba solo
  // una copia viva con el reloj de ahora sobre su copia en FUT, la ignoraba
  // y quedaban distintos (la nube guarda solo el ultimo estado, y la lapida
  // FUT + 1 ya no esta para llegarle). R9-936 (S233): la re-creacion se
  // sella sobre el reloj mas nuevo que este aparato conoce del doc
  // (`nextUserStamp`; aqui un motor que conoce MI lapida FUT + 1, la de la
  // fila de abajo): llega con FUT + 2, a 2 ms de SU copia `Nfut`, que es
  // una edicion suya: dentro de la ventana de 30 s, conflicto «mio = Nfut /
  // suyo = otra vez» (la consecuencia aceptada del sello, doc §3: ruidoso,
  // no pierde nada). Ya no la ignora en silencio; sigue tambien tras
  // reiniciar, hasta que la persona elija. Lo mismo, por la misma via, la
  // edicion de D2-H7 (R9-943: FUT + 1 sobre su R2).
  it.each(SKEWS)(
    'D2-H5 (apagado durante el borrado), R9-936: solo le llega la re-creacion, sellada sobre mi lapida (FUT + 2): ya no la ignora; conflicto «mio = Nfut / suyo = otra vez», tambien tras reiniciar — adelanto de %s',
    async (_s, skew) => {
      mockRuleLww = false;
      const r = await elOtroAparato(
        `u-otro-viva-${skew}`,
        skew,
        t => {
          setSyncEngine({
            newestKnownClock: () => t.FUT + 1,
          } as unknown as SyncEngine);
          const sello = nextUserStamp('test', 'doc', null, t.T + 1000);
          setSyncEngine(null);
          expect(sello).toBe(t.FUT + 2);
          return [copia('otra vez', sello)];
        },
        true,
      );
      expect(r).toMatchObject({
        locales: ['Nfut'],
        conflictos: [['doc: mio=Nfut suyo=otra vez']],
        trasReiniciar: 'Nfut',
        conflictosTrasReiniciar: ['doc: mio=Nfut suyo=otra vez'],
        nube: 'otra vez',
      });
    },
  );
});

// -------------------------------------------------------------
// D2-H5 — re-crear tras MI lapida
// -------------------------------------------------------------

// D2-H5 — CIERTO el sello (la re-creacion sale con `Date.now()`, por debajo
// de mi lapida FUT + 1), y lo que sigue depende de las reglas:
// - reglas LWW: ya fijado. Negacion, «HUECO: re-crear el doc despues de esa
//   lapida…» (ocho negadas, el aviso, y lo re-creado desaparece); abajo, la
//   misma secuencia con el servicio real. NO es el «residuo» del doc §3 ni
//   revB S1: aquellos son la lapida AJENA, y se pierde SIN aviso (la lapida
//   del otro explica la negacion); esta es la PROPIA, y se pierde CON aviso
//   (una copia propia no explica, R9-243).
// - reglas de hoy: aqui no pasa nada (fila de abajo), y el otro aparato
//   converge si estaba escuchando (arriba). Queda la divergencia si estaba
//   apagado, que ya existia.
// ¿Lo trae la 230? Con LWW, SI en su forma: mi propia lapida va por delante
// de «ahora» porque la sello la 230 (con los sellos de antes la secuencia
// fallaba un paso antes: el borrado se negaba). Con las reglas de hoy, NO:
// la 230 lo MEJORA (antes el otro aparato ignoraba el borrado y la
// re-creacion).
// SIN CORRER NI LEER: las otras claves naturales (la nota `vnote:` de un
// versiculo, la tarjeta de memoria). La cadena real de abajo es solo la del
// resaltado.
// ARREGLO, una linea: al crear sin fila, el servicio sella con
// `nextUpdatedAt(` el reloj mas nuevo que el motor conoce del doc `)`
// (`newestClockOf` ya junta `recentAcked` y `theirsApplied`: cubre tambien
// la lapida ajena, mientras el motor la recuerde).
describe('D2-H5 — re-crear un doc de clave natural tras borrarlo sobre una copia +10 min (la lapida PROPIA lleva FUT + 1)', () => {
  // R9-936 (S233) — la re-creacion se sella sobre mi lapida, que el motor
  // conoce (`nextUserStamp`): FUT + 2. Antes salia con el reloj de ahora y
  // el reloj de la nube RETROCEDIA (de FUT + 1 a «ahora»).
  it('reglas de hoy: la re-creacion sube sellada sobre mi lapida FUT + 1 (R9-936: FUT + 2); aqui y en la nube queda lo re-creado, tambien tras reiniciar', async () => {
    mockRuleLww = false;
    const r = await telefonoConNfut('u-h5-hoy');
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
      conflictos: [],
      droppedWrites: 0,
      lastError: null,
    };
    expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
    const otra = await reiniciar(r);
    expect(foto(otra, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
    otra.stop();
  });
});

// ---- la cadena real: `HighlightService` + el motor ----

type Param = string | number | null;

/** Lo que `BibleDatabase.executeSql` y el servicio llaman de expo-sqlite
 *  (el de `s230-r9-126-sello-resaltados.test.ts`). */
class RealSqlJsAdapter {
  constructor(private readonly raw: SqlJsDatabase) {}

  async runAsync(
    sql: string,
    params: Param[] = [],
  ): Promise<{changes: number; lastInsertRowId: number}> {
    const stmt = this.raw.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
    return {changes: this.raw.getRowsModified(), lastInsertRowId: 0};
  }

  async getAllAsync<T>(sql: string, params: Param[] = []): Promise<T[]> {
    const stmt = this.raw.prepare(sql);
    const rows: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
    } finally {
      stmt.free();
    }
    return rows;
  }

  async execAsync(sql: string): Promise<void> {
    this.raw.run(sql);
  }
}

let SQL: SqlJsStaticApi;
beforeAll(async () => {
  SQL = await initSqlJs();
});

const VERSO = 'John:3:16';
const PATH_H = (uid: string) => `users/${uid}/highlights`;
const collH = (uid: string): Coll => {
  mockFirestoreFn().collection(PATH_H(uid));
  return mockCollections.get(PATH_H(uid)) as Coll;
};

/** El resaltado del versiculo como viaja a la nube. */
const resaltadoRemoto = (color: string, updatedAt: number): Data => ({
  verseId: VERSO,
  bookId: 'John',
  chapter: 3,
  verse: 16,
  color,
  category: null,
  note: null,
  createdAt: updatedAt,
  updatedAt,
  deleted: false,
  deletedAt: null,
});

/** El `HighlightService` real sobre un SQLite real (sql.js), el motor real
 *  con un adaptador de `highlights` que hace lo que el de la app
 *  (`adapters/highlights.ts`: lee con el servicio, escribe con un INSERT OR
 *  REPLACE y borra con `removeHighlight`; el de la app no se puede usar
 *  aqui, va atado a la `bibleDB` unica), y el lector, que llama al servicio
 *  y encola como `app/(tabs)/verse/[book]/[chapter].tsx`. */
async function lectorConResaltados(uid: string) {
  const raw = new SQL.Database();
  const db = new BibleDatabase();
  (db as unknown as {db: RealSqlJsAdapter}).db = new RealSqlJsAdapter(raw);
  const service = new HighlightService(db);
  await service.initialize();
  const adapter: SyncAdapter<Record<string, unknown>> = {
    collection: 'highlights',
    async getLocal(verseId) {
      const h = await service.getHighlightByVerse(verseId);
      return h
        ? (buildHighlightRemotePayload(h) as unknown as SyncEntity<
            Record<string, unknown>
          >)
        : null;
    },
    async applyRemoteUpsert(_verseId, data) {
      raw.run(
        `INSERT OR REPLACE INTO highlights
         (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `highlight_${String(data.verseId)}_${Date.now()}`,
          data.verseId as string,
          data.bookId as string,
          data.chapter as number,
          data.verse as number,
          data.color as string,
          (data.category as string | null) || null,
          (data.note as string | null) || null,
          data.createdAt as number,
          data.updatedAt,
        ],
      );
    },
    async applyRemoteDelete(verseId) {
      await service.removeHighlight(verseId);
    },
    async pullAllLocal() {
      return [];
    },
    getMaterialFields: () => ['color', 'category', 'note'],
  };
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  const T = Date.now();
  await AsyncStorage.setItem(
    cursorStorageKey('highlights', uid),
    String(T - 5 * MIN),
  );
  const engine = new SyncEngine();
  engine.register(adapter);
  setSyncEngine(engine);
  await engine.start(uid);
  await settle();
  const fila = (): {reloj: number; color: string} | null => {
    const res = raw.exec(
      'SELECT updated_at, color FROM highlights WHERE verse_id = ?',
      [VERSO],
    );
    if (res.length === 0) return null;
    const [t, color] = res[0].values[0];
    return {reloj: Number(t), color: String(color)};
  };
  /** El toque del lector: un color, o `null` (la ✕). Devuelve lo que el
   *  servicio le dio para encolar. */
  const tocar = async (color: HighlightColor | null) => {
    let encolado: Highlight | null = null;
    if (color === null) {
      await service.clearHighlight(VERSO, existing => {
        encolado = existing;
        engine.queueDelete(
          'highlights',
          VERSO,
          existing ? buildHighlightRemotePayload(existing) : undefined,
        );
      });
    } else {
      await service.setHighlightColor(VERSO, 'John', 3, 16, color, row => {
        encolado = row;
        engine.queueWrite(
          'highlights',
          VERSO,
          buildHighlightRemotePayload(row),
        );
      });
    }
    await settle(30);
    return encolado as Highlight | null;
  };
  const nube = () => collH(uid).__cloud(VERSO) as Data | undefined;
  const setsH = () =>
    mockSetAttempts
      .filter(a => a.path === PATH_H(uid))
      .map(a => a.result || 'en-vuelo');
  return {engine, fila, tocar, nube, setsH, T, FUT: T + 10 * MIN, uid};
}

describe('D2-H5 — la cadena real: el lector quita (✕) un resaltado que llego con el reloj +10 min y vuelve a pintar el versiculo', () => {
  afterEach(() => setSyncEngine(null));

  // Era HUECO D2-H5, con el servicio real (`clearHighlight` y despues
  // `setHighlightColor`, que sin fila sellaba `Date.now()`): con las reglas
  // de hoy quedaba con el reloj de ahora, por debajo de mi lapida FUT + 1;
  // con LWW, negado contra mi propia lapida: ocho intentos, el aviso, y el
  // versiculo que la persona pinto quedaba SIN resaltado.
  // R9-936 (S233): sin fila, el servicio sella sobre el reloj mas nuevo que
  // el motor conoce del doc (`nextUserStamp`: mi lapida, que la nube tomo):
  // FUT + 2, con las dos reglas; sube, y queda aqui y en la nube.
  it.each(REGLAS)(
    'D2-H5, R9-936 — %s: el color otra vez, sellado sobre mi lapida (FUT + 2), sube y queda',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await lectorConResaltados(`u-h5-real-${lww}`);
      collH(r.uid).__fire([
        {
          type: 'modified',
          doc: {
            id: VERSO,
            exists: true,
            data: () => resaltadoRemoto(HighlightColor.YELLOW, r.FUT),
          },
        },
      ]);
      await settle(30);
      expect(r.fila()).toEqual({reloj: r.FUT, color: HighlightColor.YELLOW});
      // La ✕: la lapida va un paso por delante de la copia (el sello de la 230).
      const quitado = await r.tocar(null);
      expect(quitado?.updatedAt).toBe(r.FUT);
      expect(r.fila()).toBeNull();
      expect(r.nube()).toMatchObject({deleted: true, updatedAt: r.FUT + 1});
      // Y el color otra vez: no hay fila; el sello va por delante de la lapida.
      const pintado = await r.tocar(HighlightColor.GREEN);
      expect(pintado?.updatedAt).toBe(r.FUT + 2);
      await reintentar(r.engine, 7);
      expect(r.fila()).toEqual({reloj: r.FUT + 2, color: HighlightColor.GREEN});
      expect(r.nube()).toMatchObject({
        deleted: false,
        color: HighlightColor.GREEN,
        updatedAt: r.FUT + 2,
      });
      expect(r.setsH()).toEqual(['ok', 'ok']);
      expect(r.engine.__getQueueForTests()).toEqual([]);
      expect(r.engine.getState().droppedWrites).toBe(0);
      r.engine.stop();
    },
  );
});

// -------------------------------------------------------------
// D2-H6 — las lapidas en lote
// -------------------------------------------------------------

// D2-H6 — CIERTO (S231), ARREGLADO en la 233 (R9-940). Quien llama con
// `deleted` (buscado en `src/`, `app/` y la raiz del repo): SOLO el pliegue
// de notas (R9-51), por dos puertas: `pushNotesFold` (`adapters/notes.ts`, la
// migracion de arranque `migrateNotesToVerseKeys`, una vez por aparato) →
// `queueWrites`; y el import de un respaldo (`BackupService`, el mismo
// pliegue dentro de su transaccion) → `queueRestored`. Antes las dos
// mandaban `{id, data: {}, deleted: true}` y la lapida salia con el reloj de
// ahora: por debajo de una nota de id viejo con el reloj adelantado (el otro
// aparato la ignoraba; con LWW, negada, y el doc volvia). Ahora la lapida de
// lote se sella como la de `queueDelete` (`batchEntity`): sobre el reloj mas
// nuevo que se conoce de la copia (lo que pasa el llamador en `data` y lo que
// el motor tiene del doc). Las copias que viajan con su reloj NO se re-sellan
// (fila CONTROL: un respaldo viejo no le gana a la nube, R9-126).
// De donde sale el reloj, MEDIDO en la 233: con la marca del doc
// (`theirsApplied`), el motor lo sabe en la sesion y tras arrancar; antes de
// `start()` (el pliegue corre al arrancar la app) y sin marca, `newestClockOf`
// da 0. Por eso el pliegue pasa el reloj de la fila que borra
// (`removedClocks`, fila «antes de arrancar el motor»).
describe('D2-H6 — una lapida de lote (`queueWrites`, `deleted`) sobre un doc que la nube tiene con el reloj +10 min', () => {
  // R9-940: la lapida sale con FUT + 1, sobre la copia que borra; la nube la
  // toma con las dos reglas (con LWW, sin negacion, sin aviso). Igual en la
  // sesion que aplico la copia que tras reiniciar: la marca esta en disco.
  it.each([
    ['en la sesion que aplico la copia', 'reglas de hoy', false, false],
    ['en la sesion que aplico la copia', 'reglas LWW', true, false],
    ['tras reiniciar', 'reglas de hoy', false, true],
    ['tras reiniciar', 'reglas LWW', true, true],
  ] as const)(
    'R9-940 D2-H6, %s — %s: la lapida de lote sale con FUT + 1 y la nube la toma',
    async (_c, _n, lww, reinicia) => {
      mockRuleLww = lww;
      const r = await telefonoConNfut(`u-h6-${lww}-${reinicia}`);
      const motor = reinicia ? await reiniciar(r) : r.engine;
      // El pliegue: borra la fila del id viejo y escribe la del versiculo.
      r.localStore.delete('doc');
      const plegada = copia('plegada', Date.now());
      r.localStore.set('vnote', plegada as unknown as SyncEntity<TestEntity>);
      motor.queueWrites([
        {collection: 'test', id: 'vnote', data: plegada},
        {collection: 'test', id: 'doc', data: {}, deleted: true},
      ]);
      await settle(30);
      expect(ver(coll(r.uid).__cloud('vnote'))).toBe('plegada');
      expect(foto(motor, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
      motor.stop();
    },
  );

  // La otra puerta, el import de un respaldo: la misma lapida, con el mismo
  // reloj, y la misma suerte.
  it.each(REGLAS)(
    'R9-940 D2-H6, por `queueRestored` (el import de un respaldo) — %s: la lapida sale con FUT + 1 y la nube la toma',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await telefonoConNfut(`u-h6-rest-${lww}`);
      r.localStore.delete('doc');
      const q = await r.engine.queueRestored(r.uid, [
        {collection: 'test', id: 'doc', data: {}, deleted: true},
      ]);
      // Nada sube hasta `release()`: la lapida espera, sobre la copia.
      const [lap] = enCola(r.engine);
      expect(lap).toMatchObject({id: 'doc', borrada: true, t: r.FUT + 1});
      expect(sets(r.uid)).toEqual({ok: 0, vieja: 0, otra: 0});
      q.release();
      await settle(30);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(Nfut)',
        cola: [],
        droppedWrites: 0,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      expect(sets(r.uid)).toEqual({ok: 1, vieja: 0, otra: 0});
      r.engine.stop();
    },
  );

  // R9-940 — sin marca del doc (la fila llego de un proceso anterior, o antes
  // de que hubiera marcas: R9-663) el motor no conoce el reloj de la copia
  // (MEDIDO: `newestClockOf` da 0). Lo trae el llamador en `data`, como el
  // pliegue real (`removedClocks`), y la lapida sale por encima. Sin el (la
  // ultima lapida, `data: {}`, de un doc que nadie conoce) sigue con el reloj
  // de ahora, como la fila de la negacion «una lapida de lote...».
  it('R9-940, sin marca del doc: la lapida de lote se sella sobre el reloj que pasa el llamador; sin reloj ni marca, el de ahora', async () => {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const uid = 'u-h6-sin-marca';
    otro(uid, 'doc', copia('Nfut', FUT));
    const f = makeAdapter({getMaterialFields: () => ['value']});
    f.localStore.set(
      'doc',
      copia('Nfut', FUT) as unknown as SyncEntity<TestEntity>,
    );
    const tel = await telefono(uid, T - 5 * MIN, f);
    await settle(30);
    // CONTROL de la premisa: la copia no se aplico aqui (ya estaba): sin
    // marca.
    expect(tel.remoteUpsertCalls).toEqual([]);
    tel.engine.__setOnlineForTests(false);
    tel.localStore.delete('doc');
    const antes = Date.now();
    tel.engine.queueWrites([
      {collection: 'test', id: 'doc', data: {updatedAt: FUT}, deleted: true},
      {collection: 'test', id: 'nadie', data: {}, deleted: true},
    ]);
    await settle();
    const cola = enCola(tel.engine);
    expect(cola.find(q => q.id === 'doc')).toMatchObject({
      borrada: true,
      t: FUT + 1,
    });
    const nadie = cola.find(q => q.id === 'nadie');
    expect(nadie?.t).toBeGreaterThanOrEqual(antes);
    expect(nadie?.t).toBeLessThanOrEqual(Date.now());
    tel.engine.stop();
  });

  // CONTROL (R9-126) — en el MISMO lote, una copia que viaja con su reloj (lo
  // restaurado, el bulk push) NO se re-sella aunque el motor conozca un reloj
  // mayor del doc: queda con el suyo, por debajo de la copia de la nube, y
  // pierde contra ella. Solo la lapida sube por encima.
  it.each([
    ['queueWrites', false],
    ['queueRestored', true],
  ] as const)(
    'CONTROL R9-940, por `%s`: la copia restaurada conserva su reloj (T - 1 h) aunque el motor conozca FUT; la lapida del mismo lote, FUT + 1',
    async (puerta, restaurar) => {
      const r = await telefonoConNfut(`u-h6-control-${puerta}`);
      // Una segunda copia del otro, +10 min, para la lapida del lote.
      otro(r.uid, 'doc2', copia('N2fut', r.FUT));
      await settle(30);
      r.engine.__setOnlineForTests(false);
      r.localStore.delete('doc2');
      const vieja = copia('respaldo', r.T - HOUR);
      const lote = [
        {collection: 'test', id: 'doc', data: vieja},
        {collection: 'test', id: 'doc2', data: {}, deleted: true},
      ];
      if (restaurar) await r.engine.queueRestored(r.uid, lote);
      else r.engine.queueWrites(lote);
      await settle();
      const cola = enCola(r.engine);
      expect(cola.find(q => q.id === 'doc')).toMatchObject({
        borrada: false,
        t: r.T - HOUR,
      });
      expect(cola.find(q => q.id === 'doc2')).toMatchObject({
        borrada: true,
        t: r.FUT + 1,
      });
      r.engine.stop();
    },
  );
});

// ---- el pliegue real: `BibleDatabase.foldVerseNotes` ----

/** expo-sqlite sobre node:sqlite (el de `s230-r9-126-sello-notas.test.ts`). */
class NodeSqlite {
  constructor(readonly raw: DatabaseSync = new DatabaseSync(':memory:')) {}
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

const iso = (ms: number) => new Date(ms).toISOString();
const VNOTE = 'vnote:John:3:16';

/** La `BibleDatabase` real, con su esquema, sobre un SQLite real. */
async function baseDeNotas() {
  const sqlite = new NodeSqlite();
  const db = new BibleDatabase();
  const internals = db as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = sqlite;
  await internals.createSchema();
  internals.initialized = true;
  const nota = (id: string, texto: string, relojMs: number) => ({
    id,
    book: 'John',
    chapter: 3,
    verse: 16,
    text: 'Porque de tal manera amo Dios al mundo',
    note: texto,
    createdAt: iso(relojMs - 24 * HOUR),
    updatedAt: iso(relojMs),
  });
  const filas = () =>
    sqlite.raw
      .prepare('SELECT id, note, updated_at FROM notes ORDER BY id')
      .all() as Array<{id: string; note: string; updated_at: string}>;
  return {db, nota, filas};
}

describe('D2-H6 — el pliegue real de notas (`foldVerseNotes` + `pushNotesFold`)', () => {
  afterEach(() => setSyncEngine(null));

  it('R9-940: borra la nota de id viejo con el reloj +10 min como a cualquier otra, y `pushNotesFold` manda su lapida con el reloj de esa fila (y sin copia); si esa nota vuelve, no se duplica, pero su texto se vuelve a unir', async () => {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const {db, nota, filas} = await baseDeNotas();
    // Antes del pliegue: cada doc bajo su id (como el adaptador).
    await db.applyRemoteNote(nota('nota-otro', 'la del otro', FUT), false);
    await db.applyRemoteNote(nota('nota-mia', 'la mia', T - HOUR), false);
    const fold = await db.foldVerseNotes(iso(T));
    expect([...fold.removedIds].sort()).toEqual(['nota-mia', 'nota-otro']);
    const queueWrites = jest.fn();
    setSyncEngine({queueWrites} as unknown as SyncEngine);
    pushNotesFold(fold);
    // R9-940 — cada lapida nombra el reloj de la fila que borra, y nada mas
    // de ella (el motor la sella por encima: filas de arriba).
    expect(queueWrites.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        {
          collection: 'notes',
          id: 'nota-otro',
          data: {updatedAt: FUT},
          deleted: true,
        },
        {
          collection: 'notes',
          id: 'nota-mia',
          data: {updatedAt: T - HOUR},
          deleted: true,
        },
      ]),
    );
    // S233 N1: la fila del versiculo sale por encima de la nota +10 min que
    // absorbio (FUT + 1; antes, el reloj del pliegue, «ahora», por debajo).
    const plegada = 'la mia\n\nla del otro';
    expect(filas()).toEqual([
      {id: VNOTE, note: plegada, updated_at: iso(FUT + 1)},
    ]);
    // Si el doc de `nota-otro` vuelve a este aparato (antes de R9-940, su
    // lapida negada con LWW; hoy, un aparato que no plego y lo reescribe), ya
    // plegado: `applyRemoteNote` lo pliega otra vez. No hay fila
    // duplicada («duplicado», decia el informe) ni texto repetido; la fila
    // del versiculo no cambia (desde S233 N1 ya va por encima de FUT).
    await db.applyRemoteNote(nota('nota-otro', 'la del otro', FUT), true);
    expect(filas()).toEqual([
      {id: VNOTE, note: plegada, updated_at: iso(FUT + 1)},
    ]);
    // Y si el doc de id viejo sigue VIVO en la nube: si la persona quita ese
    // parrafo y el doc llega otra vez (otro arranque, otro aparato), vuelve.
    await db.updateNote(VNOTE, 'solo la mia');
    await db.applyRemoteNote(nota('nota-otro', 'la del otro', FUT), true);
    expect(filas()).toEqual([
      {id: VNOTE, note: 'solo la mia\n\nla del otro', updated_at: iso(FUT + 2)},
    ]);
  });

  // R9-940 — el pliegue real corre al arrancar la app
  // (`migrateNotesToVerseKeys`, en `ServicesProvider`), y puede correr ANTES
  // de que el motor arranque y lea sus marcas (el motor ya existe:
  // `SyncEngineProvider` va dentro y su efecto corre primero; su `start()`
  // espera a auth). Parado, no conoce el reloj de ninguna copia (MEDIDO:
  // `newestClockOf` da 0). Lo trae la fila que el
  // pliegue borra, y la lapida sale por encima de ella. La fila ESCRITA (la
  // del versiculo) viaja con el reloj que le dio el pliegue: el motor no la
  // re-sella. Desde S233 N1 ese reloj va por encima de la nota +10 min que
  // absorbio (FUT + 1; antes, el «ahora» del pliegue, `T`).
  it('R9-940, antes de arrancar el motor: la lapida del pliegue sale por encima de la fila +10 min que borra; la fila escrita conserva el reloj del pliegue (FUT + 1, S233 N1)', async () => {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const {db, nota} = await baseDeNotas();
    await db.applyRemoteNote(nota('nota-otro', 'la del otro', FUT), false);
    await db.applyRemoteNote(nota('nota-mia', 'la mia', T - HOUR), false);
    const fold = await db.foldVerseNotes(iso(T));
    const parado = new SyncEngine();
    const lotes: Array<Array<[string, string, Data]>> = [];
    jest
      .spyOn(
        parado as unknown as {queueEntries(e: unknown): void},
        'queueEntries',
      )
      .mockImplementation(e => {
        lotes.push(e as Array<[string, string, Data]>);
      });
    setSyncEngine(parado);
    const antes = Date.now();
    pushNotesFold(fold);
    expect(lotes).toHaveLength(1);
    const de = (id: string) => lotes[0].find(([, i]) => i === id)?.[2];
    expect(de('nota-otro')).toMatchObject({deleted: true, updatedAt: FUT + 1});
    // La de la nota propia, con su reloj atras: el de ahora, como antes.
    expect(de('nota-mia')).toMatchObject({deleted: true});
    expect(reloj(de('nota-mia'))).toBeGreaterThanOrEqual(antes);
    expect(reloj(de('nota-mia'))).toBeLessThanOrEqual(Date.now());
    expect(de(VNOTE)).toMatchObject({deleted: false, updatedAt: FUT + 1});
  });

  // S233 N1 (era «DE PASADA», no es D2-H6, es el mismo pliegue): no es una
  // lapida, es la fila ESCRITA. `mergeVerseNotes` le ponia `bumpTo`
  // («ahora») cuando une textos, aunque la fila del versiculo que reemplaza
  // llevara un reloj mayor: una edicion sellada por debajo de la copia que
  // reemplaza, y el texto de la nota de id viejo se perdia en los dos lados
  // (medido en `s233-sondas-pliegue-restore.test.ts`, N1). Ahora la sella
  // `foldClock`: `nextUpdatedAt` sobre el reloj mas nuevo del grupo.
  it('S233 N1: la fila del versiculo con el reloj +10 min y una nota de id viejo con otro texto: la fila plegada sale con FUT + 1, por encima de la que reemplaza', async () => {
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const {db, nota, filas} = await baseDeNotas();
    await db.applyRemoteNote(nota(VNOTE, 'la del otro', FUT), false);
    await db.applyRemoteNote(nota('nota-mia', 'la mia', T - HOUR), false);
    const fold = await db.foldVerseNotes(iso(T));
    expect(fold.removedIds).toEqual(['nota-mia']);
    expect(fold.written).toHaveLength(1);
    expect(fold.written[0]).toMatchObject({id: VNOTE, updatedAt: iso(FUT + 1)});
    expect(filas()).toEqual([
      {id: VNOTE, note: 'la mia\n\nla del otro', updated_at: iso(FUT + 1)},
    ]);
  });
});

// -------------------------------------------------------------
// D2-H7 — editar con un conflicto pendiente
// -------------------------------------------------------------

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

// D2-H7 — CIERTO el sello (los servicios sellan sobre la FILA, «lo mio», y
// la edicion queda por debajo de «lo suyo» +10 min) y CIERTO que, negada, la
// rama «conflicto mostrado» la suelta sin aviso. FALSO que se pierda al
// reiniciar con LWW: la edicion sigue en la fila y el conflicto vuelve a
// levantarse, ya con ella. ¿Lo trae la 230? El SELLO, no: es «ahora», el
// mismo de antes (`nextUpdatedAt` de una fila con el reloj atras), y con las
// reglas de hoy todo es como antes de la 230. La SALIDA SIN AVISO con LWW,
// si: es la rama «conflicto mostrado» que la 230 agrego al `catch` de
// `flush`, a proposito (antes: ocho negadas y un aviso falso). No es la fila
// vecina de la negacion («keepTheirs cuando sube», sin red: alli la edicion
// sigue en la cola al resolver).
// ARREGLO, una linea: con un conflicto pendiente del doc, la edicion se
// sella sobre `newestClockOf` (que ya incluye «lo suyo»), como `queueDelete`.
describe('D2-H7 — una edicion hecha con el conflicto «L mio / R2 suyo (+10 min)» a la vista', () => {
  /** La edicion L2, sellada como la sellan los servicios desde la 233
   *  (R9-943, `nextUserStamp`): sobre la fila Y lo que el motor conoce del
   *  doc, «lo suyo» incluido. Antes, sobre la FILA sola: «ahora», por
   *  debajo de «lo suyo». */
  async function editarConElConflictoALaVista(uid: string, lww: boolean) {
    mockRuleLww = lww;
    const r = await conflictoConSuyoAdelantado(uid);
    setSyncEngine(r.engine);
    const sello = nextUserStamp('test', 'doc', reloj(r.localStore.get('doc')));
    setSyncEngine(null);
    expect(sello).toBe(r.FUT + 1);
    editar(r.engine, r, 'doc', copia('L2', sello));
    await settle(30);
    return {...r, sello};
  }

  // Era HUECO D2-H7: los servicios sellaban la edicion sobre la FILA («lo
  // mio»), «ahora», por debajo de «lo suyo» +10 min. Con las reglas de hoy
  // subia y pisaba «lo suyo» en la nube con un reloj menor (el otro aparato
  // la ignoraba); con LWW se negaba y la rama «conflicto mostrado» la sacaba
  // de la cola sin aviso.
  // R9-943 (S233): la edicion se sella sobre lo que el motor conoce del doc
  // (`nextUserStamp`), «lo suyo» incluido: FUT + 1. CONSECUENCIA: editar con
  // el conflicto a la vista sube por encima de «lo suyo»: un keepMine
  // implicito en la nube, con las dos reglas. La tarjeta sigue a la vista
  // con «mio = L» (no L2) hasta que la persona elija o reinicie; al
  // reiniciar ya no vuelve (la nube tiene L2, que es mio).
  it.each(REGLAS)(
    'R9-943 — %s: la edicion sube por delante de «lo suyo» (FUT + 1) y la nube la toma; el conflicto sigue a la vista con «mio = L»',
    async (_n, lww) => {
      const r = await editarConElConflictoALaVista(`u-h7-${lww}`, lww);
      const esperado = {
        local: 'L2',
        nube: 'L2',
        cola: [],
        conflictos: ['doc: mio=L suyo=R2'],
        droppedWrites: 0,
        lastError: null,
        lecturas: 0,
      };
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject(esperado);
      // El `ok` de L, antes del conflicto, y el de L2.
      expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
      r.engine.stop();
    },
  );

  // Antes: con las reglas de hoy el conflicto no volvia y el otro aparato
  // se quedaba con R2 para siempre; con LWW volvia, ya con «mio = L2».
  it.each(REGLAS)(
    'R9-943 — %s, REINICIO sin resolver: el conflicto no vuelve; aqui y en la nube L2 con FUT + 1',
    async (_n, lww) => {
      const r = await editarConElConflictoALaVista(`u-h7-reinicio-${lww}`, lww);
      const otra = await reiniciar(r);
      await reintentar(otra, 2);
      expect(foto(otra, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'L2',
        nube: 'L2',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 1);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 1);
      otra.stop();
    },
  );

  // Resolver lee la FILA (L2), no la tarjeta (L): con keepMine la edicion
  // sube otra vez, sellada sobre ella (FUT + 1): FUT + 2. Con las dos reglas.
  it.each(REGLAS)(
    'keepMine despues: lo que sube es la EDICION (L2), con FUT + 2 (R9-943: sobre la edicion FUT + 1); la nube la toma — %s',
    async (_n, lww) => {
      const r = await editarConElConflictoALaVista(`u-h7-mine-${lww}`, lww);
      await r.engine.resolveConflict('test__doc', 'keepMine');
      await settle(30);
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'L2',
        nube: 'L2',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 2);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
      r.engine.stop();
    },
  );

  // Con keepTheirs la edicion se va, como eligio la persona (que en la
  // tarjeta veia L, no L2). La nube tenia L2 (FUT + 1, con las dos reglas
  // desde R9-943): «lo suyo» vuelve a subir, sellado sobre ella: FUT + 2.
  // Antes, con LWW, la nube ya tenia «lo suyo» (FUT) y no subia nada.
  it.each(REGLAS)(
    'keepTheirs despues: queda «lo suyo» aqui y en la nube con FUT + 2, y la edicion se va — %s',
    async (_n, lww) => {
      const r = await editarConElConflictoALaVista(`u-h7-theirs-${lww}`, lww);
      await r.engine.resolveConflict('test__doc', 'keepTheirs');
      await settle(30);
      await reintentar(r.engine, 2);
      expect(foto(r.engine, r, r.uid, 'doc', r.T)).toMatchObject({
        local: 'R2',
        nube: 'R2',
        cola: [],
        conflictos: [],
        droppedWrites: 0,
      });
      expect(reloj(r.localStore.get('doc'))).toBe(r.FUT + 2);
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
      expect(sets(r.uid)).toEqual({ok: 3, vieja: 0, otra: 0});
      r.engine.stop();
    },
  );
});

// -------------------------------------------------------------
// S233 — verificacion de cierre de R9-939
// -------------------------------------------------------------

describe('S233 — la lapida que `settleIntents` reconstruye (R9-939)', () => {
  // R9-939 (S233): solo `updatedAt` va por delante de la fila; `deletedAt`
  // es la hora del borrado (la del anuncio, `intent.at`), no un reloj para
  // comparar (`tombstoneEntity`).
  it('R9-939 (S233): la lapida reconstruida lleva `deletedAt` = la hora del anuncio (`intent.at`), no el sello FUT + 1', async () => {
    mockRuleLww = true;
    const r = await cierreTrasIntend('u-s233-deletedat', 'marca');
    const p2 = new SyncEngine();
    p2.register(r.adapter);
    const g = enVuelo('doc');
    await p2.start(r.uid);
    await settle(30);
    expect(
      p2.__getQueueForTests().map(q => {
        const d = q.data as Data;
        return [d.deleted, d.updatedAt, d.deletedAt];
      }),
    ).toEqual([[true, r.FUT + 1, r.at]]);
    g.soltar();
    await settle(30);
    expect((coll(r.uid).__cloud('doc') as Data).deletedAt).toBe(r.at);
    p2.stop();
  });
  // R9-939 (S233, ronda 2), compatibilidad: una intencion escrita en disco
  // antes de `deleteSeen` (una version anterior de la app) se sella sobre
  // `before`, como en la ronda 1. Con `deleteSeen` en disco, sobre ese.
  it.each([
    ['sin `deleteSeen` (version anterior): sobre `before`', false],
    ['con `deleteSeen`: sobre ese, aunque `before` sea otro', true],
  ] as const)(
    'R9-939 (ronda 2), la intencion en disco %s',
    async (_n, conCampo) => {
      mockRuleLww = true;
      const r = await cierreTrasIntend(`u-s233-compat-${conCampo}`, 'marca');
      const disco = await intencionesEnDisco();
      expect(disco[0].deleteSeen).toBe(r.FUT);
      if (conCampo) disco[0].deleteSeen = r.FUT + 5;
      else delete disco[0].deleteSeen;
      await AsyncStorage.setItem(INTENTS_STORAGE_KEY, JSON.stringify(disco));
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      await p2.start(r.uid);
      expect(enCola(p2)).toEqual([
        {
          id: 'doc',
          borrada: true,
          t: conCampo ? r.FUT + 6 : r.FUT + 1,
          over: r.FUT,
        },
      ]);
      p2.stop();
    },
  );

  /** El borrado se UNE a la intencion de mi edicion: la persona edita la
   *  copia +10 min del otro (mi edicion sale con FUT + 1, la 230), anuncia
   *  el borrado antes de que esa edicion entre a la cola (la intencion
   *  guarda el `before` de ANTES de la edicion: FUT), la edicion sube, la
   *  fila se borra y el proceso muere antes de `queueDelete`. */
  async function empateDeLaUnion(uid: string) {
    const r = await telefonoConNfut(uid);
    await r.engine.intend('test', 'doc');
    const e = copia('E mio', nextUpdatedAt(r.FUT));
    r.localStore.set('doc', e as unknown as SyncEntity<TestEntity>);
    await r.engine.intend('test', 'doc', true);
    r.engine.queueWrite('test', 'doc', e);
    await settle(30);
    expect(ver(coll(uid).__cloud('doc'))).toBe('E mio');
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
    r.localStore.delete('doc');
    r.engine.stop();
    await settle();
    // La premisa, por el camino real: la intencion sigue en disco (falta el
    // borrado) con el `before` de antes de mi edicion.
    expect(await intencionesEnDisco()).toEqual([
      {
        uid,
        collection: 'test',
        id: 'doc',
        deleted: true,
        before: r.FUT,
        at: expect.any(Number),
        // R9-939 (S233): el anuncio del borrado leyo mi edicion.
        deleteSeen: r.FUT + 1,
      },
    ]);
    return r;
  }

  // R9-939 (S233, ronda 2), era «VISTO S233 empate de la union»: la lapida
  // reconstruida salia con `nextUpdatedAt(FUT, at)` = FUT + 1, el MISMO reloj
  // que mi edicion que ya subio (un aparato que la aplico ignoraba la lapida:
  // las dos filas de abajo). Ahora se sella sobre la fila que leyo el anuncio
  // del borrado (`deleteSeen` = mi edicion, FUT + 1): FUT + 2, sin empate.
  it.each(REGLAS)(
    'R9-939 (ronda 2), la union: la lapida reconstruida lleva FUT + 2, por delante de mi edicion que ya subio (FUT + 1), y la nube la toma — %s',
    async (_n, lww) => {
      mockRuleLww = lww;
      const r = await empateDeLaUnion(`u-s233-empate-${lww}`);
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      await p2.start(r.uid);
      expect(enCola(p2)).toEqual([
        {id: 'doc', borrada: true, t: r.FUT + 2, over: undefined},
      ]);
      await settle(30);
      expect(foto(p2, r, r.uid, 'doc', r.T)).toMatchObject({
        local: null,
        nube: 'LAPIDA(E mio)',
        cola: [],
        droppedWrites: 0,
        lastError: null,
      });
      expect(reloj(coll(r.uid).__cloud('doc'))).toBe(r.FUT + 2);
      expect(sets(r.uid)).toEqual({ok: 2, vieja: 0, otra: 0});
      p2.stop();
    },
  );

  // VISTO S233 empate de la union, en OTRO aparato que ya tenia mi edicion
  // (medido, reglas de hoy): un aparato que aplico «E mio» (FUT + 1) sin
  // conflicto recibe la lapida con el MISMO reloj y la IGNORA: se queda con
  // «E mio», tambien tras reiniciar, y la nube tiene la lapida. Divergencia
  // callada. Es el aparato en hora (un tercero, o este mismo con otra
  // instalacion); el que escribio Nfut esta en la fila de abajo.
  // Desde R9-939 ronda 2 (S233) la union ya no empata (fila de arriba):
  // esta fila y la de abajo, que entregan la lapida a mano, fijan lo que
  // haria un empate, por si otra puerta lo trae.
  it('VISTO S233 empate de la union, un aparato que ya aplico mi edicion FUT + 1: IGNORA la lapida con el mismo reloj y se queda con «E mio», tambien tras reiniciar', async () => {
    mockRuleLww = false;
    const uid = 'u-s233-empate-tercero';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    const locales: Array<string | null> = [];
    for (const d of [
      copia('Nfut', FUT),
      copia('E mio', FUT + 1),
      lapida('E mio', FUT + 1),
    ]) {
      otro(uid, 'doc', d);
      await settle(30);
      const f = foto(tel.engine, tel, uid, 'doc', T);
      expect(f).toMatchObject({cola: [], conflictos: []});
      locales.push(f.local);
    }
    expect(locales).toEqual(['Nfut', 'E mio', 'E mio']);
    expect(tel.remoteDeleteCalls).toEqual([]);
    const otra = await reiniciar({...tel, uid});
    expect(foto(otra, tel, uid, 'doc', T)).toMatchObject({
      local: 'E mio',
      nube: 'LAPIDA(E mio)',
      cola: [],
      conflictos: [],
    });
    otra.stop();
  });

  // VISTO S233 empate de la union, en el aparato que escribio Nfut (su reloj
  // adelantado; medido, reglas de hoy): mi edicion FUT + 1 le levanta el
  // conflicto «Nfut / E mio» (a 1 ms de su propia escritura: la consecuencia
  // aceptada del doc §3), y la lapida empatada pasa a ser «lo suyo» de ese
  // conflicto: decide la persona. No hay borrado callado ni ignorado.
  it.each([
    ['2 min', 2 * MIN],
    ['10 min', 10 * MIN],
  ] as const)(
    'VISTO S233 empate de la union, el aparato que escribio Nfut (adelanto de %s): conflicto «Nfut / E mio», y la lapida empatada lo reemplaza como «suyo»',
    async (_s, skew) => {
      mockRuleLww = false;
      const uid = `u-s233-empate-autor-${skew}`;
      const spy = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => ahoraReal() + skew);
      try {
        const FUT = Date.now();
        const T = FUT - skew;
        const tel = await telefono(uid, FUT);
        editar(tel.engine, tel, 'doc', copia('Nfut', FUT));
        await settle(30);
        expect(ver(coll(uid).__cloud('doc'))).toBe('Nfut');
        const conflictos: string[][] = [];
        for (const d of [copia('E mio', FUT + 1), lapida('E mio', FUT + 1)]) {
          otro(uid, 'doc', d);
          await settle(30);
          const f = foto(tel.engine, tel, uid, 'doc', T);
          expect(f).toMatchObject({local: 'Nfut', cola: []});
          conflictos.push(f.conflictos);
        }
        expect(conflictos).toEqual([
          ['doc: mio=Nfut suyo=E mio'],
          ['doc: mio=Nfut suyo=LAPIDA(E mio)'],
        ]);
        const otra = await reiniciar({...tel, uid});
        expect(foto(otra, tel, uid, 'doc', T)).toMatchObject({
          local: 'Nfut',
          nube: 'LAPIDA(E mio)',
          conflictos: ['doc: mio=Nfut suyo=LAPIDA(E mio)'],
        });
        otra.stop();
      } finally {
        spy.mockRestore();
      }
    },
  );
});

// -------------------------------------------------------------
// S233, verificacion de cierre de R9-939 ronda 2 (`deleteSeen`)
// -------------------------------------------------------------

describe('VERIFICACION S233 — R9-939 ronda 2: `deleteSeen` en las uniones, el orden inverso y el anuncio sin fila', () => {
  /** La union de `empateDeLaUnion` (mi edicion FUT + 1 sobre la copia
   *  +10 min, ya subida; el borrado anunciado sobre ella) y despues OTRO
   *  anuncio que se une antes de que muera el proceso. */
  async function unionYOtroAnuncio(
    uid: string,
    otroAnuncio: 'edicion' | 'borrado-sin-lectura',
  ) {
    const r = await telefonoConNfut(uid);
    await r.engine.intend('test', 'doc');
    const e = copia('E mio', nextUpdatedAt(r.FUT));
    r.localStore.set('doc', e as unknown as SyncEntity<TestEntity>);
    await r.engine.intend('test', 'doc', true);
    r.engine.queueWrite('test', 'doc', e);
    await settle(30);
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
    if (otroAnuncio === 'edicion') {
      await r.engine.intend('test', 'doc');
    } else {
      jest
        .spyOn(r.adapter, 'getLocal')
        .mockRejectedValueOnce(new Error('lectura'));
      await r.engine.intend('test', 'doc', true);
    }
    r.localStore.delete('doc');
    r.engine.stop();
    await settle();
    return r;
  }

  // Mata dos mutantes que la mutacion de cierre dejo VIVOS: «la union no
  // conserva el `deleteSeen` anterior» y «un borrado que no pudo leer la
  // fila lo pisa». Los dos caen a `before` (FUT, la fila de antes de mi
  // edicion) y vuelven al empate FUT + 1 que la ronda 2 cerro.
  it.each([
    ['una edicion anunciada despues del borrado', 'edicion'],
    [
      'otro borrado anunciado cuya lectura de la fila falla',
      'borrado-sin-lectura',
    ],
  ] as const)(
    'R9-939 (S233), la union y despues %s: la intencion conserva `deleteSeen` = FUT + 1 y la lapida reconstruida lleva FUT + 2',
    async (_n, otroAnuncio) => {
      mockRuleLww = false;
      const uid = `u-s233-v-conserva-${otroAnuncio}`;
      const r = await unionYOtroAnuncio(uid, otroAnuncio);
      const disco = await intencionesEnDisco();
      const p2 = new SyncEngine();
      p2.register(r.adapter);
      await p2.start(uid);
      // La conducta primero (el reloj de la lapida), la forma en disco despues.
      expect(enCola(p2)).toEqual([
        {id: 'doc', borrada: true, t: r.FUT + 2, over: undefined},
      ]);
      p2.stop();
      expect(disco).toEqual([
        {
          uid,
          collection: 'test',
          id: 'doc',
          deleted: true,
          before: r.FUT,
          at: expect.any(Number),
          deleteSeen: r.FUT + 1,
        },
      ]);
    },
  );

  // R9-939 (S234), era «VISTO S233, el borrado anunciado ANTES de mi
  // edicion»: el orden INVERSO de «la union». El borrado se anuncia PRIMERO
  // (lee la copia +10 min: `deleteSeen` = FUT); despues mi edicion se
  // anuncia, se escribe con FUT + 1 y SUBE; el llamador del borrado quita la
  // fila y el proceso muere. La lapida reconstruida se sellaba sobre
  // `deleteSeen` = FUT: FUT + 1, el MISMO reloj que mi edicion ya subida (un
  // aparato que aplico mi edicion la ignoraba: «VISTO S233 empate de la
  // union», arriba). Ahora tambien sobre lo mio que el servidor tomo
  // (`recentAcked`, en disco con las marcas): FUT + 2, como el camino vivo
  // (`queueDelete`). Con el reloj en hora la misma carrera dejaba la lapida
  // POR DEBAJO de mi edicion: `s234-vistos-borrado.test.ts`.
  it('R9-939 (S234), el borrado anunciado ANTES de mi edicion (que sube con FUT + 1): la lapida reconstruida lleva FUT + 2, por delante de mi edicion', async () => {
    mockRuleLww = false;
    const uid = 'u-s233-v-inverso';
    const r = await telefonoConNfut(uid);
    await r.engine.intend('test', 'doc', true);
    await r.engine.intend('test', 'doc');
    const e = copia('E mio', nextUpdatedAt(r.FUT));
    r.localStore.set('doc', e as unknown as SyncEntity<TestEntity>);
    r.engine.queueWrite('test', 'doc', e);
    await settle(30);
    expect(ver(coll(uid).__cloud('doc'))).toBe('E mio');
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 1);
    r.localStore.delete('doc');
    r.engine.stop();
    await settle();
    expect(await intencionesEnDisco()).toEqual([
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
    const p2 = new SyncEngine();
    p2.register(r.adapter);
    await p2.start(uid);
    expect(enCola(p2)).toEqual([
      {id: 'doc', borrada: true, t: r.FUT + 2, over: undefined},
    ]);
    await settle(30);
    expect(foto(p2, r, uid, 'doc', r.T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(E mio)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(uid).__cloud('doc'))).toBe(r.FUT + 2);
    p2.stop();
  });

  // R9-939 (S233, verificacion): el anuncio del borrado NO lee fila
  // (`deleteSeen` = null), la copia +10 min llega DESPUES (`rebase`,
  // `before` = FUT), el llamador quita la fila y el proceso muere. Con la
  // ronda 2 tal cual, `null` caia a `before`: la lapida reconstruida iba por
  // DELANTE de esa copia (FUT + 1) y la borraba en la nube, al reves que con
  // `deleteSeen` numero (la fila «la copia +10 min llega DESPUES del
  // anuncio», revB S9). Ahora `null` da `intent.at`, como el camino vivo: la
  // persona tampoco actuo sobre esa copia. Solo una intencion SIN el campo
  // (escrita antes de el) cae a `before`.
  it('R9-939, el anuncio del borrado sin fila y la copia +10 min despues: la lapida reconstruida lleva la hora del anuncio (no va por delante de esa copia), como con `deleteSeen` numero', async () => {
    mockRuleLww = false;
    const uid = 'u-s233-v-null';
    const T = Date.now();
    const FUT = T + 10 * MIN;
    const tel = await telefono(uid, T - 5 * MIN);
    expect(tel.localStore.get('doc')).toBeUndefined();
    await tel.engine.intend('test', 'doc', true);
    otro(uid, 'doc', copia('Nfut', FUT));
    await settle(30);
    expect(ver(tel.localStore.get('doc'))).toBe('Nfut');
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
        deleteSeen: null,
      },
    ]);
    const at = (await intencionesEnDisco())[0].at as number;
    const p2 = new SyncEngine();
    p2.register(tel.adapter);
    await p2.start(uid);
    expect(enCola(p2)).toEqual([{id: 'doc', borrada: true, t: at, over: FUT}]);
    await settle(30);
    expect(foto(p2, tel, uid, 'doc', T)).toMatchObject({
      local: null,
      nube: 'LAPIDA(Nfut)',
      cola: [],
      droppedWrites: 0,
    });
    expect(reloj(coll(uid).__cloud('doc'))).toBe(at);
    p2.stop();
  });
});
