/**
 * R9-794 — in the row being read aloud, while a karaoke word is lit, the
 * words of Jesus keep their red.
 *
 * Measured on the device (emu2, S201, sepia): Juan 3:11 in columns with «De»
 * lit had 0 red pixels, while the rows not being read, and the row being read
 * before the first word boundary, were red. `KaraokeText` with a word lit
 * painted `verse.text` as three plain runs (before / word / after); the
 * reader's red-letter body (its `children`) only showed with no word lit.
 * Now the red stays around the lit word; the lit word keeps the verse's text
 * ink under its highlight (red on the word's tint fell under 4.5:1 on 24 of
 * the 40 reading surfaces: dL3 probe, S202).
 *
 * Lo REAL: the reader screen, `KaraokeText`, AudioPlayerProvider (the word
 * boundary arrives through expo-speech's `onBoundary`, as on the device),
 * ReaderPreferencesProvider, the red-letter data (`getRedLetterSpans` over the
 * generated RVR1960 file) and the RVR1960 text of Juan 3 from
 * `bible-data-rvr1960.ts` (the text those spans index into). Lo sustituido:
 * expo-speech, the SQLite layer, premium (on), the reader's sheets and the
 * contexts this behaviour does not read.
 * Scaffold: `readerAudioVersionPlaylistR9771`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import {StyleSheet, type TextStyle} from 'react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';

// eslint-disable-next-line no-var
var mockWithCompanion = false;

/** The RVR1960 verses of `bookId chapter`, as `bible-data-rvr1960.ts` has them. */
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) => {
    if (version === 'KJV') {
      return Array.from({length: 36}, (_, i) => ({
        id: 1000 + i,
        bookNumber: bookId,
        book: 'John',
        chapter,
        verse: i + 1,
        text: `kjv ${i + 1}`,
        version,
      }));
    }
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
  const params = {book: 'Juan', chapter: '3'};
  return {
    useLocalSearchParams: () => params,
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
jest.mock('@hooks/useTheme', () => {
  const value = {
    colors: new Proxy({}, {get: () => '#888888'}),
    isDark: false,
    mode: 'light',
    gradient: undefined,
  };
  return {useTheme: () => value};
});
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
import {translations} from '../src/i18n/translations';
import {getRedLetterSpans} from '../src/lib/reading/redLetterText';
import {resolveReaderTheme} from '../src/styles/readerThemes';
import {
  READER_SIDE_BY_SIDE_KEY,
  READER_DUAL_LAYOUT_KEY,
} from '../src/hooks/useReaderDualPrefs';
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

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

const tree = () => (
  <AudioPlayerProvider>
    <ReaderPreferencesProvider>
      <VerseReadingScreen />
    </ReaderPreferencesProvider>
    <EngineProbe />
  </AudioPlayerProvider>
);

// Fake clock: the waits below advance it instead of sleeping on the real one.
// After advancing, ONE real macrotask is yielded (`setImmediate` is not faked)
// so the promise chains drain as they did under the real timers. Only
// `setTimeout`/`setInterval` and `Date` are faked. A real `setTimeout(r, 0)`
// lasts 1 ms nominally in Node: a 0 advances 1.
const avanzaReloj = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(Math.max(1, ms));
  await new Promise<void>(res => setImmediate(res));
};
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

async function settle(r: ReturnType<typeof render>) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await avanzaReloj(0);
    });
  }
}

/** Let the delayed play() run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await avanzaReloj(150);
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await avanzaReloj(150);
  });
}

/** Open Juan 3, listen, and voice verse `verse`. */
async function voice(verse: number) {
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'RVR1960'),
  );
  await settle(r);
  fireEvent.press(r.getByText(t.verse.audio));
  await letItSpeak();
  act(() => engine!.goToVerse(verse - 1));
  await letItSpeak();
  await settle(r);
  const v = engine!.verses[engine!.state.currentVerseIndex];
  expect(`${v.chapter}:${v.verse}`).toBe(`3:${verse}`);
  return r;
}

/** The voice reaches the word that starts at `charIndex` (expo-speech). */
function boundaryAt(charIndex: number) {
  const last = mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];
  act(() => last[1]?.onBoundary?.({charIndex, charLength: 2}));
}

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Node | string)[];
  findAll: (p: (n: Node) => boolean) => Node[];
};

