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
import {act, fireEvent, render} from '@testing-library/react-native';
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

// mockParams.verse: the verse the reader was opened at («you arrived here»).
// eslint-disable-next-line no-var
var mockParams: Record<string, string> = {book: 'Juan', chapter: '3'};
jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => mockParams,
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
// mockWithCompanion: a second installed version (KJV), so side by side has a
// companion to show.
// eslint-disable-next-line no-var
var mockWithCompanion = false;
jest.mock('@hooks/useBibleVersion', () => {
  const rvr = {
    id: 'RVR1960',
    language: 'es',
    name: 'RVR1960',
    abbreviation: 'RVR1960',
  };
  const both = [
    rvr,
    {id: 'KJV', language: 'en', name: 'KJV', abbreviation: 'KJV'},
  ];
  const none: unknown[] = [];
  const value = {
    selectedVersion: rvr,
    get availableVersions() {
      return mockWithCompanion ? both : none;
    },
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
import {
  READER_THEME_ORDER,
  resolveReaderTheme,
  type ReaderTheme,
} from '../src/styles/readerThemes';
import {contrastRatio, parseHexColor, type RGB} from '../src/lib/a11y/contrast';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  READER_SIDE_BY_SIDE_KEY,
  READER_DUAL_LAYOUT_KEY,
} from '../src/hooks/useReaderDualPrefs';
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

/** `#RGB`, `#RRGGBB`, `#RRGGBBAA` or `rgba(r, g, b, a)` as channels + alpha. */
function rgba(c: string): RGB & {a: number} {
  const m = c.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const [r, g, b, a = '1'] = m[1].split(',').map(s => s.trim());
    return {r: +r, g: +g, b: +b, a: +a};
  }
  if (c.length === 9) {
    return {...parseHexColor(c.slice(0, 7)), a: parseInt(c.slice(7), 16) / 255};
  }
  return {...parseHexColor(c), a: 1};
}

/** `fg` (any alpha) laid over a solid ground. */
function layer(fg: string, ground: RGB): RGB {
  const f = rgba(fg);
  const mix = (x: number, y: number) => Math.round(x * f.a + y * (1 - f.a));
  return {r: mix(f.r, ground.r), g: mix(f.g, ground.g), b: mix(f.b, ground.b)};
}

type Node = {parent: Node | null; type: unknown; props: {style?: unknown}};

/**
 * What a node is painted on: every HOST ancestor's background (a composite
 * repeats its host's style) from the nearest opaque one inwards, composed
 * (the screen's reading ground, then the row's `verseBeingRead` tint).
 */
function groundOf(node: Node): RGB {
  const layers: string[] = [];
  let n = node.parent;
  while (n) {
    const bg =
      typeof n.type === 'string'
        ? StyleSheet.flatten(n.props?.style as {backgroundColor?: string})
            ?.backgroundColor
        : undefined;
    if (bg && bg !== 'transparent') {
      layers.unshift(bg);
      if (rgba(bg).a === 1) break;
    }
    n = n.parent;
  }
  return layers.reduce<RGB>((g, c) => layer(c, g), {r: 255, g: 255, b: 255});
}

const hex = (c: RGB) =>
  '#' + [c.r, c.g, c.b].map(x => x.toString(16).padStart(2, '0')).join('');

describe('R9-728 vecino — the verse being read aloud and its karaoke word, no highlight', () => {
  afterEach(() => {
    mockAudioIdx = -1;
    mockKaraokeChar = -1;
  });

  async function measureRead(r: ReturnType<typeof render>, label: string) {
    const out: string[] = [];
    mockAudioIdx = 0;
    mockKaraokeChar = 0; // «Mira», the verse's first word
    r.rerender(<Screen />);
    await settle(3);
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
    const ground = groundOf(verseText as unknown as Node);
    const textInk = StyleSheet.flatten(verseText!.props.style).color as string;
    const textRatio = contrastRatio(layer(textInk, ground), ground);
    if (textRatio < 4.5) {
      out.push(
        `${label} text ${textInk} on ${hex(ground)}=${textRatio.toFixed(2)}`,
      );
    }
    const number = verseText!.findAll(
      c =>
        isHostText(c) &&
        StyleSheet.flatten(c.props.style)?.fontWeight === '700',
    )[0];
    const numberInk = StyleSheet.flatten(number.props.style).color as string;
    const numberRatio = contrastRatio(layer(numberInk, ground), ground);
    if (numberRatio < 4.5) {
      out.push(
        `${label} number ${numberInk} on ${hex(ground)}=${numberRatio.toFixed(2)}`,
      );
    }
    const ws = StyleSheet.flatten(word.props.style) ?? {};
    const wordInk = (ws.color as string | undefined) ?? textInk;
    const wordGround = ws.backgroundColor
      ? layer(ws.backgroundColor as string, ground)
      : ground;
    const wordRatio = contrastRatio(layer(wordInk, wordGround), wordGround);
    if (wordRatio < 4.5) {
      out.push(
        `${label} word ${wordInk} on ${String(ws.backgroundColor)}/${hex(ground)}=${wordRatio.toFixed(2)}`,
      );
    }
    // Told apart from the rest of the verse: an underline, or a ground that
    // visibly differs from the row's (>= 1.5:1 between them).
    const apart = contrastRatio(wordGround, ground);
    if (ws.textDecorationLine !== 'underline' && apart < 1.5) {
      out.push(
        `${label} word not told apart (${hex(wordGround)} vs ${hex(ground)}=${apart.toFixed(2)})`,
      );
    }
    // Control (revisor 14 on L4): with NO highlight, the over-highlight
    // branch must not apply — the word's tint keeps the reading theme's
    // `audioHighlight` (never no tint), and so does the speaker icon wherever
    // that gold reaches 3:1 on the row (never `onHighlight`). Where it does
    // not, R9-755 swaps it for an ink that does (measured below).
    const expected = resolveReaderTheme(
      theme!.colors,
      mockReaderTheme as ReaderTheme,
      theme!.isDark,
    );
    const icons = r.queryAllByTestId('icon-volume-high');
    const iconColor = icons[0]?.props.iconColor;
    const goldReads =
      contrastRatio(layer(expected.audioHighlight, ground), ground) >= 3;
    if (
      icons.length !== 1 ||
      (goldReads && iconColor !== expected.audioHighlight)
    ) {
      out.push(
        `${label} icon ${String(iconColor)} (x${icons.length}) != ${expected.audioHighlight}`,
      );
    }
    if (ws.backgroundColor !== expected.audioHighlight + '4D') {
      out.push(
        `${label} word tint ${String(ws.backgroundColor)} != ${expected.audioHighlight}4D`,
      );
    }
    return out;
  }

  it('reach 4.5:1 and the word is told apart, on every reading theme (and «system» under every app theme)', async () => {
    mockRows = [];
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    mockReaderTheme = 'system';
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
        under.push(...(await measureRead(r, `system ${ct}/${mode}`)));
      }
    }
    await act(async () => {
      await theme!.setHighContrast(true);
    });
    await settle(3);
    under.push(...(await measureRead(r, 'system highContrast')));
    await act(async () => {
      await theme!.setHighContrast(false);
      await theme!.setColorTheme('ocean');
      await theme!.setThemeMode('light');
    });
    await settle(3);
    for (const rt of READER_THEME_ORDER.filter(t => t !== 'system')) {
      mockReaderTheme = rt;
      under.push(...(await measureRead(r, rt)));
    }
    expect(under).toEqual([]);
    r.unmount();
  });
});

