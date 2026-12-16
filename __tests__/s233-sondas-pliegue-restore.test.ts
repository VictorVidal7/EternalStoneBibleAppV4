/**
 * S233 (carril F) — SONDAS de dos sellos que ningun carril cubria (inventario
 * por lectura), corridas con el motor REAL, el adapter REAL de notas y la
 * `BibleDatabase` REAL (node:sqlite), con las reglas de hoy y con la LWW
 * emulada (`firestore.rules.draft`, `lwwOk`: la nube niega un `updatedAt`
 * menor que el de su copia).
 *
 *  - N1: la fila `vnote:` que escribe el pliegue de arranque
 *    (`migrateNotesToVerseKeys` → `foldVerseNotes` → `mergeVerseNotes` →
 *    `pushNotesFold` → `queueWrites`). Al unir textos se sellaba con
 *    `bumpTo` («ahora») aunque la fila del versiculo que reemplaza llevara un
 *    reloj mayor (el otro aparato, +10 min).
 *  - N2: la misma fila, dentro del import de un respaldo.
 *  - N3: el restore con cuenta re-sella toda fila con el reloj de la
 *    restauracion (`nextRestoreClocks` / `restoreClocks`, «el respaldo gana»,
 *    la opcion B de `R9-126`), sin mirar el reloj de la copia de la nube.
 *  - CONTROL del carril B: el import en un aparato ya plegado, con relojes
 *    SANOS, y el texto mas nuevo del otro en un doc de id viejo.
 *
 * El arnes de Firestore (hasta la raya «S233») es el de
 * `s231-d2-sondas-sellos.test.ts` (lineas 30-652), sin cambios; el almacen
 * real (`jest.mock('@lib/database')`, los logros, `freshDevice`) es el de
 * `s192-r9-126-restaurar-a-la-cuenta.test.ts`. `S233_VER=1` imprime la foto
 * de cada fila.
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
  migrateNotesToVerseKeys,
  NOTES_VERSE_KEY_FLAG,
  __resetNotesFoldedForTests,
} from '../src/lib/sync/adapters/notes';
import {highlightsSyncAdapter} from '../src/lib/sync/adapters/highlights';
import {LOCAL_STORE_OWNER_KEY} from '../src/lib/sync/localStoreOwner';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';
import {mergeVerseNotes} from '../src/lib/notes/verseNoteKey';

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
// S233 — los ayudantes de las sondas
// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Data = Record<string, unknown>;
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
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
      filas.map(f => [f.id, `${f.note}@${s(Date.parse(f.updated_at))}`]),
    ),
    nube: Object.fromEntries(ids.map(id => [id, nota(collN(uid).__cloud(id))])),
    cola: engine
      .__getQueueForTests()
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
      .filter(a => a.path === PATH_N(uid))
      .map(a => `${a.id}@${s(a.updatedAt)}:${a.result || 'en-vuelo'}`),
  };
}

const out = (titulo: string, o: unknown): void => {
  if (process.env.S233_VER !== '1') return;
  process.stdout.write(`\n[s233] ${titulo}\n${JSON.stringify(o, null, 1)}\n`);
};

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
// N1 — el pliegue de arranque, con la fila `vnote:` +10 min
// =============================================================

/**
 * El telefono tiene, sin plegar (la app recien actualizada), la fila
 * `vnote:` que el otro aparato (ya plegado, reloj +10 min) escribio, y una
 * nota suya de id viejo (de antes de `R9-51`), con otro texto. Las dos estan
 * en la nube. Corre el pliegue real de arranque.
 */
