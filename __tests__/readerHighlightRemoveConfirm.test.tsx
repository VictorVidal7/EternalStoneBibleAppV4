/**
 * R9-562 — the ✕ of the reader's colour picker removed the highlight ROW, and
 * the highlight's note and category live in that row: both went at the first
 * tap, with no confirm and no undo (measured in S138, Marcos 2:5 and 2:3).
 * Now, when a selected highlight carries a note or a category, the ✕ asks and
 * names what goes with it; a bare colour still goes in one tap.
 *
 * Lo REAL: the whole reader screen, the real `HighlightService` (over an
 * in-memory `highlights` table behind `executeSql`) and the real
 * `ConfirmDialog`. Lo sustituido: the bible SQLite layer, the sync engine (a
 * spy), the reader's other sheets, and the contexts this does not read.
 */
import {act, fireEvent, render} from '@testing-library/react-native';

type Row = {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};

// eslint-disable-next-line no-var
var mockRows: Row[] = [];
// eslint-disable-next-line no-var
var mockQueueDelete: jest.Mock;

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
    getFavorites: jest.fn(async () => []),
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
  };
  return {getSyncEngine: () => engine};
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
jest.mock('@context/ServicesContext', () => {
  const {HighlightService} = jest.requireActual(
    '../src/lib/highlights/HighlightService',
  );
  // The `highlights` table: the three statements the reader's paths run.
  const fakeDb = {
    async executeSql(sql: string, params: unknown[] = []) {
      const out = (rows: Row[]) => ({
        rows: {length: rows.length, _array: rows},
      });
      if (sql.startsWith('SELECT * FROM highlights WHERE verse_id')) {
        return out(mockRows.filter(r => r.verse_id === params[0]));
      }
      if (sql.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
        return out(
          mockRows.filter(
            r => r.book_id === params[0] && r.chapter === params[1],
          ),
        );
      }
      if (sql.startsWith('DELETE FROM highlights WHERE verse_id')) {
        mockRows = mockRows.filter(r => r.verse_id !== params[0]);
        return out([]);
      }
      return out([]);
    },
  };
  const value = {
    achievementService: null,
    highlightService: new HighlightService(fakeDb),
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
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;

function row(verse: number, extra: Partial<Row> = {}): Row {
  return {
    id: `highlight_John:3:${verse}_1`,
    verse_id: `John:3:${verse}`,
    book_id: 'John',
    chapter: 3,
    verse,
    color: '#FFF176',
    category: null,
    note: null,
    created_at: 1000,
    updated_at: 2000,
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

/** Mounts the reader on Juan 3, selects the given verses, opens the picker. */
async function openPicker(selected: number[] = [1]) {
  const r = render(<ChapterReader />);
  await settle();
  for (const n of selected) {
    fireEvent.press(
      r.getByLabelText(
        t.verse.verseA11yLabel
          .replace('{{n}}', String(n))
          .replace('{{text}}', `texto 3:${n}`),
      ),
    );
    await settle(5);
  }
  fireEvent.press(r.getByText(t.verse.highlight));
  await settle(5);
  return r;
}

const hasRow = (verse: number) =>
  mockRows.some(r => r.verse_id === `John:3:${verse}`);

beforeEach(() => {
  mockRows = [];
  mockQueueDelete.mockClear();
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

describe('R9-562 — the picker ✕ does not take a note or a category without asking', () => {
  it('a highlight with a note and a category: the ✕ asks first, and only «Eliminar» removes it', async () => {
    mockRows = [row(1, {note: 'lo que escribí', category: 'promise'})];
    const r = await openPicker();

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();
    // Nothing removed yet: the row (with its note) is still there, and no
    // tombstone went to the queue.
    expect(hasRow(1)).toBe(true);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    // The confirm names what goes with it.
    expect(r.getByText(/lo que escribí/)).toBeTruthy();
    expect(
      r.getByText(new RegExp(t.highlights.categories.promise)),
    ).toBeTruthy();

    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(hasRow(1)).toBe(false);
    expect(mockQueueDelete).toHaveBeenCalledTimes(1);
    expect(mockQueueDelete).toHaveBeenCalledWith(
      'highlights',
      'John:3:1',
      expect.objectContaining({note: 'lo que escribí'}),
    );
    r.unmount();
  });

  it('«Cancelar» keeps the highlight, the selection and the picker', async () => {
    mockRows = [row(1, {note: 'lo que escribí'})];
    const r = await openPicker();

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();
    fireEvent.press(r.getByText(t.cancel));
    await settle();

    expect(hasRow(1)).toBe(true);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    // Still the picker of the same selection.
    expect(r.getByLabelText(t.verse.removeHighlight)).toBeTruthy();
    r.unmount();
  });

  it('two selected verses with a note: one confirm for both, nothing removed before it', async () => {
    mockRows = [row(1, {note: 'uno'}), row(2, {category: 'prayer'}), row(3)];
    const r = await openPicker([1, 2, 3]);

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();
    expect(mockRows).toHaveLength(3);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    expect(
      r.getByText(t.highlights.deleteLosesMany.replace('{{count}}', '2')),
    ).toBeTruthy();

    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(mockRows).toHaveLength(0);
    expect(mockQueueDelete).toHaveBeenCalledTimes(3);
    r.unmount();
  });

  it('a bare colour (no note, no category) still goes in one tap', async () => {
    mockRows = [row(1)];
    const r = await openPicker();

    fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
    await settle();
    expect(hasRow(1)).toBe(false);
    expect(mockQueueDelete).toHaveBeenCalledWith(
      'highlights',
      'John:3:1',
      expect.anything(),
    );
    expect(r.queryByText(t.delete)).toBeNull();
    r.unmount();
  });
});
