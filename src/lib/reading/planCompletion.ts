/**
 * 🏁 planCompletion — PURE completion stamp for reading plans (Sprint 81).
 *
 * `@reading_plan_progress` recorded `startedAt` but never WHEN a plan was
 * finished, so the timeline had to omit plan completions honestly. From this
 * sprint on, the moment `completedDays` covers the whole plan the entry gains
 * a `completedAt` ISO stamp.
 *
 * CONSERVE-ONCE-EARNED: the first completion is a historical milestone (same
 * semantics as streak records). Un-toggling a day later does NOT clear the
 * stamp, and re-completing does NOT move it. Plans finished before this
 * sprint carry no stamp and stay honestly omitted from the timeline.
 *
 * Pure and storage-free (mirrors [[planPace]]) so the transition logic is
 * unit-testable in isolation. `carryCompletedDays` (R9-653) is its sibling:
 * which completed days survive when the same chapters are laid out anew.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

export interface CompletablePlanProgress {
  completedDays: number[];
  startedAt: string;
  /** ISO stamp of the FIRST time the plan reached full completion. */
  completedAt?: string;
}

/**
 * Returns the entry with `completedAt` stamped when it just reached full
 * completion, the SAME entry otherwise. Distinct-day count (defensive against
 * duplicates) must reach `planDuration`; a non-positive duration never
 * stamps (malformed plan). An existing stamp always wins.
 */
export function withCompletionStamp<T extends CompletablePlanProgress>(
  entry: T,
  planDuration: number,
  nowIso: string,
): T {
  if (entry.completedAt) return entry;
  if (!Number.isFinite(planDuration) || planDuration <= 0) return entry;
  const distinct = new Set(entry.completedDays).size;
  if (distinct < planDuration) return entry;
  return {...entry, completedAt: nowIso};
}

/** A plan day as far as carrying progress goes: its number and readings. */
export interface CarryDay {
  day: number;
  readings: readonly {book: string; chapter: number; verses?: string}[];
}

/**
 * R9-653 — carries the completed days of a plan onto the same chapters laid
 * out over OTHER days (an edited custom plan, a curated plan read over
 * another duration). Carried by day number, day 3 became other chapters and
 * showed as read chapters the reader never marked. Here a new day counts as
 * done only if every one of its readings sat in a completed old day (each
 * marked reading serves once: a chapter listed twice needs two marks). Never
 * marks a reading that was not marked; what does not fill a whole new day
 * is counted in `droppedReadings`, so the caller can say so BEFORE saving.
 */
export function carryCompletedDays(
  fromDays: readonly CarryDay[],
  completedDays: readonly number[],
  toDays: readonly CarryDay[],
): {completedDays: number[]; droppedReadings: number} {
  const key = (r: CarryDay['readings'][number]) =>
    `${r.book}:${r.chapter}:${r.verses ?? ''}`;
  const done = new Set(completedDays);
  const marked = new Map<string, number>();
  // The same readings, in any order: a day's identity for the first pass.
  const signature = (d: CarryDay) => d.readings.map(key).sort().join('|');
  const doneSignature = new Map<number, string>();
  let total = 0;
  for (const day of fromDays) {
    if (!done.has(day.day)) continue;
    doneSignature.set(day.day, signature(day));
    for (const r of day.readings) {
      marked.set(key(r), (marked.get(key(r)) ?? 0) + 1);
      total++;
    }
  }
  const lay = (keepSameDays: boolean) => {
    const left = new Map(marked);
    const carried: number[] = [];
    let used = 0;
    const take = (day: CarryDay): boolean => {
      const need = new Map<string, number>();
      for (const r of day.readings)
        need.set(key(r), (need.get(key(r)) ?? 0) + 1);
      const fits = [...need].every(([k, n]) => (left.get(k) ?? 0) >= n);
      if (!fits) return false;
      for (const [k, n] of need) left.set(k, (left.get(k) ?? 0) - n);
      used += day.readings.length;
      carried.push(day.day);
      return true;
    };
    const pending: CarryDay[] = [];
    for (const day of toDays) {
      if (day.readings.length === 0) continue;
      const same =
        keepSameDays && doneSignature.get(day.day) === signature(day);
      if (!(same && take(day))) pending.push(day);
    }
    for (const day of pending) take(day);
    return {
      completedDays: carried.sort((a, b) => a - b),
      droppedReadings: total - used,
    };
  };
  // A marked day that is still there — same number, same readings — keeps
  // its own marks first. Greedy in order alone, a chapter listed on days 1
  // and 2 with only day 2 marked moved the mark to day 1 on a rename. That
  // first pass wins unless the plain order unmarks fewer readings.
  const kept = lay(true);
  const plain = lay(false);
  return plain.droppedReadings < kept.droppedReadings ? plain : kept;
}