async function pliegueConVnoteAdelantada(
  uid: string,
  lww: boolean,
  orden: 'motor-primero' | 'pliegue-primero',
) {
  mockRuleLww = lww;
  const T = Date.now();
  const FUT = T + 10 * MIN;
  enNube(uid, VNOTE, notaRemota('la del otro', FUT));
  enNube(uid, 'nota-mia', notaRemota('la mia', T - HOUR));
  await bibleDB.applyRemoteNote(notaLocal(VNOTE, 'la del otro', FUT), false);
  await bibleDB.applyRemoteNote(
    notaLocal('nota-mia', 'la mia', T - HOUR),
    false,
  );
  let engine: SyncEngine;
  if (orden === 'motor-primero') {
    engine = await telefono(uid, T - 5 * MIN);
    await migrateNotesToVerseKeys();
  } else {
    // El pliegue corre al arrancar la app, con el motor creado y parado
    // (su `start()` espera a auth): lo encola para el dueno del almacen.
    await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('notes', uid),
      String(T - 5 * MIN),
    );
    engine = new SyncEngine();
    engine.register(notesSyncAdapter as never);
    setSyncEngine(engine);
    await migrateNotesToVerseKeys();
    await settle();
    await engine.start(uid);
  }
  await settle(30);
  return {engine, T, FUT};
}

// N1 — CIERTO, MEDIDO en la 233, y peor de lo que inferia el inventario: el
// texto de la nota de id viejo se perdia en los DOS lados, callado (sin
// conflicto, sin `droppedWrites`, sin `lastError`), y no solo con la LWW.
// Antes del arreglo (la fila plegada con el sello de AHORA, por debajo de la
// `vnote:` +10 min que reemplaza):
//  - motor arrancado, reglas LWW: la fila plegada se niega, la copia de la
//    nube la explica y reemplaza la fila aqui («la del otro» @ +600 s); la
//    lapida de `nota-mia` sube (R9-940): «la mia» no queda en ningun lado;
//  - motor arrancado, reglas de hoy: sube y pisa la nube con un reloj menor;
//    aqui y en la nube estan los dos textos, el otro aparato lo ignora (se
//    queda con «la del otro»): divergencia; su proxima edicion lo borra;
//  - pliegue ANTES de `start()` (el orden real del arranque: el pliegue corre
//    en `ServicesProvider` y el `start()` espera a auth), con las DOS reglas:
//    la fila plegada ni se intenta subir. Al engancharse llega la copia
//    +10 min, mas nueva que la entrada en cola: gana la copia, aqui se
//    reemplaza la fila y la entrada sale. Solo sube la lapida: «la mia»
//    perdida en los dos lados, con las reglas de hoy.
// ARREGLO (`mergeVerseNotes`, `foldClock`): la fila plegada se sella con
// `nextUpdatedAt` sobre el reloj mas nuevo del grupo cuando ese reloj va por
// delante de `bumpTo`. Ahora sube con FUT + 1 (@ +600 s) en las cuatro
// variantes y la nube la toma: los dos textos aqui y en la nube. A 1 ms de
// la copia que reemplaza levanta un conflicto «mio / suyo» (la consecuencia
// aceptada del sello, `detail/S230-reglas-lww.md` §3: ruidoso, no pierde
// nada): en el OTRO aparato siempre (su «suyo» es la fila plegada), y en este
// cuando el pliegue corrio antes de `start()` (la copia +10 min llega con la
// fila plegada ya en cola; la cola sube igual).
describe('N1 — el pliegue de arranque une textos sobre una fila `vnote:` con el reloj +10 min', () => {
  it.each([
    ['reglas de hoy', false, 'motor-primero'],
    ['reglas LWW', true, 'motor-primero'],
    ['reglas de hoy', false, 'pliegue-primero'],
    ['reglas LWW', true, 'pliegue-primero'],
  ] as const)(
    'S233 N1 — %s (LWW: %s), %s: la fila plegada sale con FUT + 1; los dos textos quedan aqui y en la nube, y el otro aparato los ve en un conflicto',
    async (_n, lww, orden) => {
      const uid = `u-n1-${lww}-${orden}`;
      const {engine, T, FUT} = await pliegueConVnoteAdelantada(uid, lww, orden);
      const ids = [VNOTE, 'nota-mia'];
      const antes = foto(engine, uid, T, ids);
      await reintentar(engine, 2);
      const despues = foto(engine, uid, T, ids);
      const reloj = Date.parse(
        (
          sqlite.raw
            .prepare('SELECT updated_at FROM notes WHERE id = ?')
            .get(VNOTE) as {updated_at: string}
        ).updated_at,
      );
      engine.stop();
      await settle();
      const otroAparato = await elOtro(uid, {
        [VNOTE]: notaRemota('la del otro', FUT),
      });
      out(`N1 ${_n} ${orden}`, {antes, despues, otroAparato});
      const plegada = 'la mia\n\nla del otro';
      const esperado = {
        local: {[VNOTE]: `${plegada}@600`},
        nube: {[VNOTE]: `${plegada}@600`, 'nota-mia': 'LAPIDA@0'},
        cola: [],
        conflictos:
          orden === 'pliegue-primero'
            ? [`${VNOTE}: mio=${plegada}@600 suyo=la del otro@600`]
            : [],
        droppedWrites: 0,
        lastError: null,
        sets: expect.arrayContaining([`${VNOTE}@600:ok`, 'nota-mia@0:ok']),
      };
      expect({antes, despues, otroAparato}).toEqual({
        antes: esperado,
        despues: esperado,
        otroAparato: {
          [VNOTE]: 'la del otro',
          conflictos: [`${VNOTE}: mio=la del otro suyo=${plegada}`],
        },
      });
      expect(antes.sets).toHaveLength(2);
      expect(reloj).toBe(FUT + 1);
    },
  );
});