/**
 * Runs `each(label)` under the 40 reading surfaces: «system» under every app
 * colour theme in light and dark (32), «system» under high contrast, and the
 * seven reading palettes (Océano light underneath).
 */
async function everyReadingSurface(
  r: ReturnType<typeof render>,
  each: (label: string) => Promise<void>,
) {
  mockReaderTheme = 'system';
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
      await each(`system ${ct}/${mode}`);
    }
  }
  await act(async () => {
    await theme!.setHighContrast(true);
  });
  await settle(3);
  await each('system highContrast');
  await act(async () => {
    await theme!.setHighContrast(false);
    await theme!.setColorTheme('ocean');
    await theme!.setThemeMode('light');
  });
  await settle(3);
  for (const rt of READER_THEME_ORDER.filter(t => t !== 'system')) {
    mockReaderTheme = rt;
    r.rerender(<Screen />);
    await settle(3);
    await each(rt);
  }
}

describe('R9-756 — an idle verse number and its reference link reach 4.5:1', () => {
  it('on the quiet row (no highlight, not selected, not read), every one of the 40 reading surfaces', async () => {
    mockRows = [];
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    let count = 0;
    let keptAccent = 0;
    await everyReadingSurface(r, async label => {
      count++;
      const {link, numberColor} = verseParts(r, 2);
      const ground = groundOf(link as unknown as Node);
      const linkInk = StyleSheet.flatten(link.props.style).color as string;
      // Control (revisor revK, S199): the accent is kept wherever it reads —
      // the theme's `primary`, not a darker or neutral ink, wherever
      // `primary` itself reaches 4.5:1 on the row.
      const palette = resolveReaderTheme(
        theme!.colors,
        mockReaderTheme as ReaderTheme,
        theme!.isDark,
      );
      const primaryReads =
        contrastRatio(layer(palette.primary, ground), ground) >= 4.5;
      if (primaryReads) keptAccent++;
      for (const [what, ink] of [
        ['number', numberColor],
        ['link', linkInk],
      ]) {
        const ratio = contrastRatio(layer(ink, ground), ground);
        if (ratio < 4.5) {
          under.push(
            `${label} ${what} ${ink} on ${hex(ground)}=${ratio.toFixed(2)}`,
          );
        }
        if (primaryReads && ink !== palette.primary) {
          under.push(`${label} ${what} ${ink} != primary ${palette.primary}`);
        }
      }
    });
    expect(count).toBe(40);
    expect(keptAccent).toBeGreaterThan(0);
    expect(under).toEqual([]);
    r.unmount();
  });
});

