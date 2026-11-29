/**
 * Sprint 81 — planCompletion: the pure conserve-once-earned completion stamp
 * behind @reading_plan_progress.completedAt.
 */

import {
  carryCompletedDays,
  withCompletionStamp,
  type CarryDay,
  type CompletablePlanProgress,
} from '../src/lib/reading/planCompletion';

const NOW = '2026-06-12T18:00:00.000Z';
const LATER = '2026-07-01T09:00:00.000Z';

const make = (
  over: Partial<CompletablePlanProgress>,
): CompletablePlanProgress => ({
  completedDays: [],
  startedAt: '2026-06-01',
  ...over,
});

describe('withCompletionStamp', () => {
  it('stamps the entry the moment completedDays covers the whole plan', () => {
    const entry = make({completedDays: [1, 2, 3]});
    expect(withCompletionStamp(entry, 3, NOW).completedAt).toBe(NOW);
  });

  it('does not stamp while days are missing', () => {
    const entry = make({completedDays: [1, 3]});
    expect(withCompletionStamp(entry, 3, NOW).completedAt).toBeUndefined();
  });

  it('conserves the FIRST stamp: re-completing never moves it', () => {
    const completed = make({completedDays: [1, 2, 3], completedAt: NOW});
    expect(withCompletionStamp(completed, 3, LATER).completedAt).toBe(NOW);
  });

  it('un-toggling a day keeps the stamp on the entry it returns unchanged', () => {
    // The context passes the post-toggle entry through; an earned stamp on a
    // now-incomplete plan must survive (historical milestone).
    const unToggled = make({completedDays: [1, 2], completedAt: NOW});
    const result = withCompletionStamp(unToggled, 3, LATER);
    expect(result.completedAt).toBe(NOW);
    expect(result).toBe(unToggled); // untouched, not re-created
  });

  it('counts DISTINCT days (defensive against duplicates)', () => {
    const entry = make({completedDays: [1, 1, 2]});
    expect(withCompletionStamp(entry, 3, NOW).completedAt).toBeUndefined();
  });

  it('never stamps a malformed duration', () => {
    const entry = make({completedDays: [1, 2, 3]});
    expect(withCompletionStamp(entry, 0, NOW).completedAt).toBeUndefined();
    expect(withCompletionStamp(entry, NaN, NOW).completedAt).toBeUndefined();
  });

  it('returns the same reference when nothing changes', () => {
    const entry = make({completedDays: [1]});
    expect(withCompletionStamp(entry, 3, NOW)).toBe(entry);
  });
});

// R9-653 — the completed days travel by chapter onto a new layout.
describe('carryCompletedDays', () => {
  const day = (n: number, ...chapters: number[]): CarryDay => ({
    day: n,
    readings: chapters.map(chapter => ({book: 'Juan', chapter})),
  });
  const OLD = [day(1, 1, 2), day(2, 3, 4), day(3, 5, 6)];

  it('identical days keep their numbers (a rename)', () => {
    expect(carryCompletedDays(OLD, [1, 3], OLD)).toEqual({
      completedDays: [1, 3],
      droppedReadings: 0,
    });
  });

  it('a finer layout keeps every marked chapter', () => {
    const fine = [1, 2, 3, 4, 5, 6].map(c => day(c, c));
    expect(carryCompletedDays(OLD, [1, 2], fine)).toEqual({
      completedDays: [1, 2, 3, 4],
      droppedReadings: 0,
    });
  });

  it('a coarser layout never marks an unmarked chapter, and counts what it drops', () => {
    const coarse = [day(1, 1, 2, 3), day(2, 4, 5, 6)];
    expect(carryCompletedDays(OLD, [1], coarse)).toEqual({
      completedDays: [],
      droppedReadings: 2,
    });
    expect(carryCompletedDays(OLD, [1, 2], coarse)).toEqual({
      completedDays: [1],
      droppedReadings: 1,
    });
  });

  it('a removed passage drops its marked chapters', () => {
    expect(carryCompletedDays(OLD, [1, 2], [day(1, 3, 4)])).toEqual({
      completedDays: [1],
      droppedReadings: 2,
    });
  });

  it('a chapter listed twice needs two marks', () => {
    const twice = [day(1, 1), day(2, 1)];
    expect(carryCompletedDays([day(1, 1), day(2, 2)], [1], twice)).toEqual({
      completedDays: [1],
      droppedReadings: 0,
    });
  });

  // Revisor P, 6-2 — the same chapter on two days, only day 2 marked: a
  // rename (the same days) moved the mark to day 1, without a word.
  it('a rename keeps the mark on the day that has it, with a chapter on two days', () => {
    const dup = [day(1, 1), day(2, 1), day(3, 2)];
    expect(carryCompletedDays(dup, [2], dup)).toEqual({
      completedDays: [2],
      droppedReadings: 0,
    });
    expect(carryCompletedDays(dup, [2, 3], dup)).toEqual({
      completedDays: [2, 3],
      droppedReadings: 0,
    });
  });

  it('a rebuild still carries by chapter after the days that stayed', () => {
    // Day 2 stays as it was; day 1's chapter moves to a new day 3.
    const from = [day(1, 1), day(2, 1), day(3, 2)];
    const to = [day(1, 3), day(2, 1), day(3, 1)];
    expect(carryCompletedDays(from, [1, 2], to)).toEqual({
      completedDays: [2, 3],
      droppedReadings: 0,
    });
  });

  it('keeping a day that stayed never unmarks more than the plain order', () => {
    // Old [1], [2] both marked; new [1, 2], [2]: keeping day 2 first would
    // leave chapter 1 alone (one reading unmarked); day 1 carries both.
    expect(
      carryCompletedDays(
        [day(1, 1), day(2, 2)],
        [1, 2],
        [day(1, 1, 2), day(2, 2)],
      ),
    ).toEqual({completedDays: [1], droppedReadings: 0});
  });

  it('every curated plan, laid out the same, keeps each marked day', () => {
    const {READING_PLANS} = require('../src/constants/reading-plans');
    for (const p of READING_PLANS as {id: string; days: CarryDay[]}[]) {
      for (const d of p.days) {
        expect([p.id, carryCompletedDays(p.days, [d.day], p.days)]).toEqual([
          p.id,
          {completedDays: [d.day], droppedReadings: 0},
        ]);
      }
    }
  });
});
