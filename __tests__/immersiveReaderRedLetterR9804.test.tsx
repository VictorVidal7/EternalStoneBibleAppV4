/**
 * R9-804 — the immersive reader paints the words of Jesus in red when
 * «Palabras de Cristo» is on, as the chapter reader does (decided by Victor,
 * S207: B, respect the option). Same data (`getRedLetterSpans`) and the same
 * condition as the reader: the option on and a version with red-letter data,
 * no premium gate. The ink is the reader's dark-surface red (the immersive
 * body ink is the dark-surface `#f1f5f9`), under High Contrast that palette's
 * own red, and only where it reaches 4.5:1 against EVERY stop of the
 * gradient (S207, by delegation from Victor): on a day gradient the verse is
 * the plain string of before. The suite runs on Medianoche night unless a
 * case says otherwise. With a karaoke word lit, the red stays around it and
 * the lit word keeps its gold (the karaoke look is left as it is: decision A).
 *
 * Base `9604b3c1` (revL2's probe, S202): Juan 3:11 RVR1960, option on and
 * premium, 0 red runs without audio and 0 with a word lit.
 *
 * Real `ImmersiveReader` and real `AudioPlayerProvider` (the karaoke comes
 * from its own boundary fan-out), real RVR1960 text and red-letter spans.
 */
import {useEffect} from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import {StyleSheet, type TextStyle} from 'react-native';
import type {ReactTestInstance} from 'react-test-renderer';
import * as Speech from 'expo-speech';
import {ImmersiveReader} from '../src/components/reading/ImmersiveReader';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {translations} from '../src/i18n/translations';
import {getRedLetterSpans} from '../src/lib/reading/redLetterText';
import {
  READER_THEMES,
  LEGACY_RED_LETTER_DARK,
  LEGACY_RED_LETTER_LIGHT,
} from '../src/styles/readerThemes';
import type {AudioVerse} from '../src/features/audio/types/audio';
import type {BibleVerse} from '../src/types/bible';

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));

jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: {Light: 'light', Medium: 'medium', Heavy: 'heavy'},
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

// See immersiveReaderFreeFollow.test.tsx: a plain View sidesteps the press
// animation; this suite only needs text queries and presses.
jest.mock(
  'react-native/Libraries/Components/Touchable/TouchableOpacity',
  () => {
    const {View} = require('react-native');
    return {__esModule: true, default: View};
  },
);

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

const mockTheme: {isDark: boolean; gradient: {colors: string[]} | undefined} = {
  isDark: true,
  gradient: undefined,
};
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {background: '#000000', primary: '#6366f1'},
    isDark: mockTheme.isDark,
    gradient: mockTheme.gradient,
  }),
}));
// The real gradients of the color themes (the module itself is mocked above).
const {colorThemes} = jest.requireActual('../src/hooks/useTheme') as {
  colorThemes: Record<
    string,
    {gradients: Record<string, {colors: readonly string[]}>}
  >;
};
const gradientOf = (theme: string, time: string) => ({
  colors: [...colorThemes[theme].gradients[time].colors],
});

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

const mockVersion = {id: 'RVR1960'};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {
      id: mockVersion.id,
      language: 'es',
      abbreviation: mockVersion.id,
    },
  }),
  useBibleVersionOptional: () => ({
    selectedVersion: {
      id: mockVersion.id,
      language: 'es',
      abbreviation: mockVersion.id,
    },
  }),
}));

const mockPrefs = {theme: 'system', redLetterWords: true};
jest.mock('@context/ReaderPreferencesContext', () => ({
  useReaderPreferences: () => ({
    preferences: {
      theme: mockPrefs.theme,
      fontFamily: 'sans',
      redLetterWords: mockPrefs.redLetterWords,
    },
  }),
}));

const mockPremium = {isPremium: true};
jest.mock('../src/context/PremiumContext', () => ({
  usePremium: () => mockPremium,
  usePremiumOptional: () => mockPremium,
  PremiumProvider: ({children}: {children: unknown}) => children,
}));

const t = translations.es;
const HC_RED = (READER_THEMES['high-contrast'] as {redLetter: string})
  .redLetter;