// =============================================================
// N3 — el restore con cuenta, con la copia de la nube +10 min
// =============================================================

/** Lo que `importBackup` devuelve cuando escribio todo: exito, sin avisos. */
const EXITO = {
  formatVersion: 2,
  restoredSections: ['favorites', 'notes', 'highlights', 'memoryDeck'],
  failedSections: [],
  asyncStorageWriteFailed: false,
};

/** Lo que el import de `notas` deja: lo que devuelve, la foto antes y
 *  despues de dos esperas de 1 h, y lo que tiene el otro aparato (que se
 *  engancha despues con `suCopia` bajo `VNOTE`). */
async function restaurar(
  uid: string,
  lww: boolean,
  nube: Record<string, Data>,
  notas: Array<{id: string; note: string; updatedAt: number}>,
  T: number,
  suCopia?: Data,
) {
  mockRuleLww = lww;
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  for (const [id, d] of Object.entries(nube)) {
    enNube(uid, id, d);
    await bibleDB.applyRemoteNote(
      notaLocal(id, String(d.note), d.updatedAt as number),
      true,
    );
  }
  const engine = await telefono(uid, T - 30 * MIN);
  const res = await importBackup(respaldo(notas));
  await settle(30);
  const ids = [...new Set([VNOTE, ...notas.map(n => n.id)])];
  const antes = foto(engine, uid, T, ids);
  await reintentar(engine, 2);
  const despues = foto(engine, uid, T, ids);
  engine.stop();
  await settle();
  const otroAparato = suCopia
    ? await elOtro(uid, {[VNOTE]: suCopia})
    : undefined;
  return {res, antes, despues, otroAparato};
}

