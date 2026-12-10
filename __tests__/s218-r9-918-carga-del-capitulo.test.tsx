/**
 * R9-918 — in the reader, a chapter load that is no longer the current one, or
 * that fails, left the screen with rows of another chapter under the new
 * route: the load of Juan 4 failed and the rows of Juan 3 stayed under «Juan
 * 4» (the hearts of Juan 4 sat on them; copying cited «texto 3:1» as Juan
 * 4:1); a slow Juan 4 that landed after Juan 5 put its rows under «Juan 5» and
 * wrote Juan 4 as the reading progress; a slow Juan 4 that failed (or wrote
 * its progress) while Juan 5 was loading dropped the spinner over the old
 * rows. Now only the current load touches the screen, and its failure leaves
 * no rows (what an empty chapter shows: the header, no rows). A version
 * switch that fails on the same chapter also leaves no rows: they were the
 * old version's text, copied with the new version's name.
 *
 * Lo REAL: the whole reader screen and the `FavoritesProvider` (over an
 * in-memory `favorites` table). Lo sustituido: the bible SQLite layer (its
 * `getChapter` can fail for one chapter or one version, or wait until the
 * test settles it: the slow disk), the sync engine (a spy), the version hook
 * (its id changes by hand), expo-router (its params change by hand: the route
 * instance is reused across chapters), the reader's other sheets, and the
 * contexts this does not read (the harness of
 * `s217-r9-914-corazon-de-la-barra.test.tsx`).
 */
import {act, render} from '@testing-library/react-native';
import {ActivityIndicator} from 'react-native';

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

/** The route params; a test changes the chapter and re-renders. */
// eslint-disable-next-line no-var
var mockParams = {book: 'Juan', chapter: '3'};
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

/** The reader switches the bible version (the same route). */
async function switchVersion(r: R, id: string) {
  mockVersion.id = id;
  r.rerender(tree());
  await settle();
}

/** The parked `getChapter` of Juan `ch` (the slow disk). */
function parked(ch: number) {
  const p = mockHold.parked.find(x => x.ch === ch);
  if (!p) throw new Error(`no load of Juan ${ch} waiting`);
  return p;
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

/** The hearts beside the verses («Quitar de favoritos»). */
const hearts = (r: R) => r.queryAllByLabelText(t.verse.removeFavorite).length;

/** Whether the loading view (the spinner) covers the reader. */
const spinning = (r: R) =>
  r.UNSAFE_queryAllByType(ActivityIndicator).length > 0;

/** The chapters written as reading progress, in order. */
const progress = () =>
  progressMock.mock.calls.map((c: unknown[]) => `${c[0]} ${c[1]}`);

const chapterRows = (ch: number, ver = 'RVR1960') =>
  [1, 2, 3].map(v => `texto ${ch}:${v} ${ver}`);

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
  mockParams.chapter = '3';
  mockFailChapter.n = 0;
  mockHold.chapters = new Set();
  mockHold.parked = [];
  mockFailVersion.id = '';
  mockVersion.id = 'RVR1960';
  mockTracking.on = false;
});

afterAll(() => setAchievementServiceInstance(null));