describe('R9-755 — the verse being read, no highlight, is marked by an icon that reaches 3:1', () => {
  afterEach(() => {
    mockAudioIdx = -1;
  });

  it('with no word reported by the voice engine, every one of the 40 reading surfaces', async () => {
    mockRows = [];
    // No word boundary: the underlined karaoke word depends on the engine,
    // so the speaker icon is the one mark of the verse being read.
    mockKaraokeChar = -1;
    mockAudioIdx = 0;
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    let count = 0;
    await everyReadingSurface(r, async label => {
      count++;
      const expected = resolveReaderTheme(
        theme!.colors,
        mockReaderTheme as ReaderTheme,
        theme!.isDark,
      );
      const icons = r.queryAllByTestId('icon-volume-high');
      const ink = icons[0]?.props.iconColor as string | undefined;
      // The icon's ink comes from the reading theme (no fixed colour).
      const themeInks = [
        expected.audioHighlight,
        expected.primary,
        expected.primaryDark,
        expected.text,
      ];
      if (icons.length !== 1 || !ink || !themeInks.includes(ink)) {
        under.push(`${label} icon ${String(ink)} (x${icons.length})`);
        return;
      }
      // Its real ground: the reading ground with the row's tint on top.
      const ground = groundOf(icons[0] as unknown as Node);
      const ratio = contrastRatio(layer(ink, ground), ground);
      if (ratio < 3) {
        under.push(
          `${label} icon ${ink} on ${hex(ground)}=${ratio.toFixed(2)}`,
        );
      }
      // Control (revisor revK, S199): the colour is kept wherever it reads —
      // the gold wherever it reaches 3:1 on the row; else the theme's
      // `primary` wherever that reaches 4.5:1 (the accent ink of R9-756).
      const reads = (c: string, min: number) =>
        contrastRatio(layer(c, ground), ground) >= min;
      const keep = reads(expected.audioHighlight, 3)
        ? expected.audioHighlight
        : reads(expected.primary, 4.5)
          ? expected.primary
          : null;
      if (keep && ink !== keep) {
        under.push(`${label} icon ${ink} != ${keep}`);
      }
    });
    expect(count).toBe(40);
    expect(under).toEqual([]);
    r.unmount();
  });
});

/** Verse v's bold number (a tap on it reaches the row's own onPress). */
function numberNode(r: ReturnType<typeof render>, v: number) {
  let n = r.getByText(`Juan 1:${v}`).parent;
  while (n && !(isHostText(n) && StyleSheet.flatten(n.props.style)?.fontSize)) {
    n = n.parent;
  }
  return n!.findAll(
    c =>
      isHostText(c) && StyleSheet.flatten(c.props.style)?.fontWeight === '700',
  )[0];
}