const HC_ACCENT = (READER_THEMES['high-contrast'] as {primary: string}).primary;
const GOLD = '#fbbf24';
// Every red the reader palettes know: a red run in any of them counts.
const REDS = new Set<string>([
  LEGACY_RED_LETTER_DARK,
  LEGACY_RED_LETTER_LIGHT,
  ...Object.values(READER_THEMES)
    .filter(Boolean)
    .map(p => (p as {redLetter: string}).redLetter),
]);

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
const juan3 = RVR1960_DATA.filter(v => v.book_id === 43 && v.chapter === 3);
const verses: BibleVerse[] = juan3.map(v => ({
  id: v.verse,
  book: 'Juan',
  bookNumber: 43,
  chapter: 3,
  verse: v.verse,
  text: v.text,
  version: 'RVR1960',
}));
const audio: AudioVerse[] = verses.map(v => ({
  book: v.book,
  chapter: v.chapter,
  verse: v.verse,
  text: v.text,
}));
const V11 = 10; // Juan 3:11 — red whole in the data
const text11 = juan3[V11].text;

function colorOf(n: ReactTestInstance): string | undefined {
  return StyleSheet.flatten(n.props.style as TextStyle)?.color as
    string | undefined;
}
function childText(n: ReactTestInstance): string {
  const c = n.props.children;
  return Array.isArray(c) ? c.join('') : String(c);
}
function redRuns(root: ReactTestInstance) {
  return root
    .findAll(n => String(n.type) === 'Text' && REDS.has(colorOf(n) ?? ''))
    .map(n => ({text: childText(n), color: colorOf(n)}));
}
function litRuns(root: ReactTestInstance, ink: string) {
  return root
    .findAll(n => String(n.type) === 'Text' && colorOf(n) === ink)
    .map(n => ({
      text: childText(n),
      bg: StyleSheet.flatten(n.props.style as TextStyle)?.backgroundColor,
    }));
}

async function settle(ms = 50) {
  await act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });
}

function renderQuiet(startIndex = V11) {
  return render(
    <AudioPlayerProvider>
      <ImmersiveReader
        verses={verses}
        onClose={jest.fn()}
        startIndex={startIndex}
      />
    </AudioPlayerProvider>,
  );
}

function Harness() {
  const p = useAudioPlayer();
  useEffect(() => {
    p.loadChapter(audio);
    p.goToVerse(V11);
  }, []);
  return null;
}

// Juan 3:11 sounding through «Escuchar», with «cierto» (charIndex 3) lit, with its comma.
async function renderLit() {
  const r = render(
    <AudioPlayerProvider>
      <Harness />
      <ImmersiveReader verses={verses} onClose={jest.fn()} startIndex={V11} />
    </AudioPlayerProvider>,
  );
  await settle();
  fireEvent.press(r.getByLabelText(t.audio.a11y.play));
  await settle(300);
  const speak = Speech.speak as jest.Mock;
  const last = speak.mock.calls[speak.mock.calls.length - 1];
  expect(last?.[0]).toContain('De cierto');
  act(() => last[1].onStart?.());
  act(() => last[1].onBoundary?.({charIndex: 3, charLength: 6}));
  return r;
}

beforeEach(() => {
  (Speech.speak as jest.Mock).mockClear();
  mockTheme.isDark = true;
  // Medianoche (the default theme) at night: the red reads on every stop.
  mockTheme.gradient = gradientOf('midnight', 'night');
  mockVersion.id = 'RVR1960';
  mockPrefs.theme = 'system';
  mockPrefs.redLetterWords = true;
  mockPremium.isPremium = true;
});

