/**
 * Reading Plan Progress
 *
 * Persists, per reading plan, which days the user has marked as completed.
 * Backed by AsyncStorage and shared across the app so the home cards and the
 * plan detail screen always agree.
 *
 * It also tracks which Bible chapters the user has actually read, so a plan
 * day can be **auto-completed** the moment every chapter it lists has been
 * opened — no manual check-off required.
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '../lib/utils/logger';
import {
  subscribeBackupRestored,
  subscribeBackupRestoring,
} from '../lib/backup/restoreSignal';
import {READING_PLANS} from '../constants/reading-plans';
import {getBookByName} from '../constants/bible';
import {getRegisteredCustomPlans} from '../lib/reading/customPlans';
import {
  carryCompletedDays,
  withCompletionStamp,
  type CarryDay,
} from '../lib/reading/planCompletion';
import {effectivePlanDays} from '../lib/reading/planReflow';

/** Curated + user-created plans, so progress treats custom plans alike (S108). */
function allPlans() {
  return [...READING_PLANS, ...getRegisteredCustomPlans()];
}

const STORAGE_KEY = '@reading_plan_progress';
const READ_CHAPTERS_KEY = '@reading_plan_read_chapters';

export interface PlanProgress {
  completedDays: number[];
  startedAt: string;
  /**
   * ISO stamp of the FIRST time the plan reached full completion (Sprint 81).
   * Conserve-once-earned: never cleared by un-toggling, never moved by
   * re-completing. Plans finished before this sprint have no stamp.
   */
  completedAt?: string;
  /**
   * The reader's chosen total-day count for a reflowable curated plan, when
   * different from its curated default (`planReflow.effectivePlanDays`
   * re-spreads the same chapters across it). Only ever set before the first
   * day is marked — see `setPlanDuration`.
   */
  customDuration?: number;
}

type ProgressMap = Record<string, PlanProgress>;
/** Set of read chapters, keyed by `${bookId}:${chapter}`. */
type ReadChaptersMap = Record<string, true>;

/** A plan day that just became complete because of the latest chapter read. */
export interface AutoCompletedDay {
  planId: string;
  day: number;
}

