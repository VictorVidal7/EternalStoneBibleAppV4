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
 * Lo sustituido: the bible SQLite layer, the sync engine (the audio engine is a
 * stub value whose word boundary the REAL `KaraokeText` reads), the reader's
 * other sheets, and the contexts this does not read.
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
// eslint-disable-next-line no-var
var mockAudioIdx = -1;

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

// The icon renders as a findable node (testID `icon-<name>`) carrying its
// colour (`iconColor`): the speaker icon is what still marks the verse being
// read over a highlight, and its ink is measured against the swatch.
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({name, color}: {name: string; color?: string}) =>
    require('react').createElement(require('react-native').View, {
      testID: `icon-${name}`,
      iconColor: color,
    }),
}));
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
// eslint-disable-next-line no-var
var mockKaraokeChar = -1;
// eslint-disable-next-line no-var
var mockAudio: Record<string, unknown> | null = null;
function mockAudioValue() {
  mockAudio ??= {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    // mockAudioIdx >= 0: the engine voices verse mockAudioIdx + 1 of THIS
    // chapter (its queue is bound to Juan 3, so the reader lights it).
    get state() {
      return {
        isPlaying: mockAudioIdx >= 0,
        currentVerseIndex: Math.max(mockAudioIdx, 0),
        contentVersionId: null,
      };
    },
    // mockKaraokeChar >= 0: the engine reports a word boundary at that char
    // of the voiced verse, so the REAL KaraokeText lights that word.
    subscribeToBoundary: (cb: (b: unknown) => void) => {
      if (mockKaraokeChar >= 0) {
        cb({verseIndex: mockAudioIdx, charIndex: mockKaraokeChar});
      }
      return () => undefined;
    },
    isVisible: false,
    verses: [{book: 'Juan', chapter: 3, verse: 1, text: 'x'}],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return mockAudio;
}
jest.mock('../src/features/audio/context/AudioPlayerContext', () => ({
  ...jest.requireActual('../src/features/audio/context/AudioPlayerContext'),
  useAudioPlayer: () => mockAudioValue(),
}));
jest.mock('@/features/audio', () => ({
  ...jest.requireActual('../src/features/audio'),
  useAudioPlayer: () => mockAudioValue(),
  getLastPosition: jest.fn(async () => null),
}));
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
import {contrastRatio, parseHexColor, type RGB} from '../src/lib/a11y/contrast';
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

/**
 * The verse text and number around a link: the verse text is the nearest host
 * Text above the link with a `fontSize`; the number is its bold child.
 */
const isHostText = (n: {type: unknown}) => n.type === 'Text';

function verseParts(r: ReturnType<typeof render>, v: number) {
  const link = r.getByText(`Juan 1:${v}`);
  let n = link.parent;
  while (n && !(isHostText(n) && StyleSheet.flatten(n.props.style)?.fontSize)) {
    n = n.parent;
  }
  const verseText = n!;
  const number = verseText.findAll(
    c =>
      isHostText(c) && StyleSheet.flatten(c.props.style)?.fontWeight === '700',
  )[0];
  return {
    link,
    textColor: StyleSheet.flatten(verseText.props.style).color as string,
    numberColor: StyleSheet.flatten(number.props.style).color as string,
  };
}

describe('R9-728 vecino — the verse being read aloud over a highlight', () => {
  afterEach(() => {
    mockAudioIdx = -1;
  });

  it('text and number reach 4.5:1 on every swatch x every reading theme, and the speaker icon still marks it', async () => {
    const r = render(<Screen />);
    await settle();
    await act(async () => {
      await theme!.setHighContrast(false);
      await theme!.setColorTheme('ocean');
      await theme!.setThemeMode('light');
    });
    await settle(3);
    const under: string[] = [];
    const unmarked: string[] = [];
    for (const rt of ['system', ...READER_THEME_ORDER]) {
      mockReaderTheme = rt;
      for (let i = 0; i < SWATCHES.length; i++) {
        mockAudioIdx = i;
        r.rerender(<Screen />);
        await settle(3);
        const {link, textColor, numberColor} = verseParts(r, i + 1);
        for (const [what, c] of [
          ['text', textColor],
          ['number', numberColor],
        ]) {
          const ratio = contrastRatio(c, SWATCHES[i]);
          if (ratio < 4.5) {
            under.push(
              `${rt} ${what} ${c} on ${SWATCHES[i]}=${ratio.toFixed(2)}`,
            );
          }
        }
        // The read marker: exactly one speaker icon on screen, and the
        // smallest subtree holding it also holds THIS verse's link and no
        // other verse's.
        const icons = r.queryAllByTestId('icon-volume-high');
        let row = icons[0]?.parent ?? null;
        while (row && !row.findAll(c => c === link).length) {
          row = row.parent;
        }
        const other = `Juan 1:${i === 0 ? 2 : 1}`;
        if (
          icons.length !== 1 ||
          !row ||
          row.findAll(c => isHostText(c) && c.props.children === other).length
        ) {
          unmarked.push(`${rt} verse ${i + 1}: icons=${icons.length}`);
        }
      }
    }
    expect(under).toEqual([]);
    expect(unmarked).toEqual([]);
    r.unmount();
  });
});

/** `#RRGGBB` or `#RRGGBBAA` laid over a solid `#RRGGBB` ground. */
function over(fg: string, ground: string): RGB {
  const a = fg.length === 9 ? parseInt(fg.slice(7, 9), 16) / 255 : 1;
  const f = parseHexColor(fg.slice(0, 7));
  const g = parseHexColor(ground);
  const mix = (x: number, y: number) => Math.round(x * a + y * (1 - a));
  return {r: mix(f.r, g.r), g: mix(f.g, g.g), b: mix(f.b, g.b)};
}

describe('R9-728 vecino — the read marker and the karaoke word over a highlight', () => {
  afterEach(() => {
    mockAudioIdx = -1;
    mockKaraokeChar = -1;
  });

  it('the speaker icon reaches 3:1 (WCAG 1.4.11) and the spoken word 4.5:1, still told apart, on every swatch x every reading theme', async () => {
    const r = render(<Screen />);
    await settle();
    await act(async () => {
      await theme!.setHighContrast(false);
      await theme!.setColorTheme('ocean');
      await theme!.setThemeMode('light');
    });
    await settle(3);
    const under: string[] = [];
    for (const rt of ['system', ...READER_THEME_ORDER]) {
      mockReaderTheme = rt;
      for (let i = 0; i < SWATCHES.length; i++) {
        const swatch = SWATCHES[i];
        mockAudioIdx = i;
        mockKaraokeChar = 0; // «Mira», the verse's first word
        r.rerender(<Screen />);
        await settle(3);
        const icons = r.queryAllByTestId('icon-volume-high');
        const iconColor = icons[0]?.props.iconColor as string | undefined;
        const iconRatio = iconColor ? contrastRatio(iconColor, swatch) : 0;
        if (icons.length !== 1 || iconRatio < 3) {
          under.push(
            `${rt} icon ${iconColor} on ${swatch}=${iconRatio.toFixed(2)}`,
          );
        }
        // The lit word: its own Text (the real KaraokeText splits the verse
        // around it); its ink is its own colour or the verse text's.
        const word = r.getByText('Mira');
        let verseText = word.parent;
        while (
          verseText &&
          !(
            isHostText(verseText) &&
            StyleSheet.flatten(verseText.props.style)?.fontSize
          )
        ) {
          verseText = verseText.parent;
        }
        const ws = StyleSheet.flatten(word.props.style) ?? {};
        const ink = (ws.color ??
          StyleSheet.flatten(verseText!.props.style).color) as string;
        const ground = ws.backgroundColor
          ? over(ws.backgroundColor as string, swatch)
          : parseHexColor(swatch);
        const wordRatio = contrastRatio(ink, ground);
        if (wordRatio < 4.5) {
          under.push(
            `${rt} word ${ink} on ${String(ws.backgroundColor)}/${swatch}=${wordRatio.toFixed(2)}`,
          );
        }
        // Told apart from the rest of the verse: an underline, or a ground
        // that visibly differs from the swatch (>= 1.5:1 between them).
        const marked =
          ws.textDecorationLine === 'underline' ||
          contrastRatio(ground, swatch) >= 1.5;
        if (!marked) {
          under.push(`${rt} word on ${swatch}: not told apart`);
        }
      }
    }
    expect(under).toEqual([]);
    r.unmount();
  });
});

describe('a reference link is announced as a link', () => {
  it('with and without a highlight underneath', async () => {
    const roles = async () => {
      const r = render(<Screen />);
      await settle();
      const out = SWATCHES.map(
        (_s, i) => r.getByText(`Juan 1:${i + 1}`).props.accessibilityRole,
      );
      r.unmount();
      return out;
    };
    const highlighted = await roles();
    mockRows = [];
    const plain = await roles();
    expect({highlighted, plain}).toEqual({
      highlighted: SWATCHES.map(() => 'link'),
      plain: SWATCHES.map(() => 'link'),
    });
  });
});
