/**
 * R9-771 — switching the reading version while a LIST is playing must not
 * replace the list with the chapter on screen.
 *
 * The reader re-syncs the engine to the new version when the engine voices
 * the chapter it shows (Sprint 102). "Voices this chapter" is read off the
 * engine's FIRST verse, so a list that opens with a verse of this chapter
 * ([Juan 3:16, Romanos 8:28], playing the second) counted as "this chapter":
 * switching the version in the reader of Juan 3 loaded Juan 3 whole in its
 * place, the list was gone and the voice jumped to Juan 3:28 (the verse
 * NUMBER being spoken, R9-746). A list is the user's own queue: the re-sync
 * leaves it alone.
 *
 * Lo REAL: the reader screen and its version re-sync effect,
 * AudioPlayerProvider (`loadChapter` with `mode: 'playlist'`, `queueInfo`,
 * `goToVerse`, `play`). Lo sustituido: expo-speech, the SQLite layer, premium
 * (on), the reader's sheets and the contexts this behaviour does not read.
 * Scaffold: `readerAudioVersionVerseNumberR9746`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Version = {
  id: string;
  language: string;
  name: string;
  abbreviation: string;
};

const RVR: Version = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};
const WEB: Version = {
  id: 'WEB',
  language: 'en',
  name: 'WEB',
  abbreviation: 'WEB',
};

// eslint-disable-next-line no-var
var mockState: {version: Version; params: {book: string; chapter: string}} = {
  version: RVR,
  params: {book: 'Juan', chapter: '3'},
};

// Juan 3: 36 verses in both versions (WEB without `mockWebMissing`, if set).
// Romanos 14 and 16 as `bible-seed.db` numbers them: RVR1960 1-23 and 1-27,
// WEB 1-26 and 1-24.
// eslint-disable-next-line no-var
var mockWebMissing: number | null = null;
const ROMANS_LAST: Record<number, Record<string, number>> = {
  14: {RVR1960: 23, WEB: 26},
  16: {RVR1960: 27, WEB: 24},
};
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) => {
    const romans = bookId === 45;
    const last = romans ? (ROMANS_LAST[chapter]?.[version] ?? 30) : 36;
    const web = version === 'WEB';
    return Array.from({length: last}, (_, i) => i + 1)
      .filter(v => !(web && !romans && v === mockWebMissing))
      .map(v => ({
        id: v,
        bookNumber: bookId,
        book: romans ? (web ? 'Romans' : 'Romanos') : web ? 'John' : 'Juan',
        chapter,
        verse: v,
        text: (web ? 'web ' : 'rvr ') + v,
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
    useLocalSearchParams: () => mockState.params,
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
  let cached: {
    selectedVersion: unknown;
    setVersion: jest.Mock;
    availableVersions: unknown[];
  } | null = null;
  const get = () => {
    if (!cached || cached.selectedVersion !== mockState.version) {
      cached = {
        selectedVersion: mockState.version,
        setVersion: jest.fn(),
        availableVersions: [],
      };
    }
    return cached;
  };
  return {useBibleVersion: get, useBibleVersionOptional: get};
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
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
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
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;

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

async function settle(r: ReturnType<typeof render>) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => setTimeout(res, 0));
    });
  }
}

/** Let the delayed play() (100 ms) run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
}

/** [bookId, chapter] of the chapter on screen (Juan = 43, Romanos = 45). */
const shown = (): [number, number] => [
  mockState.params.book === 'Romanos' ? 45 : 43,
  Number(mockState.params.chapter),
];

async function openOn(version: Version) {
  mockState.version = version;
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(...shown(), version.id),
  );
  await settle(r);
  return r;
}

async function switchTo(r: ReturnType<typeof render>, version: Version) {
  mockState.version = version;
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(...shown(), version.id),
  );
  await settle(r);
  await letItSpeak();
}

