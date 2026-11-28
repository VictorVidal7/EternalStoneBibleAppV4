/**
 * R9-410 — an `@app_color_theme` that is not a color theme.
 *
 * `ThemeProvider` took the stored name with `name in colorThemes`, and `in`
 * walks the prototype: `constructor`, `toString`, `__proto__`,
 * `hasOwnProperty` passed. `colorThemes[name].gradients[timeOfDay]` then threw
 * in the provider's RENDER. It is the second provider from the outside, above
 * the app's ErrorBoundary: in release the app closed on every launch.
 * `importBackup` wrote any string of `user.appTheme.colorTheme` to that key,
 * and since R9-30 the provider re-reads it on the restore signal: it threw at
 * the restore itself.
 *
 * Two guards, one test each (each was seen red with ONLY its piece reverted):
 *  - the reader: `ThemeProvider` real, the bad name already on disk (cold
 *    start, and the re-read on `emitBackupRestored`);
 *  - the writer: `importBackup` real, which must not write it.
 * And the whole path once: a real import into a mounted provider.
 *
 * Lo REAL: ThemeProvider, importBackup, the restore signal, over the
 * AsyncStorage mock. The SQLite side of the import is mocked (not this bug's).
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
    }),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
  };
  return {
    __esModule: true,
    default: instance,
    bibleDB: instance,
    BibleDatabase: jest.fn(),
  };
});

jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});

import {Component, type ReactNode} from 'react';
import {Text} from 'react-native';
import {act, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ThemeProvider,
  colorThemes,
  isColorTheme,
  useTheme,
} from '../src/hooks/useTheme';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import {
  __resetBackupRestoredListenersForTests,
  emitBackupRestored,
} from '../src/lib/backup/restoreSignal';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';

/** Names every object answers `in` to, none of them a theme. */
const INHERITED = [
  'constructor',
  'toString',
  '__proto__',
  'hasOwnProperty',
  'valueOf',
];

/**
 * A boundary OUTSIDE the provider: the app has none there, so whatever lands
 * here is what closes the app in release.
 */
const escaped: {error: Error | null} = {error: null};
class Outside extends Component<{children: ReactNode}, {error: Error | null}> {
  state = {error: null as Error | null};
  static getDerivedStateFromError(error: Error) {
    return {error};
  }
  componentDidCatch(error: Error) {
    escaped.error = error;
  }
  render() {
    return this.state.error ? <Text>OUTSIDE</Text> : this.props.children;
  }
}

function Screen() {
  const {colorTheme, mode, gradient} = useTheme();
  return (
    <Text>
      {`theme=${colorTheme} mode=${mode} gradient=${gradient.colors.join(',')}`}
    </Text>
  );
}

function mount() {
  return render(
    <Outside>
      <ThemeProvider>
        <Screen />
      </ThemeProvider>
    </Outside>,
  );
}

/** What the screen shows for a theme and a mode, whatever the hour is. */
function shown(theme: keyof typeof colorThemes, mode: string): RegExp {
  const gradients = Object.values(colorThemes[theme].gradients).map(g =>
    g.colors.join(','),
  );
  return new RegExp(
    `^theme=${theme} mode=${mode} gradient=(${gradients.join('|')})$`,
  );
}

/** Let the reads that follow the one just awaited land. */
const settle = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 30));
  });

function payloadWithTheme(appTheme: {
  mode: string | null;
  colorTheme: string | null;
}): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: [],
      highlights: [],
      lastReadPosition: null,
      chapterProgressMap: null,
    },
    user: {
      readingPlanProgress: undefined,
      readingPlanReadChapters: undefined,
      searchHistory: undefined,
      readerPreferences: {},
      readerPreferencesFull: null,
      appTheme,
    },
    memory: {memoryDeck: null, reviewEvents: []},
    prep: {notes: null, series: null},
  } as unknown as BackupPayload;
}

let errSpy: jest.SpyInstance;
beforeEach(async () => {
  escaped.error = null;
  await AsyncStorage.clear();
  __resetBackupRestoredListenersForTests();
  setAchievementServiceInstance(null);
  // React logs the render error it hands to the boundary.
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  errSpy.mockRestore();
});

describe('R9-410 — isColorTheme', () => {
  it('is true for every theme of the build, and only for them', () => {
    for (const name of Object.keys(colorThemes)) {
      expect([name, isColorTheme(name)]).toEqual([name, true]);
    }
    for (const name of [...INHERITED, 'noSuchTheme', '', null, undefined, 7]) {
      expect([name, isColorTheme(name)]).toEqual([name, false]);
    }
  });
});

