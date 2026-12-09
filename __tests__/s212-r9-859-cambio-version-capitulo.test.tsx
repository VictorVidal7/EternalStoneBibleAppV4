/**
 * R9-859 (S211, rev1 Q5) — the version switched in another chapter of the
 * reader (the engine stays on RVR1960 Romanos 16), then the reader goes back
 * to 16, and HOME while WEB 16 loads: on the way back the re-sync's deferred
 * play sounded (`web 16:3`) with no new tap. The ask of that re-sync is the
 * chapter change that loads the new version, as R9-852 made it the switch.
 *
 * Lo REAL: the reader screen, AudioPlayerProvider and MiniAudioPlayer. Lo
 * sustituido: expo-speech (the test delivers onStart and onStopped), the
 * SQLite layer (Romans 14 to 16 with the verse counts of `bible-seed.db`),
 * premium (on), the reader's sheets, the mini player's heavy children and
 * the contexts this behaviour does not read. Scaffold and timers:
 * `readerAudioDeferredPlayR9798.test.tsx` (its R9-852 block); the scenario:
 * rev1's probe Q5.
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
/** False: the reader is off screen (another tab); the player stays. */
let readerShown = true;
const tree = () => (
  <AudioPlayerProvider>
    <ReaderPreferencesProvider>
      {readerShown ? <VerseReadingScreen /> : null}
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
  readerShown = true;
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

// R9-859 (S211, rev1 Q5) — the version switched in ANOTHER chapter (14 or
// 15, where the reader lands with no re-sync: the engine stays on RVR1960
// 16), then the reader goes back to 16 and that landing re-syncs. A HOME
// while WEB 16 loads was not counted (R9-852's mark is born only with a
// version switch, and was used up at the first landing): the play sounded on
// the way back. The ask is the chapter change too. The 40 ms settle of the
// background pause is held, as Android freezes it with the host.
describe('R9-859 — switched in another chapter, then back to the engine’s', () => {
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

  const loaded = (c: number, v: string) =>
    mockGetChapter.mock.calls.some(([, cc, vv]) => cc === c && vv === v);
  async function until(r: Screen, done: () => boolean) {
    for (let i = 0; i < 200 && !done(); i++) {
      await act(async () => {
        r.rerender(tree());
        await new Promise(res => realSetTimeout(res, 2));
      });
    }
    expect(done()).toBe(true);
  }

  /** RVR1960 16:`verse` playing; the reader goes to `at` and switches to
   * WEB there (no re-sync: the engine stays on RVR1960 16). */
  async function switchedAt(verse: number, at: number) {
    const {r, old} = await playingAt(verse);
    mockState.params = {book: 'Romanos', chapter: String(at)};
    await until(r, () => loaded(at, 'RVR1960'));
    await settle(r);
    mockState.version = WEB;
    await until(r, () => loaded(at, 'WEB'));
    await settle(r);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    return {r, old};
  }

  /** Go to `chapter` with its WEB load held; `whileHeld` runs with the load
   * asked and not landed (HOME: the 40 ms settle frozen until 'active'). */
  async function goHolding(
    r: Screen,
    chapter: number,
    whileHeld: () => void,
    afterRelease: () => void = () => undefined,
  ) {
    const original = mockGetChapter.getMockImplementation()!;
    let release: () => void = () => undefined;
    mockGetChapter.mockImplementation(async (b, c, v) => {
      if (c === chapter && v === 'WEB') {
        await new Promise<void>(res => (release = res));
      }
      return original(b, c, v);
    });
    mockState.params = {book: 'Romanos', chapter: String(chapter)};
    await until(r, () => loaded(chapter, 'WEB'));
    whileHeld();
    await act(async () => release());
    afterRelease();
    mockGetChapter.mockImplementation(original);
  }

  /** HOME while the arrival's WEB load is held, back after it landed. */
  async function homeWhileArrivalLoads(
    r: Screen,
    old: {onStopped: () => void},
  ) {
    const timer = global.setTimeout as unknown as jest.Mock;
    const unfrozen = timer.getMockImplementation()!;
    await goHolding(r, 16, () => {
      timer.mockImplementation(
        (fn: () => void, ms?: number, ...rest: unknown[]) =>
          ms === 40 ? 800001 : unfrozen(fn, ms, ...rest),
      );
      sendAppState('background');
    });
    await until(r, () => engine!.state.contentVersionId === 'WEB');
    expect(deferred.size).toBe(1);
    sendAppState('active');
    timer.mockImplementation(unfrozen);
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
  }

  /** Land, deliver the old run's stop, run the deferred play. */
  async function landAndRun(r: Screen, old: {onStopped: () => void}) {
    await until(r, () => engine!.state.contentVersionId === 'WEB');
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);
  }

  it('R9-859: switch at 14, back to 16, HOME while WEB 16 loads, back: silent until a tap', async () => {
    const {r, old} = await switchedAt(3, 14);
    await homeWhileArrivalLoads(r, old);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('16:3');
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('R9-859: relocated (16:26, switch at 15, WEB 14:25), HOME while WEB 16 loads, back: silent until a tap', async () => {
    const {r, old} = await switchedAt(26, 15);
    await homeWhileArrivalLoads(r, old);

    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('14:25');
    expect(miniLabel(r)).toBe('play');
    pressMini(r);
    await wait(20);
    expect(spoken()).toEqual(['web 14:25']);
    r.unmount();
  });

  it('R9-859 control: switch at 14, back to 16 with no HOME: it resumes once', async () => {
    const {r, old} = await switchedAt(3, 14);
    mockState.params = {book: 'Romanos', chapter: '16'};
    await landAndRun(r, old);

    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('R9-859 control: a link’s background, the chapter change, active, then the landing: it resumes once', async () => {
    const {r, old} = await switchedAt(3, 14);
    sendAppState('background');
    await goHolding(r, 16, () => sendAppState('active'));
    await landAndRun(r, old);

    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  it('R9-859 control: switch at 14, HOME and back while 15 loads (no re-sync there), then 16: it resumes once', async () => {
    const {r, old} = await switchedAt(3, 14);
    await goHolding(r, 15, () => {
      sendAppState('background');
      sendAppState('active');
    });
    await settle(r);
    await settle(r);
    expect(loaded(15, 'WEB')).toBe(true);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    mockState.params = {book: 'Romanos', chapter: '16'};
    await landAndRun(r, old);

    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });

  // No mark at mount (d1's decision): the reader opened with the player on
  // another version re-syncs at its first landing, and that re-sync counts
  // from its own pass, as before R9-859. HOME during that first load, back:
  // it resumes, as in the base (rev1 of S212, its M4: a mark born at mount
  // dropped this play).
  it('R9-859 control: no mark at mount — reader reopened in WEB, HOME during its first load, back: it resumes once', async () => {
    const {r, old} = await playingAt(3);
    readerShown = false;
    await settle(r);
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    mockState.version = WEB;
    const timer = global.setTimeout as unknown as jest.Mock;
    const unfrozen = timer.getMockImplementation()!;
    const original = mockGetChapter.getMockImplementation()!;
    let release: () => void = () => undefined;
    mockGetChapter.mockImplementation(async (b, c, v) => {
      if (c === 16 && v === 'WEB') {
        await new Promise<void>(res => (release = res));
      }
      return original(b, c, v);
    });
    readerShown = true;
    await until(r, () => loaded(16, 'WEB'));
    timer.mockImplementation(
      (fn: () => void, ms?: number, ...rest: unknown[]) =>
        ms === 40 ? 800001 : unfrozen(fn, ms, ...rest),
    );
    sendAppState('background');
    await act(async () => release());
    mockGetChapter.mockImplementation(original);
    await until(r, () => engine!.state.contentVersionId === 'WEB');
    expect(deferred.size).toBe(1);
    sendAppState('active');
    timer.mockImplementation(unfrozen);
    act(() => old.onStopped());
    await settle(r);
    await runDeferred();
    await settle(r);

    expect(spoken()).toEqual(['web 16:3']);
    r.unmount();
  });
});