// N3 — CIERTO, MEDIDO en la 233 (el inventario lo inferia). El restore con
// cuenta re-sella la fila con el reloj de la restauracion («ahora»,
// `nextRestoreClocks`: la opcion B de `R9-126`, «a la cuenta»), sin mirar el
// de la copia de la nube. Con la copia de la nube +10 min:
//  - reglas LWW: la escritura restaurada se niega, la copia de la nube la
//    explica (mas nueva que lo negado), sale de la cola SIN aviso y reemplaza
//    aqui lo restaurado. `importBackup` devuelve exito con «notes» restaurada:
//    el restore pierde ese doc, callado. Sigue asi tras dos esperas de 1 h;
//  - reglas de hoy: sube, pisa la nube con un reloj menor; el otro aparato lo
//    ignora (se queda con lo suyo): la pieza (2) de `R9-126`, abierta desde
//    la 192 («el reloj del otro aparato adelantado mas de 30 s», BUGS.md).
// CONTROL: con la copia de la nube sana (- 1 h) y la LWW, el restore gana en
// los tres lados: el arnes deja pasar un restore.
// R9-949 (S234) — ARREGLADO («que el respaldo gane igual», Victor): cada doc
// se sella un paso por encima de lo que el telefono sabe de el (el motor y la
// fila que el import reemplaza). Aqui la copia +10 min esta en la tienda sin
// marca del motor (escrita antes de arrancar): la fuente es la FILA. Con las
// dos reglas lo restaurado sube con FUT + 1 (@600) y gana aqui y en la nube;
// el otro aparato, a 1 ms de su copia, levanta el conflicto «mio / suyo» (la
// consecuencia aceptada, `detail/S230-reglas-lww.md` §3: ruido, no perdida).
describe('N3 — el restore con cuenta re-sella con el reloj de la restauracion, sin mirar el de la nube', () => {
  const restaurado = {
    local: {[VNOTE]: 'W: del respaldo@0'},
    nube: {[VNOTE]: 'W: del respaldo@0'},
    cola: [],
    conflictos: [],
    droppedWrites: 0,
    lastError: null,
    sets: [`${VNOTE}@0:ok`],
  };
  const ganaIgual = {
    local: {[VNOTE]: 'W: del respaldo@600'},
    nube: {[VNOTE]: 'W: del respaldo@600'},
    cola: [],
    conflictos: [],
    droppedWrites: 0,
    lastError: null,
    sets: [`${VNOTE}@600:ok`],
  };

  it.each([
    ['reglas LWW', true],
    ['reglas de hoy', false],
  ] as const)(
    'R9-949 (S234): N3, %s, la copia de la nube +10 min sin marca del motor: lo restaurado sube con FUT + 1 y gana aqui y en la nube; el otro aparato lo ve en un conflicto',
    async (_n, lww) => {
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const r = await restaurar(
        `u-n3-${lww}`,
        lww,
        {[VNOTE]: notaRemota('N: de la nube', FUT)},
        [{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}],
        T,
        notaRemota('N: de la nube', FUT),
      );
      out(`N3 ${_n}`, r);
      expect(r).toEqual({
        res: EXITO,
        antes: ganaIgual,
        despues: ganaIgual,
        otroAparato: {
          [VNOTE]: 'N: de la nube',
          conflictos: [`${VNOTE}: mio=N: de la nube suyo=W: del respaldo`],
        },
      });
    },
  );

  it('CONTROL S233 N3, reglas LWW, la copia de la nube sana (- 1 h): el restore gana aqui, en la nube y en el otro aparato', async () => {
    const T = Date.now();
    const r = await restaurar(
      'u-n3-control',
      true,
      {[VNOTE]: notaRemota('N: de la nube', T - HOUR)},
      [{id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY}],
      T,
      notaRemota('N: de la nube', T - HOUR),
    );
    out('N3 CONTROL', r);
    expect(r).toEqual({
      res: EXITO,
      antes: restaurado,
      despues: restaurado,
      otroAparato: {[VNOTE]: 'W: del respaldo', conflictos: []},
    });
  });
});

// =============================================================
// N2 — el pliegue dentro del import, con la copia de la nube +10 min
// =============================================================

