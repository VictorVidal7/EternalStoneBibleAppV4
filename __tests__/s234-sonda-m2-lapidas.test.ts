/**
 * S234 (carril M2) — SONDA, solo mide: las lapidas y el pliegue de notas
 * dentro de un restore CON cuenta, ante copias de la nube con el reloj
 * adelantado (`R9-949`, Duet D11-F1; `R9-940` para las lapidas en lote). Con
 * el motor REAL, los adapters REALES de notas y subrayados y la
 * `BibleDatabase` REAL (node:sqlite); con las reglas de hoy y con la LWW
 * emulada (`mockRuleLww`: la nube niega un `updatedAt` menor que el de su
 * copia).
 *
 *  - M2-1: una LAPIDA +10 min en la nube, sin fila local, y el respaldo
 *    re-crea ese doc (la nota `vnote:` y el subrayado, cuyo id es el
 *    versiculo).
 *  - M2-2: un aparato ya plegado, el doc de id viejo sin fila (plegado en la
 *    `vnote:`) y su copia +10 min en la nube.
 *  - M2-3: D11-F1, las lapidas del pliegue frente a las filas del mismo
 *    respaldo, con la fuente de la lapida de hoy y con `removedClocks`.
 *  - M2-E: los casos que salieron al medir.
 *
 * Las variantes «removedClocks» y «gana igual» son EMULADAS en la prueba
 * (sobre la instancia del motor, sin tocar `src/`): no son el arreglo, solo
 * miden que fuente daria que resultado.
 *
 * El arnes (hasta la raya «S234 M2») es el de
 * `s233-sondas-pliegue-restore.test.ts` (lineas 26-884, sin sus ayudantes de
 * notas sueltas). `S234_VER=1` imprime lo medido de cada fila.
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
import bibleDB, {BibleDatabase, type NotesFold} from '@lib/database';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {nextUpdatedAt, toMillis} from '../src/lib/sync/timeUtils';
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

// =============================================================
// S234 M2 — los ayudantes propios
// =============================================================

type Col = 'notes' | 'highlights';
const COLS: Col[] = ['notes', 'highlights'];
const collC = (uid: string, c: Col): Coll => {
  mockFirestoreFn().collection(`users/${uid}/${c}`);
  return mockCollections.get(`users/${uid}/${c}`) as Coll;
};
const SUB = 'John:3:16';
const VIEJA = 'nota-vieja';

const lapidaNota = (updatedAt: number): Data => ({
  ...notaRemota('(borrada)', updatedAt),
  deleted: true,
  deletedAt: updatedAt,
});
const subRemoto = (color: string, updatedAt: number): Data => ({
  verseId: SUB,
  bookId: 'John',
  chapter: 3,
  verse: 16,
  color,
  category: null,
  note: null,
  createdAt: updatedAt - DAY,
  updatedAt,
  deleted: false,
  deletedAt: null,
});
const lapidaSub = (updatedAt: number): Data => ({
  ...subRemoto('(borrado)', updatedAt),
  deleted: true,
  deletedAt: updatedAt,
});

/** El otro aparato (o uno con la app vieja) escribio el doc en la nube. */
function enLaNube(uid: string, c: Col, id: string, data: Data): void {
  collC(uid, c).__fire([
    {type: 'modified', doc: {id, exists: true, data: () => data}},
  ]);
}

/** Los relojes con nombre: `FUT` (+10 min), `FUT+1`, `ahora` (a menos de
 *  30 s de `T`: el reloj de la restauracion y lo que sella «ahora»), `nada`
 *  (0), o los segundos desde `T`. */
interface Anclas {
  T: number;
  FUT: number;
}
const nombre =
  (A: Anclas) =>
  (v: unknown): string | null => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    if (v === 0) return 'nada';
    if (v === A.FUT) return 'FUT';
    if (v === A.FUT + 1) return 'FUT+1';
    if (Math.abs(v - A.T) < 30_000) return 'ahora';
    return `${Math.round((v - A.T) / 1000)}s`;
  };

/** Un doc o una entrada, en corto: `texto@reloj` o `LAPIDA@reloj`. */
const valor =
  (A: Anclas) =>
  (d: unknown): string | null => {
    const o = d as Data | undefined | null;
    if (!o) return null;
    const t = nombre(A)(o.updatedAt);
    if (o.deleted === true) return `LAPIDA@${t}`;
    return `${String(typeof o.note === 'string' ? o.note : o.color)}@${t}`;
  };

/** El telefono: el motor real con los adapters reales de notas y
 *  subrayados, la cuenta ya sincronizada hasta `cursor`. */
async function telefonoM2(uid: string, cursor: number): Promise<SyncEngine> {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  for (const c of COLS) {
    await AsyncStorage.setItem(cursorStorageKey(c, uid), String(cursor));
  }
  const engine = motorNuevo();
  await engine.start(uid);
  await settle(30);
  return engine;
}