/** The reference the engine is on now («Juan 3:16»). */
const engineRef = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.book} ${v.chapter}:${v.verse}` : null;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Juan', chapter: '3'}};
  mockWebMissing = null;
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

describe('R9-771 — the version re-sync leaves a playing list alone', () => {
  it('[Juan 3:16, Romanos 8:28] on the second, RVR1960 → WEB in Juan 3: the list stays', async () => {
    const r = await openOn(RVR);
    // A list queued elsewhere (Favoritos, a collection), playing its second.
    act(() =>
      engine!.loadChapter(
        [
          {book: 'Juan', chapter: 3, verse: 16, text: 'rvr Juan 3:16'},
          {book: 'Romanos', chapter: 8, verse: 28, text: 'rvr Romanos 8:28'},
        ],
        {mode: 'playlist', label: 'Mis favoritos'},
      ),
    );
    act(() => engine!.goToVerse(1));
    act(() => {
      engine!.play();
    });
    await letItSpeak();
    await settle(r);
    expect(engine!.queueInfo.mode).toBe('playlist');
    expect(engineRef()).toBe('Romanos 8:28');
    expect(engine!.state.isPlaying).toBe(true);

    await switchTo(r, WEB);
    expect(engine!.queueInfo).toEqual({
      mode: 'playlist',
      label: 'Mis favoritos',
    });
    expect(
      engine!.verses.map(v => `${v.book} ${v.chapter}:${v.verse}`),
    ).toEqual(['Juan 3:16', 'Romanos 8:28']);
    expect(engineRef()).toBe('Romanos 8:28');
    expect(engine!.state.isPlaying).toBe(true);
    r.unmount();
  });

  // The chapter queue of this reader still follows the version (Sprint 102):
  // green with or without the fix; it pins that the gate is the list only.
  it('control: the chapter queue of Juan 3 still re-syncs to WEB', async () => {
    const r = await openOn(RVR);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    const idx = engine!.verses.findIndex(v => v.verse === 16);
    act(() => engine!.goToVerse(idx));
    await letItSpeak();
    expect(engine!.state.contentVersionId).toBe('RVR1960');

    await switchTo(r, WEB);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.queueInfo.mode).toBe('chapter');
    expect(engineRef()).toBe('John 3:16');
    r.unmount();
  });

  /** Queue `list` as a playlist, voice its verse `at`, and let it speak. */
  async function playList(
    r: ReturnType<typeof render>,
    list: {book: string; chapter: number; verse: number; text: string}[],
    at: number,
  ) {
    act(() => engine!.loadChapter(list, {mode: 'playlist', label: 'Día 1'}));
    act(() => engine!.goToVerse(at));
    act(() => {
      engine!.play();
    });
    await letItSpeak();
    await settle(r);
    expect(engine!.queueInfo.mode).toBe('playlist');
    expect(engine!.state.contentVersionId).toBe(mockState.version.id);
  }

  // A list that IS this chapter whole (a plan day of one reading, `plan/[id]`
  // queues it as a playlist) is "this chapter": the voice follows the version
  // as before, or it would narrate RVR1960 under the WEB text (Sprint 102).
  it('a list that is Juan 3 whole (a plan day) still re-syncs to WEB, on the same verse', async () => {
    const r = await openOn(RVR);
    const whole = Array.from({length: 36}, (_, i) => ({
      book: 'Juan',
      chapter: 3,
      verse: i + 1,
      text: `rvr ${i + 1}`,
    }));
    await playList(r, whole, 15);

    await switchTo(r, WEB);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineRef()).toBe('John 3:16');
    expect(engine!.state.isPlaying).toBe(true);
    r.unmount();
  });

  // A list of a few verses of this chapter is not "this chapter": loading
  // the chapter would turn two verses into thirty-six.
  it('[Juan 3:16, Juan 3:17] stays a list of two', async () => {
    const r = await openOn(RVR);
    await playList(
      r,
      [
        {book: 'Juan', chapter: 3, verse: 16, text: 'rvr 16'},
        {book: 'Juan', chapter: 3, verse: 17, text: 'rvr 17'},
      ],
      1,
    );

    await switchTo(r, WEB);
    expect(engine!.queueInfo).toEqual({mode: 'playlist', label: 'Día 1'});
    expect(
      engine!.verses.map(v => `${v.book} ${v.chapter}:${v.verse}`),
    ).toEqual(['Juan 3:16', 'Juan 3:17']);
    expect(engineRef()).toBe('Juan 3:17');
    r.unmount();
  });

  /** Verses from..to of `book` `chapter`, as a list queues them. */
  const run = (book: string, chapter: number, from: number, to: number) =>
    Array.from({length: to - from + 1}, (_, i) => ({
      book,
      chapter,
      verse: from + i,
      text: `rvr ${chapter}:${from + i}`,
    }));
  const refs = () =>
    engine!.verses.map(v => `${v.book} ${v.chapter}:${v.verse}`);

  // Each list below fails exactly ONE clause of "this chapter whole" and
  // stays a list after the switch (revisor revL, S200).
  it.each([
    ['Juan 3:1-10 (ends far short of the last verse)', run('Juan', 3, 1, 10)],
    ['Juan 3:20-36 (does not start at verse 1)', run('Juan', 3, 20, 36)],
    [
      '[Juan 3:1, Juan 3:36] (a gap: first and last only)',
      [...run('Juan', 3, 1, 1), ...run('Juan', 3, 36, 36)],
    ],
    [
      '[Juan 3:1, Juan 4:36] (another chapter)',
      [...run('Juan', 3, 1, 1), ...run('Juan', 4, 36, 36)],
    ],
    [
      'Juan 3:1-35 + Juan 4:36 (numbers like Juan 3 whole, another chapter)',
      [...run('Juan', 3, 1, 35), ...run('Juan', 4, 36, 36)],
    ],
    // The borders of each clause (revisor revL3, S200 #3): one past the
    // "three short" end, the start at 2, a jump of three.
    ['Juan 3:1-32 (ends four short of the last verse)', run('Juan', 3, 1, 32)],
    ['Juan 3:2-36 (starts at verse 2)', run('Juan', 3, 2, 36)],
    [
      '[Juan 3:1, Juan 3:4-36] (a jump of three)',
      [...run('Juan', 3, 1, 1), ...run('Juan', 3, 4, 36)],
    ],
    [
      'Juan 3:1-35 + Hechos 3:36 (same chapter number, another book)',
      [...run('Juan', 3, 1, 35), ...run('Hechos', 3, 36, 36)],
    ],
  ])('%s stays the list', async (_label, list) => {
    const r = await openOn(RVR);
    await playList(r, list, 0);
    const before = refs();

    await switchTo(r, WEB);
    expect(engine!.queueInfo).toEqual({mode: 'playlist', label: 'Día 1'});
    expect(refs()).toEqual(before);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  // A plan day whose chapter ends on another number in the new version
  // (`bible-seed.db`: Romanos 14, RVR1960 1-23 / WEB 1-26; Romanos 16, 1-27 /
  // 1-24) is still this chapter whole: it follows the version, as in the base.
  it.each([
    [14, 23, 'Romans 14:10'],
    [16, 27, 'Romans 16:10'],
  ])(
    'a plan day of Romanos %i (RVR1960 1-%i) follows WEB',
    async (chapter, last, ref) => {
      mockState.params = {book: 'Romanos', chapter: String(chapter)};
      const r = await openOn(RVR);
      await playList(r, run('Romanos', chapter, 1, last), 9);

      await switchTo(r, WEB);
      expect(engine!.state.contentVersionId).toBe('WEB');
      expect(engineRef()).toBe(ref);
      r.unmount();
    },
  );

  // A version can omit a verse (WEB has no Hechos 8:37 in `bible-seed.db`):
  // a plan day built in WEB jumps a number and is still the chapter whole.
  it('a plan day of Juan 3 built in WEB without 3:20 follows RVR1960', async () => {
    mockWebMissing = 20;
    const r = await openOn(WEB);
    const day = run('John', 3, 1, 36).filter(v => v.verse !== 20);
    await playList(r, day, 24);
    expect(engineRef()).toBe('John 3:26');

    await switchTo(r, RVR);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engineRef()).toBe('Juan 3:26');
    r.unmount();
  });
});