describe('R9-756 vecino — the selected row and the «you arrived here» row', () => {
  afterEach(() => {
    mockParams = {book: 'Juan', chapter: '3'};
  });

  /**
   * Verse v's number, link and (if selected) text on the row's own composed
   * ground: each at 4.5:1, and the theme's colour kept wherever it reads —
   * the accent (`primary`) for number and link, `primaryDark` (else
   * `primary`) for the selected text.
   */
  function measureRow(
    r: ReturnType<typeof render>,
    v: number,
    label: string,
    selected: boolean,
    out: string[],
    kept: {accent: number; text: number},
  ) {
    const {link, textColor, numberColor} = verseParts(r, v);
    const ground = groundOf(link as unknown as Node);
    const palette = resolveReaderTheme(
      theme!.colors,
      mockReaderTheme as ReaderTheme,
      theme!.isDark,
    );
    const reads = (c: string) => contrastRatio(layer(c, ground), ground) >= 4.5;
    const linkInk = StyleSheet.flatten(link.props.style).color as string;
    const accent = reads(palette.primary) ? palette.primary : null;
    const parts: [string, string, string | null][] = [
      ['number', numberColor, accent],
      ['link', linkInk, accent],
    ];
    if (selected) {
      parts.push([
        'text',
        textColor,
        reads(palette.primaryDark)
          ? palette.primaryDark
          : reads(palette.primary)
            ? palette.primary
            : null,
      ]);
    }
    for (const [what, ink, keep] of parts) {
      const ratio = contrastRatio(layer(ink, ground), ground);
      if (ratio < 4.5) {
        out.push(
          `${label} v${v} ${what} ${ink} on ${hex(ground)}=${ratio.toFixed(2)}`,
        );
      }
      if (keep) {
        if (what === 'text') kept.text++;
        else kept.accent++;
        if (ink !== keep) {
          out.push(`${label} v${v} ${what} ${ink} != ${keep}`);
        }
      }
    }
    // The row really is tinted (else this measured the reading ground).
    if (hex(ground) === palette.background.toLowerCase()) {
      out.push(`${label} v${v} row not tinted`);
    }
  }

  it('arrived (verse 3), not selected: number and link, every one of the 40 reading surfaces', async () => {
    mockRows = [];
    mockParams = {book: 'Juan', chapter: '3', verse: '3'};
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    const kept = {accent: 0, text: 0};
    let count = 0;
    await everyReadingSurface(r, async label => {
      count++;
      measureRow(r, 3, label, false, under, kept);
    });
    expect(count).toBe(40);
    expect(kept.accent).toBeGreaterThan(0);
    expect(under).toEqual([]);
    r.unmount();
  });

  it('selected (verse 2) and selected + arrived (verse 3): number, link and text, every one of the 40 reading surfaces', async () => {
    mockRows = [];
    mockParams = {book: 'Juan', chapter: '3', verse: '3'};
    const r = render(<Screen />);
    await settle();
    fireEvent.press(numberNode(r, 2));
    fireEvent.press(numberNode(r, 3));
    await settle(3);
    const under: string[] = [];
    const kept = {accent: 0, text: 0};
    let count = 0;
    await everyReadingSurface(r, async label => {
      count++;
      measureRow(r, 2, label, true, under, kept);
      measureRow(r, 3, label, true, under, kept);
    });
    expect(count).toBe(40);
    expect(kept.accent).toBeGreaterThan(0);
    expect(kept.text).toBeGreaterThan(0);
    expect(under).toEqual([]);
    r.unmount();
  });
});

