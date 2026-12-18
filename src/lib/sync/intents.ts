/**
 * R9-205 — the intentions: what `SyncEngine.intend` leaves on disk BEFORE a
 * caller writes a row of the local store, so that a process that ends between
 * that write and the one of the queue (two stores, two commits) does not keep
 * the edit on this phone only. An intention carries no payload: the doc, the
 * clock of the copy that was there, and whether a delete was asked. The row
 * decides the rest when the next start reads it (`settleIntent`).
 *
 * One key, every account's (each intention names its own), as the queue.
 * Nothing here knows about Firestore, the queue or the adapters.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '@lib/utils/logger';
import type {PendingWrite} from './types';

export const INTENTS_STORAGE_KEY = '@sync_intents_v1';

export interface WriteIntent {
  /** The account the write is queued for (see `PendingWrite.uid`). */
  uid: string;
  collection: string;
  id: string;
  /** A delete was asked, by this intention or by one it joined. */
  deleted: boolean;
  /**
   * The clock of the local copy when the intention was made: `null` with no
   * row, absent when it could not be read. An intention that joins one still
   * waiting keeps that one's: the copy from before every write not yet in the
   * queue on disk.
   */
  before?: number | null;
  /** When it was made: the clock of the tombstone, if it comes to one. One
   *  that joins another takes its own, unless it asks no delete and the
   *  other did: then the clock of that delete stays (R9-860), the one its
   *  caller queued the tombstone with. */
  at: number;
  /** In memory only: the writes announced whose entry has not joined the
   *  queue yet. Read from disk it is 1: that process ended before. */
  pending: number;
  /** In memory only: made (or joined) in this process, so its caller queues
   *  it; one read from disk has nobody left to. */
  live: boolean;
  /**
   * R9-865 — a start of its account rebuilt its entry from the row
   * (`SyncEngine.settleIntents`): the clock of that row, `null` when there
   * was none (the entry is its tombstone). Absent until then. On disk too: a
   * start of another account keeps it (its entry may not be in the queue on
   * disk yet), and notes that it did (`kept`).
   * R9-880 — also a write of this process that waits for the owner
   * (`SyncEngine.enqueue`): the clock of the copy it queues (`null` for a
   * delete), taken for the row its caller wrote; not when a copy of the
   * cloud was applied since its intention (`copied`). Either way, a copy of
   * the cloud applied on the row afterwards moves it with `before`
   * (`rebase`): the row it held is not there any more. Left as it was, a
   * delete's `null` matched a row gone later under
   * another account, and its tombstone went up over that newer copy. Not
   * by a copy with the clock of `before`: that is the copy the write was
   * made on, and the write it holds still stands.
   * R9-895 — kept by one that joins it (`IntentLog.add`), until the seal of
   * that write, if it waits for the owner (`SyncEngine.enqueue`); a delete's
   * `null` only by another delete, not by an edit (see there).
   */
  rescued?: number | null;
  /**
   * R9-880 — in memory only: a copy of the cloud was applied on the row
   * (`rebase`) while a write it announced had not joined the queue. The row
   * its caller wrote may be under that copy or over it (a delete written
   * before the copy came leaves the copy as the row): a write that waits
   * for the owner seals nothing then (`SyncEngine.enqueue`), as before
   * R9-880. Kept by one that joins it; gone once every write announced
   * joined the queue.
   */
  copied?: true;
  /**
   * R9-938 (S233) — in memory only: the clock of the row as the last DELETE
   * announcement of this process read it (`SyncEngine.noteIntent`), `null`
   * with no row; absent when none read it. That copy was there before the
   * write was announced, so its caller acted on it: a delete announced now
   * is stamped over it (`SyncEngine.queueDelete`), whatever `copied` says.
   * `copied` is about the copies applied after: one applied on an intention
   * of a process that ended (its `pending` is that process's write, nobody
   * queues it) set it before this announcement, and kept by the joins
   * (`add`), the tombstone took the copy the user deleted for one applied
   * after, and went up with the clock of now, under it.
   */
  seen?: number | null;
  /**
   * R9-939 (S233) — on disk: the clock of the row as the last DELETE
   * announced read it (`SyncEngine.noteIntent`), `null` with no row; absent
   * when none read it (or the intention was written before this field). The
   * tombstone a start rebuilds (`SyncEngine.settleIntents`) is stamped over
   * it, as `queueDelete` would have been: the user deleted that copy. Not
   * over `before` then: joined to a write announced earlier, `before` is the
   * row from before that write (under my own edit, sealed one past it: a
   * tombstone with the same clock, which a device that applied that edit
   * ignores), and moved by a copy applied after the announcement
   * (`rebase`), it is a copy the user did not act on: the live path does
   * not stamp over that one either (`copied`). Kept by the joins that read
   * nothing or announce no delete; never moved by `rebase`. R9-939 (S234) —
   * a delete that read nothing raises it to `before` if that is newer: the
   * copy applied since the last read was on the row when it was announced.
   * R9-958 (S238) — a delete whose read of the row FAILED always leaves one
   * (`IntentLog.add`, `applied`): the newest of what the engine and the
   * intention knew was on the row when it was announced (the copy of the
   * other device applied here, by its mark; the last delete's read;
   * `before`), `null` when they know none. Absent, the tombstone rebuilt
   * fell to `before` or to nothing: under the copy the user deleted (the
   * row was the other device's, its clock ahead), or over one applied after
   * the announcement (`rebase` moves `before`), which the live path never
   * stamps over. Absent now only on an intention written before the field,
   * or one no delete was announced on.
   */
  deleteSeen?: number | null;
  /**
   * R9-865 (round 2) — a start of another account kept it after that rescue
   * (`IntentLog.keepFor`): the store was that account's meanwhile, and the
   * next start of its own account sends the row only if it is still the one
   * rescued (`settleIntent`). Absent, the row goes up as any other: an edit
   * made on top of the rescue whose intention never reached disk is the row.
   * A new rescue drops it. Absent too when a start of another account went
   * past its deadline (the read of the list, the queue or the marks, see
   * `SyncEngine.settleIntents`: it notes nothing then), or when the note
   * never reached disk (the disk refused that write, and nothing wrote the
   * list again before the process ended): the copy that account applied on
   * the row goes up here, as it did before R9-865.
   */
  kept?: true;
}