interface ReadingPlanProgressContextType {
  getCompletedDays: (planId: string) => number[];
  isDayComplete: (planId: string, day: number) => boolean;
  toggleDay: (planId: string, day: number) => Promise<void>;
  /**
   * Seeds (or re-aligns) a plan's `startedAt` to an explicit ISO timestamp.
   * Used when JOINING a shared "together" plan so everyone's "Day N" lines up
   * on the agreed calendar date (Sprint 107). Existing `completedDays` and the
   * once-earned `completedAt` stamp are preserved.
   */
  setPlanStart: (planId: string, startedAtISO: string) => Promise<void>;
  /**
   * Move a plan's progress to a NEW id (Sprint 110). Editing a custom plan
   * rebuilds it under a fresh content-derived id, so its completedDays /
   * startedAt / completedAt are carried over to `toId` and `fromId` is
   * dropped. Days past `toDuration` (the edited plan's length) are dropped
   * (R9-55); a `toId` that already has progress is merged with it, not
   * overwritten nor discarded (R9-64) — only while that plan is in the list:
   * what a deleted plan left is not inherited (R9-146). No-op when the ids
   * match or `fromId` has no progress — so a rename keeps your streak.
   * R9-653 — with `toDays` (the edited plan's days) and the source plan in
   * the list, the days travel by CHAPTER (`carryCompletedDays`): a new day is
   * done only if every chapter of it sat in a completed old day. Without
   * them, by day number as before.
   * With `keepSource` the `fromId` entry stays (R9-146, 6-1): an edit copies
   * the progress, writes the plan list, and only then drops the old entry
   * (`clearPlanProgress`), so dying between the writes loses no day.
   */
  migratePlanProgress: (
    fromId: string,
    toId: string,
    toDuration: number,
    toDays?: readonly CarryDay[],
    opts?: {keepSource?: boolean},
  ) => Promise<void>;
  /**
   * Records that a chapter was read and auto-completes any plan day whose
   * chapters are now all read. Returns the days that just became complete so
   * the caller can surface feedback (e.g. a toast).
   */
  markChapterRead: (
    book: string | number,
    chapter: number,
  ) => Promise<AutoCompletedDay[]>;
  /** Whether a chapter has been read (powers per-chapter ticks, Sprint 79). */
  isChapterRead: (book: string | number, chapter: number) => boolean;
  /** ISO timestamp of the plan's first interaction; null = never started. */
  getStartedAt: (planId: string) => string | null;
  /** ISO timestamp of the plan's FIRST full completion; null = none yet. */
  getCompletedAt: (planId: string) => string | null;
  /** The reader's chosen duration for this plan; null = using the curated default. */
  getPlanDuration: (planId: string) => number | null;
  /**
   * Set the reader's chosen duration for a reflowable curated plan. A no-op
   * once any day has been marked complete — reflowing would re-shuffle which
   * chapters land on which day number, orphaning already-ticked progress.
   */
  setPlanDuration: (planId: string, totalDays: number) => Promise<void>;
  /**
   * R9-652 — the reader chose to read a plan that already has marked days
   * over another duration (joining a group that reads it so): sets
   * `customDuration` AND carries the marked days onto the new layout by
   * chapter (`carryCompletedDays`), in one write. The caller tells the reader
   * first what gets unmarked. `setPlanDuration` keeps its guard: the picker
   * relies on it.
   */
  changePlanDuration: (planId: string, totalDays: number) => Promise<void>;
  /**
   * R9-146 — drops a plan's progress entry (its days, start, stamp and
   * chosen duration). Deleting a custom plan deletes its progress: kept, it
   * came back — finished — when the same plan was created or imported again.
   * The global read-chapter flags stay: they are the reader's history, shared
   * with every plan (R9-54), not this plan's progress.
   */
  clearPlanProgress: (planId: string) => Promise<void>;
  /**
   * Restarts a plan — finished, or in progress (the screen confirms either
   * way) — so it can be walked through again: clears
   * `completedDays` and re-stamps `startedAt` to now, but preserves the
   * once-earned `completedAt` (conserve-once-earned, same as `withCompletionStamp`)
   * and any chosen `customDuration`. Also clears the global read-chapter flags
   * for exactly this plan's chapters — otherwise the very next chapter read
   * anywhere in the app would re-trigger auto-complete and instantly finish
   * the "restarted" plan again, since those chapters were already marked read
   * from the first run. Other plans that happen to share a chapter just lose
   * that chapter's auto-tick, not any of their own completed days.
   */
  restartPlan: (planId: string) => Promise<void>;
  /**
   * How many of an UNSTARTED plan's days are already fully covered by
   * ordinary Bible reading (Sprint 111 fix) — powers the "you're already 15
   * of 21 days in, start officially?" invitation. Returns 0 for a plan that's
   * already started (its real completedDays is the honest number instead).
   */
  getSilentDayCount: (planId: string) => number;
  /**
   * Officially starts a plan the reader has been silently covering via
   * ordinary Bible reading: stamps `startedAt` to now AND immediately credits
   * every day already fully read, so accepting the invitation doesn't drop
   * the reader back to 0 (Sprint 111 fix).
   */
  startPlanFromSilentProgress: (planId: string) => Promise<void>;
}

const ReadingPlanProgressContext = createContext<
  ReadingPlanProgressContextType | undefined
>(undefined);

/** A stored map, or `{}` when it doesn't parse or isn't a plain object. */
function parseMap<T>(raw: string): T {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    logger.warn('Could not parse reading plan progress', {
      component: 'ReadingPlanProgress',
    });
  }
  return {} as T;
}

/**
 * R9-411 — the entries of a stored map that ARE progress: a plain object
 * whose `completedDays` is an array, as every writer here has always written
 * it. An entry with `completedDays: "1,2"` (a hand-edited or foreign backup)
 * was handed out as it came: `planPace` threw on it in Home, and the writers
 * here on the rest (`42`, a missing list, an entry that is not an object).
 * Such an entry is not read; the first write drops it from the disk too.
 * No stricter than that: what the list holds is not looked at (`planPace`
 * and `migratePlanProgress` skip a day that is not a whole number).
 */
function progressEntries(map: ProgressMap): ProgressMap {
  return Object.fromEntries(
    Object.entries(map).filter(([, entry]: [string, unknown]) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return false;
      }
      return Array.isArray((entry as {completedDays?: unknown}).completedDays);
    }),
  );
}

