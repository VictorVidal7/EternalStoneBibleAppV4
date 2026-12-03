/**
 * R9-803 — on a verse the user highlighted, the words of Jesus take the
 * highlight's own ink (`onHighlight`), also at rest; off a highlight the red
 * letter stays as it was.
 *
 * Measured at the base (dL, S204, this screen with the real ThemeProvider):
 * at rest the red span kept the theme's red over the swatch, 1.07:1
 * (high-contrast on purple) to 7.55:1; under 4.5:1 on 8 of 8 swatches in the
 * dark themes («system» dark included) and on 3 to 6 of 8 in the light ones.
 * `onHighlight` there measured 4.51:1 (sepia on purple) or more. Victor,
 * 2026-12-02: `onHighlight`, knowingly losing the red there.
 *
 * Lo REAL: the reader screen, `KaraokeText`, ThemeProvider (the app theme,
 * light or dark, from its own stored mode), ReaderPreferencesProvider,
 * AudioPlayerProvider (the word boundary arrives through expo-speech's
 * `onBoundary`), the red-letter data over the generated RVR1960 file and the
 * RVR1960 text of Juan 3. Lo sustituido: expo-speech, the SQLite layer, the
 * highlight service (it returns the chapter's highlights), premium (on), the
 * reader's sheets and the contexts this behaviour does not read.
 * Timers: jest's fake timers, advanced by hand (no real waits).
 * Scaffold: `readerKaraokeRedLetterR9794`.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {StyleSheet, type TextStyle} from 'react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';

/** The RVR1960 verses of `bookId chapter`, as `bible-data-rvr1960.ts` has them. */
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) => {
    const {RVR1960_DATA} = jest.requireActual(
      '../src/lib/database/bible-data-rvr1960',
    ) as {
      RVR1960_DATA: {
        book_id: number;
        chapter: number;
        verse: number;
        text: string;
      }[];
    };
    return RVR1960_DATA.filter(
      v => v.book_id === bookId && v.chapter === chapter,
    ).map(v => ({
      id: v.verse,
      bookNumber: bookId,
      book: 'Juan',
      chapter,
      verse: v.verse,
      text: v.text,
      version,
    }));
  },
);

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useLocalSearchParams: () => mockParams,
    useRouter: () => router,
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('react-native-gesture-handler', () => {
  const chain: object = new Proxy({}, {get: () => () => chain});
  return {
    Gesture: {Pan: () => chain, Tap: () => chain},
    GestureDetector: ({children}: {children: unknown}) => children,
  };
});
jest.mock('@hooks/useBibleVersion', () => {
  const rvr = {
    id: 'RVR1960',
    language: 'es',
    name: 'RVR1960',
    abbreviation: 'RVR1960',
  };
  const none: unknown[] = [];
  const value = {
    selectedVersion: rvr,
    availableVersions: none,
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => value, useBibleVersionOptional: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@hooks/useBackHandlerStep', () => ({useBackHandlerStep: () => {}}));
jest.mock('@context/ToastContext', () => {
  const value = {
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  };
  return {useToast: () => value, ToastHost: () => null};
});
// The user's highlights of the chapter (verse → swatch), as the highlight
// service returns them.
// eslint-disable-next-line no-var
var mockHighlights: {verse: number; color: string}[] = [];
// eslint-disable-next-line no-var
var mockParams: Record<string, string> = {book: 'Juan', chapter: '3'};
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: {
      getHighlightsByChapter: jest.fn(async () => mockHighlights),
    },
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
  const value = {
    markChapterRead: jest.fn(async () => []),
    getPlanDuration: jest.fn(),
  };
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: true};
  return {usePremium: () => value, usePremiumOptional: () => value};
});
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => {}),
    getChapter: (b: number, c: number, v: string) => mockGetChapter(b, c, v),
    getChapterVerseCount: jest.fn(async () => 36),
    updateReadingProgress: jest.fn(async () => {}),
    getNoteForVerse: jest.fn(async () => null),
    getNotesForChapter: jest.fn(async () => []),
  },
}));
jest.mock('@lib/sync', () => ({getSyncEngine: () => null}));
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/NoteEditorModal', () => ({
  NoteEditorModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));