/** A doc's LWW clock, 0 when it carries none (as the engine reads it). */
function clockOf(entity: {updatedAt?: unknown}): number {
  return typeof entity.updatedAt === 'number' ? entity.updatedAt : 0;
}

/** R9-939 (S234) — the newer of two reads of the row (`null`: none; absent:
 *  unknown), for `deleteSeen`. */
function newestRow(
  a: number | null,
  b: number | null | undefined,
): number | null {
  if (typeof b !== 'number') return a;
  return typeof a === 'number' ? Math.max(a, b) : b;
}

function keyOf(uid: string, collection: string, id: string): string {
  return `${uid}\u0000${collection}\u0000${id}`;
}

function parseIntents(raw: string | null): WriteIntent[] {
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const intents: WriteIntent[] = [];
  for (const e of parsed) {
    if (
      e &&
      typeof e.uid === 'string' &&
      typeof e.collection === 'string' &&
      typeof e.id === 'string'
    ) {
      intents.push({
        uid: e.uid,
        collection: e.collection,
        id: e.id,
        deleted: e.deleted === true,
        before:
          typeof e.before === 'number' || e.before === null
            ? e.before
            : undefined,
        at: typeof e.at === 'number' ? e.at : Date.now(),
        pending: 1,
        live: false,
        ...(typeof e.rescued === 'number' || e.rescued === null
          ? {rescued: e.rescued}
          : {}),
        ...(e.kept === true ? {kept: true as const} : {}),
        ...(typeof e.deleteSeen === 'number' || e.deleteSeen === null
          ? {deleteSeen: e.deleteSeen}
          : {}),
      });
    }
  }
  return intents;
}

/**
 * What the row says about an intention whose process ended: the entry the
 * queue is missing, or `null` when it misses none.
 *
 *  - the row has the clock it had (`before`): the write never landed;
 *  - the row is there with another clock: that copy goes up, unless the
 *    queue already holds it (the process ended after the queue was written,
 *    before the intention was removed);
 *  - the row is gone and a delete was asked: the tombstone goes up, with the
 *    clock of the intention, unless the queue already holds one. Never a
 *    tombstone nobody asked for.
 *
 * R9-865 — one a start already rebuilt an entry from (`rescued`) and a
 * start of another account then kept (`kept`) sends nothing if the row is
 * not that one any more: that account had the store meanwhile (its copy of
 * the doc, applied or written here), and it is not this account's to send.
 * Not without `kept`: the row goes up, as before R9-865. Most often no other
 * account had the store since, and a row that is another one is this
 * account's edit on top of the rescue (its intention, joined, never reached
 * disk). But not always: a start of another account notes nothing once past
 * its deadline (the read of the list, the queue or the marks, see
 * `SyncEngine.settleIntents`), nor when the disk
 * refused the write of the note and nothing wrote the list again before the
 * process ended. Then a copy of that account applied on the row goes up
 * here too: a known gap, as it was before R9-865.
 * R9-880 — the same for one whose write waited for the owner (`rescued`
 * holds the clock of the copy that write queued, or of the copy applied on
 * the row since: see there).
 */
