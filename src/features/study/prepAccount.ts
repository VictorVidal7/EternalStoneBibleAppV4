/**
 * 🔐 prepAccount — whose "Mesa de preparación" the stores read and write
 * (R9-59, decided by Victor on 2026-10-03: the Mesa is kept per account).
 *
 * Every Mesa key (`@prep_notes`, `@prep_series`, `@prep_illustrations`,
 * `@prep_self_review`) is suffixed with the uid of the Google account signed
 * in (`@prep_notes:<uid>`). With no Google account (anonymous, or no user) the
 * key has no suffix: the Mesa «sin cuenta», which is where every Mesa lived
 * before this. On a shared phone each account sees only its own, and signing
 * out deletes nothing: it shows the Mesa «sin cuenta».
 *
 * An anonymous uid is not an account here: it is new after every sign-out, so
 * a Mesa per anonymous uid would vanish each time.
 *
 * What moves between them, decided by the orchestrator (the «how» was
 * delegated), and why:
 * - The Mesa written before this (the unsuffixed keys) goes ONCE to the owner
 *   of the local store (`@local_store_owner_uid`, the last account that
 *   signed in here) or, with none recorded, to the Google account signed in
 *   once the give-backs pending are read (R9-370: the last auth state to come
 *   by then, not always the first; see `migrateLegacyPrep`). With neither, it
 *   stays the Mesa «sin cuenta». The owner is the best guess of whose it was;
 *   it is read in the first auth state's work of the process, before any key
 *   resolves and before any sign-in can claim the store for someone else.
 * - On a Google sign-in that keeps the local data (no previous owner, or the
 *   migration question answered «Migrar»), the Mesa «sin cuenta» joins the
 *   account's: what was written before signing in follows the person, as the
 *   synced data does. Declined, it stays where it was (R9-23, R9-166).
 * - Deleting the account gives its Mesa back to the Mesa «sin cuenta»: it was
 *   never in the cloud, and deleting the account deletes the cloud copy only.
 *   R9-274 — a give-back that does not finish is finished at the next start.
 *
 * R9-269 — a join loses no entry. An entry the destination does not have
 * moves; on the same entry (the same passage written in both), the one
 * already there stays, and the other STAYS WHERE IT WAS: joining into an
 * account, the Mesa «sin cuenta» keeps it, and it is there on signing out.
 * It used to go with its key, and signing in again deleted the sermon written
 * signed out (or restored from a backup signed out). Giving the Mesa back on
 * deleting the account is the one join whose source goes away: there, of two
 * entries with a clock (`updatedAt`), the newer one stays; else the one
 * already there. And the Mesa's writes and its joins run one at a time
 * (`prepWrite`): a write that landed between a join's reads and its removal
 * went with the key. R9-273 — the restore of a backup writes the Mesa too,
 * and takes the same turn (`prepMultiSet`).
 *
 * A write goes to the account of the key `prepKey` gave it (see there), with
 * two exceptions, in this order. R9-330 — a store's write asked for the Mesa
 * «sin cuenta» that waits behind the join of an adoption may go to the
 * adopted account instead (see `adopted`). R9-275 — the account a write goes
 * to may be deleted while it waits (the restore resolves its key before
 * writing SQLite). Once its Mesa was given back, a store's write goes where
 * that Mesa went (the Mesa «sin cuenta»), and the restore's is written and
 * then given back by the same join as that Mesa. Before, both landed under
 * the deleted uid, which nothing reads again.
 *
 * The backup exports and restores the Mesa of the account signed in, so a
 * backup made by one account does not carry another's (R9-59).
 *
 * Until the first auth state's work is done, keys wait for it (see
 * `prepKey`): `AuthProvider` says so as it mounts (`managePrepAccount`).
 * Without it (no `AuthProvider`), a key is taken at the call.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '@lib/utils/logger';
import {
  LOCAL_STORE_OWNER_KEY,
  STORE_CLAIM_KEY,
  storeOwnerAccount,
} from '@lib/sync/localStoreOwner';
import {
  LAST_ACCOUNT_KEY,
  lastAccountBelievesOwner,
} from '@lib/sync/lastAccount';

export const PREP_KEYS = [
  '@prep_notes',
  '@prep_series',
  '@prep_illustrations',
  '@prep_self_review',
] as const;

/** Set once the Mesa written before R9-59 found its account. */
const MIGRATED_KEY = '@prep_by_account';