describe('R9-918 — the load of the chapter on screen fails', () => {
  it('Juan 3 → Juan 4, whose load fails (Juan 4:1 a favorite): no rows of Juan 3 under «Juan 4», no heart', async () => {
    mockFavRows = [favRow(4, 1)];
    const r = await mountReader();
    expect(rows(r)).toEqual(chapterRows(3));
    expect(hearts(r)).toBe(0);

    mockFailChapter.n = 4;
    await goToChapter(r, 4);
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual([]);
    expect(hearts(r)).toBe(0);
    // What an empty chapter shows: the header, so the reader can move on.
    expect(r.getByText(t.previous)).toBeTruthy();
    expect(r.getByText(t.next)).toBeTruthy();
    expect(progress()).toEqual(['Juan 3']);

    // The next chapter loads as always.
    await goToChapter(r, 5);
    expect(rows(r)).toEqual(chapterRows(5));
    r.unmount();
  });

  it('Juan 3 → Juan 4, whose load fails; 5 s later the reading timer has not marked Juan 4 read', async () => {
    mockTracking.on = true;
    const services = (
      require('@context/ServicesContext') as {
        useServices: () => {
          achievementService: {trackChapterCompleted: jest.Mock};
        };
      }
    ).useServices();
    const plan = (
      require('@context/ReadingPlanProgressContext') as {
        useReadingPlanProgress: () => {markChapterRead: jest.Mock};
      }
    ).useReadingPlanProgress();
    const r = await mountReader();
    mockFailChapter.n = 4;
    await goToChapter(r, 4);
    services.achievementService.trackChapterCompleted.mockClear();
    plan.markChapterRead.mockClear();
    await act(async () => {
      await new Promise(res => setTimeout(res, 5300));
    });
    await settle();
    // The base marked Juan 4 read (a plan day too) over the rows of Juan 3.
    expect(
      services.achievementService.trackChapterCompleted,
    ).not.toHaveBeenCalled();
    expect(plan.markChapterRead).not.toHaveBeenCalled();
    r.unmount();
  }, 15000);

  it('control: its reading progress write fails after the rows landed: the rows of Juan 4 stay', async () => {
    const r = await mountReader();
    progressMock.mockImplementationOnce(async () => {
      throw new Error('progreso roto');
    });
    await goToChapter(r, 4);
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual(chapterRows(4));
    r.unmount();
  });

  it('the same chapter, the version switch to KJV fails: no RVR1960 rows left under KJV', async () => {
    mockFavRows = [favRow(3, 1)];
    const r = await mountReader();
    expect(hearts(r)).toBe(1);

    mockFailVersion.id = 'KJV';
    await switchVersion(r, 'KJV');
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual([]);
    expect(hearts(r)).toBe(0);
    // Not a new reading (R9-605): no progress written again.
    expect(progress()).toEqual(['Juan 3']);
    r.unmount();
  });

  it('control: the same chapter, the version switch to KJV loads: KJV rows, its heart, no new progress', async () => {
    mockFavRows = [favRow(3, 1)];
    const r = await mountReader();
    await switchVersion(r, 'KJV');
    expect(rows(r)).toEqual(chapterRows(3, 'KJV'));
    expect(hearts(r)).toBe(1);
    expect(progress()).toEqual(['Juan 3']);
    r.unmount();
  });
});

describe('R9-918 — a load overtaken by a later chapter', () => {
  it('Juan 4 slow, Juan 5 lands, then Juan 4 lands late: the rows stay Juan 5, the progress stays Juan 5', async () => {
    mockFavRows = [favRow(5, 1)];
    const r = await mountReader();
    mockHold.chapters = new Set([4]);
    await goToChapter(r, 4);
    await goToChapter(r, 5);
    expect(rows(r)).toEqual(chapterRows(5));
    expect(hearts(r)).toBe(1);

    parked(4).res();
    await settle();
    expect(rows(r)).toEqual(chapterRows(5));
    expect(hearts(r)).toBe(1);
    expect(progress()).toEqual(['Juan 3', 'Juan 5']);
    r.unmount();
  });

  it('Juan 4 and Juan 5 slow; Juan 4 fails while Juan 5 waits: the spinner stays until Juan 5 lands', async () => {
    mockFavRows = [favRow(5, 1)];
    const r = await mountReader();
    mockHold.chapters = new Set([4, 5]);
    await goToChapter(r, 4);
    await goToChapter(r, 5);
    expect(spinning(r)).toBe(true);

    // The base dropped the spinner here, over the rows of Juan 3 (with the
    // spinner up the screen draws nothing else: no rows check here).
    parked(4).rej(new Error('capitulo roto tarde'));
    await settle();
    expect(spinning(r)).toBe(true);

    parked(5).res();
    await settle();
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual(chapterRows(5));
    r.unmount();
  });

  it('Juan 4 slow, Juan 5 lands, then Juan 4 fails late: the rows of Juan 5 stay', async () => {
    const r = await mountReader();
    mockHold.chapters = new Set([4]);
    await goToChapter(r, 4);
    await goToChapter(r, 5);
    expect(rows(r)).toEqual(chapterRows(5));

    parked(4).rej(new Error('capitulo roto tarde'));
    await settle();
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual(chapterRows(5));
    r.unmount();
  });

  it('Juan 4 lands but its progress write waits; Juan 5 slow; the write answers: the spinner stays', async () => {
    mockFavRows = [favRow(5, 1)];
    const r = await mountReader();
    let answer: () => void = () => undefined;
    progressMock.mockImplementationOnce(
      () =>
        new Promise<void>(res => {
          answer = res;
        }),
    );
    await goToChapter(r, 4);
    mockHold.chapters = new Set([5]);
    await goToChapter(r, 5);
    expect(spinning(r)).toBe(true);

    // The base dropped the spinner here, over the rows of Juan 4.
    answer();
    await settle();
    expect(spinning(r)).toBe(true);

    parked(5).res();
    await settle();
    expect(spinning(r)).toBe(false);
    expect(rows(r)).toEqual(chapterRows(5));
    expect(hearts(r)).toBe(1);
    r.unmount();
  });
});