export function settleIntent(
  intent: WriteIntent,
  local: {updatedAt?: unknown} | null,
  queued: PendingWrite | undefined,
): 'write' | 'delete' | null {
  const now = local ? clockOf(local) : null;
  if (intent.kept === true && now !== intent.rescued) return null;
  if (intent.before !== undefined && now === intent.before) return null;
  if (local) {
    return queued && !queued.data.deleted && clockOf(queued.data) === now
      ? null
      : 'write';
  }
  if (!intent.deleted) return null;
  return queued?.data.deleted ? null : 'delete';
}

export class IntentLog {
  private items = new Map<string, WriteIntent>();
  /** The disk was read: until then nothing is added and nothing written (the
   *  list in memory lacks the intentions of the process before). */
  private known = false;
  private reading: Promise<void> | null = null;
  /** R9-899 — the line of each intention made in this process: the same
   *  token through its joins, a new one once it left and was made again
   *  (see `withdraw`). */
  private lines = new WeakMap<WriteIntent, object>();
  /** R9-908 — the seal a join dropped (a delete's `null` an edit joined,
   *  see `add`), by the intention that join made: moved by a copy as the
   *  seal would be (`rebase`), given back if that edit is withdrawn. */
  private dropped = new WeakMap<WriteIntent, number | null>();

  /** One read per process; one that failed is asked again by the next call. */
  load(): Promise<void> {
    if (this.known) return Promise.resolve();
    if (!this.reading) {
      const reading = this.read().finally(() => {
        if (this.reading === reading) this.reading = null;
      });
      this.reading = reading;
    }
    return this.reading;
  }