/**
 * R9-274 — the deleted accounts whose Mesa is being given back. R9-276 — a
 * list: a give-back that failed waits for the next start, and another account
 * deleted before it took the one place there was (before R9-276, one uid).
 */
const RELEASE_KEY = '@prep_release_pending';

let account: string | null = null;
let managed = false;
let known: Promise<void> = Promise.resolve();
let markKnown: (() => void) | null = null;
let firstState = true;
/**
 * R9-331 — what the first auth state does before any key resolves. R9-336 —
 * every state awaits it, so it must not reject: each of its steps takes its
 * own failure (`migrateLegacyPrep`, `finishRelease`, `moveUnownedPrep`,
 * `giveBack`). If it
 * rejected, every state would throw and no key would ever resolve.
 */
let firstWork: Promise<void> = Promise.resolve();

/** The key of `base` for `uid` (null: the Mesa «sin cuenta»). */
export function prepKeyFor(base: string, uid: string | null): string {
  return uid ? `${base}:${uid}` : base;
}

/**
 * The key of `base` for the account signed in now. Asked once the first auth
 * state's work is done, it is taken at the call. Asked before that (before any
 * auth state, or while that work runs, with that state already come: R9-345),
 * it is taken once that work is done to its last step (R9-331, R9-344: the
 * migration, the read of the give-backs pending, and each of them up to taking
 * it off the note), with the account signed in when it is done: that of the
 * last auth state to come by then, not the first one's (R9-337). The Mesa
 * written before R9-59, with no owner recorded, goes to the account signed in
 * when its move's turn comes, once the give-backs pending are read (R9-370):
 * the same as the keys' unless a state comes from then until that work is done
 * (R9-385; see `migrateLegacyPrep`). Without
 * `managePrepAccount` (no `AuthProvider`), always at the call. A write goes to
 * the account of that key even if it waits behind others, with two
 * exceptions. R9-330: a store's write with the key of the Mesa «sin cuenta»
 * may go to the account that adopted it, when the join that finished right
 * after the key was taken emptied that key (`adopted`); the key notes when it
 * was taken for that. R9-275: if the account a write goes to had its Mesa
 * given back by the time the write's turn comes, a store's write goes to the
 * Mesa «sin cuenta» instead (`prepWrite`), and the restore's is written to the
 * account all the same and then given back (`prepMultiSet`).
 */
export function prepKey(base: string): Promise<string> {
  // R9-330 — when the key is taken (see `adopted`).
  const taken: KeyTaken = {moves: 0, joins: 0};
  const take = () => {
    taken.moves = accountMoves;
    taken.joins = adoptionJoins;
    return prepKeyFor(base, account);
  };
  const key = markKnown ? known.then(take) : Promise.resolve(take());
  keysTaken.set(key, taken);
  return key;
}

/**
 * R9-330 — a write asked with the key of the Mesa «sin cuenta» that waits
 * behind the join of `adoptNoAccountPrep` wrote in that key once the join had
 * emptied it: the entry was split between the two Mesas (its new section in
 * the Mesa «sin cuenta», the rest in the account's), and an edit of a series
 * found nothing there and was lost. Such a write goes to the account that
 * adopted the Mesa when four things hold: that adoption's join is the first
 * to finish after the write's key was taken (`adoptionJoins` counts them; a
 * join that fails counts none, and the next one that finishes is the first);
 * that join left the key with nothing (removed, or never there); no later
 * adoption's join left it with nothing again before the write's turn (only
 * the last join that emptied a key is kept); and the account did not move
 * from the adoption's ask until the key was taken (a sign-out after asking it
 * begins another Mesa «sin cuenta»: what is written there stays). A key taken
 * before the adoption was asked follows it all the same (an account may come
 * in between). Otherwise the write stays in its key, the Mesa «sin cuenta»:
 * - no join finished after its key was taken: a write whose key is taken
 *   after the join, before `setPrepAccount(uid)`, is not behind it;
 * - the next join left an entry in that key (the same passage in both Mesas,
 *   R9-269): every write stays, also that of an entry it moved, even if a
 *   later join empties the key;
 * - the next join emptied it, and another adoption emptied it again before
 *   the write's turn (with the turn held, Ana adopts and signs out, then Beto
 *   adopts): it does not follow the later one into another person's Mesa,
 *   and the entry stays split, as before R9-330.
 * Then R9-275 applies to where it goes (`prepWrite`). A key that did not come
 * from `prepKey` is not followed.
 */
