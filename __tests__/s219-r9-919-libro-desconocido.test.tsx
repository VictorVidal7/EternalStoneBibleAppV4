/**
 * R9-919 — a book the reader doesn't know in the route (a broken link): the
 * `!bookInfo` exit of `loadChapter` dropped `loading` but kept the rows of the
 * chapter shown before, so 5 s later the reading timer marked «LibroQueNoExiste
 * 3» read with them (`trackVersesRead`, `trackChapterCompleted`,
 * `markChapterRead`: a plan day too). And the screen showed the spinner
 * forever. Now that exit leaves no rows, and the screen says the book was not
 * found (`t.bible.bookNotFound`, the chapter list's own words).
 *
 * Also (S219, no number): arriving at a verse (`?verse=2`), the load retries
 * its scroll for up to ~1.45 s until that row lays out. A chapter loaded
 * meanwhile (Siguiente) answered those retries with ITS rows: Juan 4 was
 * scrolled to its verse 2. Now a superseded load scrolls no more.
 *
 * Lo REAL: the whole reader screen and the `FavoritesProvider`. Lo sustituido:
 * the harness of `s218-r9-918-carga-del-capitulo.test.tsx` (the bible SQLite
 * layer, the sync engine, the version hook, expo-router with its params
 * changed by hand, the reader's other sheets, the contexts this doesn't read);
 * the rows' layout is fired by hand and `ScrollView.prototype.scrollTo` is the
 * jest mock (as in `readerAudioPlaylistSpokenRow.test.tsx`).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {ActivityIndicator, ScrollView} from 'react-native';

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

/** The route params; a test changes the book, the chapter or the verse and re-renders. */
// eslint-disable-next-line no-var
var mockParams: {book: string; chapter: string; verse?: string} = {
  book: 'Juan',
  chapter: '3',
};
/** The chapter whose `getChapter` rejects (0: none). */
// eslint-disable-next-line no-var
var mockFailChapter = {n: 0};
/** The chapters whose `getChapter` waits until the test settles it. */
// eslint-disable-next-line no-var
var mockHold: {
  chapters: Set<number>;
  parked: Array<{ch: number; res: () => void; rej: (e: Error) => void}>;
} = {chapters: new Set(), parked: []};
/** The version whose `getChapter` rejects ('': none). */
// eslint-disable-next-line no-var
var mockFailVersion = {id: ''};
/** The selected bible version (a test switches it and re-renders). */
// eslint-disable-next-line no-var
var mockVersion = {id: 'RVR1960'};
/** Whether the screen gets an achievement service (its reading timer runs). */
// eslint-disable-next-line no-var
var mockTracking = {on: false};

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number, ver: string) => {
      if (ch === mockFailChapter.n) throw new Error('capitulo roto');
      if (mockHold.chapters.has(ch)) {
        await new Promise<void>((res, rej) =>
          mockHold.parked.push({ch, res, rej}),
        );
      }
      if (ver === mockFailVersion.id) throw new Error('version rota');
      return [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v} ${ver}`,
      }));
    }),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    // The `favorites` table, what the real FavoritesProvider reads and writes.
    getFavorites: jest.fn(async () => [...mockFavRows]),
    addFavorite: jest.fn(async (f: FavRow) => {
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
    intend: jest.fn(async () => undefined),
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
  // One stable object per version id, as the real hook hands out.
  const byId: Record<string, unknown> = {};
  return {
    useBibleVersion: () => {
      const id = mockVersion.id;
      byId[id] ??= {
        selectedVersion: {id, language: 'es', name: id, abbreviation: id},
        availableVersions: [],
        setVersion: jest.fn(),
      };
      return byId[id];
    },
  };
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
  // The 5-second reading timer runs only with an achievement service.
  const tracking = {
    ...value,
    achievementService: {
      trackVersesRead: jest.fn(async () => []),
      trackChapterCompleted: jest.fn(async () => undefined),
    },
  };
  return {useServices: () => (mockTracking.on ? tracking : value)};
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
import {bibleDB} from '../src/lib/database';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const t = translations.es;
type R = ReturnType<typeof render>;
const progressMock = bibleDB.updateReadingProgress as jest.Mock;

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const tree = () => (
  <FavoritesProvider>
    <ChapterReader />
  </FavoritesProvider>
);

async function mountReader() {
  const r = render(tree());
  await settle();
  return r;
}

/** The reader moves to Juan `chapter` (the same route instance). */
async function goToChapter(r: R, chapter: number) {
  mockParams.chapter = String(chapter);
  r.rerender(tree());
  await settle();
}

/** The text of the verse rows on screen («texto 3:1 RVR1960», …). */
const rows = (r: R) =>
  r
    .queryAllByHintText(t.verse.verseA11yHint)
    .map(
      n =>
        String(n.props.accessibilityLabel).match(/texto \d+:\d+ \w+/)?.[0] ??
        '?',
    );

/** Whether the loading view (the spinner) covers the reader. */
const spinning = (r: R) =>
  r.UNSAFE_queryAllByType(ActivityIndicator).length > 0;

/** The chapters written as reading progress, in order. */
const progress = () =>
  progressMock.mock.calls.map((c: unknown[]) => `${c[0]} ${c[1]}`);

const chapterRows = (ch: number, ver = 'RVR1960') =>
  [1, 2, 3].map(v => `texto ${ch}:${v} ${ver}`);

beforeEach(() => {
  mockFavRows = [];
  progressMock.mockClear();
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

afterEach(() => {
  mockParams.book = 'Juan';
  mockParams.chapter = '3';
  delete mockParams.verse;
  mockFailChapter.n = 0;
  mockHold.chapters = new Set();
  mockHold.parked = [];
  mockFailVersion.id = '';
  mockVersion.id = 'RVR1960';
  mockTracking.on = false;
});

afterAll(() => setAchievementServiceInstance(null));

type Tracking = {
  achievementService: {
    trackVersesRead: jest.Mock;
    trackChapterCompleted: jest.Mock;
  };
};
const services = () =>
  (
    require('@context/ServicesContext') as {useServices: () => Tracking}
  ).useServices();
const plan = () =>
  (
    require('@context/ReadingPlanProgressContext') as {
      useReadingPlanProgress: () => {markChapterRead: jest.Mock};
    }
  ).useReadingPlanProgress();

/** Real time passes (the 5-second reading timer). */
async function wait(ms: number) {
  await act(async () => {
    await new Promise(res => setTimeout(res, ms));
  });
  await settle();
}

/** The reader moves to an unknown book (a broken link; same route instance). */
async function goToUnknownBook(r: R) {
  mockParams.book = 'LibroQueNoExiste';
  r.rerender(tree());
  await settle();
}

describe('R9-919 — a book the reader does not know', () => {
  it('Juan 3, then an unknown book: 5 s later the reading timer has marked nothing; then Juan 5 is marked', async () => {
    mockTracking.on = true;
    const {achievementService: ach} = services();
    const {markChapterRead} = plan();
    const r = await mountReader();
    ach.trackVersesRead.mockClear();
    ach.trackChapterCompleted.mockClear();
    markChapterRead.mockClear();

    await goToUnknownBook(r);
    await wait(5300);
    // The base marked «LibroQueNoExiste 3» read (and a plan day) with the
    // rows of Juan 3.
    expect(ach.trackVersesRead).not.toHaveBeenCalled();
    expect(ach.trackChapterCompleted).not.toHaveBeenCalled();
    expect(markChapterRead).not.toHaveBeenCalled();
    expect(progress()).toEqual(['Juan 3']);

    // Control: the timer still runs for a chapter that loads.
    mockParams.book = 'Juan';
    await goToChapter(r, 5);
    await wait(5300);
    expect(ach.trackChapterCompleted.mock.calls).toEqual([
      [canonicalBookName('Juan'), 5],
    ]);
    expect(markChapterRead.mock.calls).toEqual([['Juan', 5]]);
    r.unmount();
  }, 20000);

  it('Juan 3, then an unknown book: no spinner, it says the book was not found; then Juan 5 loads', async () => {
    const r = await mountReader();
    await goToUnknownBook(r);
    // The base spun forever, with no word.
    expect(spinning(r)).toBe(false);
    expect(r.getByText(t.bible.bookNotFound)).toBeTruthy();

    mockParams.book = 'Juan';
    await goToChapter(r, 5);
    expect(spinning(r)).toBe(false);
    expect(r.queryByText(t.bible.bookNotFound)).toBeNull();
    expect(rows(r)).toEqual(chapterRows(5));
    r.unmount();
  });

  it('a cold open on an unknown book (a broken link): no spinner, it says the book was not found', async () => {
    mockParams.book = 'LibroQueNoExiste';
    const r = await mountReader();
    // The base spun forever, with no word.
    expect(spinning(r)).toBe(false);
    expect(r.getByText(t.bible.bookNotFound)).toBeTruthy();
    r.unmount();
  });
});

const scrollTo = (ScrollView as unknown as {prototype: {scrollTo: jest.Mock}})
  .prototype.scrollTo;

/** Each verse row reports its top: verse n at n * 100. */
function layOutRows(r: R) {
  r.queryAllByHintText(t.verse.verseA11yHint).forEach((node, i) => {
    fireEvent(node, 'layout', {
      nativeEvent: {layout: {x: 0, y: (i + 1) * 100, width: 400, height: 80}},
    });
  });
}

/** Verse 2 at y 200, scrolled to 120 above it. */
const toVerse2 = {y: 80, animated: true};

describe('the arrival scroll of a load another one overtook', () => {
  it('control: Juan 3?verse=2 lands and its rows lay out: the reader scrolls to verse 2', async () => {
    mockParams.verse = '2';
    const r = await mountReader();
    layOutRows(r);
    scrollTo.mockClear();
    await wait(600);
    expect(scrollTo.mock.calls).toEqual([[toVerse2]]);
    r.unmount();
  });

  it('Juan 3?verse=2 lands before its rows lay out; Siguiente to Juan 4 during the retries: Juan 4 is not scrolled to verse 2', async () => {
    mockParams.verse = '2';
    const r = await mountReader();
    await wait(300);
    // Siguiente: the route has no verse any more (navigateChapter).
    delete mockParams.verse;
    await goToChapter(r, 4);
    expect(rows(r)).toEqual(chapterRows(4));
    layOutRows(r);
    scrollTo.mockClear();
    await wait(600);
    // The base scrolled Juan 4 to its verse 2 here.
    expect(scrollTo).not.toHaveBeenCalled();
    r.unmount();
  });

  it('Juan 3?verse=2 lands; Siguiente to Juan 4 before the first try: Juan 4 is not scrolled to verse 2', async () => {
    mockParams.verse = '2';
    const r = await mountReader();
    // Siguiente at once, before the first try (250 ms after the landing).
    delete mockParams.verse;
    await goToChapter(r, 4);
    expect(rows(r)).toEqual(chapterRows(4));
    layOutRows(r);
    scrollTo.mockClear();
    await wait(600);
    expect(scrollTo).not.toHaveBeenCalled();
    r.unmount();
  });

  it('control: Juan 3?verse=2, the version switch during the retries: the new load still scrolls to verse 2', async () => {
    mockParams.verse = '2';
    const r = await mountReader();
    await wait(300);
    mockVersion.id = 'KJV';
    r.rerender(tree());
    await settle();
    expect(rows(r)).toEqual(chapterRows(3, 'KJV'));
    layOutRows(r);
    scrollTo.mockClear();
    await wait(600);
    expect(scrollTo).toHaveBeenCalledWith(toVerse2);
    r.unmount();
  });
});
