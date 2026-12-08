/**
 * R9-798 (W1) — the play the reader defers after a load (100 ms: the version
 * re-sync, its relocated branch, «Escuchar» and «Escuchar desde aquí») must
 * not restart a verse the user already started in that window, nor wake a
 * pause the user made in it.
 *
 * Measured by dA (S202, `dA-r798-W1-roja`): after RVR1960 Romanos 16:26 →
 * WEB (relocated to Romans 14:25), a tap on the mini between the load and
 * the deferred play spoke 14:25, and the deferred play spoke it again from
 * the start. dA's probe raced the real 100 ms timer; here the reader's 100 ms
 * timers are captured and run by the test, after the tap (forced order).
 *
 * Lo REAL: the reader screen, AudioPlayerProvider and MiniAudioPlayer. Lo
 * sustituido: expo-speech (the test delivers onStart and onStopped), the
 * SQLite layer (Romans 14 and 16 as in `bible-seed.db`), premium (on), the
 * reader's sheets, the mini player's heavy children and the contexts this
 * behaviour does not read; `getLastPosition` goes through a spy that calls
 * the real store unless a test holds the read (R9-845). Scaffold: dA's probe (`readerAudioDoxologyR9772`
 * + `miniAudioPlayerCloseRealProvider`).
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import {AppState} from 'react-native';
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

beforeEach(async () => {
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Romanos', chapter: '16'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

const KJV: Version = {
  id: 'KJV',
  language: 'en',
  name: 'KJV',
  abbreviation: 'KJV',
};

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

describe('R9-798 W1 — a tap between a load and the deferred play', () => {
  it('relocated re-sync (RVR1960 16:26 → WEB 14:25), the mini tapped: 14:25 once', async () => {
    const {r, old} = await playingAt(26);
    await switchTo(r, WEB);
    act(() => old.onStopped());
    expect(spoken()).toEqual([]);
    expect(miniLabel(r)).toBe('play');
    expect(deferred.size).toBe(1);
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 14:25']);

    await runDeferred();
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('re-sync in the same chapter (16:3 → WEB), the mini tapped: 16:3 once', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    expect(deferred.size).toBe(1);
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 16:3']);

    await runDeferred();
    expect(spoken()).toEqual(['web 16:3']);
    expect(engineAt()).toBe('16:3');
    r.unmount();
  });

  it('play then pause in the window: the deferred play does not wake it', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    pressMini(r);
    await wait(20);
    await settle(r);
    pressMini(r);
    await wait(20);
    await settle(r);
    expect(engine!.state.isPaused).toBe(true);

    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['web 16:3']);
    expect(engine!.state.isPaused).toBe(true);
    expect(engine!.state.isLoading).toBe(false);
    r.unmount();
  });

  // The guard reads `isPaused` as the user's pause. The late stop of the run
  // the re-sync replaced also lands as a stop: it must not read as a pause
  // (dA's `isCurrentRun` guard in `onStopped`, 4c2e804b, keeps it out).
  it('control: the old run stops late, no tap: the deferred play still resumes once', async () => {
    const {r, old} = await playingAt(26);
    await switchTo(r, WEB);
    act(() => old.onStopped());
    await settle(r);
    expect(engine!.state.isPaused).toBe(false);

    await runDeferred();
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('control: no tap, the deferred play resumes in the new version once', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    expect(spoken()).toEqual([]);

    await runDeferred();
    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('two re-syncs before the deferred play (RVR1960 → WEB → KJV): KJV once', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    await switchTo(r, KJV);
    expect(spoken()).toEqual([]);
    expect(deferred.size).toBe(1);

    await runDeferred();
    expect(spoken()).toEqual(['rvr 16:3']);
    expect(engine!.state.contentVersionId).toBe('KJV');
    expect(engineAt()).toBe('16:3');
    r.unmount();
  });

  // The relocated branch counts a pending deferred play as playing too
  // (revisor revL3, S202, P7): RVR1960 16:26 → KJV (same chapter, its play
  // still deferred) → WEB (relocated to 14:25) inside 100 ms ended silent
  // without it (their mutation M3).
  it('RVR1960 16:26 → KJV → WEB (relocated) before the deferred play: 14:25 once', async () => {
    const {r} = await playingAt(26);
    await switchTo(r, KJV);
    expect(deferred.size).toBe(1);
    await switchTo(r, WEB);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('a re-sync while the verse is still starting resumes in the new version', async () => {
    const {r} = await playingAt(3);
    act(() => {
      engine!.pause();
    });
    await settle(r);
    act(() => engine!.play());
    await wait(20);
    await settle(r);
    expect(engine!.state.isLoading).toBe(true);
    expect(spoken()).toEqual(['rvr 16:3']);

    await switchTo(r, WEB);
    await runDeferred();
    expect(spoken()).toEqual(['rvr 16:3', 'web 16:3']);
    r.unmount();
  });

  it('«Escuchar», the mini tapped before the deferred play: 16:1 once', async () => {
    const r = await openRomanos16();
    fireEvent.press(r.getByText(t.verse.audio));
    await settle(r);
    expect(deferred.size).toBe(1);
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['rvr 16:1']);

    await runDeferred();
    expect(spoken()).toEqual(['rvr 16:1']);
    r.unmount();
  });

  // One deferred play at a time: after two re-syncs only the last is alive,
  // and the unmount clears it (no timer left behind).
  it('unmounted after two re-syncs with the deferred play pending: none left', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    await switchTo(r, KJV);
    expect(deferred.size).toBe(1);
    r.unmount();
    expect(deferred.size).toBe(0);
  });

  // A queue loaded from elsewhere in the window (a list, with its own play):
  // the reader's deferred play belongs to the queue it loaded.
  it('another queue loaded in the window: the deferred play does not start it', async () => {
    const {r} = await playingAt(3);
    await switchTo(r, WEB);
    act(() =>
      engine!.loadChapter(
        [
          {book: 'Romans', chapter: 8, verse: 28, text: 'web 8:28'},
          {book: 'Romans', chapter: 8, verse: 29, text: 'web 8:29'},
        ],
        {mode: 'playlist', label: 'Mis favoritos'},
      ),
    );
    await settle(r);

    await runDeferred();
    expect(spoken()).toEqual([]);
    expect(engine!.queueInfo.mode).toBe('playlist');
    r.unmount();
  });
});

// R9-845 (S207, emu2 on the device) — «Escuchar» and HOME within the second
// before the deferred play: Android froze the reader's timer with the host,
// and on the way back the play ran and the chapter sounded with no new tap.
// The play is dropped if a 'background' came since the ask; the ask is the
// tap, before the saved position is read (most of that second).
const mockGetLastPosition = jest.fn();
jest.mock('../src/features/audio/lib/playbackPositionStore', () => {
  const actual = jest.requireActual(
    '../src/features/audio/lib/playbackPositionStore',
  );
  return {
    ...actual,
    getLastPosition: (...args: unknown[]) => mockGetLastPosition(...args),
  };
});
// Every test of this file reads the real store unless it holds the read.
beforeEach(() => {
  mockGetLastPosition.mockImplementation(
    jest.requireActual('../src/features/audio/lib/playbackPositionStore')
      .getLastPosition,
  );
});

describe('R9-845 — «Escuchar», then the app leaves before the deferred play', () => {
  /** The AppState handlers of the trees mounted in THIS test. */
  function sendAppState(next: string) {
    const handlers = (AppState.addEventListener as jest.Mock).mock.calls
      .filter(([type]) => type === 'change')
      .map(([, handler]) => handler as (s: string) => void);
    expect(handlers.length).toBeGreaterThan(0);
    act(() => handlers.forEach(handler => handler(next)));
  }

  beforeEach(() => {
    (AppState.addEventListener as jest.Mock).mockClear();
  });

  it('HOME inside the deferred window, back, the timer runs: silent until a tap', async () => {
    const r = await openRomanos16();
    fireEvent.press(r.getByText(t.verse.audio));
    await settle(r);
    expect(deferred.size).toBe(1);

    sendAppState('background');
    sendAppState('active');
    await runDeferred();
    await settle(r);

    expect(spoken()).toEqual([]);
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['rvr 16:1']);
    r.unmount();
  });

  it('HOME while the saved position is read, back: silent', async () => {
    let release: (value: null) => void = () => undefined;
    mockGetLastPosition.mockImplementation(
      () => new Promise(res => (release = res as (value: null) => void)),
    );
    const r = await openRomanos16();
    fireEvent.press(r.getByText(t.verse.audio));
    await wait(10);
    expect(deferred.size).toBe(0);

    sendAppState('background');
    sendAppState('active');
    await act(async () => release(null));
    await settle(r);
    expect(deferred.size).toBe(1);
    await runDeferred();

    expect(spoken()).toEqual([]);
    r.unmount();
  });

  // A deep link with the app in front: its own navigation runs between its
  // 'background' and its 'active' (R9-822), and may start the audio there
  // (?audioResume=1). An ask made after the 'background' still plays.
  it('control: the ask lands between a link’s background and active: it plays once', async () => {
    const r = await openRomanos16();
    sendAppState('background');
    fireEvent.press(r.getByText(t.verse.audio));
    await settle(r);
    sendAppState('active');
    expect(deferred.size).toBe(1);
    await runDeferred();

    expect(spoken()).toEqual(['rvr 16:1']);
    r.unmount();
  });

  // A dropped play leaves nothing pending (revA R1, S209): the version
  // re-sync reads a pending deferred play as «playing» and would resume it.
  it('a dropped play, then a version switch: still silent', async () => {
    const r = await openRomanos16();
    fireEvent.press(r.getByText(t.verse.audio));
    await settle(r);
    sendAppState('background');
    sendAppState('active');
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual([]);

    await switchTo(r, WEB);
    await runDeferred();
    await settle(r);

    expect(spoken()).toEqual([]);
    expect(miniLabel(r)).toBe('play');
    r.unmount();
  });

  // R9-850 (S210, d5a) — the relocated re-sync awaits the other chapter
  // before it defers the play: a HOME during that load must count too.
  // Android freezes the JS timers with the host, the background pause's
  // 40 ms settle included: here it is held until 'active' clears it.
  // `loadFails`: the other chapter does not load, and the re-sync falls back
  // to this chapter in the new version (`loadRelocatedAudio` gives null).
  async function homeWhileRelocatedLoads(loadFails: boolean) {
    const {r, old} = await playingAt(26);
    const original = mockGetChapter.getMockImplementation()!;
    let release: () => void = () => undefined;
    mockGetChapter.mockImplementation(async (b, c, v) => {
      if (c === 14 && v === 'WEB') {
        await new Promise<void>(res => (release = res));
        if (loadFails) throw new Error('chapter unavailable');
      }
      return original(b, c, v);
    });
    mockState.version = WEB;
    const loadsWeb14 = () =>
      mockGetChapter.mock.calls.some(([, c, v]) => c === 14 && v === 'WEB');
    for (let i = 0; i < 200 && !loadsWeb14(); i++) {
      await act(async () => {
        r.rerender(tree());
        await new Promise(res => realSetTimeout(res, 2));
      });
    }
    expect(loadsWeb14()).toBe(true);
    expect(deferred.size).toBe(0);

    const timer = global.setTimeout as unknown as jest.Mock;
    const unfrozen = timer.getMockImplementation()!;
    timer.mockImplementation(
      (fn: () => void, ms?: number, ...rest: unknown[]) =>
        ms === 40 ? 800001 : unfrozen(fn, ms, ...rest),
    );
    sendAppState('background');
    await act(async () => release());
    expect(deferred.size).toBe(1);
    expect(engine!.state.contentVersionId).toBe('WEB');
    sendAppState('active');
    timer.mockImplementation(unfrozen);
    mockGetChapter.mockImplementation(original);
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
    return r;
  }

  it('HOME while the relocated re-sync loads the other chapter, back: silent', async () => {
    const r = await homeWhileRelocatedLoads(false);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('14:25');
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('the same, the other chapter fails to load (this chapter instead): silent', async () => {
    const r = await homeWhileRelocatedLoads(true);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('16:24');
    expect(miniLabel(r)).toBe('play');
    r.unmount();
  });

  // R9-852 (S210, rev5a sondas G y H) — the re-sync waits for the reader's
  // OWN text in the new version (`versesVersionId`): a HOME during that first
  // load was not counted (the ask was taken when it landed) and the play
  // sounded on the way back. The ask is the switch. The 40 ms settle of the
  // background pause is held, as Android freezes it with the host.
  // `web14Fails`: the relocated branch falls back to this chapter.
  async function homeWhileOwnTextLoads(verse: number, web14Fails = false) {
    const {r, old} = await playingAt(verse);
    const original = mockGetChapter.getMockImplementation()!;
    let release: () => void = () => undefined;
    mockGetChapter.mockImplementation(async (b, c, v) => {
      if (c === 16 && v === 'WEB') {
        await new Promise<void>(res => (release = res));
      }
      if (c === 14 && v === 'WEB' && web14Fails) {
        throw new Error('chapter unavailable');
      }
      return original(b, c, v);
    });
    mockState.version = WEB;
    const loadsWeb16 = () =>
      mockGetChapter.mock.calls.some(([, c, v]) => c === 16 && v === 'WEB');
    for (let i = 0; i < 200 && !loadsWeb16(); i++) {
      await act(async () => {
        r.rerender(tree());
        await new Promise(res => realSetTimeout(res, 2));
      });
    }
    expect(loadsWeb16()).toBe(true);
    expect(engine!.state.contentVersionId).toBe('RVR1960');

    const timer = global.setTimeout as unknown as jest.Mock;
    const unfrozen = timer.getMockImplementation()!;
    timer.mockImplementation(
      (fn: () => void, ms?: number, ...rest: unknown[]) =>
        ms === 40 ? 800001 : unfrozen(fn, ms, ...rest),
    );
    sendAppState('background');
    await act(async () => release());
    for (let i = 0; i < 200 && engine!.state.contentVersionId !== 'WEB'; i++) {
      await act(async () => {
        r.rerender(tree());
        await new Promise(res => realSetTimeout(res, 2));
      });
    }
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(deferred.size).toBe(1);
    sendAppState('active');
    timer.mockImplementation(unfrozen);
    mockGetChapter.mockImplementation(original);
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
    return r;
  }

  it('R9-852: HOME while the reader loads its text in the new version (16:3), back: silent', async () => {
    const r = await homeWhileOwnTextLoads(3);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('16:3');
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('R9-852: the same, relocated (16:26 → WEB 14:25), back: silent', async () => {
    const r = await homeWhileOwnTextLoads(26);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('14:25');
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('R9-852: relocated, the other chapter fails to load (this chapter instead): silent', async () => {
    const r = await homeWhileOwnTextLoads(26, true);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('16:24');
    expect(miniLabel(r)).toBe('play');
    r.unmount();
  });

  // The ask is the switch, not before: a HOME and back before it (P), or a
  // link's 'background' before the switch it makes (L), still play.
  async function switchAfter(
    beforeSwitch: () => void,
    afterSwitch: () => void,
  ) {
    const {r, old} = await playingAt(3);
    beforeSwitch();
    mockState.version = WEB;
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => realSetTimeout(res, 0));
    });
    afterSwitch();
    await switchTo(r, WEB);
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  }

  it('R9-852 control: HOME and back before the switch: it resumes once', async () => {
    await switchAfter(
      () => {
        sendAppState('background');
        sendAppState('active');
      },
      () => undefined,
    );
  });

  it('R9-852 control: a link’s background, the switch, then active: it resumes once', async () => {
    await switchAfter(
      () => sendAppState('background'),
      () => sendAppState('active'),
    );
  });

  // Single use (rev1 Q1 and Q1b, S211): the switch is made in ANOTHER
  // chapter, where the reader lands with no re-sync (the engine is on 16);
  // HOME and back; then the reader arrives at the engine's chapter and that
  // landing re-syncs (R9-772's path). The switch's ask was used up at the
  // first landing and must not count here: it resumes, as before R9-852.
  async function switchElsewhereThenArrive(verse: number, at: number) {
    const {r, old} = await playingAt(verse);
    const loaded = (c: number, v: string) =>
      mockGetChapter.mock.calls.some(([, cc, vv]) => cc === c && vv === v);
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 200 && !done(); i++) {
        await act(async () => {
          r.rerender(tree());
          await new Promise(res => realSetTimeout(res, 2));
        });
      }
      expect(done()).toBe(true);
      await settle(r);
    };
    mockState.params = {book: 'Romanos', chapter: String(at)};
    await until(() => loaded(at, 'RVR1960'));
    mockState.version = WEB;
    await until(() => loaded(at, 'WEB'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    sendAppState('background');
    sendAppState('active');
    mockState.params = {book: 'Romanos', chapter: '16'};
    await until(() => engine!.state.contentVersionId === 'WEB');
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
    return r;
  }

  it('R9-852 single use: switch at 14, HOME and back, arrive at 16 (16:3): it resumes once', async () => {
    const r = await switchElsewhereThenArrive(3, 14);
    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('R9-852 single use: switch at 15, HOME and back, arrive at 16 (16:26 → WEB 14:25): it resumes once', async () => {
    const r = await switchElsewhereThenArrive(26, 15);
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });
});