type KeyTaken = {moves: number; joins: number};
const keysTaken = new WeakMap<Promise<string>, KeyTaken>();
/** R9-330 — how many times the account moved (`setPrepAccount`). */
let accountMoves = 0;
/** R9-330 — how many adoptions' joins finished. */
let adoptionJoins = 0;
/** R9-330 — per key of the Mesa «sin cuenta», the last join that emptied it. */
const adoptedKeys = new Map<
  string,
  {uid: string; join: number; moves: number}
>();

/** R9-330 — the account a write of `resolved` follows, if any (see above). */
function adopted(resolved: string, taken: KeyTaken | undefined) {
  const last = adoptedKeys.get(resolved);
  return last &&
    taken &&
    last.join === taken.joins + 1 &&
    taken.moves <= last.moves
    ? last.uid
    : null;
}

/** The account of a Mesa key (null: the Mesa «sin cuenta», or not a Mesa key). */
function keyAccount(key: string): string | null {
  for (const base of PREP_KEYS) {
    if (key.startsWith(`${base}:`)) return key.slice(base.length + 1);
  }
  return null;
}

/**
 * R9-275 — the accounts whose Mesa was given back in this process (see the
 * header). Only this process can hold a write for them: no later one signs in
 * as a deleted account.
 */
const givenBack = new Set<string>();

/** R9-269 — the Mesa's writes and its joins, one at a time. */
let turn: Promise<void> = Promise.resolve();
/**
 * R9-319 — the asks still waiting for their turn, each with what it is for
 * (R9-320: `prepWrite` gives the key it resolved; R9-323: `giveBack`, the
 * account it gives back; R9-334: `prepMultiSet`, the keys it writes, and
 * R9-342 which restore it is; the joins, nothing). R9-321 — a write's key is not
 * always the key it writes: when the turn comes, R9-330 may send a write of
 * the Mesa «sin cuenta» to the account that adopted it, and R9-275 may send
 * the write to the Mesa «sin cuenta». Only tests read it.
 */
const waiting = new Set<{what?: string}>();
function oneAtATime<T>(fn: () => Promise<T>, what?: string): Promise<T> {
  const ask = {what};
  waiting.add(ask);
  const run = turn.then(() => {
    waiting.delete(ask);
    return fn();
  });
  turn = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * R9-269 — a store's read-modify-write of its key (from `prepKey`: see there
 * when it is taken), one at a time with the joins. The key is awaited
 * first: it may wait for the first auth state's work (see `prepKey`), whose
 * join takes a turn. Where it writes is decided when the turn comes, in this
 * order. R9-330 — a write with a key of the Mesa «sin cuenta» that waited
 * behind an adoption's join may go to the adopted account (when: see
 * `adopted`). R9-275 — then, if the Mesa of the account it goes to was given
 * back by the time the turn comes, the write goes to the Mesa «sin cuenta»,
 * where its entries went: it edits them there.
 */
export async function prepWrite(
  key: Promise<string>,
  fn: (key: string) => Promise<void>,
): Promise<void> {
  const resolved = await key;
  const taken = keysTaken.get(key);
  return oneAtATime(() => {
    // R9-330 — first where an adoption took the Mesa «sin cuenta»; then R9-275.
    const target = prepKeyFor(resolved, adopted(resolved, taken));
    const uid = keyAccount(target);
    return fn(
      uid && givenBack.has(uid)
        ? target.slice(0, target.length - uid.length - 1)
        : target,
    );
  }, resolved);
}

