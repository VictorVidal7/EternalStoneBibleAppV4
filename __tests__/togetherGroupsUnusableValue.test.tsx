/**
 * R9-742 — a backup file whose `local['@together_groups']` is `'null'` was
 * imported without a word (`failedSections: []`), and `TogetherProvider`
 * then set its map to `null`: every `getMembership` (Home's plan cards,
 * `plan/[id]`) threw `TypeError: Cannot read properties of null`, on every
 * launch. The same class as R9-411.
 *
 * Two pieces, each seen red without the other:
 * 1. `TogetherProvider` reads only a plain object as the map, and of it only
 *    the entries a screen can show (`startDate` text, `name` text or absent);
 *    anything else reads as empty, live (restore signal) and cold.
 * 2. `importBackup` does not write a `@together_groups` that is not such a
 *    map (`LOCAL_VALUE_SHAPE`): the section fails (`local:@together_groups`,
 *    one rule with R9-410 and R9-411) and the device keeps its own groups.
 *
 * Revisor H1 (the class of R9-470): a `"__proto__"` key passed both, and
 * `map["__proto__"] = entry` swapped the map's prototype, so every plan
 * inherited its bad entry and Home threw again. Neither takes such a key.
 *
 * Lo REAL: buildBackup / importBackup, TogetherProvider and the restore
 * signal, over the AsyncStorage mock. Lo sustituido: the DB (empty tables)
 * and the achievement service. The consumer copies Home's two reads
 * (`app/(tabs)/index.tsx`, `inGroup` and `groupLabel` inside a `Text`).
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
import {TogetherProvider, useTogether} from '../src/context/TogetherContext';
import {
  __resetBackupRestoredListenersForTests,
  emitBackupRestored,
} from '../src/lib/backup/restoreSignal';

const KEY = '@together_groups';
const OWN = JSON.stringify({
  'nt-30': {name: 'Familia', startDate: '2026-06-22', joinedAt: 'x'},
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
};

/** Home's two reads of a plan card, for two plans. */
function HomeLike() {
  const {getMembership} = useTogether();
  return (
    <>
      {['nt-30', 'proverbs'].map(id => (
        <Text key={id} testID={id}>
          {String(getMembership(id) !== null)}:{getMembership(id)?.name}
        </Text>
      ))}
    </>
  );
}

async function mount() {
  render(
    <TogetherProvider>
      <HomeLike />
    </TogetherProvider>,
  );
  await act(settle);
}

const shown = () => [
  screen.getByTestId('nt-30').props.children.join(''),
  screen.getByTestId('proverbs').props.children.join(''),
];

const UNUSABLE: Record<string, string> = {
  null: 'null',
  number: '42',
  array: '[{"startDate":"2026-06-22"}]',
  text: '"nt-30"',
  'not JSON': '{nt-30',
};

// The revisor's file: a `__proto__` key whose entry passes as a membership
// and carries a bad `nt-30` (a `name` object) for every plan to inherit.
const PROTO =
  '{"__proto__":{"startDate":"2026-06-22","nt-30":{"name":{"a":1},"startDate":"2026-06-22"}}}';
const LABEL = `local:${KEY}`;

