/**
 * S234 (M3) — SONDA: el restore con cuenta (`importBackup`) en las OTRAS
 * colecciones (favoritos, subrayados, el mazo de memoria), con notas como
 * referencia de `R9-949` / «HUECO S233 N3». Solo mide: no toca `src/`.
 *
 * El restore re-sella toda fila restaurada con el reloj de la restauracion
 * (`nextRestoreClocks` / `restoreClocks`) y la encola (`queueRestored`). Con
 * la copia de la nube escrita por otro aparato con el reloj +10 min, se mide
 * por `importBackup` real, con la LWW emulada (`firestore.rules.draft`,
 * `lwwOk`) y con las reglas de hoy, que queda aqui, en la nube y en el otro
 * aparato. Y, para el arreglo («sellar lo restaurado por encima de lo que el
 * aparato sabe del doc»), que reloj previo se puede leer y en que punto del
 * import: en el `DELETE` (ya dentro de la transaccion, tras
 * `holdRemoteChanges`) y entre el sello (`queueAccount`) y esa retencion.
 *
 * El motor REAL, los adapters REALES de notas y subrayados, y los providers
 * REALES de favoritos (`FavoritesProvider`) y del mazo (`MemoryDeckProvider`)
 * montados sobre ese motor (registran sus adapters como en la app), sobre la
 * `BibleDatabase` REAL (node:sqlite) y AsyncStorage (su mock de jest).
 *
 * El arnes de Firestore (hasta la raya «S233 — el almacen REAL») es el de
 * `s233-sondas-pliegue-restore.test.ts` (lineas 27-670), sin cambios.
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

// =============================================================
// S234 — los providers REALES de favoritos y del mazo, sobre el motor real
// =============================================================

/** El motor que ven los providers (`useSyncEngineOptional`): registran en el
 *  su adapter real, como en la app. */
let mockCtxEngine: unknown = null;
jest.mock('../src/context/SyncEngineContext', () => ({
  ...jest.requireActual('../src/context/SyncEngineContext'),
  useSyncEngineOptional: () => (mockCtxEngine ? {engine: mockCtxEngine} : null),
}));

// Imports AFTER jest.mock so the lazy require captures the mock module.
import {createElement} from 'react';
import {Text} from 'react-native';
import {act, cleanup, render} from '@testing-library/react-native';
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
import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {
  MemoryDeckProvider,
  useMemoryDeck,
  type MemoryDeckContextValue,
} from '../src/context/MemoryDeckContext';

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
// Los avisos de React por las entregas del motor fuera de `act()`.
jest.spyOn(console, 'error').mockImplementation(() => {});

/** S234 — corre una vez, justo antes del `DELETE FROM favorites` del import:
 *  la primera sentencia de su transaccion, ya con `holdRemoteChanges`. */
let alBorrar: (() => Promise<void>) | null = null;
async function gancho(sql: string): Promise<void> {
  if (alBorrar && sql.trim().startsWith('DELETE FROM favorites')) {
    const g = alBorrar;
    alBorrar = null;
    await g();
  }
}

