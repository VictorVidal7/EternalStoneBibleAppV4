/**
 * 🧠 MEMORY DECK CONTEXT
 *
 * Owns the user's verse-memorization deck. Stores each card as a value
 * in a `Record<verseKey, MemoryCard>` blob in AsyncStorage under
 * `@memory_deck`; the verseKey ("Book/Chapter/Verse") doubles as the
 * dedupe key, so adding the same verse twice is a no-op.
 *
 * The pure SRS math lives in `src/lib/memory/srs.ts` — this context
 * only handles persistence + React glue.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from 'react';
import {AppState} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  applyReview,
  buildVerseKey,
  createCard,
  DEFAULT_EASE,
  isMastered,
  MemoryCard,
  normalizeEase,
  ReviewGrade,
  selectDueCards,
} from '../lib/memory/srs';
import {
  getSyncEngine,
  nullifyUndefined,
  type SyncAdapter,
  type SyncEntity,
} from '../lib/sync';
import {buildReviewEvent} from '../lib/memory/reviewEvents';
import {
  addReviewEvent,
  getAllReviewEvents,
} from '../lib/memory/reviewEventStore';
import {historySummary} from '../lib/memory/history';
import {computeEasePrior} from '../lib/memory/easePrior';
import {maybeWriteMemoryStatsSummary} from '../lib/memory/memoryStatsSync';
import {
  subscribeBackupRestored,
  subscribeBackupRestoring,
} from '../lib/backup/restoreSignal';
import {useSyncEngineOptional} from './SyncEngineContext';
import {nextUserStamp} from '../lib/sync/userStamp';
import {canonicalBookName} from '../constants/bible';

const STORAGE_KEY = '@memory_deck';

// R9-475 / R9-496 — the verse a key names, whatever language its book name is
// in: "Génesis/3/15" and "Genesis/3/15" are one verse. A card is added under
// the canonical (English) name, as every other caller does; the cards saved
// under a Spanish name stay under it (the key is the Firestore doc id, so
// renaming one would delete a doc in the cloud), and are found by identity.
const identityCache = new Map<string, string>();
function verseIdentity(key: string): string {
  let id = identityCache.get(key);
  if (id === undefined) {
    const v = key.lastIndexOf('/');
    const c = v > 0 ? key.lastIndexOf('/', v - 1) : -1;
    id = c > 0 ? canonicalBookName(key.slice(0, c)) + key.slice(c) : key;
    identityCache.set(key, id);
  }
  return id;
}

/** The key `deck` holds the verse `key` names under: itself first. */
function storedKey(
  deck: Record<string, MemoryCard>,
  key: string,
): string | undefined {
  if (deck[key]) return key;
  const id = verseIdentity(key);
  return Object.keys(deck).find(k => verseIdentity(k) === id);
}

// R9-659 — of a pair already saved under both names, the card shown: the one
// reviewed last (a card never reviewed loses to one that was), then the one
// written last. A review writes to the key it is asked for, as before, so the
// card it lands on is the one shown next: no review goes unseen.
const reviewedAt = (c: MemoryCard) =>
  c.lastReviewedAt ? Date.parse(c.lastReviewedAt) || 0 : 0;
function shownOver(a: MemoryCard, b: MemoryCard): boolean {
  const ra = reviewedAt(a);
  const rb = reviewedAt(b);
  return ra !== rb ? ra > rb : a.updatedAt > b.updatedAt;
}

interface AddCardInput {
  bookName: string;
  chapter: number;
  verse: number;
  text: string;
  version: string;
}

export interface MemoryDeckStats {
  total: number;
  due: number;
  mastered: number;
}