function motorNuevo(): SyncEngine {
  const engine = new SyncEngine();
  engine.register(notesSyncAdapter as never);
  engine.register(highlightsSyncAdapter as never);
  setSyncEngine(engine);
  return engine;
}

/** La fila local de un doc, en corto (null si no hay). */
function filaLocal(A: Anclas, c: Col, id: string): string | null {
  const n = nombre(A);
  if (c === 'notes') {
    const f = sqlite.raw
      .prepare('SELECT note, updated_at FROM notes WHERE id = ?')
      .get(id) as {note: string; updated_at: string} | undefined;
    return f ? `${f.note}@${n(Date.parse(f.updated_at))}` : null;
  }
  const f = sqlite.raw
    .prepare('SELECT color, updated_at FROM highlights WHERE verse_id = ?')
    .get(id) as {color: string; updated_at: number} | undefined;
  return f ? `${f.color}@${n(f.updated_at)}` : null;
}

/** Lo privado del motor que la sonda lee (solo lectura). */
interface Privado {
  newestClockOf(c: string, id: string, d?: object): number;
  tombstoneAheadOf(c: string, id: string): number;
}

/** Que reloj da cada fuente del motor para el doc, y la fila local. */
function fuentes(engine: SyncEngine, A: Anclas, c: Col, id: string) {
  const p = engine as unknown as Privado;
  const n = nombre(A);
  return {
    fila: filaLocal(A, c, id),
    newestClockOf: n(p.newestClockOf(c, id)),
    newestKnownClock: n(engine.newestKnownClock(c, id)),
    tombstonesAhead: n(p.tombstoneAheadOf(c, id)),
  };
}

/** La foto: lo local, la nube, la cola, los conflictos y los `set()`. */
function fotoM2(engine: SyncEngine, uid: string, A: Anclas, ids: string[]) {
  const n = nombre(A);
  const v = valor(A);
  const notas = sqlite.raw
    .prepare('SELECT id, note, updated_at FROM notes ORDER BY id')
    .all() as Array<{id: string; note: string; updated_at: string}>;
  const subs = sqlite.raw
    .prepare(
      'SELECT verse_id, color, updated_at FROM highlights ORDER BY verse_id',
    )
    .all() as Array<{verse_id: string; color: string; updated_at: number}>;
  const st = engine.getState();
  return {
    local: Object.fromEntries([
      ...notas.map(f => [
        `notes/${f.id}`,
        `${f.note}@${n(Date.parse(f.updated_at))}`,
      ]),
      ...subs.map(f => [
        `highlights/${f.verse_id}`,
        `${f.color}@${n(f.updated_at)}`,
      ]),
    ]),
    nube: Object.fromEntries(
      ids.map(k => {
        const [c, id] = k.split('|') as [Col, string];
        return [`${c}/${id}`, v(collC(uid, c).__cloud(id))];
      }),
    ),
    cola: engine
      .__getQueueForTests()
      .map(q => `${q.collection}/${q.id}=${v(q.data)} x${q.attempts}`),
    conflictos: engine
      .__getConflictsForTests()
      .map(
        c =>
          `${c.collection}/${c.docId}: mio=${v(c.localVersion)} suyo=${v(c.remoteVersion)}`,
      ),
    droppedWrites: st.droppedWrites,
    lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
    sets: mockSetAttempts
      .filter(a => a.path.startsWith(`users/${uid}/`))
      .map(
        a =>
          `${a.path.split('/')[2]}/${a.id}@${n(a.updatedAt)}:${a.result || 'en-vuelo'}`,
      ),
  };
}

/**
 * El OTRO aparato (de la misma cuenta) se engancha desde cero y recibe lo que
 * hay en la nube, con su copia local `copias`. El telefono ya esta parado (el
 * mock tiene un oyente por coleccion). Su propio AsyncStorage: el del
 * telefono se guarda y se repone. No guarda lapidas (como los adapters
 * reales): un doc que borro es un doc que no tiene.
 */
async function elOtroM2(
  uid: string,
  A: Anclas,
  copias: Partial<Record<Col, Record<string, Data>>>,
): Promise<Record<string, string | string[] | null>> {
  const v = valor(A);
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const tiendas = new Map<Col, Map<string, Data>>();
    const e = new SyncEngine();
    for (const c of COLS) {
      await AsyncStorage.setItem(cursorStorageKey(c, uid), '0');
      const tienda = new Map<string, Data>(Object.entries(copias[c] ?? {}));
      tiendas.set(c, tienda);
      e.register({
        collection: c,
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
        getMaterialFields: () =>
          c === 'notes' ? ['note', 'text'] : ['color', 'category', 'note'],
      } as never);
    }
    await e.start(uid);
    await settle(30);
    const conflictos = e
      .__getConflictsForTests()
      .map(
        c =>
          `${c.collection}/${c.docId}: mio=${v(c.localVersion)} suyo=${v(c.remoteVersion)}`,
      );
    e.stop();
    await settle();
    const out: Record<string, string | string[] | null> = {};
    for (const [c, tienda] of tiendas) {
      for (const [id, d] of tienda) out[`${c}/${id}`] = v(d);
    }
    out.conflictos = conflictos;
    return out;
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
}

