/**
 * R9-754 — `@custom_plans` travels in the backup (`LOCAL_BACKUP_KEYS`, S163)
 * and nothing checked its shape: a file with `[null]`, or with a plan
 * without `days`, was imported without a word (`failedSections: []`), and
 * then `getCustomPlanById` threw `Cannot read properties of null (reading
 * 'id')` and Home `plan.days…` on every launch. The same class as R9-742.
 *
 * Two pieces, each seen red without the other:
 * 1. `CustomPlansProvider` keeps, of a stored list, only the plans a screen
 *    can show (the shape `customPlanFromBundle` has always written); the
 *    good ones stay, cold and after a restore, and a save keeps them.
 * 2. `importBackup` does not write a `@custom_plans` that is not a list of
 *    such plans (`LOCAL_VALUE_SHAPE`): the section fails
 *    (`local:@custom_plans`, one rule with R9-410, R9-411 and R9-742) and
 *    the device keeps its own plans.
 *
 * A plan's id is never `__proto__` or `constructor` (the class of R9-470,
 * from the revisor of R9-742): the progress map is keyed by it.
 *
 * Lo REAL: buildBackup / importBackup, CustomPlansProvider, the custom plan
 * registry (`getReadingPlanById`) and the restore signal, over the
 * AsyncStorage mock. Lo sustituido: the DB (empty tables) and the
 * achievement service. The consumer copies Home's reads of a custom plan
 * (`app/(tabs)/index.tsx`, «Mis planes»); the real screens are in
 * `customPlansUnusableHome.test.tsx` and
 * `customPlansUnusablePlanScreen.test.tsx`.
 */
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
      execAsync: jest.fn().mockResolvedValue(undefined),
      runAsync: jest.fn().mockResolvedValue(undefined),
      getAllAsync: jest.fn().mockResolvedValue([]),
    }),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
    getFavorites: jest.fn().mockResolvedValue([]),
    getNotes: jest.fn().mockResolvedValue([]),
    getReadingProgress: jest.fn().mockResolvedValue(null),
  };
  return {__esModule: true, default: instance, bibleDB: instance};
});

import {Text} from 'react-native';
import {act, cleanup, render, screen} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {buildBackup, importBackup} from '../src/services/BackupService';
import {
  CustomPlansProvider,
  useCustomPlans,
  type CustomPlansContextValue,
} from '../src/context/CustomPlansContext';
import {customPlanFromBundle} from '../src/lib/reading/customPlans';
import {makeCustomPlanBundle} from '../src/lib/together';
import {getReadingPlanById} from '../src/constants/reading-plans';
import {
  __resetBackupRestoredListenersForTests,
  emitBackupRestored,
} from '../src/lib/backup/restoreSignal';

const KEY = '@custom_plans';
const OWN_PLAN = customPlanFromBundle(
  makeCustomPlanBundle('Romanos corto', [[[45, 1]], [[45, 2]]]),
)!;
const OTHER_PLAN = customPlanFromBundle(
  makeCustomPlanBundle('Salmos breves', [
    [
      [19, 1],
      [19, 2],
    ],
    [[19, 3]],
  ]),
)!;
const OWN = JSON.stringify([OWN_PLAN]);

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
};

let ctx: CustomPlansContextValue | null = null;
/** Home's reads of each custom plan, and the plan screen's lookup. */
function HomeLike() {
  ctx = useCustomPlans();
  const {customPlans, getCustomPlanById} = ctx;
  const lookedUp = getCustomPlanById(OTHER_PLAN.id)?.name ?? '-';
  return (
    <Text testID="plans">
      {customPlans
        .map(
          p =>
            `${p.name}:${p.duration.toString()}:${p.days.reduce(
              (sum, d) => sum + d.readings.length,
              0,
            )}:${p.days.find(d => d.day === 1)?.readings.length}`,
        )
        .join('|')}
      /{lookedUp}
    </Text>
  );
}

async function mount() {
  render(
    <CustomPlansProvider>
      <HomeLike />
    </CustomPlansProvider>,
  );
  await act(settle);
}
const shown = () =>
  ([] as unknown[]).concat(screen.getByTestId('plans').props.children).join('');

const OWN_SHOWN = 'Romanos corto:2:2:1/-';
const OTHER_SHOWN = 'Salmos breves:2:3:2';

const {days: _days, ...NO_DAYS} = OTHER_PLAN;
const {description: _description, ...NO_DESCRIPTION} = OTHER_PLAN;
const {duration: _duration, ...NO_DURATION} = OTHER_PLAN;