export interface MemoryDeckContextValue {
  /** One card per verse (R9-659). Stable insertion order isn't guaranteed. */
  cards: MemoryCard[];
  /** True until AsyncStorage hydration completes once. */
  hydrated: boolean;
  /** Cards whose dueAt has passed (according to a captured "now"). */
  dueCards: MemoryCard[];
  /** Aggregate counters surfaced on Home / deck screen. */
  stats: MemoryDeckStats;
  /** True if the verse is already in the deck. */
  hasCard: (verseKey: string) => boolean;
  /** Add a verse — no-op if already present. */
  addCard: (input: AddCardInput) => void;
  /** Remove a verse from the deck. */
  removeCard: (verseKey: string) => void;
  /** Apply a review grade to a card; reschedules it via the SRS algo. */
  reviewCard: (verseKey: string, grade: ReviewGrade) => void;
  /** Forget every card (handy for "Reset" affordance). */
  resetDeck: () => void;
}

const MemoryDeckContext = createContext<MemoryDeckContextValue | undefined>(
  undefined,
);

interface MemoryDeckProviderProps {
  children: ReactNode;
}

// Sprint 78 — every MemoryCard field is required (lastReviewedAt is null,
// never undefined), but per the S77 lesson every *ToRemote builder
// sanitizes by construction: one optional field emitting `undefined` would
// silently block the card from ever syncing.
function cardToRemote(c: MemoryCard): SyncEntity<MemoryCard> {
  return nullifyUndefined({...c});
}