describe.each(INHERITED)(
  'R9-410 — ThemeProvider with «%s» in @app_color_theme',
  name => {
    it('cold start: nothing escapes, and the default theme is shown', async () => {
      // The mode is read by the same effect, just before the color theme:
      // once it shows, the read of the color theme is in or about to land.
      await AsyncStorage.multiSet([
        ['@app_theme_mode', 'dark'],
        ['@app_color_theme', name],
      ]);
      const view = mount();
      await waitFor(() =>
        expect(view.queryByText(/mode=dark|OUTSIDE/)).toBeTruthy(),
      );
      await settle();

      expect(escaped.error).toBeNull();
      expect(view.getByText(shown('midnight', 'dark'))).toBeTruthy();
    });

    it('the re-read after a restore: nothing escapes, and the theme it had stays', async () => {
      await AsyncStorage.multiSet([
        ['@app_theme_mode', 'light'],
        ['@app_color_theme', 'ocean'],
      ]);
      const view = mount();
      await waitFor(() =>
        expect(view.getByText(shown('ocean', 'light'))).toBeTruthy(),
      );

      // What a restore does: write the keys, then announce it.
      await AsyncStorage.multiSet([
        ['@app_theme_mode', 'dark'],
        ['@app_color_theme', name],
      ]);
      await act(async () => {
        emitBackupRestored();
      });
      await waitFor(() =>
        expect(view.queryByText(/mode=dark|OUTSIDE/)).toBeTruthy(),
      );
      await settle();

      expect(escaped.error).toBeNull();
      expect(view.getByText(shown('ocean', 'dark'))).toBeTruthy();
    });
  },
);

describe('R9-410 — ThemeProvider, the controls', () => {
  it('a theme of the build is taken from disk', async () => {
    await AsyncStorage.setItem('@app_color_theme', 'forest');
    const view = mount();
    await waitFor(() =>
      expect(view.getByText(shown('forest', 'auto'))).toBeTruthy(),
    );
    expect(escaped.error).toBeNull();
  });

  it('a name no object has (a retired theme) falls to the default, as before', async () => {
    await AsyncStorage.multiSet([
      ['@app_theme_mode', 'dark'],
      ['@app_color_theme', 'noSuchTheme'],
    ]);
    const view = mount();
    await waitFor(() => expect(view.queryByText(/mode=dark/)).toBeTruthy());
    await settle();

    expect(escaped.error).toBeNull();
    expect(view.getByText(shown('midnight', 'dark'))).toBeTruthy();
  });
});

describe('R9-410 — importBackup does not write a name that is not a theme', () => {
  it.each([...INHERITED, 'noSuchTheme'])(
    '«%s»: its section fails, the device keeps its own, the mode is restored',
    async name => {
      await AsyncStorage.multiSet([
        ['@app_theme_mode', 'light'],
        ['@app_color_theme', 'forest'],
      ]);

      const result = await importBackup(
        payloadWithTheme({mode: 'dark', colorTheme: name}),
      );

      expect(await AsyncStorage.getItem('@app_color_theme')).toBe('forest');
      expect(result.failedSections).toEqual(['appColorTheme']);
      expect(result.restoredSections).not.toContain('appColorTheme');
      // The other half of the same section is not held back by it.
      expect(await AsyncStorage.getItem('@app_theme_mode')).toBe('dark');
      expect(result.restoredSections).toContain('appThemeMode');
    },
  );

  it('CONTROL: every theme of the build is written and reported restored', async () => {
    for (const name of Object.keys(colorThemes)) {
      await AsyncStorage.setItem('@app_color_theme', 'noSuchTheme');
      const result = await importBackup(
        payloadWithTheme({mode: null, colorTheme: name}),
      );
      expect(await AsyncStorage.getItem('@app_color_theme')).toBe(name);
      expect(result.restoredSections).toContain('appColorTheme');
      expect(result.failedSections).toEqual([]);
    }
  });
});

describe('R9-410 — the whole path: a real import into a mounted provider', () => {
  it('a file with «constructor» leaves the app standing on its own theme', async () => {
    await AsyncStorage.multiSet([
      ['@app_theme_mode', 'light'],
      ['@app_color_theme', 'forest'],
    ]);
    const view = mount();
    await waitFor(() =>
      expect(view.getByText(shown('forest', 'light'))).toBeTruthy(),
    );

    await act(async () => {
      await importBackup(
        payloadWithTheme({mode: 'dark', colorTheme: 'constructor'}),
      );
    });
    await waitFor(() =>
      expect(view.queryByText(/mode=dark|OUTSIDE/)).toBeTruthy(),
    );
    await settle();

    expect(escaped.error).toBeNull();
    expect(view.getByText(shown('forest', 'dark'))).toBeTruthy();
    expect(await AsyncStorage.getItem('@app_color_theme')).toBe('forest');
  });
});
