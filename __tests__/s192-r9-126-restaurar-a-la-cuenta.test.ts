/**
 * R9-126 opción B (S192) — restaurar un respaldo lleva lo restaurado a la
 * cuenta: el import le da a cada fila el reloj de la restauración, el mismo en
 * el almacén local y en la cola de sync.
 *
 * `importBackup` REAL y `SyncEngine` REAL, sobre el almacén real de la app:
 * SQLite (`node:sqlite`, en memoria) bajo `BibleDatabase` y su esquema, con
 * los adapters reales de notas y subrayados, y AsyncStorage para el mazo. Los
 * adapters de favoritos y del mazo viven dentro de sus providers de React:
 * aquí van sus espejos, con las mismas llamadas al mismo almacén. Solo
 * Firestore, NetInfo y los logros están simulados.
 *
 * El mock de Firestore es el de `SyncEngine.test.ts` (copiado de
 * `s158-r9-126-bulk-espera.test.ts`): el piso de la query, el eco de cada
 * escritura propia, el `removed` y `fromCache`.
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
            // The write leaves now, so the server applies it before any
            // change a test fires while its ack is on the way; that change
            // shows up when the ack takes the write off the view.
            const hadCloud = serverDocs.has(id);
            const cloud = serverDocs.get(id) as
              Record<string, unknown> | undefined;
            const landed = write.merge
              ? {...(cloud ?? {}), ...write.data}
              : write.data;
            serverDocs.set(id, landed);
            return {write, inFlight, echoed, hadCloud, cloud, landed};
          };
          // R9-177 — behind a read still waiting on the server, if any.
          const {write, inFlight, echoed, hadCloud, cloud, landed} =
            mockExecutorTurns > 0
              ? await mockOnExecutor(async () => issue())
              : issue();
          const answered = () => {
            inFlight.splice(inFlight.indexOf(write), 1);
            if (inFlight.length === 0) ownInFlight.delete(id);
          };
          try {
            const gate = mockSetGate?.(path, id);
            if (gate) await gate;
            // The echo lands before the ack even when nothing holds the push:
            // on the SDK the ack is a round trip away.
            if (echoed) await new Promise(resolve => setImmediate(resolve));
            // R9-33 — lets a test make every push fail, which is the only way
            // to exercise the retry/backoff/give-up path at all.
            if (mockSetShouldFail) throw new Error('permission-denied');
          } catch (err) {
            // Rejected: the server never applied it, and the SDK drops it from
            // its view. The listener sees the doc go back to the cloud's copy:
            // `modified`, `added` if the write had dropped it below the floor,
            // or `removed` if the cloud never had it. The rejection reaches
            // the caller first.
            if (serverDocs.get(id) === landed) {
              if (hadCloud) serverDocs.set(id, cloud);
              else serverDocs.delete(id);
            }
            answered();
            raiseOwn(id, 'revert');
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

// ---- el almacén REAL de la app: SQLite (node:sqlite) bajo `BibleDatabase` ----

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

import {DatabaseSync} from 'node:sqlite';
import bibleDB, {BibleDatabase} from '@lib/database';
import {
  SyncEngine,
  cursorStorageKey,
  retryDelayMs,
} from '../src/lib/sync/SyncEngine';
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
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});

/** expo-sqlite's async surface over a synchronous node:sqlite database
 *  (as in `notesVerseKeyR951.test.ts`). */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  /** Una puerta: la transacción del import espera aquí, ya escrita. */
  antesDelCommit: (() => Promise<void>) | null = null;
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
      if (this.antesDelCommit) await this.antesDelCommit();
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

type Data = Record<string, unknown>;
const MAZO = '@memory_deck';
const QUEUE_KEY = '@sync_queue_v1';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const COLECCIONES = ['favorites', 'notes', 'highlights', 'memoryCards'];

const flush = () => new Promise(r => setImmediate(r));
async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await flush();
}

/** El adapter de favoritos de `FavoritesContext`, sin React: las mismas
 *  llamadas a la fila de SQLite (R9-210). */