/**
 * R9-334 — what a restore's ask says it is for: the keys it writes. R9-342 —
 * and which restore it is: a number of its own for the very `pairs` it was
 * called with. Another restore of the same keys, even with the same entries,
 * has another.
 */
const restoreNumbers = new WeakMap<Array<[string, string]>, number>();
let restores = 0;
const restoreAsk = (pairs: Array<[string, string]>) => {
  let n = restoreNumbers.get(pairs);
  if (n === undefined) restoreNumbers.set(pairs, (n = ++restores));
  return `restore ${n} ${pairs.map(([key]) => key).join(' ')}`;
};

/**
 * R9-273 — a `multiSet` with Mesa keys from outside the stores (the restore
 * of a backup), one at a time with the stores' writes and the joins. Its keys
 * are resolved before asking, as `prepWrite` does: nothing inside a turn may
 * wait for one. Outside it, the restore landed between a join's reads and its
 * writes, and the join wrote over it (or removed it with the key).
 *
 * R9-275 — keys of an account whose Mesa was given back meanwhile are written
 * all the same and given back after (noted first, as `releasePrepAccount`
 * does): the restore REPLACES a Mesa, and written over the Mesa «sin cuenta»
 * it would drop what the give-back put there. Inside the turn only storage
 * calls run (the note's turn takes no Mesa turn). A give-back that fails here
 * keeps its note: the next start finishes it, and the restore still landed.
 */
export function prepMultiSet(pairs: Array<[string, string]>): Promise<void> {
  return oneAtATime(async () => {
    const gone = [
      ...new Set(
        pairs
          .map(([key]) => keyAccount(key))
          .filter((uid): uid is string => !!uid && givenBack.has(uid)),
      ),
    ];
    for (const uid of gone) await noteRelease(uid);
    await AsyncStorage.multiSet(pairs);
    for (const uid of gone) {
      try {
        await joinPrep(uid, null, true);
        await noteReleases(uids => uids.filter(u => u !== uid));
      } catch (error) {
        logger.warn('Failed to give the restored Mesa back', {
          error: String(error),
        });
      }
    }
  }, restoreAsk(pairs));
}

/**
 * `AuthProvider`, as it mounts: keys wait for the first auth state's work
 * (see `prepKey`).
 */
export function managePrepAccount(): void {
  if (managed) return;
  managed = true;
  known = new Promise<void>(resolve => {
    markKnown = resolve;
  });
}

/**
 * R9-702 — who is told that the account moves. A screen that shows a Mesa
 * holds the one of the account that leaves, and every key it asks from then
 * on is the other account's: untold, its next save wrote one account's prose
 * in the other's Mesa. Told twice per change, in `setPrepAccount`, around the
 * line that moves the account and with nothing awaited between the two:
 * `'leaving'` right before (a key asked inside that call is still the leaving
 * account's, once the first auth state's work is done: see `prepKey`), and
 * `'changed'` right after. A state that repeats the account tells nobody.
 * Telling takes no turn and moves no key; a listener that throws stops
 * neither the others nor the change.
 */
export type PrepAccountMoment = 'leaving' | 'changed';
const accountListeners = new Set<(moment: PrepAccountMoment) => void>();

/** R9-702 — see `PrepAccountMoment`. Returns the way to stop listening. */
export function subscribePrepAccount(
  listener: (moment: PrepAccountMoment) => void,
): () => void {
  accountListeners.add(listener);
  return () => {
    accountListeners.delete(listener);
  };
}

function tellAccount(moment: PrepAccountMoment): void {
  for (const listener of [...accountListeners]) {
    try {
      listener(moment);
    } catch (error) {
      logger.warn('A Mesa account listener failed', {error: String(error)});
    }
  }
}

/**
 * The Google account signed in now (null: none). The first call of the
 * process moves the Mesa written before R9-59 (see the header), and finishes
 * giving back the Mesa of a deleted account (R9-274), before any key
 * resolves.
 */