/** Un respaldo con notas y subrayados de Juan 3:16 (lo demas, vacio). */
function respaldoM2(
  notas: Array<{id: string; note: string; updatedAt: number}>,
  subs: Array<{color: string; updatedAt: number}> = [],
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
      highlights: subs.map((h, i) => ({
        id: `highlight_${SUB}_${i}`,
        verse_id: SUB,
        book_id: 'John',
        chapter: 3,
        verse: 16,
        color: h.color,
        category: null,
        note: null,
        created_at: h.updatedAt - DAY,
        updated_at: h.updatedAt,
      })),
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

/** Lo que `importBackup` devuelve cuando escribio todo: exito, sin avisos. */
const EXITO = {
  formatVersion: 2,
  restoredSections: ['favorites', 'notes', 'highlights', 'memoryDeck'],
  failedSections: [],
  asyncStorageWriteFailed: false,
};

/**
 * De donde sale el reloj de la lapida del pliegue (y de las filas), EMULADO
 * sobre la instancia del motor durante el `queueRestored` del import:
 *  - `hoy`: el codigo de hoy (`data: {}`; `batchEntity` sobre `newestClockOf`
 *    del motor y del destino).
 *  - `rc-en-data`: `BackupService` pasaria `removedClocks` en `data`, como
 *    `pushNotesFold` (el maximo con lo de hoy).
 *  - `rc-solo`: la lapida sobre `removedClocks` SOLO (sin lo que el motor
 *    sabe del doc).
 *  - `gana-igual`: filas Y lapidas por encima de `newestKnownClock` (un paso
 *    por delante de lo que el motor conoce del doc; la fila, si su reloj de
 *    restauracion ya va por delante, lo conserva). Solo la cola: la fila
 *    local se queda con el reloj de la restauracion.
 */
type Variante = 'hoy' | 'rc-en-data' | 'rc-solo' | 'gana-igual';
type Escritura = {
  collection: string;
  id: string;
  data: object;
  deleted?: boolean;
};

async function importar(
  engine: SyncEngine,
  A: Anclas,
  payload: BackupPayload,
  variante: Variante,
) {
  const v = valor(A);
  const n = nombre(A);
  let fold: NotesFold | null = null;
  const origFold = bibleDB.foldVerseNotesInTransaction.bind(bibleDB);
  const spyFold = jest
    .spyOn(bibleDB, 'foldVerseNotesInTransaction')
    .mockImplementation(async bumpTo => {
      fold = await origFold(bumpTo);
      return fold;
    });
  const proto = SyncEngine.prototype as unknown as {
    batchEntity(this: SyncEngine, w: Escritura): object;
  };
  const inst = engine as unknown as {
    batchEntity?: (w: Escritura) => object;
    queueRestored?: SyncEngine['queueRestored'];
  };
  const origQR = engine.queueRestored.bind(engine);
  let enRestore = false;
  let alEncolar: string[] = [];
  inst.batchEntity = (w: Escritura) => {
    const hoy = proto.batchEntity.call(engine, w);
    if (!enRestore || variante === 'hoy' || variante === 'rc-en-data') {
      return hoy;
    }
    const propio = (w.data as {updatedAt?: unknown}).updatedAt;
    const suyo = typeof propio === 'number' ? propio : 0;
    if (variante === 'rc-solo') {
      if (!w.deleted) return hoy;
      return {...hoy, updatedAt: nextUpdatedAt(suyo)};
    }
    const sabido = engine.newestKnownClock(w.collection, w.id);
    if (w.deleted) {
      return {
        ...hoy,
        updatedAt: Math.max(
          (hoy as {updatedAt: number}).updatedAt,
          nextUpdatedAt(Math.max(sabido, suyo)),
        ),
      };
    }
    return {...hoy, updatedAt: sabido >= suyo ? nextUpdatedAt(sabido) : suyo};
  };
  inst.queueRestored = async (account: string, writes: Escritura[]) => {
    const f = fold as NotesFold | null;
    const ws =
      variante === 'rc-en-data' || variante === 'rc-solo'
        ? writes.map(w =>
            w.deleted
              ? {
                  ...w,
                  data: {updatedAt: toMillis(f?.removedClocks?.get(w.id))},
                }
              : w,
          )
        : writes;
    enRestore = true;
    let p: ReturnType<SyncEngine['queueRestored']>;
    try {
      p = origQR(account, ws);
    } finally {
      enRestore = false;
    }
    const q = await p;
    alEncolar = engine
      .__getQueueForTests()
      .map(e => `${e.collection}/${e.id}=${v(e.data)}`);
    return q;
  };
  try {
    const res = await importBackup(payload);
    const f = fold as NotesFold | null;
    return {
      res,
      removedClocks: Object.fromEntries(
        [...(f?.removedClocks ?? new Map<string, string>())].map(([id, c]) => [
          id,
          n(toMillis(c)),
        ]),
      ),
      alEncolar,
    };
  } finally {
    spyFold.mockRestore();
    delete inst.batchEntity;
    delete inst.queueRestored;
  }
}

/** Un caso: la nube antes de arrancar, el respaldo, la variante. */
interface Caso {
  uid: string;
  lww: boolean;
  variante: Variante;
  nube: Array<[Col, string, Data]>;
  notas: Array<{id: string; note: string; updatedAt: number}>;
  subs?: Array<{color: string; updatedAt: number}>;
  /** `viva`: el motor arrancado y enganchado (lo de siempre); `reiniciada`:
   *  parado y uno nuevo arrancado antes del import; `sin-sesion`: parado,
   *  uno nuevo SIN arrancar durante el import (el dueño del almacen, la
   *  cuenta), arrancado despues. */
  sesion?: 'viva' | 'reiniciada' | 'sin-sesion';
  /** `col|id` de los docs que se miran. */
  ids: string[];
  otro?: Partial<Record<Col, Record<string, Data>>>;
  /** Esperas de 1 h tras el import (2 si no se dice). */
  esperas?: number;
  /** Tambien lo que esta sobre el cursor ya esta aqui (como en `restaurar`
   *  de la 233): el oyente lo vuelve a traer igual. */
  todoPrevio?: boolean;
}

/** Lo medido en corto: `res` como `EXITO`, y `antes` (justo tras el
 *  import) solo si difiere de `despues` (tras dos esperas de 1 h). */
function resumen(r: Awaited<ReturnType<typeof correrCrudo>>) {
  const igual = JSON.stringify(r.antes) === JSON.stringify(r.despues);
  return {
    ...r,
    res: JSON.stringify(r.res) === JSON.stringify(EXITO) ? 'EXITO' : r.res,
    antes: igual ? 'igual' : r.antes,
  };
}

const out = (titulo: string, o: unknown): void => {
  if (process.env.S234_VER !== '1') return;
  process.stdout.write(`\n[s234] ${titulo}\n${JSON.stringify(o)}\n`);
};

async function correrCrudo(c: Caso, A: Anclas) {
  mockRuleLww = c.lww;
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  const piso = A.T - 30 * MIN;
  for (const [col, id, d] of c.nube) {
    enLaNube(c.uid, col, id, d);
    // Lo que la nube tiene por debajo del cursor ya esta aqui (llego en un
    // proceso anterior; el oyente no lo vuelve a traer): por el adapter real,
    // asi que un id viejo se pliega en la `vnote:`. Sin marca del motor.
    if (d.deleted === true) continue;
    if ((d.updatedAt as number) >= piso && c.todoPrevio !== true) continue;
    const adapter = col === 'notes' ? notesSyncAdapter : highlightsSyncAdapter;
    await adapter.applyRemoteUpsert(id, d as never);
  }
  let engine = await telefonoM2(c.uid, piso);
  const {local: plegado, conflictos: conflictosAlPlegar} = fotoM2(
    engine,
    c.uid,
    A,
    c.ids,
  );
  const sesion = c.sesion ?? 'viva';
  if (sesion !== 'viva') {
    engine.stop();
    await settle();
    engine = motorNuevo();
    await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, c.uid);
    if (sesion === 'reiniciada') {
      await engine.start(c.uid);
      await settle(30);
    }
  }
  const fuentesAntes = Object.fromEntries(
    c.ids.map(k => {
      const [col, id] = k.split('|') as [Col, string];
      return [`${col}/${id}`, fuentes(engine, A, col, id)];
    }),
  );
  const imp = await importar(
    engine,
    A,
    respaldoM2(c.notas, c.subs),
    c.variante,
  );
  if (sesion === 'sin-sesion') await engine.start(c.uid);
  await settle(30);
  const antes = fotoM2(engine, c.uid, A, c.ids);
  await reintentar(engine, c.esperas ?? 2);
  const despues = fotoM2(engine, c.uid, A, c.ids);
  engine.stop();
  await settle();
  const otroAparato = c.otro ? await elOtroM2(c.uid, A, c.otro) : undefined;
  return {
    plegado,
    conflictosAlPlegar,
    fuentes: fuentesAntes,
    removedClocks: imp.removedClocks,
    alEncolar: imp.alEncolar,
    res: imp.res as unknown,
    antes: antes as unknown,
    despues,
    otroAparato,
  };
}

