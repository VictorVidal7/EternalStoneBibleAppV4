/**
 * R9-728 — in the reader, a reference link inside a user-highlighted verse
 * was drawn in `primaryDark` over the highlight's FIXED swatch, and did not
 * reach 4.5:1 (Océano light: blue 4.32, purple 3.17, pink 3.39, red 3.51; it
 * failed in every theme, the swatches being fixed). Now, over a highlight, the
 * link takes `onHighlight` — the ink the verse text already uses over a
 * swatch — and keeps its underline as what tells it apart.
 *
 * Lo REAL: the whole reader screen under the real `ThemeProvider` (driven by
 * its own setters over the AsyncStorage mock, every colour theme in light and
 * dark, and high contrast), the real reader palettes (`resolveReaderTheme`,
 * every reading theme), the real `HighlightService` over an in-memory
 * `highlights` table, the real `linkifyReferences`, and `contrastRatio`.
 * Lo sustituido: the bible SQLite layer, the sync engine, the reader's other
 * sheets, `KaraokeText` (a pass-through: it renders its children when no word
 * is being spoken, which is the case here), and the contexts this does not
 * read.
 */
import {act, render} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';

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
var mockReaderTheme = 'system';

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    // Verse v cites «Juan 1:v»: one link per verse, each findable by text.
    getChapter: jest.fn(async (_b: number, ch: number) =>
      [1, 2, 3, 4, 5, 6, 7, 8].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `Mira Juan 1:${v} y sigue`,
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
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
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
  const fakeDb = {
    async executeSql(sql: string, params: unknown[] = []) {
      const out = (rows: Row[]) => ({
        rows: {length: rows.length, _array: rows},
      });
      if (sql.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
        return out(
          mockRows.filter(
            r => r.book_id === params[0] && r.chapter === params[1],
          ),
        );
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
  const value = {isPremium: true};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  return {
    ...actual,
    useReaderPreferences: () => ({
      preferences: {
        ...actual.DEFAULT_READER_PREFERENCES,
        theme: mockReaderTheme,
      },
      hydrated: true,
    }),
  };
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
    KaraokeText: ({children, text}: {children?: unknown; text: string}) =>
      children ?? text,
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
import {HighlightColor} from '../src/lib/highlights';
import {
  ThemeProvider,
  useTheme,
  colorThemes,
  type ColorTheme,
} from '../src/hooks/useTheme';
import {READER_THEME_ORDER} from '../src/styles/readerThemes';
import {contrastRatio} from '../src/lib/a11y/contrast';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

const SWATCHES = Object.values(HighlightColor);

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

let theme: ReturnType<typeof useTheme> | null = null;
function Grab() {
  theme = useTheme();
  return null;
}

function Screen() {
  return (
    <ThemeProvider>
      <Grab />
      <ChapterReader />
    </ThemeProvider>
  );
}

/**
 * Every link (verse v, swatch SWATCHES[v-1]) under the current theme: the
 * pairs below 4.5:1, and any link that lost its underline.
 */
function measure(r: ReturnType<typeof render>, label: string): string[] {
  const out: string[] = [];
  SWATCHES.forEach((swatch, i) => {
    const link = r.getByText(`Juan 1:${i + 1}`);
    const style = StyleSheet.flatten(link.props.style);
    const ratio = contrastRatio(style.color, swatch);
    if (ratio < 4.5) {
      out.push(`${label} ${style.color} on ${swatch}=${ratio.toFixed(2)}`);
    }
    if (style.textDecorationLine !== 'underline') {
      out.push(`${label} ${swatch}: no underline`);
    }
  });
  return out;
}

beforeEach(() => {
  mockReaderTheme = 'system';
  mockRows = SWATCHES.map((color, i) => ({
    id: `highlight_John:3:${i + 1}_1`,
    verse_id: `John:3:${i + 1}`,
    book_id: 'John',
    chapter: 3,
    verse: i + 1,
    color,
    category: null,
    note: null,
    created_at: 1000,
    updated_at: 2000,
  }));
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

describe('R9-728 — a reference link over a highlight reaches 4.5:1', () => {
  it('every swatch x every app theme (light, dark, high contrast), reader on «system»', async () => {
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    await act(async () => {
      await theme!.setHighContrast(false);
    });
    for (const ct of Object.keys(colorThemes) as ColorTheme[]) {
      for (const mode of ['light', 'dark'] as const) {
        await act(async () => {
          await theme!.setColorTheme(ct);
          await theme!.setThemeMode(mode);
        });
        await settle(3);
        expect({ct: theme!.colorTheme, dark: theme!.isDark}).toEqual({
          ct,
          dark: mode === 'dark',
        });
        under.push(...measure(r, `${ct}/${mode}`));
      }
    }
    await act(async () => {
      await theme!.setHighContrast(true);
    });
    await settle(3);
    under.push(...measure(r, 'highContrast'));
    expect(under).toEqual([]);
    r.unmount();
  });

  it('every swatch x every reading theme (Océano light underneath)', async () => {
    const r = render(<Screen />);
    await settle();
    await act(async () => {
      await theme!.setHighContrast(false);
      await theme!.setColorTheme('ocean');
      await theme!.setThemeMode('light');
    });
    await settle(3);
    const under: string[] = [];
    for (const rt of READER_THEME_ORDER) {
      mockReaderTheme = rt;
      r.rerender(<Screen />);
      await settle(3);
      under.push(...measure(r, `reader:${rt}`));
    }
    expect(under).toEqual([]);
    r.unmount();
  });
});
