/**
 * R9-909 — in the reader, «Agregar a colección» on a verse whose favorite
 * save was still running (the slow disk) put the heart beside the verse
 * without saving anything: the provider skips a save in flight and resolves,
 * and the screen set `favoritedVerses` itself. When that save failed, the
 * verse kept the heart («Quitar de favoritos») with no favorite, and its tap
 * saved one. Now the heart comes only from the favorites list.
 *
 * Lo REAL: the whole reader screen, the `FavoritesProvider` (over an
 * in-memory `favorites` table whose insert can be made to fail) and the
 * `AddToCollectionSheet`. Lo sustituido: the bible SQLite layer, the sync
 * engine (a spy whose `intend` can be held: the slow disk), the reader's
 * other sheets, and the contexts this does not read (the harness of
 * `s215-r9-900-hoja-colecciones-falla.test.tsx`).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {Modal} from 'react-native';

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

/** The verses whose favorites insert rejects (a full disk). */
// eslint-disable-next-line no-var
var mockFailAdd = {verses: new Set<number>()};

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number) =>
      [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      })),
    ),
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
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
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

/** Is the collections sheet up? (its Modal, the one with «Listo»). */
function sheetUp(r: R): boolean {
  const sheet = r
    .UNSAFE_getAllByType(Modal)
    .find(
      m =>
        m.findAll(n => n.props.accessibilityLabel === t.collections.done)
          .length > 0,
    );
  return sheet?.props.visible === true;
}

/** Selects verse `n` (when the selection bar is not up already). */
async function select(r: R, n: number) {
  if (!r.queryByLabelText(t.verse.moreActions)) {
    fireEvent.press(r.getAllByHintText(t.verse.verseA11yHint)[n - 1]);
    await settle(5);
  }
}

/** Selection bar → «Más» → «Agregar a colección». */
async function addToCollection(r: R, n: number) {
  await select(r, n);
  fireEvent.press(r.getByLabelText(t.verse.moreActions));
  await settle(5);
  fireEvent.press(r.getByLabelText(t.collections.addAction));
  await settle();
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

/** «Más» → «Agregar a colección» on the selection that is up. */
async function addToCollectionNow(r: R) {
  fireEvent.press(r.getByLabelText(t.verse.moreActions));
  await settle(5);
  fireEvent.press(r.getByLabelText(t.collections.addAction));
  await settle();
}

/** The slow disk answers; the inserts of `verses` fail. */
async function releaseFailing(...verses: number[]) {
  mockFailAdd.verses = new Set(verses);
  await release();
  mockFailAdd.verses = new Set();
}

/** The hearts beside the verses («Quitar de favoritos»). */
const hearts = (r: R) => r.queryAllByLabelText(t.verse.removeFavorite).length;

describe('R9-909 — «Agregar a colección» with the favorite save in flight', () => {
  it('«Agregar a favoritos» waits, «Agregar a colección» on it, the save fails: no heart beside the verse', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    expect(hearts(r)).toBe(0);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(hearts(r)).toBe(0);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('«Agregar a colección» twice while its own save waits, the save fails: no heart beside the verse', async () => {
    const r = await mountReader();
    mockGate.held = true;
    await select(r, 1);
    fireEvent.press(r.getByLabelText(t.verse.moreActions));
    await settle(5);
    fireEvent.press(r.getByLabelText(t.collections.addAction));
    await settle();
    // The first tap waits on the disk; the second finds its save in flight.
    fireEvent.press(r.getByLabelText(t.collections.addAction));
    await settle();
    expect(hearts(r)).toBe(0);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(hearts(r)).toBe(0);
    r.unmount();
  });

  it('control: «Agregar a colección» on a verse that is no favorite (nothing in flight): saved on demand, the heart shows, the sheet opens', async () => {
    const r = await mountReader();
    await addToCollection(r, 1);
    expect(isFav(1)).toBe(true);
    expect(hearts(r)).toBe(1);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: «Agregar a favoritos» waits, «Agregar a colección» on it, the save lands: the heart shows, the sheet opens', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    expect(hearts(r)).toBe(0);

    await release();
    expect(isFav(1)).toBe(true);
    expect(hearts(r)).toBe(1);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: «Agregar a colección» on a verse that is a favorite already: the heart stays, the sheet opens, nothing saved again', async () => {
    const r = await mountReader();
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(hearts(r)).toBe(1);
    await addToCollection(r, 1);
    expect(mockFavRows).toHaveLength(1);
    expect(hearts(r)).toBe(1);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });
});