async function correr(titulo: string, c: Caso, A: Anclas) {
  const r = resumen(await correrCrudo(c, A));
  out(titulo, r);
  return r;
}

const anclas = (): Anclas => {
  const T = Date.now();
  return {T, FUT: T + 10 * MIN};
};

type Sesion = 'viva' | 'reiniciada' | 'sin-sesion';
const LWW = true;
const HOY = false;

// =============================================================
// M2-1 — una lapida +10 min en la nube, sin fila local; el respaldo re-crea
// =============================================================

// MEDIDO (S234): fuentes del doc, sin fila: `newestClockOf` nada,
// `newestKnownClock` y `tombstonesAhead` FUT (tambien tras reiniciar; sin
// sesion, nada). Hoy la fila sale con «ahora»: con reglas de hoy pisa la
// lapida; con LWW se niega, sale callada, aqui se aplica la lapida (sin fila)
// y el import dice exito (sin sesion, ni un `set`). `gana-igual` (sobre
// `newestKnownClock`) gana en los tres lados, salvo sin sesion.
describe('M2-1 — una lapida +10 min en la nube, sin fila local, y el respaldo re-crea el doc', () => {
  it.each([
    ['notes', HOY, 'hoy', 'viva'],
    ['notes', LWW, 'hoy', 'viva'],
    ['highlights', HOY, 'hoy', 'viva'],
    ['highlights', LWW, 'hoy', 'viva'],
    ['notes', LWW, 'gana-igual', 'viva'],
    ['highlights', LWW, 'gana-igual', 'viva'],
    ['notes', LWW, 'hoy', 'reiniciada'],
    ['notes', LWW, 'gana-igual', 'reiniciada'],
    ['notes', LWW, 'hoy', 'sin-sesion'],
    ['notes', LWW, 'gana-igual', 'sin-sesion'],
  ] as const)(
    'S234 M2-1 — %s, LWW: %s, variante %s, sesion %s',
    async (col, lww, variante, sesion) => {
      const A = anclas();
      const id = col === 'notes' ? VNOTE : SUB;
      const clave = `1|${col}|${lww}|${variante}|${sesion}`;
      const r = await correr(
        clave,
        {
          uid: `u-m2-1-${col}-${lww}-${variante}-${sesion}`,
          lww,
          variante,
          sesion: sesion as Sesion,
          nube: [
            [col, id, col === 'notes' ? lapidaNota(A.FUT) : lapidaSub(A.FUT)],
          ],
          notas:
            col === 'notes'
              ? [{id: VNOTE, note: 'W: del respaldo', updatedAt: A.T - DAY}]
              : [],
          subs:
            col === 'highlights'
              ? [{color: 'green', updatedAt: A.T - DAY}]
              : [],
          ids: [`${col}|${id}`],
          otro: {},
        },
        A,
      );
      expect(r).toEqual(ESPERADO[clave]);
    },
  );
});

