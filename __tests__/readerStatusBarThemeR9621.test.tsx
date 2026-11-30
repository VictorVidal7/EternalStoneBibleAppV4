/**
 * R9-621 — in the reader, the status bar follows the READING theme.
 *
 * The status bar sits on the reader's top bar, painted with the reading
 * theme (`effectiveColors.surface`), which can differ from the app's: Papel
 * on a dark app is cream, Noche on a light app is near-black. The clock and
 * the icons came out white always (S172: «Papel con el sistema oscuro:
 * blanco sobre crema»). While the reader is not focused (a screen pushed on
 * top), its own style steps aside: the screen on top is not the reading
 * surface.
 *
 * Lo REAL: the whole reader screen, the real `ThemeProvider` (the theme the
 * user saved, from the AsyncStorage mock of `jest.setup.js`), and `bibleDB`
 * over a real SQLite (`node:sqlite`). Lo sustituido: the reader preferences
 * (a fixed object whose `theme` each case sets), `useFocusEffect` (runs on
 * mount, and the test can run its cleanup: the blur), the sync engine, the
 * reader's other sheets, and the contexts this path does not read (the same
 * doubles as `readerNoteQuoteVersionR956.test.tsx`). Not measurable here:
 * that Android paints the icons dark (emulator).
 */
import {act, render} from '@testing-library/react-native';
import {ActivityIndicator, StatusBar} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {DatabaseSync} from 'node:sqlite';

// eslint-disable-next-line no-var
var mockReaderTheme = 'system';
// The cleanups of every focus effect on the screen (the reader's own and its
// hooks', e.g. `useBackHandlerStep`): a blur runs them all.
// eslint-disable-next-line no-var
var mockBlurs: (() => void)[] = [];

jest.mock('../src/lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});
jest.mock('../src/lib/sync', () => {
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
  return {getSyncEngine: () => engine};
});

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    // Focused on mount; `mockBlurs` holds the cleanups, as a blur runs them.
    useFocusEffect: (cb: () => (() => void) | void) => {
      const {useEffect} = jest.requireActual('react');
      useEffect(() => {
        const cleanup = cb();
        if (cleanup) mockBlurs.push(cleanup);
        return cleanup;
      }, [cb]);
    },
    Stack: {Screen: () => null},
  };
});

// Every hook below hands back the SAME object, as the real providers do: a
// fresh object per render would loop the reader's effects.
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), selection: jest.fn()},
}));
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
      abbreviation: 'RVR1960',
    },
    availableVersions: [],
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {markChapterRead: jest.fn(), getPlanDuration: jest.fn()};
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: false};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const value = {
    get preferences() {
      return {...actual.DEFAULT_READER_PREFERENCES, theme: mockReaderTheme};
    },
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../src/features/audio');
  const value = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    state: {isPlaying: false, currentVerseIndex: 0, contentVersionId: null},
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => value,
    KaraokeText: () => null,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import bibleDB from '../src/lib/database';
import {ThemeProvider} from '../src/hooks/useTheme';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

/** expo-sqlite's async surface over a synchronous node:sqlite database. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.raw.exec(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.exec('BEGIN');
    try {
      await fn();
      this.raw.exec('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

// Real text: John 3:1-2.
const RVR = [
  'Había un hombre de los fariseos que se llamaba Nicodemo, un principal entre los judíos.',
  'Este vino a Jesús de noche, y le dijo: Rabí, sabemos que has venido de Dios como maestro; porque nadie puede hacer estas señales que tú haces, si no está Dios con él.',
];

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Mounts the reader under the real theme provider, the app theme saved. */
async function mountReader(appMode: 'light' | 'dark', readerTheme: string) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@app_theme_mode', appMode);
  mockReaderTheme = readerTheme;
  const r = render(
    <ThemeProvider>
      <ChapterReader />
    </ThemeProvider>,
  );
  await settle();
  return r;
}

const barStyles = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(StatusBar).map(b => b.props.barStyle);

beforeEach(async () => {
  mockBlurs = [];
  const sqlite = new NodeSqlite();
  const internals = bibleDB as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = sqlite;
  await internals.createSchema();
  internals.initialized = true;
  await bibleDB.insertVerses(
    RVR.map((text, i) => ({
      bookNumber: 43,
      book: 'Juan',
      chapter: 3,
      verse: i + 1,
      text,
      version: 'RVR1960',
    })),
  );
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
});

afterAll(() => setAchievementServiceInstance(null));

describe('R9-621 — the reader’s status bar follows the reading theme', () => {
  it('Papel on a dark app (cream surface): dark icons', async () => {
    const r = await mountReader('dark', 'paper');
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('Noche on a light app (near-black surface): light icons', async () => {
    const r = await mountReader('light', 'night');
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('the «system» reading theme follows the app: light app, dark icons', async () => {
    const r = await mountReader('light', 'system');
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('the «system» reading theme follows the app: dark app, light icons', async () => {
    const r = await mountReader('dark', 'system');
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('blurred (a screen on top): the reader’s own style steps aside', async () => {
    const r = await mountReader('dark', 'paper');
    expect(barStyles(r)).toEqual(['dark-content']);
    expect(mockBlurs.length).toBeGreaterThan(0);
    await act(async () => {
      mockBlurs.splice(0).forEach(blur => blur());
    });
    await settle(5);
    expect(barStyles(r)).toEqual([]);
    r.unmount();
  });
});

// Revisor D (S195): the LOADING view (entering the reader, and every chapter
// change) mounted no StatusBar, so the icons fell back to the white default
// over the reading background (dark → white → dark on Papel). The chapter
// query never answers here: the reader stays in its loading view.
describe('R9-621 — the reader’s loading view also sets the status bar', () => {
  beforeEach(() => {
    jest
      .spyOn(bibleDB, 'getChapter')
      .mockReturnValue(new Promise<never>(() => {}));
  });
  afterEach(() => jest.restoreAllMocks());

  const isLoading = (r: ReturnType<typeof render>) =>
    r.UNSAFE_queryAllByType(ActivityIndicator).length > 0;

  it('loading, Papel on a dark app (cream background): dark icons', async () => {
    const r = await mountReader('dark', 'paper');
    expect(isLoading(r)).toBe(true);
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('loading, Noche on a light app (near-black background): light icons', async () => {
    const r = await mountReader('light', 'night');
    expect(isLoading(r)).toBe(true);
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('loading and blurred: the reader’s own style steps aside', async () => {
    const r = await mountReader('dark', 'paper');
    expect(isLoading(r)).toBe(true);
    expect(barStyles(r)).toEqual(['dark-content']);
    expect(mockBlurs.length).toBeGreaterThan(0);
    await act(async () => {
      mockBlurs.splice(0).forEach(blur => blur());
    });
    await settle(5);
    expect(isLoading(r)).toBe(true);
    expect(barStyles(r)).toEqual([]);
    r.unmount();
  });
});
