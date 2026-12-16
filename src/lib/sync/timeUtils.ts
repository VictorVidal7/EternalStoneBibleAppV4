/**
 * Sprint 42 — time format conversions between local stores and Firestore;
 * since S230, also the clock of an edit made now (`nextUpdatedAt`).
 *
 * The local stores keep their sync clock in two formats:
 *  - SQLite `notes` table: created_at/updated_at are ISO strings. A new note
 *    takes `new Date().toISOString()` from the screen that writes it (the
 *    chapter screen, lectio); `updateNote` stamps
 *    `millisToIso(nextUpdatedAt(...))` over the row's clock. The notes
 *    adapter converts both ways (`toMillis` / `millisToIso`).
 *  - SQLite `favorites` table and the highlights table (`HighlightService`):
 *    created_at/updated_at are millis (number).
 *  - AsyncStorage memory deck: every card has a numeric `updatedAt` (millis;
 *    hydration backfills one a card stored without it). A review stamps it
 *    with `nextUpdatedAt` (`applyReview`, `src/lib/memory/srs.ts`).
 *    `lastReviewedAt` and `dueAt` are ISO strings: the schedule, not the
 *    sync clock.
 *
 * For LWW comparison the engine treats updatedAt as a number (millis
 * since epoch). These helpers normalize each store's clock to that
 * format on the way out and back.
 */

/** Coerce any reasonable representation of a timestamp to millis.
 *  Returns 0 if the input is undefined/null/unparseable — which makes
 *  the LWW comparison treat a missing timestamp as the oldest possible. */
export function toMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
    // Some legacy data might be a numeric string.
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
  }
  // Firestore serverTimestamp() comes back as an object with seconds/nanos
  // when read from a snapshot (`Timestamp` instance). We're treating
  // these as the lowest precision (seconds) and dropping nanos.
  if (value && typeof value === 'object') {
    const obj = value as {
      seconds?: number;
      nanoseconds?: number;
      toMillis?: () => number;
    };
    if (typeof obj.toMillis === 'function') return obj.toMillis();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  return 0;
}

/** Convert millis to the ISO string format the notes table expects. */
export function millisToIso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * R9-126 (S230) — the `updatedAt` of an edit the user makes NOW over a copy
 * whose clock is `prev`: this device's clock, unless the copy's is not behind
 * it (the other device's clock runs ahead, or this one's went back). Then it
 * is one past the copy's.
 *
 * The edit comes after the copy it replaces, so its clock has to say so.
 * Stamped with `Date.now()` alone it said the opposite: the other device
 * ignored it as older (the cloud and this phone with the edit, the other one
 * without), and once the Firestore rules refuse a write older than the
 * cloud's copy (`firestore.rules.draft`, `lwwOk`) it could not be uploaded at
 * all, until the real time caught up with that clock.
 *
 * Only for an edit, a delete or a conflict resolution made here and now.
 * NOT for a copy that travels with the clock it had: the first-sign-in bulk
 * push, a write parked for another account, a backup restored with no
 * account. Those are older than what the cloud may hold, and have to lose
 * to it. (A backup restored FOR an account wins, by its own stamp:
 * `BackupService`, R9-949.)
 */
export function nextUpdatedAt(
  prev: number | null | undefined,
  now: number = Date.now(),
): number {
  return typeof prev === 'number' && Number.isFinite(prev) && prev >= now
    ? prev + 1
    : now;
}
