/**
 * Sprint 42 — sync engine type contracts.
 *
 * Each user-data context (favorites, notes, highlights, memoria, marcadores)
 * implements a `SyncAdapter<T>` and hands it to the engine via
 * `engine.register(adapter)`. The engine owns:
 *   - the per-collection Firestore listener (onSnapshot)
 *   - the queue of pending local writes/deletes
 *   - retry + offline survival
 *   - the last-write-wins comparison
 * Adapters only know how to talk to their own local store and how to
 * apply a remote change. They don't know about Firestore, NetInfo, or
 * the auth state.
 */

/** Metadata every synced doc carries, on top of the entity's own fields. */
export interface SyncMetadata {
  /** Last-write-wins clock. Milliseconds since epoch. */
  updatedAt: number;
  /**
   * Soft-delete tombstone. When true, treat the row as gone.
   *
   * R9-45 — a live write must set this to `false` EXPLICITLY rather than
   * omit it. `pushOne` writes with `{merge: true}`, so an omitted flag left
   * a re-created doc (highlights and memoryCards key on a reusable natural
   * id) carrying the new data plus the old `deleted: true` — permanently
   * invisible on every other device. `SyncEngine.queueWrite` and the initial
   * bulk push both stamp it; nothing else should need to.
   */
  deleted?: boolean;
  /** Server timestamp from Firestore (millis). Only present after a sync.
   *  `null` when a live write clears a previous tombstone — see `deleted`. */
  deletedAt?: number | null;
}

/** Wraps an entity with its sync metadata for transport. */
export type SyncEntity<T> = T & SyncMetadata;

/** A single change pulled from a Firestore snapshot. */
export interface RemoteChange<T> {
  id: string;
  /** When deleted is true, data carries the tombstone metadata only. */
  data: SyncEntity<T> | null;
  deleted: boolean;
}

/**
 * Each context registers one of these. The engine never instantiates
 * adapters itself — they're owned by the context that knows the local
 * store's shape.
 */
export interface SyncAdapter<T = unknown> {
  /** Firestore subcollection name under users/{uid}/. */
  collection: string;

  /**
   * Read the local row for an id, so the engine can decide whether a
   * remote change should win (LWW). Return null if the row doesn't
   * exist locally, and THROW when it could not be read (R9-46, R9-132):
   * a `null` lets the remote copy in without LWW or conflict detection.
   * (reviewEvents still reads a failure as `null`: harmless, its applies
   * are deliberate no-ops.)
   */
  getLocal(id: string): Promise<SyncEntity<T> | null>;

  /**
   * Apply a remote create/update locally. The engine has already
   * decided this should win (newer updatedAt than the local copy, or
   * the local row didn't exist). The adapter must NOT re-queue this
   * change to the engine. It must REJECT when the write did not land
   * (R9-128): the engine then holds the doc below its cursor so it is
   * delivered again; a swallowed failure counted as applied for good.
   */
  applyRemoteUpsert(id: string, data: SyncEntity<T>): Promise<void>;

  /**
   * Apply a remote soft-delete locally. The adapter typically removes
   * the local row entirely (the tombstone lives on Firestore so other
   * devices can see the delete). Like applyRemoteUpsert, it must REJECT
   * when the delete did not land (R9-128).
   */
  applyRemoteDelete(id: string): Promise<void>;

  /**
   * Snapshot every local row for the initial bulk push when the user
   * first authenticates with Google. Called by the engine inside
   * `runInitialBulkPush()`.
   */
  pullAllLocal(): Promise<Array<{id: string; data: SyncEntity<T>}>>;

  /**
   * Sprint 43 — fields that matter for conflict detection. When the
   * engine sees a remote change land inside CONFLICT_WINDOW_MS of the
   * local updatedAt, it compares only these fields; if any differ, the
   * change is held as a conflict instead of applied via LWW.
   *
   * Return an empty array to opt out (= LWW always wins for this
   * adapter). Omit to inherit the default behaviour (also LWW).
   */
  getMaterialFields?(): readonly string[];
}