describe('R9-756 vecino — the side-by-side companion label', () => {
  afterEach(async () => {
    mockWithCompanion = false;
    mockParams = {book: 'Juan', chapter: '3'};
    await AsyncStorage.multiRemove([
      READER_SIDE_BY_SIDE_KEY,
      READER_DUAL_LAYOUT_KEY,
    ]);
  });

  /** The companion label («KJV») inside verse v's own row: exactly one. */
  function labelOf(r: ReturnType<typeof render>, v: number) {
    const link = r.getByText(`Juan 1:${v}`);
    return r.queryAllByText('KJV').filter(l => {
      let row = l.parent;
      while (row && !row.findAll(c => c === link).length) row = row.parent;
      return (
        !!row &&
        !row.findAll(
          c =>
            isHostText(c) &&
            typeof c.props.children === 'string' &&
            /^Juan 1:\d$/.test(c.props.children) &&
            c !== link,
        ).length
      );
    });
  }

  async function mountDual(layout: 'stacked' | 'columns') {
    mockWithCompanion = true;
    await AsyncStorage.setItem(READER_SIDE_BY_SIDE_KEY, '1');
    await AsyncStorage.setItem(READER_DUAL_LAYOUT_KEY, layout);
    const r = render(<Screen />);
    await settle();
    return r;
  }

  for (const layout of ['stacked', 'columns'] as const) {
    it(`${layout}: quiet (4), selected (2) and arrived (3) rows reach 4.5:1 and keep the accent, every one of the 40 reading surfaces`, async () => {
      mockRows = [];
      mockParams = {book: 'Juan', chapter: '3', verse: '3'};
      const r = await mountDual(layout);
      fireEvent.press(numberNode(r, 2));
      await settle(3);
      const under: string[] = [];
      let count = 0;
      let keptAccent = 0;
      await everyReadingSurface(r, async label => {
        count++;
        const palette = resolveReaderTheme(
          theme!.colors,
          mockReaderTheme as ReaderTheme,
          theme!.isDark,
        );
        for (const v of [2, 3, 4]) {
          const labels = labelOf(r, v);
          if (labels.length !== 1) {
            under.push(`${label} v${v}: ${labels.length} labels`);
            continue;
          }
          const ground = groundOf(labels[0] as unknown as Node);
          const ink = StyleSheet.flatten(labels[0].props.style).color as string;
          const ratio = contrastRatio(layer(ink, ground), ground);
          if (ratio < 4.5) {
            under.push(
              `${label} v${v} label ${ink} on ${hex(ground)}=${ratio.toFixed(2)}`,
            );
          }
          if (contrastRatio(layer(palette.primary, ground), ground) >= 4.5) {
            keptAccent++;
            if (ink !== palette.primary) {
              under.push(
                `${label} v${v} label ${ink} != primary ${palette.primary}`,
              );
            }
          }
        }
      });
      expect(count).toBe(40);
      expect(keptAccent).toBeGreaterThan(0);
      expect(under).toEqual([]);
      r.unmount();
    });
  }

  it('over a highlight: reaches 4.5:1 on every swatch, every one of the 40 reading surfaces', async () => {
    const r = await mountDual('stacked');
    const under: string[] = [];
    let count = 0;
    await everyReadingSurface(r, async label => {
      count++;
      SWATCHES.forEach((swatch, i) => {
        const labels = labelOf(r, i + 1);
        if (labels.length !== 1) {
          under.push(`${label} v${i + 1}: ${labels.length} labels`);
          return;
        }
        const ink = StyleSheet.flatten(labels[0].props.style).color as string;
        const ratio = contrastRatio(ink, swatch);
        if (ratio < 4.5) {
          under.push(`${label} label ${ink} on ${swatch}=${ratio.toFixed(2)}`);
        }
      });
    });
    expect(count).toBe(40);
    expect(under).toEqual([]);
    r.unmount();
  });
});

