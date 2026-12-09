/**
 * R9-861 (S212) — una restauración que falla retira sus entradas
 * (`queueRestored` → `withdraw`), pero cada entrada ya había borrado la marca
 * de su doc (`theirsApplied`, `marksSeen`; R9-663, R9-810). La fila seguía
 * siendo la copia del otro teléfono (N): su siguiente escritura (N2) a menos
 * de 30 s era un conflicto N/N2 con «lo mío» un texto que este teléfono nunca
 * escribió (con «lo mío», N subía encima de N2), y la edición siguiente salía
 * sin su `over`.
 *
 * `importBackup` REAL y `SyncEngine` REAL, con el commit de SQLite que falla
 * después de encolar. El arnés es el de `s192-r9-126-restaurar-a-la-cuenta`
 * (copiado; sin lo que este archivo no usa, como el otro teléfono): SQLite
 * (`node:sqlite`, en memoria) bajo `BibleDatabase` y su esquema, los adapters
 * reales de notas y subrayados, y los espejos de favoritos y del mazo. Solo
 * Firestore, NetInfo y los logros están simulados.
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
/** Las cuatro colecciones con la misma versión. */
const todas = (v: string | null) =>
  Object.fromEntries(COLECCIONES.map(c => [c, v]));

// ===================== R9-861 — las pruebas =====================

const rechazoDe = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: Error) => e.message,
  );

/** Las marcas de `uid` EN DISCO (lo que un proceso nuevo lee): `colección@reloj`. */
async function marcasEnDisco(uid: string): Promise<string[]> {
  const raw = await AsyncStorage.getItem(`@sync_marks:${uid}`);
  const theirs = raw
    ? ((JSON.parse(raw) as {theirs?: Record<string, number>}).theirs ?? {})
    : {};
  return Object.entries(theirs)
    .map(([k, v]) => `${k.split('\u0000')[0]}@${reloj(v)}`)
    .sort();
}

/** La cola de A con el `over` de cada entrada (R9-810). */
const colaConOver = (engine: SyncEngine): string[] =>
  (cola(engine) as Array<Cola[number] & {over?: number}>).map(
    q =>
      `${q.collection}=${resumen(q.collection, q.data)}` +
      (q.over !== undefined ? ` over@${reloj(q.over)}` : ''),
  );

const conflictosDe = (engine: SyncEngine) =>
  engine.__getConflictsForTests().map(c => ({
    col: c.collection,
    mio: resumen(c.collection, c.localVersion as Data),
    suyo: resumen(c.collection, c.remoteVersion as Data),
  }));