import {ReaderPreferencesProvider} from '../src/context/ReaderPreferencesContext';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {ThemeProvider, darkColors, lightColors} from '../src/hooks/useTheme';
import {translations} from '../src/i18n/translations';
import {HighlightColor} from '../src/lib/highlights';
import {getRedLetterSpans} from '../src/lib/reading/redLetterText';
import {
  LEGACY_ON_HIGHLIGHT,
  LEGACY_RED_LETTER_DARK,
  resolveReaderTheme,
} from '../src/styles/readerThemes';
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;
const {RVR1960_DATA} = jest.requireActual(
  '../src/lib/database/bible-data-rvr1960',
) as {
  RVR1960_DATA: {
    book_id: number;
    chapter: number;
    verse: number;
    text: string;
  }[];
};
const textOf = (verse: number) =>
  RVR1960_DATA.find(
    v => v.book_id === 43 && v.chapter === 3 && v.verse === verse,
  )!.text;
const spansOf = (verse: number) =>
  getRedLetterSpans('RVR1960', 43, 3, verse) ?? [];
/** The text the RVR1960 spans of Juan 3:`verse` mark, joined. */
const spanText = (verse: number) =>
  spansOf(verse)
    .map(([s, e]) => textOf(verse).slice(s, e))
    .join('|');

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

const tree = () => (
  <ThemeProvider>
    <AudioPlayerProvider>
      <ReaderPreferencesProvider>
        <VerseReadingScreen />
      </ReaderPreferencesProvider>
      <EngineProbe />
    </AudioPlayerProvider>
  </ThemeProvider>
);

/** Advance the fake clock by `ms`, flushing what it releases. */
async function tick(ms = 0) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  children: (Node | string)[];
  findAll: (p: (n: Node) => boolean) => Node[];
};

const flat = (n: Node | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');
const colorOf = (n: Node) =>
  StyleSheet.flatten(n.props.style as TextStyle)?.color as string | undefined;

/** Every node carrying the row's label (the touchable and its host view). */
function rowsOf(r: ReturnType<typeof render>, verse: number): Node[] {
  return (r.UNSAFE_root as unknown as Node).findAll(
    n =>
      typeof n.props.accessibilityLabel === 'string' &&
      (n.props.accessibilityLabel as string).includes(textOf(verse)) &&
      typeof n.props.accessibilityHint === 'string',
  );
}
const rowOf = (r: ReturnType<typeof render>, verse: number) => {
  const rows = rowsOf(r, verse);
  return rows[rows.length - 1];
};

/** The row's own ground (the user's swatch, when highlighted). */
function groundOf(r: ReturnType<typeof render>, verse: number) {
  for (const n of rowsOf(r, verse)) {
    const bg = StyleSheet.flatten(n.props.style as TextStyle)?.backgroundColor;
    if (bg) return bg as string;
  }
  return undefined;
}

/** The ink the screen gives `piece`: its deepest Text's colour, or inherited. */
function inkOf(row: Node, piece: string): string | undefined {
  const holders = row.findAll(
    n => n.type === 'Text' && flat(n).includes(piece),
  );
  let n: Node | null =
    holders.filter(
      h => !holders.some(o => o !== h && h.findAll(c => c === o).length),
    )[0] ?? null;
  while (n) {
    if (n.type === 'Text' && colorOf(n)) return colorOf(n);
    n = n.parent;
  }
  return undefined;
}

/** The inks of each red span of Juan 3:`verse`, joined. */
const spanInks = (r: ReturnType<typeof render>, verse: number) =>
  spansOf(verse)
    .map(([s, e]) => inkOf(rowOf(r, verse), textOf(verse).slice(s, e)))
    .join('|');

/** The verse text's own ink (what its unstyled runs inherit). */
function rowInk(row: Node): string | undefined {
  const verseText = row.findAll(
    n =>
      n.type === 'Text' &&
      !!StyleSheet.flatten(n.props.style as TextStyle)?.fontSize,
  )[0];
  return colorOf(verseText);
}

/** The text the row paints in `color` itself (host Text nodes), in order. */
function inkIn(row: Node, color: string): string {
  return row
    .findAll(n => n.type === 'Text' && colorOf(n) === color)
    .filter(
      (n, _i, all) => !all.some(o => o !== n && o.findAll(c => c === n).length),
    )
    .map(flat)
    .join('|');
}

/** The lit karaoke word (the underlined run), if any. */
function litWord(row: Node): string | null {
  const lit = row.findAll(
    n =>
      n.type === 'Text' &&
      StyleSheet.flatten(n.props.style as TextStyle)?.textDecorationLine ===
        'underline',
  );
  return lit.length ? flat(lit[0]) : null;
}

const NIGHT = resolveReaderTheme({}, 'night', false);
const PAPER = resolveReaderTheme({}, 'paper', false);

/**
 * Juan 3:10 (narrator, then Jesus) on yellow, 3:11 (Jesus whole) on purple;
 * 3:3 (narrator, then Jesus) and 3:1 (narrator) without a highlight.
 */
const HL = [
  {verse: 10, color: HighlightColor.YELLOW as string},
  {verse: 11, color: HighlightColor.PURPLE as string},
];

async function open(prefs: object, appMode = 'light') {
  await AsyncStorage.setItem('@app_theme_mode', appMode);
  await AsyncStorage.setItem(
    '@reader_preferences',
    JSON.stringify({sepiaGrandfathered: true, ...prefs}),
  );
  const r = render(tree());
  for (let i = 0; i < 6; i++) await tick(10);
  expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'RVR1960');
  for (const {verse, color} of mockHighlights) {
    expect(groundOf(r, verse)).toBe(color);
  }
  return r;
}