/** expo-sqlite sobre node:sqlite (el de `s192`), con el gancho. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    await gancho(sql);
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    await gancho(sql);
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    await gancho(sql);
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
  alBorrar = null;
  mockCtxEngine = null;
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
  cleanup();
  mockCtxEngine = null;
  setSyncEngine(null);
  mockSoltarFreno();
  for (let i = 0; i < 10; i++) await flush();
});

// =============================================================
// S234 — los ayudantes
// =============================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
type Data = Record<string, unknown>;
const COLS = ['favorites', 'notes', 'highlights', 'memoryCards'] as const;
type Col = (typeof COLS)[number];
type Coll = MockCollRef & {
  __fire: (c: unknown[]) => void;
  __cloud: (id: string) => unknown;
};
const coleccion = (uid: string, col: Col): Coll => {
  mockFirestoreFn().collection(`users/${uid}/${col}`);
  return mockCollections.get(`users/${uid}/${col}`) as Coll;
};
const docIdDe = (id: string) => id.replace(/\//g, '~');

// Datos reales: Juan 3:16 (RVR1960).
const J316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const ID: Record<Col, string> = {
  favorites: 'fav-john-3-16',
  notes: 'vnote:John:3:16',
  highlights: 'John:3:16',
  memoryCards: 'John/3/16',
};
const MATERIALES: Record<Col, string[]> = {
  favorites: ['note', 'category', 'rating', 'tags'],
  notes: ['note', 'text'],
  highlights: ['color', 'category', 'note'],
  memoryCards: [],
};
// Cada version de Juan 3:16 se reconoce por su contenido en cada coleccion.
const COLOR: Record<string, string> = {N: 'green', W: 'yellow', N2: 'blue'};
const BOX: Record<string, number> = {N: 4, W: 2, N2: 5};
const etiquetaDe = (tabla: Record<string, unknown>, v: unknown) =>
  Object.keys(tabla).find(k => tabla[k] === v) ?? String(v);

/** La version `etq` de Juan 3:16 (reloj `t`), como doc de cada coleccion. */
function remotos(etq: string, t: number): Record<Col, Data> {
  const creado = t - 30 * DAY;
  return {
    favorites: {
      id: ID.favorites,
      verseId: 'John_3_16',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: J316,
      category: 'other',
      rating: 5,
      tags: [],
      note: `${etq}: favorito`,
      createdAt: creado,
      updatedAt: t,
      deleted: false,
      deletedAt: null,
    },
    notes: {
      book: 'John',
      chapter: 3,
      verse: 16,
      text: J316,
      note: `${etq}: nota`,
      createdAt: creado,
      updatedAt: t,
      deleted: false,
      deletedAt: null,
    },
    highlights: {
      verseId: ID.highlights,
      bookId: 'John',
      chapter: 3,
      verse: 16,
      color: COLOR[etq],
      category: null,
      note: null,
      createdAt: creado,
      updatedAt: t,
      deleted: false,
      deletedAt: null,
    },
    memoryCards: {
      verseKey: ID.memoryCards,
      bookName: 'John',
      chapter: 3,
      verse: 16,
      text: J316,
      version: 'RVR1960',
      box: BOX[etq],
      dueAt: new Date(t).toISOString(),
      addedAt: new Date(creado).toISOString(),
      lastReviewedAt: null,
      reviewCount: 1,
      lapseCount: 0,
      ease: 2.5,
      updatedAt: t,
      deleted: false,
      deletedAt: null,
    },
  };
}

/** El otro aparato escribio la version `etq` (reloj `t`) en la nube. */
function enNube(uid: string, etq: string, t: number): void {
  const r = remotos(etq, t);
  for (const col of COLS) {
    coleccion(uid, col).__fire([
      {
        type: 'modified',
        doc: {id: docIdDe(ID[col]), exists: true, data: () => r[col]},
      },
    ]);
  }
}

/** Un respaldo con Juan 3:16 en las cuatro colecciones, version W, reloj
 *  `t` (el del archivo). */
function respaldo(t: number): BackupPayload {
  const iso = new Date(t).toISOString();
  const creado = t - 30 * DAY;
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: iso,
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [
        {
          id: ID.favorites,
          verseId: 'John_3_16',
          book: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          category: 'other',
          rating: 5,
          tags: [],
          note: 'W: favorito',
          createdAt: creado,
          updatedAt: t,
        },
      ],
      notes: [
        {
          id: ID.notes,
          book: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          note: 'W: nota',
          createdAt: new Date(creado).toISOString(),
          updatedAt: iso,
        },
      ],
      highlights: [
        {
          id: 'highlight_John:3:16_1',
          verse_id: ID.highlights,
          book_id: 'John',
          chapter: 3,
          verse: 16,
          color: COLOR.W,
          category: null,
          note: null,
          created_at: creado,
          updated_at: t,
        },
      ],
      lastReadPosition: null,
    },
    user: {
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    achievements: null,
    memory: {
      memoryDeck: {
        [ID.memoryCards]: {
          verseKey: ID.memoryCards,
          bookName: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          version: 'RVR1960',
          box: BOX.W,
          dueAt: iso,
          addedAt: new Date(creado).toISOString(),
          lastReviewedAt: null,
          reviewCount: 1,
          lapseCount: 0,
          ease: 2.5,
          updatedAt: t,
        },
      },
    },
    prep: {},
  } as unknown as BackupPayload;
}