// N2 — la misma familia que N3, MEDIDO: el respaldo trae dos notas del
// versiculo (la `vnote:` y una de id viejo) y el import las pliega
// (`foldVerseNotesInTransaction` con `bumpTo` = el reloj de la
// restauracion). SIN cuenta las filas conservan el reloj del archivo y
// `bumpTo` es «ahora»; una fila del archivo adelantada lleva la fila plegada
// a su reloj + 1 (fila «SIN cuenta»). Antes de `R9-949`, CON cuenta, la fila
// plegada salia con el reloj de la restauracion (@0): con la LWW se negaba
// como en N3 y la lapida del id viejo subia (los dos textos del respaldo, en
// ningun lado); con las reglas de hoy pisaba la nube por debajo de la copia.
// R9-949 (S234) — ARREGLADO: el piso de cada nota del archivo es tambien el
// de su `vnote:` (la fila +10 min que el import reemplaza), asi que las dos
// van por encima de FUT y la fila plegada (`foldClock`, la mas nueva del
// grupo + 1) tambien: gana aqui y en la nube con las dos reglas.
describe('N2 — el pliegue dentro del import (un respaldo con dos notas del versiculo), la nube +10 min', () => {
  const notas = (T: number) => [
    {id: VNOTE, note: 'W: del respaldo', updatedAt: T - DAY},
    {id: 'nota-vieja', note: 'W: la de id viejo', updatedAt: T - 2 * DAY},
  ];

  it.each([
    ['reglas LWW', true],
    ['reglas de hoy', false],
  ] as const)(
    'R9-949 (S234): N2, %s: la fila plegada sube por encima de la `vnote:` +10 min y gana aqui y en la nube; la lapida del id viejo tambien sube',
    async (_n, lww) => {
      const T = Date.now();
      const FUT = T + 10 * MIN;
      const r = await restaurar(
        `u-n2-${lww}`,
        lww,
        {[VNOTE]: notaRemota('N: de la nube', FUT)},
        notas(T),
        T,
      );
      out(`N2 ${_n}`, r);
      const plegada = 'W: la de id viejo\n\nW: del respaldo';
      const ganaIgual = {
        local: {[VNOTE]: `${plegada}@600`},
        nube: {[VNOTE]: `${plegada}@600`, 'nota-vieja': 'LAPIDA@0'},
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
        sets: [`${VNOTE}@600:ok`, 'nota-vieja@0:ok'],
      };
      expect(r).toEqual({
        res: EXITO,
        antes: ganaIgual,
        despues: ganaIgual,
        otroAparato: undefined,
      });
      // La fila plegada, por encima de la copia que reemplaza.
      const reloj = Date.parse(
        (
          sqlite.raw
            .prepare('SELECT updated_at FROM notes WHERE id = ?')
            .get(VNOTE) as {updated_at: string}
        ).updated_at,
      );
      expect(reloj).toBeGreaterThan(FUT);
    },
  );

  it('S233 N2, SIN cuenta: las filas conservan el reloj del archivo y el pliegue usa «ahora»; con una `vnote:` del archivo +10 min, la fila plegada sale con FUT + 1 (el arreglo de N1)', async () => {
    await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
    const T = Date.now();
    const FUT = T + 10 * MIN;
    // Sin motor ni dueño del almacen: `queueAccount` no da cuenta, las filas
    // no se re-sellan y nada se encola (`restoredAt` null: `bumpTo` = ahora).
    setSyncEngine(null);
    const res = await importBackup(
      respaldo([
        {id: VNOTE, note: 'del otro', updatedAt: FUT},
        {id: 'nota-vieja', note: 'la mia', updatedAt: T - DAY},
      ]),
    );
    expect(res).toEqual(EXITO);
    expect(
      sqlite.raw
        .prepare('SELECT id, note, updated_at FROM notes ORDER BY id')
        .all(),
    ).toEqual([
      {id: VNOTE, note: 'la mia\n\ndel otro', updated_at: iso(FUT + 1)},
    ]);
  });
});

// =============================================================
// CONTROL del carril B — el import en un aparato ya plegado
// =============================================================