// Plans the app wrote before today, which must keep: the first version of
// `customPlanFromBundle` (7d1ed303) baked a Spanish description, and the
// rule does not ask for what no screen reads (icon, color, custom) nor
// refuse a field it does not know.
const {icon: _icon, color: _color, custom: _custom, ...BARE} = OTHER_PLAN;
const LEGACY: Record<string, unknown> = {
  'a baked description (7d1ed303)': {
    ...OTHER_PLAN,
    description: '2 días · 3 capítulos',
  },
  'no icon, color nor custom': BARE,
  'an unknown extra field': {...OTHER_PLAN, extra: {a: 1}},
};
/** Entries a screen cannot show, each next to a good plan. */
const BAD_ENTRIES: Record<string, unknown> = {
  null: null,
  number: 42,
  'a plan without days': NO_DAYS,
  'a plan without description': NO_DESCRIPTION,
  'a plan without duration': NO_DURATION,
  'a name that is not text': {...OTHER_PLAN, name: {es: 'x'}},
  'an id that is not text': {...OTHER_PLAN, id: 7},
  'a day without readings': {...OTHER_PLAN, days: [{day: 1}]},
  'a null day': {...OTHER_PLAN, days: [null]},
  // Every day and every reading must be usable, not just one (revisor of
  // R9-754, S198: with `some` instead of `every` these slipped through).
  'a good day next to a null day': {
    ...OTHER_PLAN,
    days: [OTHER_PLAN.days[0], null],
  },
  'a null reading': {...OTHER_PLAN, days: [{day: 1, readings: [null]}]},
  'a good reading next to a null reading': {
    ...OTHER_PLAN,
    days: [{day: 1, readings: [OTHER_PLAN.days[0].readings[0], null]}],
  },
  'a __proto__ id': {...OTHER_PLAN, id: '__proto__'},
  'a constructor id': {...OTHER_PLAN, id: 'constructor'},
  'a day number that is text': {
    ...OTHER_PLAN,
    days: [{day: '1', readings: [{book: 'Salmos', chapter: 1}]}],
  },
  'a book that is not text': {
    ...OTHER_PLAN,
    days: [{day: 1, readings: [{book: 19, chapter: 1}]}],
  },
  'a chapter that is an object': {
    ...OTHER_PLAN,
    days: [{day: 1, readings: [{book: 'Salmos', chapter: {n: 1}}]}],
  },
};

beforeEach(async () => {
  ctx = null;
  await AsyncStorage.clear();
  __resetBackupRestoredListenersForTests();
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  } as unknown as AchievementService);
});
afterEach(() => cleanup());
afterAll(() => setAchievementServiceInstance(null));

describe('R9-754 — the provider keeps only the plans a screen can show', () => {
  it.each(Object.entries(BAD_ENTRIES))(
    '%s is dropped and the good plan stays, cold and after a restore',
    async (_label, bad) => {
      const raw = JSON.stringify([bad, OWN_PLAN]);
      // Cold start over the mixed list.
      await AsyncStorage.setItem(KEY, raw);
      await mount();
      expect(shown()).toBe(OWN_SHOWN);
      expect(getReadingPlanById(OWN_PLAN.id)?.name).toBe('Romanos corto');
      expect(getReadingPlanById(OTHER_PLAN.id)).toBeUndefined();
      cleanup();

      // Live: the other plan mounted, then the mixed list and the signal.
      await AsyncStorage.setItem(KEY, JSON.stringify([OTHER_PLAN]));
      await mount();
      expect(shown()).toBe(`${OTHER_SHOWN}/Salmos breves`);
      await AsyncStorage.setItem(KEY, raw);
      await act(async () => {
        emitBackupRestored();
        await settle();
      });
      expect(shown()).toBe(OWN_SHOWN);
    },
  );

  it('a save after a mixed list keeps the good plan, and writes only plans', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([null, OWN_PLAN, NO_DAYS]));
    await mount();
    await act(async () => {
      await ctx!.saveCustomPlan(OTHER_PLAN);
    });
    expect(shown()).toBe(`${OTHER_SHOWN}|Romanos corto:2:2:1/Salmos breves`);
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!)).toEqual([
      OTHER_PLAN,
      OWN_PLAN,
    ]);
  });

  it('CONTROL: a list of good plans reads as stored, in its order', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([OTHER_PLAN, OWN_PLAN]));
    await mount();
    expect(shown()).toBe(`${OTHER_SHOWN}|Romanos corto:2:2:1/Salmos breves`);
    expect(ctx!.loaded).toBe(true);
  });
});