describe('R9-804 — the immersive paints the words of Jesus in red', () => {
  it('the data: Juan 3:11 RVR1960 is red whole', () => {
    expect(getRedLetterSpans('RVR1960', 43, 3, 11)).toEqual([
      [0, text11.length],
    ]);
  });

  it('option on, premium, no audio: Juan 3:11 whole in the dark-surface red', async () => {
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: text11, color: LEGACY_RED_LETTER_DARK},
    ]);
    r.unmount();
  });

  it('option on, FREE, no audio: red too (the reader has no premium gate)', async () => {
    mockPremium.isPremium = false;
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: text11, color: LEGACY_RED_LETTER_DARK},
    ]);
    r.unmount();
  });

  it('option off: no red, the verse is the plain string as before', async () => {
    mockPrefs.redLetterWords = false;
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([]);
    expect(r.getByText(text11).props.children).toBe(text11);
    r.unmount();
  });

  it('a version without red-letter data: no red', async () => {
    mockVersion.id = 'KJV';
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([]);
    r.unmount();
  });

  it('a verse red only in part: exactly the spans are red', async () => {
    const idx = juan3.findIndex(v => {
      const s = getRedLetterSpans('RVR1960', 43, 3, v.verse);
      return !!s?.length && s[0][0] > 0;
    });
    expect(idx).toBeGreaterThanOrEqual(0);
    const v = juan3[idx];
    const spans = getRedLetterSpans('RVR1960', 43, 3, v.verse)!;
    const r = renderQuiet(idx);
    await settle();
    expect(redRuns(r.UNSAFE_root).map((x: {text: string}) => x.text)).toEqual(
      spans.map(([s, e]) => v.text.slice(s, e)),
    );
    r.unmount();
  });

  it('a span that ends mid-verse (Ap 1:8): the narrator after it is not red', async () => {
    const ap1 = RVR1960_DATA.filter(v => v.book_id === 66 && v.chapter === 1);
    const ap = ap1.map(v => ({
      id: v.verse,
      book: 'Apocalipsis',
      bookNumber: 66,
      chapter: 1,
      verse: v.verse,
      text: v.text,
      version: 'RVR1960',
    }));
    const idx = ap.findIndex(v => v.verse === 8);
    const v = ap[idx];
    const spans = getRedLetterSpans('RVR1960', 66, 1, 8)!;
    // The data: a span ends before the next one starts (narrator between).
    expect(spans.length).toBeGreaterThanOrEqual(2);
    expect(spans[0][1]).toBeLessThan(spans[1][0]);
    const r = render(
      <AudioPlayerProvider>
        <ImmersiveReader verses={ap} onClose={jest.fn()} startIndex={idx} />
      </AudioPlayerProvider>,
    );
    await settle();
    expect(redRuns(r.UNSAFE_root).map((x: {text: string}) => x.text)).toEqual(
      spans.map(([s, e]) => v.text.slice(s, e)),
    );
    r.unmount();
  });

  it('a day gradient (Océano mañana): the red does not read, the plain string as before', async () => {
    mockTheme.gradient = gradientOf('ocean', 'morning');
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([]);
    expect(r.getByText(text11).props.children).toBe(text11);
    r.unmount();
  });

  it('the border: Océano night (5.07 on its lightest stop) keeps the red; Medianoche morning (3.79 on #334155) does not', async () => {
    mockTheme.gradient = gradientOf('ocean', 'night');
    let r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: text11, color: LEGACY_RED_LETTER_DARK},
    ]);
    r.unmount();
    mockTheme.gradient = gradientOf('midnight', 'morning');
    r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([]);
    r.unmount();
  });

  it('a light reading theme (sepia, light app) still gets the dark-surface red', async () => {
    mockTheme.isDark = false;
    mockPrefs.theme = 'sepia';
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: text11, color: LEGACY_RED_LETTER_DARK},
    ]);
    r.unmount();
  });

  it('High Contrast: that palette’s own red', async () => {
    mockPrefs.theme = 'high-contrast';
    const r = renderQuiet();
    await settle();
    expect(redRuns(r.UNSAFE_root)).toEqual([{text: text11, color: HC_RED}]);
    r.unmount();
  });

  it('with a word lit: red around it, the lit word keeps its gold', async () => {
    const r = await renderLit();
    const lit = litRuns(r.UNSAFE_root, GOLD);
    expect(lit).toEqual([{text: 'cierto,', bg: GOLD + '26'}]);
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: 'De ', color: LEGACY_RED_LETTER_DARK},
      {text: text11.slice(10), color: LEGACY_RED_LETTER_DARK},
    ]);
    r.unmount();
  });

  it('with a word lit and the option off: no red, the lit word as before', async () => {
    mockPrefs.redLetterWords = false;
    const r = await renderLit();
    expect(litRuns(r.UNSAFE_root, GOLD)).toEqual([
      {text: 'cierto,', bg: GOLD + '26'},
    ]);
    expect(redRuns(r.UNSAFE_root)).toEqual([]);
    r.unmount();
  });

  it('High Contrast with a word lit: HC red around it, the lit word in the HC accent', async () => {
    mockPrefs.theme = 'high-contrast';
    const r = await renderLit();
    expect(litRuns(r.UNSAFE_root, HC_ACCENT)).toEqual([
      {text: 'cierto,', bg: HC_ACCENT + '26'},
    ]);
    expect(redRuns(r.UNSAFE_root)).toEqual([
      {text: 'De ', color: HC_RED},
      {text: text11.slice(10), color: HC_RED},
    ]);
    r.unmount();
  });
});