  private async read(): Promise<void> {
    let raw: string | null;
    try {
      raw = await AsyncStorage.getItem(INTENTS_STORAGE_KEY);
    } catch (err) {
      logger.warn('SyncEngine: failed to read the write intentions', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    if (this.known) return;
    for (const intent of parseIntents(raw)) {
      this.items.set(keyOf(intent.uid, intent.collection, intent.id), intent);
    }
    this.known = true;
  }

  /** The list as it is now, issued in this turn: a later write lands after. */
  private async write(): Promise<void> {
    if (!this.known) return;
    const list = [...this.items.values()].map(
      ({
        pending: _pending,
        live: _live,
        copied: _copied,
        seen: _seen,
        ...intent
      }) => intent,
    );
    try {
      if (list.length === 0) {
        await AsyncStorage.removeItem(INTENTS_STORAGE_KEY);
      } else {
        await AsyncStorage.setItem(INTENTS_STORAGE_KEY, JSON.stringify(list));
      }
    } catch (err) {
      logger.warn('SyncEngine: failed to write the write intentions', {
        component: 'SyncEngine',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Resolves once the intention is on disk (or could not be written).
   *  R9-899 — `onAdded` runs once it is in the list in memory (its write
   *  counts in `pending` from then on), before the disk, with the intention
   *  it joined or made (for `withdraw`): not when the list could not be
   *  read. */
  async add(
    intent: Omit<
      WriteIntent,
      'pending' | 'live' | 'rescued' | 'kept' | 'copied' | 'seen' | 'deleteSeen'
    >,
    onAdded?: (added: WriteIntent) => void,
    /** R9-958 (S238) — for a delete whose read of the row failed (`before`
     *  absent): the clock of the other device's copy the engine applied on
     *  the row and nothing replaced since (its mark), read in the turn of
     *  this call's check of its gate; absent when it holds none. A function:
     *  the first call of a process awaits the disk (`load`) before the
     *  intention is in the list, and a copy applied meanwhile is on the row
     *  with no intention to hear of it (`rebase`). */
    applied?: () => number | undefined,
  ): Promise<void> {
    await this.load();
    if (!this.known) return;
    const key = keyOf(intent.uid, intent.collection, intent.id);
    const prev = this.items.get(key);
    // R9-958 (S238) — a delete that could not read the row: what was on it,
    // as far as the engine (`applied`) and the intention it joins know. See
    // `deleteSeen`.
    const unread = intent.deleted && intent.before === undefined;
    const mark = unread ? applied?.() : undefined;
    this.items.set(
      key,
      prev
        ? {
            ...intent,
            before: prev.before,
            deleted: prev.deleted || intent.deleted,
            // R9-860 — an edit joining a delete: the tombstone, if the row
            // is gone at the next start, is that delete's (the edit's row
            // never landed), with its clock.
            at: prev.deleted && !intent.deleted ? prev.at : intent.at,
            pending: prev.pending + 1,
            live: true,
            // R9-938 (S233) — see `seen`: this DELETE announcement's read,
            // or the last one's when this one read nothing. Only a delete
            // sets it (S233, the sync reviewer): an edit's read is not a copy
            // the user deleted, and over it the first delete's tombstone
            // removed, everywhere, a copy nobody chose to delete.
            // R9-958 (S238) — one that could not read the row, the copy
            // of the other device applied on it (`mark`), over the last
            // one's read: with `copied` kept from a write of a process
            // that ended, `queueDelete` leaves the mark out.
            ...(intent.deleted && intent.before !== undefined
              ? {seen: intent.before}
              : mark !== undefined
                ? {seen: newestRow(mark, prev.seen)}
                : prev.seen !== undefined
                  ? {seen: prev.seen}
                  : {}),
            // R9-939 (S233) — see `deleteSeen`.
            // R9-939 (S234, Duet D12-F2) — a delete that read nothing does
            // not take the last one's read alone: a copy applied since
            // (`before`, moved by `rebase`) was on the row when this delete
            // was announced, and its tombstone went under it.
            // R9-958 (S238) — nor leaves the field absent when the
            // intention it joins has none (an edit's): see `deleteSeen`.
            ...(intent.deleted && intent.before !== undefined
              ? {deleteSeen: intent.before}
              : unread
                ? {
                    deleteSeen: newestRow(
                      newestRow(mark ?? null, prev.deleteSeen),
                      prev.before,
                    ),
                  }
                : prev.deleteSeen !== undefined
                  ? {deleteSeen: prev.deleteSeen}
                  : {}),
            // R9-880 — see `copied`.
            ...(prev.copied ? {copied: true as const} : {}),
            // R9-895 — the seal stays until this write's own (`enqueue`):
            // dropped, a start of another account in between dropped the
            // intention, and a process that ended lost the sealed write.
            // Not the note (`kept`): this account writes the row now. Nor a
            // delete's `null` for an edit: its row, once written, is gone
            // again only if another account removes it, and that matched.
            ...(prev.rescued !== undefined &&
            (prev.rescued !== null || intent.deleted)
              ? {rescued: prev.rescued}
              : {}),
          }
        : {
            ...intent,
            pending: 1,
            live: true,
            ...(intent.deleted && intent.before !== undefined
              ? {seen: intent.before}
              : mark !== undefined
                ? {seen: mark}
                : {}),
            // R9-939 (S233) — see `deleteSeen`.
            // R9-958 (S238) — and one that could not read the row.
            ...(intent.deleted && intent.before !== undefined
              ? {deleteSeen: intent.before}
              : unread
                ? {deleteSeen: mark ?? null}
                : {}),
          },
    );
    const added = this.items.get(key)!;
    // R9-899 — see `withdraw`.
    this.lines.set(added, (prev && this.lines.get(prev)) ?? {});
    // R9-908 — see `dropped`.
    if (prev?.rescued === null && !intent.deleted) {
      this.dropped.set(added, null);
    }
    onAdded?.(added);
    await this.write();
  }

  /** R9-899 — the write `added` announced will not come (its caller wrote
   *  nothing): as its entry joining the queue (`noteQueued`), but only while
   *  the doc's intention is still that one, or one that joined it since
   *  (each join is a new object, `add`). Not one made anew after it left
   *  (a start of another account dropped it, `keepFor`): that one announces
   *  other writes.
   *  R9-908 — the seal its own join dropped comes back, while the doc's
   *  intention is still the one that join made, nothing sealed it since,
   *  and a write it announced is still not in the queue (`dropped`): the
   *  edit that dropped it wrote no row. Left dropped, a start of another
   *  account dropped the intention (`keepFor`), and a process that ended
   *  before the delete joined the queue lost it. With every write in the
   *  queue, no seal: the queue holds the delete, as without the edit. */
  withdraw(added: WriteIntent): void {
    const now = this.items.get(keyOf(added.uid, added.collection, added.id));
    if (now && this.lines.get(now) === this.lines.get(added)) {
      this.noteQueued(added.uid, added.collection, added.id);
      const seal = this.dropped.get(added);
      this.dropped.delete(added);
      if (
        now === added &&
        now.pending > 0 &&
        now.rescued === undefined &&
        seal !== undefined
      ) {
        now.rescued = seal;
        void this.write();
      }
    }
  }

  get(uid: string, collection: string, id: string): WriteIntent | undefined {
    return this.items.get(keyOf(uid, collection, id));
  }

  all(): WriteIntent[] {
    return [...this.items.values()];
  }

  /** The disk was read and there is none: nothing to settle, nothing to
   *  wait for. */
  none(): boolean {
    return this.known && this.items.size === 0;
  }

  /** An entry of the doc joined the queue (in memory). */
  noteQueued(uid: string, collection: string, id: string): void {
    const intent = this.items.get(keyOf(uid, collection, id));
    if (intent && intent.pending > 0) intent.pending -= 1;
    // R9-880 — see `copied`.
    if (intent && intent.pending === 0) delete intent.copied;
  }

  /** The ones whose every announced write has its entry in the queue. */
  covered(): WriteIntent[] {
    if (this.items.size === 0) return [];
    return [...this.items.values()].filter(i => i.pending === 0);
  }

  /** Those intentions leave, each unless another one joined it meanwhile. */
  async forget(intents: readonly WriteIntent[]): Promise<void> {
    let changed = false;
    for (const intent of intents) {
      const key = keyOf(intent.uid, intent.collection, intent.id);
      if (this.items.get(key) === intent && intent.pending === 0) {
        this.items.delete(key);
        changed = true;
      }
    }
    if (changed) await this.write();
  }

  /** The local copy of the doc is another one now (a copy of the cloud was
   *  applied): the intention compares with that one from here on.
   *  R9-880 — its `rescued` too, when it has one, but not when the copy is
   *  the one `before` already names (see there). A write announced and not
   *  queued yet notes the copy (`copied`). */
  async rebase(intent: WriteIntent, before: number | null): Promise<void> {
    const key = keyOf(intent.uid, intent.collection, intent.id);
    if (this.items.get(key) !== intent || intent.before === before) return;
    intent.before = before;
    if (intent.rescued !== undefined) intent.rescued = before;
    // R9-908 — see `dropped`.
    else if (this.dropped.has(intent)) this.dropped.set(intent, before);
    if (intent.pending > 0) intent.copied = true;
    await this.write();
  }

  /** R9-865 — a start rebuilt the entry of `intent` from the row, whose
   *  clock was `row` (`null`: none): see `rescued`. The write of the list is
   *  issued in this turn, before that entry's. The note of a start of
   *  another account (`kept`) goes: the row was read by this one now.
   *  R9-880 — also for a write of this process that waits for the owner
   *  (`SyncEngine.enqueue`), with the clock of the copy it queues. */
  rescue(intent: WriteIntent, row: number | null): Promise<void> {
    intent.rescued = row;
    delete intent.kept;
    return this.write();
  }

  /** R9-865 — a start of `uid`: another account's intentions leave, but
   *  those whose entry a start of their own account rebuilt (`rescued`):
   *  those stay, noted (`kept`), in the same write. R9-880 — so do those
   *  whose write waited for the owner (`rescued` too, see there). */
  async keepFor(uid: string): Promise<void> {
    let changed = false;
    for (const [key, intent] of this.items) {
      if (intent.uid === uid || intent.kept) continue;
      if (intent.rescued === undefined) this.items.delete(key);
      else intent.kept = true;
      changed = true;
    }
    if (changed) await this.write();
  }

  /** Drop every intention `keep` says no to. */
  async dropUnless(keep: (intent: WriteIntent) => boolean): Promise<void> {
    let changed = false;
    for (const [key, intent] of this.items) {
      if (!keep(intent)) {
        this.items.delete(key);
        changed = true;
      }
    }
    if (changed) await this.write();
  }
}
