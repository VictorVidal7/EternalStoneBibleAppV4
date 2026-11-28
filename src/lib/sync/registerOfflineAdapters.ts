/**
 * Sprint 42 — register the adapters that don't live inside a React
 * context (Notes + Highlights). Called once from SyncEngineProvider
 * on mount.
 *
 * R9-615 — reviewEvents (the append-only SRS review log) is NOT registered.
 * It was (Sprint 45), and registering an adapter is what opens its Firestore
 * listener: on a device with no cursor yet, the first snapshot of
 * `users/{uid}/reviewEvents` delivered every event uploaded before R9-29
 * (up to ~7 300 billed reads per account), the engine asked SQLite for each
 * one, and the adapter dropped them all (both of its directions are no-ops
 * since the local-first quota change). Nothing reads that collection from
 * the cloud: continuity between devices is the `memoryStats/summary`
 * aggregate (`@lib/memory/memoryStatsSync`).
 *
 * What does not depend on the registration, and stays as it was: the
 * engine's 12-month `cleanupOldReviewEvents` sweep at each start (it queries
 * the collection itself), the account wipe (`deleteAccountData` has its own
 * list), and the flush (it pushes a queued entry by its path, with no
 * adapter: an event left in a queue from before R9-29 still goes up).
 */

import type {SyncEngine} from './SyncEngine';
import {notesSyncAdapter} from './adapters/notes';
import {highlightsSyncAdapter} from './adapters/highlights';

export function registerOfflineAdapters(engine: SyncEngine): void {
  engine.register(notesSyncAdapter);
  engine.register(highlightsSyncAdapter);
}
