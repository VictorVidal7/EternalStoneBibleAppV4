/**
 * R9-798 — the reader's own play/pause buttons (the header's and the
 * toolbar's) while a verse is being started (speak sent, onStart not back:
 * ~1-2 s on a slow TTS engine).
 *
 * Measured by revA (S202, P6): the mini player said «Pausar audio» (dA,
 * 4c2e804b) and the reader's toolbar said «Escuchar»; a tap on it reloaded
 * the chapter and spoke the same verse again (two «rvr 16:1»). Now both read
 * a verse being started as playing, like the mini: «Pausa», and a tap pauses.
 *
 * Lo REAL: the reader screen (its header rendered), AudioPlayerProvider and
 * MiniAudioPlayer. Lo sustituido: as in readerAudioDeferredPlayR9798 (its
 * scaffold; the reader's 100 ms deferred plays are captured and run by the
 * test).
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
  params: {book: 'Romanos', chapter: '16'},
};
// RVR1960 14 = 1-23 and 16 = 1-27; WEB 14 = 1-26 and 16 = 1-24.
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) => {
    const web = version === 'WEB';
    const count = chapter === 14 ? (web ? 26 : 23) : web ? 24 : 27;
    return Array.from({length: count}, (_, i) => ({
      id: chapter * 100 + i + 1,
      bookNumber: bookId,
      book: web ? 'Romans' : 'Romanos',
      chapter,
      verse: i + 1,
      text: `${web ? 'web' : 'rvr'} ${chapter}:${i + 1}`,
      version,
    }));
  },
);

jest.mock('react-native-reanimated', () => {
  const R = require('react');
  const base = require('react-native-reanimated/mock');
  const interpolate = (x: number, input: number[], output: number[]) => {
    const t = Math.max(0, Math.min(1, (x - input[0]) / (input[1] - input[0])));
    return output[0] + (output[1] - output[0]) * t;
  };
  return {
    ...base,
    __esModule: true,
    default: base.default ?? base,
    useSharedValue: (init: unknown) => R.useRef({value: init}).current,
    interpolate,
  };
});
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
    usePathname: () => '/verse',
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
    // The header is rendered: its play/pause button is one of the two.
    Stack: {
      Screen: ({options}: {options?: {headerRight?: () => unknown}}) =>
        options?.headerRight?.() ?? null,
    },
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-blur', () => {
  const R = require('react');
  const {View} = require('react-native');
  return {
    BlurView: (props: {children?: unknown}) =>
      R.createElement(View, null, props.children),
  };
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('react-native-gesture-handler', () => {
  const chain: object = new Proxy({}, {get: () => () => chain});
  return {
    Gesture: new Proxy({}, {get: () => () => chain}),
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
jest.mock('@hooks/useReducedMotion', () => ({useReducedMotion: () => false}));
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@hooks/useBackHandlerStep', () => ({useBackHandlerStep: () => {}}));
jest.mock('@context/ToastContext', () => {
  const value = {
    show: jest.fn(),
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
    isFavorite: () => false,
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
  const value = {isPremium: true, isLoading: false};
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
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@components/ui/AppText', () => {
  const R = require('react');
  const {Text} = require('react-native');
  return {AppText: (props: object) => R.createElement(Text, props)};
});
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
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
jest.mock('../src/features/audio/lib/narrationVoice', () => ({
  ...jest.requireActual('../src/features/audio/lib/narrationVoice'),
  shouldPromptForSpainVoice: () => false,
}));
// The expanded panel's controls (they disable on `isLoading` already) are
// out: the only play/pause label on screen is the collapsed button's.
jest.mock('../src/features/audio/components/AudioControls', () => ({
  AudioControls: () => null,
}));
jest.mock('../src/features/audio/components/AudioProgressBar', () => ({
  MiniVerseProgress: () => null,
}));
jest.mock('../src/features/audio/components/VerseScrubber', () => ({
  VerseScrubber: () => null,
}));
jest.mock('../src/features/audio/components/AudioWaveform', () => ({
  AudioWaveform: () => null,
}));
jest.mock('../src/features/audio/components/AudioSpeedSelector', () => ({
  AudioSpeedSelector: () => null,
}));
jest.mock('../src/features/audio/components/SleepTimerModal', () => ({
  SleepTimerModal: () => null,
}));
jest.mock('../src/features/audio/components/AudioQueueSheet', () => ({
  AudioQueueSheet: () => null,
}));
jest.mock('../src/features/audio/components/VoiceSelector', () => ({
  VoiceSelector: () => null,
}));

import {ReaderPreferencesProvider} from '../src/context/ReaderPreferencesContext';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {MiniAudioPlayer} from '../src/features/audio/components/MiniAudioPlayer';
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
    <MiniAudioPlayer />
    <EngineProbe />
  </AudioPlayerProvider>
);
type Screen = ReturnType<typeof render>;

async function settle(r: Screen) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => setTimeout(res, 0));
    });
  }
}
const wait = (ms: number) =>
  act(async () => {
    await new Promise(res => setTimeout(res, ms));
  });
const lastCall = () => mockSpeak.mock.calls[mockSpeak.mock.calls.length - 1];
const spoken = () => mockSpeak.mock.calls.map(c => String(c[0]));
const engineAt = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.chapter}:${v.verse}` : null;
};
/** What the collapsed button says: «Pausar audio» or «Reproducir audio». */
const miniLabel = (r: Screen) =>
  r.queryByLabelText(t.audio.a11y.pause)
    ? 'pause'
    : r.queryByLabelText(t.audio.a11y.play)
      ? 'play'
      : 'none';