/** Listen, voice Juan 3:`verse`; no word boundary yet. */
async function voice(r: ReturnType<typeof render>, verse: number) {
  fireEvent.press(r.getByText(t.verse.audio));
  await tick(200);
  for (const c of mockSpeak.mock.calls) act(() => c[1]?.onStart?.());
  await tick(200);
  act(() => engine!.goToVerse(verse - 1));
  await tick(200);
  for (const c of mockSpeak.mock.calls) act(() => c[1]?.onStart?.());
  await tick(200);
  const v = engine!.verses[engine!.state.currentVerseIndex];
  expect(`${v.chapter}:${v.verse} ${engine!.state.isPlaying}`).toBe(
    `3:${verse} true`,
  );
}

/** The voice reaches the word that starts at `charIndex` (expo-speech). */
function boundaryAt(charIndex: number) {
  const last = mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];
  act(() => last[1]?.onBoundary?.({charIndex, charLength: 2}));
}

/** Each span of `verse` painted in `ink`, as many pieces as spans. */
const allIn = (verse: number, ink: string) =>
  spansOf(verse)
    .map(() => ink)
    .join('|');

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  mockHighlights = [];
  mockParams = {book: 'Juan', chapter: '3'};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('R9-803 — the words of Jesus over a user highlight, at rest', () => {
  it('the data: 3:10 and 3:3 are narrator then Jesus, 3:11 Jesus whole, 3:1 none', () => {
    expect(spansOf(10).length).toBeGreaterThan(0);
    expect(spanText(10)).not.toBe(textOf(10));
    expect(spanText(11)).toBe(textOf(11));
    expect(spanText(3).startsWith('De cierto, de cierto te digo')).toBe(true);
    expect(spansOf(1)).toEqual([]);
  });

  it.each([
    ['night', NIGHT],
    ['paper', PAPER],
  ] as const)(
    '%s: the highlighted spans in onHighlight; off a highlight still red',
    async (theme, pal) => {
      mockHighlights = HL;
      const r = await open({theme});
      for (const verse of [10, 11]) {
        expect(rowInk(rowOf(r, verse))).toBe(pal.onHighlight);
        expect(spanInks(r, verse)).toBe(allIn(verse, pal.onHighlight));
        expect(inkIn(rowOf(r, verse), pal.redLetter)).toBe('');
      }
      // Control, same render: no highlight on 3:3, its span stays red.
      expect(Object.values(HighlightColor)).not.toContain(groundOf(r, 3));
      expect(inkIn(rowOf(r, 3), pal.redLetter)).toBe(spanText(3));
      expect(rowInk(rowOf(r, 1))).toBe(pal.text);
      r.unmount();
    },
  );

  it('«system» with the app in dark: onHighlight over the swatch; the dark palette really applied', async () => {
    mockHighlights = HL;
    const r = await open({theme: 'system'}, 'dark');
    // Control: the narrator and the red are the dark ones, not the light.
    expect(rowInk(rowOf(r, 1))).toBe(darkColors.text);
    expect(darkColors.text).not.toBe(lightColors.text);
    expect(inkIn(rowOf(r, 3), LEGACY_RED_LETTER_DARK)).toBe(spanText(3));
    for (const verse of [10, 11]) {
      expect(spanInks(r, verse)).toBe(allIn(verse, LEGACY_ON_HIGHLIGHT));
      expect(inkIn(rowOf(r, verse), LEGACY_RED_LETTER_DARK)).toBe('');
    }
    r.unmount();
  });

  it('a highlighted row also selected (selection mode): onHighlight', async () => {
    mockHighlights = HL;
    const r = await open({theme: 'night'});
    fireEvent.press(rowOf(r, 10) as never);
    await tick(10);
    expect(rowOf(r, 10).props.accessibilityState).toEqual({selected: true});
    expect(spanInks(r, 10)).toBe(allIn(10, NIGHT.onHighlight));
    r.unmount();
  });

  // revL (S204), M3: `userHighlight && !isHighlighted` left the suite green.
  it('the «you arrived here» row (?verse=11) highlighted: onHighlight; arrived without a highlight (?verse=3), still red', async () => {
    mockParams = {book: 'Juan', chapter: '3', verse: '11'};
    mockHighlights = HL;
    const r = await open({theme: 'night'});
    expect(groundOf(r, 11)).toBe(HighlightColor.PURPLE);
    expect(spanInks(r, 11)).toBe(allIn(11, NIGHT.onHighlight));
    expect(inkIn(rowOf(r, 11), NIGHT.redLetter)).toBe('');
    r.unmount();

    mockParams = {book: 'Juan', chapter: '3', verse: '3'};
    const r2 = await open({theme: 'night'});
    expect(inkIn(rowOf(r2, 3), NIGHT.redLetter)).toBe(spanText(3));
    r2.unmount();
  });

  it('«Palabras de Cristo» off: nothing red, highlighted or not', async () => {
    mockHighlights = HL;
    const r = await open({theme: 'night', redLetterWords: false});
    expect(spanInks(r, 10)).toBe(allIn(10, NIGHT.onHighlight));
    expect(spanInks(r, 3)).toBe(allIn(3, NIGHT.text));
    for (const verse of [3, 10, 11]) {
      expect(inkIn(rowOf(r, verse), NIGHT.redLetter)).toBe('');
    }
    r.unmount();
  });
});

