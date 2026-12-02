/**
 * R9-798 — the collapsed mini player's button while a verse is being
 * started (S201 emulator: ~1 s after a version re-sync with the voice on, it
 * read «Reproducir audio» and a tap restarted the same verse, 14:25 twice).
 *
 * `speakVerseByIndex` sets `isLoading` and sends the speak; `isPlaying`
 * waits for the engine's onStart (1.2-1.8 s on the emulator's TTS, log of
 * S201 17:04:13-15). The collapsed button read only `isPlaying`, and
 * `togglePlayPause` called play() again: the same verse from the start. Now
 * a verse being started reads as playing, and a tap pauses it.
 *
 * Lo REAL: the reader screen (its version re-sync, relocated RVR1960 16:26 →
 * WEB 14:25, and «Escuchar»), AudioPlayerProvider and MiniAudioPlayer. Lo
 * sustituido: expo-speech (the test delivers onStart and onStopped as the
 * device does), the SQLite layer (Romans 14 and 16 as in `bible-seed.db`),
 * premium (on), the reader's sheets, the mini player's heavy children and
 * the contexts this behaviour does not read. Scaffold:
 * `readerAudioDoxologyR9772` + `miniAudioPlayerCloseRealProvider`.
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
    Stack: {Screen: () => null},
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
const pressMini = (r: Screen) =>
  fireEvent.press(
    r.queryByLabelText(t.audio.a11y.pause) ??
      r.getByLabelText(t.audio.a11y.play),
  );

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

/** RVR1960 Romanos 16:26 playing (its onStart delivered). */
async function playing1626() {
  const r = await openRomanos16();
  fireEvent.press(r.getByText(t.verse.audio));
  await wait(150);
  act(() => lastCall()[1].onStart());
  act(() => engine!.goToVerse(25));
  await wait(20);
  const old = lastCall();
  expect(old[0]).toBe('rvr 16:26');
  act(() => old[1].onStart());
  await settle(r);
  expect(engine!.state.isPlaying).toBe(true);
  expect(miniLabel(r)).toBe('pause');
  return {r, old: old[1] as {onStopped: () => void}};
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Romanos', chapter: '16'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

/**
 * Switch to WEB and return as soon as the re-sync has loaded WEB Romans 14
 * (relocated 16:26 → 14:25), usually before its delayed play() (100 ms, a
 * real timer: not asserted, no case depends on it).
 */
async function switchToWeb(r: Screen) {
  mockState.version = WEB;
  for (let i = 0; i < 200 && engine!.state.contentVersionId !== 'WEB'; i++) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => setTimeout(res, 2));
    });
  }
  expect(engine!.state.contentVersionId).toBe('WEB');
}

describe('R9-798 — the collapsed button while a verse is being started', () => {
  it('re-sync RVR1960 16:26 → WEB 14:25, before onStart: «Pausar», and a tap pauses (no restart)', async () => {
    const {r, old} = await playing1626();
    mockSpeak.mockClear();

    await switchToWeb(r);
    // Best effort at the device's order (S201 log, 17:04:13.556 / .562):
    // the old utterance's stop lands, then the re-sync's delayed play()
    // speaks. Either order ends the same (the next case pins the other).
    act(() => old.onStopped());
    await wait(200);
    expect(spoken()).toEqual(['web 14:25']);
    expect(engineAt()).toBe('14:25');
    expect(engine!.state).toEqual(
      expect.objectContaining({isPlaying: false, isLoading: true}),
    );

    // Being started: the button says «Pausar audio» (it said «Reproducir»).
    expect(miniLabel(r)).toBe('pause');

    // A tap pauses it; it does not speak 14:25 again.
    pressMini(r);
    await wait(50);
    expect(spoken()).toEqual(['web 14:25']);
    expect(engine!.state).toEqual(
      expect.objectContaining({
        isPlaying: false,
        isPaused: true,
        isLoading: false,
      }),
    );
    // The engine's late onStart does not undo the pause (R9-426's run).
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engine!.state.isPlaying).toBe(false);
    expect(miniLabel(r)).toBe('play');
    expect(engineAt()).toBe('14:25');
    r.unmount();
  });

  // The old utterance's stop arrived ~1 s after the load on the emulator
  // (17:04:12.588 → 13.556), 6 ms before the delayed play(): the other order
  // is the same race. A stop of the replaced run lands on the new verse.
  it('re-sync, the old stop lands after the new speak: still «Pausar», and a tap pauses', async () => {
    const {r, old} = await playing1626();
    mockSpeak.mockClear();

    await switchToWeb(r);
    await wait(200);
    expect(spoken()).toEqual(['web 14:25']);
    act(() => old.onStopped());
    await settle(r);
    expect(engine!.state).toEqual(
      expect.objectContaining({isPlaying: false, isLoading: true}),
    );
    expect(miniLabel(r)).toBe('pause');

    pressMini(r);
    await wait(50);
    expect(spoken()).toEqual(['web 14:25']);
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  it('re-sync, the old stop lands after the new onStart: still playing, «Pausar»', async () => {
    const {r, old} = await playing1626();
    mockSpeak.mockClear();

    await switchToWeb(r);
    await wait(200);
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engine!.state.isPlaying).toBe(true);
    act(() => old.onStopped());
    await settle(r);
    expect(engine!.state).toEqual(
      expect.objectContaining({isPlaying: true, isPaused: false}),
    );
    expect(miniLabel(r)).toBe('pause');

    pressMini(r);
    await wait(50);
    expect(spoken()).toEqual(['web 14:25']);
    expect(engine!.state.isPaused).toBe(true);
    r.unmount();
  });

  // The stop of the CURRENT verse (the system took the TTS engine) still
  // shows it stopped: only a replaced run's stop is ignored.
  it('control: the stop of the verse playing now still marks it paused', async () => {
    const {r, old} = await playing1626();
    act(() => old.onStopped());
    await settle(r);
    expect(engine!.state).toEqual(
      expect.objectContaining({isPlaying: false, isPaused: true}),
    );
    expect(miniLabel(r)).toBe('play');
    r.unmount();
  });

  it('a plain «Escuchar» (no re-sync), before onStart: «Pausar», and a tap pauses', async () => {
    const r = await openRomanos16();
    fireEvent.press(r.getByText(t.verse.audio));
    await wait(150);
    expect(spoken()).toEqual(['rvr 16:1']);
    expect(engine!.state.isLoading).toBe(true);
    expect(miniLabel(r)).toBe('pause');

    pressMini(r);
    await wait(50);
    expect(spoken()).toEqual(['rvr 16:1']);
    expect(engine!.state).toEqual(
      expect.objectContaining({isPlaying: false, isPaused: true}),
    );
    r.unmount();
  });

  // Controls, the same before and after: playing, a tap pauses; paused, a
  // tap plays the verse it stopped on.
  it('control: playing → tap pauses; paused → tap plays the same verse', async () => {
    const {r} = await playing1626();
    mockSpeak.mockClear();
    pressMini(r);
    await wait(50);
    expect(engine!.state.isPlaying).toBe(false);
    expect(miniLabel(r)).toBe('play');
    expect(spoken()).toEqual([]);

    pressMini(r);
    await wait(50);
    expect(spoken()).toEqual(['rvr 16:26']);
    act(() => lastCall()[1].onStart());
    await settle(r);
    expect(engine!.state.isPlaying).toBe(true);
    expect(miniLabel(r)).toBe('pause');
    r.unmount();
  });
});