// =============================================================
// M2-2 — un aparato ya plegado; el doc de id viejo sin fila, +10 min en la nube
// =============================================================

// MEDIDO (S234): `nota-vieja` sin fila; `newestClockOf` FUT (la marca),
// `removedClocks` «ahora» (el reloj de la restauracion). Hoy la lapida sale
// con FUT + 1 y gana (tambien reiniciada). `rc-solo`: «ahora», negada en
// bucle, v2 sigue en la nube y en el otro. Sin sesion: «ahora», sale sin
// `set` al llegar v2, que se vuelve a plegar aqui: divergencia callada.
describe('M2-2 — un aparato ya plegado, el doc de id viejo sin fila y su copia +10 min en la nube', () => {
  it.each([
    [LWW, 'hoy', 'viva'],
    [HOY, 'hoy', 'viva'],
    [LWW, 'rc-solo', 'viva'],
    [LWW, 'gana-igual', 'viva'],
    [LWW, 'hoy', 'reiniciada'],
    [LWW, 'hoy', 'sin-sesion'],
    [HOY, 'hoy', 'sin-sesion'],
  ] as const)(
    'S234 M2-2 — LWW: %s, variante %s, sesion %s',
    async (lww, variante, sesion) => {
      const A = anclas();
      const clave = `2|${lww}|${variante}|${sesion}`;
      const r = await correr(
        clave,
        {
          uid: `u-m2-2-${lww}-${variante}-${sesion}`,
          lww,
          variante,
          sesion: sesion as Sesion,
          nube: [
            ['notes', VNOTE, notaRemota('la mia', A.T - 2 * HOUR)],
            ['notes', VIEJA, notaRemota('del otro v2', A.FUT)],
          ],
          notas: [
            {id: VNOTE, note: 'la mia', updatedAt: A.T - 2 * DAY},
            {id: VIEJA, note: 'del otro v1', updatedAt: A.T - 3 * DAY},
          ],
          ids: [`notes|${VNOTE}`, `notes|${VIEJA}`],
          otro: {notes: {[VIEJA]: notaRemota('del otro v2', A.FUT)}},
        },
        A,
      );
      expect(r).toEqual(ESPERADO[clave]);
    },
  );
});

// =============================================================
// M2-3 — D11-F1: las lapidas del pliegue frente a las filas del respaldo
// =============================================================

/** Que copias de la nube van por delante: las dos, solo la `vnote:`, solo
 *  la de id viejo. La otra, - 1 h. */
type Adelantadas = 'las-dos' | 'vnote' | 'vieja';