describe('R9-754 — the import leaves an unusable list out', () => {
  async function fileWith(raw: string) {
    const {payload} = await buildBackup();
    const file = JSON.parse(JSON.stringify(payload));
    file.local = {...(file.local ?? {}), [KEY]: raw};
    return file;
  }

  const UNUSABLE: Record<string, string> = {
    '[null]': '[null]',
    'a list with a plan without days': JSON.stringify([OTHER_PLAN, NO_DAYS]),
    'a list with a __proto__ id': JSON.stringify([
      OTHER_PLAN,
      {...OWN_PLAN, id: '__proto__'},
    ]),
    'a list with a constructor id': JSON.stringify([
      {...OTHER_PLAN, id: 'constructor'},
    ]),
    null: 'null',
    number: '42',
    object: '{"a":1}',
    text: '"custom-x"',
    'not JSON': '[{custom',
  };

  it.each(Object.entries(UNUSABLE))(
    '%s fails its section and keeps the device own plans, on disk and on a cold start',
    async (_label, raw) => {
      const file = await fileWith(raw);
      await AsyncStorage.setItem(KEY, OWN);
      let result: Awaited<ReturnType<typeof importBackup>> | undefined;
      await act(async () => {
        result = await importBackup(file);
      });
      expect(await AsyncStorage.getItem(KEY)).toBe(OWN);
      // One rule with R9-410, R9-411 and R9-742: the section fails.
      expect(result!.failedSections).toEqual([`local:${KEY}`]);
      expect(result!.restoredSections).not.toContain(`local:${KEY}`);
      await mount();
      expect(shown()).toBe(OWN_SHOWN);
    },
  );

  it('a list that is not text in the file fails its section too', async () => {
    const {payload} = await buildBackup();
    const file = JSON.parse(JSON.stringify(payload));
    file.local = {...(file.local ?? {}), [KEY]: [null]};
    await AsyncStorage.setItem(KEY, OWN);
    let result: Awaited<ReturnType<typeof importBackup>> | undefined;
    await act(async () => {
      result = await importBackup(file);
    });
    expect(await AsyncStorage.getItem(KEY)).toBe(OWN);
    expect(result!.failedSections).toEqual([`local:${KEY}`]);
  });

  it('CONTROL: a valid list from another device is written', async () => {
    const theirs = JSON.stringify([OTHER_PLAN]);
    const file = await fileWith(theirs);
    await AsyncStorage.setItem(KEY, OWN);
    let result: Awaited<ReturnType<typeof importBackup>> | undefined;
    await act(async () => {
      result = await importBackup(file);
    });
    expect(await AsyncStorage.getItem(KEY)).toBe(theirs);
    expect(result!.failedSections).toEqual([]);
    expect(result!.restoredSections).toContain(`local:${KEY}`);
    await mount();
    expect(shown()).toBe(`${OTHER_SHOWN}/Salmos breves`);
  });

  it('CONTROL: an empty list is written (the source had deleted all)', async () => {
    const file = await fileWith('[]');
    await AsyncStorage.setItem(KEY, OWN);
    await act(async () => {
      await importBackup(file);
    });
    expect(await AsyncStorage.getItem(KEY)).toBe('[]');
  });

  it('CONTROL: a round trip carries the plans the app wrote', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([OTHER_PLAN, OWN_PLAN]));
    const {payload} = await buildBackup();
    const file = JSON.parse(JSON.stringify(payload));
    await AsyncStorage.clear();
    await act(async () => {
      await importBackup(file);
    });
    expect(JSON.parse((await AsyncStorage.getItem(KEY))!)).toEqual([
      OTHER_PLAN,
      OWN_PLAN,
    ]);
  });
});

describe('R9-754 — CONTROL: plans an older app wrote are kept', () => {
  it.each(Object.entries(LEGACY))(
    '%s: read, and written by the import',
    async (_label, legacy) => {
      const raw = JSON.stringify([legacy, OWN_PLAN]);
      await AsyncStorage.setItem(KEY, raw);
      await mount();
      expect(shown()).toBe(`${OTHER_SHOWN}|Romanos corto:2:2:1/Salmos breves`);
      cleanup();

      const {payload} = await buildBackup();
      const file = JSON.parse(JSON.stringify(payload));
      await AsyncStorage.setItem(KEY, '[]');
      let result: Awaited<ReturnType<typeof importBackup>> | undefined;
      await act(async () => {
        result = await importBackup(file);
      });
      expect(result!.failedSections).toEqual([]);
      expect(await AsyncStorage.getItem(KEY)).toBe(raw);
    },
  );
});
