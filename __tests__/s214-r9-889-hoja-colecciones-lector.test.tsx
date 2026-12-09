/**
 * R9-889 — in the reader, the collections sheet hid itself when its favorite
 * was deleted (its `favoriteId` resolves from the live list), but
 * `collectionVerseId` stayed set: when the verse became a favorite again,
 * the sheet opened again by itself. Now the target is cleared once the
 * sheet has been shown and its favorite leaves the list (as R9-875 did in
 * the Favorites tab).
 *
 * The whole path is the reader's own: with a slow disk the heart's delete
 * waits on the sync intention, the sheet opens over the favorite still in
 * the list, the delete lands, and the verse is favorited again from the
 * selection bar.
 *
 * Lo REAL: the whole reader screen, the `FavoritesProvider` (over an
 * in-memory `favorites` table) and the `AddToCollectionSheet`. Lo
 * sustituido: the bible SQLite layer, the sync engine (a spy whose `intend`
 * can be held: the slow disk), the reader's other sheets, and the contexts
 * this does not read (the harness of `readerFavoriteHeartConfirm.test.tsx`).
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

function fav(verse: number): FavRow {
  return {
    id: `fav_${verse}`,
    verseId: `John_3_${verse}`,
    book: 'John',
    chapter: 3,
    verse,
    text: `texto 3:${verse}`,
    category: 'other',
    rating: 5,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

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

describe('R9-889 — the reader collections sheet after its favorite is deleted', () => {
  it('the heart deletes with a slow disk, the sheet opens meanwhile, the delete lands: favorited again, the sheet stays closed', async () => {
    mockFavRows = [fav(1)];
    const r = await mountReader();

    // The heart beside verse 1: the delete waits on the slow disk.
    mockGate.held = true;
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(isFav(1)).toBe(true);

    // Meanwhile «Agregar a colección»: the favorite is still in the list.
    await addToCollection(r, 1);
    expect(sheetUp(r)).toBe(true);

    // The delete lands: the sheet goes (its favorite is gone).
    await release();
    expect(isFav(1)).toBe(false);
    expect(sheetUp(r)).toBe(false);

    // The verse is a favorite again, from the selection bar: no sheet.
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('control: the sheet closed with «Listo» and the favorite deleted and added again: no sheet', async () => {
    mockFavRows = [fav(1)];
    const r = await mountReader();
    await addToCollection(r, 1);
    expect(sheetUp(r)).toBe(true);
    fireEvent.press(r.getByLabelText(t.collections.done));
    await settle();
    expect(sheetUp(r)).toBe(false);

    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(isFav(1)).toBe(false);
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(false);
    r.unmount();
  });

  it('control: a verse that is not a favorite is favorited on demand and the sheet opens; «Listo», another verse, it opens again', async () => {
    const r = await mountReader();
    await addToCollection(r, 2);
    expect(isFav(2)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    fireEvent.press(r.getByLabelText(t.collections.done));
    await settle();
    expect(sheetUp(r)).toBe(false);

    await addToCollection(r, 3);
    expect(isFav(3)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: the favorite still being saved (slow disk) when «Agregar a colección» is tapped: the sheet opens once it lands', async () => {
    const r = await mountReader();

    // «Agregar a favoritos» waits on the slow disk; the selection stays.
    mockGate.held = true;
    fireEvent.press(
      r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
    );
    await settle(5);
    fireEvent.press(r.getByText(t.verse.addFavorite));
    await settle();
    expect(isFav(1)).toBe(false);

    // «Agregar a colección»: the provider skips the save in flight, so the
    // favorite is not in the list yet and the sheet waits for it.
    fireEvent.press(r.getByLabelText(t.verse.moreActions));
    await settle(5);
    fireEvent.press(r.getByLabelText(t.collections.addAction));
    await settle();
    expect(sheetUp(r)).toBe(false);

    await release();
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: shown and closed with «Listo», the favorite deleted, then saved again (slow disk) and «Agregar a colección»: the sheet opens once it lands', async () => {
    mockFavRows = [fav(1)];
    const r = await mountReader();
    await addToCollection(r, 1);
    expect(sheetUp(r)).toBe(true);
    fireEvent.press(r.getByLabelText(t.collections.done));
    await settle();
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(isFav(1)).toBe(false);

    mockGate.held = true;
    await favoriteFromBar(r, 1);
    expect(isFav(1)).toBe(false);
    fireEvent.press(r.getByLabelText(t.verse.moreActions));
    await settle(5);
    fireEvent.press(r.getByLabelText(t.collections.addAction));
    await settle();
    expect(sheetUp(r)).toBe(false);

    await release();
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });

  it('control: the sheet over the deleted favorite, then «Agregar a colección» on the same verse: favorited on demand, the sheet opens', async () => {
    mockFavRows = [fav(1)];
    const r = await mountReader();
    mockGate.held = true;
    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    await addToCollection(r, 1);
    expect(sheetUp(r)).toBe(true);
    await release();
    expect(sheetUp(r)).toBe(false);

    await addToCollection(r, 1);
    expect(isFav(1)).toBe(true);
    expect(sheetUp(r)).toBe(true);
    r.unmount();
  });
});