// MEDIDO (S234), D11-F1: con las dos copias adelantadas, hoy la lapida
// (FUT + 1) gana y la fila (ahora) pierde: «V» queda en ningun lado.
// `rc-en-data` = hoy. `rc-solo` solo las hace perder juntas si las dos van
// adelantadas (b: la lapida gana igual; c: se invierte). `gana-igual`
// (filas y lapidas sobre `newestKnownClock`): el respaldo gana entero en a, b
// y c; el otro aparato levanta un conflicto a 1 ms en la `vnote:`.
describe('M2-3 — D11-F1: un restore cuyas lapidas del pliegue y cuyas filas miran relojes distintos', () => {
  it.each([
    ['las-dos', LWW, 'hoy'],
    ['las-dos', HOY, 'hoy'],
    ['las-dos', LWW, 'rc-en-data'],
    ['las-dos', LWW, 'rc-solo'],
    ['las-dos', LWW, 'gana-igual'],
    ['vnote', LWW, 'hoy'],
    ['vnote', LWW, 'rc-solo'],
    ['vnote', LWW, 'gana-igual'],
    ['vieja', LWW, 'hoy'],
    ['vieja', LWW, 'rc-solo'],
    ['vieja', LWW, 'gana-igual'],
  ] as const)(
    'S234 M2-3 — adelantadas: %s, LWW: %s, variante %s',
    async (adelantadas, lww, variante) => {
      const A = anclas();
      const clave = `3|${adelantadas}|${lww}|${variante}`;
      const reloj = (quien: Adelantadas) =>
        adelantadas === 'las-dos' || adelantadas === quien ? A.FUT : A.T - HOUR;
      const nV = notaRemota('N: de la nube', reloj('vnote'));
      const nO = notaRemota('V: de la nube', reloj('vieja'));
      const r = await correr(
        clave,
        {
          uid: `u-m2-3-${adelantadas}-${lww}-${variante}`,
          lww,
          variante: variante as Variante,
          nube: [
            ['notes', VNOTE, nV],
            ['notes', VIEJA, nO],
          ],
          notas: [
            {id: VNOTE, note: 'W: del respaldo', updatedAt: A.T - DAY},
            {id: VIEJA, note: 'W: la de id viejo', updatedAt: A.T - 2 * DAY},
          ],
          ids: [`notes|${VNOTE}`, `notes|${VIEJA}`],
          // Un aparato con la app vieja, con los dos docs como estan.
          otro: {notes: {[VNOTE]: nV, [VIEJA]: nO}},
        },
        A,
      );
      expect(r).toEqual(ESPERADO[clave]);
    },
  );
});

// =============================================================
// M2-E — los casos que salieron al medir
// =============================================================

// MEDIDO (S234): `newestClockOf` nada, `newestKnownClock` FUT. Hoy con LWW
// la lapida (ahora) se niega una vez y sale callada: inofensivo.
describe('M2-E1 — el doc de id viejo es una LAPIDA +10 min en la nube y el respaldo lo trae', () => {
  it.each([
    [LWW, 'hoy'],
    [HOY, 'hoy'],
    [LWW, 'gana-igual'],
  ] as const)('S234 M2-E1 — LWW: %s, variante %s', async (lww, variante) => {
    const A = anclas();
    const clave = `E1|${lww}|${variante}`;
    const r = await correr(
      clave,
      {
        uid: `u-m2-e1-${lww}-${variante}`,
        lww,
        variante,
        nube: [
          ['notes', VNOTE, notaRemota('la mia', A.T - 2 * HOUR)],
          ['notes', VIEJA, lapidaNota(A.FUT)],
        ],
        notas: [
          {id: VNOTE, note: 'la mia', updatedAt: A.T - 2 * DAY},
          {id: VIEJA, note: 'W: la de id viejo', updatedAt: A.T - 3 * DAY},
        ],
        ids: [`notes|${VNOTE}`, `notes|${VIEJA}`],
        otro: {},
      },
      A,
    );
    expect(r).toEqual(ESPERADO[clave]);
  });
});

