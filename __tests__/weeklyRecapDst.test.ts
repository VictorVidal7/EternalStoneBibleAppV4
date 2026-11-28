/**
 * R9-63 — the 7-day window across a daylight-saving change.
 *
 * `buildWeeklyRecap` and `summarizeListening` walked the window in fixed
 * 24-hour blocks (`now - i * 86_400_000`) and keyed each block by its LOCAL
 * date. The day the clocks go back is 25 hours long and the day they go
 * forward is 23, so near midnight two blocks fell on one date and another
 * date was skipped: the day strip repeated a day, its verses were counted
 * twice, and the oldest day of the week was lost.
 *
 * The zone is the point of the test, and neither the dev machine
 * (`America/Mexico_City`) nor CI (UTC) has a clock change. Jest hands each
 * test file a COPY of `process.env`, so `process.env.TZ = …` in here does
 * nothing; the real `process` is reached through `vm.runInThisContext`, and
 * assigning its `TZ` re-reads the zone for the whole worker. `afterAll` puts
 * the original zone back BY NAME (deleting `TZ` does not reset it on
 * Windows) and fails the file if it did not come back — a worker left in
 * Madrid would move every later test file.
 */
import {runInThisContext} from 'vm';
import {buildWeeklyRecap} from '../src/features/reading-insights/weeklyRecap';
import {compareWeeks} from '../src/features/reading-insights/weekComparison';
import {
  summarizeListening,
  EMPTY_LISTENING_STATS,
  type ListeningStats,
} from '../src/features/audio/lib/listeningStats';

const realProcess = runInThisContext('process') as NodeJS.Process;
const originalZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const originalTz = realProcess.env.TZ;
const originalOffsets = [
  new Date(2026, 0, 15, 12).getTimezoneOffset(),
  new Date(2026, 6, 15, 12).getTimezoneOffset(),
];

beforeAll(() => {
  realProcess.env.TZ = 'Europe/Madrid';
});

afterAll(() => {
  realProcess.env.TZ = originalTz ?? originalZone;
  if (originalTz === undefined) delete realProcess.env.TZ;
  const back = [
    new Date(2026, 0, 15, 12).getTimezoneOffset(),
    new Date(2026, 6, 15, 12).getTimezoneOffset(),
  ];
  if (back[0] !== originalOffsets[0] || back[1] !== originalOffsets[1]) {
    throw new Error(
      `the worker's time zone was not restored (${originalZone}): ` +
        JSON.stringify({originalOffsets, back}),
    );
  }
});

const day = (n: number, month = '10') =>
  `2026-${month}-${String(n).padStart(2, '0')}`;

// 2026-10-25 is the 25-hour day in Madrid (03:00 CEST → 02:00 CET).
// 23:30 that night, +01:00.
const AFTER_FALL_BACK = Date.UTC(2026, 9, 25, 22, 30);
// 2026-03-29 is the 23-hour day (02:00 CET → 03:00 CEST). 00:30 the next
// morning, +02:00.
const AFTER_SPRING_FORWARD = Date.UTC(2026, 2, 29, 22, 30);

const base = {
  listening: EMPTY_LISTENING_STATS,
  readingStreak: 0,
  listeningStreak: 0,
};

describe('R9-63 — the weekly window across a clock change (Europe/Madrid)', () => {
  it('the zone is really Madrid in here (the test is not vacuous)', () => {
    expect(new Date(2026, 9, 24, 12).getTimezoneOffset()).toBe(-120);
    expect(new Date(2026, 9, 26, 12).getTimezoneOffset()).toBe(-60);
    expect(new Date(AFTER_FALL_BACK).getHours()).toBe(23);
    expect(new Date(AFTER_FALL_BACK).getDate()).toBe(25);
    expect(new Date(AFTER_SPRING_FORWARD).getHours()).toBe(0);
    expect(new Date(AFTER_SPRING_FORWARD).getDate()).toBe(30);
  });

  it('23:30 on the 25-hour day: seven different days, none counted twice, the oldest kept', () => {
    const recap = buildWeeklyRecap({
      ...base,
      now: AFTER_FALL_BACK,
      readingLog: [
        {date: day(19), versesRead: 40, timeSpent: 400},
        {date: day(25), versesRead: 10, timeSpent: 100},
      ],
    });
    // In 24-hour blocks: 20, 21, 22, 23, 24, 25, 25 — the 19th gone, 20
    // verses instead of 50.
    expect(recap.days.map(d => d.date)).toEqual(
      [19, 20, 21, 22, 23, 24, 25].map(n => day(n)),
    );
    expect(recap.versesRead).toBe(50);
    expect(recap.readingSeconds).toBe(500);
    expect(recap.daysActive).toBe(2);
    expect(recap.days.filter(d => d.read).map(d => d.date)).toEqual([
      day(19),
      day(25),
    ]);
  });

  it('00:30 after the 23-hour day: the short day is in the window and the eighth day is not', () => {
    const recap = buildWeeklyRecap({
      ...base,
      now: AFTER_SPRING_FORWARD,
      readingLog: [
        {date: day(23, '03'), versesRead: 99, timeSpent: 990}, // 8th day back
        {date: day(29, '03'), versesRead: 7, timeSpent: 70}, // the short day
      ],
    });
    // In 24-hour blocks: 23, 24, 25, 26, 27, 28, 30 — the 29th skipped.
    expect(recap.days.map(d => d.date)).toEqual(
      [24, 25, 26, 27, 28, 29, 30].map(n => day(n, '03')),
    );
    expect(recap.versesRead).toBe(7);
    expect(recap.daysActive).toBe(1);
  });

  it('the week-over-week delta inherits the right current week', () => {
    const cmp = compareWeeks({
      listening: EMPTY_LISTENING_STATS,
      now: AFTER_FALL_BACK,
      readingLog: [
        {date: day(18), versesRead: 7, timeSpent: 70}, // previous week
        {date: day(19), versesRead: 40, timeSpent: 400},
        {date: day(25), versesRead: 10, timeSpent: 100},
      ],
    });
    expect(cmp.versesRead).toEqual({
      current: 50,
      previous: 7,
      delta: 43,
      trend: 'up',
    });
    expect(cmp.daysActive.current).toBe(2);
  });

  it('the listening week keeps its oldest day at 23:30 on the 25-hour day', () => {
    const stats: ListeningStats = {
      days: {
        [day(18)]: {ms: 1_000_000, verses: 9}, // outside
        [day(19)]: {ms: 60_000, verses: 4},
        [day(25)]: {ms: 30_000, verses: 2},
      },
    };
    // The Set never counted the 25th twice, but it held six dates: the
    // 19th's minute was missing from the week.
    expect(summarizeListening(stats, AFTER_FALL_BACK).weekMs).toBe(90_000);
  });

  it('the listening week has the short day, and not an eighth, at 00:30 after it', () => {
    const stats: ListeningStats = {
      days: {
        [day(23, '03')]: {ms: 1_000_000, verses: 9}, // 8th day back
        [day(29, '03')]: {ms: 60_000, verses: 4},
        [day(30, '03')]: {ms: 30_000, verses: 2},
      },
    };
    const summary = summarizeListening(stats, AFTER_SPRING_FORWARD);
    expect(summary.weekMs).toBe(90_000);
    expect(summary.todayMs).toBe(30_000);
  });
});