/** Los relojes con nombre de la fila en curso. */
let relojes: Record<string, number> = {};
let T = 0;
const reloj = (ts: unknown): string => {
  const n = typeof ts === 'string' ? Date.parse(ts) : Number(ts);
  if (n === 0) return 'ninguno';
  const k = Object.keys(relojes).find(x => relojes[x] === n);
  return k ?? `${Math.round((n - T) / 1000)}s`;
};

/** `version@reloj` de un doc (o una fila) de `col`. */
function resumen(col: Col, d: Data | null | undefined): string | null {
  if (!d) return null;
  const etq =
    col === 'notes' || col === 'favorites'
      ? String(d.note ?? '').split(':')[0]
      : col === 'highlights'
        ? etiquetaDe(COLOR, d.color)
        : etiquetaDe(BOX, d.box);
  return `${d.deleted === true ? 'LAPIDA ' : ''}${etq}@${reloj(d.updatedAt)}`;
}

const MAZO = '@memory_deck';
async function mazoEnDisco(): Promise<Data | null> {
  const raw = await AsyncStorage.getItem(MAZO);
  const deck = raw ? (JSON.parse(raw) as Record<string, Data>) : {};
  return deck[ID.memoryCards] ?? null;
}

/** El almacen REAL de este telefono: las filas de SQLite y el mazo en disco. */
async function almacen(): Promise<Record<Col, string | null>> {
  const fila = (sql: string, id: string) =>
    (sqlite.raw.prepare(sql).get(id) as Data | undefined) ?? null;
  const f = fila(
    'SELECT note, updated_at AS updatedAt FROM favorites WHERE id = ?',
    ID.favorites,
  );
  const n = fila(
    'SELECT note, updated_at AS updatedAt FROM notes WHERE id = ?',
    ID.notes,
  );
  const h = fila(
    'SELECT color, updated_at AS updatedAt FROM highlights WHERE verse_id = ?',
    ID.highlights,
  );
  return {
    favorites: resumen('favorites', f),
    notes: resumen('notes', n),
    highlights: resumen('highlights', h),
    memoryCards: resumen('memoryCards', await mazoEnDisco()),
  };
}

let fav: FavoritesContextType | null = null;
let mazo: MemoryDeckContextValue | null = null;
function Captura() {
  fav = useFavorites();
  mazo = useMemoryDeck();
  return createElement(Text, null, String(mazo.cards.length));
}

/** Lo que muestran las pantallas: el estado de los dos providers. */
function pantalla(): Record<string, string | null> {
  const f = fav?.favorites.find(x => x.id === ID.favorites);
  const c = mazo?.cards.find(x => x.verseKey === ID.memoryCards);
  return {
    favorites: resumen('favorites', f as unknown as Data | undefined),
    memoryCards: resumen('memoryCards', c as unknown as Data | undefined),
  };
}

/** Lo que sabe el motor del doc (`newestKnownClock`), por coleccion. */
function sabe(engine: SyncEngine): Record<Col, string> {
  return Object.fromEntries(
    COLS.map(col => [col, reloj(engine.newestKnownClock(col, ID[col]))]),
  ) as Record<Col, string>;
}

/** El telefono: el motor real con los adapters reales de notas y subrayados,
 *  y los providers reales de favoritos y del mazo montados (registran los
 *  suyos). La cuenta ya sincronizada hasta `cursor`. */
