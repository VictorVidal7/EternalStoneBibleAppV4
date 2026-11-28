/**
 * 🕯️ DEVOTION LOG — pure model for the daily "Momento con Dios" habit
 * (Sprint 84).
 *
 * Every time the reader completes the four-movement lectio ("Momento con
 * Dios") — whether they arrived via the guided devotion or opened it directly
 * — the day is stamped here. From that per-day record we derive a streak (the
 * constancy of the walk), exactly mirroring the feelings log: a tiny device-
 * local store + a React-/storage-free model the screens compose.
 *
 * The streak math is NOT re-implemented: it REUSES {@link computeStreaks} (the
 * canonical reading-streak engine), so "current/longest" mean the same thing
 * here as everywhere else in the app (a run ending today, or yesterday while
 * today is still open). Day keys are the SAME local-calendar `YYYY-MM-DD` the
 * feelings log uses, so the two habits line up by construction.
 *
 * NOT synced — a private record of time spent with God, like the feelings log.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {computeStreaks} from '@lib/achievements/streak';
import {feelingsDateKey} from './feelingsLog';

/** A run of consecutive devotion days: its length and its last day. */
export interface DevotionRecord {
  length: number;
  /** Local-day key (`YYYY-MM-DD`) of the run's last day. */
  endDate: string;
}

export interface DevotionLog {
  /** Local-day key (`YYYY-MM-DD`) → devotions completed that day (≥ 1). */
  days: Record<string, number>;
  /**
   * R9-522 — the longest run EVER (the first to reach that length), kept in
   * the same blob so the retention prune below cannot take it: «Tu línea de
   * tiempo» shows it as the record after its days are gone. Absent in blobs
   * written before it existed; the next devotion fills it.
   */
  best?: DevotionRecord;
}

/**
 * A bit over a year of history — enough for an honest longest-streak and a
 * "this year" tally, still tiny on disk. (A run longer than this would be
 * truncated, which is a problem no real reader will ever have.)
 */
export const DEVOTION_RETENTION_DAYS = 400;

/** Local-day key for a timestamp — shared with the feelings log. */
export function devotionDateKey(now: number): string {
  return feelingsDateKey(now);
}

export function emptyDevotionLog(): DevotionLog {
  return {days: {}};
}

/** Defensively parse a raw storage blob (malformed anything → empty log). */
export function parseDevotionLog(raw: string | null): DevotionLog {
  if (!raw) return emptyDevotionLog();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return emptyDevotionLog();
    }
    const days = (parsed as {days?: unknown}).days;
    if (typeof days !== 'object' || days === null) return emptyDevotionLog();
    const clean: Record<string, number> = {};
    for (const [key, value] of Object.entries(days)) {
      if (
        /^\d{4}-\d{2}-\d{2}$/.test(key) &&
        typeof value === 'number' &&
        Number.isFinite(value) &&
        value > 0
      ) {
        clean[key] = Math.floor(value);
      }
    }
    const best = parseRecord((parsed as {best?: unknown}).best);
    return best ? {days: clean, best} : {days: clean};
  } catch {
    return emptyDevotionLog();
  }
}

function parseRecord(raw: unknown): DevotionRecord | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const {length, endDate} = raw as {length?: unknown; endDate?: unknown};
  if (
    typeof length !== 'number' ||
    !Number.isInteger(length) ||
    length < 1 ||
    typeof endDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
  ) {
    return undefined;
  }
  return {length, endDate};
}

/** Whole day number of a `YYYY-MM-DD` key (calendar arithmetic only). */
function dayNumber(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/**
 * R9-522 — the longest run in `keys`, or `prior` when no run beats it (a tie
 * keeps the earlier one: a record is only beaten by a longer run). A run that
 * reaches `prior.endDate` is the same run `prior` measured, maybe with its
 * first days already pruned: it counts from `prior`, not from the days left.
 */
function bestRun(
  keys: string[],
  prior: DevotionRecord | undefined,
): DevotionRecord | undefined {
  let best = prior;
  const priorEnd = prior ? dayNumber(prior.endDate) : null;
  const sorted = [...keys].sort();
  let i = 0;
  while (i < sorted.length) {
    const start = dayNumber(sorted[i]);
    let end = start;
    let j = i + 1;
    while (j < sorted.length && dayNumber(sorted[j]) === end + 1) {
      end += 1;
      j += 1;
    }
    let length = end - start + 1;
    if (prior && priorEnd !== null && start <= priorEnd && priorEnd <= end) {
      length = Math.max(length, prior.length + (end - priorEnd));
    }
    if (!best || length > best.length) {
      best = {length, endDate: sorted[j - 1]};
    }
    i = j;
  }
  return best;
}

export function serializeDevotionLog(log: DevotionLog): string {
  return JSON.stringify(log);
}

/**
 * Stamp today's devotion (increments the day's count) and prune anything that
 * fell out of the retention window relative to `now`. Pure — returns a new log.
 * Recording twice in a day is harmless: the streak counts DISTINCT days.
 */
export function recordDevotion(log: DevotionLog, now: number): DevotionLog {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - (DEVOTION_RETENTION_DAYS - 1));
  const cutoffKey = devotionDateKey(cutoff.getTime());
  const todayKey = devotionDateKey(now);
  const all = {...log.days, [todayKey]: (log.days[todayKey] ?? 0) + 1};
  // R9-522 — measured BEFORE the prune, so the record outlives its days.
  const best = bestRun(Object.keys(all), log.best);
  const days: Record<string, number> = {};
  for (const [key, value] of Object.entries(all)) {
    if (key >= cutoffKey) days[key] = value;
  }
  return best ? {days, best} : {days};
}

/** The constancy of the walk — current/longest streak + lifetime-in-window. */
export interface DevotionStreakSummary {
  /** Consecutive days ending today (or yesterday while today is still open). */
  current: number;
  /** Longest run of consecutive days within the retained window. */
  longest: number;
  /** Distinct days a devotion was completed (within retention). */
  totalDays: number;
  /** Whether today already carries a completed devotion. */
  todayDone: boolean;
}

/**
 * Derive the devotion streak from the log. Composes {@link computeStreaks}
 * (same semantics as the reading streak) over the log's day keys; `totalDays`
 * and `todayDone` are read straight off the record. Pure.
 */
export function devotionStreak(
  log: DevotionLog,
  now: number,
): DevotionStreakSummary {
  const todayKey = devotionDateKey(now);
  const keys = Object.keys(log.days);
  const {currentStreak, longestStreak} = computeStreaks(keys, todayKey);
  return {
    current: currentStreak,
    longest: longestStreak,
    totalDays: keys.length,
    todayDone: (log.days[todayKey] ?? 0) > 0,
  };
}
