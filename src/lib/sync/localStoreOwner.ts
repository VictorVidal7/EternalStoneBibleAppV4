/**
 * R9-23 / R9-38 — the account the local store belongs to: the last one that
 * signed in with Google on this phone (`AuthContext` claims it on every
 * sign-in). `AuthContext` asks before handing the store to another account;
 * the sync engine queues for it what is edited with no session (see
 * `SyncEngine.queueWrite`).
 *
 * Its own module, so both can import it without the rest of either.
 */
export const LOCAL_STORE_OWNER_KEY = '@local_store_owner_uid';

/**
 * R9-158 — who the latest claim of the store was for: `AuthContext` writes it
 * BEFORE the marker and never removes it (see `claimLocalStore` there). A
 * claim whose marker never reached disk leaves the two apart, and apart is an
 * unknown owner for every reader of the marker, in any process: the sign-in
 * asks, the engine holds what is edited with no session (R9-664), and the
 * Mesa written before R9-59 is not moved to the account the marker names
 * (R9-665, `prepAccount`). A phone from before this key has none: its marker
 * is read as it always was. R9-665 — here, so that every reader of the marker
 * has it at hand: it was declared twice, and the third reader did not read it.
 */
export const STORE_CLAIM_KEY = `${LOCAL_STORE_OWNER_KEY}:claiming`;

/**
 * R9-38 — written when the owner deletes its account: no account's uid (a
 * Firebase uid has no parentheses), so the next sign-in still asks before
 * taking the store, and the engine queues for no one. Not '': an empty value
 * can read back as null, and a null owner means «first sign-in, don't ask».
 */
export const DELETED_STORE_OWNER = '(deleted)';

/**
 * R9-664 — the queue's name for «the owner of the local store, whoever it
 * is»: what is edited with no session while the owner cannot be known (the
 * marker and its claim key name different accounts, or cannot be read) is
 * queued under it, and waits for the answer of the next sign-in (see
 * `SyncEngine.adoptHeldWrites`). No account's uid, as `DELETED_STORE_OWNER`:
 * the flush never takes it for a session's. Unknown is not none: with no
 * owner at all (never signed in here, or the account was deleted) nothing is
 * queued, as before.
 */
export const HELD_WRITES_ACCOUNT = '(unknown)';

/** R9-38 — the account a stored marker names, if any. */
export function storeOwnerAccount(marker: string | null): string | null {
  return marker && marker !== DELETED_STORE_OWNER ? marker : null;
}
