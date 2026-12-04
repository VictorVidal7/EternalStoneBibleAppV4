/**
 * R9-671 (M7) — a favorite in collections and WITHOUT a note. The R9-658
 * tests seed a note (with or without a collection), so the collections line
 * of `favoriteRemovalLosses` was unguarded: dropping it left them green, and
 * the reader heart would again take the favorite out of the user's
 * collections in one tap. Here the favorite has only its collections.
 *
 * Lo REAL: the whole reader screen, the real `FavoritesProvider` (over an
 * in-memory `favorites` table), the real `favoriteRemovalLosses` and the real
 * `ConfirmDialog`. Lo sustituido: the bible SQLite layer, the sync engine (a
 * spy), the reader's other sheets, and the contexts this does not read.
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
// eslint-disable-next-line no-var
var mockQueueDelete: jest.Mock;
// eslint-disable-next-line no-var
var mockToastInfo: jest.Mock;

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
    removeFavorite: jest.fn(async (id: string) => {
      mockFavRows = mockFavRows.filter(f => f.id !== id);
    }),
    getFavoriteById: jest.fn(
      async (id: string) => mockFavRows.find(f => f.id === id) ?? null,
    ),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  mockQueueDelete = jest.fn();
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: (...a: unknown[]) => mockQueueDelete(...a),
    intend: jest.fn(async () => undefined),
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
  mockToastInfo = jest.fn();
  const value = {
    info: (...a: unknown[]) => mockToastInfo(...a),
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
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {
  FavoritesProvider,
  favoriteRemovalLosses,
} from '../src/context/FavoritesContext';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;

function fav(extra: Partial<FavRow> = {}): FavRow {
  return {
    id: 'fav_1',
    verseId: 'John_3_1',
    book: 'John',
    chapter: 3,
    verse: 1,
    text: 'texto 3:1',
    category: 'other',
    rating: 5,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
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

const hasFav = () => mockFavRows.some(f => f.id === 'fav_1');

beforeEach(() => {
  mockFavRows = [];
  mockQueueDelete.mockClear();
  mockToastInfo.mockClear();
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

const collectionsLine = t.favorites.deleteLosesCollections.replace(
  '{{collections}}',
  'Promesas, Consuelo',
);
const noteLineStart = t.favorites.deleteLosesNote.split('{{note}}')[0];

describe('R9-671 (M7) — collections and no note: the heart still asks', () => {
  it('names the collections (and no note line) for a note-less or blank-note favorite', () => {
    expect(
      favoriteRemovalLosses({tags: ['Promesas', 'Consuelo']}, t.favorites),
    ).toBe(collectionsLine);
    expect(
      favoriteRemovalLosses(
        {note: '   ', tags: ['Promesas', 'Consuelo']},
        t.favorites,
      ),
    ).toBe(collectionsLine);
  });

  it('the reader heart asks first, names the collections, and only «Eliminar» removes', async () => {
    mockFavRows = [fav({tags: ['Promesas', 'Consuelo']})];
    const r = await mountReader();

    fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
    await settle();
    // Nothing removed yet, no tombstone queued, no toast.
    expect(hasFav()).toBe(true);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    expect(mockToastInfo).not.toHaveBeenCalled();
    const message = r.getByText(new RegExp(t.favorites.deleteMessage));
    expect(message.props.children).toContain(collectionsLine);
    expect(message.props.children).not.toContain(noteLineStart);

    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(hasFav()).toBe(false);
    expect(mockQueueDelete).toHaveBeenCalledTimes(1);
    expect(mockQueueDelete).toHaveBeenCalledWith(
      'favorites',
      'fav_1',
      expect.objectContaining({tags: ['Promesas', 'Consuelo']}),
    );
    expect(mockToastInfo).toHaveBeenCalledWith(t.verse.removedFromFavorites);
    r.unmount();
  });
});