describe('R9-803 — the row being read over a user highlight', () => {
  it('before the first word boundary (the body): onHighlight', async () => {
    mockHighlights = HL;
    const r = await open({theme: 'night'});
    await voice(r, 11);
    expect(litWord(rowOf(r, 11))).toBeNull();
    expect(spanInks(r, 11)).toBe(allIn(11, NIGHT.onHighlight));
    expect(inkIn(rowOf(r, 11), NIGHT.redLetter)).toBe('');
    r.unmount();
  });

  it('R9-794 unchanged: with «De» lit, onHighlight highlighted, red around it without', async () => {
    mockHighlights = [{verse: 11, color: HighlightColor.YELLOW}];
    const r = await open({theme: 'night'});
    await voice(r, 11);
    boundaryAt(0);
    expect(litWord(rowOf(r, 11))).toBe('De');
    expect(rowInk(rowOf(r, 11))).toBe(NIGHT.onHighlight);
    expect(inkIn(rowOf(r, 11), NIGHT.redLetter)).toBe('');
    r.unmount();

    mockHighlights = [{verse: 12, color: HighlightColor.YELLOW}];
    mockSpeak.mockClear();
    const r2 = await open({theme: 'night'});
    await voice(r2, 11);
    boundaryAt(0);
    expect(litWord(rowOf(r2, 11))).toBe('De');
    expect(rowInk(rowOf(r2, 11))).toBe(NIGHT.text);
    expect(inkIn(rowOf(r2, 11), NIGHT.redLetter)).toBe(textOf(11).slice(2));
    r2.unmount();
  });
});