// Pedido del carril B (S233): en un aparato ya plegado, el doc de id viejo
// que un aparato con la app vieja reescribio («del otro v2») llega y se
// pliega en la `vnote:` local, sin subir (`applyRemoteNote`). Despues se
// importa un respaldo de antes que trae ese id viejo con «del otro v1». El
// import borra las notas locales, escribe las del archivo y las pliega: «del
// otro v2» no queda en ninguna fila local, y la lapida del id viejo sube.
// MEDIDO: con relojes SANOS (el id viejo - 10 min) ya pasa, con las reglas de
// hoy y con la LWW: «del otro v2» se borra en todos lados, tambien en el
// aparato que lo escribio (la lapida, con el reloj de ahora, le gana a una
// copia de hace 10 min sin R9-940). Con el id viejo +10 min, R9-940 la sella
// con FUT + 1 (@600) y da lo mismo, sin conflicto en el otro aparato. R9-940 en
// esta puerta solo IGUALA el caso adelantado al sano: no es una regresion de
// R9-940. Es «el respaldo gana» doc por doc (la opcion B de `R9-126`): el
// archivo trae v1 de ese doc y gana a la v2 mas nueva del otro.
describe('CONTROL (carril B) — el import en un aparato ya plegado: el texto mas nuevo del otro en un doc de id viejo', () => {
  it.each([
    ['reglas de hoy, relojes sanos (- 10 min)', false, -10 * MIN, '@-600', 0],
    ['reglas LWW, relojes sanos (- 10 min)', true, -10 * MIN, '@-600', 0],
    ['reglas de hoy, el id viejo + 10 min', false, 10 * MIN, '@600', 600],
    ['reglas LWW, el id viejo + 10 min', true, 10 * MIN, '@600', 600],
  ] as const)(
    'CONTROL S233 B — %s: «del otro v2» se borra en todos lados; el import lo da por restaurado',
    async (_n, lww, desfase, plegadoEn, lapidaEn) => {
      mockRuleLww = lww;
      const uid = `u-b-${lww}-${desfase}`;
      await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
      const T = Date.now();
      enNube(uid, VNOTE, notaRemota('la mia', T - 2 * HOUR));
      enNube(uid, 'nota-otro', notaRemota('del otro v2', T + desfase));
      await bibleDB.applyRemoteNote(
        notaLocal(VNOTE, 'la mia', T - 2 * HOUR),
        true,
      );
      // Al engancharse, el doc de id viejo llega y se pliega aqui (sin subir).
      const engine = await telefono(uid, T - 30 * MIN);
      const ids = [VNOTE, 'nota-otro'];
      const plegado = foto(engine, uid, T, ids);
      const res = await importBackup(
        respaldo([
          {id: VNOTE, note: 'la mia', updatedAt: T - 2 * DAY},
          {id: 'nota-otro', note: 'del otro v1', updatedAt: T - 3 * DAY},
        ]),
      );
      await settle(30);
      const antes = foto(engine, uid, T, ids);
      await reintentar(engine, 2);
      const despues = foto(engine, uid, T, ids);
      engine.stop();
      await settle();
      // El aparato con la app vieja, que escribio «del otro v2».
      const otroAparato = await elOtro(uid, {
        'nota-otro': notaRemota('del otro v2', T + desfase),
      });
      out(`B ${_n}`, {
        plegado: plegado.local,
        res,
        antes,
        despues,
        otroAparato,
      });
      // El otro aparato toma la lapida (sin conflicto, tambien a 1 ms de su
      // copia +10 min) y la `vnote:` restaurada: «del otro v2» tampoco alli.
      expect(otroAparato).toEqual({
        [VNOTE]: 'del otro v1\n\nla mia',
        conflictos: [],
      });
      expect(plegado.local).toEqual({
        [VNOTE]: `la mia\n\ndel otro v2${plegadoEn}`,
      });
      expect(plegado.sets).toEqual([]);
      // R9-949 (S234) — con el id viejo + 10 min, la `vnote:` local que el
      // import reemplaza ya lleva FUT (el pliegue de «del otro v2»): la fila
      // restaurada se sella un paso por encima de ella (@600), igual que su
      // lapida. Antes, @0. El resultado no cambia: «del otro v2» se borra.
      const fin = {
        local: {[VNOTE]: `del otro v1\n\nla mia@${lapidaEn}`},
        nube: {
          [VNOTE]: `del otro v1\n\nla mia@${lapidaEn}`,
          'nota-otro': `LAPIDA@${lapidaEn}`,
        },
        cola: [],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
        sets: [`${VNOTE}@${lapidaEn}:ok`, `nota-otro@${lapidaEn}:ok`],
      };
      expect({res, antes, despues}).toEqual({
        res: EXITO,
        antes: fin,
        despues: fin,
      });
    },
  );
});

// =============================================================
// S233, verificacion de cierre de R9-948 (`foldClock`)
// =============================================================

