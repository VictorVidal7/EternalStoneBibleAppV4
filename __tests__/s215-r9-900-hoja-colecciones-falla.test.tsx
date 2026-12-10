/**
 * R9-900 — in the reader, «Agregar a colección» on a verse whose favorite is
 * still being saved (the slow disk) sets `collectionVerseId` and waits for
 * the favorite to show up. When that save FAILED, the target stayed set with
 * the sheet never shown: the next time the verse became a favorite, the
 * sheet opened by itself. Now a failed save of the verse in the reader drops
 * a target that was never shown (the rest of R9-889).
 *
 * Lo REAL: the whole reader screen, the `FavoritesProvider` (over an
 * in-memory `favorites` table whose insert can be made to fail) and the
 * `AddToCollectionSheet`. Lo sustituido: the bible SQLite layer, the sync
 * engine (a spy whose `intend` can be held: the slow disk), the reader's
 * other sheets, and the contexts this does not read (the harness of
 * `s214-r9-889-hoja-colecciones-lector.test.tsx`).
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

/** Only the OLDEST held `intend` answers; the insert of `verse` fails. */
async function releaseFirstFailing(verse: number) {
  mockFailAdd.verses = new Set([verse]);
  mockGate.waiters.shift()?.();
  await settle();
  mockFailAdd.verses = new Set();
}

/** The toasts of the screen (the mock hands back one object). */
const toasts = () =>
  (
    require('@context/ToastContext') as {
      useToast: () => {success: jest.Mock};
    }
  ).useToast();

/** Taps verse `n` (selects it, or drops it from the selection). */
async function tapVerse(r: R, n: number) {
  fireEvent.press(r.getAllByHintText(t.verse.verseA11yHint)[n - 1]);
  await settle(5);
}

describe('R9-900 — the reader collections sheet when the favorite on its way fails', () => {
  it('«Agregar a favoritos» waits, «Agregar a colección» waits for it, the save fails: favorited again later, the sheet stays closed', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(sheetUp(r)).toBe(false);

    // Later the verse becomes a favorite, from the selection bar: no sheet.
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('«Agregar a colección» twice while its own save waits, the save fails: favorited again later, the sheet stays closed', async () => {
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
    expect(sheetUp(r)).toBe(false);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(sheetUp(r)).toBe(false);

    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('two saves fail together (verses 1 and 2), the sheet waited for verse 1: favorited again later, the sheet stays closed', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    // Verse 2 joins the selection and «Agregar a favoritos» again: verse 1
    // is skipped (in flight), verse 2 waits too.
    await tapVerse(r, 2);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    expect(mockGate.waiters).toHaveLength(2);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);

    await releaseFailing(1, 2);
    expect(isFav(1)).toBe(false);
    expect(isFav(2)).toBe(false);
    expect(sheetUp(r)).toBe(false);

    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('the heart beside the verse (left by a failed save) saves, waits, «Agregar a colección» waits for it, it fails: favorited again later, the sheet stays closed', async () => {
    const r = await mountReader();
    // «Agregar a favoritos» twice while the first save waits (the second
    // finds it in flight and sets the heart itself); the save fails. Before
    // S216 the entry was «Agregar a colección» on the save in flight: R9-909
    // took that heart away.
    await favoriteFromBarHeld(r, 1);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    // The failure leaves a heart beside verse 1 (it is not a favorite): its
    // tap saves the favorite.
    toasts().success.mockClear();
    mockGate.held = true;
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(mockGate.waiters).toHaveLength(1);
    await select(r, 1);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);

    await releaseFailing(1);
    expect(isFav(1)).toBe(false);
    expect(sheetUp(r)).toBe(false);
    // The heart's save failed: no «Agregado a favoritos» (revL, S215).
    expect(toasts().success).not.toHaveBeenCalled();

    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('control: «Agregar a favoritos» on verses 1 and 2, the save of verse 1 fails: it stops there (verse 2 not saved, no heart, the selection stays)', async () => {
    const r = await mountReader();
    await select(r, 1);
    await tapVerse(r, 2);
    mockFailAdd.verses = new Set([1]);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    mockFailAdd.verses = new Set();

    expect(isFav(1)).toBe(false);
    expect(isFav(2)).toBe(false);
    expect(r.queryAllByLabelText(t.verse.removeFavorite)).toHaveLength(0);
    expect(r.queryByLabelText(t.verse.moreActions)).not.toBeNull();
    r.unmount();
  });

  it('control: after the failed save, «Agregar a colección» again: favorited on demand, the sheet opens', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    await releaseFailing(1);
    expect(sheetUp(r)).toBe(false);

    await addToCollection(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: the save on its way lands (no failure): the sheet opens', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);
    await release();
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: the sheet waits for verse 2 while the save of verse 1 fails: verse 2 lands, its sheet opens', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await tapVerse(r, 1);
    await favoriteFromBarHeld(r, 2);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);

    await releaseFirstFailing(1);
    expect(isFav(1)).toBe(false);
    expect(sheetUp(r)).toBe(false);

    await release();
    expect(isFav(2)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: verse 1 fails while the sheet waits for verse 2; then verse 1 again in flight and «Agregar a colección» on it: its sheet opens once it lands', async () => {
    const r = await mountReader();
    await favoriteFromBarHeld(r, 1);
    await tapVerse(r, 1);
    await favoriteFromBarHeld(r, 2);
    await addToCollectionNow(r);
    await releaseFirstFailing(1);
    expect(isFav(1)).toBe(false);

    // Verse 1 again, its save waits; «Agregar a colección» on it.
    await favoriteFromBarHeld(r, 1);
    await addToCollectionNow(r);
    expect(sheetUp(r)).toBe(false);

    await release();
    expect(isFav(1)).toBe(true);
    expect(isFav(2)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });
});