/** The row (its touchable) of the verse whose text is `text`. */
function rowOf(r: ReturnType<typeof render>, text: string): Node {
  const rows = (r.UNSAFE_root as unknown as Node).findAll(
    n =>
      typeof n.props.accessibilityLabel === 'string' &&
      (n.props.accessibilityLabel as string).includes(text) &&
      typeof n.props.accessibilityHint === 'string',
  );
  return rows[rows.length - 1];
}

const flat = (n: Node | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');

/** The text the row paints in `color` (host Text nodes), in order. */
function inkIn(row: Node, color: string): string {
  return row
    .findAll(
      n =>
        n.type === 'Text' &&
        StyleSheet.flatten(n.props.style as TextStyle)?.color === color,
    )
    .filter(
      // Only the outermost red node: a red run inside another counts once.
      (n, _i, all) => !all.some(o => o !== n && o.findAll(c => c === n).length),
    )
    .map(flat)
    .join('|');
}

/**
 * The lit karaoke word (the underlined run) in the row, and whether it keeps
 * the verse's own ink: no colour of its own and no coloured run inside (red
 * on the word's tint fell under 4.5:1 on 24 of the 40 reading surfaces; the
 * text ink there is measured by readerHighlightLinkContrast).
 */
function litWord(row: Node): string | null {
  const lit = row.findAll(
    n =>
      n.type === 'Text' &&
      StyleSheet.flatten(n.props.style as TextStyle)?.textDecorationLine ===
        'underline',
  );
  if (!lit.length) return null;
  const inked = lit[0].findAll(
    n =>
      n.type === 'Text' &&
      !!StyleSheet.flatten(n.props.style as TextStyle)?.color,
  );
  return inked.length ? `${flat(lit[0])} (inked)` : flat(lit[0]);
}

/** The text the RVR1960 spans of Juan 3:`verse` mark, joined. */
const spanText = (verse: number) =>
  (getRedLetterSpans('RVR1960', 43, 3, verse) ?? [])
    .map(([s, e]) => textOf(verse).slice(s, e))
    .join('|');

/** The span text of Juan 3:`verse` outside the lit word [from, to). */
const redBesides = (verse: number, from: number, to: number) =>
  (getRedLetterSpans('RVR1960', 43, 3, verse) ?? [])
    .map(
      ([s, e]) =>
        textOf(verse).slice(s, Math.max(s, Math.min(e, from))) +
        textOf(verse).slice(Math.max(s, to), Math.max(e, to)),
    )
    .join('');

const RED = resolveReaderTheme({}, 'system', false).redLetter;
const SEPIA_RED = resolveReaderTheme({}, 'sepia', false).redLetter;
const NIGHT = resolveReaderTheme({}, 'night', false);
const PAPER = resolveReaderTheme({}, 'paper', false);
const YELLOW = '#FFF59D'; // HighlightColor.YELLOW

/** The ink of the row's verse text (what its unstyled runs inherit). */
function rowInk(row: Node): string | undefined {
  const verseText = row.findAll(
    n =>
      n.type === 'Text' &&
      !!StyleSheet.flatten(n.props.style as TextStyle)?.fontSize,
  )[0];
  return StyleSheet.flatten(verseText.props.style as TextStyle)?.color as
    string | undefined;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockWithCompanion = false;
  mockHighlights = [];
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

describe('R9-794 — the words of Jesus keep their red under the karaoke word', () => {
  it('the data: Juan 3:11 is red whole, Juan 3:3 from «De cierto»', () => {
    expect(spanText(11)).toBe(textOf(11));
    expect(spanText(3).startsWith('De cierto, de cierto te digo')).toBe(true);
    expect(textOf(3).startsWith('Respondió Jesús y le dijo: ')).toBe(true);
  });

  it('Juan 3:11 with «De» lit (the device case): the rest of the row stays red, «De» lit in the text ink', async () => {
    const r = await voice(11);
    const row = rowOf(r, textOf(11));
    // Before the first boundary: the red-letter body, red whole.
    expect(inkIn(row, RED)).toBe(textOf(11));

    boundaryAt(0);
    const lit = rowOf(r, textOf(11));
    expect(litWord(lit)).toBe('De');
    expect(inkIn(lit, RED)).toBe(textOf(11).slice(2));
    r.unmount();
  });

  // Juan 3:3: «Respondió Jesús y le dijo: » is the narrator, red from «De».
  it.each([
    ['a narrator word (Respondió)', 0, 'Respondió'],
    ['the first red word (De)', 27, 'De'],
    ['a red word inside (cierto,)', 30, 'cierto,'],
  ])(
    'Juan 3:3 with %s lit: the span stays red around the lit word, as at rest',
    async (_label, at, word) => {
      const r = await voice(3);
      const atRest = inkIn(rowOf(r, textOf(3)), RED);
      expect(atRest).toBe(spanText(3));

      boundaryAt(at);
      const row = rowOf(r, textOf(3));
      expect(litWord(row)).toBe(word);
      expect(inkIn(row, RED).replace(/\|/g, '')).toBe(
        redBesides(3, at, at + word.length),
      );
      r.unmount();
    },
  );

  it('the «Palabras de Cristo» preference off: no red, with or without a lit word', async () => {
    await AsyncStorage.setItem(
      '@reader_preferences',
      JSON.stringify({redLetterWords: false}),
    );
    const r = await voice(11);
    expect(inkIn(rowOf(r, textOf(11)), RED)).toBe('');
    boundaryAt(0);
    const row = rowOf(r, textOf(11));
    expect(litWord(row)).toBe('De');
    expect(inkIn(row, RED)).toBe('');
    r.unmount();
  });

  it('sepia (the device theme): its own red, «De» lit', async () => {
    await AsyncStorage.setItem(
      '@reader_preferences',
      JSON.stringify({theme: 'sepia', sepiaGrandfathered: true}),
    );
    const r = await voice(11);
    boundaryAt(0);
    const row = rowOf(r, textOf(11));
    expect(litWord(row)).toBe('De');
    expect(inkIn(row, SEPIA_RED)).toBe(textOf(11).slice(2));
    r.unmount();
  });

  it.each(['stacked', 'columns'] as const)(
    'side by side (%s): Juan 3:11 with «De» lit stays red',
    async layout => {
      mockWithCompanion = true;
      await AsyncStorage.setItem(READER_SIDE_BY_SIDE_KEY, '1');
      await AsyncStorage.setItem(READER_DUAL_LAYOUT_KEY, layout);
      const r = await voice(11);
      await waitFor(() =>
        expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'KJV'),
      );
      await settle(r);
      expect(r.queryAllByText('kjv 11').length).toBeGreaterThan(0);
      boundaryAt(0);
      const row = rowOf(r, textOf(11));
      expect(litWord(row)).toBe('De');
      expect(inkIn(row, RED)).toBe(textOf(11).slice(2));
      r.unmount();
    },
  );
});

// Over a user highlight the lit row keeps `onHighlight`, as before R9-794:
// red on a swatch measured 1.07 to 2.63:1 on the dark themes (night red on
// yellow 2.45), under 4.5:1 on 3 to 6 of the 8 swatches on the light ones
// (revisor revL2, S202; dL3 probe). The row at rest is not changed here.
describe('R9-794 — on a user highlight the lit row keeps the highlight ink', () => {
  it.each([
    ['night', NIGHT],
    ['paper', PAPER],
  ] as const)(
    '%s: Juan 3:11 highlighted, «De» lit: no red, all in onHighlight',
    async (theme, palette) => {
      await AsyncStorage.setItem(
        '@reader_preferences',
        JSON.stringify({theme, sepiaGrandfathered: true}),
      );
      mockHighlights = [{verse: 11, color: YELLOW}];
      const r = await voice(11);
      boundaryAt(0);
      const row = rowOf(r, textOf(11));
      expect(litWord(row)).toBe('De');
      expect(rowInk(row)).toBe(palette.onHighlight);
      expect(inkIn(row, palette.redLetter)).toBe('');
      r.unmount();
    },
  );

  it('control: night, the same row without a highlight stays red around «De»', async () => {
    await AsyncStorage.setItem(
      '@reader_preferences',
      JSON.stringify({theme: 'night', sepiaGrandfathered: true}),
    );
    mockHighlights = [{verse: 12, color: YELLOW}];
    const r = await voice(11);
    boundaryAt(0);
    const row = rowOf(r, textOf(11));
    expect(litWord(row)).toBe('De');
    expect(rowInk(row)).toBe(NIGHT.text);
    expect(inkIn(row, NIGHT.redLetter)).toBe(textOf(11).slice(2));
    r.unmount();
  });
});
