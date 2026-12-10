/**
 * R9-914 — in the reader, «Agregar a favoritos» of the selection bar on a
 * verse whose favorite save was still running (the slow disk) put the heart
 * beside the verse without saving anything: the provider skips a save in
 * flight and resolves, and the screen set `favoritedVerses` itself. When that
 * save failed, the verse kept the heart («Quitar de favoritos») with no
 * favorite, and its tap SAVED one. Now the hearts come only from the
 * favorites list (as R9-909 did for «Agregar a colección»), and a tap on a
 * heart with no favorite behind it saves nothing. That heart is still
 * reachable another way: the rows of the last chapter stay under the hearts of
 * a chapter whose load failed (a new finding, not fixed here).
 *
 * Lo REAL: the whole reader screen and the `FavoritesProvider` (over an
 * in-memory `favorites` table whose insert can be made to fail). Lo
 * sustituido: the bible SQLite layer (its `getChapter` can fail for one
 * chapter), the sync engine (a spy whose `intend` can be held: the slow
 * disk), expo-router (its params change by hand: the route instance is reused
 * across chapters), the reader's other sheets, and the contexts this does not
 * read (the harness of `s215-r9-900-hoja-colecciones-falla.test.tsx`).
 */
import {act, fireEvent, render} from '@testing-library/react-native';

type FavRow = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  note?: string;
  createdAt: number;
  updatedAt: number;
};

// eslint-disable-next-line no-var
var mockFavRows: FavRow[] = [];
/** While `held`, every `intend` waits until `release()` (the slow disk). */
// eslint-disable-next-line no-var
var mockGate: {held: boolean; waiters: Array<() => void>} = {
  held: false,
  waiters: [],
};

/** The route params; a test changes the chapter and re-renders. */
// eslint-disable-next-line no-var
var mockParams = {book: 'Juan', chapter: '3'};
/** The chapter whose `getChapter` rejects (0: none). */
// eslint-disable-next-line no-var
var mockFailChapter = {n: 0};