export const MemoryDeckProvider: React.FC<MemoryDeckProviderProps> = ({
  children,
}) => {
  const [deck, setDeck] = useState<Record<string, MemoryCard>>({});
  const [hydrated, setHydrated] = useState(false);
  const syncCtx = useSyncEngineOptional();
  // Sprint 45 — see FavoritesContext: depend on the stable engine ref,
  // not the context value, so the adapter registers once instead of
  // re-subscribing on every engine state tick.
  const syncEngine = syncCtx?.engine ?? null;

  // R9-133 — the deck as of the last write: every write sets it before React
  // renders, and the adapter reads it. It used to follow `deck` after the
  // render, so a remote copy that came in between was judged against the card
  // before the review, and replaced it.
  const deckRef = useRef<Record<string, MemoryCard>>({});
  // R9-277 — the edits made since a load began, until the last load in flight
  // reads the disk: each read lays them over what it reads. The load used to
  // replace the deck, and a card added while it was in flight was gone from
  // the screen and the disk.
  const unsaved = useRef<Map<string, MemoryCard | null> | null>(null);
  // R9-279 — the cards in `unsaved`, added before the read that lets the edits
  // go: the first read, the one after a failed one, or a backup's reload (once
  // the backup is about to write; its `multiSet` may not be asked for yet, but
  // the reload reads after it). That read may find what no load has read:
  // "add it if it is not there". Each read keeps the card it finds, and the
  // one that lets the edits go sends those it does not find to the cloud.
  // Laid over as an edit, a verse already on disk lost its reviews.
  const ifAbsent = useRef(new Set<string>());
  /** `added`: a card added if absent; null takes the add back. */
  const edit = useCallback(
    (changes: Record<string, MemoryCard | null>, added = false) => {
      const next = {...deckRef.current};
      for (const [k, v] of Object.entries(changes)) {
        if (v) next[k] = v;
        else delete next[k];
        const u = unsaved.current;
        if (!u) continue;
        if (added && v) ifAbsent.current.add(k);
        else ifAbsent.current.delete(k);
        if (added && !v) u.delete(k);
        else u.set(k, v);
      }
      deckRef.current = next;
      setDeck(next);
    },
    [],
  );

  // Sprint 48 — calibrated ease prior for NEW cards. Derived from the synced
  // review-event log (so it's the same on every device, no new dataset), it
  // seeds a new card's starting ease from the user's measured retention
  // instead of the neutral default. Cached in a ref because `addCard` is
  // synchronous; refreshed on mount and after every review so it tracks the
  // latest history. Falls back to DEFAULT_EASE while the log is too sparse.
  const easePriorRef = useRef<number>(DEFAULT_EASE);
  const refreshEasePrior = useCallback(async () => {
    try {
      const events = await getAllReviewEvents();
      const summary = historySummary(events, new Date());
      easePriorRef.current = computeEasePrior(summary).ease;
    } catch {
      // Keep the last known prior (or the default) if the log read fails.
    }
  }, []);
  useEffect(() => {
    void refreshEasePrior();
  }, [refreshEasePrior]);

  // R9-264 — the last load of the deck, and whether it read the disk:
  // `pullAllLocal` waits for it.
  const deckLoad = useRef<Promise<boolean> | null>(null);
  const loadSeq = useRef(0);
  // R9-267 — the last load could not read the disk.
  const unread = useRef(false);
  // R9-279 — the last load in flight read the disk: the cards added if absent
  // that it did not find are the user's, and go to the cloud.
  const queueAdds = useCallback((keys: string[]) => {
    const engine = getSyncEngine();
    for (const k of keys) {
      const c = deckRef.current[k];
      if (c) engine?.queueWrite('memoryCards', k, cardToRemote(c));
    }
    ifAbsent.current.clear();
  }, []);

  // Read the deck off disk and adopt it. Extracted from the mount effect so
  // the backup-restore signal can re-run exactly the same parse (R9-28).
  // `reread`: the effect's own read for what was edited after a failed one.
  const hydrateFromStorage = useCallback(
    (reread = false) => {
      const seq = ++loadSeq.current;
      unsaved.current ??= new Map();
      unread.current = false;
      const load = AsyncStorage.getItem(STORAGE_KEY).then(
        raw => {
          let adopted = false;
          // R9-279 — the cards added if absent that this read did not find.
          let missing = [...ifAbsent.current];
          if (raw) {
            try {
              const parsed = JSON.parse(raw) as Record<string, MemoryCard>;
              // Drop anything that doesn't look like a card so a corrupt
              // blob can't crash the screen.
              const clean: Record<string, MemoryCard> = {};
              for (const [k, v] of Object.entries(parsed)) {
                if (
                  v &&
                  typeof v.verseKey === 'string' &&
                  typeof v.box === 'number'
                ) {
                  // Sprint 42 backfill: cards persisted before this
                  // sprint lack `updatedAt`. Default to addedAt (which
                  // every existing card has) or Date.now().
                  const updatedAt =
                    typeof v.updatedAt === 'number'
                      ? v.updatedAt
                      : v.addedAt
                        ? Date.parse(v.addedAt) || Date.now()
                        : Date.now();
                  // Sprint 46 backfill: cards persisted before the adaptive
                  // scheduler lack `ease` — seed it to the neutral default so
                  // they behave like plain Leitner until reviewed again.
                  // lapseCount backfill: cards persisted before the local-first
                  // quota feature lack it — default 0.
                  clean[k] = {
                    ...v,
                    ease: normalizeEase(v.ease),
                    lapseCount:
                      typeof v.lapseCount === 'number' ? v.lapseCount : 0,
                    updatedAt,
                  };
                }
              }
              // R9-475 — the disk may hold the verse under its Spanish name.
              missing = missing.filter(k => !storedKey(clean, k));
              for (const [k, v] of unsaved.current ?? []) {
                if (ifAbsent.current.has(k) && storedKey(clean, k)) continue;
                if (v) clean[k] = v;
                else delete clean[k];
              }
              // R9-264 — with the state, so a caller that waited for this load
              // reads it now.
              deckRef.current = clean;
              setDeck(clean);
              adopted = true;
            } catch {
              // fall through to empty deck
            }
          }
          // A value that is not JSON reads the same every time: it counts as
          // read, and what memory holds is written over it (on a reload, the
          // deck from before). Without a deck on disk, memory already holds the
          // edits.
          // R9-277 — only the last load in flight lets the edits go: a newer one
          // (the backup's reload, asked for while a reread was out) reads the
          // disk after this one, and what is edited until it arrives goes over
          // it too.
          if (seq === loadSeq.current) {
            unsaved.current = null;
            queueAdds(missing);
          }
          // R9-267 — the edits waited for this read: render, so the effect
          // writes them.
          if (!adopted) {
            deckRef.current = {...deckRef.current};
            setDeck(deckRef.current);
          }
          return true;
        },
        () => {
          if (seq === loadSeq.current) {
            unread.current = true;
            // R9-280 — render, so the effect reads again for what was edited
            // meanwhile: `hydrated` may already be true (the backup's reload),
            // and then nothing else renders until another edit. Not for the
            // effect's own read, which gives up instead.
            if (!reread) {
              deckRef.current = {...deckRef.current};
              setDeck(deckRef.current);
            }
          }
          return false;
        },
      );
      deckLoad.current = load;
      return load.finally(() => setHydrated(true));
    },
    [queueAdds],
  );

  // R9-596 — the remote applies waiting for the deck to reach the disk. Each
  // waits for the first write asked for after its edit: that write holds it
  // (it writes `deckRef`, the deck as of the last edit). With the edits
  // written, the apply asks for it itself; while they wait for a load or a
  // backup's reload (R9-267, R9-278), so does the apply, for the effect's.
  const writeWaiters = useRef<
    Array<{resolve: () => void; reject: (e: unknown) => void}>
  >([]);
  // The deck the last write asked for: the effect does not ask again.
  const lastWritten = useRef<Record<string, MemoryCard> | null>(null);
  const nextWrite = useCallback(
    () =>
      new Promise<void>((resolve, reject) => {
        writeWaiters.current.push({resolve, reject});
      }),
    [],
  );
  const writeDeck = useCallback(() => {
    const waiting = writeWaiters.current;
    writeWaiters.current = [];
    lastWritten.current = deckRef.current;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(deckRef.current)).then(
      () => waiting.forEach(w => w.resolve()),
      (e: unknown) => waiting.forEach(w => w.reject(e)),
    );
  }, []);
  // Unmounted, no write comes: the engine holds those docs back (R9-128).
  useEffect(
    () => () => {
      const waiting = writeWaiters.current;
      writeWaiters.current = [];
      const e = new Error('memory deck: unmounted before the write');
      waiting.forEach(w => w.reject(e));
    },
    [],
  );

  // Hydrate from storage once.
  useEffect(() => {
    void hydrateFromStorage();
  }, [hydrateFromStorage]);

  // R9-28 — an import writes `@memory_deck` directly, behind this provider's
  // back. Without this, the effect below would re-serialize the PRE-import
  // deck on the very next review and the restored one would vanish silently.
  // R9-278 — resolves the `deckLoad` set when the backup began with its
  // reload: the adapter waits for what that reload reads.
  const restoreLoad = useRef<((load: Promise<boolean>) => void) | null>(null);
  useEffect(
    () =>
      subscribeBackupRestored(() => {
        void hydrateFromStorage();
        restoreLoad.current?.(deckLoad.current!);
        restoreLoad.current = null;
      }),
    [hydrateFromStorage],
  );
  // R9-278 — the backup is about to write the deck. If its `multiSet` was
  // already asked for, a write asked for now runs after it (AsyncStorage runs
  // them one at a time, in order), and its reload read it back over what was
  // restored; if not (the Mesa has the turn, `prepMultiSet`), it runs before,
  // and the backup erased it. Either way the edits wait for that reload, as
  // they wait for a load, and no read starts before it.
  // R9-281 — the reload is the newest load: one in flight neither lets the
  // edits go nor gives up over what is restored.
  useEffect(
    () =>
      subscribeBackupRestoring(() => {
        loadSeq.current++;
        unsaved.current ??= new Map();
        unread.current = false;
        // A remote copy is judged against what the reload reads (R9-133).
        if (!restoreLoad.current) {
          deckLoad.current = new Promise(r => (restoreLoad.current = r));
        }
      }),
    [],
  );

  // Persist on every change post-hydration.
  // R9-267 — only once a load has read the disk. A load that failed left the
  // deck empty, and writing it erased every card. The edits wait (`unsaved`)
  // while a load is in flight or failed; after a failed one, the effect reads
  // again for them (the failure renders, R9-280, and so does every edit), and
  // if that read fails too, memory is written as before: a
  // read can fail every time (R9-212), and waiting would keep every edit off
  // the disk. The cards on disk are lost then, as they were.
  useEffect(() => {
    if (!hydrated) return;
    if (!unsaved.current) {
      if (deckRef.current !== lastWritten.current) writeDeck();
      return;
    }
    if (!unread.current || unsaved.current.size === 0) return;
    void hydrateFromStorage(true).then(read => {
      // A newer load (the backup's reload, from the moment the backup began:
      // R9-281) decides instead.
      if (read || !unread.current) return;
      unsaved.current = null;
      // R9-279 — no read told whether the cards added if absent were there:
      // they stay, and none goes to the cloud. A read failing every time
      // leaves the cloud the only copy of their reviews, and the verses the
      // user adds back are the ones they had; a new one goes with its first
      // review.
      ifAbsent.current.clear();
      // R9-264 — memory is what the disk holds from here: the adapter answers
      // from it.
      deckLoad.current = Promise.resolve(true);
      writeDeck();
    });
  }, [deck, hydrated, hydrateFromStorage, writeDeck]);

  // Local-first quota feature — push the memoryStats aggregate on app
  // background (NOT per review), at most once per unchanged snapshot. This is
  // the cheap cross-device substitute for the per-review reviewEvents write we
  // dropped. No-ops when signed out / offline (guarded inside the writer).
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next !== 'background') return;
      void maybeWriteMemoryStatsSummary();
    });
    return () => sub.remove();
  }, []);

  // Sync adapter — memoria cards use verseKey as their id (stable
  // across devices because it's derived from the verse identity, not a
  // generated timestamp).
  useEffect(() => {
    if (!syncEngine) return;
    const adapter: SyncAdapter<MemoryCard> = {
      collection: 'memoryCards',
      // R9-133 — after the load too: until it ends the ref is empty, and
      // "absent" let any remote copy in without LWW (an older one replaced
      // the card). A load that could not read the disk throws: the engine
      // skips the doc and holds its cursor back (R9-46).
      async getLocal(id) {
        if (!(await deckLoad.current)) {
          throw new Error('memory deck: the load did not read the disk');
        }
        const c = deckRef.current[id];
        return c ? cardToRemote(c) : null;
      },
      async applyRemoteUpsert(id, data) {
        const incoming: MemoryCard = {
          verseKey: data.verseKey || id,
          bookName: data.bookName,
          chapter: data.chapter,
          verse: data.verse,
          text: data.text,
          version: data.version,
          box: data.box,
          dueAt: data.dueAt,
          addedAt: data.addedAt,
          lastReviewedAt: data.lastReviewedAt ?? null,
          reviewCount: data.reviewCount ?? 0,
          // Remote cards from a device that predates lapseCount won't carry it.
          lapseCount: data.lapseCount ?? 0,
          // Sprint 46 — remote cards from before the adaptive scheduler
          // (or from a device that hasn't upgraded) won't carry `ease`.
          ease: normalizeEase(data.ease),
          updatedAt:
            typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        };
        // R9-596 — resolves once the deck with this card is on disk, and
        // rejects if that write fails (R9-128): the engine holds the doc.
        const written = nextWrite();
        edit({[id]: incoming});
        if (!unsaved.current) writeDeck();
        return written;
      },
      async applyRemoteDelete(id) {
        // R9-282 — the engine calls this without `getLocal` for a doc deleted
        // for real: with no load that read the disk, the card may be there,
        // and the read takes the deletion too.
        if (!deckRef.current[id] && !unsaved.current) return;
        // R9-596 — as the upsert: once the deck without it is on disk.
        const written = nextWrite();
        edit({[id]: null});
        if (!unsaved.current) writeDeck();
        return written;
      },
      // R9-264 — after the load, as R9-214 does with SQLite: until it ends
      // the ref is empty, and the first bulk push of a cold start queued
      // nothing and still marked the account as pushed. A load that could not
      // read the disk throws: both callers log it, and the bulk push tries
      // this collection again on the next start (R9-257).
      async pullAllLocal() {
        if (!(await deckLoad.current)) {
          throw new Error('memory deck: the load did not read the disk');
        }
        return Object.values(deckRef.current).map(c => ({
          id: c.verseKey,
          data: cardToRemote(c),
        }));
      },
      // Sprint 43 — SRS reviews aren't user-facing "conflicts": if two
      // devices review the same card in <30s, both decisions are valid
      // and LWW (most recent review wins) is the right semantic. Opt out
      // by returning an empty array — the engine reverts to plain LWW.
      getMaterialFields() {
        return [] as const;
      },
    };
    syncEngine.register(adapter);
    return () => {
      syncEngine.unregister('memoryCards');
    };
  }, [syncEngine, edit, nextWrite, writeDeck]);

  const addCard = useCallback(
    (input: AddCardInput) => {
      // R9-475 — under the canonical name, and a no-op if the verse is there
      // under any name.
      const bookName = canonicalBookName(input.bookName);
      const key = buildVerseKey(bookName, input.chapter, input.verse);
      if (storedKey(deckRef.current, key)) return; // already in deck — no-op
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const card: MemoryCard = {
        ...createCard({
          verseKey: key,
          bookName,
          chapter: input.chapter,
          verse: input.verse,
          text: input.text,
          version: input.version,
          now,
          // Sprint 48 — seed the new card with the calibrated population ease
          // prior (DEFAULT_EASE until there's enough history to calibrate).
          ease: easePriorRef.current,
        }),
        // R9-936 (S233) — the key is the verse's: a card added again after
        // its delete lands on that tombstone, whose clock can be ahead of
        // this device's. Its sync clock comes after the newest the engine
        // knows of the doc (`nextUserStamp`); with `now` alone the server's
        // LWW rule denied it. `addedAt` and `dueAt` stay at the real `now`.
        updatedAt: nextUserStamp('memoryCards', key, null, nowMs),
      };
      // R9-279 — the edits wait for a read (also once a backup is about to
      // write), and nothing edited says what became of this card: the disk
      // that read finds may have it, and the read decides.
      if (unsaved.current && !unsaved.current.has(key)) {
        edit({[key]: card}, true);
        return;
      }
      edit({[key]: card});
      getSyncEngine()?.queueWrite('memoryCards', key, cardToRemote(card));
    },
    [edit],
  );

  const removeCard = useCallback(
    (key: string) => {
      // R9-475 — the card the verse is saved under, whatever its book name.
      const first = storedKey(deckRef.current, key);
      if (!first) return;
      // R9-659 — and every other card the verse is saved under: a pair
      // already saved under both names is one card on screen, and one tap
      // removes both (a delete for each key, asked for by the user).
      const id = verseIdentity(first);
      const keys = [
        first,
        ...Object.keys(deckRef.current).filter(
          k => k !== first && verseIdentity(k) === id,
        ),
      ];
      for (const verseKey of keys) {
        const existing = deckRef.current[verseKey];
        // R9-279 — removing a card added if absent takes the add back:
        // nothing went to the cloud, and the read that lets the edits go
        // decides what the disk had. Only while a backup writes can an
        // earlier read have shown the disk's card; the backup's reload
        // decides then.
        if (ifAbsent.current.has(verseKey)) {
          edit({[verseKey]: null}, true);
          continue;
        }
        edit({[verseKey]: null});
        getSyncEngine()?.queueDelete(
          'memoryCards',
          verseKey,
          cardToRemote(existing),
        );
      }
    },
    [edit],
  );

  const reviewCard = useCallback(
    (key: string, grade: ReviewGrade) => {
      // R9-475 — the card the verse is saved under, whatever its book name.
      const verseKey = storedKey(deckRef.current, key);
      if (!verseKey) return;
      const existing = deckRef.current[verseKey];
      const now = new Date();
      const reviewed = applyReview(existing, grade, now);
      // R9-943 (S233) — the sync clock also comes after the newest the
      // engine knows of the card (`nextUserStamp`): with its conflict
      // waiting, «theirs» can be ahead of the card here («mine»), and the
      // review went up below it. With nothing known, the one `applyReview`
      // stamped.
      const updated: MemoryCard = {
        ...reviewed,
        updatedAt: nextUserStamp(
          'memoryCards',
          verseKey,
          existing.updatedAt,
          now.getTime(),
        ),
      };
      // R9-279 — a card added if absent stays so: if the disk has it, its
      // reviews win, and the cloud gets this one only if the disk does not.
      const added = ifAbsent.current.has(verseKey);
      edit({[verseKey]: updated}, added);
      const engine = getSyncEngine();
      if (!added) {
        engine?.queueWrite('memoryCards', verseKey, cardToRemote(updated));
      }
      // Local-first quota feature — append the immutable review event to the
      // local SQLite log ONLY. It is NO LONGER queued to Firestore per review
      // (that per-review reviewEvents write roughly halved the free-tier
      // ceiling). Cross-device continuity for streak/heatmap/retention now
      // rides the bounded `memoryStats/summary` aggregate instead
      // (memoryStatsSync). The card write above still carries lapseCount, so
      // leech detection survives a reinstall via the synced deck.
      const event = buildReviewEvent({
        cardBefore: existing,
        cardAfter: updated,
        grade,
        now,
      });
      void addReviewEvent(event);
      // Sprint 48 — a new review changes the retention history the ease prior
      // is calibrated from; recompute so the next added card uses fresh data.
      void refreshEasePrior();
    },
    [refreshEasePrior, edit],
  );

  const resetDeck = useCallback(() => {
    // R9-279 — the cards added if absent are taken back, as `removeCard` does.
    if (ifAbsent.current.size > 0) {
      edit(Object.fromEntries([...ifAbsent.current].map(k => [k, null])), true);
    }
    const snapshot = Object.values(deckRef.current);
    edit(Object.fromEntries(snapshot.map(c => [c.verseKey, null])));
    const engine = getSyncEngine();
    if (engine) {
      for (const card of snapshot) {
        engine.queueDelete('memoryCards', card.verseKey, cardToRemote(card));
      }
    }
  }, [edit]);

  // R9-659 — one card per verse: a pair already saved under both names reads
  // as the card `shownOver` picks. Both stay on disk and in the cloud.
  const cards = useMemo(() => {
    const shown = new Map<string, MemoryCard>();
    for (const [k, c] of Object.entries(deck)) {
      const id = verseIdentity(k);
      const other = shown.get(id);
      if (!other || shownOver(c, other)) shown.set(id, c);
    }
    return [...shown.values()];
  }, [deck]);

  const dueCards = useMemo(() => selectDueCards(cards, new Date()), [cards]);

  const stats = useMemo<MemoryDeckStats>(
    () => ({
      total: cards.length,
      due: dueCards.length,
      mastered: cards.filter(isMastered).length,
    }),
    [cards, dueCards.length],
  );

  // R9-475 — the verses in the deck, by identity: a screen asks with the book
  // name of its version ("Génesis/3/15"), and the card may be saved under the
  // other one.
  const identities = useMemo(
    () => new Set(Object.keys(deck).map(verseIdentity)),
    [deck],
  );
  const hasCard = useCallback(
    (verseKey: string) =>
      Boolean(deck[verseKey]) || identities.has(verseIdentity(verseKey)),
    [deck, identities],
  );

  const value = useMemo<MemoryDeckContextValue>(
    () => ({
      cards,
      hydrated,
      dueCards,
      stats,
      hasCard,
      addCard,
      removeCard,
      reviewCard,
      resetDeck,
    }),
    [
      cards,
      hydrated,
      dueCards,
      stats,
      hasCard,
      addCard,
      removeCard,
      reviewCard,
      resetDeck,
    ],
  );

  return (
    <MemoryDeckContext.Provider value={value}>
      {children}
    </MemoryDeckContext.Provider>
  );
};

export function useMemoryDeck(): MemoryDeckContextValue {
  const ctx = useContext(MemoryDeckContext);
  if (!ctx) {
    throw new Error('useMemoryDeck must be used within a MemoryDeckProvider');
  }
  return ctx;
}