export async function setPrepAccount(uid: string | null): Promise<void> {
  // R9-702 — still the first lines, with no wait: the account moves in the
  // call, as before.
  const moves = uid !== account;
  if (moves) tellAccount('leaving');
  account = uid;
  if (moves) accountMoves++;
  if (moves) tellAccount('changed');
  if (firstState) {
    firstState = false;
    firstWork = (async () => {
      const unowned = await migrateLegacyPrep();
      await finishRelease(unowned);
    })();
  }
  // R9-331 — a state that comes while the first one's work runs waits for it
  // too. It let the keys go at once, and a read asked before the first state
  // missed what that work moves or gives back.
  await firstWork;
  markKnown?.();
  markKnown = null;
}

/**
 * The Mesa written before R9-59 goes once to its owner (see the header): with
 * one recorded, here. R9-370 — with none, `finishRelease` moves it once the
 * give-backs pending are read and before the first of them, to the account
 * signed in when that move's turn comes: that of the last auth state to come
 * by then, not the first one's. The keys take the same (see `prepKey`) unless
 * a state comes from then until the work is done (R9-385): while the move joins
 * or writes its mark, or while the give-backs run. It went to the first one's:
 * with a first state null while the session is restored and the account a
 * moment after (or an account and then null), the Mesa went with the first and
 * the keys with the last, and an edit of a passage of that Mesa, asked
 * meanwhile, was split between the two.
 * It does not wait for the give-backs: they join a deleted account's Mesa into
 * the Mesa «sin cuenta», and moving that one after them would carry the
 * deleted account's Mesa into another account. Says whether that move is still
 * to do.
 */
async function migrateLegacyPrep(): Promise<boolean> {
  try {
    if ((await AsyncStorage.getItem(MIGRATED_KEY)) === '1') return false;
    // R9-665 — the marker alone is not the owner (R9-158): with the claim key
    // naming another account, a claim never reached one of the two, and
    // neither says which. The marker was believed, and a Mesa written signed
    // out (this mark's own write failed too) moved to the account before:
    // empty for whoever wrote it, and there for the other at its sign-in.
    // An unknown owner is none recorded: the account signed in takes it or,
    // with none, it stays the Mesa «sin cuenta» (below, and the header).
    // R9-763 — nor are the two keys agreeing on an account that is not the
    // last one that signed in here (`LAST_ACCOUNT_KEY`, the rule of R9-740
    // that `AuthContext` and the sync engine read): a later claim never
    // landed, and the Mesa went to the account before. Unknown, as above.
    // The keys in ONE read: this work's turns are counted on (R9-370, R9-385),
    // and a second read would be one more for a state to come in between.
    const read = new Map(
      await AsyncStorage.multiGet([
        STORE_CLAIM_KEY,
        LOCAL_STORE_OWNER_KEY,
        LAST_ACCOUNT_KEY,
      ]),
    );
    const claimed = read.get(STORE_CLAIM_KEY) ?? null;
    const marker = read.get(LOCAL_STORE_OWNER_KEY) ?? null;
    const last = read.get(LAST_ACCOUNT_KEY) ?? null;
    const owner =
      (claimed !== null && claimed !== marker) ||
      !lastAccountBelievesOwner(marker, last)
        ? null
        : storeOwnerAccount(marker);
    if (!owner) return true;
    await oneAtATime(() => joinPrep(null, owner));
    await AsyncStorage.setItem(MIGRATED_KEY, '1');
  } catch (error) {
    // Tried again on the next start; until then, the Mesa «sin cuenta».
    logger.warn('Failed to move the Mesa to its account', {
      error: String(error),
    });
  }
  return false;
}

/**
 * R9-370 — the Mesa written before R9-59 with no owner recorded (see
 * `migrateLegacyPrep`). The account is read in the join's turn: with none,
 * it stays the Mesa «sin cuenta».
 */
async function moveUnownedPrep(): Promise<void> {
  try {
    await oneAtATime(async () => {
      const owner = account;
      if (owner) await joinPrep(null, owner);
    });
    await AsyncStorage.setItem(MIGRATED_KEY, '1');
  } catch (error) {
    // Moved on the next start; until then, the Mesa «sin cuenta».
    logger.warn('Failed to move the Mesa to the account signed in', {
      error: String(error),
    });
  }
}