describe('R9-773 — the row being read aloud: link and companion label on its gold tint', () => {
  afterEach(async () => {
    mockAudioIdx = -1;
    mockWithCompanion = false;
    mockParams = {book: 'Juan', chapter: '3'};
    await AsyncStorage.multiRemove([
      READER_SIDE_BY_SIDE_KEY,
      READER_DUAL_LAYOUT_KEY,
    ]);
  });

  /** The companion label («KJV») and, stacked, its text, in verse v's row. */
  function companionOf(r: ReturnType<typeof render>, v: number) {
    const link = r.getByText(`Juan 1:${v}`);
    const inRow = (n: ReturnType<typeof r.getByText>) => {
      let row = n.parent;
      while (row && !row.findAll(c => c === link).length) row = row.parent;
      return (
        !!row &&
        !row.findAll(
          c =>
            isHostText(c) &&
            typeof c.props.children === 'string' &&
            /^Juan 1:\d$/.test(c.props.children) &&
            c !== link,
        ).length
      );
    };
    const labels = r.queryAllByText('KJV').filter(inRow);
    const texts = r
      .queryAllByText(`Mira Juan 1:${v} y sigue`)
      .filter(n => isHostText(n) && inRow(n));
    return {labels, texts};
  }

  const ratioOn = (n: unknown) => {
    const node = n as Node;
    const ground = groundOf(node);
    const ink = StyleSheet.flatten(node.props.style as {color?: string})
      .color as string;
    return {ink, ground, ratio: contrastRatio(layer(ink, ground), ground)};
  };

  for (const layout of ['stacked', 'columns'] as const) {
    it(`${layout}: verse 1 read aloud, verse 2 selected, verse 3 arrived, verse 4 quiet — every one of the 40 reading surfaces`, async () => {
      mockRows = [];
      mockParams = {book: 'Juan', chapter: '3', verse: '3'};
      mockAudioIdx = 0;
      mockWithCompanion = true;
      await AsyncStorage.setItem(READER_SIDE_BY_SIDE_KEY, '1');
      await AsyncStorage.setItem(READER_DUAL_LAYOUT_KEY, layout);
      const r = render(<Screen />);
      await settle();
      fireEvent.press(numberNode(r, 2));
      await settle(3);
      const under: string[] = [];
      const changed: string[] = [];
      const changedText: string[] = [];
      let count = 0;
      await everyReadingSurface(r, async label => {
        count++;
        const palette = resolveReaderTheme(
          theme!.colors,
          mockReaderTheme as ReaderTheme,
          theme!.isDark,
        );
        // The quiet row's accent (R9-756): what the read row kept before.
        const quietInk = StyleSheet.flatten(r.getByText('Juan 1:4').props.style)
          .color as string;
        const read = ratioOn(r.getByText('Juan 1:1'));
        const {labels} = companionOf(r, 1);
        if (labels.length !== 1) {
          under.push(`${label} v1: ${labels.length} labels`);
          return;
        }
        const tag = ratioOn(labels[0]);
        // The row really carries the gold tint (else this measured the
        // reading ground).
        if (hex(read.ground) === palette.background.toLowerCase()) {
          under.push(`${label} v1 row not tinted`);
        }
        for (const [what, m] of [
          ['link', read],
          ['label', tag],
        ] as const) {
          if (m.ratio < 4.5) {
            under.push(
              `${label} v1 ${what} ${m.ink} on ${hex(m.ground)}=${m.ratio.toFixed(4)}`,
            );
          }
          // Control: the other surfaces keep their ink — the quiet row's
          // accent wherever that already reads on the gold tint.
          const quietReads =
            contrastRatio(layer(quietInk, m.ground), m.ground) >= 4.5;
          if (quietReads && m.ink !== quietInk) {
            under.push(`${label} v1 ${what} ${m.ink} != ${quietInk}`);
          }
          if (!quietReads && what === 'link') changed.push(label);
        }
        // Stacked: the companion's text (`textSecondary`) on each row.
        if (layout === 'stacked') {
          for (const v of [1, 2, 3, 4]) {
            const {texts} = companionOf(r, v);
            if (texts.length !== 1) {
              under.push(`${label} v${v}: ${texts.length} companion texts`);
              continue;
            }
            const m = ratioOn(texts[0]);
            if (m.ratio < 4.5) {
              under.push(
                `${label} v${v} companion text ${m.ink} on ${hex(m.ground)}=${m.ratio.toFixed(2)}`,
              );
            }
            // Control: `textSecondary` kept wherever it reads on the row.
            const secondaryReads =
              contrastRatio(layer(palette.textSecondary, m.ground), m.ground) >=
              4.5;
            if (secondaryReads && m.ink !== palette.textSecondary) {
              under.push(
                `${label} v${v} companion text ${m.ink} != ${palette.textSecondary}`,
              );
            }
            if (!secondaryReads) changedText.push(`${label} v${v}`);
          }
        }
      });
      expect(count).toBe(40);
      expect(under).toEqual([]);
      // Only sepia's accent fell under 4.5:1 on the gold tint (4.4979), and
      // only the selected row's `textSecondary` in sepia (4.32) and niebla
      // (4.42).
      expect(changed).toEqual(['sepia']);
      expect(changedText).toEqual(
        layout === 'stacked' ? ['sepia v2', 'niebla v2'] : [],
      );
      r.unmount();
    });
  }
});