/**
 * R9-284 — what was done to one plan's entry while a backup restores, to lay
 * over the entry the reload reads (the restored one). Laid as a whole, the
 * entry edited in the window took the restored days of that plan with it:
 * the backup's [1..10] plus day 11 marked meanwhile ended as [1, 11].
 * `before` is the entry in memory before the window (the first edit's) and
 * `entry` the edited one now. If the reload reads no entry for the plan, or
 * one equal to the disk's from before the window (nothing was restored for
 * it: the backup lacks the map, brought one that is not a map, or its
 * `multiSet` failed), `entry` stands whole, a removal too (`editedStands`).
 * Otherwise:
 *  - `days`: the window's marks, net (`entry`'s days against `before`'s), are
 *    laid over the restored entry: a day marked is added, one unmarked
 *    leaves it, one marked and unmarked again (or the reverse) leaves the
 *    restored entry as it came; and the start the first mark gave a plan
 *    that had none, for a restored entry that has none either. Over a
 *    restored entry whose duration spreads the plan over other days (other
 *    chapters per day number) no mark is laid; no duration, the curated one
 *    set explicitly, or any on a plan that does not reflow give the same
 *    days.
 *  - `restoredWins`: anything else (the plan dropped, restarted, re-started
 *    or read over another duration): the restored entry stands as it came.
 *    The read chapters a `restartPlan` in the window removed stay as the
 *    reload read them: the backup's if it brought that map, else the
 *    device's own (the restart lost, so did its removals).
 */
type HeldPlan =
  | {
      kind: 'days';
      entry: PlanProgress;
      before: PlanProgress | undefined;
    }
  | {
      kind: 'restoredWins';
      entry: PlanProgress | null;
      before: PlanProgress | undefined;
    };

/** Records in `held` what took a plan's entry from `before` to `after`. */
function holdPlanEdit(
  held: Map<string, HeldPlan>,
  id: string,
  before: PlanProgress | undefined,
  after: PlanProgress | undefined,
) {
  const rec = held.get(id);
  // The entry from before the window: the first edit's, kept for good.
  const first = rec ? rec.before : before;
  if (
    rec?.kind === 'restoredWins' ||
    !after ||
    before?.customDuration !== after.customDuration ||
    (before?.startedAt && before.startedAt !== after.startedAt)
  ) {
    held.set(id, {kind: 'restoredWins', entry: after ?? null, before: first});
    return;
  }
  held.set(id, {kind: 'days', entry: after, before: first});
}

/** Whether two entries hold the same progress (both absent: true). */
function sameEntry(a: PlanProgress | undefined, b: PlanProgress | undefined) {
  if (!a || !b) return a === b;
  return (
    a.startedAt === b.startedAt &&
    a.completedAt === b.completedAt &&
    a.customDuration === b.customDuration &&
    a.completedDays.length === b.completedDays.length &&
    a.completedDays.every((day, i) => day === b.completedDays[i])
  );
}

/**
 * Whether the entry edited in the window stands over what the reload read:
 * when it read none (a plan the backup lacks), or the very entry the disk
 * held before the window (`disk`: the backup did not write the map, wrote
 * one that is not a map, or its `multiSet` failed): nothing was restored for
 * that plan.
 */
function editedStands(
  restored: PlanProgress | undefined,
  disk: PlanProgress | undefined,
) {
  return !restored || sameEntry(restored, disk);
}

/**
 * The entry for a plan once `rec` is laid over `restored` (undefined: none);
 * `disk` is the plan's entry on the disk before the window.
 */
function layHeldPlan(
  id: string,
  restored: PlanProgress | undefined,
  rec: HeldPlan,
  disk: PlanProgress | undefined,
): PlanProgress | undefined {
  if (!restored || editedStands(restored, disk)) return rec.entry ?? undefined;
  if (rec.kind === 'restoredWins') return restored;
  const plan = allPlans().find(p => p.id === id);
  // The days were marked over the edited entry's days: over other ones (a
  // duration that spreads the chapters otherwise) their numbers are other
  // chapters, and laid there they filled days never read (and a false
  // `completedAt`). No duration, the curated one set explicitly, and any on a
  // plan that does not reflow give the same days (a plan not in the list: the
  // raw durations).
  const dayCount = (d: number | undefined) =>
    plan ? effectivePlanDays(plan, d).length : d;
  if (dayCount(restored.customDuration) !== dayCount(rec.entry.customDuration))
    return restored;
  // Net: a day marked and unmarked again in the window was not touched.
  const was = new Set(rec.before?.completedDays ?? []);
  const now = new Set(rec.entry.completedDays);
  const days = new Set(restored.completedDays);
  for (const day of now) if (!was.has(day)) days.add(day);
  for (const day of was) if (!now.has(day)) days.delete(day);
  // In `days`, `entry` changes `before`'s start only where it had none.
  const firstStart = rec.before?.startedAt ? '' : rec.entry.startedAt;
  const merged: PlanProgress = {
    ...restored,
    completedDays: [...days].sort((a, b) => a - b),
    startedAt: restored.startedAt || firstStart || '',
  };
  const duration = plan
    ? effectivePlanDays(plan, merged.customDuration).length
    : 0;
  return withCompletionStamp(merged, duration, new Date().toISOString());
}