/** A sign-in that keeps the local data: the Mesa «sin cuenta» joins `uid`'s. */
export async function adoptNoAccountPrep(uid: string): Promise<void> {
  // R9-330 — the writes behind this join follow it (see `adopted`).
  const moves = accountMoves;
  try {
    await oneAtATime(async () => {
      const empty = await joinPrep(null, uid);
      const join = ++adoptionJoins;
      for (const key of empty) adoptedKeys.set(key, {uid, join, moves});
    });
  } catch (error) {
    logger.warn('Failed to bring the Mesa into the account', {
      error: String(error),
    });
  }
}

/**
 * The account was deleted: its Mesa joins the Mesa «sin cuenta». R9-274 —
 * noted on disk first (`RELEASE_KEY`), and finished at the next start if it
 * does not finish here (the join fails, or the process ends in it): nothing
 * else reads a deleted account's keys, and its Mesa stayed under its uid for
 * good. Noted only once the account is gone (`deleteAccount` calls this after
 * `deleteUser`), so the next start gives it back without asking whether.
 */
export async function releasePrepAccount(uid: string): Promise<void> {
  await noteRelease(uid);
  await giveBack(uid);
}

async function noteRelease(uid: string): Promise<void> {
  try {
    await noteReleases(uids => (uids.includes(uid) ? uids : [...uids, uid]));
  } catch (error) {
    // The join is tried all the same: only its retry is lost.
    logger.warn('Failed to note the Mesa to give back', {
      error: String(error),
    });
  }
}

/**
 * R9-274 — the Mesas given back that did not finish (see `releasePrepAccount`).
 * R9-370 — `unowned`: once they are read (or their read failed), and before
 * the first is given back, the Mesa written before R9-59 is moved (see
 * `migrateLegacyPrep`).
 */
async function finishRelease(unowned: boolean): Promise<void> {
  let uids: string[];
  try {
    uids = await readReleases();
  } catch (error) {
    // Read again on the next start.
    logger.warn('Failed to read the Mesa to give back', {
      error: String(error),
    });
    uids = [];
  }
  if (unowned) await moveUnownedPrep();
  // R9-276 — each on its own: one that fails again waits for the next start.
  for (const uid of uids) await giveBack(uid);
}

/** R9-323 — what a give-back's ask says it is for (see `waiting`). */
const giveBackAsk = (uid: string) => `give back ${uid}`;

async function giveBack(uid: string): Promise<void> {
  try {
    await oneAtATime(async () => {
      await joinPrep(uid, null, true);
      // R9-275 — in the same turn: a write behind it already sees it.
      givenBack.add(uid);
    }, giveBackAsk(uid));
    await noteReleases(uids => uids.filter(u => u !== uid));
  } catch (error) {
    logger.warn('Failed to give the Mesa back', {error: String(error)});
  }
}

async function readReleases(): Promise<string[]> {
  const raw = await AsyncStorage.getItem(RELEASE_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((u): u is string => typeof u === 'string' && !!u);
    }
  } catch {
    // Not a list: the note of before R9-276.
  }
  return [raw];
}

/**
 * R9-276 — the note's read-modify-writes, one at a time. Not in the Mesa's
 * turn: the note is written first, right after `deleteUser`, and a turn
 * taken by a long write would widen that window.
 */
