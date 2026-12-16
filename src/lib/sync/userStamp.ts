/**
 * R9-936, R9-943 (S233) — the clock of an edit the user makes here and now
 * (a colour, a note, a review, an add): the one after the row it replaces
 * (`nextUpdatedAt`) and after the newest clock the sync engine knows of the
 * doc (`SyncEngine.newestKnownClock`): the tombstone a re-created doc of
 * natural key lands on, «theirs» of the doc's conflict.
 *
 * `prev`: the clock of the row the edit replaces, or nothing when there is
 * no row (an add). With no engine, or none with a session, it is
 * `nextUpdatedAt(prev, now)`, as before.
 *
 * Only for the user's edit. NOT for a copy that travels with its clock (the
 * bulk push, a write parked for another account): those have to lose to
 * newer copies, and stamped over them they would win (R9-126). A backup
 * restored for an account is stamped by `BackupService` itself, past what
 * this phone knows of each doc (R9-949, S234: «the backup wins»).
 */

import {getSyncEngine} from './instance';
import {nextUpdatedAt} from './timeUtils';

export function nextUserStamp(
  collection: string,
  id: string,
  prev?: number | null,
  now: number = Date.now(),
): number {
  // A test double of the engine without the method: the stamp of before.
  const known = getSyncEngine()?.newestKnownClock?.(collection, id);
  return nextUpdatedAt(Math.max(finiteOr0(prev), finiteOr0(known)), now);
}

/** A clock that is not a finite number counts as none (`nextUpdatedAt`
 *  gives «now» for it): one such clock must not hide the other. */
function finiteOr0(clock: unknown): number {
  return typeof clock === 'number' && Number.isFinite(clock) ? clock : 0;
}
