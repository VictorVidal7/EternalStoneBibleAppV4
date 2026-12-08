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
  /** When it was made: the clock of the tombstone, if it comes to one. */
  at: number;
  /** In memory only: the writes announced whose entry has not joined the
   *  queue yet. Read from disk it is 1: that process ended before. */
  pending: number;
  /** In memory only: made (or joined) in this process, so its caller queues
   *  it; one read from disk has nobody left to. */
  live: boolean;
}

/** A doc's LWW clock, 0 when it carries none (as the engine reads it). */
function clockOf(entity: {updatedAt?: unknown}): number {
  return typeof entity.updatedAt === 'number' ? entity.updatedAt : 0;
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
      });
    }
  }
  return intents;
}

/**
 * What the row says about an intention whose process ended: the entry the
 * queue is missing, or `null` when it misses none.
 *
 *  - the row is there with the clock it had (`before`): the write never
 *    landed;
 *  - the row is there with another clock: that copy goes up, unless the
 *    queue already holds it (the process ended after the queue was written,
 *    before the intention was removed);
 *  - the row is gone and a delete was asked: the tombstone goes up, with the
 *    clock of the intention, unless the queue already holds one. Never a
 *    tombstone nobody asked for.
 *
 * R9-840 — no row now does not say «never landed», even with none before
 * (`before: null`). The delete of a row just added joins the intention of
 * the add while that one still waits (`IntentLog.add` keeps its `before`),
 * and there is no row either once both writes landed: read as «never
 * landed», the add (queued, or already up) was not taken back, and the row
 * returned with the next start. So a missing row is the third case alone:
 * the tombstone that was asked for, as the caller queues it without looking
 * at the row.
 */
export function settleIntent(
  intent: WriteIntent,
  local: {updatedAt?: unknown} | null,
  queued: PendingWrite | undefined,
): 'write' | 'delete' | null {
  const now = local ? clockOf(local) : null;
  if (local && intent.before !== undefined && now === intent.before) {
    return null;
  }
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
      ({pending: _pending, live: _live, ...intent}) => intent,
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

  /** Resolves once the intention is on disk (or could not be written). */
  async add(intent: Omit<WriteIntent, 'pending' | 'live'>): Promise<void> {
    await this.load();
    if (!this.known) return;
    const key = keyOf(intent.uid, intent.collection, intent.id);
    const prev = this.items.get(key);
    this.items.set(
      key,
      prev
        ? {
            ...intent,
            before: prev.before,
            deleted: prev.deleted || intent.deleted,
            pending: prev.pending + 1,
            live: true,
          }
        : {...intent, pending: 1, live: true},
    );
    await this.write();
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
   *  applied): the intention compares with that one from here on. */
  async rebase(intent: WriteIntent, before: number | null): Promise<void> {
    const key = keyOf(intent.uid, intent.collection, intent.id);
    if (this.items.get(key) !== intent || intent.before === before) return;
    intent.before = before;
    await this.write();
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