beforeEach(async () => {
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

describe('R9-742 — the provider reads only a membership map', () => {
  it.each(Object.entries(UNUSABLE))(
    'a %s on disk reads as no groups, cold and after a restore',
    async (_label, raw) => {
      // Cold start over the bad value.
      await AsyncStorage.setItem(KEY, raw);
      await mount();
      expect(shown()).toEqual(['false:', 'false:']);
      cleanup();

      // Live: a good map mounted, then the bad value and the signal.
      await AsyncStorage.setItem(KEY, OWN);
      await mount();
      expect(shown()).toEqual(['true:Familia', 'false:']);
      await AsyncStorage.setItem(KEY, raw);
      await act(async () => {
        emitBackupRestored();
        await settle();
      });
      expect(shown()).toEqual(['false:', 'false:']);
    },
  );

  it('drops only the entries a screen cannot show', async () => {
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({
        'nt-30': {name: {a: 1}, startDate: '2026-06-22'},
        proverbs: {name: 'Grupo', startDate: '2026-06-22', joinedAt: 'x'},
      }),
    );
    await mount();
    expect(shown()).toEqual(['false:', 'true:Grupo']);
  });

  it('a __proto__ key is not read: Home shows no group, and does not throw', async () => {
    await AsyncStorage.setItem(KEY, PROTO);
    await mount();
    expect(shown()).toEqual(['false:', 'false:']);
  });

  it('CONTROL: a membership without a name is kept', async () => {
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({'nt-30': {startDate: '2026-06-22', joinedAt: 'x'}}),
    );
    await mount();
    expect(shown()).toEqual(['true:', 'false:']);
  });
});

describe('R9-742 — the import leaves an unusable map out', () => {
  async function fileWith(raw: string) {
    const {payload} = await buildBackup();
    const file = JSON.parse(JSON.stringify(payload));
    file.local = {...(file.local ?? {}), [KEY]: raw};
    return file;
  }

  it.each(Object.entries(UNUSABLE))(
    'a %s fails its section and keeps the device own groups, on disk and on a cold start',
    async (_label, raw) => {
      const file = await fileWith(raw);
      await AsyncStorage.setItem(KEY, OWN);
      let result: Awaited<ReturnType<typeof importBackup>> | undefined;
      await act(async () => {
        result = await importBackup(file);
      });
      expect(await AsyncStorage.getItem(KEY)).toBe(OWN);
      expect(result!.failedSections).toEqual([LABEL]);
      await mount();
      expect(shown()).toEqual(['true:Familia', 'false:']);
    },
  );

  it.each([
    ['a __proto__ key', PROTO],
    ['a constructor key', '{"constructor":{"startDate":"2026-06-22"}}'],
  ])(
    '%s fails its section; Home keeps the device own groups',
    async (_l, raw) => {
      const file = await fileWith(raw);
      await AsyncStorage.setItem(KEY, OWN);
      let result: Awaited<ReturnType<typeof importBackup>> | undefined;
      await act(async () => {
        result = await importBackup(file);
      });
      expect(await AsyncStorage.getItem(KEY)).toBe(OWN);
      expect(result!.failedSections).toEqual([LABEL]);
      await mount();
      expect(shown()).toEqual(['true:Familia', 'false:']);
    },
  );

  it('a map with one entry of another shape fails whole', async () => {
    const file = await fileWith(
      JSON.stringify({
        proverbs: {name: 'Grupo', startDate: '2026-07-01', joinedAt: 'y'},
        'nt-30': {name: {a: 1}, startDate: '2026-07-01'},
      }),
    );
    await AsyncStorage.setItem(KEY, OWN);
    let result: Awaited<ReturnType<typeof importBackup>> | undefined;
    await act(async () => {
      result = await importBackup(file);
    });
    expect(await AsyncStorage.getItem(KEY)).toBe(OWN);
    // Revisor H2: one rule with R9-410 and R9-411, the section fails.
    expect(result!.failedSections).toEqual([LABEL]);
    expect(result!.restoredSections).not.toContain(LABEL);
  });

  it('CONTROL: a valid map is written', async () => {
    const theirs = JSON.stringify({
      proverbs: {startDate: '2026-07-01', joinedAt: 'y'},
    });
    const file = await fileWith(theirs);
    await AsyncStorage.setItem(KEY, OWN);
    let result: Awaited<ReturnType<typeof importBackup>> | undefined;
    await act(async () => {
      result = await importBackup(file);
    });
    expect(await AsyncStorage.getItem(KEY)).toBe(theirs);
    expect(result!.failedSections).toEqual([]);
    expect(result!.restoredSections).toContain(LABEL);
    await mount();
    expect(shown()).toEqual(['false:', 'true:']);
  });
});