/** Canonical read-chapter key. Returns null if the book can't be resolved. */
function chapterKey(book: string | number, chapter: number): string | null {
  const bookId =
    typeof book === 'number' ? book : (getBookByName(book)?.id ?? null);
  return bookId == null ? null : `${bookId}:${chapter}`;
}

export function ReadingPlanProgressProvider({children}: {children: ReactNode}) {
  const [progress, setProgress] = useState<ProgressMap>({});
  const [readChapters, setReadChapters] = useState<ReadChaptersMap>({});

  // Refs mirror the latest state so `markChapterRead` can stay referentially
  // stable (it's called from a timer in the reader and must not retrigger it).
  const progressRef = useRef(progress);
  const readChaptersRef = useRef(readChapters);
  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);
  useEffect(() => {
    readChaptersRef.current = readChapters;
  }, [readChapters]);

  // R9-414 — every writer persists a WHOLE map, so after a read that
  // REJECTED the in-memory `{}` must not reach the disk: the next writer
  // re-reads first (`ensureRead`, one re-read shared by every writer) and
  // builds on what it read. If the re-read fails too, it writes from memory
  // as before (the way out of R9-212: a read can fail forever), and the disk
  // stays unread: the next writer tries again.
  const unreadRef = useRef(false);
  const rereadRef = useRef<Promise<void> | null>(null);
  // R9-284 — the plans map as last read from the disk or written to it
  // (null: never read). Memory is not the disk: after a write that failed,
  // the reload read the disk's older entry, other than memory's, took it for
  // a restored one, and undid a removal made in the window.
  const diskProgressRef = useRef<ProgressMap | null>(null);
  // R9-284 — from the moment a backup is about to write until its reload
  // reads the disk, neither map is written (as the memory deck does,
  // R9-278): a write could run after the backup's `multiSet` and its reload
  // read the map from before over what was restored, or (the Mesa has the
  // turn) run before it and be erased. What changes meanwhile is kept per
  // plan (`HeldPlan`: whole where nothing was restored for the plan, else
  // only its day marks over the restored entry) and per chapter (null:
  // removed; a restart's removals only with its plan's edited entry), and
  // laid over what the reload reads.
  const heldRef = useRef<{
    progress: Map<string, HeldPlan>;
    read: Map<string, true | null>;
    /** Per plan restarted, all its chapters (`restartPlan` clears them). */
    restarts: Map<string, Set<string>>;
  } | null>(null);

  const hydrateFromStorage = useCallback(async (): Promise<boolean> => {
    let rawProgress: string | null;
    let rawRead: string | null;
    try {
      [rawProgress, rawRead] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEY),
        AsyncStorage.getItem(READ_CHAPTERS_KEY),
      ]);
    } catch {
      unreadRef.current = true;
      logger.warn('Could not load reading plan progress', {
        component: 'ReadingPlanProgress',
      });
      return false;
    }
    // The disk answered: a map that doesn't parse is already lost, and
    // re-reading it would not bring it back.
    unreadRef.current = false;
    diskProgressRef.current = {};
    // R9-411 — only a plain object is a map: a `null` (a hand-edited or
    // foreign backup) made every reader of the map throw, Home first, on
    // every launch. What doesn't parse, or isn't a map, reads as empty; and
    // of a map, only the entries that are progress (`progressEntries`).
    if (rawProgress) {
      const parsed = progressEntries(parseMap<ProgressMap>(rawProgress));
      setProgress(parsed);
      progressRef.current = parsed;
      diskProgressRef.current = parsed;
    }
    if (rawRead) {
      const parsed = parseMap<ReadChaptersMap>(rawRead);
      setReadChapters(parsed);
      readChaptersRef.current = parsed;
    }
    return true;
  }, []);

  const ensureRead = useCallback(
    () =>
      (rereadRef.current ??= hydrateFromStorage()
        .then(() => undefined)
        .finally(() => {
          rereadRef.current = null;
        })),
    [hydrateFromStorage],
  );

  useEffect(() => {
    void hydrateFromStorage();
  }, [hydrateFromStorage]);

  // R9-28 — every writer here persists the WHOLE map derived from the
  // in-memory copy, so after an import the first `markChapterRead` would
  // write the pre-import map straight back over the restored one.
  const persist = useCallback(async (next: ProgressMap) => {
    const prev = progressRef.current;
    setProgress(next);
    progressRef.current = next;
    const held = heldRef.current?.progress;
    if (held) {
      for (const id of new Set([...Object.keys(prev), ...Object.keys(next)])) {
        if (prev[id] !== next[id]) holdPlanEdit(held, id, prev[id], next[id]);
      }
      return;
    }
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      diskProgressRef.current = next;
    } catch (err) {
      logger.error('Could not save reading plan progress', err as Error, {
        component: 'ReadingPlanProgress',
      });
    }
  }, []);

  const persistRead = useCallback((next: ReadChaptersMap) => {
    const prev = readChaptersRef.current;
    readChaptersRef.current = next;
    setReadChapters(next);
    const held = heldRef.current?.read;
    if (held) {
      for (const k of new Set([...Object.keys(prev), ...Object.keys(next)])) {
        if (!prev[k] !== !next[k]) held.set(k, next[k] ? true : null);
      }
      return;
    }
    AsyncStorage.setItem(READ_CHAPTERS_KEY, JSON.stringify(next)).catch(err =>
      logger.error('Could not save read chapters', err as Error, {
        component: 'ReadingPlanProgress',
      }),
    );
  }, []);

  useEffect(
    () =>
      subscribeBackupRestored(() => {
        // Nothing is written in the window: what the disk held before it,
        // also a write asked before it that ended in it (null: never read;
        // then the entry in memory at the plan's first edit stands for it).
        const disk = diskProgressRef.current;
        void hydrateFromStorage().then(read => {
          const held = heldRef.current;
          heldRef.current = null;
          // A reload that failed leaves the disk unread (R9-414): the next
          // writer re-reads it, and what changed meanwhile is lost. If that
          // re-read fails too, the writer writes from memory (R9-212): the
          // maps from before the backup, with what changed, over what was
          // restored.
          if (!read || !held) return;
          const kept = new Set<string>();
          if (held.progress.size > 0) {
            const next = {...progressRef.current};
            for (const [id, rec] of held.progress) {
              const before = disk ? disk[id] : rec.before;
              if (editedStands(next[id], before)) kept.add(id);
              const entry = layHeldPlan(id, next[id], rec, before);
              if (entry) next[id] = entry;
              else delete next[id];
            }
            void persist(next);
          }
          if (held.read.size > 0) {
            // A restart's removals stand with its edited entry only: where
            // the restored entry stands, its chapters stay as the reload
            // read them (the backup's map, or the device's if the backup
            // brought none).
            // A chapter read again since is `true` here: laid whoever wins.
            const vetoed = new Set<string>();
            for (const keys of held.restarts.values()) {
              for (const k of keys) vetoed.add(k);
            }
            for (const [id, keys] of held.restarts) {
              if (kept.has(id)) for (const k of keys) vetoed.delete(k);
            }
            const next = {...readChaptersRef.current};
            for (const [k, v] of held.read) {
              if (v) next[k] = v;
              else if (!vetoed.has(k)) delete next[k];
            }
            persistRead(next);
          }
        });
      }),
    [hydrateFromStorage, persist, persistRead],
  );
  useEffect(
    () =>
      subscribeBackupRestoring(() => {
        heldRef.current ??= {
          progress: new Map(),
          read: new Map(),
          restarts: new Map(),
        };
      }),
    [],
  );

  const getCompletedDays = useCallback(
    (planId: string) => progress[planId]?.completedDays ?? [],
    [progress],
  );

  const isDayComplete = useCallback(
    (planId: string, day: number) =>
      (progress[planId]?.completedDays ?? []).includes(day),
    [progress],
  );

  const toggleDay = useCallback(
    async (planId: string, day: number) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const existing = base[planId];
      // A `setPlanDuration`-only entry has an empty startedAt (the plan's
      // pace clock hasn't started yet) — the first real toggle starts it now.
      const current: PlanProgress =
        existing && existing.startedAt
          ? existing
          : {
              ...existing,
              completedDays: existing?.completedDays ?? [],
              startedAt: new Date().toISOString(),
            };
      const has = current.completedDays.includes(day);
      const completedDays = has
        ? current.completedDays.filter(d => d !== day)
        : [...current.completedDays, day].sort((a, b) => a - b);
      // Stamp completedAt the first time the plan covers all its days
      // (conserve-once-earned — see planCompletion). Use the EFFECTIVE day
      // count (a reflowed custom duration, if one was chosen), not the
      // curated default, or a reflowed plan would never reach 100%.
      const plan = allPlans().find(p => p.id === planId);
      const duration = plan
        ? effectivePlanDays(plan, current.customDuration).length
        : 0;
      await persist({
        ...base,
        [planId]: withCompletionStamp(
          {...current, completedDays},
          duration,
          new Date().toISOString(),
        ),
      });
    },
    [ensureRead, persist],
  );

  const setPlanStart = useCallback(
    async (planId: string, startedAtISO: string) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const current = base[planId];
      const next: PlanProgress = current
        ? {...current, startedAt: startedAtISO}
        : {completedDays: [], startedAt: startedAtISO};
      await persist({...base, [planId]: next});
    },
    [ensureRead, persist],
  );

  const migratePlanProgress = useCallback(
    async (
      fromId: string,
      toId: string,
      toDuration: number,
      toDays?: readonly CarryDay[],
      opts?: {keepSource?: boolean},
    ) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      if (fromId === toId) return;
      const source = base[fromId];
      if (!source) return;
      // R9-146 — a target whose plan is not in the list was deleted (or its
      // delete died halfway): its progress went with it, and an edit landing
      // on its id must not bring it back. Only when the list is known — the
      // plan being edited is in it; otherwise merge, as before.
      const registered = allPlans();
      const sourcePlan = registered.find(p => p.id === fromId);
      const listKnown = sourcePlan !== undefined;
      const targetGone = listKnown && !registered.some(p => p.id === toId);
      const target = targetGone ? undefined : base[toId];
      // R9-653 — by day number, a rebuilt plan's day 3 is other chapters:
      // carried by chapter, only the new days whose every chapter was marked.
      const carried =
        toDays && sourcePlan
          ? carryCompletedDays(
              effectivePlanDays(sourcePlan, source.customDuration),
              source.completedDays,
              toDays,
            ).completedDays
          : source.completedDays;
      // R9-55 — day numbers past the new length no longer exist: carried
      // verbatim they showed «5/2 · 250%». R9-64 — a target that already has
      // progress (an edit landing on the id of another plan in the list with
      // the same content) is MERGED: the source used to be dropped outright.
      const days = new Set([...(target?.completedDays ?? []), ...carried]);
      const completedDays = [...days]
        .filter(d => Number.isInteger(d) && d >= 1 && d <= toDuration)
        .sort((a, b) => a - b);
      const stamps = [target?.completedAt, source.completedAt]
        .filter((x): x is string => !!x)
        .sort();
      const merged: PlanProgress = {
        ...target,
        ...source,
        completedDays,
        // The plan being edited keeps its own start (its pace).
        startedAt: source.startedAt || target?.startedAt || '',
      };
      // Conserve-once-earned: the earliest stamp of either survives, even
      // when it predates the start kept above (R9-622, decided): a custom
      // plan's id is the hash of its name and days, so a target with this id
      // is the same plan, finished before — like restartPlan, which also
      // keeps the stamp under a newer start. Since R9-146 that target is a
      // plan still in the list: a deleted one's stamp went with it.
      if (stamps.length > 0) merged.completedAt = stamps[0];
      else delete merged.completedAt;
      const next = {...base, [toId]: merged};
      if (!opts?.keepSource) delete next[fromId];
      await persist(next);
    },
    [ensureRead, persist],
  );

  const markChapterRead = useCallback(
    async (
      book: string | number,
      chapter: number,
    ): Promise<AutoCompletedDay[]> => {
      const key = chapterKey(book, chapter);
      if (!key) return [];
      if (unreadRef.current) await ensureRead();

      const currentRead = readChaptersRef.current;
      const nextRead: ReadChaptersMap = currentRead[key]
        ? currentRead
        : {...currentRead, [key]: true};

      // Persist the read chapter if it's new.
      if (!currentRead[key]) persistRead(nextRead);

      // Find every plan day not yet completed that contains this chapter and
      // whose chapters are now all read.
      // Uses each plan's EFFECTIVE days (a reflowed custom duration, if one
      // was chosen) so auto-complete checks the day groupings the reader
      // actually sees, not the curated default. Only plans the reader has
      // EXPLICITLY started (a real `startedAt`) are eligible — otherwise
      // ordinary Bible reading silently auto-starts and auto-completes plans
      // the reader never opened, which reads as broken tracking rather than a
      // feature. An unstarted plan's silent overlap surfaces instead as an
      // invitation via `getSilentDayCount` for the screen to show.
      const currentProgress = progressRef.current;
      const newlyCompleted: AutoCompletedDay[] = [];
      for (const plan of allPlans()) {
        if (!currentProgress[plan.id]?.startedAt) continue;
        const completedDays = currentProgress[plan.id]?.completedDays ?? [];
        const planDays = effectivePlanDays(
          plan,
          currentProgress[plan.id]?.customDuration,
        );
        for (const planDay of planDays) {
          if (completedDays.includes(planDay.day)) continue;
          // R9-54 — a reading completes only the days it belongs to. Scanning
          // every day re-completed one the reader had just UN-ticked (its
          // chapters stay read) on the next chapter read anywhere, with a
          // toast. Reading that day's chapter again still completes it.
          const containsRead = planDay.readings.some(
            r => chapterKey(r.book, r.chapter) === key,
          );
          if (!containsRead) continue;
          const allRead = planDay.readings.every(r => {
            const k = chapterKey(r.book, r.chapter);
            return k != null && nextRead[k];
          });
          if (allRead) {
            newlyCompleted.push({planId: plan.id, day: planDay.day});
          }
        }
      }

      if (newlyCompleted.length > 0) {
        const nextProgress: ProgressMap = {...currentProgress};
        for (const {planId, day} of newlyCompleted) {
          const existing = nextProgress[planId];
          // Same empty-startedAt fixup as toggleDay: a setPlanDuration-only
          // entry hasn't started the pace clock yet — the first completed
          // day (even an auto-completed one) starts it now.
          const cur: PlanProgress =
            existing && existing.startedAt
              ? existing
              : {
                  ...existing,
                  completedDays: existing?.completedDays ?? [],
                  startedAt: new Date().toISOString(),
                };
          if (!cur.completedDays.includes(day)) {
            // The auto-complete path can also finish a plan (reading the
            // last listed chapter) — stamp it here too (Sprint 81). Uses the
            // EFFECTIVE day count (a reflowed custom duration, if chosen).
            const plan = allPlans().find(p => p.id === planId);
            const duration = plan
              ? effectivePlanDays(plan, cur.customDuration).length
              : 0;
            nextProgress[planId] = withCompletionStamp(
              {
                ...cur,
                completedDays: [...cur.completedDays, day].sort(
                  (a, b) => a - b,
                ),
              },
              duration,
              new Date().toISOString(),
            );
          }
        }
        await persist(nextProgress);
      }

      return newlyCompleted;
    },
    [ensureRead, persist, persistRead],
  );

  const isChapterRead = useCallback(
    (book: string | number, chapter: number) => {
      const key = chapterKey(book, chapter);
      return key != null && !!readChapters[key];
    },
    [readChapters],
  );

  const getStartedAt = useCallback(
    (planId: string) => progress[planId]?.startedAt ?? null,
    [progress],
  );

  const getSilentDayCount = useCallback(
    (planId: string) => {
      if (progress[planId]?.startedAt) return 0;
      const plan = allPlans().find(p => p.id === planId);
      if (!plan) return 0;
      const days = effectivePlanDays(plan, progress[planId]?.customDuration);
      return days.filter(day =>
        day.readings.every(r => {
          const key = chapterKey(r.book, r.chapter);
          return key != null && !!readChapters[key];
        }),
      ).length;
    },
    [progress, readChapters],
  );

  const getCompletedAt = useCallback(
    (planId: string) => progress[planId]?.completedAt ?? null,
    [progress],
  );

  const getPlanDuration = useCallback(
    (planId: string) => progress[planId]?.customDuration ?? null,
    [progress],
  );

  const setPlanDuration = useCallback(
    async (planId: string, totalDays: number) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const current = base[planId];
      if (current && current.completedDays.length > 0) return;
      const next: PlanProgress = current
        ? {...current, customDuration: totalDays}
        : {
            // No startedAt yet — merely dialing in a duration shouldn't start
            // the plan's pace clock (planPace treats a falsy startedAt as
            // 'notStarted'); that only happens on the first toggleDay/setPlanStart.
            completedDays: [],
            startedAt: '',
            customDuration: totalDays,
          };
      await persist({...base, [planId]: next});
    },
    [ensureRead, persist],
  );

  const changePlanDuration = useCallback(
    async (planId: string, totalDays: number) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const current = base[planId];
      const plan = allPlans().find(p => p.id === planId);
      if (!plan) return;
      if (!current || current.completedDays.length === 0) {
        await setPlanDuration(planId, totalDays);
        return;
      }
      const {completedDays} = carryCompletedDays(
        effectivePlanDays(plan, current.customDuration),
        current.completedDays,
        effectivePlanDays(plan, totalDays),
      );
      await persist({
        ...base,
        [planId]: {...current, completedDays, customDuration: totalDays},
      });
    },
    [ensureRead, persist, setPlanDuration],
  );

  const clearPlanProgress = useCallback(
    async (planId: string) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      if (!(planId in base)) return;
      const next = {...base};
      delete next[planId];
      await persist(next);
    },
    [ensureRead, persist],
  );

  const restartPlan = useCallback(
    async (planId: string) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const plan = allPlans().find(p => p.id === planId);
      const current = base[planId];
      if (!plan || !current) return;

      // Drop the global read-chapter flags for exactly this plan's chapters
      // FIRST — otherwise the very next chapter read anywhere in the app
      // would find them still marked read and instantly auto-complete the
      // "restarted" plan again via markChapterRead's scan over all plans.
      const days = effectivePlanDays(plan, current.customDuration);
      const keysToClear = new Set<string>();
      for (const day of days) {
        for (const r of day.readings) {
          const key = chapterKey(r.book, r.chapter);
          if (key) keysToClear.add(key);
        }
      }
      const nextRead = {...readChaptersRef.current};
      for (const key of keysToClear) delete nextRead[key];
      const held = heldRef.current?.restarts;
      if (held) {
        const keys = held.get(planId) ?? new Set<string>();
        for (const key of keysToClear) keys.add(key);
        held.set(planId, keys);
      }
      persistRead(nextRead);

      const next: PlanProgress = {
        ...current,
        completedDays: [],
        startedAt: new Date().toISOString(),
      };
      await persist({...base, [planId]: next});
    },
    [ensureRead, persist, persistRead],
  );

  const startPlanFromSilentProgress = useCallback(
    async (planId: string) => {
      if (unreadRef.current) await ensureRead();
      const base = progressRef.current;
      const plan = allPlans().find(p => p.id === planId);
      if (!plan) return;
      const current = base[planId];
      const days = effectivePlanDays(plan, current?.customDuration);
      const completedDays = days
        .filter(day =>
          day.readings.every(r => {
            const key = chapterKey(r.book, r.chapter);
            return key != null && !!readChaptersRef.current[key];
          }),
        )
        .map(day => day.day);
      const duration = effectivePlanDays(plan, current?.customDuration).length;
      await persist({
        ...base,
        [planId]: withCompletionStamp(
          {
            ...current,
            completedDays,
            startedAt: new Date().toISOString(),
          },
          duration,
          new Date().toISOString(),
        ),
      });
    },
    [ensureRead, persist],
  );

  return (
    <ReadingPlanProgressContext.Provider
      value={{
        getCompletedDays,
        isDayComplete,
        toggleDay,
        setPlanStart,
        migratePlanProgress,
        markChapterRead,
        isChapterRead,
        getStartedAt,
        getCompletedAt,
        getPlanDuration,
        setPlanDuration,
        changePlanDuration,
        clearPlanProgress,
        restartPlan,
        getSilentDayCount,
        startPlanFromSilentProgress,
      }}>
      {children}
    </ReadingPlanProgressContext.Provider>
  );
}

export function useReadingPlanProgress() {
  const context = useContext(ReadingPlanProgressContext);
  if (!context) {
    throw new Error(
      'useReadingPlanProgress must be used within ReadingPlanProgressProvider',
    );
  }
  return context;
}
