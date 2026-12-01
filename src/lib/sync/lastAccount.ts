/**
 * R9-740 (S198) — the neighbour of S3 that its removal does not reach: the
 * next account's claim (Carla's) refused, both keys, AND the removal of the
 * marker refused. In a new process the two keys still agree on Beto, and the
 * disk was believed: asked or not (R9-268), the retry list Beto had left
 * uploaded Carla's private note into his cloud, after «Solo iniciar sesión»
 * too (R9-692, `knownOwner`), and what was edited there with no session was
 * queued for Beto and went up with him. `@auth_google_account_uids` cannot
 * tell: it has no order, and a phone where Carla and then Beto signed in, all
 * of it on disk, is the same record. This key is the order: the uid of the
 * last account that signed in here, written after its claim, by every Google
 * sign-in (with or without a Google id; `AuthContext` writes it). The keys
 * agreeing on an account that is not the last one in: a later claim never
 * landed, an unknown owner, for both readers (`lastAccountBelievesOwner`).
 * Not written (a phone from before it): no rule. Unreadable: unknown (in
 * doubt, ask, as R9-158). A deleted account leaves `(deleted)`, not its uid:
 * nobody signs in as it again, and a deletion whose claim was refused as well
 * still leaves the order behind. It stays on the device (not in the backup).
 * What it does not cover: a disk that refuses this write too (D11's limit); a
 * process that dies between the claim and this write leaves the previous
 * account here, and the rightful owner is asked once (and what is edited with
 * no session until then is held, R9-664).
 *
 * Its own module, so that `AuthContext` and the sync engine read one rule.
 */
import {DELETED_STORE_OWNER} from './localStoreOwner';

export const LAST_ACCOUNT_KEY = '@auth_last_account_uid';

/**
 * R9-740 — whether the owner the two keys agree on (`marker`) is believed,
 * given the last account in (`last`, `LAST_ACCOUNT_KEY` as read). Only for
 * keys that agree: apart, the owner is unknown already (R9-158). No account
 * (`null` or `(deleted)`) and no last account written: believed, as before.
 */
export function lastAccountBelievesOwner(
  marker: string | null,
  last: string | null,
): boolean {
  return (
    marker === null ||
    marker === DELETED_STORE_OWNER ||
    last === null ||
    last === marker
  );
}