async function openRomanos16(): Promise<Screen> {
  mockState.version = RVR;
  mockState.params = {book: 'Romanos', chapter: '16'};
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(45, 16, 'RVR1960'),
  );
  await settle(r);
  return r;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Romanos', chapter: '16'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

// The reader's deferred plays (its only 100 ms timers), held until the test
// runs them: the user's tap lands first, as on a slow device.
const realSetTimeout = global.setTimeout;
const realClearTimeout = global.clearTimeout;
let deferred = new Map<number, () => void>();
let nextDeferredId = 900000;
beforeEach(() => {
  deferred = new Map();
  jest.spyOn(global, 'setTimeout').mockImplementation(((
    fn: () => void,
    ms?: number,
    ...rest: unknown[]
  ) => {
    if (ms === 100) {
      const id = nextDeferredId++;
      deferred.set(id, fn);
      return id;
    }
    return realSetTimeout(fn, ms, ...rest);
  }) as unknown as typeof setTimeout);
  jest.spyOn(global, 'clearTimeout').mockImplementation(((id: unknown) => {
    if (deferred.delete(id as number)) return;
    realClearTimeout(id as ReturnType<typeof setTimeout>);
  }) as unknown as typeof clearTimeout);
});
afterEach(() => {
  jest.restoreAllMocks();
});

/** Run the deferred plays still held (none cleared), then let them speak. */
async function runDeferred() {
  const fns = [...deferred.values()];
  deferred.clear();
  for (const fn of fns) act(() => fn());
  await wait(20);
}

/** RVR1960 Romanos 16:`verse` playing (its onStart delivered). */
async function playingAt(verse: number) {
  const r = await openRomanos16();
  fireEvent.press(r.getByText(t.verse.audio));
  await settle(r);
  expect(deferred.size).toBe(1);
  await runDeferred();
  act(() => lastCall()[1].onStart());
  act(() => engine!.goToVerse(verse - 1));
  await wait(20);
  const old = lastCall();
  expect(old[0]).toBe(`rvr 16:${verse}`);
  act(() => old[1].onStart());
  await settle(r);
  expect(engine!.state.isPlaying).toBe(true);
  mockSpeak.mockClear();
  return {r, old: old[1] as {onStopped: () => void}};
}