/** A pending write the engine is trying to push to Firestore. */
export interface PendingWrite {
  /**
   * R9-22 — WHOSE write this is. The persisted queue deliberately survives
   * `stop()`, but it used to carry no owner, and `pushOne` writes against
   * whatever uid is active NOW: everything Ana queued offline drained into
   * Beto's cloud the moment he signed into the same phone. Worse for the
   * adapters keyed on a natural id that is stable ACROSS users
   * (`memoryCards` on the verseKey, `highlights` on the verseId) — Ana's
   * tombstone deleted Beto's card on every device he owns.
   *
   * The cursors (`cursorStorageKey`) and the bulk-push flag were already
   * uid-scoped; the queue was the one piece of persisted sync state that
   * wasn't. An entry is only ever pushed while its `uid` is the active one,
   * so Ana's unflushed work simply waits for Ana to come back.
   */
  uid: string;
  collection: string;
  id: string;
  /** The full doc to write (includes updatedAt + optional deleted).
   *  Stored as a structural object — TypeScript's `Record<string,
   *  unknown>` doesn't accept typed adapters' payloads without an
   *  index signature, so we use the looser `object` constraint and
   *  cast at the firestore boundary. */
  data: SyncEntity<object>;
  /** When we first queued this write. Used for retry backoff. */
  queuedAt: number;
  /** How many push attempts we've made. */
  attempts: number;
  /**
   * R9-33 — epoch ms of the last PUSH ATTEMPT, so the retry backoff has
   * something to measure from. `queuedAt` cannot serve: it is the moment the
   * write was created and never moves, so a write queued while offline hours
   * ago would be "due" on every single tick.
   *
   * Optional because entries persisted before this existed have none; those
   * read as `0` and are simply due immediately, which is the old behaviour.
   */
  lastAttemptAt?: number;
  /**
   * R9-193 — the `updatedAt` of this device's earlier writes of the doc that
   * this entry carries: the ones it replaced in the queue, and the last one
   * the server took (R9-194, R9-217; R9-233). One of them may already be in
   * the cloud (it was in flight when the newer edit replaced it: R9-184,
   * R9-189), and nothing else remembers it once its entry is gone. Persisted
   * with the entry, so a copy with one of these clocks is known as this
   * device's own for as long as the entry waits, restarts included (see
   * `isOwnCopy`), until a copy of the other device arrives (R9-223), or the
   * server takes the one in flight: then only its clock stays (R9-242), also
   * when that ack comes back after a `stop()` (R9-249).
   * Optional: older entries have none.
   */
  own?: number[];
  /**
   * R9-810 / R9-811 — the `updatedAt` of the copy of the OTHER device this
   * write was made on top of: the one in the local store when the user edited
   * (or deleted) the doc, taken from the mark that edit drops (`theirsApplied`
   * in the engine). While the entry waits, a delivery of that very copy (a
   * restart: the SDK's cache still holds it, and the floor is the cursor
   * minus the margin) is neither a conflict nor a newer copy for LWW: this
   * device already had it, and the write replaced it knowingly. A re-edit
   * keeps it. Any other copy of the other device is decided as before.
   * Optional: older entries have none, and are decided as before too.
   */
  over?: number;
}

/** Snapshot of the engine state, surfaced to UI consumers. */
export interface SyncEngineState {
  /** Engine is mounted and authenticated (non-anonymous). */
  isActive: boolean;
  /** Device reports network connectivity (NetInfo). */
  isOnline: boolean;
  /** Number of writes queued but not yet acked by Firestore. */
  pendingWrites: number;
  /** Epoch ms of the last successful push or pull, or null. */
  lastSyncedAt: number | null;
  /** Last error message, if any (cleared on next success). */
  lastError: string | null;
  /**
   * R9-33 — how many writes the engine has GIVEN UP on for this account
   * (`MAX_RETRY_ATTEMPTS` exhausted). Each one is a local change that will
   * never reach the cloud, so this is permanent, silent data loss unless the
   * UI says so: when the last queued write is dropped, `pendingWrites` falls
   * to 0 and the Settings indicator says "Sincronizado hace un momento" in
   * the very instant the engine threw the write away.
   *
   * Persisted per-uid and surfaced until the user acknowledges it — a drop
   * the user never saw is the bug, not the drop itself.
   */
  droppedWrites: number;
  /** Sprint 43 — pending conflicts awaiting user resolution. */
  conflicts: readonly ConflictRecord[];
}

/** Sprint 43 — user's choice when resolving a conflict. */
export type ConflictChoice = 'keepMine' | 'keepTheirs' | 'merge';

/**
 * Sprint 43 — one detected conflict between a local row and an incoming
 * remote change. Lives in the engine's queue until the user resolves
 * it via SyncEngine.resolveConflict(). Surfaced via SyncEngineState.
 */
export interface ConflictRecord {
  /** Stable id = `${collection}__${docId}` so a re-detection replaces. */
  id: string;
  collection: string;
  docId: string;
  /** Snapshot of the local doc at detection time. The conflicts screen shows
   *  the local copy as it is NOW instead (R9-36). */
  localVersion: SyncEntity<Record<string, unknown>>;
  /**
   * The other device's copy. R9-160 — refreshed while the conflict waits, so
   * it is their LATEST write, not the one detected: `deleted: true` when
   * they deleted the doc meanwhile.
   */
  remoteVersion: SyncEntity<Record<string, unknown>>;
  /** Subset of material fields that actually differed. */
  differingFields: readonly string[];
  /** Wall-clock when the conflict was first detected, ms. */
  detectedAt: number;
}

/**
 * Sprint 43 — what we log to Firestore under users/{uid}/conflicts/{id}
 * once the user resolves a conflict. Lets a 2nd device see the history.
 */
export interface ResolvedConflictRecord extends ConflictRecord {
  resolvedAt: number;
  choice: ConflictChoice;
  /** The value that actually got written locally + pushed. */
  resolvedValue: SyncEntity<Record<string, unknown>>;
}

/** Engine notifications surfaced to the React layer. */
export type SyncEngineListener = (state: SyncEngineState) => void;
