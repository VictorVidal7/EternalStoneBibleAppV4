/**
 * R9-62 — pruning the celebrated-milestone list must not forget the streak
 * milestones.
 *
 * `addCelebratedMilestones` cut the list to its newest 60 entries. One
 * `goal:YYYY-MM-DD` key is appended per day the goal is met, AFTER the
 * `streak:*` keys, so the cut always dropped the streak keys first: a user
 * who met the goal every day got «3 days!» again on a 59-day streak, and
 * then every ~55 days (session 22: 15 repeats in 200 days).
 *
 * The real store over the AsyncStorage mock, driven the way `useMemoryGoal`
 * drives it: `pendingMilestone` picks what to celebrate from the stored
 * keys, and dismissing it stores `milestoneKeysToMark`.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  addCelebratedMilestones,
  getCelebratedMilestones,
} from '../src/lib/memory/goalStore';
import {
  computeGoalProgress,
  milestoneKeysToMark,
  pendingMilestone,
  STREAK_MILESTONES,
} from '../src/lib/memory/goals';
import type {HistorySummary} from '../src/lib/memory/history';

function summaryAt(streak: number): HistorySummary {
  return {
    totalReviews: streak * 10,
    reviewsToday: 10,
    reviewsLast7: 70,
    reviewsLast30: 300,
    activeDays: streak,
    currentStreak: streak,
    longestStreak: streak,
    overallRetention: null,
    reviewsWithInterval: 0,
  };
}

/** Day `n` (1-based) of a user who meets the goal every day from day 1:
 *  celebrate and dismiss until nothing is pending, as the screen does.
 *  Returns the keys celebrated that day. */
async function liveDay(n: number): Promise<string[]> {
  const now = new Date(2026, 0, n, 21, 0, 0);
  const summary = summaryAt(n);
  const goal = computeGoalProgress(summary, 10);
  const shown: string[] = [];
  for (let guard = 0; guard < 20; guard++) {
    const celebrated = await getCelebratedMilestones();
    const milestone = pendingMilestone(summary, goal, now, celebrated);
    if (!milestone) break;
    shown.push(milestone.key);
    await addCelebratedMilestones(milestoneKeysToMark(milestone, summary));
  }
  return shown;
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-62 — the celebrated-milestone prune', () => {
  it('200 days in a row: every streak milestone is celebrated once, never again', async () => {
    const streakCelebrations: Array<{day: number; key: string}> = [];
    for (let n = 1; n <= 200; n++) {
      for (const key of await liveDay(n)) {
        if (key.startsWith('streak:')) streakCelebrations.push({day: n, key});
      }
    }
    expect(streakCelebrations).toEqual(
      STREAK_MILESTONES.filter(m => m <= 200).map(m => ({
        day: m,
        key: `streak:${m}`,
      })),
    );
  });

  it('on day 156 the stored list still has every streak milestone reached', async () => {
    for (let n = 1; n <= 156; n++) await liveDay(n);
    const stored = await getCelebratedMilestones();
    expect(stored.filter(k => k.startsWith('streak:'))).toEqual(
      [3, 7, 14, 30, 60, 100].map(m => `streak:${m}`),
    );
  });

  it('the cap counts the per-day goal keys alone: the newest 60 of them', async () => {
    for (let n = 1; n <= 200; n++) await liveDay(n);
    const goalKeys = (await getCelebratedMilestones()).filter(k =>
      k.startsWith('goal:'),
    );
    expect(goalKeys).toHaveLength(60);
    // Day 200 is 2026-07-19; the 60 newest start on day 141, 2026-05-21.
    expect(goalKeys[0]).toBe('goal:2026-05-21');
    expect(goalKeys[59]).toBe('goal:2026-07-19');
  });

  it('control: the list stays bounded and the oldest goal days are dropped', async () => {
    for (let n = 1; n <= 200; n++) await liveDay(n);
    const stored = await getCelebratedMilestones();
    expect(stored.length).toBeLessThanOrEqual(60 + STREAK_MILESTONES.length);
    expect(stored).not.toContain('goal:2026-01-01');
    expect(stored).toContain('goal:2026-07-19');
  });

  it('control: a goal key is celebrated once per day', async () => {
    expect(await liveDay(1)).toEqual(['goal:2026-01-01']);
    expect(await liveDay(1)).toEqual([]);
  });
});
