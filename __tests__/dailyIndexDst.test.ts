/**
 * R9-172 (merged into R9-63) — the verse, the Bible fact and the prophecy
 * «of the day» changed at 01:00 (or 23:00) under daylight saving, not at
 * midnight. The three day-of-year functions subtracted `new Date(year, 0,
 * 0)` (winter time) from the date in milliseconds: from the spring-forward
 * day on, 00:00–00:59 still counted as the day before. Seen on the Home
 * card, the widget, the daily notification and the «Hoy · …» subtitles of
 * explore-all.
 *
 * The zone is the point of the test, and neither the dev machine
 * (`America/Mexico_City`) nor CI (UTC) has a clock change. The pattern of
 * `weeklyRecapDst.test.ts` (R9-63): jest hands each test file a COPY of
 * `process.env`, so the real `process` is reached through
 * `vm.runInThisContext`; assigning its `TZ` re-reads the zone for the whole
 * worker. `afterAll` puts the original zone back BY NAME and fails the file
 * if it did not come back. A precondition asserts the zone took effect, so
 * the test cannot pass by running in a zone without DST.
 */
import {runInThisContext} from 'vm';
import {getDailyVerseRef} from '../src/constants/daily-verses';
import {getDailyFactIndex} from '../src/features/study/bibleFacts';
import {getDailyProphecyIndex} from '../src/features/study/messianicProphecies';

const realProcess = runInThisContext('process') as NodeJS.Process;
const originalZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const originalTz = realProcess.env.TZ;
const offsets = () => [
  new Date(2026, 0, 15, 12).getTimezoneOffset(),
  new Date(2026, 6, 15, 12).getTimezoneOffset(),
];
const originalOffsets = offsets();

beforeAll(() => {
  realProcess.env.TZ = 'Europe/Madrid';
});

afterAll(() => {
  realProcess.env.TZ = originalTz ?? originalZone;
  if (originalTz === undefined) delete realProcess.env.TZ;
  const back = offsets();
  if (back[0] !== originalOffsets[0] || back[1] !== originalOffsets[1]) {
    throw new Error(
      `the worker's time zone was not restored (${originalZone}): ` +
        JSON.stringify({originalOffsets, back}),
    );
  }
});

const daily = (at: Date) => {
  const r = getDailyVerseRef(at);
  return {
    verse: `${r.book}:${r.chapter}:${r.verse}`,
    fact: getDailyFactIndex(at),
    prophecy: getDailyProphecyIndex(at),
  };
};

describe('R9-172 — what is «of the day» changes at local midnight, with DST too', () => {
  it('PRECONDITION: the worker runs in Madrid (CET in winter, CEST in summer)', () => {
    expect(offsets()).toEqual([-60, -120]);
  });

  it('00:30 on a summer day is that day, not the day before (15 July 2026)', () => {
    const midday = daily(new Date(2026, 6, 15, 12, 0));
    expect(daily(new Date(2026, 6, 15, 0, 30))).toEqual(midday);
    expect(daily(new Date(2026, 6, 15, 23, 30))).toEqual(midday);
    // It did change at midnight: the evening before is another day.
    expect(daily(new Date(2026, 6, 14, 23, 30)).prophecy).not.toBe(
      midday.prophecy,
    );
  });

  it('every day of 2026 and of 2028 (leap) gives one answer from 00:30 to 23:30', () => {
    const wrong: string[] = [];
    for (const year of [2026, 2028]) {
      for (let d = new Date(year, 0, 1); d.getFullYear() === year;) {
        const [y, m, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
        const midday = JSON.stringify(daily(new Date(y, m, day, 12, 0)));
        for (const [h, min] of [
          [0, 30],
          [23, 30],
        ]) {
          if (JSON.stringify(daily(new Date(y, m, day, h, min))) !== midday) {
            wrong.push(`${y}-${m + 1}-${day} ${h}:${min}`);
          }
        }
        d = new Date(y, m, day + 1);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('CONTROL: 1 January is day 1 of the rotation (the base did not move)', () => {
    expect(daily(new Date(2026, 0, 1, 0, 30))).toEqual({
      verse: '1:1:1',
      fact: 0,
      prophecy: 0,
    });
  });
});