/** The verses whose favorites insert rejects (a full disk). */
// eslint-disable-next-line no-var
var mockFailAdd = {verses: new Set<number>()};

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number) => {
      if (ch === mockFailChapter.n) throw new Error('capitulo roto');
      return [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      }));
    }),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    // The `favorites` table, what the real FavoritesProvider reads and writes.
    getFavorites: jest.fn(async () => [...mockFavRows]),
    addFavorite: jest.fn(async (f: FavRow) => {
      if (mockFailAdd.verses.has(f.verse)) throw new Error('disco lleno');
      mockFavRows = [...mockFavRows, {...f, tags: [...f.tags]}];
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockFavRows = mockFavRows.filter(f => f.id !== id);
    }),
    updateFavorite: jest.fn(async () => undefined),
    getFavoriteById: jest.fn(
      async (id: string) => mockFavRows.find(f => f.id === id) ?? null,
    ),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: jest.fn(),
    intend: jest.fn(async () => {
      if (mockGate.held) {
        await new Promise<void>(res => mockGate.waiters.push(res));
      }
    }),
  };
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
  },
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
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
jest.mock('@context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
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
    preferences: actual.DEFAULT_READER_PREFERENCES,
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
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {FavoritesProvider} from '../src/context/FavoritesContext';
import {logger} from '../src/lib/utils/logger';
import {canonicalBookName} from '../src/constants/bible';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
type R = ReturnType<typeof render>;

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountReader() {
  const r = render(
    <FavoritesProvider>
      <ChapterReader />
    </FavoritesProvider>,
  );
  await settle();
  return r;
}

/** Lets every held `intend` go (the slow disk answers). */
async function release() {
  mockGate.held = false;
  const waiting = mockGate.waiters.splice(0);
  waiting.forEach(go => go());
  await settle();
}

/** Selects verse `n` (when the selection bar is not up already). */
async function select(r: R, n: number) {
  if (!r.queryByLabelText(t.verse.moreActions)) {
    fireEvent.press(r.getAllByHintText(t.verse.verseA11yHint)[n - 1]);
    await settle(5);
  }
}

/** Selection bar → «Agregar a favoritos». */
async function favoriteFromBar(r: R, n: number) {
  await select(r, n);
  fireEvent.press(r.getByText(t.verse.addFavorite));
  await settle();
}

const isFav = (n: number) => mockFavRows.some(f => f.verse === n);

beforeEach(() => {
  mockFavRows = [];
  mockGate.held = false;
  mockGate.waiters = [];
  mockFailAdd.verses = new Set();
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

/** The favorites save of the selection bar, held on the slow disk. */
async function favoriteFromBarHeld(r: R, n: number) {
  mockGate.held = true;
  await favoriteFromBar(r, n);
  expect(isFav(n)).toBe(false);
}

/** The slow disk answers; the inserts of `verses` fail. */
async function releaseFailing(...verses: number[]) {
  mockFailAdd.verses = new Set(verses);
  await release();
  mockFailAdd.verses = new Set();
}

/** The toasts of the screen (the mock hands back one object). */
const toasts = () =>
  (
    require('@context/ToastContext') as {
      useToast: () => {success: jest.Mock; info: jest.Mock};
    }
  ).useToast();

/** Taps verse `n` (selects it, or drops it from the selection). */
async function tapVerse(r: R, n: number) {
  fireEvent.press(r.getAllByHintText(t.verse.verseA11yHint)[n - 1]);
  await settle(5);
}

/** The hearts beside the verses («Quitar de favoritos»). */
const hearts = (r: R) => r.queryAllByLabelText(t.verse.removeFavorite).length;

/** The favorites saved (canonical `verseId`s). */
const savedIds = () => mockFavRows.map(f => f.verseId).sort();

/** A favorite row of Juan `chapter`:`verse`, already saved. */
function favRow(chapter: number, verse: number): FavRow {
  const book = canonicalBookName('Juan');
  return {
    id: `fav_${chapter}_${verse}`,
    verseId: `${book}_${chapter}_${verse}`,
    book,
    chapter,
    verse,
    text: `texto ${chapter}:${verse}`,
    category: 'other',
    rating: 5,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

/** The reader moves to Juan `chapter` (the same route instance). */
async function goToChapter(r: R, chapter: number) {
  mockParams.chapter = String(chapter);
  r.rerender(
    <FavoritesProvider>
      <ChapterReader />
    </FavoritesProvider>,
  );
  await settle();
}

afterEach(() => {
  mockParams.chapter = '3';
  mockFailChapter.n = 0;
});

describe('R9-914 — «Agregar a favoritos» of the bar with the favorite save in flight', () => {
  it('the bar twice while the first save waits, the save fails: no heart beside the verse', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    // The second tap finds the save in flight: the provider skips it.
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    expect(hearts(r)).toBe(0);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(hearts(r)).toBe(0);

    // Later the verse becomes a favorite: its heart shows.
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(hearts(r)).toBe(1);
    r.unmount();
  });

  it('control: the bar twice while the first save waits, the save lands: one favorite, its heart shows', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    await release();
    expect(mockFavRows).toHaveLength(1);
    expect(hearts(r)).toBe(1);
    r.unmount();
  });

  it('control: the bar on verses 1 and 2 (nothing in flight): both saved, two hearts', async () => {
    const r = await mountReader();
    await select(r, 1);
    await tapVerse(r, 2);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    expect(isFav(1)).toBe(true);
    expect(isFav(2)).toBe(true);
    expect(hearts(r)).toBe(2);
    r.unmount();
  });

  it('control: verse 1 in flight; verse 2 joins and the bar again (1 skipped, 2 saved); 1 fails: one heart', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await tapVerse(r, 2);
    mockGate.held = false;
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    mockGate.held = true;
    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(isFav(2)).toBe(true);
    expect(hearts(r)).toBe(1);
    r.unmount();
  });
});

describe('R9-914 — a heart with no favorite behind it (camino H)', () => {
  it('Juan 4:1 is a favorite; the load of Juan 4 fails, the rows of Juan 3 stay under its heart: the tap saves nothing', async () => {
    mockFavRows = [favRow(4, 1)];
    const r = await mountReader();
    expect(hearts(r)).toBe(0);

    mockFailChapter.n = 4;
    await goToChapter(r, 4);
    // The heart of Juan 4:1 sits on the row of Juan 3:1 (a new finding).
    const firstRow = r.getAllByHintText(t.verse.verseA11yHint)[0];
    expect(firstRow.props.accessibilityLabel).toContain('texto 3:1');
    expect(hearts(r)).toBe(1);

    toasts().success.mockClear();
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(savedIds()).toEqual([favRow(4, 1).verseId]);
    expect(toasts().success).not.toHaveBeenCalled();
    r.unmount();
  });

  it('control: the heart of a favorite (Juan 3:1) tapped: the favorite goes', async () => {
    mockFavRows = [favRow(3, 1)];
    const r = await mountReader();
    expect(hearts(r)).toBe(1);

    toasts().info.mockClear();
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(mockFavRows).toHaveLength(0);
    expect(hearts(r)).toBe(0);
    expect(toasts().info).toHaveBeenCalledWith(t.verse.removedFromFavorites);
    r.unmount();
  });
});