const favoritosEspejo: SyncAdapter<Data> = {
  collection: 'favorites',
  async getLocal(id) {
    await bibleDB.initialize();
    const row = await bibleDB.getFavoriteById(id);
    return row
      ? ({...row, note: row.note ?? null} as unknown as SyncEntity<Data>)
      : null;
  },
  async applyRemoteUpsert(id, data) {
    await bibleDB.executeSql(
      `INSERT OR REPLACE INTO favorites
       (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        data.verseId,
        data.book,
        data.chapter,
        data.verse,
        data.text,
        data.category,
        data.rating,
        JSON.stringify(Array.isArray(data.tags) ? data.tags : []),
        data.note ?? null,
        data.createdAt,
        data.updatedAt,
      ],
    );
  },
  async applyRemoteDelete(id) {
    await bibleDB.removeFavorite(id);
  },
  async pullAllLocal() {
    const rows = await bibleDB.getFavorites();
    return rows.map(f => ({
      id: f.id,
      data: {...f, note: f.note ?? null} as unknown as SyncEntity<Data>,
    }));
  },
  getMaterialFields() {
    return ['note', 'category', 'rating', 'tags'] as const;
  },
};

/** El adapter del mazo de `MemoryDeckContext`, sin React: lee y escribe la
 *  clave del disco (el provider la relee tras `emitBackupRestored`). */
const mazoEspejo: SyncAdapter<Data> = {
  collection: 'memoryCards',
  async getLocal(id) {
    const deck = JSON.parse((await AsyncStorage.getItem(MAZO)) ?? '{}');
    return (deck[id] as SyncEntity<Data> | undefined) ?? null;
  },
  async applyRemoteUpsert(id, data) {
    const deck = JSON.parse((await AsyncStorage.getItem(MAZO)) ?? '{}');
    deck[id] = data;
    await AsyncStorage.setItem(MAZO, JSON.stringify(deck));
  },
  async applyRemoteDelete(id) {
    const deck = JSON.parse((await AsyncStorage.getItem(MAZO)) ?? '{}');
    delete deck[id];
    await AsyncStorage.setItem(MAZO, JSON.stringify(deck));
  },
  async pullAllLocal() {
    const deck = JSON.parse((await AsyncStorage.getItem(MAZO)) ?? '{}');
    return Object.entries(deck).map(([id, data]) => ({
      id,
      data: data as SyncEntity<Data>,
    }));
  },
  getMaterialFields() {
    return [] as const;
  },
};

/** El teléfono A: el motor real, los adapters reales de notas y subrayados, y
 *  los espejos de favoritos y del mazo, todos sobre el almacén real. */
function motorA(): SyncEngine {
  const engine = new SyncEngine();
  engine.register(favoritosEspejo as never);
  engine.register(notesSyncAdapter as never);
  engine.register(highlightsSyncAdapter as never);
  engine.register(mazoEspejo as never);
  setSyncEngine(engine);
  return engine;
}

const docIdDe = (id: string) => id.replace(/\//g, '~');

function coleccion(uid: string, col: string) {
  mockFirestoreFn().collection(`users/${uid}/${col}`);
  return mockCollections.get(`users/${uid}/${col}`) as MockCollRef & {
    __fire: (c: unknown[]) => void;
    __fireMetadataSync: () => void;
  };
}

/** Otro teléfono (o la consola) escribe el doc en la nube. */
function escribeOtro(uid: string, col: string, id: string, data: Data): void {
  coleccion(uid, col).__fire([
    {type: 'modified', doc: {id: docIdDe(id), exists: true, data: () => data}},
  ]);
}

async function nube(
  uid: string,
  col: string,
  id: string,
): Promise<Data | null> {
  const snap = await coleccion(uid, col).doc(docIdDe(id)).get();
  return snap.exists ? (snap.data() as Data) : null;
}

/** Esta cuenta ya sincronizó en este teléfono, hasta `cursor`. */
async function yaSincronizado(uid: string, cursor: number): Promise<void> {
  await AsyncStorage.setItem(`@sync_first_push_done:${uid}`, '2');
  for (const col of COLECCIONES) {
    await AsyncStorage.setItem(cursorStorageKey(col, uid), String(cursor));
  }
}

async function vaciar(engine: SyncEngine): Promise<void> {
  for (let k = 0; k < 6; k++) {
    await engine.__flushForTests();
    await settle();
  }
}

type Cola = Array<{uid: string; collection: string; id: string; data: Data}>;
const cola = (engine: SyncEngine) =>
  engine.__getQueueForTests() as unknown as Cola;

/** Lo que el almacén REAL tiene: la fila de SQLite o la tarjeta del disco. */
function filaNota(db: NodeSqlite, id: string) {
  const r = db.raw
    .prepare('SELECT note, updated_at FROM notes WHERE id = ?')
    .get(id) as {note: string; updated_at: string} | undefined;
  return r ? {note: r.note, updatedAt: Date.parse(r.updated_at)} : null;
}
function filaSubrayado(db: NodeSqlite, verseId: string) {
  const r = db.raw
    .prepare('SELECT color, updated_at FROM highlights WHERE verse_id = ?')
    .get(verseId) as {color: string; updated_at: number} | undefined;
  return r ? {color: r.color, updatedAt: r.updated_at} : null;
}
function filaFavorito(db: NodeSqlite, id: string) {
  const r = db.raw
    .prepare('SELECT note, updated_at FROM favorites WHERE id = ?')
    .get(id) as {note: string | null; updated_at: number} | undefined;
  return r ? {note: r.note, updatedAt: r.updated_at} : null;
}
async function tarjeta(id: string) {
  const deck = JSON.parse((await AsyncStorage.getItem(MAZO)) ?? '{}');
  const c = deck[id] as {box: number; updatedAt: number} | undefined;
  return c ? {box: c.box, updatedAt: c.updatedAt} : null;
}

// Datos reales: Juan 3:16 (RVR1960) y lo que un usuario escribió.
const J316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const NOTA_ID = 'vnote:John:3:16';
const SUB_ID = 'John:3:16';
const FAV_ID = 'fav-john-3-16';
const CARTA_ID = 'John/3/16';

function notaRemota(note: string, updatedAt: number, createdAt: number): Data {
  return {
    book: 'John',
    chapter: 3,
    verse: 16,
    text: J316,
    note,
    createdAt,
    updatedAt,
    deleted: false,
    deletedAt: null,
  };
}
function subrayadoRemoto(
  color: string,
  updatedAt: number,
  createdAt: number,
): Data {
  return {
    verseId: SUB_ID,
    bookId: 'John',
    chapter: 3,
    verse: 16,
    color,
    category: null,
    note: null,
    createdAt,
    updatedAt,
    deleted: false,
    deletedAt: null,
  };
}

/** Un respaldo con Juan 3:16 en las cuatro colecciones, con el reloj `reloj`. */
function respaldo(
  reloj: number,
  texto: {nota?: string; color?: string; favNota?: string; box?: number} = {},
  partes: {
    notes?: unknown[];
    favorites?: unknown[];
    highlights?: unknown[];
    memoryDeck?: Record<string, unknown>;
    meta?: unknown;
  } = {},
): BackupPayload {
  const iso = new Date(reloj).toISOString();
  const creado = reloj - 30 * DAY;
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: iso,
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    ...(partes.meta ? {meta: partes.meta} : {}),
    bible: {
      favorites: partes.favorites ?? [
        {
          id: FAV_ID,
          verseId: 'John_3_16',
          book: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          category: 'other',
          rating: 5,
          tags: [],
          note: texto.favNota ?? 'W: favorito del respaldo',
          createdAt: creado,
          updatedAt: reloj,
        },
      ],
      notes: partes.notes ?? [
        {
          id: NOTA_ID,
          book: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          note: texto.nota ?? 'W: nota del respaldo',
          createdAt: new Date(creado).toISOString(),
          updatedAt: iso,
        },
      ],
      highlights: partes.highlights ?? [
        {
          id: 'highlight_John:3:16_1',
          verse_id: SUB_ID,
          book_id: 'John',
          chapter: 3,
          verse: 16,
          color: texto.color ?? 'yellow',
          category: null,
          note: null,
          created_at: creado,
          updated_at: reloj,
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
      memoryDeck: partes.memoryDeck ?? {
        [CARTA_ID]: {
          verseKey: CARTA_ID,
          bookName: 'John',
          chapter: 3,
          verse: 16,
          text: J316,
          version: 'RVR1960',
          box: texto.box ?? 2,
          dueAt: iso,
          addedAt: new Date(creado).toISOString(),
          lastReviewedAt: null,
          reviewCount: 1,
          lapseCount: 0,
          ease: 2.5,
          updatedAt: reloj,
        },
      },
    },
    prep: {},
  } as unknown as BackupPayload;
}

/**
 * Otro teléfono de la MISMA cuenta: su propio AsyncStorage (el de A se guarda
 * y se repone), su cursor ya en `cursor` y su copia local `copias`. Se engancha
 * con A parado (el mock tiene un listener por colección).
 */
async function otroTelefono(
  uid: string,
  cursor: number,
  copias: Record<string, Record<string, Data>>,
): Promise<{
  local: Record<string, Record<string, Data | null>>;
  conflictos: Array<{collection: string; docId: string}>;
}> {
  const claves = await AsyncStorage.getAllKeys();
  const guardado = await AsyncStorage.multiGet(claves);
  await AsyncStorage.clear();
  try {
    await yaSincronizado(uid, cursor);
    const materiales: Record<string, string[]> = {
      favorites: ['note', 'category', 'rating', 'tags'],
      notes: ['note', 'text'],
      highlights: ['color', 'category', 'note'],
      memoryCards: [],
    };
    const tiendas: Record<string, Map<string, Data>> = {};
    const e = new SyncEngine();
    for (const col of COLECCIONES) {
      const tienda = new Map<string, Data>(Object.entries(copias[col] ?? {}));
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
        getMaterialFields: () => materiales[col],
      } as never);
    }
    await e.start(uid);
    await settle();
    await settle();
    const local: Record<string, Record<string, Data | null>> = {};
    for (const col of COLECCIONES) {
      local[col] = Object.fromEntries(tiendas[col].entries());
    }
    const conflictos = e
      .__getConflictsForTests()
      .map(c => ({collection: c.collection, docId: c.docId}));
    e.stop();
    await settle();
    return {local, conflictos};
  } finally {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet(guardado as [string, string][]);
  }
}

let sqlite: NodeSqlite;

beforeEach(async () => {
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
  __resetFirestoreCacheForTests();
  __resetNetInfoCacheForTests();
  mockFirestoreFn.mockClear();
  __resetNotesFoldedForTests();
  setAchievementServiceInstance(null);
  sqlite = await freshDevice(bibleDB);
  // Este teléfono ya plegó sus notas (una por versículo, R9-51).
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
});

afterEach(() => {
  setSyncEngine(null);
});

// ===================== R9-126 opción B — las pruebas =====================

const COLOR: Record<string, string> = {
  N: 'green',
  W: 'yellow',
  W2: 'pink',
  N2: 'blue',
  L: 'orange',
};
const BOX: Record<string, number> = {N: 4, W: 2, W2: 1, N2: 5, L: 3};
const etiquetaDe = (tabla: Record<string, unknown>, v: unknown) =>
  Object.keys(tabla).find(k => tabla[k] === v) ?? String(v);

/** La versión `etq` de Juan 3:16, con el reloj `t`, como doc de cada colección. */
function remotos(etq: string, t: number): Record<string, Data> {
  const creado = t - 30 * DAY;
  return {
    notes: notaRemota(`${etq}: nota`, t, creado),
    highlights: subrayadoRemoto(COLOR[etq], t, creado),
    favorites: {
      id: FAV_ID,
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
    memoryCards: {
      verseKey: CARTA_ID,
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
const ID: Record<string, string> = {
  notes: NOTA_ID,
  highlights: SUB_ID,
  favorites: FAV_ID,
  memoryCards: CARTA_ID,
};

/** La versión `etq` (reloj `t`) en el almacén local de A. */
async function localA(etq: string, t: number): Promise<void> {
  const r = remotos(etq, t);
  await notesSyncAdapter.applyRemoteUpsert(NOTA_ID, r.notes as never);
  await highlightsSyncAdapter.applyRemoteUpsert(SUB_ID, r.highlights as never);
  await favoritosEspejo.applyRemoteUpsert(FAV_ID, r.favorites as never);
  await mazoEspejo.applyRemoteUpsert(CARTA_ID, r.memoryCards as never);
}
/** La versión `etq` (reloj `t`) en la nube de `uid`; `borrada`: su lápida. */
function enNube(uid: string, etq: string, t: number, borrada = false): void {
  const r = remotos(etq, t);
  for (const col of COLECCIONES) {
    escribeOtro(
      uid,
      col,
      ID[col],
      borrada ? {...r[col], deleted: true, deletedAt: t} : r[col],
    );
  }
}
/** Las copias que tiene el otro teléfono. */
function copias(etq: string, t: number): Record<string, Record<string, Data>> {
  const r = remotos(etq, t);
  return Object.fromEntries(COLECCIONES.map(c => [c, {[ID[c]]: r[c]}]));
}

/** Los relojes con nombre de la prueba en curso: `etq@nombre`, o `etq@<ms>`. */
let relojes: Record<string, number> = {};
const reloj = (ts: unknown): string =>
  Object.keys(relojes).find(k => relojes[k] === ts) ?? String(ts);

function resumen(col: string, d: Data | null | undefined): string | null {
  if (!d) return null;
  const etq =
    col === 'notes' || col === 'favorites'
      ? String(d.note ?? '').split(':')[0]
      : col === 'highlights'
        ? etiquetaDe(COLOR, d.color)
        : etiquetaDe(BOX, d.box);
  return `${d.deleted ? 'LAPIDA ' : ''}${etq}@${reloj(d.updatedAt)}`;
}
/** El almacén REAL de A, por colección. */
async function estadoA(): Promise<Record<string, string | null>> {
  const n = filaNota(sqlite, NOTA_ID);
  const h = filaSubrayado(sqlite, SUB_ID);
  const f = filaFavorito(sqlite, FAV_ID);
  const c = await tarjeta(CARTA_ID);
  return {
    favorites: f && `${(f.note ?? '').split(':')[0]}@${reloj(f.updatedAt)}`,
    notes: n && `${n.note.split(':')[0]}@${reloj(n.updatedAt)}`,
    highlights: h && `${etiquetaDe(COLOR, h.color)}@${reloj(h.updatedAt)}`,
    memoryCards: c && `${etiquetaDe(BOX, c.box)}@${reloj(c.updatedAt)}`,
  };
}
async function estadoNube(uid: string): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const col of COLECCIONES) {
    out[col] = resumen(col, await nube(uid, col, ID[col]));
  }
  return out;
}
/** La cola de A: `cuenta/colección=versión@reloj`. */
const estadoCola = (engine: SyncEngine): string[] =>
  cola(engine).map(
    q => `${q.uid}/${q.collection}=${resumen(q.collection, q.data)}`,
  );
function estadoOtro(r: Awaited<ReturnType<typeof otroTelefono>>) {
  const out: Record<string, unknown> = {};
  for (const col of COLECCIONES) {
    out[col] = resumen(col, r.local[col]?.[ID[col]] ?? null);
  }
  return {...out, conflictos: r.conflictos.map(c => c.collection)};
}
/** Las cuatro colecciones con la misma versión. */
const todas = (v: string | null) =>
  Object.fromEntries(COLECCIONES.map(c => [c, v]));
/** El reloj que la restauración le dio a Juan 3:16 (la fila de SQLite). */
const selloDe = () => filaFavorito(sqlite, FAV_ID)!.updatedAt;

const W2 = {
  nota: 'W2: nota',
  color: COLOR.W2,
  favNota: 'W2: favorito',
  box: BOX.W2,
};

describe('R9-126 opción B — restaurar un respaldo lleva lo restaurado a la cuenta', () => {
  let T0 = 0;
  /** El respaldo es de ayer; el otro teléfono editó hace una hora. */
  let ayer = 0;
  let haceUnaHora = 0;

  beforeEach(async () => {
    T0 = Date.now();
    ayer = T0 - DAY;
    haceUnaHora = T0 - HOUR;
    relojes = {archivo: ayer, haceUnaHora};
    // La tabla de subrayados la crea su servicio (el adapter real).
    await highlightsSyncAdapter.getLocal('x');
  });

  /** A y la nube con N (de hace una hora), y A ya sincronizado y en sesión. */
  async function aSincronizado(uid: string): Promise<SyncEngine> {
    await localA('N', haceUnaHora);
    enNube(uid, 'N', haceUnaHora);
    await yaSincronizado(uid, haceUnaHora);
    const A = motorA();
    await A.start(uid);
    await settle();
    return A;
  }

  it('el P1: A, la nube, el otro teléfono (que tenía N, más nueva) y uno nuevo quedan con lo restaurado', async () => {
    const uid = 'u-b-p1';
    const A = await aSincronizado(uid);

    await importBackup(respaldo(ayer));
    await vaciar(A);
    relojes.sello = selloDe();
    const a = {
      local: await estadoA(),
      cola: estadoCola(A),
      nube: await estadoNube(uid),
      conflictos: A.__getConflictsForTests().length,
    };
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, haceUnaHora, copias('N', haceUnaHora)),
    );
    const C = estadoOtro(await otroTelefono(uid, 0, {}));

    // Con el reloj del archivo: la nube y el nuevo con W@archivo, y B con N.
    expect({a, B, C}).toEqual({
      a: {
        local: todas('W@sello'),
        cola: [],
        nube: todas('W@sello'),
        conflictos: 0,
      },
      B: {...todas('W@sello'), conflictos: []},
      C: {...todas('W@sello'), conflictos: []},
    });
    expect(relojes.sello).toBeGreaterThanOrEqual(T0);
  });

  it('la copia local y la entrada en cola llevan el MISMO reloj, y el eco no las mueve', async () => {
    const uid = 'u-b-reloj';
    const A = await aSincronizado(uid);
    A.__setOnlineForTests(false);

    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello = selloDe();
    const sinRed = {local: await estadoA(), cola: estadoCola(A)};
    A.__setOnlineForTests(true);
    await vaciar(A);

    expect({
      sinRed,
      local: await estadoA(),
      cola: estadoCola(A),
      conflictos: A.__getConflictsForTests().length,
      ecos: mockDelivered.filter(d => d.via === 'echo').length,
    }).toEqual({
      sinRed: {
        local: todas('W@sello'),
        cola: COLECCIONES.map(c => `${uid}/${c}=W@sello`),
      },
      local: todas('W@sello'),
      cola: [],
      conflictos: 0,
      ecos: 4, // CONTROL: los cuatro ecos llegaron al listener
    });
    A.stop();
  });

  it('una lápida más nueva en la nube, anterior a la restauración: el doc vuelve en TODOS los aparatos', async () => {
    const uid = 'u-b-lapida';
    // El otro teléfono borró todo hace una hora, y A ya aplicó el borrado.
    enNube(uid, 'N', haceUnaHora, true);
    await yaSincronizado(uid, haceUnaHora);
    const A = motorA();
    await A.start(uid);
    await settle();
    const antes = await estadoA();

    await importBackup(respaldo(ayer));
    await vaciar(A);
    relojes.sello = selloDe();
    const a = {local: await estadoA(), nube: await estadoNube(uid)};
    A.stop();
    await settle();
    const B = estadoOtro(await otroTelefono(uid, haceUnaHora, {}));

    // Con el reloj del archivo: revivía en la nube y B no se enteraba (null).
    expect({antes, a, B}).toEqual({
      antes: todas(null),
      a: {local: todas('W@sello'), nube: todas('W@sello')},
      B: {...todas('W@sello'), conflictos: []},
    });
  });

  it('CONTROL — una lápida POSTERIOR a la restauración gana, y la entrada en cola no sube (vecino C)', async () => {
    const uid = 'u-b-lapida-despues';
    const A = await aSincronizado(uid);
    A.__setOnlineForTests(false);
    await importBackup(respaldo(ayer));
    await settle();
    relojes.despues = Date.now() + 60_000;
    enNube(uid, 'N', relojes.despues, true);
    await settle();
    A.__setOnlineForTests(true);
    await vaciar(A);

    expect({
      local: await estadoA(),
      cola: estadoCola(A),
      nube: await estadoNube(uid),
    }).toEqual({
      local: todas(null),
      cola: [],
      nube: todas('LAPIDA N@despues'),
    });
    A.stop();
  });

  // Con el reloj del archivo, N2 de hace media hora ganaba en todos.
  it.each([
    ['ANTERIOR a la restauración, que sube después, pierde en todos', 'antes'],
    [
      'POSTERIOR a la restauración gana en todos (CONTROL, vecino C)',
      'despues',
    ],
  ])('una edición del otro %s', async (_titulo, caso) => {
    const uid = `u-b-otro-${caso}`;
    const A = await aSincronizado(uid);
    A.__setOnlineForTests(false);
    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello = selloDe();
    relojes.t2 = caso === 'antes' ? T0 - HOUR / 2 : Date.now() + 60_000;
    enNube(uid, 'N2', relojes.t2);
    await settle();
    A.__setOnlineForTests(true);
    await vaciar(A);
    const a = {local: await estadoA(), nube: await estadoNube(uid)};
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, relojes.t2, copias('N2', relojes.t2)),
    );

    const gana = caso === 'antes' ? 'W@sello' : 'N2@t2';
    expect({a, B}).toEqual({
      a: {local: todas(gana), nube: todas(gana)},
      B: {...todas(gana), conflictos: []},
    });
  });

  it('vecino E: el import cae mientras el bulk push del primer inicio espera al servidor, y todos quedan con lo restaurado', async () => {
    const uid = 'u-b-bulk';
    relojes.viejo = T0 - 2 * DAY;
    await localA('L', relojes.viejo);
    enNube(uid, 'N', haceUnaHora);
    mockAttachFromCache = true;
    const A = motorA();
    await A.start(uid);
    await settle();
    const esperando = await AsyncStorage.getItem(
      `@sync_first_push_done:${uid}`,
    );

    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello = selloDe();
    for (const col of COLECCIONES) coleccion(uid, col).__fireMetadataSync();
    await settle();
    await vaciar(A);
    const a = {
      marca: await AsyncStorage.getItem(`@sync_first_push_done:${uid}`),
      local: await estadoA(),
      cola: estadoCola(A),
      nube: await estadoNube(uid),
    };
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, haceUnaHora, copias('N', haceUnaHora)),
    );

    expect({esperando, a, B}).toEqual({
      esperando: null, // CONTROL: el bulk push esperaba
      a: {
        marca: '2',
        local: todas('W@sello'),
        cola: [],
        nube: todas('W@sello'),
      },
      B: {...todas('W@sello'), conflictos: []},
    });
  });

  it('sin cuenta (sin sesión y sin dueño): los relojes del archivo quedan, nada se encola, y el primer inicio respeta lo más nuevo de la nube', async () => {
    const uid = 'u-b-sin-cuenta';
    const A = motorA();

    await importBackup(respaldo(ayer));
    await settle();
    const trasImport = {
      local: await estadoA(),
      cola: estadoCola(A),
      disco: await AsyncStorage.getItem(QUEUE_KEY),
    };
    // Después inicia sesión por primera vez («Migrar»): la nube tiene N.
    enNube(uid, 'N', haceUnaHora);
    await A.start(uid);
    await settle();
    await vaciar(A);

    // Reestampado sin cuenta: W@sello subía sobre N (más nueva que el archivo)
    // en el primer inicio, y las notas perdían su fecha sin que nada suba.
    expect({
      trasImport,
      local: await estadoA(),
      nube: await estadoNube(uid),
    }).toEqual({
      trasImport: {local: todas('W@archivo'), cola: [], disco: null},
      local: todas('N@haceUnaHora'),
      nube: todas('N@haceUnaHora'),
    });
    A.stop();
  });

  it('sin sesión, con dueño: se encola para el dueño con el reloj de la restauración, y sube cuando vuelve', async () => {
    const uid = 'u-b-dueno';
    await localA('N', haceUnaHora);
    enNube(uid, 'N', haceUnaHora);
    await yaSincronizado(uid, haceUnaHora);
    await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
    const A = motorA();

    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello = selloDe();
    const trasImport = {local: await estadoA(), cola: estadoCola(A)};
    await A.start(uid);
    await settle();
    await vaciar(A);
    const nubeFinal = await estadoNube(uid);
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, haceUnaHora, copias('N', haceUnaHora)),
    );

    expect({trasImport, nubeFinal, B}).toEqual({
      trasImport: {
        local: todas('W@sello'),
        cola: COLECCIONES.map(c => `${uid}/${c}=W@sello`),
      },
      nubeFinal: todas('W@sello'),
      B: {...todas('W@sello'), conflictos: []},
    });
  });

  // R9-664 (c) — con el dueño sin poder saberse (la marca y la clave del
  // reclamo nombran cuentas distintas) `queueAccount()` daba `null`, y el
  // import lo tomaba por «sin cuenta»: los relojes del archivo, nada en cola.
  // Cuando el dueño volvía, su nube (más nueva que el archivo) deshacía la
  // restauración. Ahora se reestampa y se retiene, y lo decide la respuesta.
  it.each([
    [
      '«Migrar»: sube a la cuenta que entra',
      true,
      {cola: [] as string[], local: 'W@sello', nube: 'W@sello'},
    ],
    [
      'sin «Migrar»: lo retenido se suelta, la restauración queda en el teléfono y la nube no la deshace',
      false,
      {cola: [] as string[], local: 'W@sello', nube: 'N@haceUnaHora'},
    ],
  ])(
    'sin sesión, con el dueño sin poder saberse: se retiene con el reloj de la restauración; %s',
    async (_caso, migrar, final) => {
      const uid = 'u-b-desconocido';
      await localA('N', haceUnaHora);
      enNube(uid, 'N', haceUnaHora);
      await yaSincronizado(uid, haceUnaHora);
      await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
      await AsyncStorage.setItem(`${LOCAL_STORE_OWNER_KEY}:claiming`, 'otra');
      const A = motorA();

      await importBackup(respaldo(ayer));
      await settle();
      relojes.sello = selloDe();
      const trasImport = {local: await estadoA(), cola: estadoCola(A)};
      // The sign-in that follows asks (the owner is unknown), and this is
      // what `AuthContext` does with a «Migrar».
      if (migrar) A.adoptHeldWrites().settle(uid);
      await A.start(uid);
      await settle();
      await vaciar(A);

      expect({
        trasImport,
        cola: estadoCola(A),
        local: await estadoA(),
        nube: await estadoNube(uid),
      }).toEqual({
        trasImport: {
          local: todas('W@sello'),
          cola: COLECCIONES.map(c => `(unknown)/${c}=W@sello`),
        },
        cola: final.cola,
        local: todas(final.local),
        nube: todas(final.nube),
      });
      A.stop();
    },
  );

  it('con la cuenta cambiada después del import: lo encolado es de Ana, no sube a Beto, y sube cuando Ana vuelve', async () => {
    const ana = 'u-b-ana';
    const beto = 'u-b-beto';
    await yaSincronizado(beto, haceUnaHora);
    const A = await aSincronizado(ana);
    A.__setOnlineForTests(false);
    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello = selloDe();
    A.stop();
    await settle();

    await A.start(beto);
    await settle();
    await vaciar(A);
    const conBeto = {
      cola: estadoCola(A),
      nubeBeto: await estadoNube(beto),
      nubeAna: await estadoNube(ana),
    };
    A.stop();
    await settle();
    await A.start(ana);
    await settle();
    await vaciar(A);

    expect({conBeto, nubeAna: await estadoNube(ana)}).toEqual({
      conBeto: {
        cola: COLECCIONES.map(c => `${ana}/${c}=W@sello`),
        nubeBeto: todas(null),
        nubeAna: todas('N@haceUnaHora'),
      },
      nubeAna: todas('W@sello'),
    });
    A.stop();
  });

  it.each([
    ['cambia a otra cuenta', 'cambia'],
    ['empieza', 'entra'],
  ])(
    'la sesión %s mientras el import escribe: nada sube a una cuenta para la que no se selló',
    async (_titulo, caso) => {
      const ana = `u-b-carrera-ana-${caso}`;
      const beto = `u-b-carrera-beto-${caso}`;
      await localA('N', haceUnaHora);
      enNube(ana, 'N', haceUnaHora);
      await yaSincronizado(ana, haceUnaHora);
      await yaSincronizado(beto, haceUnaHora);
      const A = motorA();
      if (caso === 'cambia') {
        await A.start(ana);
        await settle();
      }
      // La puerta: SQLite ya escrito, la transacción sin cerrar (REGLAS, S58).
      let enLaPuerta = false;
      sqlite.antesDelCommit = async () => {
        sqlite.antesDelCommit = null;
        enLaPuerta = true;
        if (caso === 'cambia') A.stop();
        await A.start(caso === 'cambia' ? beto : ana);
        await settle();
      };

      await importBackup(respaldo(ayer));
      await settle();
      await vaciar(A);
      relojes.sello = selloDe();

      // Antes: «cambia» subía el respaldo de Ana a la nube de Beto, y «entra»
      // encolaba para Ana las filas con el reloj del archivo (sobre N).
      // R9-668 — la puerta está DESPUÉS de encolar (el import encola antes
      // del commit): en «cambia» las filas ya llevan el reloj de la
      // restauración y su entrada es de Ana, que espera a que Ana vuelva. Sin
      // entrada (como antes de R9-668) esas filas no subían nunca. En «entra»
      // no había cuenta al sellar: reloj del archivo, y nada en cola.
      const deAna =
        caso === 'cambia' ? COLECCIONES.map(c => `${ana}/${c}=W@sello`) : [];
      const local = await estadoA();
      expect({
        enLaPuerta,
        cola: estadoCola(A),
        subidas: mockDocSets.length,
        nubeAna: await estadoNube(ana),
        nubeBeto: await estadoNube(beto),
      }).toEqual({
        enLaPuerta: true, // CONTROL
        cola: deAna,
        subidas: 0,
        nubeAna: todas('N@haceUnaHora'),
        nubeBeto: todas(null),
      });
      A.stop();
      if (caso === 'cambia') {
        expect(local).toEqual(todas('W@sello'));
        await settle();
        await A.start(ana);
        await settle();
        await vaciar(A);
        expect({
          cola: estadoCola(A),
          nubeAna: await estadoNube(ana),
          nubeBeto: await estadoNube(beto),
        }).toEqual({
          cola: [],
          nubeAna: todas('W@sello'),
          nubeBeto: todas(null),
        });
        A.stop();
      }
    },
  );

  it('dos imports seguidos (el segundo, un respaldo MÁS VIEJO): el segundo gana en A, en la nube, en el otro y en uno nuevo', async () => {
    const uid = 'u-b-dos';
    const A = await aSincronizado(uid);

    await importBackup(respaldo(ayer));
    await settle();
    relojes.sello1 = selloDe();
    await importBackup(respaldo(T0 - 2 * DAY, W2));
    await vaciar(A);
    relojes.sello2 = selloDe();
    const a = {local: await estadoA(), nube: await estadoNube(uid)};
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, haceUnaHora, copias('N', haceUnaHora)),
    );
    const C = estadoOtro(await otroTelefono(uid, 0, {}));

    // Con el reloj del archivo: la nube con W2@(hace dos días) y B con N.
    expect(relojes.sello2).toBeGreaterThan(relojes.sello1);
    expect({a, B, C}).toEqual({
      a: {local: todas('W2@sello2'), nube: todas('W2@sello2')},
      B: {...todas('W2@sello2'), conflictos: []},
      C: {...todas('W2@sello2'), conflictos: []},
    });
  });

  it('una sección que el import NO escribió (degradada, con filas) no sube: la nube y lo local siguen iguales', async () => {
    const uid = 'u-b-degradada';
    const A = await aSincronizado(uid);

    const res = await importBackup(
      respaldo(
        ayer,
        {},
        {
          meta: {
            degradedSections: [
              'favorites',
              'notes',
              'highlights',
              'memoryDeck',
            ],
          },
        },
      ),
    );
    await vaciar(A);

    // Antes subían con el reloj del archivo (nube W, local N). Con el reloj
    // de la restauración volvían por LWW sobre lo que la guarda protegió.
    expect({
      fallidas: [...res.failedSections].sort(),
      local: await estadoA(),
      subidas: mockDocSets.length,
      nube: await estadoNube(uid),
    }).toEqual({
      fallidas: ['favorites', 'highlights', 'memoryDeck', 'notes'],
      local: todas('N@haceUnaHora'),
      subidas: 0,
      nube: todas('N@haceUnaHora'),
    });
    A.stop();
  });

  // Los relojes, de a uno: `s192-r9-126-relojes.test.ts`.
  describe('las notas del respaldo, con el fold real', () => {
    const nota = (verse: number, texto: string, t: number, id?: string) => ({
      id: id ?? `vnote:John:3:${verse}`,
      book: 'John',
      chapter: 3,
      verse,
      text: `texto de ${texto}`,
      note: texto,
      createdAt: new Date(t - DAY).toISOString(),
      updatedAt: new Date(t).toISOString(),
    });
    const filas = () =>
      (
        sqlite.raw
          .prepare('SELECT id, note, verse_text, updated_at FROM notes')
          .all() as Array<Record<string, string>>
      ).map(f => ({
        id: f.id,
        note: f.note,
        verse_text: f.verse_text,
        updated_at: Date.parse(f.updated_at),
      }));
    const soloNotas = (notes: unknown[], t = ayer) =>
      respaldo(t, {}, {notes, favorites: [], highlights: [], memoryDeck: {}});

    it('el fold de dos notas viejas del mismo versículo sigue eligiendo la más nueva, y sube una fila y dos lápidas', async () => {
      const uid = 'u-b-fold';
      await yaSincronizado(uid, haceUnaHora);
      const A = motorA();
      await A.start(uid);
      await settle();
      A.__setOnlineForTests(false);
      // Lejos del import de la prueba anterior: los tres relojes caben.
      await new Promise(r => setTimeout(r, 10));
      // El reloj del teléfono avanza mientras el import escribe.
      const run = sqlite.runAsync.bind(sqlite);
      sqlite.runAsync = async (sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO notes')) {
          const t = Date.now();
          while (Date.now() < t + 2);
        }
        return run(sql, params);
      };

      await importBackup(
        soloNotas([
          nota(16, 'vieja', T0 - 3 * DAY, 'note_vieja'),
          nota(16, 'nueva', T0 - 2 * DAY, 'note_nueva'),
          nota(17, 'otra', T0 - DAY),
        ]),
      );
      await settle();

      const porId = Object.fromEntries(filas().map(f => [f.id, f]));
      const tope = porId['vnote:John:3:17'].updated_at;
      expect(porId).toEqual({
        [NOTA_ID]: {
          id: NOTA_ID,
          note: 'vieja\n\nnueva',
          // Con un solo reloj para todas, «la más nueva» era la primera fila.
          verse_text: 'texto de nueva',
          // El fold toma el reloj de la restauración, no el del momento.
          updated_at: tope,
        },
        'vnote:John:3:17': {
          id: 'vnote:John:3:17',
          note: 'otra',
          verse_text: 'texto de otra',
          updated_at: tope,
        },
      });
      expect(
        cola(A).map(q => [q.id, q.data.deleted ? 'lapida' : q.data.updatedAt]),
      ).toEqual([
        ['vnote:John:3:17', tope],
        [NOTA_ID, tope],
        ['note_vieja', 'lapida'],
        ['note_nueva', 'lapida'],
      ]);
      A.stop();
    });
  });

  it('la ventana de 30 s: una edición del otro 10 s antes de restaurar queda como CONFLICTO en su teléfono, no como pérdida callada', async () => {
    const uid = 'u-b-ventana';
    relojes.hace10s = T0 - 10_000;
    await localA('N', relojes.hace10s);
    enNube(uid, 'N', relojes.hace10s);
    await yaSincronizado(uid, relojes.hace10s);
    const A = motorA();
    await A.start(uid);
    await settle();

    await importBackup(respaldo(ayer));
    await vaciar(A);
    relojes.sello = selloDe();
    const nubeFinal = await estadoNube(uid);
    A.stop();
    await settle();
    const B = estadoOtro(
      await otroTelefono(uid, relojes.hace10s, copias('N', relojes.hace10s)),
    );

    // Con el reloj del archivo B se quedaba con N sin enterarse (sin conflicto).
    expect({nubeFinal, B}).toEqual({
      nubeFinal: todas('W@sello'),
      B: {
        favorites: 'N@hace10s',
        notes: 'N@hace10s',
        highlights: 'N@hace10s',
        // El mazo no tiene campos materiales: LWW.
        memoryCards: 'W@sello',
        conflictos: ['favorites', 'notes', 'highlights'],
      },
    });
  });

  // R9-668 — el import encolaba DESPUÉS del commit (y del `multiSet`): una
  // fila sellada con el reloj de ahora cuya entrada no llegaba a la cola (el
  // proceso moría en el medio, el motor lanzaba, la cuenta cambiaba) quedaba
  // local para siempre: no subía, y por LWW el teléfono ignoraba toda edición
  // anterior del otro (la sonda S1 del revisor C). Ahora la entrada está en la
  // cola EN DISCO antes del commit, o no se escribe nada.
  describe('R9-668 — una fila con el reloj de la restauración no se escribe sin su entrada en la cola', () => {
    type MultiSet = (
      pairs: Array<[string, string]>,
      ...resto: unknown[]
    ) => Promise<void>;
    const almacen = AsyncStorage as unknown as {multiSet: MultiSet};
    /** Una puerta en el primer `multiSet` que lleva la clave `clave`: corre
     *  `antes`, y si no lanza, escribe. Devuelve cómo quitarla. Por asignación
     *  (REGLAS, S57): aquí nadie espía el mock. */
    function puertaEnMultiSet(
      clave: string,
      antes: () => Promise<void>,
    ): () => void {
      const real = almacen.multiSet;
      let usada = false;
      almacen.multiSet = async (pairs, ...resto) => {
        if (!usada && pairs.some(([k]) => k === clave)) {
          usada = true;
          await antes();
        }
        return real(pairs, ...resto);
      };
      return () => {
        almacen.multiSet = real;
      };
    }
    /** La cola como está EN DISCO (lo que un proceso nuevo leería). */
    const colaEnDisco = async (): Promise<string[]> =>
      (JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]') as Cola).map(
        q => `${q.uid}/${q.collection}=${resumen(q.collection, q.data)}`,
      );
    const rechazoDe = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: Error) => e.message,
      );

    it('el proceso muere tras el commit: la cola ya estaba en disco, y al volver lo restaurado sube a la cuenta', async () => {
      const uid = 'u-668-muere';
      const A = await aSincronizado(uid);
      // El `multiSet` del respaldo (el que lleva el mazo) no vuelve: el disco
      // queda como si el proceso muriera ahí, con el commit de SQLite hecho.
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      let enLaPuerta = false;
      const quitar = puertaEnMultiSet(MAZO, async () => {
        enLaPuerta = true;
        await puerta;
      });
      const importando = importBackup(respaldo(ayer));
      try {
        for (let k = 0; k < 20 && !enLaPuerta; k++) await settle();
        relojes.sello = selloDe();
        const alMorir = {
          enLaPuerta,
          local: await estadoA(),
          enDisco: await colaEnDisco(),
          // El motor está en línea: lo encolado espera a que el import
          // termine de escribir (el mazo todavía no está en disco).
          subidas: mockDocSets.length,
        };
        // Reinicio: otro motor, sobre el mismo disco.
        A.stop();
        await settle();
        const A2 = motorA();
        await A2.start(uid);
        await settle();
        await vaciar(A2);
        const alVolver = {
          local: await estadoA(),
          cola: estadoCola(A2),
          nube: await estadoNube(uid),
        };
        A2.stop();
        await settle();
        const B = estadoOtro(
          await otroTelefono(uid, haceUnaHora, copias('N', haceUnaHora)),
        );

        // Antes: la cola en disco vacía, y tras el reinicio A con W@sello y
        // la nube y el otro con N para siempre.
        expect({alMorir, alVolver, B}).toEqual({
          alMorir: {
            enLaPuerta: true, // CONTROL: el import esperaba tras el commit
            local: {...todas('W@sello'), memoryCards: 'N@haceUnaHora'},
            enDisco: COLECCIONES.map(c => `${uid}/${c}=W@sello`),
            subidas: 0,
          },
          alVolver: {
            local: todas('W@sello'),
            cola: [],
            nube: todas('W@sello'),
          },
          B: {...todas('W@sello'), conflictos: []},
        });
      } finally {
        abrir();
        await importando.catch(() => undefined);
        quitar();
      }
    });

    it('el motor no puede tomar el lote: el import se rechaza y no deja ninguna fila sellada', async () => {
      const uid = 'u-668-lanza';
      const A = await aSincronizado(uid);
      const motor = A as unknown as Record<string, unknown>;
      const lanza = () => {
        throw new Error('el motor no encola');
      };
      // Los dos caminos: el de antes (`queueWrites`, tras el commit) y el de
      // ahora.
      motor.queueWrites = lanza;
      motor.queueRestored = lanza;
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      delete motor.queueWrites;
      delete motor.queueRestored;
      await settle();
      await vaciar(A);

      // Antes: A con W@sello, nada en cola y la nube con N (la sonda S1).
      expect({
        rechazo,
        local: await estadoA(),
        cola: estadoCola(A),
        nube: await estadoNube(uid),
      }).toEqual({
        rechazo: 'el motor no encola',
        local: todas('N@haceUnaHora'),
        cola: [],
        nube: todas('N@haceUnaHora'),
      });
      A.stop();
    });

    it('la cuenta cambia mientras el import escribe, antes de encolar: se rechaza, y no queda nada sellado sin cola', async () => {
      const ana = 'u-668-ana';
      const beto = 'u-668-beto';
      await yaSincronizado(beto, haceUnaHora);
      const A = await aSincronizado(ana);
      // La puerta: dentro de la transacción, antes de encolar (como la S5).
      let enLaPuerta = false;
      const run = sqlite.runAsync.bind(sqlite);
      sqlite.runAsync = async (sql: string, params?: unknown[]) => {
        const r = await run(sql, params);
        if (!enLaPuerta && sql.includes('DELETE FROM favorites')) {
          enLaPuerta = true;
          A.stop();
          await A.start(beto);
          await settle();
        }
        return r;
      };
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      sqlite.runAsync = run;
      await settle();
      await vaciar(A);

      // Antes: el import terminaba, A con W@sello y nada en cola: las filas
      // de Ana no subían nunca.
      expect({
        enLaPuerta,
        rechazo,
        local: await estadoA(),
        cola: estadoCola(A),
        subidas: mockDocSets.length,
        nubeAna: await estadoNube(ana),
        nubeBeto: await estadoNube(beto),
      }).toEqual({
        enLaPuerta: true, // CONTROL
        rechazo:
          'SyncEngine: the account of the queue changed during the restore',
        local: todas('N@haceUnaHora'),
        cola: [],
        subidas: 0,
        nubeAna: todas('N@haceUnaHora'),
        nubeBeto: todas(null),
      });
      A.stop();
    });

    it('la cola no llega al disco: el import se rechaza, sin escribir nada y sin dejar nada en cola', async () => {
      const uid = 'u-668-disco';
      const A = await aSincronizado(uid);
      let rechazadas = 0;
      const quitar = puertaEnMultiSet(QUEUE_KEY, async () => {
        rechazadas += 1;
        throw new Error('disco lleno');
      });
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      quitar();
      await settle();
      await vaciar(A);

      expect({
        rechazadas,
        rechazo,
        local: await estadoA(),
        cola: estadoCola(A),
        enDisco: await colaEnDisco(),
        subidas: mockDocSets.length,
      }).toEqual({
        rechazadas: 1, // CONTROL: fue la escritura de la cola la que falló
        rechazo: 'SyncEngine: the restore did not reach the queue on disk',
        local: todas('N@haceUnaHora'),
        cola: [],
        enDisco: [],
        subidas: 0,
      });
      A.stop();
    });

    it('el commit falla después de encolar: lo encolado se retira, y vuelve a la cola lo que cada doc tenía esperando', async () => {
      const uid = 'u-668-commit';
      const A = await aSincronizado(uid);
      A.__setOnlineForTests(false);
      // Sin red, el usuario borra el favorito y el subrayado: dos lápidas.
      await bibleDB.removeFavorite(FAV_ID);
      A.queueDelete('favorites', FAV_ID, remotos('N', haceUnaHora).favorites);
      await highlightsSyncAdapter.applyRemoteDelete(SUB_ID);
      A.queueDelete('highlights', SUB_ID, remotos('N', haceUnaHora).highlights);
      await settle();
      const lapidas = cola(A).map(q => [q.collection, q.data.deleted]);
      let enLaPuerta: string[] = [];
      sqlite.antesDelCommit = async () => {
        sqlite.antesDelCommit = null;
        enLaPuerta = cola(A).map(q => `${q.collection}=${q.data.deleted}`);
        throw new Error('el commit falla');
      };
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      await settle();
      const trasElRechazo = cola(A).map(q => [q.collection, q.data.deleted]);
      const enDisco = (
        JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]') as Cola
      ).map(q => [q.collection, q.data.deleted]);
      A.__setOnlineForTests(true);
      await vaciar(A);
      const nubeFav = await nube(uid, 'favorites', FAV_ID);
      const nubeSub = await nube(uid, 'highlights', SUB_ID);

      expect({
        enLaPuerta,
        rechazo,
        trasElRechazo,
        enDisco,
        local: await estadoA(),
        nube: [
          nubeFav?.deleted,
          nubeSub?.deleted,
          (await estadoNube(uid)).notes,
          (await estadoNube(uid)).memoryCards,
        ],
      }).toEqual({
        // CONTROL: en la puerta las cuatro entradas del import ocupaban la
        // cola, y las dos lápidas estaban reemplazadas.
        enLaPuerta: [
          'favorites=false',
          'highlights=false',
          'notes=false',
          'memoryCards=false',
        ],
        rechazo: 'el commit falla',
        trasElRechazo: lapidas,
        enDisco: lapidas,
        local: {
          favorites: null,
          notes: 'N@haceUnaHora',
          highlights: null,
          memoryCards: 'N@haceUnaHora',
        },
        // Los borrados del usuario suben; nada del respaldo.
        nube: [true, true, 'N@haceUnaHora', 'N@haceUnaHora'],
      });
      expect(lapidas).toEqual([
        ['favorites', true],
        ['highlights', true],
      ]);
      A.stop();
    });

    // R9-671 (rC9) — la guarda «el mazo no sube si AsyncStorage falló» no
    // tenía prueba (374 de 374 verdes sin ella). El mazo vive en AsyncStorage:
    // subido con su escritura local fallida, la nube quedaba adelante de lo
    // que el teléfono tiene. Desde R9-668 la guarda es retirar sus entradas.
    describe('R9-671 rC9 — el `multiSet` del respaldo falla', () => {
      const subidasDelMazo = () =>
        mockDocSets
          .filter(s => s.path.endsWith('/memoryCards'))
          .map(s => resumen('memoryCards', s.data as Data));

      it('el mazo no sube (el teléfono no lo tiene), y lo de SQLite sí', async () => {
        const uid = 'u-671-rc9';
        const A = await aSincronizado(uid);
        let fallos = 0;
        let subidasAntesDelFallo = -1;
        const quitar = puertaEnMultiSet(MAZO, async () => {
          fallos += 1;
          // El `multiSet` tarda en fallar, y el motor (en línea) tiene tiempo
          // de sobra para vaciar la cola: lo encolado espera al import.
          await vaciar(A);
          subidasAntesDelFallo = mockDocSets.length;
          throw new Error('disco lleno');
        });
        const res = await importBackup(respaldo(ayer));
        quitar();
        await vaciar(A);
        relojes.sello = selloDe();

        expect({
          fallos,
          subidasAntesDelFallo,
          fallo: res.asyncStorageWriteFailed,
          local: await estadoA(),
          cola: estadoCola(A),
          nube: await estadoNube(uid),
          subidasDelMazo: subidasDelMazo(),
        }).toEqual({
          fallos: 1, // CONTROL: falló el `multiSet` del respaldo, no la cola
          subidasAntesDelFallo: 0,
          fallo: true,
          local: {...todas('W@sello'), memoryCards: 'N@haceUnaHora'},
          cola: [],
          // CONTROL: lo de SQLite subió, con el motor en línea todo el rato.
          nube: {...todas('W@sello'), memoryCards: 'N@haceUnaHora'},
          subidasDelMazo: [],
        });
        A.stop();
      });

      it('y la edición de la tarjeta que esperaba en la cola sigue ahí, y sube ella', async () => {
        const uid = 'u-671-rc9-edicion';
        const A = await aSincronizado(uid);
        A.__setOnlineForTests(false);
        // Sin red, el usuario repasó la tarjeta hace cinco minutos.
        relojes.hace5min = T0 - 5 * 60_000;
        const repasada = remotos('L', relojes.hace5min).memoryCards;
        await mazoEspejo.applyRemoteUpsert(CARTA_ID, repasada as never);
        A.queueWrite('memoryCards', CARTA_ID, repasada);
        await settle();
        const quitar = puertaEnMultiSet(MAZO, async () => {
          throw new Error('disco lleno');
        });
        const res = await importBackup(respaldo(ayer));
        quitar();
        await settle();
        relojes.sello = selloDe();
        const sinRed = estadoCola(A);
        A.__setOnlineForTests(true);
        await vaciar(A);

        expect({
          fallo: res.asyncStorageWriteFailed,
          sinRed,
          local: await estadoA(),
          nube: await estadoNube(uid),
          subidasDelMazo: subidasDelMazo(),
        }).toEqual({
          fallo: true,
          sinRed: [
            `${uid}/memoryCards=L@hace5min`,
            `${uid}/favorites=W@sello`,
            `${uid}/notes=W@sello`,
            `${uid}/highlights=W@sello`,
          ],
          local: {...todas('W@sello'), memoryCards: 'L@hace5min'},
          nube: {...todas('W@sello'), memoryCards: 'L@hace5min'},
          subidasDelMazo: ['L@hace5min'],
        });
        A.stop();
      });

      // S193 (revisor I, hallazgos 1 y 2) — la entrada que el import
      // reemplaza puede tener su push EN VUELO (el flush la tomó antes de
      // que el import retuviera las subidas). `withdraw` la reponía sin
      // saber cómo terminó ese push: si terminó bien, volvía a subir (y
      // pisaba lo que el otro teléfono hubiera escrito en medio); si falló,
      // la rama de error del flush cambiaba el objeto de la entrada del
      // respaldo, `withdraw` no la encontraba, y el mazo del respaldo subía
      // con su escritura local fallida (la guarda de rC9), sin la edición.
      describe('con el push de la tarjeta EN VUELO cuando el import la reemplaza', () => {
        /** Lo que la cola tiene de la tarjeta, con los intentos contados. */
        const delMazo = (A: SyncEngine): string[] =>
          A.__getQueueForTests()
            .filter(q => q.collection === 'memoryCards')
            .map(
              q =>
                `${q.uid}/${resumen('memoryCards', q.data as unknown as Data)} intentos=${q.attempts}`,
            );
        const entradaDelMazo = (A: SyncEngine) =>
          A.__getQueueForTests().find(q => q.collection === 'memoryCards');

        /** A en sesión; el usuario repasa la tarjeta (L, hace cinco minutos)
         *  y su push queda en vuelo: termina cuando la prueba diga, y como
         *  diga. */
        async function conElPushEnVuelo(uid: string) {
          const A = await aSincronizado(uid);
          relojes.hace5min = T0 - 5 * 60_000;
          const push = {retenidos: 0, bien: () => {}, mal: () => {}};
          mockSetGate = (path: string) => {
            if (!path.endsWith('/memoryCards') || push.retenidos > 0) {
              return undefined;
            }
            push.retenidos += 1;
            return new Promise<void>((resolve, reject) => {
              push.bien = resolve;
              push.mal = () => reject(new Error('permission-denied'));
            });
          };
          const repasada = remotos('L', relojes.hace5min).memoryCards;
          await mazoEspejo.applyRemoteUpsert(CARTA_ID, repasada as never);
          A.queueWrite('memoryCards', CARTA_ID, repasada);
          await settle();
          return {A, push};
        }

        /** El import, con el `multiSet` del respaldo que falla: en su puerta
         *  (el import ya encoló y ya hizo commit) corre `mientras`. */
        async function importaYElMultiSetFalla(
          A: SyncEngine,
          mientras: () => Promise<void>,
        ) {
          let enLaPuerta: unknown = null;
          const quitar = puertaEnMultiSet(MAZO, async () => {
            relojes.sello = selloDe();
            enLaPuerta = {cola: delMazo(A), subidas: subidasDelMazo()};
            await mientras();
            throw new Error('disco lleno');
          });
          try {
            const res = await importBackup(respaldo(ayer));
            return {
              enLaPuerta,
              fallo: res.asyncStorageWriteFailed,
              alVolver: delMazo(A),
            };
          } finally {
            quitar();
          }
        }

        it.each([
          ['y nadie más la toca', false],
          ['y el otro teléfono la repasa después', true],
        ])(
          'el push termina bien, %s: la entrada ya subida no vuelve a la cola, y la tarjeta sube una sola vez',
          async (_caso, conOtro) => {
            const uid = `u-668-vuelo-bien-${conOtro}`;
            const {A, push} = await conElPushEnVuelo(uid);
            const enVuelo = {retenidos: push.retenidos, cola: delMazo(A)};
            let trasElPush: unknown = null;
            const r = await importaYElMultiSetFalla(A, async () => {
              push.bien();
              await settle();
              trasElPush = {cola: delMazo(A), subidas: subidasDelMazo()};
              if (!conOtro) return;
              relojes.hace1min = T0 - 60_000;
              escribeOtro(
                uid,
                'memoryCards',
                CARTA_ID,
                remotos('N2', relojes.hace1min).memoryCards,
              );
              await settle();
            });
            await vaciar(A);

            // Antes: `alVolver` con `L@hace5min` repuesta, dos subidas de L,
            // y con el otro teléfono la nube en `L@hace5min` (pisada) y este
            // teléfono en `N2@hace1min`.
            const final = conOtro ? 'N2@hace1min' : 'L@hace5min';
            expect({
              enVuelo,
              ...r,
              trasElPush,
              subidasDelMazo: subidasDelMazo(),
              local: await estadoA(),
              nube: await estadoNube(uid),
              cola: estadoCola(A),
            }).toEqual({
              // CONTROL: el push salió y no había vuelto…
              enVuelo: {retenidos: 1, cola: [`${uid}/L@hace5min intentos=0`]},
              // …cuando el import ya ocupaba su hueco (la carrera ocurrió).
              enLaPuerta: {cola: [`${uid}/W@sello intentos=0`], subidas: []},
              trasElPush: {
                cola: [`${uid}/W@sello intentos=0`],
                subidas: ['L@hace5min'],
              },
              fallo: true,
              alVolver: [],
              subidasDelMazo: ['L@hace5min'],
              local: {...todas('W@sello'), memoryCards: final},
              nube: {...todas('W@sello'), memoryCards: final},
              cola: [],
            });
            A.stop();
          },
        );

        it('el push falla: el mazo del respaldo sale de la cola igual, y la edición vuelve con ese intento contado y sube ella', async () => {
          const uid = 'u-668-vuelo-falla';
          const {A, push} = await conElPushEnVuelo(uid);
          const enVuelo = {retenidos: push.retenidos, cola: delMazo(A)};
          let trasElPush: unknown = null;
          const r = await importaYElMultiSetFalla(A, async () => {
            push.mal();
            await settle();
            trasElPush = {cola: delMazo(A), subidas: subidasDelMazo()};
          });
          await vaciar(A);
          const enElBackoff = {
            cola: delMazo(A),
            subidas: subidasDelMazo(),
            nube: (await estadoNube(uid)).memoryCards,
          };
          // Pasado el backoff de ese intento, la edición sube.
          const despues = Date.now() + retryDelayMs(1) + 1000;
          const ahora = jest.spyOn(Date, 'now').mockReturnValue(despues);
          try {
            await vaciar(A);
          } finally {
            ahora.mockRestore();
          }

          // Antes: `alVolver` y `enElBackoff.cola` con `W@sello intentos=1`
          // (el mazo del respaldo seguía en cola, sin la edición), y al final
          // la nube sin `L`.
          expect({
            enVuelo,
            ...r,
            trasElPush,
            enElBackoff,
            subidasDelMazo: subidasDelMazo(),
            local: await estadoA(),
            nube: await estadoNube(uid),
            cola: estadoCola(A),
          }).toEqual({
            enVuelo: {retenidos: 1, cola: [`${uid}/L@hace5min intentos=0`]},
            enLaPuerta: {cola: [`${uid}/W@sello intentos=0`], subidas: []},
            // CONTROL: el intento fallido se contó sobre la entrada del
            // respaldo (otro objeto en el hueco: R9-34).
            trasElPush: {cola: [`${uid}/W@sello intentos=1`], subidas: []},
            fallo: true,
            alVolver: [`${uid}/L@hace5min intentos=1`],
            enElBackoff: {
              cola: [`${uid}/L@hace5min intentos=1`],
              subidas: [],
              nube: 'N@haceUnaHora',
            },
            subidasDelMazo: ['L@hace5min'],
            local: {...todas('W@sello'), memoryCards: 'L@hace5min'},
            nube: {...todas('W@sello'), memoryCards: 'L@hace5min'},
            cola: [],
          });
          A.stop();
        });

        it('el push no vuelve: el import no lo espera, y la edición vuelve a su hueco tal cual (cuando su push llega, la encuentra y sale una vez)', async () => {
          const uid = 'u-668-vuelo-nunca';
          const {A, push} = await conElPushEnVuelo(uid);
          const entrada = entradaDelMazo(A);
          const r = await importaYElMultiSetFalla(A, () => vaciar(A));
          const laMisma = entradaDelMazo(A) === entrada;
          await vaciar(A);
          const sinVolver = {
            retenidos: push.retenidos,
            cola: delMazo(A),
            subidas: mockDocSets.length,
          };
          // Y vuelve, mucho después.
          push.bien();
          await settle();
          await vaciar(A);

          expect({
            ...r,
            laMisma,
            sinVolver,
            subidasDelMazo: subidasDelMazo(),
            local: await estadoA(),
            nube: await estadoNube(uid),
            cola: estadoCola(A),
          }).toEqual({
            enLaPuerta: {cola: [`${uid}/W@sello intentos=0`], subidas: []},
            fallo: true,
            alVolver: [`${uid}/L@hace5min intentos=0`],
            laMisma: true,
            // CONTROL: el import volvió con el push todavía en vuelo (y con
            // él, el flush de la sesión: nada sube mientras tanto).
            sinVolver: {
              retenidos: 1,
              cola: [`${uid}/L@hace5min intentos=0`],
              subidas: 0,
            },
            subidasDelMazo: ['L@hace5min'],
            local: {...todas('W@sello'), memoryCards: 'L@hace5min'},
            nube: {...todas('W@sello'), memoryCards: 'L@hace5min'},
            cola: [],
          });
          A.stop();
        });

        it('el push falla y el usuario repasa la tarjeta otra vez antes de que el `multiSet` falle: esa edición no es del import, se queda y sube', async () => {
          const uid = 'u-668-vuelo-edita';
          const {A, push} = await conElPushEnVuelo(uid);
          let trasElPush: string[] = [];
          const r = await importaYElMultiSetFalla(A, async () => {
            push.mal();
            await settle();
            trasElPush = delMazo(A);
            relojes.despues = selloDe() + 1;
            const otraVez = remotos('N2', relojes.despues).memoryCards;
            await mazoEspejo.applyRemoteUpsert(CARTA_ID, otraVez as never);
            A.queueWrite('memoryCards', CARTA_ID, otraVez);
            await settle();
          });
          await vaciar(A);

          // Buscada por su hueco (cuenta, colección e id) y no por lo que el
          // import encoló, `withdraw` se llevaba esta edición: `alVolver` con
          // `L@hace5min`, y `N2@despues` no subía nunca.
          expect({
            retenidos: push.retenidos,
            ...r,
            trasElPush,
            subidasDelMazo: subidasDelMazo(),
            local: await estadoA(),
            nube: await estadoNube(uid),
            cola: estadoCola(A),
          }).toEqual({
            // CONTROL: el push salió, el import ocupó su hueco, y el intento
            // fallido se contó sobre la entrada del respaldo antes de que el
            // usuario editara.
            retenidos: 1,
            enLaPuerta: {cola: [`${uid}/W@sello intentos=0`], subidas: []},
            trasElPush: [`${uid}/W@sello intentos=1`],
            fallo: true,
            alVolver: [`${uid}/N2@despues intentos=0`],
            subidasDelMazo: ['N2@despues'],
            local: {...todas('W@sello'), memoryCards: 'N2@despues'},
            nube: {...todas('W@sello'), memoryCards: 'N2@despues'},
            cola: [],
          });
          A.stop();
        });

        it('la sesión se cierra con el push en vuelo, se restaura sin sesión y el push llega entonces: tampoco vuelve a la cola de esa cuenta', async () => {
          const uid = 'u-668-vuelo-stop';
          const {A, push} = await conElPushEnVuelo(uid);
          A.stop();
          await settle();
          const r = await importaYElMultiSetFalla(A, async () => {
            push.bien();
            await settle();
          });
          const sinSesion = {cola: delMazo(A), subidas: subidasDelMazo()};
          await A.start(uid);
          await settle();
          await vaciar(A);

          // Con la marca puesta después de mirar la sesión: `alVolver` con
          // `L@hace5min`, que sube otra vez cuando la cuenta vuelve.
          expect({
            retenidos: push.retenidos,
            ...r,
            sinSesion,
            subidasDelMazo: subidasDelMazo(),
            nube: await estadoNube(uid),
            cola: estadoCola(A),
          }).toEqual({
            // CONTROL: el push salió antes del `stop()`, y sin sesión el
            // import encoló para la dueña del almacén.
            retenidos: 1,
            enLaPuerta: {cola: [`${uid}/W@sello intentos=0`], subidas: []},
            fallo: true,
            alVolver: [],
            sinSesion: {cola: [], subidas: ['L@hace5min']},
            subidasDelMazo: ['L@hace5min'],
            nube: {...todas('W@sello'), memoryCards: 'L@hace5min'},
            cola: [],
          });
          A.stop();
        });

        // R9-703 (S193, revisor I2) — todo lo de arriba pasa por
        // `withdraw('memoryCards')` (el `multiSet` falla, con el commit
        // hecho). La otra rama es el COMMIT que falla: `BackupService` retira
        // el lote ENTERO (`withdraw()` sin colección), y la marca de «el
        // servidor ya la tomó» (`landed`) tiene que valer ahí también. Sin
        // ella, la edición del favorito que ya subió vuelve a la cola, sube
        // otra vez, y pisa lo que el otro teléfono escribió en medio.
        it.each([
          ['y nadie más lo toca', false],
          ['y el otro teléfono lo edita después', true],
        ])(
          'R9-703: el COMMIT del import falla con el push de un FAVORITO en vuelo, que termina bien, %s: la edición ya subida no vuelve a la cola, y el favorito sube una sola vez',
          async (_caso, conOtro) => {
            const uid = `u-703-commit-${conOtro}`;
            const A = await aSincronizado(uid);
            relojes.hace5min = T0 - 5 * 60_000;
            const delFavorito = (): string[] =>
              A.__getQueueForTests()
                .filter(q => q.collection === 'favorites')
                .map(
                  q =>
                    `${q.uid}/${resumen('favorites', q.data as unknown as Data)} intentos=${q.attempts}`,
                );
            const subidasDelFavorito = () =>
              mockDocSets
                .filter(s => s.path.endsWith('/favorites'))
                .map(s => resumen('favorites', s.data as Data));
            // Con red, el usuario edita el favorito (L, hace cinco minutos) y
            // su push queda en vuelo.
            const push = {retenidos: 0, bien: () => {}};
            mockSetGate = (path: string) => {
              if (!path.endsWith('/favorites') || push.retenidos > 0) {
                return undefined;
              }
              push.retenidos += 1;
              return new Promise<void>(resolve => {
                push.bien = resolve;
              });
            };
            const editado = remotos('L', relojes.hace5min).favorites;
            await favoritosEspejo.applyRemoteUpsert(FAV_ID, editado as never);
            A.queueWrite('favorites', FAV_ID, editado);
            await settle();
            const enVuelo = {retenidos: push.retenidos, cola: delFavorito()};
            // La puerta: el import ya escribió y ya encoló; el push termina
            // bien, y recién entonces el commit falla.
            let enLaPuerta: unknown = null;
            let trasElPush: unknown = null;
            sqlite.antesDelCommit = async () => {
              sqlite.antesDelCommit = null;
              relojes.sello = selloDe();
              enLaPuerta = {
                cola: delFavorito(),
                otras: cola(A).filter(q => q.collection !== 'favorites').length,
                subidas: subidasDelFavorito(),
              };
              push.bien();
              await settle();
              trasElPush = {cola: delFavorito(), subidas: subidasDelFavorito()};
              if (conOtro) {
                relojes.hace1min = T0 - 60_000;
                escribeOtro(
                  uid,
                  'favorites',
                  FAV_ID,
                  remotos('N2', relojes.hace1min).favorites,
                );
                await settle();
              }
              throw new Error('el commit falla');
            };
            const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
            const alVolver = {
              cola: estadoCola(A),
              enDisco: await colaEnDisco(),
            };
            await vaciar(A);

            // Con `landed` sin valer en el `withdraw()` entero: `alVolver` con
            // `L@hace5min` repuesta (en memoria y en disco), dos subidas de L,
            // y con el otro teléfono la nube en `L@hace5min` (pisada).
            const final = conOtro ? 'N2@hace1min' : 'L@hace5min';
            expect({
              enVuelo,
              enLaPuerta,
              trasElPush,
              rechazo,
              alVolver,
              subidasDelFavorito: subidasDelFavorito(),
              local: await estadoA(),
              nube: await estadoNube(uid),
              cola: estadoCola(A),
            }).toEqual({
              // CONTROL: el push salió y no había vuelto…
              enVuelo: {retenidos: 1, cola: [`${uid}/L@hace5min intentos=0`]},
              // …cuando el import ya ocupaba su hueco, con las otras tres.
              enLaPuerta: {
                cola: [`${uid}/W@sello intentos=0`],
                otras: 3,
                subidas: [],
              },
              trasElPush: {
                cola: [`${uid}/W@sello intentos=0`],
                subidas: ['L@hace5min'],
              },
              rechazo: 'el commit falla',
              alVolver: {cola: [], enDisco: []},
              subidasDelFavorito: ['L@hace5min'],
              // El rollback deja lo de antes; nada del respaldo sube.
              local: {...todas('N@haceUnaHora'), favorites: final},
              nube: {...todas('N@haceUnaHora'), favorites: final},
              cola: [],
            });
            A.stop();
          },
        );
      });
    });
  });

  // R9-669 — la transacción del import no es exclusiva (R9-31, aceptado): un
  // snapshot que el motor aplicaba ADENTRO, entre el `DELETE` y el `INSERT`
  // de un doc que el respaldo trae, hacía fallar el import entero (`UNIQUE
  // constraint failed`), y lo aplicado adentro se iba con el rollback con el
  // cursor ya avanzado (la sonda S5 del revisor C). Ahora el motor no aplica
  // nada de la nube al almacén mientras el import lo reemplaza: espera.
  describe('R9-669 — el motor no aplica nada de la nube mientras el import reemplaza el almacén', () => {
    const rechazoDe = (p: Promise<unknown>) =>
      p.then(
        () => null,
        (e: Error) => e.message,
      );
    /** Una puerta dentro de la transacción: tras la primera sentencia que
     *  contiene `sql`, con ella ya corrida. */
    function puertaTras(sql: string, hacer: () => Promise<void>): () => void {
      const run = sqlite.runAsync.bind(sqlite);
      let usada = false;
      sqlite.runAsync = async (texto: string, params?: unknown[]) => {
        const r = await run(texto, params);
        if (!usada && texto.includes(sql)) {
          usada = true;
          await hacer();
        }
        return r;
      };
      return () => {
        sqlite.runAsync = run;
      };
    }

    it.each([
      ['dentro de la ventana de 30 s', 20_000],
      ['fuera de la ventana', 4 * 60_000],
    ])(
      'un `start()` entre el DELETE y el INSERT de favoritos, con una edición del otro por llegar (%s): el import no falla',
      async (_titulo, hace) => {
        const uid = `u-669-s5-${hace}`;
        await localA('N', haceUnaHora);
        enNube(uid, 'N', haceUnaHora);
        await yaSincronizado(uid, haceUnaHora);
        await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
        relojes.reciente = T0 - hace;
        enNube(uid, 'N2', relojes.reciente);
        const A = motorA();
        let enLaPuerta: unknown = null;
        const quitar = puertaTras('DELETE FROM favorites', async () => {
          await A.start(uid);
          await settle();
          enLaPuerta = {
            entregas: mockDelivered.filter(d => d.via === 'attach').length,
            local: await estadoA(),
          };
        });
        const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
        quitar();
        await settle();
        await vaciar(A);
        const f = filaFavorito(sqlite, FAV_ID);
        if (f?.note?.startsWith('W')) relojes.sello = f.updatedAt;
        const a = {
          local: await estadoA(),
          cola: estadoCola(A),
          nube: await estadoNube(uid),
          conflictos: A.__getConflictsForTests().map(c => c.collection),
        };
        A.stop();
        await settle();
        const B = estadoOtro(
          await otroTelefono(
            uid,
            relojes.reciente,
            copias('N2', relojes.reciente),
          ),
        );

        // Antes: `UNIQUE constraint failed: favorites.id`, las tres filas de
        // SQLite de vuelta en N (N2 deshecha con el rollback, el cursor ya en
        // `reciente`) y el mazo con N2.
        const dentro = hace < 30_000;
        expect({enLaPuerta, rechazo, a, B}).toEqual({
          enLaPuerta: {
            // CONTROL: los cuatro docs del otro llegaron con la transacción
            // abierta, y ninguno tocó el almacén (el favorito, ya borrado).
            entregas: 4,
            local: {...todas('N@haceUnaHora'), favorites: null},
          },
          rechazo: null,
          a: {
            local: todas('W@sello'),
            cola: [],
            nube: todas('W@sello'),
            // Una edición del otro 20 s antes de restaurar: conflicto (como
            // con el `start()` antes del commit); de hace 4 min, LWW.
            conflictos: dentro ? ['favorites', 'notes', 'highlights'] : [],
          },
          B: dentro
            ? {
                ...todas('N2@reciente'),
                memoryCards: 'W@sello',
                conflictos: ['favorites', 'notes', 'highlights'],
              }
            : {...todas('W@sello'), conflictos: []},
        });
      },
    );

    it('el import espera al cambio de la nube que se estaba aplicando cuando empezó', async () => {
      const uid = 'u-669-en-vuelo';
      const A = await aSincronizado(uid);
      relojes.hace4min = T0 - 4 * 60_000;
      // La escritura local del favorito que llega tarda: el motor ya leyó la
      // copia local (N) y decidió por LWW.
      let abrir!: () => void;
      const puerta = new Promise<void>(r => (abrir = r));
      const real = favoritosEspejo.applyRemoteUpsert;
      let enVuelo = false;
      favoritosEspejo.applyRemoteUpsert = async (id, data) => {
        enVuelo = true;
        await puerta;
        return real(id, data);
      };
      const sentencias: string[] = [];
      const run = sqlite.runAsync.bind(sqlite);
      sqlite.runAsync = async (sql: string, params?: unknown[]) => {
        sentencias.push(sql);
        return run(sql, params);
      };
      let antesDeAbrir: unknown = null;
      try {
        escribeOtro(
          uid,
          'favorites',
          FAV_ID,
          remotos('N2', relojes.hace4min).favorites,
        );
        await settle();
        // Sin esperar al import (REGLAS, S57): tiene que quedar detrás.
        const importando = importBackup(respaldo(ayer));
        await settle();
        antesDeAbrir = {
          enVuelo,
          borrados: sentencias.filter(s => s.includes('DELETE FROM')).length,
        };
        abrir();
        await importando;
      } finally {
        abrir();
        favoritosEspejo.applyRemoteUpsert = real;
        sqlite.runAsync = run;
      }
      await vaciar(A);
      relojes.sello = selloDe();

      // Sin la espera, la escritura de N2 (decidida contra N) caía después
      // sobre la fila restaurada: A con N2 y la nube con W.
      expect({
        antesDeAbrir,
        local: await estadoA(),
        nube: await estadoNube(uid),
      }).toEqual({
        // CONTROL: el cambio estaba a medio aplicar, y el import no había
        // borrado nada todavía.
        antesDeAbrir: {enVuelo: true, borrados: 0},
        local: todas('W@sello'),
        nube: todas('W@sello'),
      });
      A.stop();
    });

    it('lo que llega durante la transacción no se pierde si el import falla: se aplica después del rollback', async () => {
      const uid = 'u-669-rollback';
      const A = await aSincronizado(uid);
      // El otro teléfono escribe una nota de OTRO versículo con la transacción
      // abierta; después, el commit falla.
      const OTRA = 'vnote:John:3:17';
      relojes.haceUnMinuto = T0 - 60_000;
      let enLaPuerta: unknown = null;
      sqlite.antesDelCommit = async () => {
        sqlite.antesDelCommit = null;
        escribeOtro(uid, 'notes', OTRA, {
          ...notaRemota('N2: otra nota', relojes.haceUnMinuto, ayer),
          verse: 17,
        });
        await settle();
        enLaPuerta = {
          entregas: mockDelivered.filter(d => d.via === 'fire').length,
          otra: filaNota(sqlite, OTRA),
        };
        throw new Error('el commit falla');
      };
      // Las entregas de antes de la puerta no cuentan.
      mockDelivered.length = 0;
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      await settle();
      const otra = filaNota(sqlite, OTRA);

      // Antes: la nota se aplicaba adentro, se iba con el rollback, y el
      // cursor de notas ya estaba en su reloj.
      expect({
        enLaPuerta,
        rechazo,
        otra: otra && `${otra.note}@${reloj(otra.updatedAt)}`,
        local: await estadoA(),
      }).toEqual({
        // CONTROL: llegó con la transacción abierta, y no tocó el almacén.
        enLaPuerta: {entregas: 1, otra: null},
        rechazo: 'el commit falla',
        otra: 'N2: otra nota@haceUnMinuto',
        local: todas('N@haceUnaHora'),
      });
      A.stop();
    });

    it('un borrado real en la nube que llega durante la transacción no se lleva la fila recién restaurada', async () => {
      const uid = 'u-669-borrado';
      const A = await aSincronizado(uid);
      let entregas = 0;
      const quitar = puertaTras('INSERT INTO favorites', async () => {
        mockDelivered.length = 0;
        // Un borrado de verdad (no una lápida): el doc deja la nube.
        coleccion(uid, 'favorites').__fire([
          {
            type: 'removed',
            doc: {
              id: docIdDe(FAV_ID),
              exists: true,
              data: () => remotos('N', haceUnaHora).favorites,
            },
          },
        ]);
        await settle();
        entregas = mockDelivered.filter(d => d.type === 'removed').length;
      });
      const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
      quitar();
      await settle();
      await vaciar(A);
      const f = filaFavorito(sqlite, FAV_ID);
      if (f?.note?.startsWith('W')) relojes.sello = f.updatedAt;

      // Antes: el borrado se aplicaba adentro, sobre la fila recién insertada
      // (su escritura todavía no estaba en cola): A sin el favorito, y la nube
      // con el restaurado.
      expect({
        entregas,
        rechazo,
        local: await estadoA(),
        cola: estadoCola(A),
        nube: await estadoNube(uid),
      }).toEqual({
        entregas: 1, // CONTROL
        rechazo: null,
        local: todas('W@sello'),
        cola: [],
        nube: todas('W@sello'),
      });
      A.stop();
    });
  });

  // R9-663 — la regla está en `SyncEngine.test.ts`, con un adapter de mapa
  // que devuelve el reloj tal cual lo recibió. Aquí, sobre el almacén real:
  // la marca solo sirve si cada adapter devuelve el reloj que trajo la copia
  // (las notas lo guardan como texto ISO en SQLite).
  describe('R9-663 — con los adapters reales, dos escrituras del otro a menos de 30 s', () => {
    it('la segunda entra por LWW en las cuatro colecciones, sin conflicto; editada aquí la fila, sí es conflicto', async () => {
      const uid = 'u-663-reales';
      const A = await aSincronizado(uid);
      relojes.hace10min = T0 - 10 * 60_000;
      relojes.cincoSegDespues = relojes.hace10min + 5_000;
      relojes.diezSegDespues = relojes.hace10min + 10_000;
      enNube(uid, 'N2', relojes.hace10min);
      await settle();
      const trasLaPrimera = {
        local: await estadoA(),
        conflictos: A.__getConflictsForTests().map(c => c.collection),
      };
      enNube(uid, 'L', relojes.cincoSegDespues);
      await settle();
      const trasLaSegunda = {
        local: await estadoA(),
        conflictos: A.__getConflictsForTests().map(c => c.collection),
      };
      // CONTROL — la ventana sigue viva sobre este almacén: la nota se edita
      // aquí (su reloj ya no es el de la copia que bajó), y el otro escribe
      // otra vez a 5 s.
      await notesSyncAdapter.applyRemoteUpsert(
        NOTA_ID,
        notaRemota(
          'W: la edité yo',
          relojes.cincoSegDespues + 1,
          ayer,
        ) as never,
      );
      enNube(uid, 'W2', relojes.diezSegDespues);
      await settle();

      // Antes: tres conflictos tras la segunda, con «lo mío» = N2.
      expect({
        trasLaPrimera,
        trasLaSegunda,
        alFinal: A.__getConflictsForTests().map(c => [
          c.collection,
          c.localVersion.note,
        ]),
        subidas: mockDocSets.length,
      }).toEqual({
        // CONTROL: la primera se aplicó en las cuatro.
        trasLaPrimera: {local: todas('N2@hace10min'), conflictos: []},
        trasLaSegunda: {local: todas('L@cincoSegDespues'), conflictos: []},
        alFinal: [['notes', 'W: la edité yo']],
        subidas: 0,
      });
      A.stop();
    });

    // R9-663 (lo que quedaba) — la marca vivía en memoria: con un `stop()` o
    // un reinicio entre las dos entregas volvían los tres conflictos falsos.
    it.each([
      ['un `stop()` y un `start()`', false],
      ['un reinicio (otro proceso)', true],
    ])(
      'con %s entre las dos, la segunda entra por LWW en las cuatro; con mi edición de la nota en cola y otro corte, sí es conflicto',
      async (_titulo, otroProceso) => {
        const uid = `u-663-reales-corte-${otroProceso}`;
        let A = await aSincronizado(uid);
        const cortar = async (sinRed = false) => {
          A.stop();
          await settle();
          if (otroProceso) A = motorA();
          await A.start(uid);
          if (sinRed) A.__setOnlineForTests(false);
          await settle();
        };
        relojes.hace10min = T0 - 10 * 60_000;
        relojes.cincoSegDespues = relojes.hace10min + 5_000;
        relojes.diezSegDespues = relojes.hace10min + 10_000;
        enNube(uid, 'N2', relojes.hace10min);
        await settle();
        const trasLaPrimera = await estadoA();
        await cortar();
        enNube(uid, 'L', relojes.cincoSegDespues);
        await settle();
        const trasLaSegunda = {
          local: await estadoA(),
          conflictos: A.__getConflictsForTests().map(c => c.collection),
        };
        // CONTROL — un conflicto verdadero no se pierde con el corte: edito la
        // nota aquí sin red (queda en cola), otro corte, y el otro escribe
        // otra vez a 5 s.
        A.__setOnlineForTests(false);
        const W = notaRemota(
          'W: la edité yo',
          relojes.cincoSegDespues + 1,
          ayer,
        );
        await notesSyncAdapter.applyRemoteUpsert(NOTA_ID, W as never);
        A.queueWrite('notes', NOTA_ID, W as never);
        await settle();
        await cortar(true);
        enNube(uid, 'W2', relojes.diezSegDespues);
        await settle();

        // Antes: tres conflictos tras la segunda, con «lo mío» = N2.
        expect({
          trasLaPrimera,
          trasLaSegunda,
          alFinal: A.__getConflictsForTests().map(c => [
            c.collection,
            c.localVersion.note,
          ]),
          cola: estadoCola(A),
          subidas: mockDocSets.length,
        }).toEqual({
          trasLaPrimera: todas('N2@hace10min'), // CONTROL
          trasLaSegunda: {local: todas('L@cincoSegDespues'), conflictos: []},
          alFinal: [['notes', 'W: la edité yo']],
          cola: [`${uid}/notes=W@${relojes.cincoSegDespues + 1}`],
          subidas: 0,
        });
        A.stop();
      },
    );
  });
});