// La fila restaurada negada: sale callada (N3 de la 233) o se reintenta. Lo
// que cambia es si el motor vio la copia +10 min en ESTA sesion (la entrego
// el oyente) o ya estaba en la tienda (llego en un proceso anterior; el
// oyente la vuelve a traer igual). Con 9 esperas de 1 h (el tope de 8
// intentos).
describe('M2-E2 — la fila restaurada negada por la copia +10 min: sale callada o se reintenta hasta el tope', () => {
  it.each([
    ['una nota, la copia la trajo el oyente', 'una', false],
    ['una nota, la copia ya estaba en la tienda (N3)', 'una', true],
    ['D11-F1 las dos adelantadas, la copia la trajo el oyente', 'dos', false],
    [
      'D11-F1 las dos adelantadas, la copia ya estaba en la tienda',
      'dos',
      true,
    ],
  ] as const)('S234 M2-E2 — %s', async (_d, cuantas, todoPrevio) => {
    const A = anclas();
    const clave = `E2|${cuantas}|${todoPrevio}`;
    const nV = notaRemota('N: de la nube', A.FUT);
    const nO = notaRemota('V: de la nube', A.FUT);
    const r = await correr(
      clave,
      {
        uid: `u-m2-e2-${cuantas}-${todoPrevio}`,
        lww: LWW,
        variante: 'hoy',
        todoPrevio,
        esperas: 9,
        nube:
          cuantas === 'una'
            ? [['notes', VNOTE, nV]]
            : [
                ['notes', VNOTE, nV],
                ['notes', VIEJA, nO],
              ],
        notas:
          cuantas === 'una'
            ? [{id: VNOTE, note: 'W: del respaldo', updatedAt: A.T - DAY}]
            : [
                {id: VNOTE, note: 'W: del respaldo', updatedAt: A.T - DAY},
                {
                  id: VIEJA,
                  note: 'W: la de id viejo',
                  updatedAt: A.T - 2 * DAY,
                },
              ],
        ids:
          cuantas === 'una'
            ? [`notes|${VNOTE}`]
            : [`notes|${VNOTE}`, `notes|${VIEJA}`],
        otro: {
          notes: cuantas === 'una' ? {[VNOTE]: nV} : {[VNOTE]: nV, [VIEJA]: nO},
        },
      },
      A,
    );
    expect(r).toEqual(ESPERADO[clave]);
  });
});

/** Lo MEDIDO por fila (S234, dos corridas iguales), como JSON: la clave es
 *  la de la fila. Los relojes van con nombre (ver `nombre`). */