let noteTurn: Promise<void> = Promise.resolve();
function noteReleases(change: (uids: string[]) => string[]): Promise<void> {
  const run = noteTurn.then(async () => {
    const uids = change(await readReleases());
    if (uids.length > 0) {
      await AsyncStorage.setItem(RELEASE_KEY, JSON.stringify(uids));
    } else {
      await AsyncStorage.removeItem(RELEASE_KEY);
    }
  });
  noteTurn = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function asMap(raw: string | null): Record<string, unknown> | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** R9-269 — whether `a` has a later clock than `b` (both need one). */
function isNewer(a: unknown, b: unknown): boolean {
  const at = (a as {updatedAt?: unknown} | null)?.updatedAt;
  const bt = (b as {updatedAt?: unknown} | null)?.updatedAt;
  return typeof at === 'number' && typeof bt === 'number' && at > bt;
}

/**
 * Every Mesa key of `from` joins the one of `to`. R9-269 — an entry `to`
 * lacks moves, and one `to` holds as well stays in `from` (see the header);
 * `sourceGoes` (the account deleted): it cannot stay, and the newer of the
 * two is kept. `from`'s key goes once nothing is left in it. A value that is
 * not a map is left where it is: nothing would read it there, and nothing is
 * lost by keeping it.
 */
async function joinPrep(
  from: string | null,
  to: string | null,
  sourceGoes = false,
): Promise<string[]> {
  const pairs: Array<[string, string]> = [];
  const gone: string[] = [];
  // R9-330 — `from`'s keys left with nothing: removed, or never there.
  const absent: string[] = [];
  for (const base of PREP_KEYS) {
    const fromKey = prepKeyFor(base, from);
    const toKey = prepKeyFor(base, to);
    const [fromRaw, toRaw] = await Promise.all([
      AsyncStorage.getItem(fromKey),
      AsyncStorage.getItem(toKey),
    ]);
    if (fromRaw == null) absent.push(fromKey);
    const source = asMap(fromRaw);
    if (!source) continue;
    const target = toRaw == null ? {} : asMap(toRaw);
    if (!target) continue;
    const joined: Record<string, unknown> = {...target};
    const stays: Record<string, unknown> = {};
    let moved = false;
    for (const [id, entry] of Object.entries(source)) {
      if (!(id in target)) {
        joined[id] = entry;
        moved = true;
      } else if (JSON.stringify(entry) === JSON.stringify(target[id])) {
        // Already there, the same.
      } else if (!sourceGoes) {
        stays[id] = entry;
      } else if (isNewer(entry, target[id])) {
        joined[id] = entry;
        moved = true;
      }
    }
    if (moved) pairs.push([toKey, JSON.stringify(joined)]);
    const left = Object.keys(stays).length;
    if (left === 0) gone.push(fromKey);
    else if (left < Object.keys(source).length) {
      pairs.push([fromKey, JSON.stringify(stays)]);
    }
  }
  // The joined copies first: a process that dies between the two keeps both.
  if (pairs.length > 0) await AsyncStorage.multiSet(pairs);
  if (gone.length > 0) await AsyncStorage.multiRemove(gone);
  return [...absent, ...gone];
}

export function __resetPrepAccountForTests(): void {
  account = null;
  managed = false;
  known = Promise.resolve();
  markKnown = null;
  firstState = true;
  firstWork = Promise.resolve();
  turn = Promise.resolve();
  waiting.clear();
  noteTurn = Promise.resolve();
  givenBack.clear();
  accountMoves = 0;
  adoptionJoins = 0;
  adoptedKeys.clear();
}

/**
 * R9-319 (the hook of R9-296) — how many `prepWrite`s asked for `key` (the key
 * each one resolved, whoever asked, wherever it ends up writing) wait for their
 * turn now. A test that holds a turn tells by it that a write asked for that
 * key is waiting behind it, not slow to ask: no number of rounds tells the two
 * apart. R9-320 — counting every ask, another write of the Mesa (another key,
 * a join, a restore) passed for it.
 */
export function __prepTurnWaitingForTests(key: string): number {
  return [...waiting].filter(ask => ask.what === key).length;
}

/**
 * R9-323 — how many give-backs of `uid`'s Mesa (`releasePrepAccount`, or the
 * next start's) wait for their turn now. Before, they were counted among the
 * asks with nothing said, where the joins and the restore (R9-334: it says
 * its keys now) passed for one.
 */
export function __prepGiveBackWaitingForTests(uid: string): number {
  return [...waiting].filter(ask => ask.what === giveBackAsk(uid)).length;
}

/**
 * R9-342 — whether the restore (`prepMultiSet`) called with this very `pairs`
 * waits for its turn now. R9-334 counted the restores that write a key, and
 * another restore of that key passed for the one a test waits for.
 */
export function __prepThisRestoreWaitingForTests(
  pairs: Array<[string, string]>,
): boolean {
  return (
    restoreNumbers.has(pairs) &&
    [...waiting].some(({what}) => what === restoreAsk(pairs))
  );
}