/** Switch the reader's version and let the re-sync load (play deferred). */
async function switchTo(r: Screen, version: Version) {
  mockState.version = version;
  for (
    let i = 0;
    i < 200 && engine!.state.contentVersionId !== version.id;
    i++
  ) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => realSetTimeout(res, 2));
    });
  }
  expect(engine!.state.contentVersionId).toBe(version.id);
  await settle(r);
}

/** What the reader's toolbar button says: «Pausar» or «Audio». */
const toolbarSays = (r: Screen) =>
  r.queryByText(t.verse.pause)
    ? 'pause'
    : r.queryByText(t.verse.audio)
      ? 'listen'
      : 'none';
/** What the header button says (its accessibility label). */
const headerSays = (r: Screen) =>
  r.queryByLabelText(t.verse.pause)
    ? 'pause'
    : r.queryByLabelText(t.verse.audio)
      ? 'listen'
      : 'none';

/** Press the toolbar button, whatever it says. */
const pressToolbar = (r: Screen) =>
  fireEvent.press(r.queryByText(t.verse.pause) ?? r.getByText(t.verse.audio));
/** Press the header button, whatever it says. */
const pressHeader = (r: Screen) =>
  fireEvent.press(
    r.queryByLabelText(t.verse.pause) ?? r.getByLabelText(t.verse.audio),
  );

/** «Escuchar» pressed, its deferred play run: 16:1 sent, onStart not back. */
async function starting() {
  const r = await openRomanos16();
  fireEvent.press(r.getByText(t.verse.audio));
  await settle(r);
  await runDeferred();
  await settle(r);
  expect(spoken()).toEqual(['rvr 16:1']);
  expect(engine!.state.isLoading).toBe(true);
  expect(engine!.state.isPlaying).toBe(false);
  return r;
}

describe('R9-798 — the reader buttons while a verse is being started', () => {
  it('both say «Pausar», like the mini', async () => {
    const r = await starting();
    expect(miniLabel(r)).toBe('pause');
    expect(toolbarSays(r)).toBe('pause');
    expect(headerSays(r)).toBe('pause');
    r.unmount();
  });

  it('a tap on the toolbar pauses it, no restart', async () => {
    const r = await starting();
    pressToolbar(r);
    await settle(r);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['rvr 16:1']);
    expect(engine!.state.isPaused).toBe(true);
    expect(toolbarSays(r)).toBe('listen');
    r.unmount();
  });

  it('a tap on the header button pauses it, no restart', async () => {
    const r = await starting();
    pressHeader(r);
    await settle(r);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['rvr 16:1']);
    expect(engine!.state.isPaused).toBe(true);
    expect(headerSays(r)).toBe('listen');
    r.unmount();
  });

  it('right after a version re-sync (16:3 → WEB, starting): «Pausar», a tap pauses', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['web 16:3']);
    expect(engine!.state.isLoading).toBe(true);
    expect(toolbarSays(r)).toBe('pause');
    pressToolbar(r);
    await settle(r);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['web 16:3']);
    expect(engineAt()).toBe('16:3');
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('control: playing (onStart back), the toolbar says «Pausar» and pauses', async () => {
    const r = await starting();
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(toolbarSays(r)).toBe('pause');
    fireEvent.press(r.getByText(t.verse.pause));
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);
    expect(spoken()).toEqual(['rvr 16:1']);
    r.unmount();
  });

  it('control: paused, the toolbar says «Audio» and plays again', async () => {
    const r = await starting();
    act(() => lastCall()[1].onStart());
    await settle(r);
    fireEvent.press(r.getByText(t.verse.pause));
    await settle(r);
    expect(toolbarSays(r)).toBe('listen');
    fireEvent.press(r.getByText(t.verse.audio));
    await settle(r);
    await runDeferred();
    expect(spoken()).toEqual(['rvr 16:1', 'rvr 16:1']);
    r.unmount();
  });
});