const MEDIDO: Record<string, string> = {
  '1|notes|false|hoy|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: del respaldo@ahora"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: del respaldo@ahora", "conflictos": []}}',
  '1|notes|true|hoy|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {}, "nube": {"notes/vnote:John:3:16": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"conflictos": []}}',
  '1|highlights|false|hoy|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"highlights/John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["highlights/John:3:16=green@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"highlights/John:3:16": "green@ahora"}, "nube": {"highlights/John:3:16": "green@ahora"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["highlights/John:3:16@ahora:ok"]}, "otroAparato": {"highlights/John:3:16": "green@ahora", "conflictos": []}}',
  '1|highlights|true|hoy|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"highlights/John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["highlights/John:3:16=green@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {}, "nube": {"highlights/John:3:16": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["highlights/John:3:16@ahora:negada-vieja"]}, "otroAparato": {"conflictos": []}}',
  '1|notes|true|gana-igual|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1"}, "nube": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1", "conflictos": []}}',
  '1|highlights|true|gana-igual|viva':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"highlights/John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["highlights/John:3:16=green@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"highlights/John:3:16": "green@FUT+1"}, "nube": {"highlights/John:3:16": "green@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["highlights/John:3:16@FUT+1:ok"]}, "otroAparato": {"highlights/John:3:16": "green@FUT+1", "conflictos": []}}',
  '1|notes|true|hoy|reiniciada':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {}, "nube": {"notes/vnote:John:3:16": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"conflictos": []}}',
  '1|notes|true|gana-igual|reiniciada':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1"}, "nube": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: del respaldo@FUT+1", "conflictos": []}}',
  '1|notes|true|hoy|sin-sesion':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {}, "nube": {"notes/vnote:John:3:16": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": []}, "otroAparato": {"conflictos": []}}',
  '1|notes|true|gana-igual|sin-sesion':
    '{"plegado": {}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {}, "nube": {"notes/vnote:John:3:16": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": []}, "otroAparato": {"conflictos": []}}',
  '2|true|hoy|viva':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|false|hoy|viva':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|true|rc-solo|viva':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "del otro v2@FUT"}, "cola": ["notes/nota-vieja=LAPIDA@ahora x1"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "del otro v2@FUT"}, "cola": ["notes/nota-vieja=LAPIDA@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:negada-vieja", "notes/nota-vieja@ahora:negada-vieja", "notes/nota-vieja@ahora:negada-vieja"]}, "otroAparato": {"notes/nota-vieja": "del otro v2@FUT", "notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|true|gana-igual|viva':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|true|hoy|reiniciada':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|true|hoy|sin-sesion':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia\\n\\ndel otro v2@FUT"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "del otro v2@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok"]}, "otroAparato": {"notes/nota-vieja": "del otro v2@FUT", "notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '2|false|hoy|sin-sesion':
    '{"plegado": {"notes/vnote:John:3:16": "la mia\\n\\ndel otro v2@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia\\n\\ndel otro v2@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=del otro v1\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia\\n\\ndel otro v2@FUT"}, "nube": {"notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "notes/nota-vieja": "del otro v2@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok"]}, "otroAparato": {"notes/nota-vieja": "del otro v2@FUT", "notes/vnote:John:3:16": "del otro v1\\n\\nla mia@ahora", "conflictos": []}}',
  '3|las-dos|true|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@FUT+1 x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@FUT+1:ok", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  '3|las-dos|false|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  '3|las-dos|true|rc-en-data':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@FUT+1 x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@FUT+1:ok", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  '3|las-dos|true|rc-solo':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@ahora x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x3", "notes/nota-vieja=LAPIDA@ahora x1"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT", "conflictos": []}}',
  '3|las-dos|true|gana-igual':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@FUT+1", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@FUT+1"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@FUT+1", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@FUT+1:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": ["notes/vnote:John:3:16: mio=N: de la nube@FUT suyo=W: la de id viejo\\n\\nW: del respaldo@FUT+1"]}}',
  '3|vnote|true|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@-3600s"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@ahora x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@ahora"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@ahora:ok", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  '3|vnote|true|rc-solo':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@-3600s"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@ahora x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@ahora"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@ahora:ok", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  '3|vnote|true|gana-igual':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@FUT+1", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@FUT+1"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@FUT+1", "notes/nota-vieja": "LAPIDA@ahora"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@FUT+1:ok", "notes/nota-vieja@ahora:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": ["notes/vnote:John:3:16: mio=N: de la nube@FUT suyo=W: la de id viejo\\n\\nW: del respaldo@FUT+1"]}}',
  '3|vieja|true|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "conflictos": []}}',
  '3|vieja|true|rc-solo':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/nota-vieja=LAPIDA@ahora x1"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/nota-vieja=LAPIDA@ahora x3"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:negada-vieja", "notes/nota-vieja@ahora:negada-vieja", "notes/nota-vieja@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "V: de la nube@FUT", "conflictos": []}}',
  '3|vieja|true|gana-igual':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora", "conflictos": []}}',
  'E1|true|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "la mia@-7200s"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia@-7200s", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "conflictos": []}}',
  'E1|false|hoy':
    '{"plegado": {"notes/vnote:John:3:16": "la mia@-7200s"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia@-7200s", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@ahora"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@ahora:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "conflictos": []}}',
  'E1|true|gana-igual':
    '{"plegado": {"notes/vnote:John:3:16": "la mia@-7200s"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "la mia@-7200s", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "nada", "newestKnownClock": "FUT", "tombstonesAhead": "FUT"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora"}, "nube": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:ok", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nla mia@ahora", "conflictos": []}}',
  'E2|una|false':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: del respaldo@ahora x1"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 1, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  'E2|una|true':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube@FUT", "newestClockOf": "nada", "newestKnownClock": "nada", "tombstonesAhead": "nada"}}, "removedClocks": {}, "alEncolar": ["notes/vnote:John:3:16=W: del respaldo@ahora"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "cola": [], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  'E2|dos|false':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": [], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "V: de la nube@FUT"}, "cola": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora x1", "notes/nota-vieja=LAPIDA@FUT+1 x0"], "conflictos": [], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja"]}, "despues": {"local": {"notes/vnote:John:3:16": "N: de la nube@FUT"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": [], "droppedWrites": 1, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@FUT+1:ok", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja", "notes/vnote:John:3:16@ahora:negada-vieja"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
  'E2|dos|true':
    '{"plegado": {"notes/vnote:John:3:16": "N: de la nube\\n\\nV: de la nube@FUT"}, "conflictosAlPlegar": ["notes/vnote:John:3:16: mio=N: de la nube\\n\\nV: de la nube@FUT suyo=N: de la nube@FUT"], "fuentes": {"notes/vnote:John:3:16": {"fila": "N: de la nube\\n\\nV: de la nube@FUT", "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}, "notes/nota-vieja": {"fila": null, "newestClockOf": "FUT", "newestKnownClock": "FUT", "tombstonesAhead": "nada"}}, "removedClocks": {"nota-vieja": "ahora"}, "alEncolar": ["notes/vnote:John:3:16=W: la de id viejo\\n\\nW: del respaldo@ahora", "notes/nota-vieja=LAPIDA@FUT+1"], "res": "EXITO", "antes": "igual", "despues": {"local": {"notes/vnote:John:3:16": "W: la de id viejo\\n\\nW: del respaldo@ahora"}, "nube": {"notes/vnote:John:3:16": "N: de la nube@FUT", "notes/nota-vieja": "LAPIDA@FUT+1"}, "cola": [], "conflictos": ["notes/vnote:John:3:16: mio=N: de la nube\\n\\nV: de la nube@FUT suyo=N: de la nube@FUT"], "droppedWrites": 0, "lastError": null, "sets": ["notes/vnote:John:3:16@ahora:negada-vieja", "notes/nota-vieja@FUT+1:ok"]}, "otroAparato": {"notes/vnote:John:3:16": "N: de la nube@FUT", "conflictos": []}}',
};
const ESPERADO: Record<string, unknown> = Object.fromEntries(
  Object.entries(MEDIDO).map(([k, v]) => [k, JSON.parse(v)]),
);