async function telefono(uid: string, cursor: number): Promise<SyncEngine> {
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  for (const col of COLS) {
    await AsyncStorage.setItem(cursorStorageKey(col, uid), String(cursor));
  }
  const engine = new SyncEngine();
  engine.register(notesSyncAdapter as never);
  engine.register(highlightsSyncAdapter as never);
  mockCtxEngine = engine;
  setSyncEngine(engine);
  render(
    createElement(
      FavoritesProvider,
      null,
      createElement(MemoryDeckProvider, null, createElement(Captura)),
    ),
  );
  await act(async () => {
    await settle(30);
  });
  await engine.start(uid);
  await settle(30);
  return engine;
}

/** La version `etq` (reloj `t`) escrita en el almacen de este telefono SIN
 *  el motor (como `s233` N3): las filas por los adapters de notas y
 *  subrayados y por el SQL del de favoritos, y el mazo en su clave del disco
 *  (el provider lo lee al montarse). El motor no tiene marca del doc. */
async function sembrarSinMotor(etq: string, t: number): Promise<void> {
  const r = remotos(etq, t);
  await notesSyncAdapter.applyRemoteUpsert(ID.notes, r.notes as never);
  await highlightsSyncAdapter.applyRemoteUpsert(
    ID.highlights,
    r.highlights as never,
  );
  const f = r.favorites;
  sqlite.raw
    .prepare(
      `INSERT INTO favorites (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ID.favorites,
      String(f.verseId),
      String(f.book),
      3,
      16,
      J316,
      'other',
      5,
      '[]',
      String(f.note),
      Number(f.createdAt),
      t,
    );
  const {deleted: _d, deletedAt: _da, ...carta} = r.memoryCards;
  await AsyncStorage.setItem(MAZO, JSON.stringify({[ID.memoryCards]: carta}));
}

/** Deja pasar `veces` esperas de 1 h y pide un flush en cada una. */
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

/** La foto de este telefono y de la nube. */
async function foto(engine: SyncEngine, uid: string) {
  const st = engine.getState();
  const nube: Record<string, string | null> = {};
  for (const col of COLS) {
    nube[col] = resumen(
      col,
      coleccion(uid, col).__cloud(docIdDe(ID[col])) as Data | undefined,
    );
  }
  return {
    local: await almacen(),
    pantalla: pantalla(),
    nube,
    cola: engine
      .__getQueueForTests()
      .map(
        q =>
          `${q.collection}=${resumen(q.collection as Col, q.data as Data)} x${q.attempts}`,
      ),
    conflictos: engine
      .__getConflictsForTests()
      .map(
        c =>
          `${c.collection}: mio=${resumen(c.collection as Col, c.localVersion as Data)} suyo=${resumen(c.collection as Col, c.remoteVersion as Data)}`,
      ),
    droppedWrites: st.droppedWrites,
    lastError: st.lastError === null ? null : st.lastError.slice(0, 30),
    // Cuantos `set()` por coleccion, reloj y respuesta del servidor.
    sets: mockSetAttempts
      .filter(a => a.path.startsWith(`users/${uid}/`))
      .reduce<Record<string, number>>((acc, a) => {
        const k = `${a.path.split('/')[2]}@${reloj(a.updatedAt)}:${a.result || 'en-vuelo'}`;
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {}),
  };
}

/**
 * El OTRO aparato de la misma cuenta se engancha desde cero con su copia de
 * la version `etq` (reloj `t`) en cada coleccion, y recibe lo que hay en la
 * nube. El telefono ya esta parado (el mock tiene un oyente por coleccion).
 * Su propio AsyncStorage: el del telefono se guarda y se repone.
 */
async function elOtro(
  uid: string,
  etq: string,
  t: number,
): Promise<Record<string, unknown>> {
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
    const suyas = remotos(etq, t);
    const tiendas = {} as Record<Col, Map<string, Data>>;
    const e = new SyncEngine();
    for (const col of COLS) {
      await AsyncStorage.setItem(cursorStorageKey(col, uid), '0');
      const tienda = new Map<string, Data>([[ID[col], suyas[col]]]);
      tiendas[col] = tienda;
      e.register({
        collection: col,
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
        getMaterialFields: () => MATERIALES[col],
      } as never);
    }
    await e.start(uid);
    await settle(30);
    const conflictos = e.__getConflictsForTests().map(c => `${c.collection}`);
    e.stop();
    await settle();
    return {
      ...Object.fromEntries(
        COLS.map(col => [col, resumen(col, tiendas[col].get(ID[col]))]),
      ),
      conflictos,
    };
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
}

/** El reloj que el restore le dio a cada doc, al encolarlo. */
function espiarSello(engine: SyncEngine): void {
  const real = engine.queueRestored.bind(engine);
  jest
    .spyOn(engine, 'queueRestored')
    .mockImplementation(async (account, writes) => {
      for (const w of writes) {
        const ts = (w.data as Data).updatedAt;
        if (typeof ts === 'number') relojes.sello = ts;
      }
      return real(account, writes);
    });
}

/** Las cuatro colecciones con lo mismo. */
const todas = <V>(v: V) =>
  Object.fromEntries(COLS.map(c => [c, v])) as Record<Col, V>;

/** Lo que `importBackup` devuelve cuando escribio todo: exito, sin avisos. */
const EXITO = {
  formatVersion: BACKUP_FORMAT_VERSION,
  restoredSections: ['favorites', 'notes', 'highlights', 'memoryDeck'],
  failedSections: [],
  asyncStorageWriteFailed: false,
};

/**
 * El import CON cuenta de un respaldo de ayer (W), con la version N del otro
 * aparato (reloj `tNube`) en la nube y ya aplicada aqui. Devuelve lo que el
 * import devuelve, lo que el aparato sabia antes, la foto justo despues y
 * tras dos esperas de 1 h, y lo que tiene el otro aparato (con N).
 */
async function restaurar(
  uid: string,
  lww: boolean,
  tNube: number,
  siembra: 'motor' | 'sin-motor' = 'motor',
) {
  mockRuleLww = lww;
  enNube(uid, 'N', tNube);
  if (siembra === 'sin-motor') await sembrarSinMotor('N', tNube);
  // Con el motor: el cursor por debajo de la copia, que llega y se aplica
  // aqui (el motor la marca). Sin el: el de `s233` N3.
  const engine = await telefono(
    uid,
    siembra === 'motor' ? T - 2 * HOUR : T - 30 * MIN,
  );
  espiarSello(engine);
  const previo = {almacen: await almacen(), sabe: sabe(engine)};
  const res = await importBackup(respaldo(relojes.archivo));
  await settle(30);
  const antes = await foto(engine, uid);
  await reintentar(engine, 12);
  const a12h = await foto(engine, uid);
  await reintentar(engine, 36);
  const a48h = await foto(engine, uid);
  engine.stop();
  await settle();
  const otro = await elOtro(uid, 'N', tNube);
  return {res, previo, antes, a12h, a48h, otro};
}

// =============================================================
// M3 — las cuatro colecciones del restore, con la nube +10 min
// =============================================================

/** Las colecciones de `foto` que el provider muestra, con lo mismo. */
const enPantalla = (v: string) => ({favorites: v, memoryCards: v});
/** `n` `set()` de cada coleccion, con el sello y la respuesta `r`. */
const setsDeTodas = (r: string, n = 1) =>
  Object.fromEntries(COLS.map(c => [`${c}@sello:${r}`, n]));
/** Una foto sin cola, sin conflictos y sin avisos. */
const quieta = (local: string, nube: string, sets: Record<string, number>) => ({
  local: todas(local),
  pantalla: enPantalla(local),
  nube: todas(nube),
  cola: [],
  conflictos: [],
  droppedWrites: 0,
  lastError: null,
  sets,
});

// M3 — MEDIDO en la 234, por `importBackup` real con los adapters y providers
// reales. Las cuatro colecciones se portan IGUAL: lo de `R9-949` (notas) vale
// para favoritos, subrayados y el mazo. Con la copia de la nube +10 min:
//  - reglas LWW, la copia aplicada aqui por el motor en esta sesion (el caso
//    comun: llego del otro aparato con la app abierta): el sello de la
//    restauracion queda por debajo; el motor marca la entrada con `over` =
//    la copia que reemplaza (`queueFor`, SyncEngine.ts:2646-2675), asi que la
//    copia de la nube NO explica la negacion (`explainsDenial`, :5974-5984).
//    Cada entrada se niega 8 veces (`MAX_RETRY_ATTEMPTS`), la cola corta en
//    cada negacion (una coleccion detras de otra: a las 12 h, favoritos ya
//    cayo y el mazo ni se intento), y cae con su aviso (`droppedWrites` 4).
//    Mientras tanto aqui se ve lo restaurado y en la nube y en el otro
//    aparato la copia +10 min; al final, la copia +10 min en los tres lados:
//    el restore se pierde entero, RUIDOSO (4 avisos, 32 `set()` negados);
//  - reglas LWW, la copia SIN marca del motor (sembrada fuera del motor,
//    como `s233` N3): una negacion por doc, la copia de la nube la explica y
//    reemplaza lo restaurado; el restore se pierde CALLADO en las cuatro;
//  - reglas de hoy, con marca o sin ella: lo restaurado sube con el sello y
//    pisa la nube con un reloj menor; el otro aparato (+10 min) lo ignora en
//    las cuatro: divergencia, sin conflicto ni aviso.
// En todas `importBackup` dice exito, con las cuatro secciones restauradas.
// CONTROL: la nube sana (- 1 h) y la LWW: el restore gana en los tres lados.
describe('S234 M3 — el restore con cuenta en las cuatro colecciones, la copia de la nube +10 min', () => {
  beforeEach(() => {
    T = Date.now();
    relojes = {
      archivo: T - DAY,
      '+10min': T + 10 * MIN,
      '-1h': T - HOUR,
      '+20min': T + 20 * MIN,
    };
  });

  it('S234 M3 — reglas LWW, la copia aplicada aqui por el motor: cada doc restaurado se niega 8 veces y cae con aviso (4); mientras tanto aqui se ve lo restaurado, y al final la copia +10 min en los tres lados', async () => {
    const r = await restaurar('u-m3-lww-motor', true, relojes['+10min']);
    expect(r).toEqual({
      res: EXITO,
      previo: {almacen: todas('N@+10min'), sabe: todas('+10min')},
      antes: {
        local: todas('W@sello'),
        pantalla: enPantalla('W@sello'),
        nube: todas('N@+10min'),
        cola: [
          'favorites=W@sello x1',
          'notes=W@sello x0',
          'highlights=W@sello x0',
          'memoryCards=W@sello x0',
        ],
        conflictos: [],
        droppedWrites: 0,
        lastError: null,
        sets: {'favorites@sello:negada-vieja': 1},
      },
      a12h: {
        local: {
          favorites: 'N@+10min',
          notes: 'W@sello',
          highlights: 'W@sello',
          memoryCards: 'W@sello',
        },
        pantalla: {favorites: 'N@+10min', memoryCards: 'W@sello'},
        nube: todas('N@+10min'),
        cola: [
          'notes=W@sello x6',
          'highlights=W@sello x1',
          'memoryCards=W@sello x0',
        ],
        conflictos: [],
        droppedWrites: 1,
        lastError: null,
        sets: {
          'favorites@sello:negada-vieja': 8,
          'notes@sello:negada-vieja': 6,
          'highlights@sello:negada-vieja': 1,
        },
      },
      a48h: {
        ...quieta('N@+10min', 'N@+10min', setsDeTodas('negada-vieja', 8)),
        droppedWrites: 4,
      },
      otro: {...todas('N@+10min'), conflictos: []},
    });
  });

  it('S234 M3 — reglas LWW, la copia sin marca del motor (como `s233` N3): una negacion por doc, la copia de la nube reemplaza lo restaurado y el restore se pierde CALLADO en las cuatro', async () => {
    const r = await restaurar(
      'u-m3-lww-sin-motor',
      true,
      relojes['+10min'],
      'sin-motor',
    );
    const perdido = quieta('N@+10min', 'N@+10min', setsDeTodas('negada-vieja'));
    expect(r).toEqual({
      res: EXITO,
      previo: {almacen: todas('N@+10min'), sabe: todas('ninguno')},
      antes: perdido,
      a12h: perdido,
      a48h: perdido,
      otro: {...todas('N@+10min'), conflictos: []},
    });
  });

  it.each([
    ['la copia aplicada aqui por el motor', 'motor', '+10min'],
    ['la copia sin marca del motor', 'sin-motor', 'ninguno'],
  ] as const)(
    'S234 M3 — reglas de hoy, %s: lo restaurado sube y pisa la nube con un reloj menor; el otro aparato (+10 min) lo ignora en las cuatro',
    async (_n, siembra, sabia) => {
      const r = await restaurar(
        `u-m3-hoy-${siembra}`,
        false,
        relojes['+10min'],
        siembra,
      );
      const restaurado = quieta('W@sello', 'W@sello', setsDeTodas('ok'));
      expect(r).toEqual({
        res: EXITO,
        previo: {almacen: todas('N@+10min'), sabe: todas(sabia)},
        antes: restaurado,
        a12h: restaurado,
        a48h: restaurado,
        otro: {...todas('N@+10min'), conflictos: []},
      });
    },
  );

  it('CONTROL S234 M3 — reglas LWW, la nube sana (- 1 h): el restore gana aqui, en la nube y en el otro aparato', async () => {
    const r = await restaurar('u-m3-control', true, relojes['-1h']);
    const restaurado = quieta('W@sello', 'W@sello', setsDeTodas('ok'));
    expect(r).toEqual({
      res: EXITO,
      previo: {almacen: todas('N@-1h'), sabe: todas('-1h')},
      antes: restaurado,
      a12h: restaurado,
      a48h: restaurado,
      otro: {...todas('W@sello'), conflictos: []},
    });
  });
});

// =============================================================
// M3 — de donde leer el reloj previo, y cuando
// =============================================================

// M3 — MEDIDO en la 234, para el arreglo («sellar lo restaurado por encima de
// lo que el aparato sabe del doc»):
//  - en el `DELETE FROM favorites` (la primera sentencia de la transaccion,
//    ya con `holdRemoteChanges`), las filas de SQLite, el mazo en
//    `@memory_deck` (y el estado del provider) llevan la copia +10 min, y
//    `newestKnownClock` tambien (la marca); una entrega del motor disparada
//    AHI no se aplica hasta despues del import (se aplica tras `release`, y
//    LWW la toma sobre lo restaurado). Sin sesion `newestKnownClock` da 0
//    (SyncEngine.ts:2293): sin la fila no hay reloj;
//  - con la copia sembrada fuera del motor, `newestKnownClock` da 0 CON
//    sesion (filas «sin marca» de arriba): la fila es la unica fuente;
//  - ENTRE el sello (`nextRestoreClocks`, BackupService.ts:1620, antes de
//    retener) y `holdRemoteChanges` (:1870) SI se cuela una entrega: lo que
//    se lee al sellar es la copia +10 min, y en el `DELETE` ya esta la de
//    +20 min. Leer el reloj previo al sellar, en el lugar de hoy, no basta.
describe('S234 M3 — el reloj de la copia local antes del import, y cuando leerlo', () => {
  beforeEach(() => {
    T = Date.now();
    relojes = {
      archivo: T - DAY,
      '+10min': T + 10 * MIN,
      '+20min': T + 20 * MIN,
    };
  });

  it('S234 M3 — en el DELETE (tras holdRemoteChanges) la fila, el mazo en disco y `newestKnownClock` dan la copia +10 min; una entrega disparada ahi espera al final del import y LWW la toma sobre lo restaurado', async () => {
    const uid = 'u-m3-borrar';
    mockRuleLww = true;
    enNube(uid, 'N', relojes['+10min']);
    const engine = await telefono(uid, T - 2 * HOUR);
    espiarSello(engine);
    let enElDelete: unknown = null;
    alBorrar = async () => {
      const antes = {
        almacen: await almacen(),
        pantalla: pantalla(),
        sabe: sabe(engine),
      };
      // El otro aparato escribe N2 (+20 min) mientras el import corre.
      enNube(uid, 'N2', relojes['+20min']);
      await settle(30);
      enElDelete = {antes, trasLaEntrega: await almacen()};
    };
    const res = await importBackup(respaldo(relojes.archivo));
    const alVolver = await almacen();
    await settle(30);
    const despues = await foto(engine, uid);
    engine.stop();
    await settle();
    const sinSesion = sabe(engine);
    expect({res, enElDelete, alVolver, despues, sinSesion}).toEqual({
      res: EXITO,
      enElDelete: {
        antes: {
          almacen: todas('N@+10min'),
          pantalla: enPantalla('N@+10min'),
          sabe: todas('+10min'),
        },
        trasLaEntrega: todas('N@+10min'),
      },
      alVolver: todas('W@sello'),
      despues: quieta('N2@+20min', 'N2@+20min', {
        'favorites@sello:negada-vieja': 1,
      }),
      sinSesion: todas('ninguno'),
    });
  });

  it('S234 M3 — la ventana entre el sello y holdRemoteChanges: una entrega que cae ahi (en `getDatabase`) se aplica antes del DELETE; al sellar se leia la copia +10 min, en el DELETE ya esta la de +20 min', async () => {
    const uid = 'u-m3-ventana';
    mockRuleLww = true;
    enNube(uid, 'N', relojes['+10min']);
    const engine = await telefono(uid, T - 2 * HOUR);
    espiarSello(engine);
    // `getDatabase` es el `await` entre el sello y la retencion
    // (BackupService.ts:1863), con la seccion `prep` vacia.
    const real = bibleDB.getDatabase.bind(bibleDB);
    let alSellar: unknown = null;
    const espia = jest
      .spyOn(bibleDB, 'getDatabase')
      .mockImplementationOnce(async () => {
        alSellar = {
          almacen: await almacen(),
          sabe: sabe(engine),
        };
        enNube(uid, 'N2', relojes['+20min']);
        await settle(30);
        return real();
      });
    let enElDelete: unknown = null;
    alBorrar = async () => {
      enElDelete = {almacen: await almacen(), sabe: sabe(engine)};
    };
    try {
      const res = await importBackup(respaldo(relojes.archivo));
      await settle(30);
      const despues = await foto(engine, uid);
      expect({res, alSellar, enElDelete, despues}).toEqual({
        res: EXITO,
        alSellar: {
          almacen: todas('N@+10min'),
          sabe: todas('+10min'),
        },
        enElDelete: {almacen: todas('N2@+20min'), sabe: todas('+20min')},
        despues: {
          local: todas('W@sello'),
          pantalla: enPantalla('W@sello'),
          nube: todas('N2@+20min'),
          cola: [
            'favorites=W@sello x1',
            'notes=W@sello x0',
            'highlights=W@sello x0',
            'memoryCards=W@sello x0',
          ],
          conflictos: [],
          droppedWrites: 0,
          lastError: null,
          sets: {'favorites@sello:negada-vieja': 1},
        },
      });
    } finally {
      espia.mockRestore();
    }
  });
});