describe('VERIFICACION S233 — R9-948: `foldClock` en el borde y fuera del rango de Date', () => {
  const fila = (id: string, note: string, updatedAt: string) => ({
    id,
    book: 'John',
    chapter: 3,
    verse: 16,
    text: J316,
    note,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt,
  });

  // El import CON cuenta: la fila mas nueva del respaldo lleva el reloj de
  // la restauracion (`restoreClocks`: la mas nueva toma `top`) y `bumpTo` es
  // ese mismo reloj. Un reloj IGUAL no se pasa: la fila plegada lleva
  // `bumpTo`, no `bumpTo` + 1. Mata el mutante `>=` en vez de `>`, que la
  // mutacion de cierre dejo VIVO (las filas del import miran el reloj en
  // minutos).
  it('R9-948 (S233): la fila mas nueva con el reloj IGUAL a `bumpTo` (el import con cuenta): la fila plegada lleva `bumpTo`, sin + 1', () => {
    const top = '2026-12-16T12:00:00.000Z';
    const merged = mergeVerseNotes(
      [
        fila(VNOTE, 'la del versiculo', top),
        fila('nota-vieja', 'la de id viejo', '2026-12-16T11:59:59.999Z'),
      ],
      top,
    );
    expect(merged?.row.note).toBe('la del versiculo\n\nla de id viejo');
    expect(merged?.row.updatedAt).toBe(top);
  });

  // R9-948 (S233, Duet D12-F4): la fila mas nueva del grupo se busca en
  // milisegundos, no por el texto del reloj. Un archivo puede traer otra zona
  // horaria: «08:00-05:00» (13:00 Z) es MAS nueva que «12:00 Z», pero su
  // texto es menor. Comparando textos, el pliegue se sellaba sobre 12:00 Z,
  // por DEBAJO de la otra fila del grupo.
  it('R9-948 (S233): el reloj de una fila con otra zona horaria cuenta por su hora, no por su texto: el pliegue va un paso por delante de la mas nueva de verdad', () => {
    const merged = mergeVerseNotes(
      [
        fila(VNOTE, 'la del versiculo', '2026-12-16T12:00:00.000Z'),
        fila('nota-vieja', 'la de id viejo', '2026-12-16T08:00:00.000-05:00'),
      ],
      '2026-12-16T10:00:00.000Z',
    );
    expect(merged?.row.updatedAt).toBe('2026-12-16T13:00:00.001Z');
  });

  // R9-948 (S233, verificacion): `foldClock` sobre un reloj fuera del rango
  // de `Date`. El import SIN cuenta deja las filas con el reloj del archivo,
  // y `coerceNoteRow` toma cualquier texto como `updatedAt`. Una nota con
  // «9999999999999999» (no es ISO: `toMillis` lo lee como numero, 1e16,
  // pasado el maximo de `Date`, 8,64e15) y otra nota del mismo versiculo con
  // otro texto: con la primera version de `foldClock`, `millisToIso` lanzaba
  // `RangeError` y `importBackup` entero RECHAZABA (antes de R9-948 el
  // pliegue llevaba `bumpTo` y el import terminaba). Ahora un reloj asi no
  // cuenta: la fila plegada lleva `bumpTo` y el import termina. Pide un
  // archivo que la app no escribe: uno editado a mano o roto.
  it('R9-948, el import SIN cuenta con una nota de reloj fuera del rango de Date («9999999999999999») y otro texto en el versiculo: el pliegue lleva `bumpTo` y el import termina', async () => {
    const ahora = new Date().toISOString();
    const plegada = mergeVerseNotes(
      [
        fila(VNOTE, 'del otro', '9999999999999999'),
        fila('nota-vieja', 'la mia', '2026-12-16T11:59:59.999Z'),
      ],
      ahora,
    );
    expect(plegada?.row.updatedAt).toBe(ahora);
    await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
    const T = Date.now();
    setSyncEngine(null);
    const archivo = respaldo([
      {id: VNOTE, note: 'del otro', updatedAt: T},
      {id: 'nota-vieja', note: 'la mia', updatedAt: T - DAY},
    ]);
    (archivo.bible.notes as Array<{updatedAt: string}>)[0].updatedAt =
      '9999999999999999';
    expect(await importBackup(archivo)).toEqual(EXITO);
    const filas = sqlite.raw
      .prepare('SELECT id, note FROM notes ORDER BY id')
      .all();
    expect(filas).toEqual([{id: VNOTE, note: expect.any(String)}]);
  });
});
