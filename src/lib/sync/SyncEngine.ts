/**
 * Sprint 42 — SyncEngine.
 *
 * Single class owns:
 *  - Per-collection Firestore onSnapshot listeners
 *  - Queue of pending writes/deletes, persisted to AsyncStorage so an
 *    app-kill while offline doesn't lose work
 *  - NetInfo gate: stop trying to push when offline, resume when back
 *  - Initial bulk push when a uid first authenticates (so anonymous
 *    data gets attached to the Google account on linkWithCredential)
 *  - Last-write-wins reconciliation (the simple version — S43 layers
 *    a real conflict-resolution UI on top)
 *
 * The engine is auth-aware but does not own the auth listener. The
 * SyncEngineContext above it watches AuthContext and calls
 * engine.start(uid) / engine.stop() at the right moments.
 *
 * What this sprint deliberately does NOT do:
 *  - Multi-device verified live (S43 — needs two emulators)
 *  - Smart conflict resolution (S43 — LWW is the starting point)
 *  - Field-level merging (we set with merge:true so independent fields
 *    can co-exist, but two devices writing the same field still resolve
 *    via updatedAt)
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '@lib/utils/logger';
import {
  isReviewEventEligibleForCloudCleanup,
  REVIEW_EVENT_SYNC_WINDOW_MS,
} from '@lib/memory/reviewEvents';
import {
  getFirestore,
  type CollectionRef,
  type DocumentChange,
  type DocumentSnapshot,
  type FirestoreFn,
  type Query,
  type QuerySnapshot,
} from './firestore';
import {getNetInfo, isStateOnline} from './netinfo';
import {deepNullifyUndefined} from './sanitize';
import {nextUpdatedAt} from './timeUtils';
import {
  HELD_WRITES_ACCOUNT,
  LOCAL_STORE_OWNER_KEY,
  STORE_CLAIM_KEY,
  storeOwnerAccount,
} from './localStoreOwner';
import {LAST_ACCOUNT_KEY, lastAccountBelievesOwner} from './lastAccount';
import {IntentLog, settleIntent, type WriteIntent} from './intents';
import type {
  ConflictChoice,
  ConflictRecord,
  PendingWrite,
  RemoteChange,
  ResolvedConflictRecord,
  SyncAdapter,
  SyncEngineListener,
  SyncEngineState,
  SyncEntity,
} from './types';

const QUEUE_STORAGE_KEY = '@sync_queue_v1';
const BULK_PUSH_FLAG_PREFIX = '@sync_first_push_done:';
/**
 * Sprint 78 — the done-marker is VERSIONED. The S77/S78 `undefined` fix
 * revealed that entities whose payload carried an undefined field were
 * silently DROPPED from the queue for months (note-less favorites,
 * label-less bookmarks, note-less/category-less highlights), so devices
 * whose flag holds the legacy '1' re-run the initial bulk push ONCE to
 * heal them — idempotent (stable doc ids + merge:true), cost is bandwidth.
 * A user opt-out ("Just sign in") is recorded as 'skip' from now on and is
 * honored permanently; a legacy '1' written by a pre-v2 opt-out can't be
 * told apart from a pre-v2 done, and the healing push deliberately wins —
 * every post-opt-out edit already re-uploads its entity via queueWrite, so
 * the migration skip was never a durable privacy boundary.
 */
const BULK_PUSH_DONE_VALUE = '2';
const BULK_PUSH_SKIP_VALUE = 'skip';
/**
 * R9-257 — per uid, the collections whose rows the bulk push could not read
 * (`pullAllLocal` threw): the next `start()` pushes those, and only those. The
 * done-marker is written anyway: pushing every collection again would put the
 * rows of the ones already pushed back over the cloud with their clocks, and
 * a newer copy there would lose to them (R9-126).
 */
const BULK_PUSH_RETRY_PREFIX = '@sync_first_push_retry:';
const MAX_RETRY_ATTEMPTS = 8;
/**
 * Sprint 47 — a safety-net flush interval. The queue is normally drained by
 * queueWrite / NetInfo / the post-hydration flush, but a push that failed on
 * a transient error (the loop `break`s and leaves it queued) would otherwise
 * sit until the next external trigger. This periodic tick retries it while
 * the engine is active + online + has pending work.
 */
const FLUSH_INTERVAL_MS = 60000;
/**
 * Sprint 43 — when a remote change lands within this many ms of the
 * local updatedAt, AND material fields differ, the engine surfaces it
 * as a conflict instead of applying via LWW. 30s matches "two users
 * actively editing the same doc"; older remote changes are stale and
 * LWW handles them correctly.
 */
const CONFLICT_WINDOW_MS = 30000;
/**
 * R9-738 — a copy of the other device whose clock is this close to now has
 * its mark (`theirsApplied`) written to disk BEFORE it is applied (see
 * `applyRemoteChangeNow`). The write the window would ask about carries a
 * clock within `CONFLICT_WINDOW_MS` of this copy's: with a copy this recent
 * it can still be on its way; the margin covers a clock that runs behind or
 * ahead. An older one is marked with its batch, as before: a first download
 * does not write the marks once per doc. (Not covered: two writes the other
 * device made offline and pushed later than this.)
 */
const MARK_FIRST_MS = 10 * 60_000;
/** R9-949 (S234) — how often `awaitServerCaughtUp` looks again. */
const SERVER_WAIT_POLL_MS = 100;

/**
 * Sprint 49 — hard cap on how many resolved-conflict docs
 * fetchResolvedConflicts() will read in one call. Conflicts are rare
 * (see CONFLICT_WINDOW_MS), so this is generous headroom rather than a
 * realistic ceiling — it exists to bound Firestore reads, not to trim
 * real usage.
 */
const MAX_RESOLVED_CONFLICTS = 500;

/**
 * Quota hardening — per-collection incremental sync cursor.
 *
 * Before this change, `attachListener` opened an UNFILTERED
 * `onSnapshot` on the whole collection: every reattach (app cold start,
 * reinstall, a cache that didn't survive) re-delivered EVERY existing
 * doc as an "added" change, billed as one Firestore read per doc. For
 * an account with years of favorites/notes/highlights/etc. that's a
 * full-history re-read on every single app start.
 *
 * The fix: persist, per collection, the highest `updatedAt` we've ever
 * successfully observed (AsyncStorage key `@sync_cursor_{collection}:
 * {uid}` — see `cursorStorageKey`), and attach the listener with
 * `where('updatedAt', '>=', cursor - CURSOR_SAFETY_MARGIN_MS)` instead
 * of no filter at all. A brand-new user/device has no persisted cursor
 * (defaults to 0), so the first-ever attach still pulls full history —
 * that's a one-time, expected cost, not a recurring one.
 *
 * `updatedAt` is a CLIENT clock timestamp (`Date.now()` at queue time),
 * not a Firestore server timestamp — see `queueWrite`/`queueDelete`. Two
 * devices' clocks are never perfectly in sync, so a naive cursor could
 * permanently exclude a genuinely-new write from a device whose clock
 * runs behind the device that set the cursor. CURSOR_SAFETY_MARGIN_MS
 * is a deliberate over-fetch buffer: as long as any two devices sharing
 * an account are within this many ms of each other, no write is ever
 * permanently missed — we'd just re-read (never lose) a few extra
 * minutes' worth of already-seen docs on reattach. This directly serves
 * this project's rule that a quota optimization must never risk losing
 * a user's data; see the "residual risks" write-up in the commit that
 * introduced this constant for the (narrow, accepted) case this doesn't
 * fully cover: clock skew LARGER than this margin between two devices.
 */
export const CURSOR_SAFETY_MARGIN_MS = 5 * 60 * 1000; // 5 minutes

/**
 * R9-175 — how long a snapshot batch waits for the read that tells a
 * `removed` doc from a deleted one (R9-124) before treating it as a failed
 * read. The SDK puts no deadline of its own on a `get()`: it answers once the
 * server does, or from cache (or `unavailable`) once it considers itself
 * offline, which its OnlineStateTracker decides 10 s after the stream starts
 * or at its first failure. Generous on purpose: past it, the batch goes on as
 * if the read had failed (the doc is left as it is locally, and a held one
 * is read again on the next attach: R9-186 a conflict, R9-646 any other).
 *
 * R9-186 — the deadline releases the engine's `await`, not the SDK. On
 * RNFirebase every doc `get()`, `set()` and `delete()` of the process runs on
 * one executor (R9-177): a read that never comes back keeps it busy, and this
 * device's later writes wait behind it all the same, past the deadline and
 * past a `stop()` + `start()`, until the process ends.
 */
export const REMOVED_LOOKUP_TIMEOUT_MS = 60 * 1000;

/** What `queueWrite` and `queueWrites` queue for `data` (see `queueWrite`). */
function writeEntity(data: object): SyncEntity<object> {
  const asRecord = data as Record<string, unknown>;
  return {
    ...asRecord,
    updatedAt:
      typeof asRecord.updatedAt === 'number' ? asRecord.updatedAt : Date.now(),
    deleted: false,
    deletedAt: null,
  };
}

/**
 * What `queueDelete` and a `deleted` entry of `queueWrites` queue.
 *
 * R9-126 (S230) — `stamp`: the tombstone's `updatedAt`, over the clock of
 * the copy the delete replaces (`queueDelete`, and since R9-940 the `deleted`
 * entries of a batch: `batchEntity`). Without one it is this device's clock.
 * `deletedAt` is the time of the delete, not a clock to compare: always this
 * device's.
 */
function tombstoneEntity(
  lastKnownData?: object,
  stamp?: number,
): SyncEntity<object> {
  const base = (lastKnownData as Record<string, unknown> | undefined) ?? {};
  return {
    ...base,
    updatedAt: stamp ?? Date.now(),
    deleted: true,
    deletedAt: Date.now(),
  };
}

/** R9-645 — the name of the error `withDeadline` rejects with when the time
 *  ran out: no answer at all, which a rejection of the promise is not. */
const DEADLINE_ERROR_NAME = 'SyncDeadlineError';

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`no answer after ${ms} ms`);
      err.name = DEADLINE_ERROR_NAME;
      reject(err);
    }, ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * R9-705 — how long `start()` waits for a read of local storage before the
 * start is taken as incomplete, and how long it waits before it asks again
 * (doubling each time, up to the cap). A read that never came back used to
 * keep every listener from attaching, so nothing went up in the session.
 * Generous on purpose: in a cold start the reads queue behind the others of
 * the launch, and a slow read asked again costs one more read, and must not
 * count twice when the slow one comes back (see `readAtStart`).
 */
export const START_READ_TIMEOUT_MS = 10 * 1000;
export const START_RETRY_BASE_DELAY_MS = 2 * 1000;
/** R9-205 — how long a caller's local write waits for its intention (see
 *  `SyncEngine.intend`): past it the edit goes on without one, as before. */
export const INTENT_TIMEOUT_MS = 3 * 1000;
export const START_RETRY_MAX_DELAY_MS = 60 * 1000;

const CURSOR_STORAGE_PREFIX = '@sync_cursor_';

/**
 * Quota hardening — reviewEvents is the one synced collection that grows
 * WITHOUT bound (every review appends a new immutable event; nothing
 * ever removes one locally). This caps how many stale docs one
 * `cleanupOldReviewEvents` pass deletes from Firestore per engine
 * start(), so a very long-lived account's first cleanup after this
 * feature ships can't turn a single app launch into an unbounded delete
 * spree. Any leftover old docs are simply caught on the NEXT start() —
 * the cleanup is idempotent and safe to run partially.
 */
export const REVIEW_EVENTS_CLEANUP_BATCH_SIZE = 200;

/**
 * Sprint 46 — map a logical doc id to a Firestore-safe doc id and back.
 *
 * Some collections key on ids that contain "/" — memoryCards use the
 * `verseKey` ("Book/Chapter/Verse") and reviewEvents use `${verseKey}__${ts}`.
 * Passed straight to `.doc(id)`, a slash is a PATH separator, so the write
 * lands at a *nested* document (e.g. `memoryCards/Genesis/1/1`) that the
 * collection's `onSnapshot` listener never sees — silently breaking
 * cross-device sync for exactly those datasets (the bug surfaced once the
 * S46 NetInfo fix let outbound writes actually reach the server). We encode
 * "/" as "~" (a char that never appears in a verseKey or event id) at the
 * Firestore boundary only — the queue, adapters and local stores keep using
 * the real id. Clean ids (favorites `fav_…`, etc.) pass through untouched.
 */
function toDocId(id: string): string {
  return id.replace(/\//g, '~');
}

function fromDocId(docId: string): string {
  return docId.replace(/~/g, '/');
}

/** R9-103 — the per-doc echo-suppression key. Collection names are fixed
 *  identifiers in code and none carries a NUL, so no two (collection, id)
 *  pairs can map to the same key. */
function suppressKey(collection: string, id: string): string {
  return `${collection}\u0000${id}`;
}

/**
 * Quota hardening — the AsyncStorage key a collection's sync cursor is
 * persisted under. Exported (not just internal) so tests can seed/assert
 * a cursor without duplicating the string format. Scoped by uid so
 * signing out of one account and into another on the same device can
 * never reuse the wrong account's cursor (see `stop()`, which also
 * clears the in-memory cursor cache on every uid change).
 */
export function cursorStorageKey(collection: string, uid: string): string {
  return `${CURSOR_STORAGE_PREFIX}${collection}:${uid}`;
}

const UNSETTLED_STORAGE_PREFIX = '@sync_unsettled_';

/**
 * R9-39 / R9-106 — where a collection's unsettled docs live (see
 * `unsettled`). Per uid, like the cursor it holds down. Exported so tests can
 * seed/assert it without duplicating the format.
 */
export function unsettledStorageKey(collection: string, uid: string): string {
  return `${UNSETTLED_STORAGE_PREFIX}${collection}:${uid}`;
}

const CONFLICTED_STORAGE_PREFIX = '@sync_conflicted_';

/**
 * R9-160 — which of a collection's unsettled docs are pending CONFLICTS (the
 * rest were skipped by R9-46). A JSON array of doc ids, next to
 * `unsettledStorageKey`, whose format the older builds still read.
 */
function conflictedStorageKey(collection: string, uid: string): string {
  return `${CONFLICTED_STORAGE_PREFIX}${collection}:${uid}`;
}

const REREAD_STORAGE_PREFIX = '@sync_reread_';

/**
 * R9-186 — which of a collection's held conflicts left the query while the
 * read that tells where they went failed. A JSON array of doc ids, like
 * `conflictedStorageKey`.
 */
function rereadStorageKey(collection: string, uid: string): string {
  return `${REREAD_STORAGE_PREFIX}${collection}:${uid}`;
}

const OWN_STORAGE_PREFIX = '@sync_own_';

/**
 * R9-193 — this device's own stamps for a collection's pending conflicts (see
 * `ownStamps`). A JSON object docId → number[].
 */
function ownStorageKey(collection: string, uid: string): string {
  return `${OWN_STORAGE_PREFIX}${collection}:${uid}`;
}

/** R9-193 — how many own stamps a doc keeps, the newest (see `ownStamps`). */
const MAX_OWN_STAMPS = 16;

/**
 * R9-208 — an own-stamps table as read from `ownStorageKey`. A value that is
 * not one (not JSON, not an object) holds no stamps: it was read, so the next
 * write replaces it. Only a read that FAILS leaves the table unknown (see
 * `ownUnread`).
 */
function parseOwnTable(raw: string | null): Record<string, unknown> {
  if (raw == null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The queue as read from `QUEUE_STORAGE_KEY`, and whether entries were
 * dropped. R9-212 — a value that is not JSON (or not a list) holds no
 * entries, as `parseOwnTable` does: reading it again gives the same, so the
 * next write replaces it. A copy kept aside would have no reader, and would
 * weigh as much again in AsyncStorage (6 MB by default on Android). Only a
 * read that FAILS leaves the queue unknown (see `queueUnread`).
 */
function parseQueue(raw: string | null): {
  entries: PendingWrite[];
  dropped: boolean;
} {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : [];
  } catch (err) {
    logger.warn('SyncEngine: the queue on disk is not JSON', {
      component: 'SyncEngine',
      error: err instanceof Error ? err.message : String(err),
    });
    return {entries: [], dropped: false};
  }
  if (!Array.isArray(parsed)) return {entries: [], dropped: false};
  // Defensive filter — drop anything that doesn't look like a
  // PendingWrite. A malformed entry would block the flush loop.
  const entries = parsed.filter(
    (e): e is PendingWrite =>
      e &&
      // R9-22 — an entry with no `uid` predates ownership tracking,
      // so there is no way to tell whose it is. Dropping it is the
      // conservative read: the local change it represents is already
      // applied locally and is NOT lost, whereas pushing it could
      // write one account's data into another's cloud (and a parked
      // tombstone could delete a row on all of that account's
      // devices). Only ever affects writes that were still unflushed
      // across the upgrade.
      typeof e.uid === 'string' &&
      typeof e.collection === 'string' &&
      typeof e.id === 'string' &&
      e.data &&
      typeof e.data === 'object',
  );
  if (entries.length < parsed.length) {
    logger.info(
      'SyncEngine: dropped pre-R9-22 queue entries with no owner uid',
      {
        component: 'SyncEngine',
        dropped: parsed.length - entries.length,
      },
    );
  }
  return {entries, dropped: entries.length < parsed.length};
}

/** R9-193 — the stamps an entry carries (`PendingWrite.own`), as numbers. */
function ownOf(entry: PendingWrite): number[] {
  return Array.isArray(entry.own)
    ? entry.own.filter(
        (n): n is number => typeof n === 'number' && Number.isFinite(n),
      )
    : [];
}

/** R9-810 — the clock an entry carries in `PendingWrite.over`, if it is one
 *  (whatever else the disk held in its place is no clock). */
function overOf(entry: PendingWrite): number | undefined {
  const {over} = entry;
  return typeof over === 'number' && Number.isFinite(over) && over > 0
    ? over
    : undefined;
}

/** R9-193 — `stamps` plus `ts`, without repeats, the newest `MAX_OWN_STAMPS`. */
function withStamp(stamps: readonly number[], ts: unknown): number[] {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    return [...stamps];
  }
  const next = stamps.filter(s => s !== ts);
  next.push(ts);
  return next.slice(-MAX_OWN_STAMPS);
}

const MARKS_STORAGE_PREFIX = '@sync_marks:';

/**
 * R9-663 — where an account's provenance marks live (`theirsApplied` and its
 * `recentAcked`): a JSON object `{theirs, acked}`, each `suppressKey` →
 * `updatedAt`. Written in the same `multiSet` as the queue (see
 * `persistQueue`).
 */
function marksStorageKey(uid: string): string {
  return `${MARKS_STORAGE_PREFIX}${uid}`;
}

/** R9-663 — how many marks of each kind reach disk: the newest by clock. A
 *  mark left out only makes the engine ask, as it did before. */
const MAX_MARKS = 256;

/** R9-663 — one kind of marks as read from `marksStorageKey`: anything that
 *  is not a `suppressKey` → finite number is no mark. */
function parseMarks(raw: unknown): Array<[string, number]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).filter(
    (e): e is [string, number] =>
      e[0].includes('\u0000') &&
      typeof e[1] === 'number' &&
      Number.isFinite(e[1]),
  );
}

/** R9-663 — the newest `MAX_MARKS` of `marks`, as an object for JSON. */
function newestMarks(marks: Array<[string, number]>): Record<string, number> {
  return Object.fromEntries(
    [...marks].sort((a, b) => b[1] - a[1]).slice(0, MAX_MARKS),
  );
}

/** R9-39 / R9-106 — one unsettled doc: the remote `updatedAt` held, whether
 *  it is held as a pending conflict (R9-160), and whether the next attach has
 *  to read it because no query will deliver it again (R9-186). */
interface HeldDoc {
  updatedAt: number;
  conflict: boolean;
  reread?: boolean;
}

/** R9-879 — one write of a session waiting for the owner (see
 *  `SyncEngine.waitingWrites`). */
interface WaitingWrite {
  uid: string;
  session: number;
  collection: string;
  id: string;
  data: SyncEntity<object>;
}

const APPLY_FAILS_STORAGE_PREFIX = '@sync_applyfail_';

/**
 * R9-595 — a collection's docs whose remote copy failed to apply (see
 * `applyFails`). Per uid, like the unsettled set. A JSON object docId →
 * `ApplyFail`.
 */
export function applyFailsStorageKey(collection: string, uid: string): string {
  return `${APPLY_FAILS_STORAGE_PREFIX}${collection}:${uid}`;
}

/** R9-595 — the copy (`at`, its `updatedAt`) whose apply failed, how many
 *  times in a row, and whether the doc was set aside. */
interface ApplyFail {
  at: number;
  n: number;
  parked?: boolean;
}

/**
 * R9-595 — how many times a copy of a doc may fail to apply before the doc is
 * set aside. Each failure is one more attach (R9-128 holds the doc, so the
 * next attach delivers it again with every later doc of the collection).
 */
const MAX_APPLY_ATTEMPTS = 3;

const DROPPED_STORAGE_PREFIX = '@sync_dropped_';

/** R9-33 — where the give-up counter lives. Per-uid, like the cursors: one
 *  account's lost writes are not the other's business. */
export function droppedStorageKey(uid: string): string {
  return `${DROPPED_STORAGE_PREFIX}${uid}`;
}

/**
 * R9-33 — the retry backoff that `types.ts` and `netinfo.ts` both already
 * CLAIMED existed. It did not: `queuedAt` was written in three places and
 * read in none, so the 8 allowed attempts were spent as fast as something
 * called `flush()` — measured at **1 ms end to end** — and the write was
 * thrown away. With the periodic flush alone, a plain few-minute outage was
 * enough to lose it.
 *
 * Exponential from the last ATTEMPT, capped: 30s, 1m, 2m, 4m, 8m, 16m, 30m
 * between the 8 allowed attempts — 61.5 min of real wall-clock before a
 * write is given up on, instead of milliseconds. (Only ever MORE in
 * practice: nothing re-flushes the instant a window elapses, the 60s
 * periodic tick does.)
 */
export const RETRY_BASE_DELAY_MS = 30 * 1000;
export const RETRY_MAX_DELAY_MS = 30 * 60 * 1000;

/**
 * R9-126 (S230) — whether a push failed because the server DENIED it: the
 * rules said no, which is an answer about that one write and not a problem
 * of the connection (each `set()` is a batch of its own in the SDK, and the
 * native SDK retries quota, no network and the token by itself, without
 * telling). With LWW in the rules, a write older than the cloud's copy gets
 * this answer for good.
 *
 * By the SDK's code and nothing else (RNFirebase rejects with
 * `error.code === 'firestore/permission-denied'`, and `sync/firestore.ts`
 * lets it through as it is). Not by the message: an error that only reads
 * «permission-denied» is not known to be the server's answer, and goes on as
 * every failed push did (R9-33).
 */
function isDenied(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as {code?: unknown}).code === 'firestore/permission-denied'
  );
}

export function retryDelayMs(attempts: number): number {
  if (attempts <= 0) return 0;
  const exponential = RETRY_BASE_DELAY_MS * 2 ** (attempts - 1);
  return Math.min(exponential, RETRY_MAX_DELAY_MS);
}

/** Deep equality good enough for our small payloads (text, tags arrays, etc).
 *  null and undefined are treated as equivalent — SQLite NULL surfaces as
 *  null locally while an absent Firestore field surfaces as undefined,
 *  but semantically both mean "no value" for our adapters. */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/** A doc's LWW clock, 0 when it carries none. */
function updatedAtOf(entity: {updatedAt?: unknown}): number {
  return typeof entity.updatedAt === 'number' ? entity.updatedAt : 0;
}

type AnyAdapter = SyncAdapter<unknown>;

/**
 * R9-126 option E — how a collection's wait for the server ended: its listener
 * delivered and applied a snapshot from the server, it failed (error, detached,
 * no listener), or the session ended.
 */
type ServerSyncResult = 'server' | 'error' | 'stopped';

/** R9-126 option E — one listener's wait for the server (see `serverSync`). */
type ServerSync = {
  done: Promise<ServerSyncResult>;
  settle: (result: ServerSyncResult) => void;
  /** A server snapshot arrived; its "applied" marker is in the chain. */
  serverSeen: boolean;
  /** Each doc's clock as this listener's view holds it, for the bulk push;
   *  `null` once no bulk push of this session can still need it. */
  clocks: Map<string, number> | null;
  /** R9-198 — what this collection has queued may go up (see `awaitsServer`). */
  caughtUp: boolean;
  /** R9-941 (S233) — this listener failed (its error came), or there is
   *  none this session: nothing attaches again until the next `start()`,
   *  and what the other device writes meanwhile is delivered to no one (see
   *  `resolveConflict`, the cursor). */
  down: boolean;
};

function newServerSync(withClocks: boolean): ServerSync {
  let settle: (result: ServerSyncResult) => void = () => {};
  const done = new Promise<ServerSyncResult>(resolve => {
    let settled = false;
    settle = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
  });
  return {
    done,
    settle,
    serverSeen: false,
    clocks: withClocks ? new Map() : null,
    caughtUp: false,
    down: false,
  };
}

/** The gate of one `intend` (see `awaitIntent`). R9-899 — and, for
 *  `intendOrWithdraw`, the log its write was announced in and the intention
 *  it joined or made there, once noted, and whether its caller took it
 *  back. */
interface IntentGate {
  open: boolean;
  withdrawn?: boolean;
  noted?: {intents: IntentLog; added: WriteIntent};
}

/** R9-668 — what `SyncEngine.queueRestored` queued for a backup restore. */
export interface QueuedRestore {
  /** Take the entries back (the ones of `collection`, or all of them): each
   *  slot returns to the entry it replaced, or leaves the queue (also when
   *  the server took the replaced one meanwhile: its push was in flight). One
   *  a later write replaced meanwhile stays. */
  withdraw(collection?: string): Promise<void>;
  /** The restore is over: what is queued may go up. */
  release(): void;
}

/** R9-711 — engines created in this JS process (see `SyncEngine.disposed`). */
let enginesCreated = 0;
/** R9-761 — the newest engine (its `createdAs`) that mounted and issued a
 *  read of the queue on disk (see `SyncEngine.mounted`); 0 for none. */
let newestQueueReader = 0;
/** R9-761 — that engine itself: the one an older engine forwards its writes
 *  to (see `SyncEngine.queueWriter`). */
let newestQueueReaderEngine: SyncEngine | null = null;
/** R9-790 — the engines whose provider is mounted now (`revive()` adds,
 *  `dispose()` takes out): the ones a resolved conflict is told to (see
 *  `settleResolvedElsewhere`). */
const mountedEngines = new Set<SyncEngine>();

export class SyncEngine {
  /** R9-711 — this engine's place among those created (see `disposed`). */
  private readonly createdAs = ++enginesCreated;
  private adapters = new Map<string, AnyAdapter>();
  private listeners = new Set<SyncEngineListener>();
  /** Active firestore listener teardowns, keyed by collection. */
  private unsubs = new Map<string, () => void>();
  private netUnsub: (() => void) | null = null;
  /** Sprint 47 — periodic safety-net flush timer (see FLUSH_INTERVAL_MS). */
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private uid: string | null = null;
  /** R9-205 — see `intend`. */
  private intents = new IntentLog();
  /** R9-205 — the intentions that passed their deadline and are not back
   *  yet (see `intend`). */
  private intentsLate = 0;
  /** R9-843 — the last `intend` of each doc that is not back yet: the next
   *  one of that doc comes back after it (see `intend`). */
  private intentTurns = new Map<string, Promise<void>>();
  /**
   * R9-711 — set by `dispose()` (its `SyncEngineProvider` unmounted: the
   * Activity is recreated and the app mounts again in the same JS process,
   * with a new provider and a new engine). `start()` does nothing (it would
   * open the listeners again). What it writes to disk after that: see
   * `mounted`.
   * `revive()` clears it (the same provider mounts again: Fast Refresh).
   */
  private disposed = false;
  /**
   * R9-761 — whether this engine mounted (`revive()`, from its provider's
   * effect) and issued a read of the queue on disk (`getQueueRaw`). Once a
   * NEWER engine has done both (`newestQueueReader`), `persistQueue` here
   * writes nothing: the queue key is shared, and a push of this engine that
   * came back wrote its own queue over the newer engine's. That was so after
   * the unmount (R9-711), and also with the new tree mounted and the old one
   * not unmounted yet (Q2): the edit queued on the new engine left the disk.
   * Until then this one still writes, unmounted too (a write that reaches it
   * late, from a caller that captured it, or deferred past the unmount): no
   * engine read the disk after it, and the next one reads what it wrote
   * (AsyncStorage runs its calls in order; the newer engine reads the queue
   * before its marks and own stamps, and never writes the queue before it
   * read it, R9-254). Before, a newer engine only CREATED stopped it, and a
   * write that reached this one before the newer engine read the disk stayed
   * in this engine's memory (P1b). An engine created and never mounted (a
   * render React threw away) neither reads nor stops anyone. A write that
   * reaches this engine after the newer one read the disk goes to that one
   * while it is mounted (see `forwardWrites`). The limit: what stays here
   * then stays in this engine's memory only: a write the newer engine does
   * not take (its provider unmounted, or this engine has another account's
   * session), one deferred for the owner of the store, and what this engine
   * had not written yet when the newer one read the disk (a write of the
   * queue that waited for an unreadable queue read again). Its row is kept
   * on the device; the cloud gets it from this engine if it is started and
   * online, or when that doc is written again.
   */
  private mounted = false;
  private queueReadIssued = false;
  private queue: PendingWrite[] = [];
  private queueHydrated = false;
  /** R9-705 — a local read of `start()` did not come back in time: the start
   *  asks again later, with no listener attached on half the data (see
   *  `readAtStart`). */
  private startIncomplete = false;
  /** R9-260 — the first read of the queue (see `hydrateQueue`). */
  private queueHydrating: Promise<void> | null = null;
  /** R9-38 — the owner of the local store (see `queueWrite`): `undefined`
   *  until read, or until a `start()` tells it (the account that starts is
   *  the one `AuthContext` claimed it for). */
  private storeOwner: string | null | undefined = undefined;
  /** R9-38 — the writes that wait for the owner to be read, in order (see
   *  `enqueue`), and how many. */
  private ownerChain: Promise<void> = Promise.resolve();
  private ownerWaiting = 0;
  /**
   * R9-879 — the writes of a session that wait in `ownerChain` (`enqueue`,
   * `queueEntries`), until they join the queue. A copy of the other device
   * that comes down meanwhile meets no entry: queued, a tombstone of this
   * device's held a copy no newer than itself (R9-256). Applied, the copy
   * came in over the delete, this phone showing it until a restart while the
   * cloud had the delete. Only the session's account, in the session the
   * write was made in (after a `stop()`, see R9-854).
   */
  private waitingWrites = new Set<WaitingWrite>();
  /** R9-664 — set by `adoptHeldWrites`: the account whose `start()` takes
   *  what waits under `HELD_WRITES_ACCOUNT` (`uid: null` is a sign-in still
   *  in flight, as in `skipNextBulkPush`). */
  private heldAdoption: {uid: string | null} | null = null;
  /** R9-29 — inside `queueWrites`: each entry joins the queue, and the queue
   *  goes to disk and the flush is asked once, at the end (see there). */
  private batching = 0;
  /** R9-668 — how many restores hold the pushes (see `queueRestored`). Not
   *  the session's: `stop()` leaves it, and each restore releases its own. */
  private pushesHeld = 0;
  /** R9-669 — while a restore replaces the local store, the promise the
   *  remote changes wait on, how to settle it, and how many restores hold it
   *  (see `holdRemoteChanges`). Not the session's either. */
  private restoreGate: Promise<void> | null = null;
  private openRestoreGate: (() => void) | null = null;
  private restoresHolding = 0;
  /** R9-669 — the remote changes being applied to the local store right now
   *  (from the read of the local copy to the write): a restore waits for
   *  them before it starts. */
  private applyingRemote = new Set<Promise<unknown>>();
  /**
   * R9-212 — the queue on disk could not be read (`getItem` failed): the one
   * in memory lacks its entries, every account's (the parked ones too).
   * Written from memory, it lost them all, and their edits stayed on this
   * phone only. While it is unread, no write takes the queue: `persistQueue`
   * reads it again first (`rereadQueue`, and every `start()` does too), and
   * the entries on disk join the ones in memory. Until then, the entries on
   * disk are not counted (`pendingWrites`) nor pushed, nor seen by what reads
   * the queue (`hasQueuedWrite`, `isOwnCopy`), and `stop()` writes the own
   * stamps without the queue.
   * Not forever: if the read a write waits for fails too, the queue is
   * written from memory, as before, and the entries on disk are lost. That
   * read is the third (after the hydration and the start), or the second
   * when the write arrives while the one of `start()` is on its way (R9-258).
   * R9-705 — not while another read of the queue is on its way (one the
   * deadline of `start()` gave up on): that one may still bring the entries,
   * and joins (`readQueueAgain`). With one that never comes back, and every
   * other failing, the queue is not written in the session at all.
   * A read can fail every time (Android reads a value through a
   * `CursorWindow`, 2 MB, and a queue a bulk push filled offline can be
   * bigger): waiting longer kept every later edit off disk, for good, and
   * gained nothing.
   * R9-255 — accepted (S51): while that read is on its way, the disk holds
   * neither the write that waits nor the drop of the entries it made stale
   * (`queueTouched` lives in memory). A process that dies there left the old
   * entry to go up over the new one after the restart, and a new one not yet
   * pushed never went up. The window is the read of local storage that write
   * waits for, after two that failed; keeping that state on disk too would
   * be one more key with cases of its own (unreadable, another account), like
   * the own stamps. The same window opens on the first read, with none failed
   * (R9-261, accepted too: see `persistQueue`).
   * R9-705 (S198, S199) — not always one read: with a read that never comes
   * back and every other failing, the window is the whole session (resigned
   * in S198), and a process that dies in it loses what it had in memory only.
   * Closed (R9-255 in S199): a copy applied in that session does not lose,
   * after the restart, to the old entry on disk it made stale. Neither the
   * cursor (`advanceCursor`) nor the held set (`unsettledKept`) reach disk
   * past it, so the next process reads its doc again; coming down, it drops
   * that entry: in memory, or when the queue joins if that process has not
   * read it yet either (`queueFloors`). That holds for every process until
   * one reads the queue. And the bulk push is not taken as done
   * (`runInitialBulkPush`). Still open: an edit made in that session that
   * the server had not taken when the process died never goes up, and a
   * delete made in it is lost the same way; if the doc's cloud copy is above
   * the floor the next process reads from, that process takes it back from
   * the cloud.
   * A queue that is not JSON reads the same every time: it is read as empty
   * (`parseQueue`).
   */
  private queueUnread = false;
  /** R9-212 — the read of `rereadQueue` on its way, if any: one at a time. */
  private queueRereading: Promise<void> | null = null;
  /** R9-212 — a write waits for that read (see `queueUnread`). */
  private queueWaiting = false;
  /** R9-705 — reads of the queue on their way, first ones and reads again
   *  (see `readQueueAgain`). */
  private queueReads = 0;
  /**
   * R9-212 — uid + `suppressKey` of each doc whose local copy this process
   * changed while the queue was not read yet (R9-254: the first read on its
   * way) or unread: an edit queued (whether or not it left the queue since),
   * or a copy applied from the cloud. An entry on disk of one of these docs
   * lost to the copy here (a later edit, or LWW), and `set` has no guard:
   * pushed after that, it took the cloud back to it. The read drops it (the
   * one in memory, if any, takes its clocks, as `upsertQueueEntry` does).
   * R9-258 — not always older, though: with no local copy there is no LWW,
   * and a copy older than a tombstone on disk is applied (the tombstone is
   * not in memory to stop it, R9-256). The read drops the tombstone too, and
   * the delete is lost, as it was before R9-212: it takes the hydration and
   * the read of `start()` both failing.
   */
  private queueTouched = new Set<string>();
  /**
   * R9-255 (S199) — uid + `suppressKey` → the clock of the drop a copy that
   * came down made while the queue was not read (see `applyRemoteChangeNow`):
   * the lower of the local copy and that copy. It drops in memory only, and
   * the entry on disk of that doc, if older, joins later: pushed, it took the
   * cloud back below what this phone holds, with no conflict. A copy equal
   * to the local one changes nothing here, so `queueTouched` does not have
   * the doc (a copy applied before the process died, that comes again). The
   * read drops an entry on disk older than this clock, and only that one: a
   * newer one is an edit of this device still to go up. Two drops of a doc
   * keep the higher clock.
   * Accepted (S199, P3): an older one is not always stale. An entry restored
   * from an older backup (R9-198), left on disk when the process died, is
   * dropped without going up when the next process reads the queue late. The
   * restore is lost; the cloud and the phone stay equal, on the current
   * version.
   */
  private queueFloors = new Map<string, number>();
  private flushInFlight = false;
  /**
   * R9-104 — bumped by every `stop()`. A flush belongs to the session it
   * started in: a session, not an account. When the same account signs in
   * again, the flush of its earlier session is still not the current one.
   * Once its session is gone, a flush whose `await` comes back does this and
   * no more: it takes off the queue the entry the server took (the push
   * landed in its owner's cloud; an edit that replaced it meanwhile stays,
   * with only that write's clock in `own`), leaves untouched an entry whose
   * push failed, and has the queue written to disk (`persistQueue`). It does
   * not go on with its batch, does not update the state (`updateState`) and
   * does not release the lock, which is the next session's. The flush it may
   * ask for on its way out is that session's own, and returns at once while
   * that one holds the lock.
   *
   * `flush()` used to snapshot the uid only to FILTER the queue, then
   * `await pushOne(...)` item by item without looking again. When Ana signed
   * out with a push in flight and Beto signed in, whatever ran after that
   * `await` ran in Beto's session. There are two outcomes, depending on what
   * the SDK does with a `set()` in flight when the user changes:
   *  - it resolves after the switch → the rest of Ana's batch was written
   *    under `users/<beto>`; and if it FAILED, it burned one of Ana's
   *    retries, and on the last one dropped her write and recorded the drop
   *    against Beto;
   *  - it never resolves → `flushInFlight` stayed `true` and Beto uploaded
   *    nothing until the app restarted (or Ana came back). Re-checking the
   *    account AFTER the `await` cannot help here, because that `await` never
   *    returns — so `stop()` releases the lock itself.
   * The JS SDK (4.17, read in its source) takes the second branch: it keeps a
   * write's callback under the user who issued it and, on a user change,
   * neither resolves nor rejects it (by that source, it comes back if that
   * user signs in again in the same process). The native SDK the app runs on
   * Android takes it too. Measured on an emulator (RNFirebase 26.2.0,
   * `e54208f`): the `set()` of the account that left, issued offline or
   * online, was still pending 30 s after the switch and had not reached the
   * server. Whether it comes back when that account returns was not measured.
   * The fix does not depend on which branch the SDK takes.
   *
   * R9-153 — a snapshot batch belongs to its session too, for the same
   * reason: `handleSnapshot` awaits once per doc. See there.
   */
  private flushSession = 0;
  /** The docs we are applying a remote change to RIGHT NOW, keyed by
   *  `suppressKey(collection, id)` → nesting depth. An adapter's own
   *  queueWrite/queueDelete for one of THESE docs is the echo of what is being
   *  applied and must not bounce back as a push.
   *
   *  R9-103 — this used to be one global counter, so while ANY apply awaited
   *  SQLite every queueWrite/queueDelete returned early for EVERY doc. No
   *  adapter queues inside an apply, so the only thing it ever swallowed was
   *  the user's own edits that happened to coincide with a pull: queue empty,
   *  nothing uploaded, `pendingWrites 0`, `droppedWrites 0` — and a lost
   *  delete never reached the account's other devices. The window is widest exactly when the
   *  most is being pulled: a new device, a reinstall, R9-35's re-download.
   *
   *  What remains, on purpose: a user edit to the SAME doc while its remote
   *  copy is being applied is still dropped. The two writes race for the same
   *  local row anyway, and telling them apart would take an async context JS
   *  does not have. */
  private suppressedDocs = new Map<string, number>();
  /** Sprint 43 — active conflicts awaiting user resolution. */
  private conflicts: ConflictRecord[] = [];
  /**
   * R9-161 — the pending conflicts whose doc THIS device has written since
   * their `remoteVersion` arrived: an edit the user kept making, a delete.
   * The cloud may then hold that write instead of "theirs", and keepTheirs
   * has to push it (see `resolveConflict`). Cleared with the conflicts.
   */
  private conflictsWrittenHere = new Set<string>();
  /**
   * R9-193 / R9-239 — per collection, docId → the `updatedAt` of the LAST
   * write of this device of a doc that is a pending conflict (in memory or
   * held), once it left the queue: the server took it. `updatedAt` is a
   * client clock, and the other device's can run behind this one's: a copy
   * older than the local one is this device's own only if it carries this
   * one, or is a write still queued (see `isOwnCopy`). Before this, "older
   * than local" was all it took, and the other device's write with its clock
   * behind was taken for an echo. Only the last one, like `recentAcked`:
   * after a later ack, an older clock comes back only in a backup the other
   * device restored. Kept here (every ack's, and the ones each entry
   * carried), that backup was «mine», «theirs» stayed, and keepTheirs
   * uploaded it over the backup (R9-239). A list, as on disk: a table written
   * before this holds more (only development builds wrote one). `rereadOwn`
   * no longer joins the one on disk to it (R9-234).
   *
   * Persisted per uid (`ownStorageKey`) in the SAME write as the queue that
   * no longer holds them (see `persistQueue`): at every instant a stamp is on
   * disk in the queue or here, so a process that dies after the server took
   * the write cannot forget it. Loaded with the unsettled set, for the held
   * conflicts only; forgotten when the conflict ends. R9-208 — one exception:
   * a table that could not be read, when the queue has to go without it (it
   * failed again, or the session ended first; see `ownUnread`).
   *
   * Always this session's: `stop()` writes out what changed (while `this.uid`
   * is still the owner), and each attach replaces its collection's map with
   * the one it loads, before anything of the new session reads or records a
   * stamp (nothing is a conflict until then). Another account's writes are
   * not this one's.
   */
  private ownStamps = new Map<string, Map<string, number[]>>();
  /**
   * R9-226 — per collection, the account whose table `ownStamps` holds (the
   * attach loads it, and `stop()` leaves it there until the next attach).
   */
  private ownStampsUid = new Map<string, string>();
  /** R9-193 — collections whose `ownStamps` changed since the last write. */
  private ownDirty = new Set<string>();
  /**
   * R9-208 — collections whose `ownStamps` table could not be read at this
   * session's attach: the map in memory lacks the stamps on disk. Written from
   * it, the table lost those of every other held conflict of the collection,
   * and «mine» showed against «mine» on every later start. While one has
   * stamps to write, `persistQueue` writes nothing and reads the table again
   * (`rereadOwn`); read, it is joined to the map, and the queue goes with it
   * in one write, as always. If that read fails too (once no other table is
   * being read, see `ownGaveUp`), or the session ends before it is back, the
   * queue goes without it and the table stays as it is on disk: this
   * session's stamps of the collection are then in memory only, and a restart
   * can show «mine» against «mine» for them, as it did for the others.
   */
  private ownUnread = new Set<string>();
  /**
   * R9-218 — the `ownUnread` tables whose read failed again since the last
   * write of the queue: that write no longer waits for them, and it empties
   * this (the next one reads them again). The failure is one table's, not the
   * write's: when it forced the write out, another table whose read was still
   * on its way and would succeed went without it, and a process that died
   * then had the entry the server took gone from the queue and its stamps on
   * no disk.
   */
  private ownGaveUp = new Set<string>();
  /**
   * R9-234 — per `ownUnread` collection, docId → the clocks of the copies
   * that retired this device's own stamps of the doc (`retireOwn`) before
   * its table was read. Joined again by `rereadOwn`, the table's stamp came
   * back after a copy of the other device had retired it, and a backup the
   * other device restored with it passed for mine. With the table unread, a
   * copy of this device retires them too (R9-230): the read keeps the
   * table's stamps of a doc only if they hold the clock of every copy that
   * retired them.
   * R9-250 — the copy noted is the one `retireOwn` got: delivered, or found
   * by the read of a `removed`. A `removed` that retires on arrival (R9-243)
   * notes the copy it carries, the last one that matched, not the write
   * that took the doc out: often this device's, with its stamp in the table,
   * so the read may keep what it retired. Without harm as far as measured:
   * the read of that `removed` notes the copy it finds, or retires again
   * once the table is back; and a backup with that stamp changes «theirs»
   * only if «theirs» is another copy, which got there through `retireOwn`
   * and noted a clock the table does not have. A take-back retires on
   * arrival (R9-247) only with the table read, so it notes nothing.
   */
  private ownRetired = new Map<string, Map<string, number[]>>();
  /**
   * R9-208 — the tables `rereadOwn` is reading right now, with the session
   * that asked. R9-215 — by session: the read of a session that ended answers
   * nothing for the next one (it writes nothing when it is back), and it kept
   * the next one's read from starting; that session's queue then waited for
   * its next write to reach disk. R9-228 — an order of the test mock only:
   * native AsyncStorage is serial, so that read is back before any read of
   * the next session starts.
   */
  private ownRereading = new Map<string, number>();
  /** R9-193 — the entry `flush()` is pushing right now, if any (see `stop()`). */
  private pushing: PendingWrite | null = null;
  /** R9-668 — the entries whose push the server took (`flush()` notes each
   *  one as its push comes back, after a `stop()` too). For the `withdraw` of
   *  `queueRestored`: an entry a restore replaced while its push was in
   *  flight is in no slot when that push lands, and put back it went up a
   *  second time, over whatever the other device wrote in between. Weak: an
   *  entry is forgotten with its object. */
  private landed = new WeakSet<PendingWrite>();
  /**
   * R9-194 / R9-207 / R9-237 — per `uid` + `suppressKey`, the `updatedAt` of
   * the LAST write of a doc WITHOUT a conflict that the server took in this
   * process (a list of one, like the other stamps).
   * - `isOwnCopy` reads it (R9-207): until a copy of the other device
   *   arrives, the cloud's copy of the doc is that write, whatever object
   *   brings it (R9-220). Only the last one: after a later ack, an older
   *   clock comes back only in a backup the other device restored. Kept here
   *   (every ack's, and the ones each entry carried), that backup was «mine»
   *   and, within the 30 s window, this phone and the cloud stayed apart in
   *   silence (R9-237). The echo of W1 handled after the ack of W2 (its batch
   *   waits in line, R9-175) was decided when it arrived (`ownArrived`).
   * - It goes into `own` of the next NEW queue entry of that doc (see
   *   `queueWrite`), which is persisted (R9-194). That write is in the
   *   cloud while the next edit waits offline, and a new process delivers it
   *   within 30 s of the local copy: without its clock in the entry, «mine»
   *   showed against «mine». Needed while the entry waits, not after its ack:
   *   a delivery that arrives then is the entry's own write.
   * R9-663 (R9-689) — on disk too, with the queue (see `theirsApplied`): W0
   * went up, the process ended, and the next one queued W1 within 30 s
   * without W0's clock in its entry; one more restart, online, and the first
   * snapshot brought W0: «mine W1» against «theirs W0». The write that drops
   * the acked entry from the queue on disk is the one that writes its clock
   * here, so it is on disk in one place or the other. Dropped when a copy of
   * the other device arrives (`noteArrived`). By uid: another account's
   * writes are not this one's.
   */
  private recentAcked = new Map<string, number[]>();
  /**
   * R9-220 / R9-222 — the copies that were this device's own when their
   * delivery ARRIVED (see `noteArrived`), for the batch that waits in line
   * (R9-175) and the reads and checks of the doc it runs into. The SDK parses
   * each delivery into new objects, so an object here is that delivery and
   * nothing else, and it goes with it (no copy is kept).
   */
  private ownArrived = new WeakSet<object>();
  /**
   * R9-663 — per `suppressKey`, the `updatedAt` of the copy of the OTHER
   * device this session put in the local store: one LWW applied, or one the
   * user kept (`keepTheirs`, when nothing is pushed). While the local copy
   * still carries that clock it is not an edit made here, and the 30 s window
   * does not apply to it (see `applyRemoteChange`). Gone as soon as this
   * device writes the doc.
   * On disk per account (`marksStorageKey`), in the SAME write as the queue
   * (see `persistQueue`), and loaded by `start()` before any listener
   * attaches: kept in memory only, a restart or a `stop()` between the two
   * writes of the other device brought the false conflict back. The queue
   * entry of an edit made here and the drop of its mark reach disk together.
   * Not chosen: «a conflict only with a write of this device still queued».
   * An edit of this device already up within the window is a conflict too
   * (R9-126 option B), and with that rule its tests fail (S197, measured).
   * What the engine does not know (marks unreadable, left out by
   * `MAX_MARKS`, another account's) it still takes for its own, and asks.
   */
  private theirsApplied = new Map<string, number>();
  /**
   * R9-936 (S233) — per account and doc (`${uid}\u0000${suppressKey}`), the
   * clock of a tombstone delivered here with its clock ahead of this
   * device's (the other device's, or this one's own, sealed over a copy
   * ahead), or queued here so: for `newestKnownClock`, the stamp of a doc of
   * natural key the user re-creates. Nothing else holds it: applying a
   * tombstone drops the doc's mark (`theirsApplied`, which is about the
   * local copy and feeds the 30 s window and `over`), the stores delete the
   * row, and a copy of the other device retires this device's own clocks
   * (`retireOwn`). Kept apart from those for that reason. In memory: the
   * listener's floor is at «now» at most, so each attach delivers such a
   * tombstone again (until then, after a cold start, it is not known). In a
   * hand-over (R9-711, R9-761) `newestKnownClock` asks every mounted engine
   * of the account. Dropped once the real time passes it (`nextUpdatedAt`
   * gives «now» then anyway).
   */
  private tombstonesAhead = new Map<string, number>();
  /**
   * R9-810 — per `suppressKey`, the clock of the copy of the other device
   * this SESSION knows to be in the local store: one it applied by LWW, or
   * one whose mark (`theirsApplied`) a delivery of the doc found the local
   * copy carrying (`applyRemoteChangeNow`). The only marks an edit takes as
   * `PendingWrite.over` (see `queueFor`). A mark alone is not enough for
   * that: the window only compares it with the local copy's clock, so one
   * that names a copy the store does not hold does nothing there, but as
   * «the copy the user edited» it made the engine ignore that copy when it
   * came, a new write of the other device, under the edit (a mark written
   * ahead of its apply, R9-738: read from disk after the process died in
   * between, or still in memory while that write is on its way). After a
   * restart the copy an edit can meet again is delivered first, and seen.
   * In memory only, and the session's (`stop()` drops it).
   */
  private marksSeen = new Map<string, number>();
  /** R9-663 — the account whose marks on disk `theirsApplied` and
   *  `recentAcked` hold (`loadMarks`); none until then, and the marks are not
   *  written: written then, they replaced the ones on disk. */
  private marksUid: string | null = null;
  /** R9-663 — the marks changed since they were last written. */
  private marksDirty = false;
  /**
   * R9-738 — per `suppressKey`, the `updatedAt` of a copy of the other device
   * that is about to be applied (see `applyRemoteChangeNow`): on disk in the
   * place of the doc's mark, from before the apply until it is done, and
   * never in `theirsApplied`. Until the copy is in the local store that map
   * still says whose the LOCAL copy is: an edit made here in between is made
   * over that copy, not over this one.
   */
  private marksPending = new Map<string, number>();
  /**
   * R9-182 — the writes the flush just dropped after MAX_RETRY_ATTEMPTS
   * rejections, as `uid` + `suppressKey` → the dropped payload's `updatedAt`,
   * until their doc's next delivery that is not that payload's own echo.
   * The SDK takes a rejected write back from its view, and if the cloud never
   * had the doc it leaves the query as `removed`. The rejection reaches the
   * flush first (in the JS SDK, `__PRIVATE_syncEngineRejectFailedWrite`; not
   * measured on RNFirebase), so by the time that `removed` is read the write
   * is no longer queued, the read says "no such doc", and the local copy was
   * deleted: the change that could not upload was lost from this phone too.
   * Any other delivery ends the wait: the take-back of a doc the cloud has is
   * a `modified`, and if the take-back came before the rejection the next
   * delivery is somebody else's change. `stop()` leaves it alone: only a
   * take-back cut short by `stop()` leaves a key armed, and the doc's next
   * delivery ends it (unless it is the echo of the same version pushed again).
   */
  private droppedAwaitingRevert = new Map<string, number>();
  /**
   * R9-243 — the writes the server just rejected (dropped or not), as `uid`
   * + `suppressKey` → the payload's `updatedAt`, until the doc's next
   * delivery ARRIVES (see `noteArrived`). The rejection reaches the flush
   * before the take-back (see `droppedAwaitingRevert`), and a take-back to a
   * copy below the query floor is a `removed` that carries the rejected
   * payload. That payload is this device's; the copy the cloud went back to
   * may not be (R9-247, see `noteArrived`).
   * R9-240 (S241) — on RNFirebase the ECHO of the rejected write can arrive
   * between the two (measured, S240: the answer of a `set` overtakes
   * snapshots raised before it), and it is that echo that ends the wait: a
   * take-back that is a `removed` then retires as before R9-243. Left so:
   * what that costs needs a clock of this device's below the floor, and no
   * write of this device goes there today (the HUECO rows of S241).
   */
  private rejectedAwaitingRevert = new Map<string, number>();
  /**
   * R9-126 (S230) — the queued writes the server DENIED (`isDenied`) that
   * still wait in the queue, as `uid` + `suppressKey` → the denied payload's
   * `updatedAt`. With LWW in the rules, a write older than the cloud's copy
   * is denied for good, and the answer does not say why: the cloud's copy
   * does, when it comes (`settleDenied`). Retried meanwhile as any failed
   * push (R9-33): the denial may have another cause (the size cap, the
   * token), and then nothing ever explains it.
   *
   * In memory only, and the session's: `stop()` clears it. After a restart
   * the entry is denied once more, and marked again. A mark whose entry left
   * the queue, or was replaced by a newer edit, names nothing (it is read
   * against the entry's clock) and goes with the doc's next mark.
   *
   * `read` / `reading` — the one read of the doc this payload gets when no
   * delivery explained its denial (see `readDenied`): asked for, and still
   * on its way.
   */
  private deniedWaiting = new Map<
    string,
    {at: number; read: boolean; reading: boolean}
  >();
  /** R9-126 (S230) — a flush was asked for while one was running (see
   *  `askFlush`), by a denial that got its explanation (`settleDenied`) or
   *  whose read is back (`readDenied`): the one running asks again at its
   *  tail, even if it ended on an error. */
  private flushAgain = false;
  /**
   * R9-247 — per collection, the floor of the query its listener is attached
   * with (0 for the unfiltered fallback: nothing leaves that query but a
   * delete). A take-back that leaves the query went back to a copy below it,
   * or to none. Set before the listener subscribes, so every delivery reads
   * its own listener's. One that arrives after a `stop()` reads no `uid`, or
   * the next account's if it signed in meanwhile: no rejection of that
   * account waits with the clock of a payload the last one pushed, so it
   * never reads the floor.
   */
  private queryFloors = new Map<string, number>();
  /**
   * Quota hardening — in-memory cache of each collection's sync cursor
   * (highest `updatedAt` observed), mirrored to AsyncStorage on every
   * advance. Keyed by collection name only, so whatever writes it after a
   * `stop()` writes into the NEXT account's session. It is cleared on every
   * `stop()` (and `start()` always calls `stop()` first when the uid
   * changes), and a snapshot batch still in flight at that moment no longer
   * touches it afterwards (R9-122.4, see `handleSnapshot`).
   */
  private cursors = new Map<string, number>();
  /**
   * R9-39 / R9-106 — per collection, the docs whose remote change this device
   * has NOT settled yet: pending conflicts, and docs skipped because their
   * local state could not be read (R9-46). docId → the remote `updatedAt`
   * being held. Persisted per uid (`unsettledStorageKey`) and loaded with the
   * cursor on every attach, where the query floor is held below the lowest
   * of them; a doc leaves the set once it settles (applied, ignored by LWW,
   * removed, or its conflict resolved).
   *
   * The cursor alone could never do this. It is ONE value per collection
   * that only moves forward, so holding it below a held doc worked only
   * inside that doc's own batch (R9-65 / R9-46): any later batch of the same
   * collection — the echo of an edit of the user's own, say — carried it
   * past, and so did a `keepMine` on another conflict (it advances to now).
   * After that, `stop()` dropping the in-memory conflicts lost them for
   * good: the next attach's floor no longer reached them, and the next edit
   * of either side let LWW delete the other one in silence.
   *
   * Cleared on `stop()` with the cursors, for the same reason.
   *
   * R9-160 — a held conflict is marked as one, on disk too: after a restart
   * its redelivery has to be detected again even when it is no longer within
   * CONFLICT_WINDOW_MS of the local copy (see `applyRemoteChange`).
   */
  private unsettled = new Map<string, Map<string, HeldDoc>>();
  /** R9-106 — collections whose `unsettled` set did not reach disk. While
   *  one is here, `advanceCursor` holds the persisted cursor itself below
   *  its lowest held doc: after a restart, the cursor is all there is. */
  private unsettledUnsaved = new Set<string>();
  /**
   * R9-255 (S199) — per collection, the held docs that left the set while
   * the queue was unread, at the clock they were held at. They stay in the
   * set on disk (`saveUnsettled`) as the cursor stays where it was (see
   * `advanceCursor`): the copy that settled one was applied over an entry on
   * disk dropped in memory only (`queueTouched`), and a process that died
   * there left that entry to go up after the restart. Taken off the set, the
   * next attach no longer read the doc again, and nothing dropped it (the
   * cursor was already past the copy). Kept, the doc comes down again and
   * drops it (`applyRemoteChangeNow`, R9-255). The set on disk catches up
   * with its first write once the queue is read; until then, a restart reads
   * those docs again (reads, never fewer).
   */
  private unsettledKept = new Map<string, Map<string, number>>();
  /**
   * R9-595 — per collection, the docs whose remote copy failed to apply
   * (R9-128). A failure holds the doc, and the next attach delivers it again
   * with everything after it; one that fails every time did that for good.
   * After MAX_APPLY_ATTEMPTS failures of the same copy the doc is set aside
   * (`parked`): it leaves the unsettled set, so the floor moves past it, and
   * every attach reads it alone, once (see `attachListener`). A newer copy
   * from the cloud starts the count again; one that applies (or LWW, or a
   * conflict, settles) drops the record. While the record names a copy newer
   * than this device's queued write of the doc, that write does not go up
   * (`losesToUnapplied`): it would land over a version this device never
   * took (S156). Persisted per uid (`applyFailsStorageKey`), loaded with the
   * unsettled set, cleared on `stop()` with it.
   */
  private applyFails = new Map<string, Map<string, ApplyFail>>();
  /** R9-595 — collections whose `applyFails` changed since the last write. */
  private applyFailsDirty = new Set<string>();
  /** R9-595 — collections whose `applyFails` could not be read: not written
   *  this session, so the records on disk are not replaced by none. */
  private applyFailsUnread = new Set<string>();
  /** S198 (R9-595) — writes that lost to a copy the cloud then deleted and
   *  left the queue (see `handleSnapshot`), and the last of them a write of
   *  the queue that reached disk carried (its payload is taken when issued).
   *  While they differ, no `applyFails` list is written: one written without
   *  that copy's record let the write still on disk go up after a restart,
   *  and revive the deleted doc. */
  private queueDrops = 0;
  private queueDropsOnDisk = 0;
  /** R9-175 — per collection, the last snapshot batch queued (see
   *  `enqueueSnapshot`). Cleared on `stop()`. */
  private snapshotTails = new Map<string, Promise<void>>();
  /** R9-175 — see REMOVED_LOOKUP_TIMEOUT_MS. A field only so a test can
   *  shorten it. */
  private lookupTimeoutMs = REMOVED_LOOKUP_TIMEOUT_MS;
  /** Sprint 43 — when set, the next maybeRunInitialBulkPush persists the
   *  done-flag without actually queueing any rows. Used by the migration
   *  flow in AuthContext when the user opts out of migrating anonymous
   *  data into an existing Google account.
   *
   *  R9-127 — it carries the account it was asked for: only that uid's
   *  `start()` takes it. `uid: null` is a sign-in still in flight (its uid
   *  unknown yet); see `queueSkipNextBulkPush`. A bare boolean was taken by
   *  the next `start()` of ANY uid, and its 'skip' is honoured for good.
   *
   *  R9-268 — `except`: the one account whose `start()` does not take it.
   *
   *  R9-692 — `owner`: whose the local store was when the skip was asked
   *  (see `queueSkipNextBulkPush`). */
  private skipNextBulkPush: {
    uid: string | null;
    except?: string;
    owner: Promise<string | null>;
  } | null = null;
  /** R9-127 — the skip an account deletion leaves for whichever account
   *  starts next (see `queueSkipAfterAccountDeletion`). Apart from the one
   *  above, so an answer given in a sign-in never drops it. */
  private deletionSkip = false;
  /**
   * R9-126 option E — per collection, its listener's wait for the server. The
   * initial bulk push of a collection waits for it: run before the listener's
   * first snapshot was applied, it pushed every local row with its old clock
   * over a newer copy in the cloud (the other device never heard of it, below
   * its floor; a new phone downloaded the old one). Waited for, LWW has
   * already applied the newer copy here, and `clocks` tells which rows the
   * cloud already holds. Settled `'stopped'` by `stop()`, `'error'` by an
   * error of the listener or its detach.
   */
  private serverSync = new Map<string, ServerSync>();
  /** R9-126 option E — a bulk push of this session may still read the
   *  listeners' clocks: set by `start()`, cleared once the bulk push is done
   *  (or not to run), so later attaches keep no map of the collection. */
  private bulkClocksWanted = false;
  private state: SyncEngineState = {
    isActive: false,
    isOnline: true,
    pendingWrites: 0,
    lastSyncedAt: null,
    lastError: null,
    droppedWrites: 0,
    conflicts: [],
  };

  // ---------- public API ----------

  /** Register a context's adapter. Safe to call before or after start(). */
  register(adapter: AnyAdapter): void {
    if (this.adapters.has(adapter.collection)) {
      logger.warn('SyncEngine: adapter re-registered, overwriting', {
        component: 'SyncEngine',
        collection: adapter.collection,
      });
    }
    this.adapters.set(adapter.collection, adapter);
    if (this.uid) {
      // Already active — wire this adapter's listener immediately and
      // ensure the initial bulk push picks it up if it hasn't run.
      void this.attachListener(adapter);
    }
  }

  unregister(collection: string): void {
    this.adapters.delete(collection);
    // R9-126 option E — no snapshot of this listener comes any more.
    this.serverSync.get(collection)?.settle('error');
    this.serverSync.delete(collection);
    const off = this.unsubs.get(collection);
    if (off) {
      off();
      this.unsubs.delete(collection);
    }
  }

  /** Subscribe to state changes. Returns unsubscribe. */
  subscribe(listener: SyncEngineListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): SyncEngineState {
    return this.state;
  }

  /** The active (non-anonymous) uid while the engine is running, else null.
   *  Lets non-adapter write paths (e.g. the memoryStats aggregate) target the
   *  right account without re-reading auth. */
  getActiveUid(): string | null {
    return this.uid;
  }

  /**
   * Activate the engine for a given uid. Sets up firestore listeners,
   * hydrates the persisted queue, subscribes to NetInfo. Idempotent —
   * calling with the same uid is a no-op.
   */
  async start(uid: string): Promise<void> {
    // R9-711 — a disposed engine stays stopped (see `disposed`): a caller that
    // captured it before its provider unmounted (`deleteAccount`'s
    // `restoreSync`) opened its listeners again next to the live engine's.
    // Only `revive()` lets it start again.
    if (this.disposed) return;
    if (this.uid === uid && this.state.isActive) return;
    if (this.uid && this.uid !== uid) {
      // uid changed (rare — sign-out then sign-in as a different user).
      // Tear everything down first so we don't leak listeners.
      this.stop();
    }
    this.uid = uid;
    this.storeOwner = uid;
    // R9-598 — this session (`stop()` ends it), for the bulk push below.
    // R9-705 — and for the retries of the reads and of the attaches.
    const session = this.flushSession;
    this.updateState({isActive: true, lastError: null});

    // R9-705 — every read of local storage below has a deadline: one that
    // never came back kept every listener from attaching, so nothing went up
    // in the session. Past it the start is incomplete, and asks again later
    // (see `readAtStart`); the queue is not written from memory meanwhile,
    // but for the one way R9-212 allows (see `queueUnread`).
    let droppedWrites = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        droppedWrites = await withDeadline(
          this.readAtStart(uid, attempt > 0),
          START_READ_TIMEOUT_MS,
        );
        break;
      } catch (err) {
        if (!(err instanceof Error) || err.name !== DEADLINE_ERROR_NAME) {
          throw err;
        }
      }
      if (!(await this.retryStartLater(uid, session, attempt, 'reads'))) {
        return;
      }
    }
    // R9-664 — see `settleHeldWrites`: once the queue on disk has joined.
    if (this.uid === uid) this.settleHeldWrites(uid);
    // R9-22 follow-up — `hydrateQueue()` returns early once the queue has
    // been read from disk, so on a SECOND `start()` in the same app session
    // (one account signs out, another signs in) nothing recomputed this for
    // the new uid — and `stop()` keeps the old count on purpose, because the
    // queue is persisted. Settings would then tell the arriving user they
    // have N changes syncing that are not theirs and that they can do nothing
    // about, and it would never say "sincronizado" again. Recompute here, on
    // every start, not only on the first one.
    this.updateState({
      pendingWrites: this.pendingForActiveUid(),
      droppedWrites,
    });
    // R9-122 point 3 — only in the session this `start()` began. A `stop()`
    // during the awaits above already ran its teardown: armed now, NetInfo
    // and the tick stayed live on a stopped engine (or on the next session,
    // which arms its own). A `stop()` after this point tears them down itself.
    if (this.uid === uid && session === this.flushSession) {
      this.subscribeNetInfo();
      this.startPeriodicFlush();
    }

    // Quota hardening — purge cloud-only reviewEvents older than the
    // 12-month sync window. Best-effort: a failure here must never block
    // sync from starting for the other collections.
    //
    // R9-198 — started here, and no longer waited for. It was awaited so its
    // deletes landed before any listener attached (a cursor-less listener of
    // reviewEvents would see them leave as `removed`, a no-op for its
    // adapter). Its query and its deletes have no deadline, and what is
    // queued now waits for its collection's listener (`awaitsServer`): while
    // the query did not come back nothing attached, so nothing went up
    // either, of any collection, for the whole session. And no listener of
    // reviewEvents is left to see those deletes (R9-615).
    void this.cleanupOldReviewEvents(uid).catch(err => {
      logger.warn('SyncEngine: cleanupOldReviewEvents failed', {
        component: 'SyncEngine',
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
    });

    // Attach a listener per already-registered adapter. Awaited — unlike
    // before this tanda, attachListener now does a genuine async step
    // (loading the collection's persisted cursor from AsyncStorage), so
    // it can no longer be treated as "effectively synchronous, fire and
    // forget". Awaiting here keeps start()'s contract intact: any code
    // (screens, tests, other contexts) that assumes listeners are live
    // once `await engine.start(uid)` resolves still gets that guarantee.
    // Each attach still manages its own errors internally (logged, never
    // thrown), so one failing collection can't block the others.
    // R9-126 option E — the listeners note each doc's clock until the initial
    // bulk push no longer needs them (see `serverSync`).
    this.bulkClocksWanted = true;
    // R9-705 — each attach reads its cursor and its unsettled set from local
    // storage first: one that does not come back in time is asked again
    // (see `attachAtStart`), and the other collections attach meanwhile.
    await Promise.all(
      Array.from(this.adapters.values()).map(adapter =>
        this.attachAtStart(adapter, uid, session),
      ),
    );
    if (this.uid === uid && this.flushSession === session) {
      this.startIncomplete = false;
    }

    // Initial bulk push: if we've never pushed for this uid, snapshot
    // every adapter and queue everything. This is what runs after
    // linkWithCredential turns an anonymous user into a Google one —
    // the local data gets attached to the new uid.
    // R9-598 — only in the session this `start()` began. A `stop()` (and
    // maybe another account's `start()`) during its awaits ended it: run
    // now, it waited for the next session's listeners and skipped the rows
    // ITS cloud holds (`serverSync` is per collection, not per account), so a
    // doc of `uid` never went up, under a done-flag. And it took `uid`'s skip
    // in someone else's session. Not run, nothing of it is written: the next
    // `start(uid)` runs it (the same account's `start()` already did).
    // Once launched, its own checks of `flushSession` end it at a `stop()`.
    if (this.uid === uid && session === this.flushSession) {
      void this.maybeRunInitialBulkPush(uid);
    }

    // Try to flush whatever's queued (from a prior session or just-now).
    void this.flush();
  }

  /** Detach all listeners + clear in-memory state. Persisted queue survives. */
  stop(): void {
    for (const off of this.unsubs.values()) off();
    this.unsubs.clear();
    if (this.netUnsub) {
      this.netUnsub();
      this.netUnsub = null;
    }
    this.stopPeriodicFlush();
    // R9-126 (S230) — see `deniedWaiting`.
    this.deniedWaiting.clear();
    this.flushAgain = false;
    // R9-193 — the write being pushed may be taken by the server after this
    // `stop()`: its ack no longer notes its stamps (the session is over), and
    // its entry still leaves the queue (R9-104). Noted now, as if taken; if it
    // never lands, the stamp names a copy that does not exist.
    if (this.pushing) {
      this.noteOwnAcked(this.pushing);
      this.pushing = null;
    }
    // Own stamps not written yet go out now, under this account, before the
    // queue that no longer holds them can be written without them (a flush of
    // this session can still write it after the `stop()`).
    // R9-208 — now, even while a table is being read again (that read ends
    // with the session). An unread table's stamps stay out: no later write
    // takes them under the next account.
    // R9-663 — and the marks (see `theirsApplied`), under this account too.
    if (this.ownDirty.size > 0 || this.marksDirty) {
      void this.persistQueue(true);
    }
    this.ownDirty.clear();
    this.marksDirty = false;
    this.marksUid = null;
    // R9-104 — a push still in flight belongs to the session that is ending.
    // Release the lock here instead of waiting for it: it may never come back
    // (see `flushSession`), and the next account must be able to flush.
    this.flushSession += 1;
    this.flushInFlight = false;
    this.uid = null;
    // R9-126 option E — a bulk push still waiting for the server belongs to
    // the session that is ending: it ends without its flag (see
    // `maybeRunInitialBulkPush`), and the next `start()` runs it.
    for (const sync of this.serverSync.values()) sync.settle('stopped');
    this.serverSync.clear();
    this.bulkClocksWanted = false;
    // Conflicts are transient — they snapshot the local doc at detection
    // time. If the user signs back in, fresh onSnapshot events will
    // re-detect any still-divergent docs: each one is still in its
    // collection's persisted `unsettled` set, and the next attach's query
    // floor is held below it (R9-39 / R9-106). Before that set existed this
    // promise was false as soon as any other doc of the collection had moved
    // the cursor past the conflict. The set also marks it as a conflict, so it
    // is re-detected even when the other device kept writing past the 30 s
    // window while it waited (R9-160).
    this.conflicts = [];
    this.conflictsWrittenHere.clear();
    // R9-663 — and what this session applied of the other device's (written
    // above; the next `start()` of the account loads it again).
    this.theirsApplied.clear();
    this.marksSeen.clear();
    this.marksPending.clear();
    // Quota hardening — drop the in-memory cursor cache so a later
    // start() (same uid signing back in, or a DIFFERENT uid on the same
    // device) always re-derives cursors from AsyncStorage (uid-scoped
    // keys) rather than risking a stale value leaking across accounts.
    // The unsettled sets go with them, for the same reason.
    this.cursors.clear();
    this.unsettled.clear();
    this.unsettledUnsaved.clear();
    this.unsettledKept.clear();
    this.applyFails.clear();
    this.applyFailsDirty.clear();
    this.applyFailsUnread.clear();
    this.queueDrops = 0;
    this.queueDropsOnDisk = 0;
    // R9-175 — the batches still queued are this session's and will end at
    // their first `isCurrent()`; the next session starts its own chains
    // instead of waiting behind them. That frees the engine's chains only
    // (R9-186): on RNFirebase a read that never comes back still holds the
    // one native executor (R9-177), and the next session's reads and writes
    // queue behind it until the process ends.
    this.snapshotTails.clear();
    this.updateState({
      isActive: false,
      conflicts: [],
      // R9-33 — the dropped-write notice is per-uid state, exactly like the
      // conflicts and the cursors cleared just above, and it has to go out
      // with its account for the same reason. It is NOT lost: it lives in
      // AsyncStorage under `droppedStorageKey(uid)` and `start()` reloads it,
      // so it comes back with its owner. Keeping it live here instead would
      // show Ana's notice inside Beto's session for as long as
      // `start('uid-beto')` takes to resolve its two AsyncStorage reads.
      droppedWrites: 0,
      // keep pendingWrites count — the queue is persisted, and if the
      // user signs back in we'll attempt to flush it again.
    });
  }

  /**
   * R9-711 — the provider that owns this engine unmounted. `stop()` closes the
   * listeners, the periodic flush and NetInfo, and `start()` does nothing
   * until `revive()`. The queue (see `mounted`): until a newer engine
   * mounted and read the disk, this one still writes it, and the next engine
   * reads it. After that it writes nothing. What was queued before is on disk
   * (each write was issued as the queue changed); a push of it the server
   * takes late is pushed again by the next engine, the same payload. A write
   * that reaches this engine after the newer one read the disk (a caller that
   * captured it before an await) goes to that one while it is mounted (see
   * `forwardWrites`); the limit is in `mounted`. `stop()` writes the own stamps and marks it holds
   * by the same rule: once the newer engine read the disk they are lost, as
   * this write would go over its queue.
   */
  dispose(): void {
    this.stop();
    this.disposed = true;
    // R9-790 — see `mountedEngines`.
    mountedEngines.delete(this);
  }

  /** R9-711 — the same provider mounted again (Fast Refresh, StrictMode):
   *  writes the queue and starts again. */
  revive(): void {
    this.disposed = false;
    // R9-761 — see `mounted`.
    this.mounted = true;
    this.noteQueueReader();
    mountedEngines.add(this);
  }

  /** R9-761 — see `mounted`. */
  private noteQueueReader(): void {
    if (
      this.mounted &&
      this.queueReadIssued &&
      this.createdAs > newestQueueReader
    ) {
      newestQueueReader = this.createdAs;
      newestQueueReaderEngine = this;
    }
  }

  /** R9-761 — the newer engine that writes the queue on disk now, or null
   *  when this one does (see `mounted`). */
  private queueWriter(): SyncEngine | null {
    return newestQueueReader > this.createdAs ? newestQueueReaderEngine : null;
  }

  /**
   * R9-761 — a write that reaches this engine once a newer one writes the
   * queue (see `mounted`) is that engine's, while that engine is mounted:
   * queued there, it goes to disk with its queue and up with its flush (a
   * caller that captured this engine before an await, its provider unmounted
   * or not). Not when this engine has a session of another account: the
   * write is that account's. Not to an engine whose provider unmounted: it
   * is stopped, and with no session it gives the write to the owner it read
   * at its last start, maybe another account by now. Returns whether this
   * engine keeps the write: then it stays in its memory, and goes up only
   * from there. Only when the write is asked: one deferred for the owner
   * (see `enqueue`) stays here, its order with the writes of the newer
   * engine unknown.
   */
  private forwardWrites(
    entries: ReadonlyArray<[string, string, SyncEntity<object>]>,
  ): boolean {
    const writer = this.forwardTarget();
    if (!writer) return true;
    writer.queueEntries(entries);
    return false;
  }

  /** R9-761 — the engine a write asked here goes to (`forwardWrites`), or
   *  null when this one keeps it. D11-F3 (S233) — a tombstone stamped here
   *  (`queueDelete`, `batchEntity`) is stamped over what that engine knows
   *  of the doc too: it is queued there. */
  private forwardTarget(): SyncEngine | null {
    const writer = this.queueWriter();
    return writer &&
      !writer.disposed &&
      (this.uid === null || this.uid === writer.uid)
      ? writer
      : null;
  }

  /** R9-782 — the newer engine that writes the queue, while it is mounted
   *  and has the session of `uid` (the rule of `forwardWrites`, with the
   *  session known). */
  private sameAccountWriter(uid: string | null): SyncEngine | null {
    const writer = this.queueWriter();
    return writer && !writer.disposed && uid !== null && writer.uid === uid
      ? writer
      : null;
  }

  /**
   * Queue an upsert. Called by every context's add/update function
   * after the local persistence succeeds.
   *
   * R9-38 — with no session (signed out, anonymous, or before `start()` in a
   * cold start), the entry goes to the account the local store belongs to,
   * and waits there like another account's (R9-22): it goes up when that
   * account starts again, as an edit made offline does. It used to be
   * dropped, and nothing took that edit up later: the bulk push runs once per
   * account, and running it again would push every row back over newer
   * copies (R9-126). No other account gets it: a new one takes the local
   * store through the bulk push, after the question (R9-23, R9-166). With no
   * owner (never signed in here) nothing is queued: the first sign-in pushes
   * every row. R9-664 — with an owner that cannot be known it is held, for
   * the answer of the next sign-in (see `loadStoreOwner`).
   *
   * R9-45 — the write CLEARS the tombstone explicitly (`deleted: false`).
   * Adapters whose doc id is a reusable natural key (highlights use the
   * `verseId`, memoryCards the `verseKey`) can legitimately see the same id
   * deleted and then re-created. `queueDelete` sets `deleted: true`, and
   * because `pushOne` writes with `{merge: true}`, a later write that simply
   * omitted the flag left the doc carrying the NEW data and the OLD
   * tombstone — every other device kept reading it as deleted, forever, and
   * a re-highlight of the same verse never arrived. Nothing in the app ever
   * wrote `deleted: false`; this is the one place that can.
   */
  queueWrite(collection: string, id: string, data: object): void {
    if (this.isSuppressed(collection, id)) return;
    this.enqueue(collection, id, writeEntity(data));
  }

  /**
   * R9-29 — `queueWrite` for many docs at once (the backup import): the same
   * entries, in the same order, for the same account as that many calls. Only
   * the queue goes to disk once and the flush is asked once, at the end. Each
   * `persistQueue` serializes the WHOLE queue, so one per doc wrote O(N²)
   * bytes on the JS thread: 7 000 docs were ~5 GB of JSON and ~10 s blocked on
   * a desktop, before a single push. Each doc is still its own push (one
   * billed write each): a Firestore batch is billed per doc all the same, and
   * the flush's per-entry retry and identity rules (R9-11, R9-34) stay as
   * they are.
   *
   * R9-51 — an entry with `deleted: true` is a `queueDelete` (`data` is the
   * last known copy), so the notes' fold goes up as ONE batch: the verse's
   * row and the deletes of the old ids it replaced.
   */
  queueWrites(
    writes: ReadonlyArray<{
      collection: string;
      id: string;
      data: object;
      deleted?: boolean;
    }>,
  ): void {
    const entries: Array<[string, string, SyncEntity<object>]> = [];
    for (const w of writes) {
      if (this.isSuppressed(w.collection, w.id)) continue;
      entries.push([w.collection, w.id, this.batchEntity(w)]);
    }
    if (entries.length === 0) return;
    this.queueEntries(entries);
  }

  /**
   * R9-940 (S233) — what one entry of a batch (`queueWrites`,
   * `queueRestored`) queues. A `deleted` entry is a delete made now (the old
   * ids a fold of the notes replaced), and its tombstone is stamped as
   * `queueDelete` stamps one: over the newest clock known of the copy it
   * removes (`data`, the clock the caller read of the row, and what the
   * engine holds of the doc). Stamped with `Date.now()` alone, it was older
   * than a copy whose clock ran ahead: the other device ignored it, and with
   * LWW in the rules the server denied it and the old doc came back.
   *
   * A copy that travels with its clock (every other entry: the restore, the
   * bulk push) keeps it (`writeEntity`): the engine never re-stamps one. The
   * bulk push has to lose to a newer copy of the cloud (R9-126); a restore
   * for an account comes stamped already, past what this phone knows of the
   * doc (`BackupService`, R9-949), and its tombstones carry that floor in
   * `data`.
   */
  private batchEntity(w: {
    collection: string;
    id: string;
    data: object;
    deleted?: boolean;
  }): SyncEntity<object> {
    if (!w.deleted) return writeEntity(w.data);
    // D11-F3 (S233) — and over what the engine it goes to knows (see
    // `queueDelete`).
    return tombstoneEntity(
      w.data,
      nextUpdatedAt(
        Math.max(
          this.newestClockOf(w.collection, w.id, w.data),
          this.forwardTarget()?.newestClockOf(w.collection, w.id, w.data) ?? 0,
        ),
      ),
    );
  }

  /** R9-761 — the rest of `queueWrites`, where a write forwarded from an
   *  older engine joins too (see `forwardWrites`). */
  private queueEntries(
    entries: ReadonlyArray<[string, string, SyncEntity<object>]>,
  ): void {
    if (!this.forwardWrites(entries)) return;
    const uid = this.uid;
    const queuedAt = Date.now();
    if (uid && this.ownerWaiting === 0) {
      void this.queueAllFor(uid, entries, queuedAt);
      return;
    }
    // R9-38 — as `enqueue`: one turn of the owner chain for the whole batch,
    // behind the writes already waiting for the owner.
    // R9-863 — and, as there (R9-854), the clock of the copy each entry
    // replaces, read now by the rule of `queueFor`, for a batch that joins
    // after a `stop()`.
    const session = this.flushSession;
    const marksThen = entries.map(([collection, id]) =>
      uid ? this.theirsApplied.get(suppressKey(collection, id)) : undefined,
    );
    const overNow = entries.map(([collection, id], i) => {
      const mark = marksThen[i];
      return mark !== undefined &&
        this.marksSeen.get(suppressKey(collection, id)) === mark
        ? mark
        : undefined;
    });
    // R9-879 — see `waitingWrites`.
    const waiting = uid
      ? entries.map(([collection, id, data]) =>
          this.noteWaiting(uid, session, collection, id, data),
        )
      : [];
    const unwait = (): void => {
      for (const w of waiting) this.waitingWrites.delete(w);
    };
    this.ownerWaiting += 1;
    this.ownerChain = this.ownerChain
      .then(async () => {
        const owner = uid ?? (await this.loadStoreOwner());
        unwait();
        if (!owner) return;
        if (this.flushSession !== session) {
          void this.queueAllFor(owner, entries, queuedAt, overNow);
          return;
        }
        // R9-864 — see `lostWhileWaiting`.
        const kept = uid
          ? entries.filter(([collection, id, data], i) => {
              if (!this.lostWhileWaiting(collection, id, data, marksThen[i])) {
                return true;
              }
              this.intents.noteQueued(uid, collection, id);
              return false;
            })
          : entries;
        if (kept.length > 0) void this.queueAllFor(owner, kept, queuedAt);
      })
      .catch(err => {
        logger.warn('SyncEngine: writes with no session were not queued', {
          component: 'SyncEngine',
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        unwait();
        this.ownerWaiting -= 1;
      });
  }

  /** Resolves to whether that write of the queue reached the disk (R9-668).
   *  R9-863 — `overThen`: each entry's, in order (see `queueEntries`). */
  private queueAllFor(
    uid: string,
    entries: ReadonlyArray<[string, string, SyncEntity<object>]>,
    queuedAt: number,
    overThen?: ReadonlyArray<number | undefined>,
  ): Promise<boolean> {
    this.batching += 1;
    let persisted: Promise<boolean>;
    try {
      entries.forEach(([collection, id, data], i) => {
        this.queueFor(
          uid,
          collection,
          id,
          data,
          queuedAt,
          undefined,
          overThen?.[i],
        );
      });
    } finally {
      // Whatever got in goes to disk, even if one entry threw.
      this.batching -= 1;
      this.updateState({pendingWrites: this.pendingForActiveUid()});
      persisted = this.persistQueue();
      if (uid === this.uid) void this.flush();
    }
    return persisted;
  }

  /**
   * R9-668 — `queueWrites` for the backup import, which stamps what it
   * restores with the clock of the restore (R9-126, option B) and so has to
   * know, BEFORE it commits those rows, that each one has its entry in the
   * queue on disk. Queued after the commit, a row whose entry never got there
   * (the process ended in between, the queue threw, the account changed
   * meanwhile) stayed local with the clock of now: it never went up, and LWW
   * ignored every earlier edit of the other device for good.
   *
   * Resolves once the batch is in the queue ON DISK, for `account` (what
   * `queueAccount()` answered when the clocks were given: the session's, the
   * owner's with no session, or `HELD_WRITES_ACCOUNT`). Rejects, with the
   * queue as it was, when the queue is not that account's any more or the
   * write did not reach the disk: the import then writes nothing. One turn of
   * the owner chain (see `enqueue`), so the account is asked in the same turn
   * the batch joins, behind every write already waiting.
   *
   * Nothing is pushed until `release()`: the import still has to commit, and
   * to write the memory deck (AsyncStorage, after the commit). If either
   * fails, `withdraw()` takes the entries back before any went up, and each
   * slot returns to the write it had replaced (an edit or a delete made
   * offline, still waiting). A push already in flight when the batch joins is
   * not held, and nothing here waits for it (it may never come back, R9-104,
   * and the import's transaction is open): when it was the push of an entry
   * the batch replaced, `withdraw()` goes by how it ended. Taken by the
   * server, the slot is left empty; rejected, the entry goes back with that
   * attempt counted; not back yet, the entry goes back as it was, and its
   * push finds it there. A process that ends before the commit leaves the
   * entries on disk with the rows not written: they go up on the next start,
   * and come down to this device like any newer copy.
   */
  async queueRestored(
    account: string,
    writes: ReadonlyArray<{
      collection: string;
      id: string;
      data: object;
      deleted?: boolean;
    }>,
  ): Promise<QueuedRestore> {
    const entries: Array<[string, string, SyncEntity<object>]> = [];
    for (const w of writes) {
      if (this.isSuppressed(w.collection, w.id)) continue;
      entries.push([w.collection, w.id, this.batchEntity(w)]);
    }
    const queuedAt = Date.now();
    const taken: Array<{
      mine: PendingWrite;
      replaced?: PendingWrite;
      mark?: {session: number; theirs: number; seen?: number};
    }> = [];
    let holding = false;
    const release = (): void => {
      if (!holding) return;
      holding = false;
      this.pushesHeld -= 1;
      if (this.pushesHeld === 0) void this.flush();
    };
    const withdraw = async (collection?: string): Promise<void> => {
      let changed = false;
      for (const {mine, replaced, mark} of taken) {
        if (collection !== undefined && mine.collection !== collection) {
          continue;
        }
        // The restore's entry by its payload, not by its object: a push of
        // the replaced entry that was in flight and failed counted its
        // attempt on whatever held the slot, in a new object (R9-34). Looked
        // up by object, the restore's entry was not found after that: it
        // stayed queued and went up, with the restore failed, and the edit
        // it had replaced was gone. A later write of the doc brings its own
        // payload, and stays.
        const i = this.queue.findIndex(
          q =>
            q.uid === mine.uid &&
            q.collection === mine.collection &&
            q.id === mine.id &&
            q.data === mine.data,
        );
        if (i < 0) continue;
        const live = this.queue[i];
        if (!replaced || this.landed.has(replaced)) {
          // Nothing waited there; or what did went up meanwhile (its push
          // was in flight): put back, it went up again (see `landed`).
          this.queue.splice(i, 1);
          // R9-861 — the restore's entry dropped the doc's mark (`queueFor`),
          // and the restore's row was never written. The mark goes back,
          // with the entry's withdrawal to disk, while the account that had
          // it is the session's (its marks read) and only if nothing marked
          // the doc since. Left out, the next write of the other device
          // within 30 s showed its previous copy as «mine», and the next
          // edit here went without its `over` (R9-810).
          // R9-883 — in a later session of the same account too (a `stop()`
          // and a `start()` in between, maybe another account's session
          // between them): its marks on disk lacked this one only because
          // the restore's entry dropped it, so it goes back as if read from
          // there (`loadMarks`), not as seen: `marksSeen` is the session's,
          // and the local copy may be another one by now (that account's).
          // Left out, the false conflict of R9-861 came back after the
          // restart. With no session (or another account's) it does not go
          // back, as before.
          if (
            !replaced &&
            mark &&
            mine.uid === this.uid &&
            this.marksUid === this.uid
          ) {
            const key = suppressKey(mine.collection, mine.id);
            if (!this.theirsApplied.has(key)) {
              this.theirsApplied.set(key, mark.theirs);
              if (
                mark.seen !== undefined &&
                mark.session === this.flushSession
              ) {
                this.marksSeen.set(key, mark.seen);
              }
              this.marksDirty = true;
            }
          }
        } else if (live.attempts === 0) {
          // The same object: a push of it still in flight finds it.
          this.queue[i] = replaced;
        } else {
          // That failed push was this entry's: its attempt and its backoff
          // go back with it (the restore's entry joined with none).
          this.queue[i] = {
            ...replaced,
            attempts: replaced.attempts + live.attempts,
            lastAttemptAt: live.lastAttemptAt,
          };
        }
        changed = true;
      }
      if (!changed) return;
      this.updateState({pendingWrites: this.pendingForActiveUid()});
      await this.persistQueue();
    };
    const slot = (collection: string, id: string) =>
      this.queue.find(
        q => q.uid === account && q.collection === collection && q.id === id,
      );
    let persisted: Promise<boolean> = Promise.resolve(true);
    this.ownerWaiting += 1;
    const turn = this.ownerChain.then(async () => {
      // The queue on disk first, as `start()` reads it (with no session
      // started in this process nobody did yet; R9-212): until it is read
      // `persistQueue` writes nothing, and the entry of a doc that waits
      // there could not be put back.
      await this.hydrateQueue();
      if (this.queueUnread) await this.rereadQueue();
      const owner = this.uid ?? (await this.loadStoreOwner());
      if (owner !== account) {
        throw new Error(
          'SyncEngine: the account of the queue changed during the restore',
        );
      }
      if (entries.length === 0) return;
      const before = entries.map(([collection, id]) => slot(collection, id));
      // R9-861 — the marks the entries are about to drop (see `withdraw`).
      const session = this.flushSession;
      const marks = entries.map(([collection, id]) => {
        if (account !== this.uid) return undefined;
        const key = suppressKey(collection, id);
        const theirs = this.theirsApplied.get(key);
        return theirs === undefined
          ? undefined
          : {session, theirs, seen: this.marksSeen.get(key)};
      });
      this.pushesHeld += 1;
      holding = true;
      try {
        persisted = this.queueAllFor(account, entries, queuedAt);
      } finally {
        entries.forEach(([collection, id], i) => {
          const mine = slot(collection, id);
          if (mine && mine !== before[i]) {
            taken.push({mine, replaced: before[i], mark: marks[i]});
          }
        });
      }
    });
    this.ownerChain = turn
      .catch(() => undefined)
      .finally(() => {
        this.ownerWaiting -= 1;
      });
    try {
      await turn;
      if (!(await persisted)) {
        throw new Error(
          'SyncEngine: the restore did not reach the queue on disk',
        );
      }
    } catch (err) {
      await withdraw();
      release();
      throw err;
    }
    return {withdraw, release};
  }

  /**
   * Queue a delete. Pushes a tombstone (`deleted: true`) to Firestore
   * so other devices can see the delete on their next pull.
   */
  queueDelete(collection: string, id: string, lastKnownData?: object): void {
    if (this.isSuppressed(collection, id)) return;
    // R9-126 (S230) — a delete the user makes NOW comes after the copy it
    // removes, and its clock has to say so (`nextUpdatedAt`): this device's,
    // unless the newest clock known of the doc is not behind it (the other
    // device's clock runs ahead). Stamped with `Date.now()` alone, the
    // tombstone was older than that copy: the other device ignored it, and
    // with LWW in the rules the server denies it, the copy comes back as
    // the explanation (`settleDenied`), and the doc the user deleted is
    // there again, here and everywhere.
    // R9-938 (S233) — and never under the row its announcement read
    // (`WriteIntent.seen`): the user deleted that copy. `newestClockOf`
    // leaves out the intention's clock once a copy was applied on it
    // (`copied`), which an intention of a process that ended (nobody
    // queues its write) gets for a copy applied BEFORE this announcement:
    // then the tombstone took the clock of now, under that copy.
    // D11-F3 (S233) — and over what the engine it goes to knows
    // (`forwardTarget`, as `resolveConflict` does with R9-782): with two
    // trees mounted, my edit went up from the newer engine (its marks), and
    // the announcement was forwarded there (`noteIntent`), so this engine
    // knew none of it and the tombstone went there under my edit.
    const writer = this.forwardTarget();
    const stamp = nextUpdatedAt(
      Math.max(
        this.deleteClockOf(collection, id, lastKnownData),
        writer?.deleteClockOf(collection, id, lastKnownData) ?? 0,
      ),
    );
    // R9-936 (S233) — a tombstone of this device's ahead of its clock is
    // kept apart too (see `tombstonesAhead`): its echo does not reach the
    // apply, a copy of the other device retires its acked clock
    // (`retireOwn`), and the doc in conflict forgets its own stamps.
    this.noteTombstoneAhead(collection, id, {updatedAt: stamp});
    if (this.uid !== null || writer !== null) {
      this.enqueue(collection, id, tombstoneEntity(lastKnownData, stamp));
      return;
    }
    // R9-951 (S234) — the hand-over the other way round: no session here,
    // and this engine keeps the write (no newer engine to forward it to).
    // The tombstone goes to the owner of the store, and what is known of the
    // doc may be in an OLDER engine still mounted with that account's
    // session (R9-761, R9-781: the old tree's, which read the announcement
    // and applied the copy the user deleted). The owner is known only once
    // read (`enqueue`): the stamp is raised there, over what the engines of
    // that account know (`ownerEngines`, `deleteClockOf`: the row their
    // announcement read too). Stamped with «now», the tombstone was older
    // than the copy: dropped from the queue when that copy was delivered
    // again at the start, and the doc the user deleted came back with no
    // notice. Never an engine of another account. The stamp of the call is
    // kept unless one of those clocks is not behind it (what this engine
    // knows of that account is in it already: an announcement or a write
    // through this engine read the owner before).
    this.enqueue(
      collection,
      id,
      tombstoneEntity(lastKnownData, stamp),
      undefined,
      owner => {
        const known = Math.max(
          0,
          ...this.ownerEngines(owner).map(e =>
            e.deleteClockOf(collection, id, lastKnownData),
          ),
        );
        const raised = nextUpdatedAt(known, stamp);
        return raised === stamp ? null : tombstoneEntity(lastKnownData, raised);
      },
    );
  }

  /**
   * R9-951 (S234) — for a write with no session here, the other engines
   * mounted now with the session of `owner`, the account the store belongs
   * to (see `newestKnownClock`, `queueDelete`). None for an owner not known
   * or held (`HELD_WRITES_ACCOUNT`): an engine of another account is never
   * asked (its clocks are that account's docs).
   */
  private ownerEngines(owner: string | null | undefined): SyncEngine[] {
    if (typeof owner !== 'string' || owner === HELD_WRITES_ACCOUNT) return [];
    const engines: SyncEngine[] = [];
    for (const other of mountedEngines) {
      if (other !== this && !other.disposed && other.uid === owner) {
        engines.push(other);
      }
    }
    return engines;
  }

  /** R9-938 (S233) — the clock a delete made now is stamped over (see
   *  `queueDelete`): `newestClockOf`, and the row its announcement read. */
  private deleteClockOf(
    collection: string,
    id: string,
    lastKnownData?: object,
  ): number {
    const uid = this.uid ?? this.storeOwner ?? null;
    const seen =
      uid !== null ? this.intents.get(uid, collection, id)?.seen : undefined;
    return Math.max(
      this.newestClockOf(collection, id, lastKnownData),
      seen ?? 0,
    );
  }

  /**
   * R9-126 (S230) — the newest clock this engine knows of the doc, for the
   * stamp of something the user does to it now (`queueDelete`,
   * `resolveConflict`); 0 when it knows none.
   *
   * Not `lastKnownData` alone: what a caller passes is the copy its screen
   * held, which can be older than the row (a copy of the cloud applied with
   * the screen open) or missing. So also everything the engine holds of the
   * doc: the clock of the row when the write was announced (`intend`, read
   * from the local store right before every delete), the copy of the other
   * device applied here (`theirsApplied`), what waits in the queue or for
   * the owner (with `over` and `own`), what the server took last
   * (`recentAcked`, `ownStamps`), and both sides of its conflict, if one
   * waits: the delete lands over «theirs» whichever clock runs ahead, as it
   * did with this device's ahead, and the conflict stays for the user.
   *
   * But not, from the intention or the mark, a copy of the cloud applied on
   * the row AFTER the write was announced (`WriteIntent.copied`, R9-880): the
   * user did not act on that one. Its clock is in the intention (`rebase`)
   * and in the doc's mark by then, and stamped over it the write always won;
   * whether it lost to that copy is for the row to say (R9-896, R9-911), by
   * the clock it had before. `lastKnownData` is not held to this: a caller
   * that reads the row after its turn (`HighlightService.clearHighlight`)
   * passes that copy, and its delete is stamped over it (revB, S9-a).
   */
  private newestClockOf(
    collection: string,
    id: string,
    lastKnownData?: object,
  ): number {
    const key = suppressKey(collection, id);
    const clocks = [updatedAtOf(lastKnownData ?? {})];
    // With no session, the account the write will be queued for, if it is
    // known by now (see `loadStoreOwner`).
    const uid = this.uid ?? this.storeOwner ?? null;
    const intent =
      uid !== null ? this.intents.get(uid, collection, id) : undefined;
    const copied = intent?.live === true && intent.copied === true;
    if (uid !== null) {
      if (!copied && typeof intent?.before === 'number') {
        clocks.push(intent.before);
      }
      const queued = this.queue.find(
        q => q.uid === uid && q.collection === collection && q.id === id,
      );
      if (queued) {
        clocks.push(
          updatedAtOf(queued.data),
          overOf(queued) ?? 0,
          ...ownOf(queued),
        );
      }
      for (const w of this.waitingWrites) {
        if (w.uid === uid && w.collection === collection && w.id === id) {
          clocks.push(updatedAtOf(w.data));
        }
      }
      clocks.push(...(this.recentAcked.get(`${uid}\u0000${key}`) ?? []));
    }
    // The session's own (cleared, or another account's, with no session).
    if (this.uid !== null) {
      if (!copied) clocks.push(this.theirsApplied.get(key) ?? 0);
      if (this.ownStampsUid.get(collection) === this.uid) {
        clocks.push(...(this.ownStamps.get(collection)?.get(id) ?? []));
      }
      const conflict = this.conflicts.find(
        c => c.collection === collection && c.docId === id,
      );
      if (conflict) {
        clocks.push(
          updatedAtOf(conflict.localVersion),
          updatedAtOf(conflict.remoteVersion),
        );
      }
    }
    return Math.max(...clocks);
  }

  /**
   * R9-936, R9-943 (S233) — the newest clock this engine knows of the doc
   * (`newestClockOf`), for the services that stamp an edit the user makes
   * here and now: they read the row, and the row does not hold all of it.
   * Re-creating a doc of natural key (the verse's highlight, `vnote:`, the
   * memory card) finds no row, and the tombstone it lands on can be ahead of
   * this device's clock (this device's, acked or queued, or the other
   * device's, applied here); an edit made while the doc's conflict waits
   * finds «mine» in the row, and «theirs» can be ahead. Stamped over the row
   * alone, the edit was older than that copy: the other device ignored it,
   * and with LWW in the rules the server denied it.
   *
   * And a tombstone delivered or made here with its clock ahead
   * (`tombstonesAhead`), which `newestClockOf` does not hold.
   * Also the newer engine that writes the queue, with this session (R9-782,
   * as `resolveConflict`): an edit made through this one goes to its queue.
   * With no session, what this engine holds does not count: the stamp of
   * before, over the row (no conflict waits and no copy of the other device
   * is applied without one). R9-951 (S234) — but what the other engines
   * mounted with the session of the store's owner know does
   * (`ownerEngines`): in a hand-over (R9-781) the new tree's engine is the
   * instance before its start, and the old tree's holds the doc's copies,
   * its conflict and its tombstones ahead; the edit made here is queued for
   * that account. Only once this engine knows the owner (any write or
   * announcement through it reads it, `loadStoreOwner`); 0 until then.
   *
   * NOT for the stamp of a copy that travels with its clock (the bulk push,
   * a write parked for another account): `queueWrite` and the rest never
   * ask it; the caller passes the clock it stamped. A restore for an account
   * reads it as a floor, to stamp each restored doc past it (R9-949).
   */
  newestKnownClock(collection: string, id: string): number {
    if (this.uid === null) {
      let known = 0;
      for (const other of this.ownerEngines(this.storeOwner)) {
        known = Math.max(
          known,
          other.newestClockOf(collection, id),
          other.tombstoneAheadOf(collection, id),
        );
      }
      return known;
    }
    const shared = this.sameAccountWriter(this.uid);
    let ahead = this.tombstoneAheadOf(collection, id);
    // The tombstones ahead an engine of this account still mounted was
    // delivered (a hand-over: this one's listener has not delivered them
    // yet). See `tombstonesAhead`.
    for (const other of mountedEngines) {
      if (other !== this && !other.disposed && other.uid === this.uid) {
        ahead = Math.max(ahead, other.tombstoneAheadOf(collection, id));
      }
    }
    return Math.max(
      this.newestClockOf(collection, id),
      ahead,
      shared?.newestClockOf(collection, id) ?? 0,
    );
  }

  /** R9-936 (S233) — see `tombstonesAhead`. */
  private noteTombstoneAhead(
    collection: string,
    id: string,
    data: Record<string, unknown>,
  ): void {
    if (this.uid === null) return;
    const clock = updatedAtOf(data);
    if (!Number.isFinite(clock) || clock <= Date.now()) return;
    const key = `${this.uid}\u0000${suppressKey(collection, id)}`;
    if (clock > (this.tombstonesAhead.get(key) ?? 0)) {
      this.tombstonesAhead.set(key, clock);
    }
  }

  /** R9-936 (S233) — the clock of the doc's tombstone ahead, for the
   *  session's account; 0 when none, or once the real time passed it. */
  private tombstoneAheadOf(collection: string, id: string): number {
    if (this.uid === null) return 0;
    const key = `${this.uid}\u0000${suppressKey(collection, id)}`;
    const clock = this.tombstonesAhead.get(key);
    if (clock === undefined) return 0;
    if (clock <= Date.now()) {
      this.tombstonesAhead.delete(key);
      return 0;
    }
    return clock;
  }

  /**
   * R9-38 — queue `data` for the session's account or, with no session, for
   * the owner of the local store (see `queueWrite`). The owner is read once
   * per process, unless a `start()` tells it; while a write waits for that
   * read, the later ones wait behind it, the session's too, so they join the
   * queue in the order they were made. Joined first, a newer edit of the same
   * doc in the session could go up and leave the queue before the older one
   * joined it, and that one went up over it.
   * R9-839 — `madeOver`: see `queueFor`.
   * R9-853 — for a write that waits here too: `settleIntents` holds its
   * listener until that entry joined, up to the start-read deadline. Left
   * out (it joined after the listener then, and the copy it was made on top
   * of, delivered again, was decided without it), the entry that now joins
   * first had no `over`.
   * R9-951 (S234) — `restamp`: for a write with no session, called once its
   * owner is known, with that owner; what it returns is queued instead of
   * `data` (null: `data` as it is). See `queueDelete`.
   */
  private enqueue(
    collection: string,
    id: string,
    data: SyncEntity<object>,
    madeOver?: number,
    restamp?: (owner: string) => SyncEntity<object> | null,
  ) {
    // R9-761 — see `forwardWrites`.
    if (!this.forwardWrites([[collection, id, data]])) return;
    const uid = this.uid;
    const queuedAt = Date.now();
    if (uid && this.ownerWaiting === 0) {
      // R9-911 — the rule of R9-896 (see `row` below) on this path too.
      const intent = this.intents.get(uid, collection, id);
      if (
        intent?.live &&
        intent.copied &&
        typeof intent.before === 'number' &&
        intent.before > updatedAtOf(data)
      ) {
        this.queueChecked(
          uid,
          collection,
          id,
          data,
          queuedAt,
          intent.before,
          madeOver,
        );
        return;
      }
      this.queueFor(uid, collection, id, data, queuedAt, madeOver);
      return;
    }
    // R9-854 — the clock of the copy this write replaces, by the rule of
    // `queueFor`, read now: the session it is made in knows it, and that one
    // may be over when the entry joins the queue (a `stop()` while it
    // waited: the entry is not the session's then, or the marks in memory
    // are another start's). It joined with no `over`, and the copy,
    // delivered again when the account came back, was a conflict with the
    // edit, or went over it with the other device's clock ahead. With the
    // session still on, `queueFor` decides, as before.
    const session = this.flushSession;
    const key = suppressKey(collection, id);
    const mark = uid ? this.theirsApplied.get(key) : undefined;
    const overNow =
      mark !== undefined &&
      (this.marksSeen.get(key) === mark || madeOver === mark)
        ? mark
        : undefined;
    // R9-879 — see `waitingWrites`.
    const waiting = uid
      ? this.noteWaiting(uid, session, collection, id, data)
      : undefined;
    // R9-880 — the clock of the copy this entry queues goes on its intention
    // now (`rescued`, `null` for a delete), taken for the row its caller
    // wrote, as for an entry `settleIntents` rebuilds: until the entry is in
    // the queue on disk, the intention is all there is of it, and a start of
    // another account meanwhile dropped one with no `rescued` (one that
    // joins a sealed one keeps that seal, but an edit not a delete's `null`,
    // see `IntentLog.add`): a process that
    // ended then lost the edit. Kept by that start (`keepFor`), the next
    // start of this account sends the row only if it is still that one: a
    // copy of the other account on it does not go up. Only for the write its
    // intention announced (`live`, `pending`), and not once a copy of the
    // cloud was applied since (`copied`): the row may be that copy then (a
    // delete written before it came), and the tombstone went up over it.
    const intent = uid ? this.intents.get(uid, collection, id) : undefined;
    if (intent?.live && intent.pending > 0 && !intent.copied) {
      void this.intents.rescue(
        intent,
        data.deleted === true ? null : updatedAtOf(data),
      );
    }
    // R9-896 — a copy of the cloud newer than this write was applied on the
    // row after its `intend` (`copied`; `before` is that copy's clock): the
    // write lost to it by LWW. Queued before the copy came, it left the queue
    // (`dropQueuedOlderThan`); joined after its wait, it went up over the
    // copy this phone shows. Unless its caller wrote the row after the copy:
    // the row, read now, says which. Not awaited: one not back by this
    // write's turn counts as not beaten, as before (it holds no write).
    const row = {beaten: false};
    if (
      intent?.live &&
      intent.copied &&
      typeof intent.before === 'number' &&
      intent.before > updatedAtOf(data)
    ) {
      void this.rowHasClock(collection, id, intent.before).then(b => {
        row.beaten = b;
      });
    }
    this.ownerWaiting += 1;
    this.ownerChain = this.ownerChain
      .then(async () => {
        const owner = uid ?? (await this.loadStoreOwner());
        if (waiting) this.waitingWrites.delete(waiting);
        // R9-864 — see `lostWhileWaiting`. R9-896 — see `row`.
        if (
          uid &&
          this.flushSession === session &&
          (row.beaten ||
            this.lostWhileWaiting(collection, id, data, mark, madeOver))
        ) {
          this.intents.noteQueued(uid, collection, id);
          return;
        }
        if (owner) {
          this.queueFor(
            owner,
            collection,
            id,
            (uid === null ? restamp?.(owner) : null) ?? data,
            queuedAt,
            madeOver,
            this.flushSession !== session ? overNow : undefined,
          );
        }
      })
      .catch(err => {
        logger.warn('SyncEngine: a write with no session was not queued', {
          component: 'SyncEngine',
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (waiting) this.waitingWrites.delete(waiting);
        this.ownerWaiting -= 1;
      });
  }

  /** R9-896 — the row of the doc carries `clock` (one that cannot be read:
   *  no). */
  private async rowHasClock(
    collection: string,
    id: string,
    clock: number,
  ): Promise<boolean> {
    try {
      const local = await this.adapters.get(collection)?.getLocal(id);
      return !!local && updatedAtOf(local) === clock;
    } catch {
      return false;
    }
  }

  /**
   * R9-911 — a write of the session that does not wait for the owner, made
   * before a copy of the cloud newer than itself that was applied on its row
   * (`copied`, `copy`): it joins the queue as any, and the row is read. Still
   * that copy, the write lost by LWW, as R9-896 says: if it has not gone up
   * yet, it leaves the queue (as `dropQueuedOlderThan` takes one queued
   * before the copy), the copy's mark comes back (dropped by `queueFor`),
   * and its intention stays settled. Pushed, it went up over the copy this
   * phone shows. Nothing waits for the read: one not back before the push
   * (online, the flush pushes at once) leaves the write as before. Only for
   * a doc with no entry of its own yet and the queue read: the entry is
   * this write alone.
   */
  private queueChecked(
    uid: string,
    collection: string,
    id: string,
    data: SyncEntity<object>,
    queuedAt: number,
    copy: number,
    madeOver?: number,
  ): void {
    const same = (q: PendingWrite) =>
      q.uid === uid && q.collection === collection && q.id === id;
    if (!this.queueHydrated || this.queueUnread || this.queue.some(same)) {
      this.queueFor(uid, collection, id, data, queuedAt, madeOver);
      return;
    }
    const key = suppressKey(collection, id);
    const mark = this.theirsApplied.get(key);
    const seen = this.marksSeen.get(key);
    const session = this.flushSession;
    const read = this.rowHasClock(collection, id, copy);
    this.queueFor(uid, collection, id, data, queuedAt, madeOver);
    const entry = this.queue.find(same);
    if (!entry) return;
    void read.then(beaten => {
      const at = this.queue.indexOf(entry);
      if (
        !beaten ||
        at < 0 ||
        this.pushing === entry ||
        this.landed.has(entry) ||
        this.uid !== uid ||
        this.flushSession !== session ||
        this.queueUnread
      ) {
        return;
      }
      this.queue.splice(at, 1);
      if (mark !== undefined && !this.theirsApplied.has(key)) {
        this.theirsApplied.set(key, mark);
        this.marksDirty = true;
        if (seen !== undefined && !this.marksSeen.has(key)) {
          this.marksSeen.set(key, seen);
        }
      }
      this.updateState({pendingWrites: this.pendingForActiveUid()});
      void this.persistQueue();
    });
  }

  /** R9-879 — see `waitingWrites`. */
  private noteWaiting(
    uid: string,
    session: number,
    collection: string,
    id: string,
    data: SyncEntity<object>,
  ): WaitingWrite {
    const w: WaitingWrite = {uid, session, collection, id, data};
    this.waitingWrites.add(w);
    return w;
  }

  /** R9-879 — the writes of the session's account to the doc that
   *  wait for the owner, in the session they were made in. */
  private waitingFor(collection: string, id: string): WaitingWrite[] {
    return [...this.waitingWrites].filter(
      w =>
        w.uid === this.uid &&
        w.session === this.flushSession &&
        w.collection === collection &&
        w.id === id,
    );
  }

  /**
   * R9-864 — a write of the session that waited for the owner (`enqueue`,
   * `queueEntries`) lost while it waited: a copy of the other device newer
   * than the write was applied over its row by LWW. The doc's mark names
   * that copy now, not the one the write was made over (`markThen`, or
   * `madeOver`), and the session applied it or saw it in the local store
   * (`marksSeen`). Queued, the write would have left the queue then
   * (`dropQueuedOlderThan`, R9-126 option C). Joined after, it went up over
   * that copy, and `queueFor` dropped the copy's mark: this phone in the
   * copy, the cloud in the edit, in silence. So it does not join. Only in
   * the session it was made in: after a `stop()` the marks are another
   * session's (R9-854).
   * Its intention (R9-205) is settled by the caller as if it had joined (the
   * queued write would have, before LWW dropped it): left waiting for an
   * entry, it stayed on disk, and the next start queued the row again (a
   * later edit of the doc went up twice).
   */
  private lostWhileWaiting(
    collection: string,
    id: string,
    data: SyncEntity<object>,
    markThen: number | undefined,
    madeOver?: number,
  ): boolean {
    const key = suppressKey(collection, id);
    const mark = this.theirsApplied.get(key);
    return (
      mark !== undefined &&
      mark !== markThen &&
      mark !== madeOver &&
      this.marksSeen.get(key) === mark &&
      mark > updatedAtOf(data)
    );
  }

  private queueFor(
    uid: string,
    collection: string,
    id: string,
    data: SyncEntity<object>,
    queuedAt: number,
    madeOver?: number,
    overThen?: number,
  ): void {
    if (uid === this.uid) this.noteOwnWrite(collection, id);
    // R9-663 — the local copy is this device's from here on. On disk with the
    // entry, in the write of the queue below.
    // R9-810 — and the clock of the copy this write replaces goes with the
    // entry (see `PendingWrite.over`): the mark was all that knew it. The
    // session's account only: the marks in memory are its own. And only a
    // mark whose copy this session applied or saw in the local store (see
    // `marksSeen`): any other may not be the copy the user edited.
    // R9-839 — or one the row carried when the write was announced
    // (`madeOver`: the `before` of an intention that outlived its process,
    // see `settleIntents`). That process read the copy in the local store;
    // this one cannot see it there: the row is the edit now.
    // R9-854 — or the one read by this rule when the write was made, in a
    // session that ended while it waited for the owner (`overThen`, see
    // `enqueue`): the marks in memory now are not the ones it was made under.
    const mark =
      uid === this.uid
        ? this.theirsApplied.get(suppressKey(collection, id))
        : undefined;
    const over =
      overThen ??
      (mark !== undefined &&
      (this.marksSeen.get(suppressKey(collection, id)) === mark ||
        madeOver === mark)
        ? mark
        : undefined);
    // R9-846 — the session's account only, as the read above: an entry of
    // another account (a write that waited for the owner while the session
    // changed) is no edit of the copy these marks name. Dropped by it, the
    // next write of the other device within 30 s was a conflict of two
    // copies of that device.
    if (uid === this.uid) {
      this.marksSeen.delete(suppressKey(collection, id));
      if (this.theirsApplied.delete(suppressKey(collection, id))) {
        this.marksDirty = true;
      }
    }
    this.upsertQueueEntry({
      uid,
      collection,
      id,
      data,
      queuedAt,
      attempts: 0,
      ...(over !== undefined && over > 0 ? {over} : {}),
    });
    // R9-38 — written once the queue on disk is read (R9-254): with no
    // session yet, nothing else asks for that read.
    if (!this.queueHydrated) {
      void this.hydrateQueue().then(() => {
        // R9-271 — and read again if it failed, as `start()` does: with no
        // session nothing else asked before the next write, and a process
        // that ended first had this edit in memory only. A read again that
        // fails gives up nothing (R9-212): the next write's does (R9-705:
        // not while another read of the queue is on its way).
        if (this.queueUnread) void this.rereadQueue();
      });
    }
    // R9-29 — inside `queueWrites`, asked once at the end.
    if (uid === this.uid && this.batching === 0) void this.flush();
  }

  /**
   * R9-38 — the owner of the local store; null when there is none. R9-271 — a
   * failed read is tried once more, and a `start()` that told the owner
   * meanwhile answers for it. Not more: the writes behind wait for this one
   * (see `enqueue`), the session's too.
   *
   * R9-158 — no account either when the claim key (`STORE_CLAIM_KEY`) and the
   * marker name different accounts. One way there is a claim that never
   * reached the marker: the marker then names an older account, and what was
   * edited with no session waited for it and went up to its cloud. The other
   * is a claim key the disk refused while it took the marker, twice in every
   * claim of the process (`AuthContext.claimLocalStore` writes it again after
   * the marker): the marker is right then and is not believed either.
   *
   * R9-664 — unknown is not none. With the two keys apart, or unreadable
   * twice (that one is read again on the next write), the answer is
   * `HELD_WRITES_ACCOUNT`: the write is queued under it and waits. It was
   * `null`, the write was not queued, and nothing took it up when its owner
   * came back (an account that already made its first push here gets no bulk
   * push); a backup restored there kept the file's clocks, and the cloud's
   * older copy came back over it. Neither key says which one is stale, so no
   * account's `start()` takes what is held on its own: the next sign-in asks
   * (`AuthContext`, the unknown owner), and the answer decides (see
   * `adoptHeldWrites`).
   *
   * R9-740 (S198) — nor when the two keys agree on an account that is not
   * the last one that signed in here (`LAST_ACCOUNT_KEY`, the rule of
   * `AuthContext`, shared): the next account's claim and the removal of the
   * marker were refused, and the keys still name the account before. What
   * was edited with no session after that account left was queued for the
   * one before, and went up to it with «Solo iniciar sesión». Held now, as
   * with the keys apart; unreadable, too.
   */
  private async loadStoreOwner(): Promise<string | null> {
    if (this.storeOwner !== undefined) return this.storeOwner;
    let owner: string | null = null;
    for (let attempt = 1; ; attempt++) {
      try {
        const claimed = await AsyncStorage.getItem(STORE_CLAIM_KEY);
        const marker = await AsyncStorage.getItem(LOCAL_STORE_OWNER_KEY);
        owner =
          claimed !== null && claimed !== marker
            ? HELD_WRITES_ACCOUNT
            : storeOwnerAccount(marker);
        if (
          owner !== null &&
          owner !== HELD_WRITES_ACCOUNT &&
          !lastAccountBelievesOwner(
            owner,
            await AsyncStorage.getItem(LAST_ACCOUNT_KEY),
          )
        ) {
          owner = HELD_WRITES_ACCOUNT;
        }
        break;
      } catch (err) {
        if (this.storeOwner !== undefined) return this.storeOwner;
        if (attempt < 2) continue;
        logger.warn('SyncEngine: could not read the local store owner', {
          component: 'SyncEngine',
          error: err instanceof Error ? err.message : String(err),
        });
        return HELD_WRITES_ACCOUNT;
      }
    }
    // A `start()` while it was read told the owner already.
    if (this.storeOwner === undefined) this.storeOwner = owner;
    return this.storeOwner;
  }

  /**
   * R9-38 — the account that owned the local store was deleted
   * (`AuthContext.deleteAccount`): nothing edited from now on waits for it.
   */
  forgetStoreOwner(): void {
    this.storeOwner = null;
  }

  /**
   * S197 (carril SM) — an account deleted here (`AuthContext.deleteAccount`,
   * once the cloud copy and the Auth user are gone): nobody signs in as that
   * uid again, so its sync state in AsyncStorage would only sit there. Its
   * per-account keys go (the bulk push flag and retry list, the cursors, the
   * unsettled / conflicted / reread sets, the own stamps, the R9-663 marks,
   * the give-up counter, the R9-595 docs that fail to apply), and its
   * entries leave the queue (their rows stay
   * in the local store). Another account's keys and entries stay; the store's
   * owner has its own flow (R9-38). Never for the account in session. A queue
   * not read (or unreadable) keeps its entries: written now, it would drop
   * the other accounts' too. Never throws.
   */
  async forgetAccount(uid: string): Promise<void> {
    if (!uid || uid === this.uid) return;
    const before = this.queue.length;
    if (this.queueHydrated && !this.queueUnread) {
      this.queue = this.queue.filter(q => q.uid !== uid);
    }
    try {
      if (this.queue.length !== before) {
        this.updateState({pendingWrites: this.pendingForActiveUid()});
        await this.persistQueue();
      }
      const exact = new Set([
        `${BULK_PUSH_FLAG_PREFIX}${uid}`,
        `${BULK_PUSH_RETRY_PREFIX}${uid}`,
        marksStorageKey(uid),
        droppedStorageKey(uid),
      ]);
      const perCollection = [
        CURSOR_STORAGE_PREFIX,
        UNSETTLED_STORAGE_PREFIX,
        CONFLICTED_STORAGE_PREFIX,
        REREAD_STORAGE_PREFIX,
        OWN_STORAGE_PREFIX,
        // R9-595 (S198) — the docs whose copy failed to apply here.
        APPLY_FAILS_STORAGE_PREFIX,
      ];
      const keys = (await AsyncStorage.getAllKeys()).filter(
        key =>
          exact.has(key) ||
          (key.endsWith(`:${uid}`) &&
            perCollection.some(prefix => key.startsWith(prefix))),
      );
      if (keys.length > 0) await AsyncStorage.multiRemove(keys);
      // R9-205 — and its intentions (see `intend`).
      await this.intents.load();
      await this.intents.dropUnless(intent => intent.uid !== uid);
    } catch (err) {
      logger.warn('SyncEngine: could not forget a deleted account', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * R9-664 — «Migrar», answered in a sign-in: the account that sign-in
   * produces takes what waits under `HELD_WRITES_ACCOUNT` (see
   * `loadStoreOwner`). Asked before the sign-in, as the bulk push skip is
   * (`queueSkipNextBulkPush`, the same shape): `uid: null` is a sign-in still
   * in flight, `settle(uid)` binds it to the account it produced, and
   * `settle(null)` drops it when the sign-in failed. In memory: a process
   * that ends between the answer and that account's `start()` leaves the
   * writes held, and the next `start()` drops them (as before R9-664, they go
   * up when edited again).
   */
  adoptHeldWrites(uid: string | null = null): {
    settle: (uid: string | null) => void;
  } {
    const adoption = {uid};
    this.heldAdoption = adoption;
    return {
      settle: settledUid => {
        if (this.heldAdoption !== adoption) return;
        if (settledUid === null) this.heldAdoption = null;
        else if (adoption.uid === null) adoption.uid = settledUid;
      },
    };
  }

  /**
   * R9-664 — `uid` starts: what was held while the owner of the store could
   * not be known leaves the queue. With the «Migrar» of this account's
   * sign-in (`adoptHeldWrites`) it becomes this account's, with the time it
   * was queued at, unless the account already has a later write of that doc
   * waiting. With any other start (the person declined, nothing was asked, or
   * a session restored) it is dropped: the rows stay in the local store, and
   * the account that starts is the owner from now on (what it edits goes up).
   * Kept, it would be taken by the «Migrar» of some later sign-in, over
   * whatever that doc became in between. Entries only: `start()` flushes.
   */
  private settleHeldWrites(uid: string): void {
    const adoption = this.heldAdoption;
    const adopts =
      adoption !== null && (adoption.uid === null || adoption.uid === uid);
    if (adopts) this.heldAdoption = null;
    const held = this.queue.filter(q => q.uid === HELD_WRITES_ACCOUNT);
    if (held.length === 0) return;
    this.queue = this.queue.filter(q => q.uid !== HELD_WRITES_ACCOUNT);
    if (adopts) {
      for (const {collection, id, data, queuedAt} of held) {
        const later = this.queue.some(
          q =>
            q.uid === uid &&
            q.collection === collection &&
            q.id === id &&
            q.queuedAt >= queuedAt,
        );
        if (later) continue;
        this.noteOwnWrite(collection, id);
        this.upsertQueueEntry({
          uid,
          collection,
          id,
          data,
          queuedAt,
          attempts: 0,
        });
      }
    }
    this.updateState({pendingWrites: this.pendingForActiveUid()});
    void this.persistQueue();
  }

  /**
   * R9-669 — the backup import replaces the local store (one SQLite
   * transaction, then the AsyncStorage keys): until it calls back what this
   * returns, no change from the cloud is applied to that store. A snapshot
   * applied inside the transaction, between the `DELETE` and the `INSERT` of
   * a doc the backup brings, made the import fail whole (`UNIQUE constraint
   * failed`), and whatever had been applied inside went with the rollback
   * while the cursor had already moved past it. The transaction stays
   * non-exclusive (R9-31): this is the engine keeping out of it.
   *
   * Resolves once the changes being applied right now are done (a read of the
   * local copy and the write that follows it; never a read of the cloud,
   * which may take its whole deadline). The ones that arrive meanwhile wait,
   * each batch where it was, and go on against the restored store when the
   * import is over: nothing is skipped, and no cursor moves past a change
   * that was not applied. The engine's own, not the session's: a `stop()` or
   * a `start()` meanwhile leaves it held, and a batch that waited across a
   * `stop()` ends there (R9-153).
   */
  async holdRemoteChanges(): Promise<() => void> {
    if (this.restoresHolding === 0) {
      this.restoreGate = new Promise<void>(resolve => {
        this.openRestoreGate = resolve;
      });
    }
    this.restoresHolding += 1;
    let holding = true;
    const release = (): void => {
      if (!holding) return;
      holding = false;
      this.restoresHolding -= 1;
      if (this.restoresHolding > 0) return;
      const open = this.openRestoreGate;
      this.restoreGate = null;
      this.openRestoreGate = null;
      open?.();
    };
    await Promise.allSettled([...this.applyingRemote]);
    return release;
  }

  /**
   * R9-669 — apply one remote change to the local store (`apply`: the read of
   * the local copy and the write that follows), once no restore holds the
   * store (see `holdRemoteChanges`). `undefined`, with nothing run, when the
   * batch's session ended during the wait (R9-153).
   */
  private async outsideRestore<T>(
    isCurrent: () => boolean,
    apply: () => Promise<T>,
  ): Promise<T | undefined> {
    while (this.restoreGate) await this.restoreGate;
    if (!isCurrent()) return undefined;
    const applying = apply();
    this.applyingRemote.add(applying);
    try {
      return await applying;
    } finally {
      this.applyingRemote.delete(applying);
    }
  }

  /**
   * R9-126 (option B) — the account a write made now would be queued for, by
   * the rule of `enqueue`: the session's, or with none the owner of the local
   * store; null when nothing would be queued. The backup import asks before it
   * writes: what it restores for an account takes the clock of the restore,
   * in the local store and in the queue alike. R9-664 — with the owner
   * unknown it is `HELD_WRITES_ACCOUNT`, no account's uid: what is restored
   * there is stamped and held like any other write.
   */
  async queueAccount(): Promise<string | null> {
    return this.uid ?? (await this.loadStoreOwner());
  }

  /**
   * R9-949 (S234) — whether the cloud has told this phone what it holds of
   * `collections`, waiting for it up to `timeoutMs`. A backup restored for
   * the account is stamped past what this phone knows of each doc (see
   * `newestKnownClock`), so the restore wins over every copy that already
   * existed. A copy of another device not delivered yet (just signed in, the
   * app started offline, the listener back in the cache) is known to nobody
   * here: stamped below it, the restore lost that doc in silence, on both
   * rule sets (S234 M4).
   *
   * `true` once there is a session and the listener of each collection
   * asked for applied the server's snapshot. Not the queue's test
   * (`awaitsServer`), which lets a collection with no adapter, or whose
   * listener failed, go up at once: for the restore those heard nothing from
   * the cloud (S234, the sync reviewer, measured: with the listener failed
   * the restore went on with no notice and lost the doc). `false` with no
   * session, at once when a listener asked for is down (it never delivers
   * again this session), when the session ends or changes meanwhile
   * (`stop()`), or once `timeoutMs` passed. No read of the cloud and nothing done to the
   * listener: it waits for what the listener delivers anyway. Polled, so it
   * holds no hook in the listener; counted in polls, not by `Date.now()`, so
   * a clock that stands still or goes back cannot keep it waiting.
   */
  async awaitServerCaughtUp(
    collections: readonly string[],
    timeoutMs: number,
  ): Promise<boolean> {
    const uid = this.uid;
    if (uid === null) return false;
    const polls = Math.max(0, Math.ceil(timeoutMs / SERVER_WAIT_POLL_MS));
    for (let i = 0; ; i++) {
      if (this.uid !== uid) return false;
      const syncs = collections.map(c =>
        this.adapters.has(c) ? this.serverSync.get(c) : undefined,
      );
      if (syncs.some(sync => sync?.down === true)) return false;
      if (syncs.every(sync => sync?.caughtUp === true)) return true;
      if (i >= polls) return false;
      await new Promise<void>(resolve => {
        setTimeout(resolve, SERVER_WAIT_POLL_MS);
      });
    }
  }

  /**
   * R9-205 — a caller is about to write a row of the local store, and will
   * queue it after (`queueWrite`, `queueDelete`). The row and the queue are
   * two stores with two commits: a process that ended between them left the
   * edit on this phone only, for good (nothing sends up a row with no entry:
   * the bulk push runs once per account). Queued first, the payload would not
   * be the row's (R9-102; the stamps the store gives), and a delete did not
   * converge (S200). So the caller awaits this BEFORE its write: an intention
   * goes to disk (the doc, the clock of the copy it has now, whether it is a
   * delete; no payload), and leaves once the queue that holds the entry is on
   * disk (`persistQueue`). One that outlives its process is settled by the
   * next start of its account with the row itself (`resolveIntents`).
   *
   * Never throws, and never holds the edit past `INTENT_TIMEOUT_MS`: without
   * its intention the write goes on as it did before. While one that passed
   * its deadline is not back, the next ones do not wait for the disk at all
   * (AsyncStorage runs its calls in order, so theirs would not come back
   * before): they wait only for their turn (R9-843, below). Nothing with no
   * account to queue for, or with an owner that cannot be known (R9-664).
   *
   * R9-843 — and the calls for one doc come back in the order they were
   * made: each caller writes its row as soon as this is back, so the order
   * of the answers is the order of the rows. An edit made while another had
   * passed its deadline did not wait, and came back before an earlier edit
   * of the same doc still inside its own deadline: that one wrote its row
   * last, over the newer one (the last edit lost, and the clock went back;
   * or a delete won over the edit made after it, or was undone by the one
   * made before it). So one that would come back first waits for the
   * earlier ones of its doc, each with its own deadline: never past
   * `INTENT_TIMEOUT_MS` from its own call, as before. Only the answer
   * waits: the intention is noted, or skipped, at the call. Another doc
   * does not wait. Not ordered here: two engines (the turns are this
   * one's), and a write made inside a remote apply (it never waited).
   * What it costs: not one edit only waits now. With the disk silent, every
   * edit of a doc made while an earlier one of that doc is inside its
   * deadline waits for it, the ones that skip the disk too: 25 edits of one
   * doc 250 ms apart, and the 11 made from 3 s to 5,5 s come back together
   * at 5,75 s (the first of them waited 2,75 s). An edit of a doc with none
   * waiting does not wait.
   * A wait that rejected (none does: see `awaitIntent`) rejects for its own
   * caller only, as before the turns: the next ones of the doc go on, in
   * order, and its turn leaves all the same.
   */
  intend(collection: string, id: string, deleted = false): Promise<void> {
    return this.intendWith(collection, id, deleted, {open: true});
  }

  /**
   * R9-899 — `intend`, for a caller that may find, once its turn is back,
   * that it writes nothing (the gallery's edit of a highlight whose row is
   * gone): `withdraw` takes back the write this call announced, as its
   * entry joining the queue would (`IntentLog.withdraw`). Left announced,
   * the intention never came down to no write pending in this process: it
   * stayed on disk, a copy of the cloud applied on the doc marked it
   * (`copied`) for good, and the next start sent the row again. Only the
   * write of this call: one noted late (past the deadline, already in
   * `IntentLog.add`) is taken back once noted; one not noted, nothing.
   * Never for a write that may have reached the row: the intention is there
   * for that one.
   */
  intendOrWithdraw(
    collection: string,
    id: string,
    deleted = false,
  ): {turn: Promise<void>; withdraw: () => void} {
    const gate: IntentGate = {open: true};
    const turn = this.intendWith(collection, id, deleted, gate);
    return {
      turn,
      withdraw: () => {
        gate.open = false;
        gate.withdrawn = true;
        const noted = gate.noted;
        gate.noted = undefined;
        noted?.intents.withdraw(noted.added);
      },
    };
  }

  private intendWith(
    collection: string,
    id: string,
    deleted: boolean,
    gate: IntentGate,
  ): Promise<void> {
    if (this.isSuppressed(collection, id)) return Promise.resolve();
    const key = suppressKey(collection, id);
    const earlier = this.intentTurns.get(key);
    const own = this.awaitIntent(collection, id, deleted, gate);
    let turn = own;
    if (earlier) {
      const after = () => own;
      turn = earlier.then(after, after);
      // Its own caller hears of it once the earlier ones are back: until
      // then nobody listens, and a rejection would count as unhandled.
      void own.catch(() => undefined);
    }
    this.intentTurns.set(key, turn);
    const leave = () => {
      if (this.intentTurns.get(key) === turn) this.intentTurns.delete(key);
    };
    void turn.then(leave, leave);
    return turn;
  }

  /** The wait of one `intend`, with its deadline. Nothing in it rejects
   *  (a failed or late write of the intention is logged, not thrown). */
  private async awaitIntent(
    collection: string,
    id: string,
    deleted: boolean,
    gate: IntentGate,
  ): Promise<void> {
    if (this.intentsLate > 0) return;
    const noted = this.noteIntent(collection, id, deleted, gate);
    try {
      await withDeadline(noted, INTENT_TIMEOUT_MS);
    } catch (err) {
      // A late one would wait for a write already queued: closed, the gate
      // keeps `noteIntent` from adding it. Not once it is in
      // `IntentLog.add`: the first read of the intentions in this process
      // (`load`) is awaited in there, and one back after the deadline still
      // writes it, after the write it names was queued. Made in this
      // process (`live`), it stays on disk through it, its starts included;
      // the start of its account in a later process settles it with the
      // row, as an edit made offline: the row is queued again (R9-842).
      gate.open = false;
      if (err instanceof Error && err.name === DEADLINE_ERROR_NAME) {
        this.intentsLate += 1;
        void noted
          .catch(() => undefined)
          .finally(() => {
            this.intentsLate -= 1;
          });
      }
      logger.warn('SyncEngine: a write goes on without its intention', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async noteIntent(
    collection: string,
    id: string,
    deleted: boolean,
    gate: IntentGate,
  ): Promise<void> {
    // R9-761 — with the write that follows (see `forwardWrites`): to the
    // engine that writes the queue, or nowhere when this one keeps the write
    // in memory (it writes no queue to remove the intention with).
    const writer = this.queueWriter();
    if (writer) {
      if (writer.disposed || (this.uid !== null && this.uid !== writer.uid)) {
        return;
      }
      return writer.noteIntent(collection, id, deleted, gate);
    }
    // Nothing with no account to queue for: nothing is read either, as
    // before (the write that follows is not queued).
    const uid = this.uid ?? (await this.loadStoreOwner());
    if (!uid || uid === HELD_WRITES_ACCOUNT) return;
    // The queue on disk first, as the write that follows asks (`queueFor`):
    // from that read on this engine is the one that writes both keys.
    await this.hydrateQueue();
    let before: number | null | undefined;
    const adapter = this.adapters.get(collection);
    if (adapter) {
      try {
        const local = await adapter.getLocal(id);
        before = local ? updatedAtOf(local) : null;
      } catch {
        // Unknown: the row decides alone (see `settleIntent`).
      }
    }
    if (!gate.open || this.queueWriter() !== null) return;
    await this.intents.add(
      {
        uid,
        collection,
        id,
        deleted,
        before,
        at: Date.now(),
      },
      // R9-899 — see `intendOrWithdraw`.
      added => {
        if (gate.withdrawn) this.intents.withdraw(added);
        else gate.noted = {intents: this.intents, added};
      },
      // R9-958 (S238) — a delete that could not read the row (the `catch`
      // above) is announced over the copy of the other device this engine
      // applied on it, if its mark still stands (`theirsApplied`; an entry
      // of this device over that copy drops it): that is the row the user
      // deletes, as far as anything here knows. With nothing in its place the
      // intention carried no clock of the row, and the tombstone a start
      // rebuilt (`settleIntents`) took the hour of the announcement, under a
      // copy whose clock runs ahead: delivered again, the copy went over the
      // tombstone and the doc the user deleted was back, here and in the
      // cloud, with no notice; `queueDelete` stamps over that mark
      // (`newestClockOf`). Read when the intention joins the list, not at
      // the start: a mark of the start read from disk at once is not known
      // to be on the row either, and `newestClockOf` takes it the same. Only
      // this session's marks (with none, `theirsApplied` is empty or another
      // account's, as there).
      () =>
        this.uid !== null && this.uid === uid
          ? this.theirsApplied.get(suppressKey(collection, id))
          : undefined,
    );
  }

  /**
   * R9-205 — `uid` starts, and `adapter`'s listener is about to attach: the
   * intentions of this account for its collection that outlived their
   * process are settled with the row (`settleIntent`), and the entry the
   * queue is missing joins it as the caller's would have: the row as it is
   * now, or a tombstone with the clock of the intention. Before the listener,
   * so the entry is there when the cloud's copy arrives, as an edit made
   * offline is. An intention of another account is never settled here: the
   * local store is this account's from here on (`localStoreOwner`), and the
   * row it would read is no longer that account's to send. It is dropped,
   * but for one whose entry a start of its own account rebuilt (R9-865,
   * `IntentLog.keepFor`): that one stays, for the next start of its account
   * to settle; so does one whose write waited for the owner (R9-880, see
   * `enqueue`). One whose row could not be read waits for the next start.
   * Never throws, and never holds the attach past the deadline of a read of
   * the start.
   */
  private resolveIntents(
    adapter: AnyAdapter,
    uid: string,
  ): Promise<void> | null {
    // Nothing awaited once this process read the key and found none (the
    // turns of the attach as before). Until that read is back, every attach
    // awaits it (`settleIntents`, `IntentLog.load`; one that failed is asked
    // again by the next), up to the deadline below: a read that hangs holds
    // the listener that long (R9-842).
    if (this.intents.none()) return null;
    const run = {on: true};
    return withDeadline(
      this.settleIntents(adapter, uid, run),
      START_READ_TIMEOUT_MS,
    ).catch(err => {
      run.on = false;
      logger.warn('SyncEngine: could not settle the write intentions', {
        component: 'SyncEngine',
        collection: adapter.collection,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  private async settleIntents(
    adapter: AnyAdapter,
    uid: string,
    run: {on: boolean},
  ): Promise<void> {
    await this.intents.load();
    if (this.intents.all().length === 0) return;
    // The queue and the marks first, as `readAtStart` reads them: an adapter
    // registered while the start still reads attaches before they are back,
    // and the entry made here asks both (what the queue already holds; whose
    // the local copy is, R9-663).
    await this.hydrateQueue();
    if (this.uid === uid && this.marksUid !== uid) await this.loadMarks(uid);
    if (this.uid !== uid || this.queueWriter() !== null) return;
    // Another account's intentions leave (see `resolveIntents`). R9-865 —
    // but not one whose entry a start of its own account rebuilt from the
    // row (`rescued`): that entry may still wait to join the queue (behind
    // the owner, see `enqueue`), and until the write of the queue that holds
    // it removes the intention (`persistQueue`), the intention is all there
    // is of it on disk. Kept, and noted so (`kept`): never settled here, the
    // next start of its account does, and sends the row only if it is still
    // the one rescued. R9-880 — the same for a write of that account that
    // waited for the owner (`enqueue` notes the clock of its copy so). Not
    // past the deadline (`!run.on`, round 3): nothing leaves and nothing is
    // noted, as before R9-865. This account's listener
    // attached meanwhile, and the disk cannot tell whether this account's
    // copy landed on the row or the row is still the other account's edit:
    // dropping or noting would lose that edit. A known gap, as before: a
    // copy of this account that did land goes up to the other account at
    // its next start.
    if (!run.on) return;
    await this.intents.keepFor(uid);
    const settled: WriteIntent[] = [];
    let behind: Promise<void> | null = null;
    for (const intent of this.intents.all()) {
      // One with a write still on its way is this process's: its caller
      // queues it. (One of another account kept above is skipped by the
      // check after the read: `get(uid, ...)` never returns it.)
      if (intent.collection !== adapter.collection || intent.live) continue;
      let local: SyncEntity<unknown> | null;
      try {
        local = await adapter.getLocal(intent.id);
      } catch {
        continue;
      }
      if (
        this.uid !== uid ||
        !run.on ||
        this.intents.get(uid, intent.collection, intent.id) !== intent ||
        intent.live
      ) {
        continue;
      }
      const queued = this.queue.find(
        q =>
          q.uid === uid &&
          q.collection === intent.collection &&
          q.id === intent.id,
      );
      // R9-663 — a row with the clock of its mark is the other device's copy,
      // applied here: the process ended before the intention heard of it
      // (`rebaseIntent`), and sent up it went as this device's.
      const theirs =
        local !== null &&
        this.theirsApplied.get(suppressKey(intent.collection, intent.id)) ===
          updatedAtOf(local);
      const missing = theirs ? null : settleIntent(intent, local, queued);
      if (missing === null) {
        settled.push(intent);
        continue;
      }
      // Its entry joins the queue: the intention leaves with that write of
      // the queue, as any other (`persistQueue`).
      // R9-839 — with the clock of the copy it was made on top of, as the
      // caller's entry would have taken it (R9-810): the mark of that copy
      // is still there (the process ended before the entry that drops it),
      // but no delivery of this session saw the row carrying it.
      intent.pending = 1;
      // R9-865 — the row this entry is, on disk with the intention.
      void this.intents.rescue(
        intent,
        missing === 'write' && local ? updatedAtOf(local) : null,
      );
      const waiting = this.ownerWaiting;
      // R9-939 (S233) — a tombstone rebuilt here is the delete the user
      // made in that process, after the copy it removed (`before`): its
      // clock has to say so, as `queueDelete`'s does (`nextUpdatedAt`).
      // With `intent.at` alone it went under a copy whose clock runs ahead
      // (the other device's, or my own edit sealed over it): the other
      // device ignored the delete, and with LWW in the rules the server
      // denied it and the doc came back. With sane clocks it is
      // `intent.at`, as before. Only the tombstone: a row rebuilt here
      // travels with its own clock.
      // R9-939 (S233, round 2) — over the row the delete's announcement
      // read (`deleteSeen`, on disk), when it read one; else over `before`
      // (an intention written before that field). Not `before` alone: see
      // `WriteIntent.deleteSeen` (the tie with my own edit, and a copy
      // applied after the announcement, which the live path does not stamp
      // over either). An announcement that read NO row (`null`) gives
      // `intent.at` too (S233, verification): a copy that came after it is
      // one the user did not act on either.
      const deletedOver =
        intent.deleteSeen !== undefined ? intent.deleteSeen : intent.before;
      // R9-939 (S234) — and over my own writes of the doc the server took
      // (`recentAcked`, read from disk with the marks) or still queued (one
      // in flight when the process ended: the server may have taken it, and
      // its mark never reached disk), as `queueDelete` is
      // (`newestClockOf`): an edit announced AFTER the
      // delete, written and sent before the row was removed, carries a
      // clock the delete's read never saw (the clock of after the
      // announcement, or one past the copy ahead). The row is gone, so the
      // delete came last; under that edit (or tied with it) the other
      // device ignored the tombstone, and with LWW in the rules the server
      // denied it. Only mine: a copy of the other device stays out (round 3).
      // Only a clock past the announcement (`at`): one not past it is the row
      // the delete read, or this delete's own tombstone, acked before the
      // process ended (a second tombstone with its clock, as before). An
      // edit stamped in the very millisecond of the announcement still ties
      // (the family of R9-937).
      // R9-957 (S238) — and the ones the server took while the doc's
      // conflict waited (`ownStamps`, read from disk by this attach before
      // the intentions are settled, `loadUnsettled`): the ack of an edit of
      // a doc in conflict goes there, not to `recentAcked` (`noteOwnAcked`),
      // and the tombstone went under that edit, as before round 4. By the
      // account the table belongs to (R9-226); a table that could not be
      // read (R9-208) holds none, and the tombstone is as it was.
      const ownClock = Math.max(
        0,
        ...[
          ...(this.recentAcked.get(
            `${uid}\u0000${suppressKey(intent.collection, intent.id)}`,
          ) ?? []),
          ...(this.ownStampsUid.get(intent.collection) === uid
            ? (this.ownStamps.get(intent.collection)?.get(intent.id) ?? [])
            : []),
          queued ? updatedAtOf(queued.data) : 0,
        ].filter(clock => clock > intent.at),
      );
      this.enqueue(
        intent.collection,
        intent.id,
        missing === 'write' && local
          ? writeEntity(local)
          : {
              updatedAt: nextUpdatedAt(
                Math.max(deletedOver ?? 0, ownClock),
                intent.at,
              ),
              deleted: true,
              deletedAt: intent.at,
            },
        typeof intent.before === 'number' ? intent.before : undefined,
      );
      if (this.ownerWaiting > waiting) behind = this.ownerChain;
    }
    for (const intent of settled) intent.pending = 0;
    await this.intents.forget(settled);
    // R9-853 — an entry that waits behind a write still reading the owner
    // (see `enqueue`) joins the queue before the listener too: the caller
    // attaches once this returns. Not awaited, the copy the edit was made on
    // top of was delivered with no entry to say so: a conflict of the edit
    // with it, or, with the other device's clock ahead, the copy over the row
    // and the edit read before it sent up after. No longer than the deadline
    // of `resolveIntents`: past it the entry joins late, as it did.
    if (behind) await behind;
  }

  /**
   * R9-205 — a copy of the cloud was applied over a doc with an intention
   * waiting (its write failed, or has not landed yet): the row is the cloud's
   * now, and the intention compares with that copy from here on. Left as it
   * was, the next start took the cloud's copy for the edit that never went
   * up, and sent it back as this device's.
   */
  private rebaseIntent(collection: string, id: string): Promise<void> | null {
    const uid = this.uid;
    const intent = uid ? this.intents.get(uid, collection, id) : undefined;
    const adapter = this.adapters.get(collection);
    if (!intent || !adapter) return null;
    return (async () => {
      try {
        const local = await adapter.getLocal(id);
        await this.intents.rebase(intent, local ? updatedAtOf(local) : null);
      } catch {
        // The row could not be read: the intention stays as it was.
      }
    })();
  }

  /**
   * Wrap an adapter mutation of ONE doc so the engine knows to ignore any
   * `queueWrite`/`queueDelete` for that same doc the adapter triggers as a
   * side effect. Used internally by applyRemoteChange so a remote pull
   * doesn't bounce back as a local push — and scoped to the doc (R9-103), so
   * it can't swallow the user's edits to every other one.
   */
  private async withLocalWriteSuppressed<T>(
    collection: string,
    id: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = suppressKey(collection, id);
    // R9-212 / R9-254 — see `queueTouched`.
    if ((this.queueUnread || !this.queueHydrated) && this.uid) {
      this.queueTouched.add(`${this.uid}\u0000${key}`);
    }
    this.suppressedDocs.set(key, (this.suppressedDocs.get(key) ?? 0) + 1);
    let result: T;
    try {
      result = await fn();
    } finally {
      const depth = (this.suppressedDocs.get(key) ?? 1) - 1;
      if (depth > 0) this.suppressedDocs.set(key, depth);
      else this.suppressedDocs.delete(key);
    }
    // R9-205 — see `rebaseIntent`. Past the suppression (an edit of the doc
    // made meanwhile is the user's), and with no intention of the doc
    // nothing is awaited.
    const rebased = this.rebaseIntent(collection, id);
    if (rebased) await rebased;
    return result;
  }

  private isSuppressed(collection: string, id: string): boolean {
    return this.suppressedDocs.has(suppressKey(collection, id));
  }

  // ---------- private: the reads of start() (R9-705) ----------

  /**
   * R9-705 — the reads of local storage `start()` needs before any listener
   * attaches; resolves to the dropped-write count. `again` (the reads did not
   * come back in time before) asks again: the queue only while it is not
   * read, the marks and the count every time. A read that never comes back
   * would never let the start go on. Asked again, each one still counts once:
   * the queue joins once (R9-260: whichever read of it is back first with
   * it, see `readQueueFirst`), the read again of an unread queue as well
   * (`readQueueAgain`), the marks too (the first back in the session that
   * asked, see `loadMarks`: a late one held a mark dropped since, and hid a
   * real conflict); a late count goes nowhere (its attempt's deadline
   * already passed). Nothing writes the queue while it is not read: an edit
   * made meanwhile waits in memory, and goes to disk with the entries read
   * (R9-254). Over them only as R9-212 allows: the read again an edit waits
   * for fails, and no other read of the queue is on its way (see
   * `queueUnread`).
   */
  private async readAtStart(uid: string, again: boolean): Promise<number> {
    if (!again) {
      await this.hydrateQueue();
    } else if (!this.queueHydrated) {
      this.queueHydrating = this.readQueueFirst();
      await this.queueHydrating;
    }
    // R9-212 — see `queueUnread`: before any listener can change a doc.
    if (this.queueUnread) {
      if (again) this.queueRereading = null;
      await this.rereadQueue();
    }
    // R9-663 — see `theirsApplied`: before any listener can deliver a doc,
    // and before the held writes join the queue (their entries take the
    // clock of `recentAcked`).
    await this.loadMarks(uid);
    return this.loadDroppedWrites(uid);
  }

  /**
   * R9-705 — a read of `start()` did not come back in time: the start is
   * incomplete, and waits before it asks again (longer each time). False when
   * the session it belongs to ended meanwhile.
   */
  private async retryStartLater(
    uid: string,
    session: number,
    attempt: number,
    step: string,
  ): Promise<boolean> {
    if (this.uid !== uid || this.flushSession !== session) return false;
    this.startIncomplete = true;
    const delay = Math.min(
      START_RETRY_MAX_DELAY_MS,
      START_RETRY_BASE_DELAY_MS * 2 ** Math.min(attempt, 10),
    );
    logger.warn(
      'SyncEngine: a local read of the start did not come back, trying again',
      {component: 'SyncEngine', step, attempt: attempt + 1, retryInMs: delay},
    );
    await new Promise<void>(resolve => setTimeout(resolve, delay));
    return this.uid === uid && this.flushSession === session;
  }

  /**
   * R9-705 — attach `adapter`'s listener; asked again while its reads of
   * local storage (`loadCursor`, `loadUnsettled`) do not come back in time.
   * Two attaches of a collection leave one listener (R9-37), and each read
   * caches once, for this session only (R9-163).
   */
  private async attachAtStart(
    adapter: AnyAdapter,
    uid: string,
    session: number,
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await withDeadline(this.attachListener(adapter), START_READ_TIMEOUT_MS);
        return;
      } catch (err) {
        if (!(err instanceof Error) || err.name !== DEADLINE_ERROR_NAME) {
          throw err;
        }
      }
      if (this.unsubs.has(adapter.collection)) return;
      if (
        !(await this.retryStartLater(uid, session, attempt, adapter.collection))
      ) {
        return;
      }
      if (this.unsubs.has(adapter.collection)) return;
    }
  }

  // ---------- private: queue persistence ----------

  /**
   * R9-260 — one read, whoever asks, as `rereadQueue`. A `stop()` and a
   * `start()` of the same uid with the first read on its way (the user goes
   * through null while the session is restored) asked for a second one: both
   * saw the same disk, and the first join emptied `queueTouched`, so the
   * second put back the entry on disk of a doc edited since, and it went up
   * over the edit.
   */
  private hydrateQueue(): Promise<void> {
    if (!this.queueHydrating) this.queueHydrating = this.readQueueFirst();
    return this.queueHydrating;
  }

  private async readQueueFirst(): Promise<void> {
    let raw: string | null = null;
    let failed = false;
    try {
      raw = await this.getQueueRaw();
    } catch (err) {
      logger.warn('SyncEngine: failed to hydrate queue', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
      failed = true;
    }
    // R9-705 — asked again by a start that did not get it in time (see
    // `readAtStart`): the first back joins, the late one no longer counts.
    // Unless the one back first failed, and the queue is still unread: then
    // nothing wrote it since (see `queueUnread`), and the late one joins, as
    // a read again does.
    if (this.queueHydrated) {
      if (!failed && this.queueUnread) this.joinUnreadQueue(raw);
      return;
    }
    // R9-212 — see `queueUnread`.
    if (failed) this.queueUnread = true;
    const {entries, dropped} = parseQueue(raw);
    // R9-254 / R9-115 — `start()` sets the uid before this read, so a write
    // can be queued while it is on its way, and `persistQueue` leaves the disk
    // alone until it is back. Assigned over, that write left the queue (and,
    // read or not, it had replaced the queue on disk). It joins the entries
    // read, as after a read again; with the read failed, it waits in memory
    // for that one. R9-266 — no own stamp can be waiting here: they are noted
    // only for docs in conflict, known once a listener attaches, after this.
    const wrote = this.queueTouched.size > 0;
    if (!this.queueUnread) this.joinQueue(entries);
    this.queueHydrated = true;
    this.updateState({pendingWrites: this.pendingForActiveUid()});
    // Write the cleaned queue back, or the dropped entries sit on disk
    // forever and get re-filtered on every single launch.
    if (dropped || (wrote && !this.queueUnread)) await this.persistQueue();
  }

  /**
   * R9-663 — read `uid`'s marks (see `theirsApplied` and `recentAcked`).
   * Unreadable or not JSON, there are none: the engine asks, as before, and
   * the next write replaces them (a mark kept on disk past the edit that
   * dropped it could hide a real conflict; one lost only asks). A mark of a
   * doc with an entry of this account in the queue is not taken back: that
   * edit is this device's, and so is the local copy.
   */
  private async loadMarks(uid: string): Promise<void> {
    const session = this.flushSession;
    let raw: string | null = null;
    // Replaced by the next write: unreadable, not JSON, or with a mark not
    // taken back.
    let stale = false;
    try {
      raw = await AsyncStorage.getItem(marksStorageKey(uid));
    } catch (err) {
      stale = true;
      logger.warn('SyncEngine: failed to read the provenance marks', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // R9-705 — asked again by a start that did not get it in time (see
    // `readAtStart`): the first back counts. A late one held a mark this
    // device dropped since (an edit of the doc), and put back it hid a real
    // conflict. And only in the session that asked: one asked before a
    // `stop()` and back after the next `start()` of the same account is that
    // same late read, before the new session's own.
    if (
      this.uid !== uid ||
      this.flushSession !== session ||
      this.marksUid === uid
    ) {
      return;
    }
    let parsed: {theirs?: unknown; acked?: unknown} = {};
    try {
      const value: unknown = raw ? JSON.parse(raw) : {};
      if (value && typeof value === 'object') parsed = value;
    } catch {
      stale = true;
    }
    const queuedOf = (key: string) =>
      this.queue.find(
        q => q.uid === uid && suppressKey(q.collection, q.id) === key,
      );
    for (const [key, ts] of parseMarks(parsed.theirs)) {
      if (queuedOf(key)) stale = true;
      else if (!this.theirsApplied.has(key)) this.theirsApplied.set(key, ts);
    }
    for (const [key, ts] of parseMarks(parsed.acked)) {
      const acked = `${uid}\u0000${key}`;
      if (!this.recentAcked.has(acked)) this.recentAcked.set(acked, [ts]);
    }
    this.marksUid = uid;
    if (stale) this.marksDirty = true;
    if (this.marksDirty && !this.queueUnread) void this.persistQueue();
  }

  /** R9-705 — the read of the queue on disk, counted while on its way (see
   *  `readQueueAgain`). */
  private async getQueueRaw(): Promise<string | null> {
    this.queueReads += 1;
    // R9-761 — see `mounted`: noted in the turn the read is issued.
    this.queueReadIssued = true;
    this.noteQueueReader();
    try {
      return await AsyncStorage.getItem(QUEUE_STORAGE_KEY);
    } finally {
      this.queueReads -= 1;
    }
  }

  /** R9-212 — see `queueUnread`. One read at a time, whoever asks. */
  private rereadQueue(): Promise<void> {
    if (!this.queueRereading) {
      const reading: Promise<void> = this.readQueueAgain().finally(() => {
        // R9-705 — a read asked again meanwhile is not this one's to clear.
        if (this.queueRereading === reading) this.queueRereading = null;
      });
      this.queueRereading = reading;
    }
    return this.queueRereading;
  }

  /**
   * R9-212 — read the queue again, and join its entries to the ones in
   * memory: the disk still holds what it held when the process started (no
   * write took the queue since, R9-254: not even one queued while the first
   * read was on its way, and there is one first read, R9-260). The queue is
   * every account's, not the
   * session's: a read that is back after a `stop()` still joins.
   */
  private async readQueueAgain(): Promise<void> {
    let raw: string | null;
    try {
      raw = await this.getQueueRaw();
    } catch (err) {
      // R9-705 — another read of it was back first (see `readAtStart`).
      if (!this.queueUnread) return;
      // R9-705 — or one is still on its way (a read the deadline of `start()`
      // gave up on, see `readAtStart`): it may come back with the entries,
      // and joins then (the disk still holds them: nothing wrote the queue).
      // Written from memory now, they were lost, and that read dropped.
      if (!this.queueWaiting || this.queueReads > 0) {
        logger.warn('SyncEngine: failed to read the queue again', {
          component: 'SyncEngine',
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      // A write waits for it: written from memory (see `queueUnread`).
      logger.error(
        'SyncEngine: the queue on disk could not be read, it is written without its entries',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'SyncEngine'},
      );
      this.queueUnread = false;
      this.queueWaiting = false;
      this.queueTouched.clear();
      this.queueFloors.clear();
      void this.persistQueue();
      return;
    }
    if (!this.queueUnread) return;
    this.joinUnreadQueue(raw);
  }

  /** R9-212 — the queue read at last, after a read that failed (see
   *  `queueUnread`): its entries join, and the queue goes to disk. */
  private joinUnreadQueue(raw: string | null): void {
    this.joinQueue(parseQueue(raw).entries);
    this.queueUnread = false;
    this.queueWaiting = false;
    this.updateState({pendingWrites: this.pendingForActiveUid()});
    void this.persistQueue();
  }

  /**
   * R9-212 — the entries read from disk join the ones in memory, written
   * since the process started: an entry of a doc this process changed since
   * (`queueTouched`) is dropped, and one replaced since gives its clocks to the
   * entry that replaced it. R9-255 (S199) — so is one older than the drop a
   * copy that came down made meanwhile (`queueFloors`). It runs once per
   * process (R9-260): after the first read, or after the read again if that
   * one failed, never both.
   */
  private joinQueue(entries: PendingWrite[]): void {
    const before: PendingWrite[] = [];
    for (const entry of entries) {
      const i = this.queue.findIndex(
        e =>
          e.uid === entry.uid &&
          e.collection === entry.collection &&
          e.id === entry.id,
      );
      if (i >= 0) {
        // Replaced since, as `upsertQueueEntry` does: the clocks go with it.
        // Changed in place (R9-11), like R9-242.
        let own = withStamp(ownOf(entry), updatedAtOf(entry.data));
        for (const ts of ownOf(this.queue[i])) own = withStamp(own, ts);
        this.queue[i].own = own;
      } else {
        const key = `${entry.uid}\u0000${suppressKey(entry.collection, entry.id)}`;
        // R9-255 (S199) — see `queueFloors`.
        const floor = this.queueFloors.get(key);
        if (
          !this.queueTouched.has(key) &&
          !(floor !== undefined && updatedAtOf(entry.data) < floor)
        ) {
          before.push(entry);
        }
      }
    }
    this.queue = [...before, ...this.queue];
    this.queueTouched.clear();
    this.queueFloors.clear();
  }

  /**
   * R9-33 — the give-up counter survives a restart on purpose. A dropped
   * write is permanent data loss; a notice the user happens to miss because
   * the app was backgrounded is no notice at all. Cleared only by
   * `acknowledgeDroppedWrites()`, i.e. when the user has actually seen it.
   */
  private async loadDroppedWrites(uid: string): Promise<number> {
    try {
      const raw = await AsyncStorage.getItem(droppedStorageKey(uid));
      const parsed = raw != null ? Number(raw) : NaN;
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch (err) {
      logger.warn('SyncEngine: failed to read dropped-write count', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    }
  }

  private async recordDroppedWrite(): Promise<void> {
    const uid = this.uid;
    if (!uid) return;
    const next = this.state.droppedWrites + 1;
    this.updateState({droppedWrites: next});
    try {
      await AsyncStorage.setItem(droppedStorageKey(uid), String(next));
    } catch (err) {
      // Best-effort: the in-memory count still drives the UI for THIS
      // session, which is the case that matters most.
      logger.warn('SyncEngine: failed to persist dropped-write count', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** R9-33 — the user has seen the notice; stop showing it. */
  async acknowledgeDroppedWrites(): Promise<void> {
    const uid = this.uid;
    this.updateState({droppedWrites: 0});
    if (!uid) return;
    try {
      await AsyncStorage.removeItem(droppedStorageKey(uid));
    } catch (err) {
      logger.warn('SyncEngine: failed to clear dropped-write count', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Resolves to whether the queue itself reached the disk in this call
   *  (R9-668: `queueRestored` has to know; nobody else asks). */
  private async persistQueue(force = false): Promise<boolean> {
    // R9-711 / R9-761 — see `mounted`.
    if (this.queueWriter() !== null) return false;
    const uid = this.uid;
    // R9-208 — a table this session could not read is read again before
    // anything is written (see `ownUnread`): this write may drop from the
    // queue an entry the server took, and its stamps can only go to disk in
    // that table. `rereadOwn` writes when it is done. A table whose read
    // failed again waits no more (`ownGaveUp`); `force` (the session ends)
    // writes the queue anyway, without the tables still unread.
    const unread = [...this.ownDirty].filter(c => this.ownUnread.has(c));
    const waiting = unread.filter(c => !this.ownGaveUp.has(c));
    // R9-254 — nor before the queue was ever read: the one in memory lacks the
    // entries on disk, and written now, it replaced them. `hydrateQueue`
    // writes it once they are joined.
    // R9-261 — accepted (S53), as R9-255: until then, a write waits in memory.
    // A process that dies there left the old entry on disk to go up over the
    // new edit after the restart, or a new one not yet pushed never went up.
    // The window is the first read of the queue in the process (one read of
    // local storage, behind the others of the launch: AsyncStorage runs them
    // one at a time), and it takes an edit and the process dying inside it.
    // R9-705 — or longer: while no read of it comes back (the deadline of
    // `start()` asks again), the whole session if none ever does; and if one
    // never does and the rest fail, the queue is unread for the whole
    // session (see `queueUnread`, R9-255).
    // Closing it means a second
    // key for what is written before that read, with cases of its own
    // (unreadable, another account, the join of the two), as R9-255 says.
    if (!force && !this.queueHydrated) return false;
    // R9-212 — and the queue itself, if it could not be read (see
    // `queueUnread`). `force` writes the own stamps without it.
    if (!force && (this.queueUnread || (uid && waiting.length > 0))) {
      if (this.queueUnread) {
        this.queueWaiting = true;
        void this.rereadQueue();
      }
      if (uid) {
        for (const collection of waiting) void this.rereadOwn(collection, uid);
      }
      return false;
    }
    this.ownGaveUp.clear();
    // R9-193 — the own stamps that changed go in the SAME write as the queue
    // (see `ownStamps`): an entry that left it (acked) took its stamp there,
    // and written apart, a process that died between the two writes had the
    // entry gone from disk and its stamps not there yet. Both payloads are
    // taken now, and the calls issued in this same turn, so a later write
    // always lands after this one.
    // R9-212 — an unread queue is not written (see `queueUnread`): the disk
    // keeps its entries, and the stamps they carry. The own stamps can go
    // without it: on disk in a table AND in an entry is still on disk.
    // R9-254 — nor one not read yet.
    const pairs: Array<[string, string]> =
      this.queueUnread || !this.queueHydrated
        ? []
        : [[QUEUE_STORAGE_KEY, JSON.stringify(this.queue)]];
    const emptied: string[] = [];
    const written = [...this.ownDirty].filter(c => !this.ownUnread.has(c));
    if (uid) {
      for (const collection of written) {
        const own = Object.fromEntries(this.ownStamps.get(collection) ?? []);
        if (Object.keys(own).length === 0) {
          emptied.push(ownStorageKey(collection, uid));
        } else {
          pairs.push([ownStorageKey(collection, uid), JSON.stringify(own)]);
        }
      }
      this.ownDirty.clear();
      // R9-208 — still to write, once its table is read.
      for (const collection of unread) this.ownDirty.add(collection);
    }
    // R9-663 — the marks, in this same write (see `theirsApplied`): the drop
    // of a mark goes with the entry of the edit that dropped it, and the
    // clock of an acked write with the queue that no longer holds it.
    const marks = uid !== null && this.marksUid === uid && this.marksDirty;
    if (marks) {
      const prefix = `${uid}\u0000`;
      const acked: Array<[string, number]> = [];
      for (const [key, stamps] of this.recentAcked) {
        if (key.startsWith(prefix) && stamps.length > 0) {
          acked.push([key.slice(prefix.length), stamps[stamps.length - 1]]);
        }
      }
      pairs.push([
        marksStorageKey(uid),
        JSON.stringify({
          // R9-738 — a copy about to be applied takes the place of its doc's
          // mark on disk (see `marksPending`).
          theirs: newestMarks([
            ...new Map([...this.theirsApplied, ...this.marksPending]),
          ]),
          acked: newestMarks(acked),
        }),
      ]);
      this.marksDirty = false;
    }
    const session = this.flushSession;
    const drops = this.queueDrops;
    // R9-205 — the intentions whose entry is in this write (see `intend`).
    const covered = this.intents.covered();
    try {
      // Removing an emptied set needs no care: it only ever loses stamps
      // nothing needs any more.
      await Promise.all([
        pairs.length > 0 ? AsyncStorage.multiSet(pairs) : Promise.resolve(),
        emptied.length > 0
          ? AsyncStorage.multiRemove(emptied)
          : Promise.resolve(),
      ]);
      const wroteQueue = pairs.some(([key]) => key === QUEUE_STORAGE_KEY);
      if (wroteQueue && covered.length > 0) void this.intents.forget(covered);
      // S198 (R9-595) — see `queueDrops`. Only this session's.
      if (wroteQueue && session === this.flushSession) {
        this.queueDropsOnDisk = Math.max(this.queueDropsOnDisk, drops);
      }
      return wroteQueue;
    } catch (err) {
      if (uid && session === this.flushSession) {
        for (const collection of written) this.ownDirty.add(collection);
        if (marks) this.marksDirty = true;
      }
      logger.warn('SyncEngine: failed to persist queue', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * How many queued writes belong to the account signed in RIGHT NOW.
   *
   * R9-22 — the raw queue can also hold a previous user's parked entries,
   * which will never be pushed under this uid. Counting those would leave
   * Settings reporting "N pendientes" for a user who has nothing pending and
   * can do nothing about it, and the engine would never report a clean
   * "sincronizado" again.
   */
  private pendingForActiveUid(): number {
    const activeUid = this.uid;
    if (!activeUid) return 0;
    return this.queue.reduce((n, q) => (q.uid === activeUid ? n + 1 : n), 0);
  }

  /**
   * R9-33 — how many of this account's queued writes are actually DUE right
   * now, i.e. past their backoff window.
   *
   * Kept separate from `pendingForActiveUid()` on purpose. That one answers
   * "how much unflushed work does this user have" and drives the Settings
   * label, which must keep counting a write that is merely waiting out its
   * backoff — it is still pending. THIS one drives loop control, and it must
   * NOT count a deferred entry: the re-flush at the tail of `flush()` fires
   * whenever the loop ended cleanly and the queue is non-empty, so counting a
   * backed-off entry there would re-enter `flush()` forever — the same hot
   * spin the uid filter had to avoid (see the R9-22 note at the tail).
   */
  private flushableCount(now: number = Date.now()): number {
    const activeUid = this.uid;
    if (!activeUid) return 0;
    return this.queue.reduce(
      (n, q) => (this.isDue(q, activeUid, now) ? n + 1 : n),
      0,
    );
  }

  private isDue(entry: PendingWrite, activeUid: string, now: number): boolean {
    if (entry.uid !== activeUid) return false;
    // R9-198 — see `awaitsServer`. Here, so the flush and its loop control
    // (`flushableCount`) agree: an entry that waits is pending, not due.
    if (this.awaitsServer(entry.collection)) return false;
    // R9-595 — nor one older than a copy of the cloud this device could not
    // apply (see `applyFails`).
    if (this.losesToUnapplied(entry)) return false;
    // R9-126 (S230) — nor while the read of its denial is on its way (see
    // `readDenied`): the flush skips it until then, and counted as due here
    // the tail of that flush asked again at once, for as long as the read
    // took.
    const denied = this.deniedWaiting.get(
      `${entry.uid}\u0000${suppressKey(entry.collection, entry.id)}`,
    );
    if (denied?.reading && denied.at === updatedAtOf(entry.data)) return false;
    return now >= (entry.lastAttemptAt ?? 0) + retryDelayMs(entry.attempts);
  }

  /**
   * R9-595 — whether `entry` is older than the copy of its doc whose apply
   * failed here (held or set aside, see `applyFails`). LWW took that copy:
   * pushed, the entry landed over it and the cloud lost the newer version,
   * which this device never had either (S156). It waits instead, pending,
   * until that copy applies (the entry then leaves the queue, R9-126 option
   * C), or a newer edit replaces it (that one goes up, as LWW says).
   */
  private losesToUnapplied(entry: PendingWrite): boolean {
    if (entry.uid !== this.uid) return false;
    const failed = this.applyFails.get(entry.collection)?.get(entry.id);
    return failed !== undefined && failed.at > updatedAtOf(entry.data);
  }

  /** R9-595 — `losesToUnapplied` for the queued write of a doc, if any. */
  private queuedLosesToUnapplied(
    uid: string | null,
    collection: string,
    id: string,
  ): boolean {
    const entry = this.queue.find(
      q => q.uid === uid && q.collection === collection && q.id === id,
    );
    return entry !== undefined && this.losesToUnapplied(entry);
  }

  /** R9-595 — the failures in a row of the copy at `at`; 0 for another. */
  private applyFailCount(collection: string, id: string, at: unknown): number {
    const failed = this.applyFails.get(collection)?.get(id);
    return failed !== undefined && failed.at === at ? failed.n : 0;
  }

  /** R9-595 — one more failure of the copy `data` (see `applyFails`). */
  private noteApplyFailure(
    collection: string,
    id: string,
    data: {updatedAt?: unknown},
  ): void {
    const at = updatedAtOf(data);
    let fails = this.applyFails.get(collection);
    if (!fails) {
      fails = new Map();
      this.applyFails.set(collection, fails);
    }
    const prev = fails.get(id);
    fails.set(
      id,
      prev && prev.at === at ? {...prev, n: prev.n + 1} : {at, n: 1},
    );
    this.applyFailsDirty.add(collection);
  }

  /** R9-595 — the doc is settled here: its failures no longer count. */
  private forgetApplyFailure(collection: string, id: string): void {
    if (this.applyFails.get(collection)?.delete(id)) {
      this.applyFailsDirty.add(collection);
    }
  }

  /** R9-595 — write `collection`'s `applyFails` under `uid`. Whether it
   *  reached the disk (nothing to write counts as reached). */
  private async saveApplyFails(
    collection: string,
    uid: string | null,
  ): Promise<boolean> {
    if (!uid || this.applyFailsUnread.has(collection)) return true;
    const fails = Object.fromEntries(this.applyFails.get(collection) ?? []);
    this.applyFailsDirty.delete(collection);
    try {
      const key = applyFailsStorageKey(collection, uid);
      if (Object.keys(fails).length === 0) {
        await AsyncStorage.removeItem(key);
      } else {
        await AsyncStorage.setItem(key, JSON.stringify(fails));
      }
      return true;
    } catch (err) {
      this.applyFailsDirty.add(collection);
      logger.warn('SyncEngine: failed to persist the docs that fail to apply', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * R9-126 (1) / R9-198 — a queued write of `collection` waits until the
   * collection's listener has applied the server's first snapshot of this
   * session, and read the held docs that snapshot said nothing of (R9-164).
   * Pushed before (the flush of NetInfo ran before `onSnapshot`, and the one
   * of `start()` before the first delivery), the SDK showed that write on top
   * of the cloud's copy and never delivered the copy: a newer one of the other
   * device was lost under it (the cloud and this phone kept the old edit, the
   * other phone the new one, for good), and a held conflict settled without
   * the user choosing. Applied first, LWW takes the newer copy and the write
   * leaves the queue (`dropQueuedOlderThan`), or the conflict shows again.
   * The same wait as the initial bulk push (`serverSync`), with no deadline
   * either: offline the queue waited already, and the server's snapshot and
   * the ack of a write need the same connection.
   * R9-126 — and not only for the first snapshot: each time the listener's
   * view goes back to the cache after the server (a reconnection within the
   * session), the collection waits again until the server's next snapshot is
   * applied, for the same reason and with no deadline either (see the
   * listener in `attachListener`). A flush that had already taken its photo
   * of the queue asks again before each push.
   * Nothing waits where there is nothing to wait for: a collection with no
   * adapter (an entry goes up by its path, R9-615), or a listener that failed
   * (it never waits again) or could not be attached. Each session waits anew
   * (`stop()` drops the map).
   */
  private awaitsServer(collection: string): boolean {
    if (!this.adapters.has(collection)) return false;
    return this.serverSync.get(collection)?.caughtUp !== true;
  }

  private upsertQueueEntry(entry: PendingWrite): void {
    // R9-205 — see `intend`.
    this.intents.noteQueued(entry.uid, entry.collection, entry.id);
    // R9-22 — the dedupe key includes the uid. Two accounts on one phone can
    // legitimately hold a pending write for the SAME (collection, id): the
    // memoryCards id is the verseKey and the highlights id is the verseId,
    // both stable across users, so Juan 3:16 collides between Ana and Beto.
    // R9-212 / R9-254 — see `queueTouched`.
    if (this.queueUnread || !this.queueHydrated) {
      this.queueTouched.add(
        `${entry.uid}\u0000${suppressKey(entry.collection, entry.id)}`,
      );
    }
    const idx = this.queue.findIndex(
      e =>
        e.uid === entry.uid &&
        e.collection === entry.collection &&
        e.id === entry.id,
    );
    if (idx >= 0) {
      // Replace existing pending write — newer wins. R9-193 — carrying the
      // clocks of the ones it replaces (see `PendingWrite.own`).
      const prev = this.queue[idx];
      // R9-810 — and `over`, when the new one brings none: it was made on
      // top of the write it replaces, itself made on top of that copy.
      const prevOver = overOf(prev);
      this.queue[idx] = {
        ...entry,
        own: withStamp(ownOf(prev), updatedAtOf(prev.data)),
        ...(overOf(entry) === undefined && prevOver !== undefined
          ? {over: prevOver}
          : {}),
      };
    } else {
      // R9-194 — see `recentAcked`: the last write the server took.
      const acked = this.recentAcked.get(
        `${entry.uid}\u0000${suppressKey(entry.collection, entry.id)}`,
      );
      this.queue.push(
        acked && acked.length > 0
          ? {...entry, own: [acked[acked.length - 1]]}
          : entry,
      );
      // R9-217 — a doc in conflict keeps the clocks the server took in
      // `ownStamps`, not there: the entry carries the last one too. With the
      // table unreadable all session (R9-208) it is the one disk that clock
      // reaches, and without it the cloud's copy of that write showed «mine»
      // against «mine» on the next start, the edit still waiting.
      // R9-226 — by the account the map belongs to (`ownStampsUid`), not by
      // the doc being a conflict of this session: an edit of the same account
      // written after a `stop()`, before the attach, found no conflict (the
      // sets go with the session) and left that clock behind, and the attach
      // then replaced the map with the table. Another account's map, never.
      const stamps =
        this.ownStampsUid.get(entry.collection) === entry.uid
          ? this.ownStamps.get(entry.collection)?.get(entry.id)
          : undefined;
      if (stamps && stamps.length > 0) {
        const pushed = this.queue[this.queue.length - 1];
        this.queue[this.queue.length - 1] = {
          ...pushed,
          own: withStamp(ownOf(pushed), stamps[stamps.length - 1]),
        };
      }
    }
    // R9-29 — inside `queueWrites`, once at the end (see there).
    if (this.batching > 0) return;
    this.updateState({pendingWrites: this.pendingForActiveUid()});
    void this.persistQueue();
  }

  // ---------- private: periodic flush (Sprint 47) ----------

  private startPeriodicFlush(): void {
    if (this.flushTimer) return;
    const timer = setInterval(() => {
      if (this.uid && this.state.isOnline && this.queue.length > 0) {
        void this.flush();
      }
    }, FLUSH_INTERVAL_MS);
    // In Node (jest) the timer would keep the process alive; unref so the
    // test runner exits cleanly. React Native's setInterval returns a number
    // with no unref — the optional chaining no-ops there.
    (timer as unknown as {unref?: () => void}).unref?.();
    this.flushTimer = timer;
  }

  private stopPeriodicFlush(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  // ---------- private: NetInfo ----------

  private subscribeNetInfo(): void {
    if (this.netUnsub) return;
    const netInfo = getNetInfo();
    if (!netInfo) return;
    // Initial fetch so isOnline reflects reality before the first event.
    netInfo
      .fetch()
      .then(s => {
        this.updateState({isOnline: isStateOnline(s)});
        if (isStateOnline(s)) void this.flush();
      })
      .catch(() => undefined);
    this.netUnsub = netInfo.addEventListener(state => {
      const next = isStateOnline(state);
      const wasOffline = !this.state.isOnline;
      this.updateState({isOnline: next});
      if (next && wasOffline) {
        // Just came back online — try to drain the queue.
        void this.flush();
      }
    });
  }

  // ---------- private: firestore listeners ----------

  private async attachListener(adapter: AnyAdapter): Promise<void> {
    if (!this.uid) return;
    if (this.unsubs.has(adapter.collection)) return; // already attached
    const fn = getFirestore();
    if (!fn) return; // module unavailable — engine is a no-op
    const uidAtAttach = this.uid;
    let collectionRef: CollectionRef;
    try {
      collectionRef = fn().collection(
        `users/${uidAtAttach}/${adapter.collection}`,
      );
    } catch (err) {
      logger.error(
        'SyncEngine: failed to resolve firestore collection',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'SyncEngine', collection: adapter.collection},
      );
      // R9-198 — no listener this session: what the collection has queued
      // waits for none (see `awaitsServer`), and goes up as before.
      const none = newServerSync(false);
      none.caughtUp = true;
      none.down = true;
      none.settle('error');
      this.serverSync.set(adapter.collection, none);
      return;
    }

    // Quota hardening — filter the live listener to docs changed at or
    // after our persisted cursor (minus the clock-skew safety margin —
    // see CURSOR_SAFETY_MARGIN_MS) instead of the whole collection. A
    // cursor-less collection (new user, new device, or a collection this
    // uid has never synced before) defaults to 0, so `where('updatedAt',
    // '>=', 0)` matches everything — the first attach still pulls full
    // history, exactly as before this change.
    const cursor = await this.loadCursor(adapter.collection, uidAtAttach);
    const lowestUnsettled = await this.loadUnsettled(
      adapter.collection,
      uidAtAttach,
    );
    // R9-205 — before a copy of the cloud can change a row (see `intend`).
    const settling = this.resolveIntents(adapter, uidAtAttach);
    if (settling) await settling;
    // stop() (sign-out/deleteAccount, or a uid change) can land while the
    // AsyncStorage reads above are in flight. Attaching anyway would put a
    // live listener into `unsubs` for an engine that's supposed to be
    // stopped — exactly the listener the ordering fix in
    // AuthContext.signOut exists to prevent, just via a different path.
    //
    // R9-37 — and the «already attached» check above ran BEFORE these awaits:
    // a second attach of the same collection could pass it too, and the later
    // `unsubs.set` dropped the first listener's unsub, leaving it open and out
    // of reach of `stop()` and `unregister()`. So it is checked again here,
    // after the last await; from
    // here to `unsubs.set` nothing awaits, so the first attach to get here
    // wins and the rest return. That covers `stop()` + `start()` of the same
    // uid too (the cold-start flicker of SyncEngineContext), which the uid
    // check above cannot tell apart. And an adapter unregistered (or replaced)
    // while its attach waited gets no listener.
    if (this.uid !== uidAtAttach) return;
    if (this.adapters.get(adapter.collection) !== adapter) return;
    if (this.unsubs.has(adapter.collection)) return;
    // R9-39 / R9-106 — and never past a doc this device has not settled
    // yet, whatever other docs moved the cursor since: a pending conflict
    // must come back after a restart to be detected again, and a skipped
    // doc to be applied at last. `-1` keeps the held doc itself at/above
    // the floor; with nothing held this is `cursor` (Infinity - 1).
    const floorCursor = Math.min(cursor, lowestUnsettled - 1);
    const queryFloor = Math.max(0, floorCursor - CURSOR_SAFETY_MARGIN_MS);
    let query: Query = collectionRef;
    try {
      query = collectionRef.where('updatedAt', '>=', queryFloor);
      this.queryFloors.set(adapter.collection, queryFloor);
    } catch (err) {
      this.queryFloors.set(adapter.collection, 0);
      // Defensive fallback — prefer an unfiltered (more expensive but
      // never wrong) listener over not syncing this collection at all.
      logger.warn('SyncEngine: where() query build failed, using no filter', {
        component: 'SyncEngine',
        collection: adapter.collection,
        error: err instanceof Error ? err.message : String(err),
      });
      query = collectionRef;
    }

    const lookup = (docId: string) => collectionRef.doc(docId).get();
    // R9-164 — the held docs this attach starts with, and which of them the
    // listener has said anything of. Each one sits at/above the floor (see
    // above), so the server's first snapshot names every one the cloud still
    // has there. One it says nothing of by then was deleted, or rewritten
    // below the floor, while no listener was there to see it leave (the app
    // closed while another phone restored a backup, a `deleteAccount` that
    // erased the cloud and then failed, a `stop()` during the read of its
    // `removed`): no delivery ever settles it, and it pinned the floor for
    // good. The ones the attach reads anyway (R9-186) are left to that read.
    const heldAtAttach = [...(this.unsettled.get(adapter.collection) ?? [])]
      .filter(([, h]) => !h.reread)
      .map(([id]) => id);
    const told = new Set<string>();
    // R9-126 option E — this listener's wait for the server. A re-attach in
    // the same session replaces the old one: a bulk push waiting on it takes
    // the collection to its retry list (R9-257).
    const sync = newServerSync(this.bulkClocksWanted);
    this.serverSync.get(adapter.collection)?.settle('error');
    this.serverSync.set(adapter.collection, sync);
    // R9-126 — whether the view is back in the cache after the server, and
    // how many times it went back (see the listener below).
    let cached = false;
    let drops = 0;
    // R9-198 — what this collection has queued may go up (see `awaitsServer`).
    // R9-126 — `at`: the drops when it was queued in the chain. One queued
    // behind a batch before the view went back to the cache let the queue go
    // ahead of the server's next batch.
    const caughtUp = (at = drops) => {
      if (sync.caughtUp || at !== drops) return;
      sync.caughtUp = true;
      void this.flush();
    };
    // A listener that failed, or was replaced, has nothing left to wait for.
    // R9-126 — that includes a wait for the server after the cache, when
    // `done` had already settled with the first one. `failed` — and it never
    // waits again. The SDK delivers nothing more after the error, but a
    // snapshot can still reach this callback after it (read in the bridge,
    // not measured on a device: RNFirebase serialises each snapshot apart
    // and sends the error at once, and JS keeps the subscription). A
    // `fromCache: true` among those reopened the wait with no `false` left
    // to close it: what the collection queued from then on stayed there for
    // the rest of the session (revS2).
    let failed = false;
    const release = () => {
      failed = true;
      cached = false;
      caughtUp();
    };
    void sync.done.then(result => {
      if (result === 'error') release();
    });
    const off = query.onSnapshot(
      // R9-126 option E — with metadata changes the step from the cache to
      // the server raises an event even when no doc changed (an account with
      // nothing in the cloud, linked offline; a collection cached from an
      // earlier session). `docChanges()` without options leaves out the
      // metadata-only changes, so those events reach `handleSnapshot` with
      // no change and end at its first line. No read is billed for them.
      {includeMetadataChanges: true},
      snapshot => {
        // R9-175 — one batch at a time per collection. Batches share the
        // cursor: while one waited (the read of a `removed`, a `getLocal`), a
        // later one ran whole and moved the cursor past the changes the first
        // had not applied yet, and if the first was then cut short (`stop()`,
        // the process dying) those changes stayed below every future floor.
        // The session is the one the batch ARRIVED in, not the one it starts
        // in: a batch that waited in the chain across a `stop()` belongs to
        // the account that received it (R9-153).
        const changes = snapshot.docChanges();
        const session = this.flushSession;
        const uid = this.uid;
        // R9-220 / R9-222 — see `noteArrived`.
        for (const change of changes) {
          this.noteArrived(uid, adapter.collection, change);
        }
        if (heldAtAttach.length > 0) {
          for (const change of changes) told.add(fromDocId(change.doc.id));
        }
        // R9-126 option E — the view's clocks, cache included: once the view
        // is in sync with the server, it IS the server's (a doc the server no
        // longer has leaves it as a `removed`).
        if (sync.clocks) {
          for (const change of changes) {
            const id = fromDocId(change.doc.id);
            const data = change.type === 'removed' ? null : change.doc.data();
            if (data) sync.clocks.set(id, updatedAtOf(data));
            else sync.clocks.delete(id);
          }
        }
        this.enqueueSnapshot(adapter.collection, () =>
          this.handleSnapshot(adapter, changes, lookup, session, uid),
        );
        // R9-126 option E — the first snapshot from the server, once applied
        // (the chain runs it after this batch, R9-175). One from the cache
        // does not count: offline, or with the collection cached, the SDK
        // delivers the cache first, without the newer copy of the cloud.
        if (!sync.serverSeen && snapshot.metadata?.fromCache !== true) {
          sync.serverSeen = true;
          this.enqueueSnapshot(adapter.collection, async () =>
            sync.settle('server'),
          );
          // R9-164 — the held docs the server's first snapshot said nothing
          // of (see `heldAtAttach`) are read, as the `removed` that left them
          // would have been. After this batch, in the same chain: what it
          // settled or held is already in the set. Only from the server: an
          // offline cache that lacks a doc proves nothing.
          if (heldAtAttach.length > 0) {
            this.enqueueSnapshot(adapter.collection, async () => {
              const unheard = heldAtAttach.filter(
                id =>
                  !told.has(id) &&
                  this.unsettled.get(adapter.collection)?.has(id) === true,
              );
              if (unheard.length === 0) return;
              await this.handleSnapshot(
                adapter,
                unheard.map(
                  id =>
                    ({
                      type: 'removed',
                      doc: {
                        id: toDocId(id),
                        exists: false,
                        data: () => undefined,
                      },
                    }) as unknown as DocumentChange,
                ),
                lookup,
                session,
                uid,
                true,
              );
            });
          }
          // R9-198 — and only now what this collection has queued goes up:
          // after that batch and after those reads, in the same chain.
          const at = drops;
          this.enqueueSnapshot(adapter.collection, async () => caughtUp(at));
        } else if (snapshot.metadata?.fromCache === true) {
          // R9-126 — a reconnection within the session: past the server, the
          // view went back to the cache. Mostly the connection dropped: when
          // it came back, the flush of NetInfo pushed what was queued before
          // the server's snapshot arrived; the SDK showed that write on top
          // of the cloud's copy and never delivered the newer one of the
          // other device (the cloud and this phone kept the old edit, the
          // other phone the new one), as with the first snapshot (R9-198).
          // So the queue waits for the server again. Told by the SDK, not by
          // NetInfo: a drop the SDK did not notice raises no new snapshot
          // from the server, and waiting on one would hold the queue for
          // nothing. It also comes ONLINE (a doc in limbo, a target reset;
          // revS): this collection's queue then waits for the `false` that
          // closes it, and if none comes this session it goes up at the next
          // start (the queue is on disk), like a start that only sees the
          // cache. `serverSeen`: the cache a start delivers first is not a
          // drop (with it, the drop after the server went unnoticed: F9).
          // `failed`: nor is one that comes after the error (see `release`).
          if (sync.serverSeen && !cached && !failed) {
            cached = true;
            drops += 1;
            sync.caughtUp = false;
          }
        } else if (cached) {
          // R9-126 — the server again: its batch first, then the queue, in
          // the same chain (a newer copy of the other device's is applied,
          // and the older queued write leaves the queue, option C).
          cached = false;
          const at = drops;
          this.enqueueSnapshot(adapter.collection, async () => caughtUp(at));
        }
      },
      err => {
        // AuthContext.signOut/deleteAccount call stop() synchronously
        // before the Auth token is invalidated, but react-native-firebase's
        // native unsubscribe isn't guaranteed to land before an in-flight
        // listen stream observes the now-invalid token — a stray
        // permission-denied can still reach this callback a beat after
        // teardown. This listener no longer being the one the engine waits
        // on for its collection is how we tell that apart from a genuine
        // permission problem on a listener we still consider active: only
        // THIS specific case is downgraded, not permission-denied errors in
        // general.
        //
        // R9-198 — told by the listener's own `sync`, not by `unsubs` holding
        // the collection. An error raised INSIDE `onSnapshot` came before
        // `unsubs.set` below: it was taken for one after teardown, the wait
        // never ended, and what the collection had queued stayed there for the
        // whole session with no error shown. And `unsubs` holds the collection
        // again once the next session attaches: the last session's late error
        // was taken for one of the new listener.
        if (this.serverSync.get(adapter.collection) !== sync) {
          logger.warn('SyncEngine: snapshot error after teardown (ignored)', {
            component: 'SyncEngine',
            collection: adapter.collection,
            error: err.message,
          });
          return;
        }
        logger.error('SyncEngine: snapshot error', err, {
          component: 'SyncEngine',
          collection: adapter.collection,
        });
        this.updateState({lastError: err.message});
        // R9-941 (S233) — see `down`.
        sync.down = true;
        // R9-126 option E — a listener that failed delivers nothing more: a
        // bulk push waiting on it takes the collection to its retry list.
        sync.settle('error');
        // R9-126 — and a queue waiting for the server after the cache goes.
        release();
      },
    );
    this.unsubs.set(adapter.collection, off);

    // R9-186 — the held conflicts whose `removed` could not be read: no query
    // delivers them again, so the attach reads them, as the `removed` that
    // left them would have. A read that fails again keeps them for the next.
    const reread = [...(this.unsettled.get(adapter.collection) ?? [])]
      .filter(([, h]) => h.reread)
      .map(([id]) => id);
    if (reread.length > 0) {
      const changes = reread.map(
        id =>
          ({
            type: 'removed',
            doc: {id: toDocId(id), exists: false, data: () => undefined},
          }) as unknown as DocumentChange,
      );
      const session = this.flushSession;
      this.enqueueSnapshot(adapter.collection, () =>
        this.handleSnapshot(adapter, changes, lookup, session, uidAtAttach),
      );
    }
    // R9-595 — the docs set aside (see `applyFails`): the floor is past them,
    // so the attach reads each one, once, and tries its copy again. As the
    // held docs the server did not name (`unheard`, R9-164): a failed read
    // leaves the doc set aside, and one gone from the cloud keeps its local
    // copy.
    const parked = [...(this.applyFails.get(adapter.collection) ?? [])]
      .filter(
        ([id, f]) =>
          f.parked === true &&
          this.unsettled.get(adapter.collection)?.has(id) !== true,
      )
      .map(([id]) => id);
    if (parked.length > 0) {
      const changes = parked.map(
        id =>
          ({
            type: 'removed',
            doc: {id: toDocId(id), exists: false, data: () => undefined},
          }) as unknown as DocumentChange,
      );
      const session = this.flushSession;
      this.enqueueSnapshot(adapter.collection, () =>
        this.handleSnapshot(
          adapter,
          changes,
          lookup,
          session,
          uidAtAttach,
          true,
        ),
      );
    }
  }

  /**
   * R9-175 — run `batch` after every batch of `collection` already queued.
   * The chain lives on the engine, not on the listener: a re-attach within the
   * same session (`unregister` + `register`) keeps waiting behind the old
   * listener's batch still in flight. `stop()` drops the chains, so the next
   * session never waits behind the last one's (the engine's chains only: see
   * `stop()`).
   *
   * R9-187 — the `.catch` is unreachable today (`handleSnapshot` keeps all it
   * does inside its own `try`) and stays for what it costs to lose it: a
   * rejected tail runs no later batch, so the collection would stop syncing
   * until `stop()`, without a word.
   */
  private enqueueSnapshot(
    collection: string,
    batch: () => Promise<void>,
  ): void {
    const tail = this.snapshotTails.get(collection) ?? Promise.resolve();
    const next = tail.then(batch).catch(err => {
      logger.error(
        'SyncEngine: snapshot batch threw outside its own guard',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'SyncEngine', collection},
      );
    });
    this.snapshotTails.set(collection, next);
  }

  private async handleSnapshot(
    adapter: AnyAdapter,
    changes: DocumentChange[],
    lookup: (docId: string) => Promise<DocumentSnapshot>,
    session: number,
    uid: string | null,
    /** R9-164 — the held docs the server's first snapshot said nothing of
     *  (see `heldAtAttach`): `removed` made up by the attach, not a delete. */
    unheard = false,
    /** R9-657 — the held docs a batch did not read behind a read that ran
     *  out of time, now that it is back (see `lateLookups`). */
    secondRound = false,
    /** R9-941 (S233) — a copy one read of the doc brought (`readDenied`),
     *  not the listener: it does not move the cursor (see below). */
    pointRead = false,
  ): Promise<void> {
    if (changes.length === 0) return;
    // R9-153 — the session this batch belongs to, like `flush()`'s. Every
    // `await` below can come back after `stop()`, and whatever ran after it ran
    // in the NEXT account's session: a conflict recorded here was inherited by
    // whoever signed in (`stop()` clears `this.conflicts`, `start()` does not),
    // and resolving it wrote this account's cloud copy into theirs; and
    // `advanceCursor` wrote this batch's max under THEIR cursor key and
    // in-memory cache, so their first attach started from this account's floor
    // and never pulled their own older docs (R9-122.4). From the first `await`
    // that comes back in another session the batch ends: no conflict, no
    // cursor, no state. What it had not applied yet is not lost: the batches
    // of a collection run one at a time (R9-175), and a conflict resolved
    // meanwhile moves the cursor in that same chain (R9-183), so nothing moved
    // the cursor past it meanwhile, and the owner's next attach delivers it
    // again. One exception: a `removed` (the doc left the query, and no attach
    // delivers it again: R9-164). A held one is read by the owner's next
    // attach instead (see `heldAtAttach`).
    //
    // R9-175 — `session` is the one the batch ARRIVED in (see
    // `attachListener`): a batch that waited in the chain across a `stop()` is
    // over before it starts.
    const isCurrent = () => session === this.flushSession;
    if (!isCurrent()) return;
    // R9-39 / R9-106 — `uid` is the one whose `unsettled` set this batch
    // writes: the batch's own, captured with its session, never "whoever is
    // signed in by the time the write runs".
    // Quota hardening — highest `updatedAt` observed in THIS batch, used
    // to advance the collection's sync cursor once we're done. Tracked
    // regardless of whether a change was actually applied locally: this
    // must also advance for LWW-ignored "echoes" of this device's own
    // writes (queueWrite triggers the same listener), or every reattach
    // would keep re-reading docs we already know about. See the
    // CURSOR_SAFETY_MARGIN_MS comment for why "advance the cursor" and
    // "never lose a change" aren't in tension here.
    let maxSeenUpdatedAt = 0;
    // R9-39 / R9-106 — the docs this batch holds back or settles. Every
    // change below happens after an `isCurrent()` check, so it is always
    // this session's set.
    let unsettledChanged = false;
    // R9-595 — the docs this batch set aside, with the copy that failed.
    const parkedNow: Array<[string, unknown]> = [];
    const hold = (
      id: string,
      updatedAt: unknown,
      conflict = false,
      reread = false,
    ) => {
      if (typeof updatedAt !== 'number') return;
      const held = this.unsettledOf(adapter.collection);
      const prev = held.get(id);
      // R9-160 — a conflict stays one until it settles: a later skip of the
      // same doc (R9-46) does not make it forget.
      const next = {
        updatedAt,
        conflict: conflict || prev?.conflict === true,
        reread,
      };
      if (
        prev?.updatedAt === next.updatedAt &&
        prev.conflict === next.conflict &&
        (prev.reread === true) === next.reread
      ) {
        return;
      }
      held.set(id, next);
      unsettledChanged = true;
    };
    const settle = (id: string) => {
      if (this.releaseHeld(adapter.collection, id)) {
        unsettledChanged = true;
      }
      // R9-193 — its own stamps go with it, unless its conflict still waits
      // in memory (a real delete settles the mark: R9-160).
      if (
        !this.conflicts.some(
          c => c.collection === adapter.collection && c.docId === id,
        )
      ) {
        this.forgetOwnStamps(adapter.collection, id);
      }
    };
    // R9-645 — a read of this batch got no answer within the deadline. The
    // held docs after it in the batch are not read: each one waited its own
    // deadline, one after another (the docs an attach reads, R9-164 and
    // R9-186: N x 60 s with the batches behind waiting), and behind a read
    // that does not come back the next ones do not either (one executor on
    // RNFirebase, R9-177). They count as a failed read at once: each stays
    // held (R9-186, R9-646). Only held ones: any other doc's failed read
    // settles it for good, so its read is still tried. Only on the deadline:
    // a read that was rejected had an answer, and says nothing of the next.
    let lookupTimedOut = false;
    // R9-657 — the reads of this batch that ran out of time, and the held
    // docs not read behind them. Left to the next attach, a read that came
    // back late (the first of a start, while the connection comes up) kept
    // the ones behind it from coming down at all: only `start()` attaches,
    // and there the same first doc was slow again. Once those reads are back
    // the ones behind are read, in one more batch of this collection's chain:
    // the same changes, and whether each is still held is asked when it runs.
    // The read that ran out is not tried again (its answer is dropped, as
    // before R9-645; the next attach reads it), and that batch starts no
    // other (`secondRound`): two deadlines per batch at most, and what it
    // skips waits for the next attach. A read that never comes back starts
    // nothing, as in R9-645.
    const lateLookups: Array<Promise<unknown>> = [];
    const notRead: DocumentChange[] = [];
    try {
      for (const change of changes) {
        // Decode the Firestore doc id back to the logical id (see toDocId):
        // a memoryCards/reviewEvents id carries "/" which we store as "~".
        const id = fromDocId(change.doc.id);
        let data = change.doc.data();
        // R9-182 — a write the flush just dropped: its take-back, if it is a
        // `removed`, is treated below like a write still queued. Any delivery
        // of the doc other than that write's own echo ends the wait.
        const droppedKey = `${uid}\u0000${suppressKey(adapter.collection, id)}`;
        const droppedAt = this.droppedAwaitingRevert.get(droppedKey);
        const leftQuery = change.type === 'removed' || !data;
        if (
          droppedAt !== undefined &&
          (leftQuery ||
            updatedAtOf(data as {updatedAt?: unknown}) !== droppedAt)
        ) {
          this.droppedAwaitingRevert.delete(droppedKey);
        }
        const justDropped = droppedAt !== undefined && leftQuery;
        // R9-197 — a read found the other device's copy of a held conflict
        // while a write of this device waits (see below): nothing is applied.
        let ownQueued = false;
        if (leftQuery) {
          // R9-124 — under the `where('updatedAt', '>=', floor)` listener,
          // `removed` means the doc LEFT the query, not that it was deleted:
          // a rewrite with an OLDER `updatedAt` (a restored backup, the other
          // device's clock) drops below the floor and arrives as `removed`.
          // Measured on the native Android SDK (S26): a real delete arrives
          // the same way, both carrying the doc's last matching version, so
          // only a read tells them apart. The read writes nothing local: it
          // stays outside `withLocalWriteSuppressed`, so an edit of this doc
          // meanwhile is still queued.
          let current: DocumentSnapshot | null = null;
          // R9-645 — see `lookupTimedOut`.
          const skipped =
            lookupTimedOut && this.unsettledOf(adapter.collection).has(id);
          if (skipped) notRead.push(change);
          let reading: Promise<DocumentSnapshot> | null = null;
          try {
            // R9-175 — with the batches in a chain, a read that never came
            // back would hold every later batch of this collection until
            // `stop()`. Past the deadline it counts as a failed read; its
            // answer, if it ever comes, is dropped.
            if (!skipped) {
              reading = lookup(change.doc.id);
              current = await withDeadline(reading, this.lookupTimeoutMs);
            }
          } catch (err) {
            if (err instanceof Error && err.name === DEADLINE_ERROR_NAME) {
              lookupTimedOut = true;
              // R9-657 — see `lateLookups`.
              if (reading) lateLookups.push(reading);
            }
            logger.warn(
              'SyncEngine: could not tell a removed doc from a deleted one — ' +
                'leaving the local copy alone',
              {
                component: 'SyncEngine',
                collection: adapter.collection,
                id,
                error: err instanceof Error ? err.message : String(err),
              },
            );
          }
          // R9-153 — the read is an `await` like any other.
          if (!isCurrent()) return;
          // R9-669 — what follows decides on this device's store and queue
          // (a write still queued, the delete of the local copy): not while a
          // restore replaces them. Its rows are queued by the time it is over.
          if (this.restoreGate) {
            while (this.restoreGate) await this.restoreGate;
            if (!isCurrent()) return;
          }
          // R9-186 — the read failed or timed out, and the doc is a held
          // conflict. Settled, its mark left disk: the doc is out of the query,
          // nothing delivers it again, and after a restart the conflict was
          // gone. Kept as it is, it held the floor down for good instead
          // (R9-164): no delivery ever settles it. So it keeps its mark and the
          // next attach reads it again, first thing (since R9-164 a held doc
          // the server does not name is read too, but only after the server's
          // first snapshot).
          if (!current && this.isHeldConflict(adapter.collection, id)) {
            hold(
              id,
              this.unsettledOf(adapter.collection).get(id)?.updatedAt,
              true,
              true,
            );
            continue;
          }
          // R9-164 — a held doc the server's first snapshot said nothing of
          // stays held as it is when its read fails: the next attach reads it
          // again. Settled, a skipped doc whose copy is below the floor was
          // never applied. A read that fails every time leaves the floor where
          // it was before R9-164, at one read per attach.
          // R9-646 — and so does a held doc whose `removed` came through the
          // live listener: the same doc, the same failed read. Settled here
          // (below), the floor moved on, and a doc of the other device this
          // one had skipped never came down. Before the branch of a write
          // still queued, like the unheard ones: that write's echo settles
          // it, or the next attach's read does.
          if (
            !current &&
            (unheard || this.unsettledOf(adapter.collection).has(id))
          ) {
            continue;
          }
          const currentData = current?.exists ? current.data() : undefined;
          // R9-238 — the read found a copy of the other device: it retires
          // this device's clocks of the doc, like one delivered (see
          // `retireOwn`). The read sees the SDK's view, with this device's
          // writes in flight on top (R9-179), so that copy came after every
          // write of the doc the server had taken. Not when it is this
          // device's own (R9-190: a backup of the user's, the write queued).
          if (
            currentData &&
            !this.isOwnCopy(uid, adapter.collection, id, currentData)
          ) {
            this.retireOwn(uid, adapter.collection, id, currentData);
          }
          // R9-176 / R9-178 — a write of this device to the doc still waits in
          // the queue: an edit or a delete made during the read, or the
          // resolution of its conflict (keepMine, merge, keepTheirs when it
          // pushes). It lands after whatever the read found, so that answer is
          // already stale: applied, it deleted the edit, revived the deleted
          // doc, or undid what the user had just kept. On RNFirebase the read
          // and the writes share one executor (R9-177): a write made during the
          // read is not even issued before the read is back, so it is always
          // still queued here.
          //
          // R9-185 — the answer is not applied, but a held conflict keeps its
          // mark, moved to the copy the read found: the write's echo never
          // moves the mark (R9-181), and the rejection that takes the echo back
          // re-delivers nothing (the doc stays out of the query). Settled here,
          // the mark left disk for as long as the write waited, and a restart
          // meanwhile lost the conflict: the write then kept «mine» without
          // the user choosing, or, dropped (R9-33), left the cloud and this
          // phone apart. Any other doc is settled: the write lands after
          // whatever was held.
          //
          // R9-190 — only a copy of the OTHER device carries the mark. When the
          // copy found is this device's own (the queued write itself, or one
          // the server already took: the user restored their own backup, whose
          // echo left the query), moving the mark to it made a restart show
          // «mine» against «mine» (`remoteTs === heldAt`, R9-181), and keeping
          // «theirs» there dropped the newer edit. It is settled, as before
          // R9-185. As far as `isOwnCopy` can tell (R9-230): a session that
          // could not read the own stamps (R9-208) takes one of its own for
          // the other's and moves the mark to it; once the stamps are read,
          // it settles by LWW (R9-219).
          //
          // R9-192 — the conflict still waiting in memory shows that copy as
          // «theirs» too. It kept showing the one the mark had just left, a
          // copy the cloud no longer has: keepTheirs then pushed it back over
          // the other device's (the write in the queue makes it push).
          // R9-595 — not a write that waits for the copy it lost to (see
          // `losesToUnapplied`): it does not land after that copy, so the copy
          // is tried here.
          if (
            justDropped ||
            (this.hasQueuedWrite(uid, adapter.collection, id) &&
              !this.queuedLosesToUnapplied(uid, adapter.collection, id))
          ) {
            if (
              currentData &&
              this.isHeldConflict(adapter.collection, id) &&
              !this.isOwnCopy(uid, adapter.collection, id, currentData)
            ) {
              hold(id, currentData.updatedAt, true);
              // R9-197 — after a restart no conflict of the doc waits in
              // memory: the mark moved, nothing showed the conflict, and the
              // write's echo then settled it by LWW (it is the local copy, not
              // the mark) before the user chose, as before R9-185. The read
              // goes on, and the held-conflict branch records it (an older
              // copy, not this device's own); nothing of it is applied
              // (`ownQueued`).
              if (
                this.conflicts.some(
                  c => c.collection === adapter.collection && c.docId === id,
                )
              ) {
                this.refreshTheirs(
                  adapter,
                  id,
                  currentData as SyncEntity<Record<string, unknown>>,
                );
                continue;
              }
              ownQueued = true;
            } else {
              settle(id);
              continue;
            }
          }
          if (current && !currentData) {
            // Deleted for real (rare — we soft-delete via tombstone). No
            // timestamp to advance the cursor by — safe to skip: a doc that
            // no longer exists can never be re-delivered by a reattach.
            // R9-160 — unless its conflict waits for the user: then the doc
            // takes nothing from the remote side, a delete included. Held
            // covers the ones in memory too (R9-65 holds each one as soon as
            // it is recorded) and the ones from before a restart.
            // R9-164 — nor a doc read because the server said nothing of it:
            // gone while no listener was there, it is released and its local
            // copy stays, as a doc deleted from the cloud with the app closed
            // does when nothing holds it (a `deleteAccount` that erased the
            // cloud and failed deleted the user's rows otherwise).
            if (!unheard && !this.isHeldConflict(adapter.collection, id)) {
              // R9-128 — the adapter rejects when the delete did not reach
              // disk. Thrown from here, it ended the batch: the docs after
              // this one were never applied, and the next batch moved the
              // cursor past them. The doc itself is settled below, as before:
              // it is gone from the cloud, so no query delivers it again, and
              // a mark held for it would cost a read on every attach (before
              // R9-164 it pinned the floor; R9-195).
              // R9-669 — not while a restore replaces the local store.
              try {
                await this.outsideRestore(isCurrent, () =>
                  this.withLocalWriteSuppressed(adapter.collection, id, () =>
                    adapter.applyRemoteDelete(id),
                  ),
                );
              } catch (err) {
                logger.warn(
                  'SyncEngine: applying a remote delete failed — the local ' +
                    'copy stays',
                  {
                    component: 'SyncEngine',
                    collection: adapter.collection,
                    id,
                    error: err instanceof Error ? err.message : String(err),
                  },
                );
              }
              if (!isCurrent()) return;
            }
          }
          if (!currentData) {
            // Deleted, or unreadable and not held (a held doc whose read
            // failed is kept: see above, R9-164 and R9-646): no delivery will
            // ever come back to settle it.
            settle(id);
            // R9-595 — read, and gone from the cloud: nothing left to apply.
            if (current) {
              // S198 — a write that waited for the copy that failed (see
              // `losesToUnapplied`) lost to it: LWW took that copy, and the
              // cloud deleted it after. Freed with the record, it went up and
              // revived the deleted doc with an old version. It leaves the
              // queue, as when that copy applies (R9-126 option C), and the
              // give-up counter says so (R9-33): it never reaches the cloud.
              if (this.queuedLosesToUnapplied(uid, adapter.collection, id)) {
                const failed = this.applyFails.get(adapter.collection)?.get(id);
                // Counted before the drop issues its write of the queue.
                this.queueDrops++;
                this.dropQueuedOlderThan(adapter.collection, id, {
                  updatedAt: failed?.at,
                });
                void this.recordDroppedWrite();
              }
              // S198 — not with the queue unread (R9-212): that write may be
              // on disk, not in memory yet. Forgotten, it joined unheld, went
              // up and revived the doc. Kept, the write waits when it joins,
              // and the next attach reads the doc again and drops it: set
              // aside, so it does (a held doc is no longer held: settled).
              const record = this.applyFails.get(adapter.collection)?.get(id);
              if (!this.queueUnread) {
                this.forgetApplyFailure(adapter.collection, id);
              } else if (record && !record.parked) {
                this.applyFails
                  .get(adapter.collection)
                  ?.set(id, {...record, parked: true});
                this.applyFailsDirty.add(adapter.collection);
              }
            }
            continue;
          }
          // Still there: a change like any other, with the doc as it is NOW —
          // exactly what an unfiltered listener would have delivered. Held or
          // settled below by what applying it does, never blindly: a held
          // conflict keeps its mark (R9-160) and is held at its new
          // `updatedAt`. After a restart the floor drops to it, the doc is
          // delivered once more, and `applyRemoteChange` shows the conflict
          // again even though that copy is older than the local one (R9-164,
          // R9-181), unless it is this device's own (R9-193, R9-196).
          data = currentData;
        }
        const remote = data as SyncEntity<Record<string, unknown>>;
        const remoteChange: RemoteChange<Record<string, unknown>> = {
          id,
          data: remote,
          deleted: remote.deleted === true,
        };
        const failsBefore = this.applyFailCount(
          adapter.collection,
          id,
          remote.updatedAt,
        );
        const localKnown = await this.applyRemoteChange(
          adapter,
          remoteChange,
          isCurrent,
          ownQueued,
        );
        if (!isCurrent()) return;
        if (localKnown) {
          // R9-595 — applied, or settled by LWW or a conflict.
          this.forgetApplyFailure(adapter.collection, id);
        } else {
          // R9-595 — the apply failed once more (a failed `getLocal` counts
          // nothing, R9-46), and the count is spent: the doc is set aside.
          // The floor moves past it like past an applied doc, and every
          // attach reads it once (see `applyFails`). Not a held conflict: its
          // mark is the only trace of it after a restart (R9-160).
          const fails = this.applyFailCount(
            adapter.collection,
            id,
            remote.updatedAt,
          );
          if (
            fails > failsBefore &&
            fails >= MAX_APPLY_ATTEMPTS &&
            !this.isHeldConflict(adapter.collection, id)
          ) {
            const failed = this.applyFails.get(adapter.collection)?.get(id);
            if (failed && !failed.parked) {
              failed.parked = true;
              logger.error(
                'SyncEngine: a remote change failed to apply too many times ' +
                  '— set aside, read again on the next attach',
                new Error('apply failed'),
                {
                  component: 'SyncEngine',
                  collection: adapter.collection,
                  id,
                  attempts: fails,
                },
              );
            }
            parkedNow.push([id, remote.updatedAt]);
            settle(id);
            if (
              typeof remote.updatedAt === 'number' &&
              remote.updatedAt > maxSeenUpdatedAt
            ) {
              maxSeenUpdatedAt = remote.updatedAt;
            }
            continue;
          }
        }
        if (!localKnown) {
          // R9-46 — the doc was NOT applied. Skip the cursor fold below AND
          // hold it in the unsettled set, so no query floor moves past a
          // change this device never took; the next reattach redelivers it.
          hold(id, remote.updatedAt);
          continue;
        }

        // Quota hardening — withhold this doc's contribution to the
        // cursor if it is STILL a pending conflict after the call above.
        // A held conflict hasn't been applied anywhere yet (the user
        // hasn't picked a winner), so folding its timestamp into the
        // cursor could make a future reattach's query floor exclude it
        // before it's ever resolved — resolveConflict() advances the
        // cursor itself once the doc is actually settled (see below).
        const stillConflicted = this.conflicts.some(
          c => c.collection === adapter.collection && c.docId === id,
        );
        if (stillConflicted) {
          // R9-65 — a conflict is more fragile than a skipped doc: `stop()`
          // clears `this.conflicts` because they are transient, so a restart
          // before the user picks a winner loses the conflict, and only a
          // redelivery can bring it back. Hold it like an unapplied doc.
          //
          // The cost is re-reading from its `updatedAt` on every attach until
          // the user resolves it, which `resolveConflict` ends by settling it;
          // and `recordConflict` dedupes by doc id, so the redeliveries just
          // refresh the snapshot instead of piling up.
          //
          // R9-181 — held at the copy the conflict is about: the one just
          // recorded as «theirs», a copy read after a `removed` included
          // (R9-192) unless it is this device's own (R9-196). The echo of this
          // device's own write does not move the mark: after a restart, that
          // is how the held-conflict branch tells an older copy of the other
          // device from one of its own.
          const conflict = this.conflicts.find(
            c => c.collection === adapter.collection && c.docId === id,
          );
          hold(
            id,
            conflict?.remoteVersion === remote
              ? remote.updatedAt
              : (this.unsettledOf(adapter.collection).get(id)?.updatedAt ??
                  conflict?.remoteVersion.updatedAt),
            true,
          );
        } else if (!ownQueued) {
          // R9-197 — with a write of this device waiting, the mark the read
          // just moved stays until that write lands.
          settle(id);
          if (
            typeof remote.updatedAt === 'number' &&
            remote.updatedAt > maxSeenUpdatedAt
          ) {
            maxSeenUpdatedAt = remote.updatedAt;
          }
        }
      }
      // R9-663 — the marks of the copies of the other device this batch
      // applied (`theirsApplied`) are written before the cursor moves past
      // them. One write per batch. Not with the queue unread (see
      // `dropQueuedOlderThan`). The cursor does not wait for it: if the
      // write fails, or is skipped with the queue unread, the cursor moves
      // anyway (with the queue unread, in memory only: see `advanceCursor`)
      // and the marks stay dirty in memory for the next write. A
      // process that ends before then loses them: a copy still above the
      // query floor comes again and goes out by LWW (same clock) without
      // being noted, and the next write of the other device within 30 s is
      // asked about (a false conflict, not a lost one). R9-738 — the mark of
      // a recent copy is on disk before its apply (`MARK_FIRST_MS`); this is
      // what is left: an older copy, or that write failed or was not issued.
      // S198 (R9-595) — and the queue without a write dropped for a copy the
      // cloud deleted (see `queueDrops`).
      if (
        (this.marksDirty || this.queueDrops !== this.queueDropsOnDisk) &&
        !this.queueUnread
      ) {
        await this.persistQueue();
        if (!isCurrent()) return;
      }
      // R9-595 — the docs set aside reach disk before the floor moves past
      // them: nothing else reads them again. If the write fails, they stay
      // held this time (the next failure sets them aside again).
      // S198 — nor while a drop waits for the queue (`queueDrops`): they
      // stay held the same way.
      if (this.applyFailsDirty.has(adapter.collection)) {
        const saved =
          this.queueDrops === this.queueDropsOnDisk &&
          (await this.saveApplyFails(adapter.collection, uid));
        if (!isCurrent()) return;
        if (!saved) {
          for (const [id, at] of parkedNow) hold(id, at);
        }
      }
      // R9-106 — the held docs reach disk BEFORE the cursor moves past them.
      // The batch max no longer stops below them (that only ever worked
      // inside their own batch); it does not have to: the next attach reads
      // the set and holds the floor down itself.
      if (unsettledChanged || this.unsettledUnsaved.has(adapter.collection)) {
        await this.saveUnsettled(adapter.collection, uid, isCurrent);
        // R9-153 — `stop()` can land on this write too. The cursor below
        // belongs to this session, and after it `this.uid` is the next one.
        if (!isCurrent()) return;
      }
      // R9-941 (S233) — not for a copy one read brought (`pointRead`): the
      // cursor says the listener delivered everything before it, and a read
      // of one doc says nothing of the others. With the listener down (its
      // error came, and nothing attaches again until the next `start()`), a
      // doc the other device wrote after that and more than 5 min before the
      // copy read stayed below the next attach's floor, here never and
      // without a word. With the listener alive the copy is either below
      // the floor (the cursor is past it already) or on its way: skipped,
      // it costs nothing, or a read at the next attach. Never fewer.
      if (maxSeenUpdatedAt > 0 && !pointRead) {
        await this.advanceCursor(adapter.collection, maxSeenUpdatedAt);
      }
      // R9-153 — `advanceCursor` waits on AsyncStorage: `stop()` can land
      // there too, and this "synced, no error" would then be the next
      // session's.
      if (!isCurrent()) return;
      // D11-F4 (S233) — nor «synced, no error» for it with the listener down
      // (`ServerSync.down`), by the same reason: the read cleared the error
      // that said so, and Settings said «synced just now» with nothing
      // coming down. With the listener alive it does: the denial it
      // explained is settled, and its error would stay on for nothing.
      if (
        !pointRead ||
        this.serverSync.get(adapter.collection)?.down !== true
      ) {
        this.updateState({lastSyncedAt: Date.now(), lastError: null});
      }
    } catch (err) {
      logger.error(
        'SyncEngine: handleSnapshot threw',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'SyncEngine', collection: adapter.collection},
      );
      // R9-153 — a failure of a batch whose session is over is not the next
      // account's error to show.
      if (isCurrent()) {
        this.updateState({
          lastError: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      // R9-657 — see `lateLookups`. With this batch's session and uid: one
      // that comes back in another session reads nothing there (R9-153).
      if (!secondRound && notRead.length > 0 && lateLookups.length > 0) {
        void Promise.allSettled(lateLookups).then(() => {
          this.enqueueSnapshot(adapter.collection, () =>
            this.handleSnapshot(
              adapter,
              notRead.filter(
                change =>
                  this.unsettled
                    .get(adapter.collection)
                    ?.has(fromDocId(change.doc.id)) === true,
              ),
              lookup,
              session,
              uid,
              unheard,
              true,
            ),
          );
        });
      }
    }
  }

  /**
   * Returns `false` when the local state of this doc could NOT be
   * established (R9-46). The caller must then leave the doc alone AND
   * withhold its contribution to the sync cursor, so it gets redelivered on
   * the next reattach instead of being skipped forever.
   *
   * The alternative — treating an unreadable local row as "absent" — is what
   * made a failed `getLocal` destructive: both the last-write-wins guard and
   * the conflict check below live inside `if (local && data)`, so a `null`
   * local falls straight through to `applyRemoteUpsert` and an OLDER remote
   * copy overwrites a NEWER local one.
   *
   * Also `false`, touching nothing, when the batch's session ended during the
   * read (R9-153); `handleSnapshot` then ends the batch without looking at it.
   *
   * R9-669 — and not while a restore replaces the local store: the change
   * waits for it, before the read of the local copy (LWW decides on what it
   * read), and is applied against the restored store.
   */
  private async applyRemoteChange(
    adapter: AnyAdapter,
    change: RemoteChange<Record<string, unknown>>,
    isCurrent: () => boolean,
    ownQueued = false,
  ): Promise<boolean> {
    const known = await this.outsideRestore(isCurrent, () =>
      this.applyRemoteChangeNow(adapter, change, isCurrent, ownQueued),
    );
    return known ?? false;
  }

  private async applyRemoteChangeNow(
    adapter: AnyAdapter,
    change: RemoteChange<Record<string, unknown>>,
    isCurrent: () => boolean,
    ownQueued: boolean,
    markedOver?: SyncEntity<Record<string, unknown>> | null,
  ): Promise<boolean> {
    const {id, data, deleted} = change;
    // R9-894 — the account this change is applied for (see the drop at the
    // end).
    const account = this.uid;
    let local: SyncEntity<Record<string, unknown>> | null;
    try {
      local = (await adapter.getLocal(id)) as SyncEntity<
        Record<string, unknown>
      > | null;
    } catch (err) {
      logger.warn(
        'SyncEngine: getLocal failed — skipping this doc rather than ' +
          'overwriting local data with the remote copy',
        {
          component: 'SyncEngine',
          collection: adapter.collection,
          id,
          error: err instanceof Error ? err.message : String(err),
        },
      );
      return false;
    }
    // R9-153 — past this line the conflict is recorded or the change applied,
    // and after a `stop()` both would happen in the next account's session:
    // the conflict would be theirs to see and to resolve into their cloud.
    if (!isCurrent()) return false;
    // R9-936 (S233) — see `tombstonesAhead`.
    if (data && deleted) this.noteTombstoneAhead(adapter.collection, id, data);
    // R9-738 — the user deleted the doc while its mark went to disk (see
    // below), and that delete already went up: the cloud holds it, over the
    // copy. Applied, the copy came back on this phone only. With the
    // tombstone still in the queue the copy is not settled here: it goes on
    // like one that arrives after the delete, and is held while the tombstone
    // waits (R9-256, R9-262) or comes in if it is the newer one.
    // R9-942 (S233) — before `settleDenied` below: a tombstone the server
    // DENIED, and this copy is why, did not go up (the cloud holds the copy).
    // Taken out first, its empty slot read as «went up», and the copy was
    // settled here without being applied: deleted here, alive in the cloud,
    // with no notice. With the listener alive the take-back of the denied
    // `set()` brought the copy again and it came in; with it down nothing
    // did, for the rest of the session. Now the tombstone is still queued
    // here, the copy goes on, `settleDenied` takes the tombstone out, and
    // the copy comes in as with nothing queued (with the listener alive, in
    // this delivery: its take-back then finds it here, same clock).
    if (
      markedOver &&
      !local &&
      !this.hasQueuedWrite(this.uid, adapter.collection, id)
    ) {
      return true;
    }
    // R9-126 (S230) — before anything below looks at the queue: a write of
    // this doc the server denied, and this copy is why (see `settleDenied`).
    // The entry leaves, and what follows decides as with nothing queued.
    if (data) this.settleDenied(adapter.collection, id, data);

    // R9-160 — while its conflict waits for the user, a doc takes nothing from
    // the remote side. A later change of the other device (outside the 30 s
    // window and newer than the local copy) used to land here by LWW: the
    // local copy the conflict was about was gone from the store, the screen
    // showed the other device's newer copy as "mine", and keepMine pushed it.
    // Now that change becomes "theirs", and the local copy stays this
    // device's until the user picks.
    const pending = this.conflicts.find(
      c => c.collection === adapter.collection && c.docId === id,
    );
    if (pending && data) {
      // Which device wrote it. This one writes its local copy first and pushes
      // that same `updatedAt` (every adapter builds the payload from the stored
      // row), so its own echoes are never newer than the local copy: anything
      // newer is the other device's. With no local copy (the user deleted it
      // here), a tombstone is the echo of that delete, and a live copy is
      // theirs unless it is the one the conflict already shows.
      //
      // R9-193 — and an older copy is this device's own only if it carries the
      // clock of one of its writes (`isOwnCopy`): the other device's clock can
      // run behind this one's, and its write then arrives older than the local
      // copy. Taken for an echo, «theirs» stayed a copy the cloud no longer
      // had, and keepTheirs left this phone and the cloud apart.
      //
      // R9-192 — that includes a copy READ after the doc left the query
      // (R9-124), older than the floor by construction: the other device's is
      // what keepTheirs has to apply. R9-192 made every read copy «theirs»;
      // with `isOwnCopy` here that only added this device's own ones, and it
      // was dropped (R9-196). A write of this device still queued, or just
      // dropped, never gets here: the guard of `handleSnapshot` takes it.
      //
      // R9-174 — nor is a NEWER copy always the other device's: when
      // `getLocal` reads a ref updated after the render (`memoryCards` did
      // until R9-133, `favorites` until R9-210), the echo of an edit made here can
      // arrive while it still holds the copy before it. Taken for «theirs», it showed this
      // device's edit as the other one's, and keepTheirs kept it. Either way,
      // a copy is «theirs» only if it is not this device's own.
      //
      // R9-209 — with no local copy too: the echo of a write the delete
      // replaced in the queue (it went up first) arrives after the copy is
      // gone. Taken for «theirs», keepTheirs brought back the doc the user
      // deleted, with their old edit.
      //
      // R9-211 — and a tombstone with no local copy is the echo of this
      // device's delete only if it is its own: the other device may have
      // deleted the doc too. Taken for the echo, the conflict kept showing
      // «theirs» as the copy they had deleted, and keepTheirs brought it
      // back here and in the cloud. Both sides deleted it, so there is
      // nothing left to choose: the conflict goes, as below.
      const theirs = local
        ? updatedAtOf(data) !== updatedAtOf(local) &&
          !this.isOwnCopy(this.uid, adapter.collection, id, data)
        : (deleted || data.updatedAt !== pending.remoteVersion.updatedAt) &&
          !this.isOwnCopy(this.uid, adapter.collection, id, data);
      if (!theirs) return true;
      const differing =
        !local && deleted
          ? []
          : this.conflictFields(adapter, local, data, deleted);
      if (differing.length > 0) {
        this.recordConflict({
          ...pending,
          remoteVersion: data,
          differingFields: differing,
        });
        // R9-161 — theirs is the cloud's latest now, unless a write of this
        // device is still queued: that one lands after it.
        // R9-780 — or the server took one after this copy ARRIVED: its clock
        // is still there (`ownStamps`, or `recentAcked` when the ack came
        // before the conflict), as `noteArrived` retires them when a copy of
        // the other device arrives. The copy waited in line (R9-175) while
        // the write went up over it: the cloud holds the write, not «theirs».
        // Unmarked, keepTheirs left this phone in «theirs» and the cloud in
        // the write (or the tombstone), in silence.
        if (
          !this.hasQueuedWrite(this.uid, adapter.collection, id) &&
          !this.recentAcked.has(
            `${this.uid}\u0000${suppressKey(adapter.collection, id)}`,
          ) &&
          !this.ownStamps.get(adapter.collection)?.has(id)
        ) {
          this.conflictsWrittenHere.delete(pending.id);
        }
        return true;
      }
      // The other device now holds what this one holds: there is nothing left
      // to choose, and LWW below applies it like any newer change.
      this.dropConflict(pending.id);
    }

    // R9-197 — no local copy (the user deleted it here), and this device's
    // write lands after the read copy: nothing is applied (R9-176).
    if (ownQueued && !local) return true;

    // R9-903 — nor a tombstone of this device's own (its echo, the server
    // took it) with no local copy: the delete is done here already. Applied,
    // its DELETE could land after a colour tapped right after the ✕, written
    // between the read of the local copy above and this apply: the new row
    // went, and the colour, read back gone (or queued inside the apply), was
    // never queued. Lost here and in the cloud. Only its own: a tombstone of
    // the other device still goes on, and drops an older write of this one
    // still queued (R9-126 option C).
    // R9-906 — and the other device's goes on only with a write of this one
    // to the doc in the queue, with the queue not read yet (one may wait on
    // the disk: `queueTouched`), or with an intention of the doc not made
    // with no row: made over one, or with the row not read (the apply moves
    // it to no row, `rebaseIntent`: a delete that waits for the owner, its
    // process ended, then sent nothing over this newer tombstone). With
    // none, there is nothing here for it to delete, drop or move, but a
    // colour tapped in that window, as above (its queueing fell inside the
    // apply): lost here and in the cloud.
    const announced = this.uid
      ? this.intents.get(this.uid, adapter.collection, id)
      : undefined;
    if (
      data &&
      deleted &&
      !local &&
      (this.isOwnCopy(this.uid, adapter.collection, id, data) ||
        (this.queueHydrated &&
          !this.queueUnread &&
          !this.hasQueuedWrite(this.uid, adapter.collection, id) &&
          (!announced || announced.before === null)))
    ) {
      return true;
    }
    // R9-916 — and with a tombstone of this device queued for the doc (the ✕
    // offline), on the same terms, there is still nothing here to delete:
    // only that tombstone to drop if older, as below (R9-126 option C), in
    // this same turn. Applied, its DELETE took a colour tapped in that window,
    // as above. A live write of this device queued still goes on. No mark to
    // drop either: the entry is this account's, so `queueFor` took the doc's
    // mark when it queued it in this account's session. One queued while
    // another account was signed in (R9-846) may leave it; with no row it
    // names nothing here, and the next write of the doc takes it.
    const queuedMine =
      data && deleted && !local
        ? this.queue.find(
            q =>
              q.uid === this.uid &&
              q.collection === adapter.collection &&
              q.id === id,
          )
        : undefined;
    if (
      data &&
      queuedMine &&
      (queuedMine.data as {deleted?: unknown}).deleted === true &&
      this.queueHydrated &&
      !this.queueUnread &&
      (!announced || announced.before === null)
    ) {
      this.dropQueuedOlderThan(adapter.collection, id, data);
      return true;
    }

    // R9-245 — nor, while a write of this device to the doc waits in the
    // queue, a copy of its own: that write lands after it, like the one a read
    // finds (R9-176). The branches below take a copy newer than the local one
    // for the cloud moving on, and a queued write is newer than any copy of
    // this device's only while it carries the clock of its edit: a restored
    // backup keeps the `updatedAt` of the file. When the server rejected it,
    // the take-back (the copy this device had pushed before) came in by LWW
    // over the backup, which went up on its retry and left this phone and the
    // cloud apart for good; with the doc a held conflict, after a restart it
    // showed «mine» against «mine». Like a backup of its own a read finds
    // (R9-190), a held conflict settles: the write lands over both copies.
    //
    // R9-198 — unless the copy is that queued write itself (its echo, by its
    // clock) and the local store is behind it: no row, or an older one. The
    // queue reaches disk before a restore commits (R9-668), so a process that
    // died in between starts with the write queued and the store without it.
    // While the queue went up before the listener attached, the server had
    // taken the write by the time the first snapshot brought it, and it came
    // in by the branches below. Now the write waits for that snapshot
    // (`awaitsServer`) and its echo finds it still queued: skipped here, this
    // phone kept the old row and the cloud the restored one. It goes on to
    // those same branches, at any time in the session and not only at its
    // start.
    const queuedHere = data
      ? this.queue.find(
          q =>
            q.uid === this.uid &&
            q.collection === adapter.collection &&
            q.id === id,
        )
      : undefined;
    if (
      data &&
      queuedHere &&
      this.isOwnCopy(this.uid, adapter.collection, id, data)
    ) {
      const storeBehind =
        !deleted &&
        updatedAtOf(queuedHere.data) === updatedAtOf(data) &&
        (!local || updatedAtOf(local) < updatedAtOf(data));
      if (!storeBehind) return true;
    }

    // R9-256 — no local copy to run LWW against, because the user deleted the
    // doc here and its tombstone still waits in the queue: the tombstone is
    // what the copy is compared with, by clock, as LWW does. One no newer than
    // it loses to the delete: written before it, or after it with the other
    // device's clock behind (R9-266: its own test is that case; R9-193).
    // Applied, the row came back on this phone, and the tombstone's echo (this
    // device's own, still queued) did not take it away again: the cloud and the
    // other device had it deleted.
    if (!local && data && !deleted) {
      const queued = this.queue.find(
        q =>
          q.uid === this.uid &&
          q.collection === adapter.collection &&
          q.id === id,
      );
      // R9-879 — or one that waits for the owner (see `waitingWrites`).
      const holds = (w: {data: object}) =>
        (w.data as {deleted?: unknown}).deleted === true &&
        updatedAtOf(data) <= updatedAtOf(w.data);
      if (
        (queued && holds(queued)) ||
        this.waitingFor(adapter.collection, id).some(holds)
      ) {
        // R9-262 — held, not settled: settled, the cursor moved past the copy,
        // and if the server then rejected the tombstone for good, the last
        // take-back did not bring it back (after a restart it is a `removed`):
        // the row stayed deleted here, and the cloud and the other device kept
        // the copy.
        // Held, every attach reads it again until the tombstone lands (its echo
        // settles the doc) or is dropped (the copy comes in), like any doc not
        // applied.
        return false;
      }
    }

    // R9-810 — the mark names the local copy: seen (see `marksSeen`), and an
    // edit made from here on takes its clock. A mark read from disk gets
    // here with the first delivery of its copy.
    if (
      local &&
      this.theirsApplied.get(suppressKey(adapter.collection, id)) ===
        updatedAtOf(local)
    ) {
      this.marksSeen.set(
        suppressKey(adapter.collection, id),
        updatedAtOf(local),
      );
    }

    // R9-810 / R9-811 — the copy of the other device the queued write was
    // made on top of (see `PendingWrite.over`), delivered again: after a
    // restart the SDK's cache still holds it, and the floor is the cursor
    // minus the margin. This device had it applied and the user replaced it
    // knowingly, so its clock decides nothing a second time. Within 30 s of
    // the edit it showed «mine» against a text the user had just written
    // over, and the edit went up anyway, over whatever the other device wrote
    // next (the conflict in memory only refreshed «theirs», R9-160); with the
    // other device's clock more than 30 s ahead, LWW applied it over the edit
    // and took the edit out of the queue. Left alone, the server's snapshot
    // decides against what the cloud holds now: a later write of the other
    // device has another clock, and is a conflict or LWW as before. By the
    // entry, not by the mark: the edit dropped the mark (`queueFor`).
    // With no local copy (the write is a delete) the copy is held, like the
    // one a queued tombstone wins over by clock above (R9-262). Not while the
    // local store still holds that very copy (the write is queued and never
    // reached the store: a restore that died before its commit, R9-668):
    // nothing replaced it here, and it is decided as before (R9-255 below).
    if (
      data &&
      !deleted &&
      queuedHere &&
      overOf(queuedHere) === updatedAtOf(data) &&
      (!local || updatedAtOf(local) !== updatedAtOf(data))
    ) {
      return local !== null;
    }

    if (local && data) {
      const localTs = typeof local.updatedAt === 'number' ? local.updatedAt : 0;
      const remoteTs = typeof data.updatedAt === 'number' ? data.updatedAt : 0;
      const withinWindow = Math.abs(localTs - remoteTs) < CONFLICT_WINDOW_MS;
      const materialFields = adapter.getMaterialFields?.() ?? [];

      // R9-255 (S199) — a write of this device older than both this copy and
      // the local one lost to them, whatever comes below (LWW, a conflict):
      // the local copy got past it without replacing it in the queue. That is
      // a copy applied while the queue was unread, in a process that died
      // before the drop of its entry reached disk (dropped in memory only,
      // `queueTouched`): after the restart the old entry joins, and pushed it
      // took the cloud back below what this phone holds, without a conflict
      // (revPila C1), or under the one this copy raises. Its copy comes again
      // because neither the cursor nor the held set reached disk past it
      // then (see `advanceCursor` and `unsettledKept`).
      // Every other queued write of the doc is the local copy or newer
      // (`upsertQueueEntry` replaces it; a restored one carries the local
      // copy's clock), so nothing else is dropped here. A newer copy that
      // applies drops what is older than itself below (R9-126 option C).
      this.dropQueuedOlderThan(adapter.collection, id, {
        updatedAt: Math.min(localTs, remoteTs),
      });
      // And with the queue not read, the entry on disk too, when it joins
      // (see `queueFloors`).
      if ((this.queueUnread || !this.queueHydrated) && this.uid) {
        const key = `${this.uid}\u0000${suppressKey(adapter.collection, id)}`;
        const floor = Math.min(localTs, remoteTs);
        if (floor > (this.queueFloors.get(key) ?? 0)) {
          this.queueFloors.set(key, floor);
        }
      }

      // R9-189 — a copy of this device's own is no conflict, within the
      // window too: the echo of a write the queue replaced while it was being
      // pushed (both went up, R9-184) came back less than 30 s from the local
      // copy and different from it, and «mine» showed against «mine». So did
      // the echo of an edit read back with the adapter's ref behind (R9-174),
      // and (R9-207) the echo of a write that came back after the server had
      // taken the newer one too, with nothing queued (see `ownArrived`).
      //
      // R9-663 — nor when the LOCAL copy is the other device's (see
      // `theirsApplied`): the window is for an edit made here. Two writes of
      // the other device less than 30 s apart, with this one in session for
      // both, showed the first as «mine», a text this device never wrote, and
      // keepMine pushed it over the second. LWW below takes the newer one.
      if (
        withinWindow &&
        materialFields.length > 0 &&
        !deleted &&
        !this.isOwnCopy(this.uid, adapter.collection, id, data) &&
        this.theirsApplied.get(suppressKey(adapter.collection, id)) !== localTs
      ) {
        const localRec = local as unknown as Record<string, unknown>;
        const differing = materialFields.filter(
          f => !valuesEqual(localRec[f], data[f]),
        );
        if (differing.length > 0) {
          // Conflict: both devices touched this doc inside the window
          // AND at least one material field differs. Hold instead of
          // applying LWW — user picks the winner via the conflicts UI.
          this.recordConflict({
            id: `${adapter.collection}__${id}`,
            collection: adapter.collection,
            docId: id,
            localVersion: local as SyncEntity<Record<string, unknown>>,
            remoteVersion: data,
            differingFields: differing,
            detectedAt: Date.now(),
          });
          // R9-213 — the local copy may be a write the server already took
          // (`recentAcked`): the copy waited in line (R9-175) while it went
          // up. The cloud holds that write, not «theirs», so keepTheirs has
          // to push it, as with a write made while the conflict waits
          // (R9-161). Left out, this phone kept «theirs» and the cloud the
          // write, in silence. A copy of the other device that ARRIVED after
          // the ack retired that clock (`noteArrived`): the cloud has theirs
          // then, and nothing is marked.
          if (
            this.recentAcked
              .get(`${this.uid}\u0000${suppressKey(adapter.collection, id)}`)
              ?.includes(localTs)
          ) {
            this.conflictsWrittenHere.add(`${adapter.collection}__${id}`);
          }
          return true;
        }
      }

      // R9-160 — a conflict still waiting when the engine last stopped (one
      // still in memory was handled above). The redelivery is the cloud's copy
      // as it is now, which may be long past the 30 s window: detected again
      // anyway, or LWW would settle it without the user choosing.
      // - Newer than the local copy: the other device kept writing, or deleted
      //   it, meanwhile (R9-160). A copy of this device's own with its write
      //   queued (a restored backup) does not get here (R9-245), but for the
      //   echo of that write over a store that is behind it (R9-198): like a
      //   copy of its own the server had already taken, which always got
      //   here, it shows against the older row.
      // - R9-193 — older, and not a copy of this device (`isOwnCopy`): the
      //   other device, with its clock behind this one's. Before, any older
      //   copy was taken for this device's own earlier write (R9-188), and
      //   LWW settled the other device's write here in silence. An older copy
      //   of this device's own (the user edited the doc again since, and that
      //   is no conflict with the other device) still settles by LWW, and its
      //   echo never moves the mark (see `handleSnapshot`).
      //   That covers the copy the mark is held at (R9-181): a restored
      //   backup, or the other device's clock, rewrote it below the floor
      //   (R9-124), and it is held at that `updatedAt` precisely so that it
      //   comes back here; LWW kept the local copy in silence, and the cloud
      //   and this phone stayed apart for good. R9-206 — `remoteTs ===` the
      //   mark was its own case before; with this one it added nothing, and it
      //   went: a copy of the other device at the mark is newer than the local
      //   copy, or older and not this device's own, and this branch takes it
      //   either way. R9-219 — the mark can also sit on a copy of this
      //   device's own: a session that could not read the own stamps
      //   (R9-208) took it for the other device's and moved the mark to it.
      //   Once the stamps are read it is this device's own again, and it
      //   settles by LWW; taken as its own case, it showed «mine» against
      //   «mine».
      //   It also covers a copy read, not delivered (R9-186): the cloud's
      //   copy of a doc that left the query, older than the floor by
      //   construction. R9-196 — a read copy of this device's own does not
      //   come in: taken whatever its age, a write of its own that a read
      //   found (a restart with the list unreadable re-reads every held
      //   conflict, R9-191) showed «mine» against «mine», restart after
      //   restart.
      // - R9-252 — not a write of this device the server took while the
      //   conflict waited: it went up over «theirs», which only the conflict
      //   in memory still holds. After a restart that write is the copy
      //   delivered, this device's own, and the conflict settles without the
      //   user choosing: by LWW, or by R9-245 with a later write queued. A
      //   restored backup below the floor settled it already in the session:
      //   its echo left the query, and the read found it this device's own
      //   (R9-190); one above the floor is like an edit (R9-253). Accepted
      //   (Victor, S46): keeping «theirs» on disk would be one more table
      //   with cases of its own (unreadable, another account, read again),
      //   like the own stamps (R9-193). Within the session, keepTheirs pushes
      //   it back (R9-161).
      if (
        !pending &&
        (remoteTs > localTs ||
          (remoteTs < localTs &&
            !this.isOwnCopy(this.uid, adapter.collection, id, data))) &&
        this.isHeldConflict(adapter.collection, id)
      ) {
        const differing = this.conflictFields(adapter, local, data, deleted);
        if (differing.length > 0) {
          this.recordConflict({
            id: `${adapter.collection}__${id}`,
            collection: adapter.collection,
            docId: id,
            localVersion: local as SyncEntity<Record<string, unknown>>,
            remoteVersion: data,
            differingFields: differing,
            detectedAt: Date.now(),
          });
          return true;
        }
      }

      if (remoteTs <= localTs) {
        // LWW: local is at least as fresh, ignore the remote change. (R9-255
        // — a queued write older than this copy left the queue above.)
        return true;
      }
    }

    // R9-738 — the mark of a recent copy of the other device (see
    // `theirsApplied` and `MARK_FIRST_MS`) reaches disk BEFORE the copy is
    // applied. Written with its batch, after the apply, a process that died in
    // between had the copy in the local store and no mark on disk; its next
    // delivery has the local copy's clock and goes out by LWW without one (a
    // copy of the same clock tells nothing of whose it is, and taking it for
    // the other device's lost an edit of this one: Jx, S198), and the other
    // device's next write within 30 s was asked about: a false conflict. Dead
    // after this write and before the apply, the mark names a clock the local
    // copy does not have, and it does nothing to the window. (Not nothing at
    // all, S238: a delete made before the copy is delivered again is stamped
    // over that mark, by `newestClockOf` and by a delete announced with no
    // read of the row, R9-958. A known gap, the live path's and the start's
    // alike.) Only disk gets it before the
    // apply (`marksPending`): in memory the doc's mark stays the local
    // copy's, for the decisions above and for an edit made here meanwhile.
    // The local copy is read again after the write and everything above
    // decided again: the user may have edited or deleted the doc meanwhile.
    // A write that fails or is not issued (the own stamps not read, an engine
    // that no longer writes) applies the copy as before; so does a session
    // with the queue or the marks not read.
    if (
      markedOver === undefined &&
      data &&
      !deleted &&
      (!local || updatedAtOf(local) !== updatedAtOf(data)) &&
      Math.abs(updatedAtOf(data) - Date.now()) < MARK_FIRST_MS &&
      this.queueHydrated &&
      !this.queueUnread &&
      this.uid !== null &&
      this.marksUid === this.uid &&
      this.theirsApplied.get(suppressKey(adapter.collection, id)) !==
        updatedAtOf(data) &&
      !this.isOwnCopy(this.uid, adapter.collection, id, data)
    ) {
      const key = suppressKey(adapter.collection, id);
      this.marksPending.set(key, updatedAtOf(data));
      this.marksDirty = true;
      try {
        await this.persistQueue();
        if (!isCurrent()) return false;
        return await this.applyRemoteChangeNow(
          adapter,
          change,
          isCurrent,
          ownQueued,
          local,
        );
      } finally {
        // Applied, the mark is in `theirsApplied`; not applied (a conflict,
        // an edit or a delete made here), disk goes back to what memory says
        // with the next write. After a `stop()` both maps are the next
        // session's.
        if (isCurrent()) {
          this.marksPending.delete(key);
          this.marksDirty = true;
        }
      }
    }

    // R9-128 — an apply that fails is a doc NOT applied, like a `getLocal`
    // that fails (R9-46): `false` makes the caller hold it, so no query floor
    // moves past a change this device never took, and the next attach
    // delivers it again. Counted as applied, the cursor moved past it and the
    // change never came back; an edit made here later then overwrote the
    // other device's in the cloud, or revived what it had deleted.
    try {
      if (deleted) {
        await this.withLocalWriteSuppressed(adapter.collection, id, () =>
          adapter.applyRemoteDelete(id),
        );
      } else if (data) {
        await this.withLocalWriteSuppressed(adapter.collection, id, () =>
          adapter.applyRemoteUpsert(id, data),
        );
      }
    } catch (err) {
      logger.warn(
        'SyncEngine: applying a remote change failed — holding the doc ' +
          'so it is delivered again',
        {
          component: 'SyncEngine',
          collection: adapter.collection,
          id,
          error: err instanceof Error ? err.message : String(err),
        },
      );
      // R9-595 — counted (see `applyFails`); `handleSnapshot` sets the doc
      // aside once the count is spent.
      if (data && isCurrent()) {
        this.noteApplyFailure(adapter.collection, id, data);
      }
      return false;
    }
    // R9-663 — see `theirsApplied`. A copy of this device's own that comes
    // down (a restart with the store behind its own write) stays its own; and
    // after a `stop()` the map is the next session's.
    if (isCurrent()) {
      const key = suppressKey(adapter.collection, id);
      if (
        data &&
        !deleted &&
        !this.isOwnCopy(this.uid, adapter.collection, id, data)
      ) {
        this.theirsApplied.set(key, updatedAtOf(data));
        this.marksDirty = true;
        // R9-810 — and applied here: see `marksSeen`.
        this.marksSeen.set(key, updatedAtOf(data));
      } else if (this.theirsApplied.delete(key)) {
        this.marksDirty = true;
      }
    }
    // R9-894 — only while the account is still the one the change was
    // applied for: a `stop()` and another account's `start()` during the
    // apply above, and the drop took out that account's entry of the doc
    // (the queue keeps every account's), an edit that never went up. The
    // same account again (a new session) drops its own, as before.
    if (data && this.uid === account) {
      this.dropQueuedOlderThan(adapter.collection, id, data);
    }
    return true;
  }

  /**
   * R9-126 (option C) — LWW just took a change of the doc from the cloud (a
   * copy or a tombstone) newer than a write of this device still waiting in
   * the queue: that write lost here, so it does not go up either. Pushed, the
   * cloud kept the old version (or revived what the other device deleted
   * later), the other device never heard of it (below its floor) and a new
   * phone downloaded it, while this phone kept the newer one (the common
   * trigger: an edit queued offline, and the other device writes later; S49).
   * A tombstone of this device's queued loses the same way to a newer copy.
   * Not covered: a push already in flight (it lands anyway), the first-sign-in
   * bulk push (option E) and a restored backup (option B): their old copy goes
   * up before any newer one is applied here.
   */
  private dropQueuedOlderThan(
    collection: string,
    id: string,
    applied: {updatedAt?: unknown},
  ): void {
    const before = this.queue.length;
    this.queue = this.queue.filter(
      q =>
        !(
          q.uid === this.uid &&
          q.collection === collection &&
          q.id === id &&
          updatedAtOf(q.data) < updatedAtOf(applied)
        ),
    );
    if (this.queue.length === before) return;
    this.updateState({pendingWrites: this.pendingForActiveUid()});
    // R9-212 — not with the queue unread: the write would wait for a read
    // again, and if that read failed too it gave up and wrote the queue from
    // memory, losing the entries of other docs still on disk. The read joins
    // them later, and drops this doc's (`queueTouched`, set by the apply; for
    // the drop of R9-255 with no apply, `queueFloors`).
    if (!this.queueUnread) void this.persistQueue();
  }

  /**
   * R9-126 (S230) — «denied for old». The server denied the queued write of
   * this doc (`deniedWaiting`), and `copy` is a copy of the OTHER device
   * newer than the denied payload (a tombstone counts): with LWW in the
   * rules that is the reason, and no retry will ever land. The entry lost to
   * that copy, as one LWW applies over (option C), and leaves the queue the
   * same way: with no notice of a lost change, because the newer version won
   * and nothing was thrown away. Then a flush is asked for: the denial had
   * cut its batch short (R9-33).
   *
   * Before, option C ran only when LWW APPLIED the copy. Inside the 30 s
   * window the copy raises the conflict instead, and the entry stayed: eight
   * denied `set()` in about an hour, each one cutting the batch, and then a
   * false «change lost» notice, with the conflict still on screen.
   *
   * Called where a copy of the cloud is about to be decided
   * (`applyRemoteChangeNow`), before anything there looks at the queue: what
   * follows decides as with nothing queued. LWW takes the copy; or, inside
   * the window, the conflict «mine / theirs» stays, and it is a real one
   * (keepMine pushes the choice again, with a new clock; keepTheirs has
   * nothing to push).
   *
   * Not explained, and left as it was (R9-33):
   * - a copy of this device's own (`isOwnCopy`): a backup of the user's older
   *   than their own copy in the cloud does not start to win, nor to lose in
   *   silence (R9-243, R9-245);
   * - the very copy the write was made on top of (`PendingWrite.over`): the
   *   user replaced it knowingly, and only the other device's clock, ahead of
   *   this one's, made the edit «older» (an edit stamped before
   *   `nextUpdatedAt`: an entry the previous version left queued). Nothing
   *   newer won there: dropped here, LWW then took the copy over the edit
   *   without a word. It goes on to its eight attempts, and its notice.
   */
  private settleDenied(
    collection: string,
    id: string,
    copy: Record<string, unknown>,
  ): void {
    const key = `${this.uid}\u0000${suppressKey(collection, id)}`;
    const denied = this.deniedWaiting.get(key);
    if (denied === undefined) return;
    const entry = this.queue.find(
      q => q.uid === this.uid && q.collection === collection && q.id === id,
    );
    if (!entry || updatedAtOf(entry.data) !== denied.at) {
      // The entry left, or a newer edit took its place: see `deniedWaiting`.
      this.deniedWaiting.delete(key);
      return;
    }
    if (!this.explainsDenial(entry, copy)) return;
    this.deniedWaiting.delete(key);
    this.dropQueuedOlderThan(collection, id, copy);
    // The rest of the batch.
    this.askFlush();
  }

  /** R9-126 (S230) — whether `copy`, a copy of the cloud of `entry`'s doc,
   *  is why the server denied `entry` (see `settleDenied`). */
  private explainsDenial(
    entry: PendingWrite,
    copy: Record<string, unknown>,
  ): boolean {
    return (
      updatedAtOf(copy) > updatedAtOf(entry.data) &&
      overOf(entry) !== updatedAtOf(copy) &&
      !this.isOwnCopy(entry.uid, entry.collection, entry.id, copy)
    );
  }

  /** R9-126 (S230) — a flush, now or, with one running (the one a denial
   *  ended may still be writing the queue), at its tail: see `flushAgain`. */
  private askFlush(): void {
    if (this.flushInFlight) this.flushAgain = true;
    else void this.flush();
  }

  /**
   * R9-126 (S230) — the server denied `item` (`deniedWaiting`) and no
   * delivery explained it by its first retry: the listener is down, or the
   * newer copy of the other device is below the floor of its query (a backup
   * queued here with the clock of its file, against a copy the other device
   * wrote later and still before the floor). Nothing ever brought that copy:
   * eight denied `set()`, the «change lost» notice, and this phone with the
   * old version against the cloud's new one, for good.
   *
   * So the doc is read, ONCE per denied payload, before that first retry
   * (not at the denial: with the rejection first, its take-back is usually
   * the explanation, a beat later, and the read would be billed for
   * nothing). A copy that explains the denial (`explainsDenial`) goes
   * through the listener's own path, in the collection's chain (R9-175):
   * `settleDenied` takes the entry out, and LWW or the 30 s window decide
   * the rest. All but the cursor: one doc read is not the listener's word
   * on the others (R9-941, see `pointRead`). Anything else (no doc, an
   * older copy, one of this device's own, a read that fails or runs out of
   * time) says the denial has another cause: nothing is done here, and the
   * entry is retried as before (R9-33).
   *
   * The read is the wrapper's `get()`, with its default source: the server
   * when the SDK is connected, its cache otherwise (the wrapper has no way
   * to ask for the server only). A cached copy of the other device newer
   * than the payload still explains the denial under LWW rules (the cloud's
   * clock only moves forward); a stale or missing one explains nothing, and
   * the entry goes on as before. Not awaited by the flush, with the same
   * deadline as the read of a `removed` (R9-175): on RNFirebase it shares one
   * executor with the writes (R9-177, R9-186), so the pushes issued
   * meanwhile go out behind it.
   */
  private async readDenied(
    firestoreFn: FirestoreFn,
    item: PendingWrite,
    session: number,
  ): Promise<void> {
    const adapter = this.adapters.get(item.collection);
    if (!adapter) return;
    let lookup: (docId: string) => Promise<DocumentSnapshot>;
    let copy: Record<string, unknown> | undefined;
    try {
      // R9-944 (S233) — inside the `try`: thrown before it, the promise the
      // flush lets go (`void readDenied().finally()`) was rejected with no
      // one to handle it, and without the warning. A read that never went
      // out is a read that failed: spent, like any other (the entry goes on
      // as before, R9-33). Given back, the flush its `finally` asks for
      // found it due at once and came straight back here, with no attempt
      // and no wait in between, for as long as `firestoreFn()` kept
      // throwing.
      const collectionRef = firestoreFn().collection(
        `users/${item.uid}/${item.collection}`,
      );
      lookup = (docId: string) => collectionRef.doc(docId).get();
      const snap = await withDeadline(
        lookup(toDocId(item.id)),
        this.lookupTimeoutMs,
      );
      copy = snap.exists ? snap.data() : undefined;
    } catch (err) {
      logger.warn(
        'SyncEngine: could not read the doc of a denied write — retried ' +
          'as any failed push',
        {
          component: 'SyncEngine',
          collection: item.collection,
          id: item.id,
          error: err instanceof Error ? err.message : String(err),
        },
      );
      return;
    }
    // R9-153 — the read is an `await` like any other.
    if (session !== this.flushSession) return;
    // Still the payload that waits (a newer edit may have replaced it during
    // the read: that one is not denied), and explained by this copy.
    const entry = this.queue.find(
      q =>
        q.uid === item.uid &&
        q.collection === item.collection &&
        q.id === item.id,
    );
    if (
      !copy ||
      !entry ||
      updatedAtOf(entry.data) !== updatedAtOf(item.data) ||
      !this.explainsDenial(entry, copy)
    ) {
      return;
    }
    const found = copy;
    const change: DocumentChange = {
      type: 'modified',
      doc: {id: toDocId(item.id), exists: true, data: () => found},
    };
    // As the listener does with a delivery (see `noteArrived`).
    this.noteArrived(item.uid, item.collection, change);
    await new Promise<void>(resolve => {
      this.enqueueSnapshot(item.collection, async () => {
        try {
          await this.handleSnapshot(
            adapter,
            [change],
            lookup,
            session,
            item.uid,
            false,
            false,
            true,
          );
        } finally {
          resolve();
        }
      });
    });
  }

  // ---------- private: sync cursor (quota hardening) ----------

  /**
   * Load a collection's persisted cursor (highest `updatedAt` we've ever
   * successfully observed for this uid), caching it in-memory for the
   * rest of the session. Returns 0 (= "sync everything") when nothing is
   * persisted yet — a brand-new user, a reinstall/new device
   * (AsyncStorage is gone), or a collection this uid has simply never
   * synced before. That 0 is exactly what makes the "new device still
   * gets full history" guarantee hold: there is no special-case branch
   * for it anywhere else, it falls straight out of this default.
   *
   * R9-163 — `uid` is the account the read is FOR (the attach's), not
   * `this.uid` after the `await`: a `stop()` and another account's `start()`
   * can land while the read is in flight.
   */
  private async loadCursor(collection: string, uid: string): Promise<number> {
    const cached = this.cursors.get(collection);
    if (cached !== undefined) return cached;
    let value = 0;
    if (uid) {
      try {
        const raw = await AsyncStorage.getItem(
          cursorStorageKey(collection, uid),
        );
        const parsed = raw != null ? Number(raw) : NaN;
        if (Number.isFinite(parsed) && parsed > 0) {
          // R9-35 — a cursor that sits in the FUTURE is poisoned, and the
          // device cannot recover on its own: the query floor is
          // `cursor - CURSOR_SAFETY_MARGIN_MS`, so every legitimate change
          // from now on falls below it and the listener simply stops
          // delivering. The cursor never moves backward by design and
          // nothing anywhere resets it, so before this the only remedy was
          // reinstalling the app.
          //
          // Clamping it to "now" is NOT enough: the changes missed during
          // the poisoned window are older than now - 5 min and would stay
          // below the floor forever. A poisoned cursor is simply not
          // trustworthy, so we throw it away and re-read the collection
          // once — exactly what a new device does, and it is self-limiting
          // because `advanceCursor` can no longer be pushed into the future.
          if (parsed > Date.now() + CURSOR_SAFETY_MARGIN_MS) {
            logger.warn(
              'SyncEngine: discarding a sync cursor dated in the future — ' +
                'resyncing this collection once to recover what it hid',
              {
                component: 'SyncEngine',
                collection,
                cursor: parsed,
                now: Date.now(),
              },
            );
            value = 0;
            // R9-163 — this account's key: with `this.uid`, a read that came
            // back in the next account's session removed THAT one's cursor.
            await AsyncStorage.removeItem(cursorStorageKey(collection, uid));
          } else {
            value = parsed;
          }
        }
      } catch (err) {
        logger.warn('SyncEngine: failed to read sync cursor', {
          component: 'SyncEngine',
          collection,
          error: err instanceof Error ? err.message : String(err),
        });
        // Fall through with value = 0 — worst case we re-read the whole
        // collection once more than strictly necessary, never less.
      }
    }
    // R9-163 — the cache is the signed-in account's (`stop()` clears it). A
    // read that came back after a `stop()` cached the cursor it read into the
    // next account's session: that account's first attach took its floor from
    // it (`cursor - 5 min`) and never pulled its own older docs. Cached only
    // while the read's account is still the signed-in one (the same account
    // signing back in reads its own cursor), and never over a value this
    // session already holds.
    if (this.uid === uid && !this.cursors.has(collection)) {
      this.cursors.set(collection, value);
    }
    return value;
  }

  /**
   * Advance a collection's cursor to `seenUpdatedAt` if it's newer than
   * what we already have, persisting the new value to AsyncStorage. A
   * no-op — not an error — when `seenUpdatedAt` isn't actually newer:
   * batches can legitimately re-deliver older docs than we've already
   * advanced past (that's the whole point of CURSOR_SAFETY_MARGIN_MS),
   * and the cursor must never move BACKWARD.
   */
  private async advanceCursor(
    collection: string,
    seenUpdatedAt: number,
  ): Promise<void> {
    if (!this.uid) return;
    if (!Number.isFinite(seenUpdatedAt) || seenUpdatedAt <= 0) return;
    // R9-35 — the cursor may never run ahead of our own clock. `updatedAt`
    // is a CLIENT timestamp (`queueWrite`), and `handleSnapshot` folds in the
    // echoes of this device's own writes too, so a phone with its clock set
    // forward poisons itself: once the clock is corrected, every later write
    // falls below the `cursor - CURSOR_SAFETY_MARGIN_MS` floor and the pull
    // stops for good. Capping costs nothing — at worst we re-read a
    // future-dated doc on the next reattach, and LWW ignores it.
    let capped = Math.min(seenUpdatedAt, Date.now());
    // R9-106 — the held docs are normally on disk and the next attach holds
    // the floor below them. When that write failed they are not, and the
    // persisted cursor is all a restart would have: it may not pass them.
    if (this.unsettledUnsaved.has(collection)) {
      capped = Math.min(capped, this.lowestUnsettled(collection) - 1);
    }
    const current = this.cursors.get(collection) ?? 0;
    if (capped <= current) return;
    this.cursors.set(collection, capped);
    // R9-255 (S199) — not on disk with the queue unread (see `queueUnread`):
    // what the copies applied meanwhile made stale in the queue on disk is
    // dropped in memory only (`queueTouched`), and with a read that never
    // comes back that lasts the whole session. A process that died there left
    // the old entry to go up over the copy applied here, and a cursor past
    // that copy kept it from ever coming down again to drop the entry (see
    // `applyRemoteChangeNow`, LWW). Left on disk where it was, the next
    // process reads again from there: more reads, never fewer. In memory it
    // moves, for the attaches of this session; on disk it catches up with the
    // first batch that moves it once the queue is read.
    if (this.queueUnread) return;
    try {
      await AsyncStorage.setItem(
        cursorStorageKey(collection, this.uid),
        String(capped),
      );
    } catch (err) {
      logger.warn('SyncEngine: failed to persist sync cursor', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
      // Best-effort — the in-memory cursor still advanced for the rest
      // of THIS session (we won't re-process this batch again now), and
      // if the process dies before a later write persists it, the next
      // session simply falls back to an older cursor and re-reads a bit
      // more than strictly necessary. Never less.
    }
  }

  // ---------- private: unsettled docs (R9-39 / R9-106) ----------

  /** This session's in-memory unsettled set for `collection`, created
   *  empty if the attach has not loaded one. */
  private unsettledOf(collection: string): Map<string, HeldDoc> {
    let held = this.unsettled.get(collection);
    if (!held) {
      held = new Map();
      this.unsettled.set(collection, held);
    }
    return held;
  }

  /** Take `id` off `collection`'s unsettled set; with the queue unread it
   *  stays in the set on disk (see `unsettledKept`). */
  private releaseHeld(collection: string, id: string): boolean {
    const held = this.unsettledOf(collection).get(id);
    if (!held) return false;
    this.unsettledOf(collection).delete(id);
    if (this.queueUnread) {
      let kept = this.unsettledKept.get(collection);
      if (!kept) {
        kept = new Map();
        this.unsettledKept.set(collection, kept);
      }
      kept.set(id, held.updatedAt);
    }
    return true;
  }

  /** The lowest `updatedAt` held for `collection`, Infinity if none. */
  private lowestUnsettled(collection: string): number {
    let lowest = Number.POSITIVE_INFINITY;
    for (const {updatedAt} of this.unsettled.get(collection)?.values() ?? []) {
      if (updatedAt < lowest) lowest = updatedAt;
    }
    return lowest;
  }

  /** R9-160 — whether `id` is held as a pending conflict, which after a
   *  restart is the only trace of it left (`stop()` clears `conflicts`). */
  private isHeldConflict(collection: string, id: string): boolean {
    return this.unsettled.get(collection)?.get(id)?.conflict === true;
  }

  /**
   * Load `uid`'s unsettled set for `collection` into memory (once per
   * session, like the cursor) and return its lowest `updatedAt`.
   *
   * A set that cannot be read returns 0, so this attach reads the collection
   * from the start, as `loadCursor` does for an unreadable cursor: more than
   * strictly necessary, never less. That full read redelivers every held doc,
   * which puts the in-memory set back together before anything writes it.
   */
  private async loadUnsettled(
    collection: string,
    uid: string,
  ): Promise<number> {
    if (this.unsettled.has(collection)) return this.lowestUnsettled(collection);
    const session = this.flushSession;
    const held = new Map<string, HeldDoc>();
    const own = new Map<string, number[]>();
    let ownPruned = false;
    let ownUnreadable = false;
    let readable = true;
    try {
      const raw = await AsyncStorage.getItem(
        unsettledStorageKey(collection, uid),
      );
      const parsed: unknown = raw != null ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [id, updatedAt] of Object.entries(parsed)) {
          if (
            typeof updatedAt === 'number' &&
            Number.isFinite(updatedAt) &&
            updatedAt > 0
          ) {
            held.set(id, {updatedAt, conflict: false});
          }
        }
      }
    } catch (err) {
      readable = false;
      logger.warn('SyncEngine: failed to read unsettled docs', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // R9-160 — which of them are conflicts. Unreadable, it marks none: they
    // are then re-detected only within the 30 s window, as before the mark.
    let conflictedReadable = true;
    if (held.size > 0) {
      try {
        const raw = await AsyncStorage.getItem(
          conflictedStorageKey(collection, uid),
        );
        const ids: unknown = raw != null ? JSON.parse(raw) : [];
        for (const id of Array.isArray(ids) ? ids : []) {
          const doc = typeof id === 'string' ? held.get(id) : undefined;
          if (doc) doc.conflict = true;
        }
      } catch (err) {
        conflictedReadable = false;
        logger.warn('SyncEngine: failed to read held conflicts', {
          component: 'SyncEngine',
          collection,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      // R9-186 — which of those conflicts the attach has to read.
      try {
        const raw = await AsyncStorage.getItem(
          rereadStorageKey(collection, uid),
        );
        const ids: unknown = raw != null ? JSON.parse(raw) : [];
        for (const id of Array.isArray(ids) ? ids : []) {
          const doc = typeof id === 'string' ? held.get(id) : undefined;
          // R9-195 — only a held conflict is ever listed here, so with the
          // conflict list unreadable the listing says it is one. Marking none
          // left it out of the query with nothing to read it, and the next
          // save of the set erased both lists: the conflict never came back,
          // and its mark pinned the floor for good (R9-164).
          if (doc && (doc.conflict || !conflictedReadable)) {
            doc.conflict = true;
            doc.reread = true;
          }
        }
      } catch (err) {
        logger.warn('SyncEngine: failed to read the conflicts to read again', {
          component: 'SyncEngine',
          collection,
          error: err instanceof Error ? err.message : String(err),
        });
        // R9-191 — unreadable, the attach reads every held conflict (one read
        // each). Reading none left the ones that needed it held out of the
        // query, with the floor pinned under them (R9-164); the next save of
        // the set then erased the list, and they were never read again. An
        // unreadable conflict list degrades less: the held conflicts that are
        // still in the query are settled by their next delivery, and the ones
        // listed here are marked anyway (R9-195).
        for (const doc of held.values()) {
          if (doc.conflict) doc.reread = true;
        }
      }
      // R9-193 — this device's own stamps of those conflicts (see
      // `ownStamps`); the ones of docs no longer held are dropped. Unreadable,
      // there are none: every older copy then counts as the other device's,
      // and the conflict shows instead of settling in silence. R9-208 — and
      // the table is not written from that empty map (see `ownUnread`).
      let rawOwn: string | null = null;
      try {
        rawOwn = await AsyncStorage.getItem(ownStorageKey(collection, uid));
      } catch (err) {
        ownUnreadable = true;
        logger.warn('SyncEngine: failed to read own conflict stamps', {
          component: 'SyncEngine',
          collection,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      for (const [id, stamps] of Object.entries(parseOwnTable(rawOwn))) {
        // R9-208 — with the conflict list unreadable, no held doc is known to
        // be a conflict, and none is dropped: the next write of the queue
        // removed the table, and if no save of the set rewrote the list in
        // this session, a later start showed «mine» against «mine».
        const kept =
          held.get(id)?.conflict === true ||
          (!conflictedReadable && held.has(id));
        if (!kept || !Array.isArray(stamps)) {
          ownPruned = true;
          continue;
        }
        const valid = stamps.filter(
          (n): n is number => typeof n === 'number' && Number.isFinite(n),
        );
        if (valid.length > 0) own.set(id, valid);
      }
    }
    // R9-595 — the docs whose remote copy failed to apply (see `applyFails`).
    const fails = new Map<string, ApplyFail>();
    let failsReadable = true;
    try {
      const raw = await AsyncStorage.getItem(
        applyFailsStorageKey(collection, uid),
      );
      for (const [id, f] of Object.entries(parseOwnTable(raw))) {
        const {at, n, parked} = (f ?? {}) as Partial<ApplyFail>;
        if (typeof at === 'number' && typeof n === 'number') {
          fails.set(id, parked === true ? {at, n, parked} : {at, n});
        }
      }
    } catch (err) {
      failsReadable = false;
      logger.warn('SyncEngine: failed to read the docs that fail to apply', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    // Only this session's cache: after a `stop()` it is the next account's.
    if (session === this.flushSession && !this.unsettled.has(collection)) {
      this.applyFails.set(collection, fails);
      if (failsReadable) this.applyFailsUnread.delete(collection);
      else this.applyFailsUnread.add(collection);
      this.unsettled.set(collection, held);
      this.ownStamps.set(collection, own);
      this.ownStampsUid.set(collection, uid);
      if (ownPruned) this.ownDirty.add(collection);
      if (ownUnreadable) this.ownUnread.add(collection);
      else this.ownUnread.delete(collection);
      this.ownRetired.delete(collection);
    }
    if (!readable) return 0;
    let lowest = Number.POSITIVE_INFINITY;
    for (const {updatedAt} of held.values()) {
      if (updatedAt < lowest) lowest = updatedAt;
    }
    return lowest;
  }

  /**
   * Write `collection`'s unsettled set under `uid`'s key — the uid of the
   * session that changed it, passed in, never read here. An empty set
   * removes the key. On failure the collection is marked, so the cursor is
   * held below the set until a later write lands (see `advanceCursor`).
   */
  private async saveUnsettled(
    collection: string,
    uid: string | null,
    isCurrent: () => boolean,
  ): Promise<void> {
    // Both payloads are taken NOW: after the first `await`, a `stop()` may
    // have handed the in-memory set to the next session.
    const held = [...this.unsettledOf(collection)];
    // R9-255 (S199) — and, with the queue unread, the ones released meanwhile
    // (see `unsettledKept`). Read, the set on disk is the one in memory.
    if (!this.queueUnread) this.unsettledKept.delete(collection);
    const heldAt: Record<string, number> = {
      ...Object.fromEntries(this.unsettledKept.get(collection) ?? []),
      ...Object.fromEntries(held.map(([id, h]) => [id, h.updatedAt])),
    };
    const conflicted = held.filter(([, h]) => h.conflict).map(([id]) => id);
    const reread = held.filter(([, h]) => h.reread).map(([id]) => id);
    let saved = false;
    if (uid) {
      try {
        const key = unsettledStorageKey(collection, uid);
        if (Object.keys(heldAt).length === 0) {
          await AsyncStorage.removeItem(key);
        } else {
          await AsyncStorage.setItem(key, JSON.stringify(heldAt));
        }
        // R9-160 — which of them are conflicts.
        const conflictedKey = conflictedStorageKey(collection, uid);
        if (conflicted.length === 0) {
          await AsyncStorage.removeItem(conflictedKey);
        } else {
          await AsyncStorage.setItem(conflictedKey, JSON.stringify(conflicted));
        }
        // R9-186 — which of them the next attach reads.
        const rereadKey = rereadStorageKey(collection, uid);
        if (reread.length === 0) {
          await AsyncStorage.removeItem(rereadKey);
        } else {
          await AsyncStorage.setItem(rereadKey, JSON.stringify(reread));
        }
        saved = true;
      } catch (err) {
        logger.warn('SyncEngine: failed to persist unsettled docs', {
          component: 'SyncEngine',
          collection,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (!isCurrent()) return;
    if (saved) this.unsettledUnsaved.delete(collection);
    else this.unsettledUnsaved.add(collection);
  }

  // ---------- private: reviewEvents cloud-only cleanup (quota hardening) ----------

  /**
   * Delete reviewEvents docs from Firestore whose `updatedAt` is older
   * than the 12-month sync window (REVIEW_EVENT_SYNC_WINDOW_MS) for
   * `uid`. Called once per engine start() — not on a timer/tick — so a
   * single session pays a bounded, occasional cost instead of a
   * recurring one; any leftovers past the batch cap are simply caught on
   * the next start().
   *
   * Firestore-ONLY. This function must NEVER touch local SQLite —
   * reviewEvents' local copy (`review_events` table) is the permanent
   * record behind every on-device stat, including premium "full
   * history" insights that intentionally look further back than 12
   * months (see history.ts). Only the cloud copy is pruned. (The
   * reviewEvents adapter's `applyRemoteDelete` is also a deliberate
   * no-op precisely so that even a live listener that happens to
   * observe one of these deletes can't cascade it into a local
   * SQLite delete — see adapters/reviewEvents.ts.)
   *
   * Defensive twice over:
   *  1. The Firestore query only matches `updatedAt < cutoff` — a doc
   *     with a missing/non-numeric `updatedAt` never matches an
   *     inequality filter on that field, so Firestore itself excludes
   *     ambiguously-dated docs from the candidate set.
   *  2. Belt-and-suspenders: every candidate is re-checked locally via
   *     `isReviewEventEligibleForCloudCleanup` immediately before the
   *     delete call, so even a malformed doc that somehow slipped
   *     through can never be deleted on a doubtful date.
   */
  private async cleanupOldReviewEvents(uid: string): Promise<void> {
    const fn = getFirestore();
    if (!fn) return;
    const now = Date.now();
    const cutoff = now - REVIEW_EVENT_SYNC_WINDOW_MS;
    const path = `users/${uid}/reviewEvents`;

    let snapshot: QuerySnapshot;
    try {
      const query = fn()
        .collection(path)
        .where('updatedAt', '<', cutoff)
        .orderBy('updatedAt', 'asc')
        .limit(REVIEW_EVENTS_CLEANUP_BATCH_SIZE);
      snapshot = await query.get();
    } catch (err) {
      logger.warn('SyncEngine: cleanupOldReviewEvents query failed', {
        component: 'SyncEngine',
        uid,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    if (!snapshot.docs || snapshot.docs.length === 0) return;

    let deleted = 0;
    let skipped = 0;
    for (const doc of snapshot.docs) {
      const data = doc.data();
      const updatedAt = data
        ? (data as Record<string, unknown>).updatedAt
        : undefined;
      if (!isReviewEventEligibleForCloudCleanup(updatedAt, now)) {
        skipped += 1;
        continue; // Never delete a doc we can't confidently date as old.
      }
      try {
        await fn().collection(path).doc(doc.id).delete();
        deleted += 1;
      } catch (err) {
        logger.warn('SyncEngine: cleanupOldReviewEvents delete failed', {
          component: 'SyncEngine',
          uid,
          docId: doc.id,
          error: err instanceof Error ? err.message : String(err),
        });
        // Keep going — one failed delete must not abort the rest of the
        // batch; it (and any others) will be retried on the next start().
      }
    }
    if (deleted > 0 || skipped > 0) {
      logger.info('SyncEngine: cleanupOldReviewEvents finished', {
        component: 'SyncEngine',
        uid,
        candidates: snapshot.docs.length,
        deleted,
        skipped,
      });
    }
  }

  /**
   * Sprint 43 — snapshot the count per collection of local rows, used
   * by the AuthContext migration dialog to tell the user "you have X
   * favorites / Y notes on this device — migrate them?".
   *
   * Best-effort: adapters that throw are not propagated. R9-265 — they are
   * listed as `unread` (count 0): a collection not read may hold rows, and
   * left out, a total of 0 told the dialog there was nothing to ask about,
   * while the bulk push retried it on the next start (R9-257) with no question.
   */
  async exportLocalData(): Promise<
    Array<{collection: string; count: number; unread?: true}>
  > {
    const out: Array<{collection: string; count: number; unread?: true}> = [];
    for (const adapter of this.adapters.values()) {
      try {
        const rows = await adapter.pullAllLocal();
        if (rows.length > 0) {
          out.push({collection: adapter.collection, count: rows.length});
        }
      } catch (err) {
        logger.warn('SyncEngine: exportLocalData adapter failed', {
          component: 'SyncEngine',
          collection: adapter.collection,
          error: err instanceof Error ? err.message : String(err),
        });
        out.push({collection: adapter.collection, count: 0, unread: true});
      }
    }
    return out;
  }

  /**
   * Sprint 43 — mark the next maybeRunInitialBulkPush to skip queuing
   * (and persist the done-flag so subsequent sessions skip too). Used
   * by AuthContext when the user picks "Just sign in" in the migration
   * dialog.
   *
   * R9-127 — for `uid` only. With no uid (`null`: the collision branch and
   * the one with no anonymous user ask before `signInWithCredential`, so the
   * account is not known yet), the caller settles it once that sign-in is
   * over: `settle(uid)` binds it to the account the sign-in produced, and
   * `settle(null)` drops it when the sign-in failed, so it does not outlive
   * the attempt it was answered in. A handle whose skip was already taken,
   * or replaced by a later one, does nothing.
   *
   * R9-268 — `except`: a sign-in that asked nothing because the account is
   * expected to be `except` (it already made its first push here, so nothing
   * of the store goes up with it). The skip is for any OTHER account that
   * sign-in turns out to produce: that one was never asked, and its bulk push
   * would upload the store. `except`'s own `start()` leaves it, and the caller
   * drops it (`settle(null)`) once the sign-in produced that account.
   *
   * R9-692 — the skip is «do not upload what is local from before»: it does
   * not undo the retry list (R9-257) of a push the account already made, when
   * the rows that list pushes are that account's. The list names collections
   * of the local STORE, so whose it is is whose the store was when the skip
   * was asked: read here, before the sign-in claims the store for the account
   * it produces, with the rule of `loadStoreOwner` (a claim apart from the
   * marker is an unknown owner). Read on disk, not the cached owner: another
   * account may have claimed the store since this process read it. Unread:
   * unknown, and the list does not go up.
   *
   * `knownOwner` — the owner the caller knows (`AuthContext`: its
   * `previousOwner`, unknown as `null`). A claim whose writes the disk
   * refused leaves the disk naming the older owner while the caller knows
   * the owner is unknown: only both agreeing is an owner. Not given: unknown.
   */
  queueSkipNextBulkPush(
    uid: string | null = null,
    except?: string,
    knownOwner: string | null = null,
  ): {
    settle: (uid: string | null) => void;
  } {
    const owner = (async () => {
      try {
        // Both asked now, in this call: ahead of the claim's writes.
        const [claimed, marker] = await Promise.all([
          AsyncStorage.getItem(STORE_CLAIM_KEY),
          AsyncStorage.getItem(LOCAL_STORE_OWNER_KEY),
        ]);
        const onDisk =
          claimed !== null && claimed !== marker
            ? null
            : storeOwnerAccount(marker);
        return onDisk !== null && onDisk === storeOwnerAccount(knownOwner)
          ? onDisk
          : null;
      } catch {
        return null;
      }
    })();
    const skip = {uid, except, owner};
    this.skipNextBulkPush = skip;
    return {
      settle: settledUid => {
        if (this.skipNextBulkPush !== skip) return;
        if (settledUid === null) this.skipNextBulkPush = null;
        else if (skip.uid === null) skip.uid = settledUid;
      },
    };
  }

  /**
   * R9-268 — whether `uid`'s first push on this device is over: made (`'2'`)
   * or declined (`'skip'`). From then on a «Migrar» uploads nothing of the
   * store for it (see `runInitialBulkPush`: the retry list at most), so
   * `AuthContext` does not ask it the question. Not read, or the legacy `'1'`
   * (pushed once more, see `BULK_PUSH_DONE_VALUE`): false, and it is asked.
   */
  async initialBulkPushOver(uid: string): Promise<boolean> {
    try {
      const flag = await AsyncStorage.getItem(`${BULK_PUSH_FLAG_PREFIX}${uid}`);
      return flag === BULK_PUSH_DONE_VALUE || flag === BULK_PUSH_SKIP_VALUE;
    } catch {
      return false;
    }
  }

  /**
   * R9-127 — an account deletion that went through leaves a skip for the
   * NEXT account to start, whichever it is: the rows still on this device
   * were just deleted from the cloud, and a sign-in that does not ask (its
   * check of the local data could not run; before R9-158, the store's owner
   * unreadable or never recorded too) would upload them again.
   * A sign-in that asks overrules it with its answer: «Migrar» suspends it
   * (`suspendSkipAfterAccountDeletion`), and declining queues its own.
   */
  queueSkipAfterAccountDeletion(): void {
    this.deletionSkip = true;
  }

  /**
   * R9-127 — an explicit «Migrar» answered in a sign-in: the deletion skip
   * does not apply to the account that sign-in produces. Suspended at the
   * answer, before the sign-in, whose auth event can start the engine before
   * the caller resumes. The function it returns puts it back, for a sign-in
   * that then fails: the answer was for that attempt only.
   */
  suspendSkipAfterAccountDeletion(): () => void {
    const was = this.deletionSkip;
    this.deletionSkip = false;
    return () => {
      if (was) this.deletionSkip = true;
    };
  }

  // ---------- private: conflict bookkeeping ----------

  private recordConflict(record: ConflictRecord): void {
    // Replace existing record for the same doc with the latest snapshot
    // so the user always sees the most recent remote version.
    const idx = this.conflicts.findIndex(c => c.id === record.id);
    if (idx >= 0) {
      this.conflicts[idx] = record;
    } else {
      this.conflicts.push(record);
    }
    this.updateState({conflicts: [...this.conflicts]});
    logger.info('SyncEngine: conflict detected', {
      component: 'SyncEngine',
      conflictId: record.id,
      differingFields: record.differingFields.join(','),
    });
  }

  /** R9-160 — a pending conflict the other device settled by writing what
   *  this one already has. The caller applies that write. */
  private dropConflict(conflictId: string): void {
    this.conflicts = this.conflicts.filter(c => c.id !== conflictId);
    this.conflictsWrittenHere.delete(conflictId);
    this.updateState({conflicts: [...this.conflicts]});
    logger.info('SyncEngine: conflict dissolved', {
      component: 'SyncEngine',
      conflictId,
    });
  }

  /**
   * R9-190 / R9-193 / R9-207 — whether `copy` is a write of THIS device (of
   * `uid`): the one of the doc still queued, one that entry carries
   * (`PendingWrite.own`), one the server took while the doc was a conflict
   * (`ownStamps`), or the last one it took in this process while it was not
   * (`recentAcked`); or a copy that was this device's own when its delivery
   * arrived (`ownArrived`). The one answer the engine has to «is this copy
   * mine?». By `updatedAt`, until a copy of the other device arrives
   * (`noteArrived`): a copy of the other device stamped with the very same
   * millisecond would be taken for this device's own.
   */
  private isOwnCopy(
    uid: string | null,
    collection: string,
    id: string,
    copy: Record<string, unknown>,
  ): boolean {
    // R9-220 / R9-222 — see `ownArrived`.
    if (this.ownArrived.has(copy)) return true;
    const ts = updatedAtOf(copy);
    const queued = this.queue.find(
      q => q.uid === uid && q.collection === collection && q.id === id,
    );
    if (
      queued &&
      (updatedAtOf(queued.data) === ts || ownOf(queued).includes(ts))
    ) {
      return true;
    }
    const key = `${uid}\u0000${suppressKey(collection, id)}`;
    if (this.recentAcked.get(key)?.includes(ts)) return true;
    return this.ownStamps.get(collection)?.get(id)?.includes(ts) === true;
  }

  /**
   * R9-216 / R9-220 / R9-222 — a delivery of the doc just ARRIVED, in the
   * order the SDK raises them (its batch may wait in line, R9-175). A copy
   * of this device then (`isOwnCopy`) stays so for that batch (`ownArrived`):
   * the echo of W1 handled after the ack of W2 (R9-207). Any other copy means
   * the cloud moved past the last write of the doc the server had taken
   * (`recentAcked`; a write still in flight is on top of the SDK's view, so
   * no copy of the other device reaches the listener before its ack): a copy
   * delivered later with its clock is a backup the other device
   * restored, not this device's. Taken for the echo, «theirs» did not move to
   * it and keepTheirs left this phone and the cloud apart, or a held conflict
   * settled by LWW in silence (R9-216). And before the cloud moves, every
   * delivery of the doc's copy is this device's own, whatever object brings
   * it: the take-back of a rejected write, a re-attach (R9-220). Decided
   * here and not by the first copy of each clock, which the backup itself
   * was when the echo never passed through (R9-222).
   */
  private noteArrived(
    uid: string | null,
    collection: string,
    change: DocumentChange,
  ): void {
    const copy = change.doc.data() as Record<string, unknown> | undefined;
    if (!copy) return;
    const id = fromDocId(change.doc.id);
    // R9-243 — a `removed` that arrives with no write of this device to the
    // doc in flight, and is not the take-back of one the server rejected
    // (`rejectedAwaitingRevert`), is a write that took the doc out of the
    // query, or a delete: the other device's, as far as this one can tell (a
    // delete of its own, like `cleanupOldReviewEvents`, or the echo of a write
    // that went out after a `stop()` cleared `pushing`, retires clocks the
    // cloud already left behind). The copy it carries is the last one that
    // matched, this device's often, and says nothing of that write (R9-124):
    // it retires here. Retired only when the read of the `removed` was
    // processed (R9-238), a backup that arrived while that batch waited in
    // line (R9-175) was judged «mine» on arrival.
    // R9-240 (S241) — «in flight» is as of when the `removed` ARRIVES. On
    // RNFirebase the echo of a write of this device that takes the doc below
    // the floor can arrive after its ack (measured, S240), and it retires
    // here the clock that ack just noted. No write of this device goes below
    // the floor today (stamped over the known copy since S230, the restore
    // since S234); the HUECO rows of S241 pin what happens if one does. A
    // `removed` of the OTHER device raised before a write of this one and
    // delivered after its ack does the same (R9-961, open).
    const key = `${uid}\u0000${suppressKey(collection, id)}`;
    const rejectedAt = this.rejectedAwaitingRevert.get(key);
    this.rejectedAwaitingRevert.delete(key);
    const takeBack = rejectedAt === updatedAtOf(copy);
    if (
      change.type === 'removed' &&
      !(
        this.pushing?.uid === uid &&
        this.pushing.collection === collection &&
        this.pushing.id === id
      )
    ) {
      if (!takeBack) {
        this.retireOwn(uid, collection, id, copy);
        return;
      }
      // R9-247 — the take-back carries the rejected payload, but it went back
      // to the cloud's copy, which is below the floor (or gone): the other
      // device may have written it while the write was in flight. If every
      // clock of this device's of the doc is at or above the floor, none of
      // them names that copy, and they retire here too. Left to the read of
      // the `removed`, a backup the other device restored with one of them
      // arrived first when that batch waited in line, and passed for mine. A
      // clock below the floor (a backup of this device's own, R9-190) may be
      // the cloud's copy: the read decides. So it does with the own stamps
      // unread (R9-208), which may hold one.
      const floor = this.queryFloors.get(collection);
      const queued = this.queue.find(
        q => q.uid === uid && q.collection === collection && q.id === id,
      );
      const clocks = [
        ...(this.recentAcked.get(key) ?? []),
        ...(this.ownStamps.get(collection)?.get(id) ?? []),
        ...(queued ? ownOf(queued) : []),
      ];
      if (
        floor !== undefined &&
        !this.ownUnread.has(collection) &&
        clocks.every(ts => ts >= floor)
      ) {
        this.retireOwn(uid, collection, id, copy);
      }
    }
    // R9-248 — the copy a take-back carries is the rejected payload, this
    // device's own even when the rejection dropped the write (R9-182): gone
    // from the queue, `isOwnCopy` no longer knew it. Taken for the other
    // device's, it retired the stamp of this device's backup in the cloud,
    // the read of the `removed` found that backup «theirs», and the mark of
    // a held conflict moved to it: «mine» against «mine».
    //
    // R9-240 (S241) — nor is a copy the SDK raised with a write of this
    // device to the doc still pending (the doc's own `hasPendingWrites`):
    // that is this device's view, the cloud's copy with its write on top,
    // whatever the engine knows of that write by now. On RNFirebase the
    // answer of a `set` goes straight to JS while each snapshot waits its
    // turn to be serialised whole, so with hundreds of docs in the view the
    // echo of W1 arrives after the ACK of W2 (measured, S240): `recentAcked`
    // and `ownStamps` hold W2's clock alone by then (R9-237, R9-239), the
    // echo passed for a copy of the other device and retired it, and W1
    // showed against W2 as «theirs», at once and, with the next edit, after
    // a restart: «mine» against «mine». Only this way round: a copy with
    // nothing pending says nothing (the cloud's copy of a write the server
    // took comes so too), and a `removed` never carries the flag.
    const pending =
      change.type !== 'removed' &&
      change.doc.metadata?.hasPendingWrites === true;
    if (pending || takeBack || this.isOwnCopy(uid, collection, id, copy)) {
      this.ownArrived.add(copy);
      return;
    }
    // R9-961 (S241, open) — «the cloud moved past this device's last write»
    // holds for a copy the SDK raised AFTER that write. On RNFirebase one it
    // raised BEFORE can arrive after the write's ack (the answer overtakes
    // it): a copy of the other device that write landed on top of, or the
    // take-back of an earlier rejected write. It retires here the clock the
    // ack just noted, and passes for the cloud's last copy. Measured in the
    // mock's line (the «espejo» and «reversion tardia» rows of S241); a
    // `removed` so delayed does the same in the branch above.
    this.retireOwn(uid, collection, id, copy);
  }

  /**
   * R9-220 / R9-238 — a copy of the other device reached this device: the
   * cloud moved past the writes of the doc the server had taken, and this
   * device's clocks of them go (see `noteArrived`). Delivered, or found by
   * the read of a `removed` (`handleSnapshot`): a copy below the floor
   * reaches the engine only that way, and a backup with one of those clocks
   * stayed «mine» after it.
   */
  private retireOwn(
    uid: string | null,
    collection: string,
    id: string,
    copy: Record<string, unknown>,
  ): void {
    // R9-234 — see `ownRetired`.
    if (this.ownUnread.has(collection)) {
      const byId =
        this.ownRetired.get(collection) ?? new Map<string, number[]>();
      byId.set(id, [...(byId.get(id) ?? []), updatedAtOf(copy)]);
      this.ownRetired.set(collection, byId);
    }
    // R9-663 — on disk too (see `recentAcked`).
    let write = this.recentAcked.delete(
      `${uid}\u0000${suppressKey(collection, id)}`,
    );
    if (write) this.marksDirty = true;
    // R9-223 — and the ones the doc's queued entry carries (`own`): the
    // backup with one of them was «mine» by the queue. On disk, for a restart
    // with the entry still waiting. Changed in place: an entry is known by
    // its object when its push comes back (R9-11).
    const queued = this.queue.find(
      q => q.uid === uid && q.collection === collection && q.id === id,
    );
    if (queued && ownOf(queued).length > 0) {
      delete queued.own;
      write = true;
    }
    // R9-224 — and the doc's own stamps (`ownStamps`), which are on disk: the
    // backup with one of them was «mine» in this process and after a restart.
    if (this.ownStamps.get(collection)?.has(id)) {
      this.forgetOwnStamps(collection, id);
      write = true;
    }
    if (write) void this.persistQueue();
  }

  /** R9-193 — whether `id` is a pending conflict, in memory or held. */
  private isConflictDoc(collection: string, id: string): boolean {
    return (
      this.isHeldConflict(collection, id) ||
      this.conflicts.some(c => c.collection === collection && c.docId === id)
    );
  }

  /**
   * R9-193 — the server took `item`: while its doc is a conflict, its clock
   * becomes the doc's own stamp (see `ownStamps`). Written with the next
   * write of the queue, which is the one that drops the entry. Otherwise it
   * goes to `recentAcked`: in memory, and (R9-663) on disk with the marks, in
   * that same write of the queue.
   */
  private noteOwnAcked(item: PendingWrite): void {
    if (!this.isConflictDoc(item.collection, item.id)) {
      // R9-194 / R9-207 / R9-237 — see `recentAcked`: this one, alone.
      const key = `${item.uid}\u0000${suppressKey(item.collection, item.id)}`;
      this.recentAcked.set(key, withStamp([], updatedAtOf(item.data)));
      // R9-663 — on disk with the queue that drops the entry (see
      // `recentAcked`).
      this.marksDirty = true;
      return;
    }
    // R9-239 — see `ownStamps`: this one, alone.
    const byId = this.ownStamps.get(item.collection) ?? new Map();
    byId.set(item.id, withStamp([], updatedAtOf(item.data)));
    this.ownStamps.set(item.collection, byId);
    this.ownDirty.add(item.collection);
  }

  /** R9-193 — the doc is no conflict any more: its own stamps go. */
  private forgetOwnStamps(collection: string, id: string): void {
    if (this.ownStamps.get(collection)?.delete(id)) {
      this.ownDirty.add(collection);
    }
  }

  /**
   * R9-208 — read again a table the attach could not read (see `ownUnread`)
   * and add it to the map in memory, for the docs that are still conflicts
   * (the load drops the others too) and this session did not decide
   * (R9-234). Then the write that waited for it goes out; if this read
   * fails as well, the queue goes without the table, once no other table is
   * being read (R9-218).
   */
  private async rereadOwn(collection: string, uid: string): Promise<void> {
    const session = this.flushSession;
    if (this.ownRereading.get(collection) === session) return;
    this.ownRereading.set(collection, session);
    let raw: string | null | undefined;
    try {
      raw = await AsyncStorage.getItem(ownStorageKey(collection, uid));
    } catch (err) {
      logger.warn('SyncEngine: failed to read own conflict stamps again', {
        component: 'SyncEngine',
        collection,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    this.ownRereading.delete(collection);
    // After a `stop()` the map is the next session's; `stop()` wrote the queue.
    if (session !== this.flushSession) return;
    if (raw !== undefined && this.ownUnread.has(collection)) {
      const byId =
        this.ownStamps.get(collection) ?? new Map<string, number[]>();
      // R9-234 — not a doc this session already decided: one with stamps in
      // memory (the server took a write of it since the attach, R9-239), or
      // one a copy the table does not know retired (see `ownRetired`).
      const retired = this.ownRetired.get(collection);
      for (const [id, stamps] of Object.entries(parseOwnTable(raw))) {
        if (
          !Array.isArray(stamps) ||
          !this.isConflictDoc(collection, id) ||
          byId.has(id) ||
          retired?.get(id)?.some(ts => !stamps.includes(ts))
        ) {
          continue;
        }
        let read: number[] = [];
        for (const ts of stamps) read = withStamp(read, ts);
        if (read.length > 0) byId.set(id, read);
      }
      this.ownStamps.set(collection, byId);
      this.ownUnread.delete(collection);
      this.ownRetired.delete(collection);
      this.ownDirty.add(collection);
    }
    if (raw === undefined) this.ownGaveUp.add(collection);
    void this.persistQueue();
  }

  /** R9-192 — a copy of the other device that the read of a `removed` found
   *  while this device's write waits (the answer is not applied): the conflict
   *  still pending in memory shows it as «theirs». */
  private refreshTheirs(
    adapter: AnyAdapter,
    id: string,
    copy: SyncEntity<Record<string, unknown>>,
  ): void {
    const pending = this.conflicts.find(
      c => c.collection === adapter.collection && c.docId === id,
    );
    if (!pending) return;
    const differing = this.conflictFields(
      adapter,
      pending.localVersion,
      copy,
      copy.deleted === true,
    );
    this.recordConflict({
      ...pending,
      remoteVersion: copy,
      differingFields:
        differing.length > 0 ? differing : pending.differingFields,
    });
  }

  /** R9-161 — see `conflictsWrittenHere`. */
  private noteOwnWrite(collection: string, id: string): void {
    const conflictId = `${collection}__${id}`;
    if (this.conflicts.some(c => c.id === conflictId)) {
      this.conflictsWrittenHere.add(conflictId);
    }
  }

  /** R9-161 — whether `uid` has a write of this doc waiting in the queue
   *  (not yet acknowledged, so not in the cloud yet). */
  private hasQueuedWrite(
    uid: string | null,
    collection: string,
    id: string,
  ): boolean {
    return this.queue.some(
      q => q.uid === uid && q.collection === collection && q.id === id,
    );
  }

  /**
   * R9-160 — the material fields a conflict between `local` and `remote`
   * shows. When one side no longer exists (a tombstone, or no local copy),
   * all of them: the whole doc is what the user is choosing about.
   */
  private conflictFields(
    adapter: AnyAdapter,
    local: Record<string, unknown> | null,
    remote: Record<string, unknown>,
    deleted: boolean,
  ): string[] {
    const material = adapter.getMaterialFields?.() ?? [];
    if (deleted || !local) return [...material];
    return material.filter(f => !valuesEqual(local[f], remote[f]));
  }

  // ---------- public: conflict resolution ----------

  /** Sprint 43 — current pending conflicts. Snapshot, safe to keep. */
  getConflicts(): readonly ConflictRecord[] {
    return [...this.conflicts];
  }

  /**
   * R9-36 — the local copy of a conflicted doc as it is NOW.
   *
   * `conflict.localVersion` is a snapshot taken when the conflict was
   * detected, and a conflict waits for the user to open the screen: in the
   * meantime they can keep editing that same doc. The conflicts screen shows
   * "mine" and seeds (and bases) the merge from this, not from the snapshot.
   *
   * Throws when the copy cannot be read, or the conflict or its adapter is
   * gone; `null` means the doc no longer exists here.
   */
  async readCurrentLocal(
    conflictId: string,
  ): Promise<SyncEntity<Record<string, unknown>> | null> {
    const conflict = this.conflicts.find(c => c.id === conflictId);
    if (!conflict) {
      throw new Error(`readCurrentLocal: unknown conflict ${conflictId}`);
    }
    const adapter = this.adapters.get(conflict.collection);
    if (!adapter) {
      throw new Error(
        `readCurrentLocal: no adapter for ${conflict.collection}`,
      );
    }
    return (await adapter.getLocal(conflict.docId)) as SyncEntity<
      Record<string, unknown>
    > | null;
  }

  /**
   * Resolve a pending conflict. `keepMine` re-stamps the local doc with
   * now and pushes (so it wins next sync); `keepTheirs` applies the
   * remote locally; `merge` applies mergedValue + pushes.
   *
   * The resolved record is logged to users/{uid}/conflicts/{id} for
   * cross-device audit (best-effort, errors are warned not thrown).
   *
   * `keepMine` rejects, leaving the conflict pending and touching nothing,
   * when the local copy cannot be read or no longer exists (R9-36).
   *
   * R9-128 — every choice rejects the same way when the local write fails:
   * the adapter rejects, and its rejection leaves here before anything is
   * settled. The conflict stays pending, the doc stays held below the query
   * floor, the cursor does not move and nothing is queued; the conflicts
   * screen shows its error and the user can choose again. An adapter that
   * swallowed the failure made it look resolved: the conflict went away, the
   * cursor moved past «theirs», and this device kept «mine» for good.
   */
  async resolveConflict(
    conflictId: string,
    choice: ConflictChoice,
    mergedValue?: SyncEntity<Record<string, unknown>>,
  ): Promise<void> {
    const conflict = this.conflicts.find(c => c.id === conflictId);
    if (!conflict) {
      logger.warn('SyncEngine: resolveConflict for unknown id', {
        component: 'SyncEngine',
        conflictId,
      });
      return;
    }
    const adapter = this.adapters.get(conflict.collection);
    if (!adapter) {
      logger.warn('SyncEngine: no adapter for conflict collection', {
        component: 'SyncEngine',
        collection: conflict.collection,
      });
      return;
    }

    const now = Date.now();
    // R9-126 (S230) — the `updatedAt` of what this resolution writes and
    // pushes (keepMine, the merge, and keepTheirs when it pushes): the user
    // chose it NOW, after «mine» and after «theirs», and its clock has to
    // say so (`nextUpdatedAt`). This device's, unless one of those is not
    // behind it (the other device's clock runs ahead): then one past the
    // newest clock known of the doc (`newestClockOf`: both sides of the
    // conflict, what this device wrote or queued since) and of `more`.
    // Stamped with `Date.now()` alone, the choice was «older» than the copy
    // it was made against: the other device ignored it, a re-delivery of
    // «theirs» took this phone back to it by LWW, and with LWW in the rules
    // the server denies it for good. Only `updatedAt`: the audit record's
    // `resolvedAt` is the time it happened.
    const stampOver = (...more: number[]): number =>
      nextUpdatedAt(
        Math.max(
          this.newestClockOf(conflict.collection, conflict.docId),
          ...more,
        ),
        now,
      );
    // R9-153 — like a snapshot batch, a resolution belongs to its session:
    // after an `await` that comes back past a `stop()`, `this.uid` is the
    // next account's and `queueWrite` would push into THEIR cloud.
    const session = this.flushSession;
    const isCurrent = () => session === this.flushSession;
    const uid = this.uid;
    let resolvedValue: SyncEntity<Record<string, unknown>>;
    let pushTheirs = false;

    if (choice === 'keepMine') {
      // R9-36 — "mine" is the local copy NOW, not `conflict.localVersion`.
      // That is a snapshot from detection time, and conflicts wait for the
      // user: pushing it re-stamped with `now` reverted every edit made to
      // the doc since, and once that edit was more than CONFLICT_WINDOW_MS
      // old the echo came back as plain LWW and overwrote it locally too.
      // A read that fails, or finds the doc gone, resolves nothing: a
      // `null` is not "keep an empty doc" (and the notes and highlights
      // adapters no longer answer a failed read with `null`: R9-46, R9-132),
      // so neither the snapshot nor a tombstone is safe to push in its place.
      // R9-160 — and the local copy now is always THIS device's: nothing the
      // other device writes lands in it while the conflict waits.
      const current = (await adapter.getLocal(conflict.docId)) as SyncEntity<
        Record<string, unknown>
      > | null;
      if (!isCurrent()) {
        throw new Error('resolveConflict: the session ended while resolving');
      }
      if (!current) {
        throw new Error('resolveConflict: keepMine found no local copy');
      }
      // R9-126 (S230) — stamped once «mine» is read: over that row's clock.
      resolvedValue = {...current, updatedAt: stampOver(updatedAtOf(current))};
      // R9-204 — the local row takes the new stamp too, as merge and
      // keepTheirs already do. Left at its old `updatedAt`, a restart before
      // the push landed re-delivered «theirs» (the cursor waits below it,
      // R9-183) inside the 30 s window of that row, and the conflict the user
      // had just answered came back.
      await this.withLocalWriteSuppressed(
        conflict.collection,
        conflict.docId,
        () =>
          adapter.applyRemoteUpsert(
            conflict.docId,
            resolvedValue as SyncEntity<unknown>,
          ),
      );
      if (!isCurrent()) {
        throw new Error('resolveConflict: the session ended while resolving');
      }
      this.queueWrite(conflict.collection, conflict.docId, resolvedValue);
    } else if (choice === 'keepTheirs') {
      // R9-161 — "the cloud already has theirs" holds only while nothing of
      // this device's reached it since, or waits in the queue to: its delete
      // (then keepMine and the merge have nothing to work with, and this is
      // the only way out), an edit the user kept making, one that could not
      // upload. Then theirs is pushed too, re-stamped: the other devices may
      // already hold that newer write, and LWW would ignore theirs with its
      // old date. Otherwise nothing is pushed: the cloud has it.
      // R9-782 — and in the newer engine: an edit made here while the
      // conflict waited went to its queue (`forwardWrites`), and its mark
      // with it (`noteOwnWrite` runs there).
      const shared = this.sameAccountWriter(uid);
      pushTheirs =
        this.conflictsWrittenHere.has(conflict.id) ||
        this.hasQueuedWrite(uid, conflict.collection, conflict.docId) ||
        (shared !== null &&
          (shared.conflictsWrittenHere.has(conflict.id) ||
            shared.hasQueuedWrite(uid, conflict.collection, conflict.docId)));
      // R9-126 (S230) — over the write that makes it push, too: the one
      // queued here (`newestClockOf`), or in the newer engine (R9-782).
      resolvedValue = pushTheirs
        ? {
            ...conflict.remoteVersion,
            updatedAt: stampOver(
              shared?.newestClockOf(conflict.collection, conflict.docId) ?? 0,
            ),
          }
        : conflict.remoteVersion;
      // R9-160 — "theirs" can be a delete now: the other device deleted the
      // doc while the conflict waited.
      const theirsDeleted = resolvedValue.deleted === true;
      await this.withLocalWriteSuppressed(
        conflict.collection,
        conflict.docId,
        () =>
          theirsDeleted
            ? adapter.applyRemoteDelete(conflict.docId)
            : adapter.applyRemoteUpsert(
                conflict.docId,
                resolvedValue as SyncEntity<unknown>,
              ),
      );
    } else {
      if (!mergedValue) {
        throw new Error('resolveConflict: merge choice requires mergedValue');
      }
      resolvedValue = {
        ...mergedValue,
        updatedAt: stampOver(updatedAtOf(mergedValue)),
      };
      await this.withLocalWriteSuppressed(
        conflict.collection,
        conflict.docId,
        () =>
          adapter.applyRemoteUpsert(
            conflict.docId,
            resolvedValue as SyncEntity<unknown>,
          ),
      );
    }
    // R9-153 — keepTheirs and merge wait on the local apply. Past a `stop()`
    // everything below would run in the next account's session: merge's
    // push into their cloud, this audit record into their `conflicts`, and
    // the cursor and the unsettled set into their cache.
    if (!isCurrent()) {
      throw new Error('resolveConflict: the session ended while resolving');
    }
    if (choice === 'merge') {
      this.queueWrite(conflict.collection, conflict.docId, resolvedValue);
    }
    // R9-663 — «theirs» as the cloud has it is in the local store now.
    if (
      choice === 'keepTheirs' &&
      !pushTheirs &&
      resolvedValue.deleted !== true
    ) {
      this.theirsApplied.set(
        suppressKey(conflict.collection, conflict.docId),
        updatedAtOf(resolvedValue),
      );
      this.marksDirty = true;
      if (!this.queueUnread) void this.persistQueue();
    }
    if (pushTheirs) {
      if (resolvedValue.deleted === true) {
        this.queueDelete(conflict.collection, conflict.docId, resolvedValue);
      } else {
        this.queueWrite(conflict.collection, conflict.docId, resolvedValue);
      }
    }

    this.conflicts = this.conflicts.filter(c => c.id !== conflictId);
    this.conflictsWrittenHere.delete(conflictId);
    this.updateState({conflicts: [...this.conflicts]});
    // R9-193 — and so are its own stamps. R9-236 — now, not when the echo of
    // the resolution settles the doc: that echo can wait in line (R9-175)
    // past the ack, and a backup with the last one arriving meanwhile was
    // «mine».
    this.forgetOwnStamps(conflict.collection, conflict.docId);

    // R9-39 / R9-106 — the doc is settled: stop holding the query floor
    // below it. Only THIS doc: another pending conflict of the collection
    // stays held, even though the cursor below may jump to "now" (keepMine,
    // merge) — before the unsettled set, that jump buried it.
    // R9-791 — written only by the engine that writes the queue (see
    // `settleResolvedElsewhere`): from an older engine, its set went over
    // the newer one's on the shared key, and a doc held only there left the
    // disk (its conflict was gone after a restart). That engine writes its
    // own set when it settles the doc (R9-782), or keeps it held while it
    // shows another version.
    if (
      this.releaseHeld(conflict.collection, conflict.docId) &&
      this.queueWriter() === null
    ) {
      void this.saveUnsettled(conflict.collection, uid, isCurrent);
    }
    // R9-782 — and in the newer engine that shows it too (see
    // `settleResolvedElsewhere`). R9-790 — and in an older one, whose tree is
    // still mounted: resolved in the new tree, the old one kept showing it,
    // and a keepTheirs there (no mark, nothing queued: the push went from the
    // new engine) left this phone in «theirs» and the cloud in «mine». Every
    // engine whose provider is mounted, of the same account (the rule of
    // `sameAccountWriter`); none unmounted (R9-761).
    const theirsAt =
      choice === 'keepTheirs' && !pushTheirs && resolvedValue.deleted !== true
        ? updatedAtOf(resolvedValue)
        : null;
    for (const other of mountedEngines) {
      if (other !== this && uid !== null && other.uid === uid) {
        other.settleResolvedElsewhere(conflict, theirsAt);
      }
    }

    // Quota hardening — this doc's timestamp was withheld from the
    // cursor while the conflict was pending (see handleSnapshot); now
    // that the user has settled it, fold it in so a future reattach
    // doesn't needlessly re-read it. Safe either way — omitting this
    // would only cost an extra (never a lost) read on some future
    // reattach.
    const resolvedTs =
      typeof resolvedValue.updatedAt === 'number'
        ? resolvedValue.updatedAt
        : now;
    // R9-183 — through the collection's chain, like a batch (R9-175): moved
    // while a batch waited (the read of a `removed`, a `getLocal`), keepMine
    // and merge took the cursor to "now", past the changes that batch had not
    // applied yet, and if the batch was then cut short they stayed below every
    // later floor. Waiting its turn, it can come back after a `stop()`: then
    // the cursor, and `this.uid`, are the next session's.
    // R9-941 (S233) — nor with the collection's listener down (`down`): the
    // cursor says a listener delivered everything before it, and none is
    // there to. keepMine and the merge took it to "now", and a doc the other
    // device wrote after the listener failed, more than 5 min before, stayed
    // below the next attach's floor: here never, without a word. As the
    // comment above says, left where it is the cursor costs a read at the
    // next attach, never a change. Checked when its turn comes: the listener
    // may fail while it waits.
    this.enqueueSnapshot(conflict.collection, async () => {
      if (
        isCurrent() &&
        this.serverSync.get(conflict.collection)?.down !== true
      ) {
        await this.advanceCursor(conflict.collection, resolvedTs);
      }
    });

    void this.logResolvedConflict({
      ...conflict,
      resolvedAt: now,
      choice,
      resolvedValue,
    });
  }

  /**
   * R9-782 — an older engine (its tree still mounted, the same account)
   * resolved a conflict this one shows too: both listen to the same cloud,
   * and both detected it. Its push came here (`forwardWrites`), and the echo
   * is a copy of this device's own, which settles nothing pending; after a
   * keepTheirs with nothing to push, nothing comes at all. The conflicts
   * screen of the new tree reads this engine (its provider), and kept
   * showing what the user had already answered (a resolution that was on
   * its way in the old tree's screen when the new tree mounted), with the
   * doc held below the floor and put back on disk with its next write of
   * the unsettled set. Settled here as `resolveConflict` settles its own,
   * while it shows the same «theirs» (see below). `theirsAt` — keepTheirs with
   * nothing pushed: «theirs» is in the local store (see `theirsApplied`);
   * the older engine's marks no longer reach the disk (see `mounted`).
   * R9-790 — the same, the other way: the newer engine resolved it, and
   * this older one, its tree still mounted, kept showing it.
   */
  private settleResolvedElsewhere(
    resolved: ConflictRecord,
    theirsAt: number | null,
  ): void {
    const shown = this.conflicts.find(c => c.id === resolved.id);
    if (!shown) return;
    // R9-782 (revS2 #1) — only the same version: a newer copy of the other
    // device this engine already took (the older one still had it in line,
    // R9-175) is a choice the user has not made. Settled here, keepMine left
    // it shown in the old tree or nowhere, and keepTheirs left this phone in
    // the older «theirs» and the cloud in that copy, with nothing shown. A
    // copy with the other device's clock behind is just as new: by clock,
    // not «newer than». The cost: with THIS engine behind (the older one
    // took the copy first), the conflict it shows stays, as before R9-782.
    if (
      updatedAtOf(shown.remoteVersion) !== updatedAtOf(resolved.remoteVersion)
    ) {
      return;
    }
    if (theirsAt !== null) {
      this.theirsApplied.set(
        suppressKey(shown.collection, shown.docId),
        theirsAt,
      );
      this.marksDirty = true;
      if (!this.queueUnread) void this.persistQueue();
    }
    this.conflicts = this.conflicts.filter(c => c.id !== shown.id);
    this.conflictsWrittenHere.delete(shown.id);
    this.updateState({conflicts: [...this.conflicts]});
    this.forgetOwnStamps(shown.collection, shown.docId);
    // R9-790 (revS2 P1) — released here, written only by the engine that
    // writes the queue (the guard of `persistQueue`, see `mounted`). The
    // unsettled key is shared: written by an older engine told of a
    // resolution, its own set went over the newer one's, and a doc held only
    // there (not processed here yet) left the disk; after a restart its
    // conflict was gone, in silence.
    if (
      this.releaseHeld(shown.collection, shown.docId) &&
      this.queueWriter() === null
    ) {
      const session = this.flushSession;
      void this.saveUnsettled(
        shown.collection,
        this.uid,
        () => session === this.flushSession,
      );
    }
  }

  private async logResolvedConflict(
    record: ResolvedConflictRecord,
  ): Promise<void> {
    if (!this.uid) return;
    const fn = getFirestore();
    if (!fn) return;
    try {
      // Sprint 78 — the record NESTS whole entities (localVersion/
      // remoteVersion/resolvedValue); a single undefined field anywhere in
      // them would make Firestore reject the whole audit write.
      await fn()
        .collection(`users/${this.uid}/conflicts`)
        .doc(record.id)
        .set(deepNullifyUndefined(record));
    } catch (err) {
      logger.warn('SyncEngine: logResolvedConflict failed', {
        component: 'SyncEngine',
        conflictId: record.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * Sprint 49 — one-shot read of the resolved-conflict audit log that
   * logResolvedConflict writes to users/{uid}/conflicts. Read-only: this
   * collection is NOT a synced dataset (no adapter, no local store, no
   * onSnapshot listener), so the analytics dashboard fetches it directly
   * on demand instead of mirroring it. Returns [] when the engine is
   * inactive or the native firestore module is unavailable (jest/web).
   *
   * Defensive: only docs that carry a resolution (numeric resolvedAt +
   * string choice) are returned, so a half-written or foreign doc can't
   * break the aggregation.
   *
   * Quota hardening — capped at the most recent MAX_RESOLVED_CONFLICTS
   * (ordered by resolvedAt desc) instead of reading the whole collection.
   * Conflicts only arise from concurrent edits on the same doc across
   * devices within CONFLICT_WINDOW_MS, so this is a rare event in
   * practice; the cap is a backstop against unbounded growth, not an
   * expected truncation. If it ever binds, the dashboard reflects the
   * most recent conflicts rather than the true lifetime total.
   */
  async fetchResolvedConflicts(): Promise<ResolvedConflictRecord[]> {
    if (!this.uid) return [];
    const fn = getFirestore();
    if (!fn) return [];
    try {
      const snap = await fn()
        .collection(`users/${this.uid}/conflicts`)
        .orderBy('resolvedAt', 'desc')
        .limit(MAX_RESOLVED_CONFLICTS)
        .get();
      const out: ResolvedConflictRecord[] = [];
      for (const doc of snap.docs) {
        const data = doc.data();
        if (!data) continue;
        if (
          typeof data.resolvedAt === 'number' &&
          typeof data.choice === 'string'
        ) {
          out.push(data as unknown as ResolvedConflictRecord);
        }
      }
      return out;
    } catch (err) {
      logger.warn('SyncEngine: fetchResolvedConflicts failed', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  // ---------- private: initial bulk push ----------

  /** R9-126 option E — no bulk push of this session reads the clocks any
   *  more: the maps go. */
  private dropBulkClocks(): void {
    this.bulkClocksWanted = false;
    for (const sync of this.serverSync.values()) sync.clocks = null;
  }

  private async maybeRunInitialBulkPush(uid: string): Promise<void> {
    // R9-126 option E — see `dropBulkClocks`; every way out drops them.
    const session = this.flushSession;
    try {
      await this.runInitialBulkPush(uid);
    } finally {
      if (session === this.flushSession) this.dropBulkClocks();
    }
  }

  private async runInitialBulkPush(uid: string): Promise<void> {
    const flagKey = `${BULK_PUSH_FLAG_PREFIX}${uid}`;
    const session = this.flushSession;
    const skip = this.skipNextBulkPush;
    // R9-127 — only the account it was asked for (or the sign-in still in
    // flight it was armed for) takes it; another uid's start leaves it. The
    // deletion skip is for whichever account starts next.
    const own =
      skip !== null &&
      (skip.uid === null || skip.uid === uid) &&
      skip.except !== uid;
    if (own || this.deletionSkip) {
      // User opted out of migrating their local-only data into this
      // (existing) Google account. Persist the flag so subsequent
      // sessions also skip, then clear the in-memory marker.
      if (own) this.skipNextBulkPush = null;
      const deletion = this.deletionSkip;
      this.deletionSkip = false;
      // R9-692 — with the push already made (`'2'`) and the store this
      // account's when the skip was asked, there is nothing «from before» to
      // skip: its retry list goes on below, and the flag stays `'2'` so that a
      // list that fails again is retried by the next `start()`. Another
      // account's store, an unknown owner or a deletion skip: as before, and
      // the list stays on disk.
      let ownRetry = false;
      if (own && !deletion && skip !== null) {
        try {
          ownRetry =
            (await skip.owner) === uid &&
            (await AsyncStorage.getItem(flagKey)) === BULK_PUSH_DONE_VALUE;
        } catch {
          ownRetry = false;
        }
      }
      if (!ownRetry) {
        try {
          await AsyncStorage.setItem(flagKey, BULK_PUSH_SKIP_VALUE);
        } catch {
          // R9-597 — not written: the skip is not spent. Put back, the next
          // `start()` of this account skips (and writes) again; released, it
          // ran the whole bulk push: up went what was just deleted from the
          // cloud, or what the person declined to migrate. Bound to this
          // account (a sign-in in flight produced it), unless a later skip
          // took its place meanwhile.
          if (own && skip !== null && this.skipNextBulkPush === null) {
            if (skip.uid === null) skip.uid = uid;
            this.skipNextBulkPush = skip;
          }
          if (deletion) this.deletionSkip = true;
        }
        logger.info('SyncEngine: bulk push skipped by user', {
          component: 'SyncEngine',
          uid,
        });
        return;
      }
    }
    const retryKey = `${BULK_PUSH_RETRY_PREFIX}${uid}`;
    // R9-257 — with the push done, the collections still to push, if any.
    let only: Set<string> | null = null;
    try {
      const done = await AsyncStorage.getItem(flagKey);
      // Legacy '1' deliberately falls through: re-push once to heal the
      // entries the pre-fix engine dropped (see BULK_PUSH_DONE_VALUE).
      if (done === BULK_PUSH_SKIP_VALUE) return;
      if (done === BULK_PUSH_DONE_VALUE) only = new Set();
    } catch {
      // R9-263 — not read: nothing this time, as with the list below. Pushed
      // again, the rows of an account already pushed went back over the
      // cloud with their clocks, over a newer copy there (R9-126). The flag is
      // a short value: no read of it fails every time for its size (unlike
      // the queue, R9-212), so the next `start()` reads it.
      return;
    }
    if (only) {
      // Not read, or not a list: nothing this time (the list stays on disk
      // for the next start), never every collection again.
      try {
        const retry: unknown = JSON.parse(
          (await AsyncStorage.getItem(retryKey)) ?? '[]',
        );
        if (Array.isArray(retry)) {
          for (const c of retry) if (typeof c === 'string') only.add(c);
        }
      } catch {
        return;
      }
      if (only.size === 0) return;
    }
    let queuedCount = 0;
    const failed: string[] = [];
    for (const adapter of this.adapters.values()) {
      if (only && !only.has(adapter.collection)) continue;
      // R9-126 option E — first the cloud's copy of every doc, applied here by
      // LWW (see `serverSync`). Ended by `stop()`: no flag and no list, so
      // the next `start()` runs it. Failed: as a failed read below (R9-257).
      // Offline it waits while the process lives; nothing was written yet.
      const sync = this.serverSync.get(adapter.collection);
      const synced: ServerSyncResult = sync ? await sync.done : 'error';
      if (synced === 'stopped' || session !== this.flushSession) return;
      if (synced === 'error') {
        failed.push(adapter.collection);
        continue;
      }
      try {
        const rows = await adapter.pullAllLocal();
        if (session !== this.flushSession) return;
        for (const row of rows) {
          // R9-126 option E — a row the cloud already holds at the same clock
          // or a newer one does not go up: it is the cloud's copy that LWW
          // applied, or the local side of a conflict the person still has to
          // pick. Pushed, it rewrote the whole cloud of an account with data
          // (a write per doc, R9-29), or the old side over the newer one.
          const cloud = sync?.clocks?.get(row.id);
          if (
            cloud !== undefined &&
            updatedAtOf(row.data as {updatedAt?: unknown}) <= cloud
          ) {
            continue;
          }
          this.upsertQueueEntry({
            uid,
            collection: adapter.collection,
            id: row.id,
            // Cast: SyncEntity<unknown> is structurally a SyncEntity<object>
            // (every adapter's T is an object in practice).
            // `deleted: false` for the same reason `queueWrite` stamps it
            // (R9-45): `pullAllLocal` only ever returns rows that EXIST
            // locally, so under `{merge: true}` this is what clears a stale
            // server tombstone left by an earlier delete of the same
            // natural-key id.
            data: {
              ...(row.data as SyncEntity<object>),
              deleted: false,
              deletedAt: null,
            },
            queuedAt: Date.now(),
            attempts: 0,
          });
          queuedCount += 1;
        }
      } catch (err) {
        logger.warn('SyncEngine: pullAllLocal failed during bulk push', {
          component: 'SyncEngine',
          collection: adapter.collection,
          error: err instanceof Error ? err.message : String(err),
        });
        failed.push(adapter.collection);
      }
    }
    // R9-257 — a collection to retry with no adapter this time stays.
    if (only) {
      for (const collection of only) {
        if (!this.adapters.has(collection)) failed.push(collection);
      }
    }
    // R9-705 (S199) — not with the queue unread (see `queueUnread`): the rows
    // just queued are in memory only, and with a read of the queue that never
    // comes back they stay there for the whole session. The flag (or the list
    // without a collection pushed now) told the next `start()` they were done,
    // and a process that died before the server took them lost them for good.
    // Left as they were, the next `start()` runs this push again. That repeat
    // is idempotent: a row the cloud holds at its clock or a newer one does
    // not go up (`serverSync`), and one still queued is the same entry
    // (`upsertQueueEntry`). The cost is that repeat, once per start with the
    // queue unread at this point (and the question of `AuthContext` on a
    // sign-in meanwhile, see `initialBulkPushOver`). With nothing queued,
    // the cloud holds every row at its clock or a newer one, as this device
    // sees it (a write still in flight counts: the SDK keeps it): nothing of
    // this push waits in memory only, and the flag is written.
    if (!this.queueUnread || queuedCount === 0) {
      try {
        await AsyncStorage.setItem(flagKey, BULK_PUSH_DONE_VALUE);
        if (failed.length > 0) {
          await AsyncStorage.setItem(retryKey, JSON.stringify(failed));
        } else {
          await AsyncStorage.removeItem(retryKey);
        }
      } catch {
        // best-effort; if we can't persist, next session retries the push
      }
    }
    if (queuedCount > 0) {
      logger.info('SyncEngine: initial bulk push queued', {
        component: 'SyncEngine',
        uid,
        queuedCount,
      });
      void this.flush();
    }
  }

  // ---------- private: flush ----------

  /**
   * Try to push every queued write. Re-entrant safe (guarded by
   * flushInFlight) — a second concurrent call returns immediately.
   */
  private async flush(): Promise<void> {
    if (this.flushInFlight) return;
    // R9-668 — a restore is still writing what it queued (`queueRestored`):
    // its `release()` asks again.
    if (this.pushesHeld > 0) return;
    if (!this.uid) return;
    if (!this.state.isOnline) return;
    // R9-33 — nothing DUE, not merely nothing queued. Testing the raw queue
    // here would take the lock and rewrite the queue to disk on every periodic
    // tick for a user whose only entries are another account's parked writes
    // or their own writes waiting out a backoff.
    if (this.flushableCount() === 0) return;
    const fn = getFirestore();
    if (!fn) return;

    this.flushInFlight = true;
    // R9-126 (S230) — see `flushAgain`: asked for from here on.
    this.flushAgain = false;
    // R9-104 — the session this flush belongs to. Every `await` below can come
    // back after `stop()`; from then on `isCurrent()` is false for good.
    const session = this.flushSession;
    const isCurrent = () => session === this.flushSession;
    // Sprint 47 — track whether the loop bailed on an error so we know
    // whether a non-empty queue afterwards is genuinely-new work (safe to
    // re-flush) vs. a failed push we must NOT hot-loop on.
    let erroredOut = false;
    try {
      // Snapshot the current queue — flushes that come in mid-loop will
      // be picked up on the next call.
      //
      // R9-22 — ONLY this account's entries. A previous user's unflushed
      // writes stay parked in the queue until that user signs back in;
      // draining them here would write their data into whoever is signed in
      // now, and for the natural-key adapters (memoryCards on the verseKey,
      // highlights on the verseId) a parked tombstone would delete the
      // current user's row on every device they own.
      //
      // R9-33 — and only the entries whose backoff window has elapsed. A
      // permanently-failing entry therefore stops blocking the ones behind
      // it: the loop still breaks on its error, but on the next flush it is
      // skipped entirely and the rest get their turn.
      const activeUid = this.uid;
      const dueAt = Date.now();
      const items = this.queue.filter(q => this.isDue(q, activeUid, dueAt));
      for (const item of items) {
        // R9-184 — `items` is a photo taken when this flush started, and every
        // push before this one was an `await`: a newer edit of the doc may
        // have replaced this entry meanwhile (`upsertQueueEntry` always puts a
        // fresh object in the slot). Pushed anyway, its echo reached a local
        // copy that was already the newer edit, and inside the 30 s window it
        // became a conflict between two versions of this device that nothing
        // dissolves. The newer entry is a complete payload of its own, with
        // its own attempts and backoff: it goes in the next flush.
        if (!this.queue.includes(item)) continue;
        // R9-126 (revS, G8) — nor while its collection waits for the server
        // (see `awaitsServer`), which it did not when the photo was taken
        // (`isDue`). Mostly the view went back to the cache while an earlier
        // push of this photo was in flight: pushed, it landed over the newer
        // copy of the other device the server had not delivered yet. Or its
        // adapter was registered during that push, and the new listener has
        // not applied the server's first snapshot yet (revS2). It stays
        // queued and goes once that snapshot is applied: the release calls
        // `flush()` (if this flush is still running then and ends on an
        // error, with the next one).
        if (this.awaitsServer(item.collection)) continue;
        // R9-126 (S230) — the server denied this payload and no delivery
        // explained it since: ONE read of its doc before this first retry
        // (see `readDenied`). The entry is skipped meanwhile (`isDue`), and
        // the rest of the batch goes on. When the read is back the entry is
        // gone (explained), or due again: a flush is asked for either way,
        // and that one pushes it, as before.
        const deniedKey = `${item.uid}\u0000${suppressKey(item.collection, item.id)}`;
        const denied = this.deniedWaiting.get(deniedKey);
        if (denied && denied.at === updatedAtOf(item.data) && !denied.read) {
          denied.read = true;
          denied.reading = true;
          void this.readDenied(fn, item, session).finally(() => {
            denied.reading = false;
            if (isCurrent()) this.askFlush();
          });
          continue;
        }
        try {
          // R9-193 — see `pushing`. Cleared by `stop()`, or once answered.
          this.pushing = item;
          try {
            await this.pushOne(fn, item);
          } finally {
            if (this.pushing === item) this.pushing = null;
          }
          // R9-668 — see `landed`. Here, whoever holds the slot by now and
          // whichever session this is: the cloud has this write either way.
          this.landed.add(item);
          // R9-126 (S230) — taken: whatever was denied of this doc before
          // waits for no explanation (see `deniedWaiting`).
          this.deniedWaiting.delete(deniedKey);
          // Success — drop this entry, but only if it is STILL the entry we
          // just pushed.
          //
          // R9-11 — the twin of the R9-34 note below, on the branch that
          // actually fires most of the time: pushes usually succeed. Removing
          // by `uid+collection+id` alone deleted whatever occupied that slot,
          // so a re-edit that landed while `pushOne` was in flight was thrown
          // away AS IF it had been uploaded — local ends up green, Firestore
          // stays yellow forever, and nothing ever retries because the queue
          // is empty. A queued DELETE was worse: the tombstone vanished and
          // the row came back on every other device the account owns.
          //
          // Identity is exact here and costs nothing: `items` came from
          // `this.queue.filter(...)`, which preserves the SAME object
          // references, while `upsertQueueEntry` always assigns a fresh
          // object. So `!== item` means precisely "someone replaced this
          // while I was pushing" — leave it queued and let the next flush
          // send it.
          const doneIdx = this.queue.findIndex(
            q =>
              q.uid === item.uid &&
              q.collection === item.collection &&
              q.id === item.id,
          );
          if (doneIdx >= 0 && this.queue[doneIdx] === item) {
            this.queue.splice(doneIdx, 1);
          } else if (doneIdx >= 0) {
            // R9-242 — the entry that replaced this one carries its clock and
            // the ones before it (`PendingWrite.own`). The cloud's copy is this
            // write now: only its clock stays, like `recentAcked`. With the
            // older ones, a backup the other device restored with one of them
            // passed for mine while the entry waited, and the entry went up
            // over it. Changed in place (R9-11), like `retireOwn`. A rejected
            // push leaves them: the cloud kept one of them.
            // R9-249 — after a `stop()` too, like the removal above: the entry
            // is `item.uid`'s, waiting for that account to come back. Only
            // within the session, the parked entry kept the older clocks, and
            // when the same account signed in again the backup passed for mine.
            this.queue[doneIdx].own = withStamp([], updatedAtOf(item.data));
          }
          // R9-104 — the push landed where it was issued, in `item.uid`'s
          // cloud, so taking it off the queue above is right even after a
          // `stop()`. Nothing else is: the rest of this batch, the state and
          // the lock belong to whoever signed in next.
          if (!isCurrent()) break;
          // R9-193 — see `ownStamps`. After the session check: a push that
          // lands once the next account signed in is not that account's.
          // Whether or not the entry was still in the queue: one the user
          // replaced meanwhile was taken by the server all the same. Before
          // anything that can write the queue (a listener of the state below
          // can queue a write), so no write has the entry gone without these.
          this.noteOwnAcked(item);
          // R9-199 — the write reached the cloud while its doc is a conflict:
          // keepTheirs has to push over it (R9-161). `queueWrite` notes only a
          // write queued while the conflict is in memory; one queued before a
          // restart and taken after it was not, and keepTheirs then left
          // «theirs» on this phone and the write in the cloud, which beat it
          // here too after the next restart.
          this.noteOwnWrite(item.collection, item.id);
          this.updateState({
            pendingWrites: this.pendingForActiveUid(),
            lastSyncedAt: Date.now(),
            lastError: null,
          });
        } catch (err) {
          // R9-104 — a failure that comes back after `stop()` says nothing
          // about the write: the sign-out may be exactly what made it fail.
          // Leave the entry untouched for its owner's next session. Counting
          // it would burn a retry, could drop the write, and the drop would be
          // recorded against whoever is signed in NOW.
          if (!isCurrent()) break;
          // R9-243 — see `rejectedAwaitingRevert`.
          this.rejectedAwaitingRevert.set(
            `${item.uid}\u0000${suppressKey(item.collection, item.id)}`,
            updatedAtOf(item.data),
          );
          // Increment attempts; drop only after MAX_RETRY_ATTEMPTS so
          // a poisoned entry can't block the queue forever.
          const idx = this.queue.findIndex(
            q =>
              q.uid === item.uid &&
              q.collection === item.collection &&
              q.id === item.id,
          );
          // R9-126 (S230) — the server DENIED this payload (`isDenied`), and
          // the payload is no longer what waits in the queue. Nothing failed
          // that a retry could mend, and nothing is left to retry:
          // - its entry is gone: the take-back came before the rejection (the
          //   order is not measured on Android), LWW took the newer copy of
          //   the other device and the entry lost to it there (option C);
          // - or a newer edit replaced it while it was in flight (R9-184): the
          //   denial was of the older payload. Charged to the newer one
          //   (R9-34 does, for a failure that says nothing of the payload),
          //   that edit waited out a backoff it had not earned, with an
          //   attempt of its eight spent.
          // So no attempt, no wait and no `lastError` (it stayed on screen
          // until the next push or snapshot), and the flush goes on: the
          // denial of one write says nothing of the next (before, the rest of
          // the batch waited for another flush). The edit that replaced it is
          // new work, and goes up at the tail of this flush.
          // «Replaced» by its clock, not by its object alone (R9-11): what
          // holds the slot with the denied payload's clock is that payload
          // for the rules, whatever put it there (the same row queued twice,
          // a restore that puts an entry back). Taken for a newer edit, it
          // went up again at once, uncounted, and was denied again: with
          // the slot filled anew on every push, with nothing to stop it.
          if (
            isDenied(err) &&
            (idx < 0 ||
              (this.queue[idx] !== item &&
                updatedAtOf(this.queue[idx].data) !== updatedAtOf(item.data)))
          ) {
            continue;
          }
          // R9-126 (S230) — or the explanation is already on screen: the
          // take-back came before the rejection, INSIDE the 30 s window, so
          // it raised the conflict instead of being applied; option C did
          // not run and the entry still waits. «Theirs» is that copy of the
          // other device, newer than the denied payload: the entry leaves
          // now, as `settleDenied` takes it when the copy comes after the
          // denial. Left to that path, no delivery was left to come: the
          // entry kept its attempt, its wait and `lastError` until the read
          // of its first retry (a billed read for a copy already here), and
          // keepTheirs, finding it queued, pushed «theirs» back over itself.
          // The same after a restart: the take-back of the `set()` the
          // previous process left in the SDK raises the conflict, and then
          // this process's push of the entry is denied.
          const shown =
            idx >= 0 && isDenied(err)
              ? this.conflicts.find(
                  c => c.collection === item.collection && c.docId === item.id,
                )
              : undefined;
          if (
            shown &&
            this.explainsDenial(this.queue[idx], shown.remoteVersion)
          ) {
            this.dropQueuedOlderThan(
              item.collection,
              item.id,
              shown.remoteVersion,
            );
            continue;
          }
          // R9-126 (S230) — denied, and still the entry that waits: marked
          // (see `deniedWaiting`), so the copy of the cloud that explains the
          // denial takes it out of the queue when it comes (`settleDenied`;
          // with the rejection first, its take-back is that copy, a beat
          // later). Until then it is a failed push like any other, below.
          // Its one read (see `readDenied`) is per payload: a second denial
          // of the same one finds it spent.
          if (isDenied(err)) {
            const at = updatedAtOf(item.data);
            const prev = this.deniedWaiting.get(deniedKey);
            this.deniedWaiting.set(deniedKey, {
              at,
              read: prev?.at === at && prev.read,
              reading: false,
            });
          }
          erroredOut = true;
          if (idx >= 0) {
            // R9-34 — spread the entry as it is in the queue RIGHT NOW, not
            // the `item` snapshot taken when this flush started. If the user
            // re-edited the doc while `pushOne` was in flight, `upsertQueueEntry`
            // already replaced this slot with the newer payload; spreading
            // `item` would put the OLD one back and no later retry could ever
            // recover the newer edit, because the queue itself had regressed.
            const live = this.queue[idx];
            this.queue[idx] = {
              ...live,
              attempts: live.attempts + 1,
              // R9-33 — stamp the attempt so the backoff has a baseline.
              lastAttemptAt: Date.now(),
            };
            if (this.queue[idx].attempts >= MAX_RETRY_ATTEMPTS) {
              logger.error(
                'SyncEngine: dropping queue entry after max retries',
                err instanceof Error ? err : new Error(String(err)),
                {
                  component: 'SyncEngine',
                  collection: item.collection,
                  id: item.id,
                  attempts: this.queue[idx].attempts,
                },
              );
              this.queue.splice(idx, 1);
              // R9-126 (S230) — given up: no explanation is waited for.
              this.deniedWaiting.delete(deniedKey);
              // R9-182 — its take-back is on its way.
              this.droppedAwaitingRevert.set(
                `${item.uid}\u0000${suppressKey(item.collection, item.id)}`,
                updatedAtOf(item.data as {updatedAt?: unknown}),
              );
              // R9-33 — a dropped write is a local change that will never
              // reach the cloud. Record it so the UI can SAY so: without
              // this, dropping the last queued write takes `pendingWrites`
              // to 0 and Settings switches to "Sincronizado hace un momento"
              // in the same instant the change was thrown away.
              void this.recordDroppedWrite();
            }
          }
          this.updateState({
            pendingWrites: this.pendingForActiveUid(),
            lastError: err instanceof Error ? err.message : String(err),
          });
          // Stop the flush — likely network problem, NetInfo or a later
          // queueWrite call will trigger another flush attempt.
          break;
        }
      }
      await this.persistQueue();
    } finally {
      // R9-104 — once `stop()` has run, the lock is the next session's;
      // releasing it here would cut into its flush.
      if (isCurrent()) this.flushInFlight = false;
    }

    // Sprint 47 — if the loop completed cleanly but the queue still holds
    // entries, they were queued DURING this flush: e.g. reviewCard queues
    // memoryCards and THEN reviewEvents in the same tick, and the second
    // queueWrite hit the flushInFlight guard so its own flush() returned
    // early. A clean loop removes every snapshotted item on success, so a
    // non-empty queue here is genuinely-new work — drain it now instead of
    // waiting for the next NetInfo event / queueWrite / periodic tick. We do
    // NOT re-flush after an error (erroredOut) to avoid a hot retry loop.
    //
    // R9-22 — this MUST count only the active uid's entries. The queue can
    // also hold a previous user's parked writes, which this flush will never
    // drain; testing `this.queue.length` would see a permanently non-empty
    // queue, conclude "genuinely-new work" and re-enter flush() forever —
    // a hot spin for as long as the app is open.
    //
    // R9-33 — and it must count only entries that are DUE. An entry waiting
    // out its retry backoff is pending but not flushable; counting it here
    // would re-enter flush() immediately, find nothing to do, and come
    // straight back — a hot spin for as long as the backoff lasts.
    //
    // R9-126 (S230) — after an error too, when the denial that ended the loop
    // got its explanation while this flush was still writing the queue (see
    // `flushAgain`): the denied entry is gone, and what waited behind it is
    // due. Once per explanation, so no spin either.
    const again = isCurrent() && this.flushAgain;
    if (again) this.flushAgain = false;
    if (
      (!erroredOut || again) &&
      this.flushableCount() > 0 &&
      this.uid &&
      this.state.isOnline
    ) {
      void this.flush();
    }
  }

  private async pushOne(
    firestoreFn: FirestoreFn,
    item: PendingWrite,
  ): Promise<void> {
    // R9-104 — the path is the OWNER's, never "whoever is signed in by the
    // time this line runs": a push that runs after a `stop()` can only land in
    // its owner's cloud. `flush()` does not call this out of its session (both
    // of its branches stop at the first `await` that comes back in another
    // one), so today the two are always the same uid; the path makes it true
    // by construction instead of by timing. A guard that threw when they
    // differed, in this same synchronous block, only duplicated it and is gone
    // (R9-187): at worst, a push issued out of its session goes to its
    // owner's path, which another account's token cannot write.
    const ref = firestoreFn()
      .collection(`users/${item.uid}/${item.collection}`)
      .doc(toDocId(item.id));
    // Sprint 78 — defense-in-depth: Firestore rejects `undefined` field
    // values and a rejected write would retry until the queue DROPS it
    // (the S77 silent-loss bug). Builders sanitize at the source; this
    // engine-boundary sweep covers what they can't (conflict-resolution
    // merges typed in the UI, future adapters).
    //
    // `{merge: true}` is kept deliberately — it protects a field written by a
    // NEWER app version on another device from being erased by this one. The
    // price is that an OMITTED key means "keep the server's value", which is
    // why the sweep above nullifies instead of dropping (R9-44/45/50): every
    // queued payload is a COMPLETE entity, so an absent optional must travel
    // as an explicit `null` to actually clear the server copy.
    await ref.set(deepNullifyUndefined(item.data), {merge: true});
  }

  // ---------- private: state plumbing ----------

  private updateState(patch: Partial<SyncEngineState>): void {
    const next = {...this.state, ...patch};
    // Skip notification if nothing actually changed.
    const changed = (Object.keys(patch) as Array<keyof SyncEngineState>).some(
      k => this.state[k] !== next[k],
    );
    if (!changed) return;
    this.state = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch (err) {
        logger.warn('SyncEngine: listener threw', {
          component: 'SyncEngine',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // ---------- test helpers ----------

  /** Test-only: forcibly drain. Returns count actually pushed. */
  async __flushForTests(): Promise<void> {
    await this.flush();
  }

  __getQueueForTests(): readonly PendingWrite[] {
    return this.queue;
  }

  __setOnlineForTests(online: boolean): void {
    this.updateState({isOnline: online});
    if (online) void this.flush();
  }

  __getConflictsForTests(): readonly ConflictRecord[] {
    return [...this.conflicts];
  }

  __clearConflictsForTests(): void {
    this.conflicts = [];
    this.updateState({conflicts: []});
  }

  /** Test-only: current in-memory cursor for a collection (undefined if
   *  never loaded/advanced this session). */
  __getCursorForTests(collection: string): number | undefined {
    return this.cursors.get(collection);
  }

  /** Test-only: shorten REMOVED_LOOKUP_TIMEOUT_MS. */
  __setLookupTimeoutForTests(ms: number): void {
    this.lookupTimeoutMs = ms;
  }

  /** Test-only: R9-705 — whether the start waits to ask its reads again. */
  __isStartIncompleteForTests(): boolean {
    return this.startIncomplete;
  }
}