describe('R9-861 — una restauración que falla devuelve la marca de cada doc', () => {
  let T0 = 0;
  let ayer = 0;
  let haceUnaHora = 0;

  beforeEach(async () => {
    T0 = Date.now();
    ayer = T0 - DAY;
    haceUnaHora = T0 - HOUR;
    relojes = {
      archivo: ayer,
      haceUnaHora,
      hace10min: T0 - 10 * 60_000,
      dosSegDespues: T0 - 10 * 60_000 + 2_000,
      cincoSegDespues: T0 - 10 * 60_000 + 5_000,
      sieteSegDespues: T0 - 10 * 60_000 + 7_000,
    };
    // La tabla de subrayados la crea su servicio (el adapter real).
    await highlightsSyncAdapter.getLocal('x');
  });

  /** A en sesión, y N (hace 10 min), la copia del otro teléfono, bajó y se
   *  aplicó aquí en las cuatro colecciones: su marca, en memoria y en disco. */
  async function conLaCopiaDelOtro(uid: string): Promise<SyncEngine> {
    await localA('N', haceUnaHora);
    enNube(uid, 'N', haceUnaHora);
    await yaSincronizado(uid, haceUnaHora);
    const A = motorA();
    await A.start(uid);
    await settle();
    enNube(uid, 'N', relojes.hace10min);
    await settle();
    return A;
  }

  /** `importBackup` REAL, con el commit de SQLite que falla después de
   *  encolar (`queueRestored` → `withdraw`, R9-668). */
  async function restauraYFalla(): Promise<string | null> {
    sqlite.antesDelCommit = async () => {
      sqlite.antesDelCommit = null;
      throw new Error('el commit falla');
    };
    const rechazo = await rechazoDe(importBackup(respaldo(ayer)));
    await settle();
    return rechazo;
  }

  const NOTA_W = (t: number) => notaRemota('W: la edité yo', t, ayer);

  it.each([
    ['en el mismo proceso', false],
    ['tras un reinicio (otro proceso)', true],
  ])(
    '%s: la siguiente escritura del otro, a 5 s, entra por LWW en las cuatro; no es un conflicto N/N2',
    async (_titulo, otroProceso) => {
      const uid = `u-861-n2-${otroProceso}`;
      let A = await conLaCopiaDelOtro(uid);
      const antes = {
        local: await estadoA(),
        marcas: await marcasEnDisco(uid),
      };
      const rechazo = await restauraYFalla();
      const trasRetirar = {
        local: await estadoA(),
        cola: colaConOver(A),
        marcas: await marcasEnDisco(uid),
      };
      if (otroProceso) {
        A.stop();
        await settle();
        A = motorA();
        await A.start(uid);
        await settle();
      }
      enNube(uid, 'N2', relojes.cincoSegDespues);
      await settle();
      await vaciar(A);

      // Antes: las marcas borradas en memoria y en disco, y tres conflictos
      // N/N2 con «lo mío» = N, un texto que este teléfono nunca escribió
      // (con «lo mío», N subía encima de N2: la edición del otro, perdida).
      expect({
        antes,
        rechazo,
        trasRetirar,
        final: {
          local: await estadoA(),
          conflictos: conflictosDe(A),
          cola: colaConOver(A),
          nube: await estadoNube(uid),
          subidas: mockDocSets.length,
        },
      }).toEqual({
        antes: {
          local: todas('N@hace10min'), // CONTROL: N se aplicó en las cuatro
          marcas: COLECCIONES.map(c => `${c}@hace10min`).sort(),
        },
        rechazo: 'el commit falla', // CONTROL: el camino de `withdraw`
        trasRetirar: {
          local: todas('N@hace10min'), // la fila sigue siendo la copia del otro
          cola: [],
          marcas: COLECCIONES.map(c => `${c}@hace10min`).sort(),
        },
        final: {
          local: todas('N2@cincoSegDespues'),
          conflictos: [],
          cola: [],
          nube: todas('N2@cincoSegDespues'),
          subidas: 0,
        },
      });
      A.stop();
    },
  );

  it('la edición siguiente, sin red, sale con su `over` (N); tras un reinicio, N otra vez no es un conflicto W/N, y W sube', async () => {
    const uid = 'u-861-edicion';
    let A = await conLaCopiaDelOtro(uid);
    const rechazo = await restauraYFalla();
    A.__setOnlineForTests(false);
    const W = NOTA_W(relojes.sieteSegDespues);
    await notesSyncAdapter.applyRemoteUpsert(NOTA_ID, W as never);
    A.queueWrite('notes', NOTA_ID, W as never);
    await settle();
    const trasEditar = colaConOver(A);
    // Reinicio: el primer snapshot vuelve a traer N (la caché del SDK).
    A.stop();
    await settle();
    A = motorA();
    await A.start(uid);
    A.__setOnlineForTests(false);
    await settle();
    const alArrancar = {
      local: (await estadoA()).notes,
      conflictos: conflictosDe(A),
      cola: colaConOver(A),
    };
    A.__setOnlineForTests(true);
    await vaciar(A);

    // Antes: la entrada sin `over`, y al arrancar el conflicto W/N (R9-810).
    expect({
      rechazo,
      trasEditar,
      alArrancar,
      final: {
        conflictos: conflictosDe(A),
        cola: colaConOver(A),
        nubeNota: (await estadoNube(uid)).notes,
      },
    }).toEqual({
      rechazo: 'el commit falla', // CONTROL
      trasEditar: ['notes=W@sieteSegDespues over@hace10min'],
      alArrancar: {
        local: 'W@sieteSegDespues',
        conflictos: [],
        cola: ['notes=W@sieteSegDespues over@hace10min'],
      },
      final: {conflictos: [], cola: [], nubeNota: 'W@sieteSegDespues'},
    });
    A.stop();
  });

  it('CONTROL — un conflicto VERDADERO sigue saliendo: la restauración reemplazó mi edición de la nota, que vuelve; N2 a 5 s es W/N2', async () => {
    const uid = 'u-861-verdadero';
    const A = await conLaCopiaDelOtro(uid);
    // Sin red, el usuario edita la nota sobre N: su entrada espera en la cola.
    A.__setOnlineForTests(false);
    const W = NOTA_W(relojes.dosSegDespues);
    await notesSyncAdapter.applyRemoteUpsert(NOTA_ID, W as never);
    A.queueWrite('notes', NOTA_ID, W as never);
    await settle();
    const trasEditar = {
      cola: colaConOver(A),
      marcas: await marcasEnDisco(uid),
    };
    const rechazo = await restauraYFalla();
    const trasRetirar = {
      cola: colaConOver(A),
      marcas: await marcasEnDisco(uid),
    };
    enNube(uid, 'N2', relojes.cincoSegDespues);
    await settle();

    // Antes: el conflicto W/N2 de la nota, y además los N/N2 falsos de
    // favoritos y subrayados.
    expect({
      trasEditar,
      rechazo,
      trasRetirar,
      final: {local: await estadoA(), conflictos: conflictosDe(A)},
    }).toEqual({
      trasEditar: {
        cola: ['notes=W@dosSegDespues over@hace10min'],
        marcas: [
          'favorites@hace10min',
          'highlights@hace10min',
          'memoryCards@hace10min',
        ],
      },
      rechazo: 'el commit falla', // CONTROL
      // La edición vuelve a su hueco, con su `over`; la nota no recupera
      // marca (su fila es la edición, no la copia del otro).
      trasRetirar: {
        cola: ['notes=W@dosSegDespues over@hace10min'],
        marcas: [
          'favorites@hace10min',
          'highlights@hace10min',
          'memoryCards@hace10min',
        ],
      },
      final: {
        local: {...todas('N2@cincoSegDespues'), notes: 'W@dosSegDespues'},
        conflictos: [
          {col: 'notes', mio: 'W@dosSegDespues', suyo: 'N2@cincoSegDespues'},
        ],
      },
    });
    A.stop();
  });
});
