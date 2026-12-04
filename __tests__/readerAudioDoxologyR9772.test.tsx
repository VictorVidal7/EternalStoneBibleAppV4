/**
 * R9-772 — the doxology of Romans across a version switch, in the READER: the
 * live version re-sync and the premium «Continuar escuchando».
 *
 * RVR1960 places the doxology at Romanos 16:25-27; WEB, at Romans 14:24-26
 * (measured over `bible-seed.db`, S200 dV). The reader re-sync and the resume
 * looked the spoken / saved verse NUMBER up in the chapter on screen
 * (R9-746): RVR1960 16:25 is not in WEB's Romans 16 (1-24), so the voice
 * fell on 16:24 — a verse already heard, and the doxology never read. Now a
 * missing number that `relocatedVerse` maps to another chapter loads that
 * chapter in the new version (WEB 14:24; back the other way, RVR1960 16:25).
 *
 * Lo REAL: the reader screen (its version re-sync effect and
 * `startAudioPlayback`), AudioPlayerProvider (`loadChapter` tags the live
 * version, `goToVerse`, `play`), the position store, `relocatedVerse`. Lo
 * sustituido: expo-speech, the SQLite layer (Romans 14 and 16 numbered as in
 * `bible-seed.db`), premium (on), the reader's sheets and the contexts this
 * behaviour does not read. Scaffold: `readerAudioVersionVerseNumberR9746`.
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

const KJV: Version = {
  id: 'KJV',
  language: 'en',
  name: 'KJV',
  abbreviation: 'KJV',
};

// eslint-disable-next-line no-var
var mockState: {version: Version; params: {book: string; chapter: string}} = {
  version: RVR,
  params: {book: 'Romanos', chapter: '16'},
};

// Romans 14 and 16 as `bible-seed.db` numbers them: RVR1960 14 = 1-23 and
// 16 = 1-27; WEB 14 = 1-26 and 16 = 1-24. `mockOldWeb`: a WEB with no
// doxology anywhere (14 = 1-23), the mapped chapter without the verse.
// `mockThrowOn`: that chapter fails to load.
// eslint-disable-next-line no-var
var mockOldWeb = false;
// eslint-disable-next-line no-var
var mockThrowOn: number | null = null;
// The verse the immersive reader opens on («14:24»), or null.
// eslint-disable-next-line no-var
var mockImmersiveAt: string | null = null;
// Holds WEB Romans 14 back until released (a slow load); `mockGate2`, KJV
// Romans 16 (a third version whose text is still on its way).
// eslint-disable-next-line no-var
var mockGate: Promise<void> | null = null;
// eslint-disable-next-line no-var
var mockGate2: Promise<void> | null = null;
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) => {
    if (chapter === mockThrowOn) throw new Error('db down');
    if (chapter === 14 && version === 'WEB' && mockGate) await mockGate;
    if (chapter === 16 && version === 'KJV' && mockGate2) await mockGate2;
    const web = version === 'WEB';
    const english = web || version === 'KJV';
    // 1 Corintios (46) 16 is numbered like Romanos 16 here (the book guard);
    // so is Juan (43) 3 like Romanos 3 (the book part of the K0 guard).
    const [en, es] =
      bookId === 46
        ? ['1 Corinthians', '1 Corintios']
        : bookId === 43
          ? ['John', 'Juan']
          : ['Romans', 'Romanos'];
    const count =
      chapter === 14 ? (web && !mockOldWeb ? 26 : 23) : web ? 24 : 27;
    return Array.from({length: count}, (_, i) => ({
      id: chapter * 100 + i + 1,
      bookNumber: bookId,
      book: english ? en : es,
      chapter,
      verse: i + 1,
      text: `${web ? 'web' : version === 'KJV' ? 'kjv' : 'rvr'} ${chapter}:${i + 1}`,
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
  ImmersiveReader: (p: {
    verses: {chapter: number; verse: number}[];
    startIndex: number;
  }) => {
    const v = p.verses[p.startIndex];
    mockImmersiveAt = v ? `${v.chapter}:${v.verse}` : null;
    return null;
  },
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
import {setLastPosition} from '../src/features/audio/lib/playbackPositionStore';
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

// Fake clock (see the first `beforeEach`): the waits advance it instead of
// sleeping. After advancing, ONE real macrotask is yielded (`setImmediate` is
// not faked) so the promise chains drain as they did under the real timers.
// 1 ms is the nominal length of a real `setTimeout(res, 0)` in Node.
const macrotask = () => new Promise<void>(res => setImmediate(res));
const avanza = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(ms);
  await macrotask();
};
beforeEach(() => {
  // `letItSpeak` slept 2 x 150 ms of real clock per call, and `waitFor`
  // polled on it. Only `setTimeout`/`setInterval` and `Date` are faked.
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
      await avanza(1);
    });
  }
}

/** Let the delayed play() (100 ms) run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await avanza(150);
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await avanza(150);
  });
}

/** Open the reader of Romans (bookId 45) `chapter` in `version`. */
async function openOn(version: Version, chapter: number) {
  mockState.version = version;
  mockState.params = {book: 'Romanos', chapter: String(chapter)};
  const r = render(tree());
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(45, chapter, version.id),
  );
  await settle(r);
  return r;
}

async function switchTo(
  r: ReturnType<typeof render>,
  version: Version,
  chapter: number,
) {
  mockState.version = version;
  await settle(r);
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(45, chapter, version.id),
  );
  await settle(r);
  await letItSpeak();
  await settle(r);
}

/** Chapter and verse the engine is on now («14:24»): the number alone is 24 either way. */
const engineAt = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.chapter}:${v.verse}` : null;
};

/** «Escuchar» in the reader, then move the voice to `verse` (as the scrubber does). */
async function listenAndSeek(r: ReturnType<typeof render>, verse: number) {
  fireEvent.press(r.getByText(t.verse.audio));
  await letItSpeak();
  const idx = engine!.verses.findIndex(v => v.verse === verse);
  act(() => engine!.goToVerse(idx));
  await letItSpeak();
  expect(engine!.verses[engine!.state.currentVerseIndex].verse).toBe(verse);
  expect(engine!.state.isPlaying).toBe(true);
}

beforeEach(async () => {
  // The provider persists the position (premium is on): no test may resume
  // from the one before.
  await AsyncStorage.clear();
  mockState = {version: RVR, params: {book: 'Romanos', chapter: '16'}};
  mockOldWeb = false;
  mockThrowOn = null;
  mockImmersiveAt = null;
  mockGate = null;
  mockGate2 = null;
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
  engine = null;
});

describe('R9-772 — the live version re-sync finds the doxology', () => {
  it('RVR1960 16:25 → WEB: the voice goes on with WEB 14:24, not 16:24', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);

    await switchTo(r, WEB, 16);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.verses[0].book).toBe('Romans');
    expect(engine!.verses).toHaveLength(26);
    expect(engine!.state.isPlaying).toBe(true);
    r.unmount();
  });

  it('WEB 14:24 → RVR1960: the voice goes on with RVR1960 16:25, not 14:23', async () => {
    const r = await openOn(WEB, 14);
    await listenAndSeek(r, 24);

    await switchTo(r, RVR, 14);
    await waitFor(() => expect(engineAt()).toBe('16:25'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engine!.verses).toHaveLength(27);
    r.unmount();
  });

  // Back again (dLV2): the engine now holds WEB Romans 14 while the reader
  // shows Romanos 16. The spoken verse (14:24) IS this chapter's 16:25 in
  // RVR1960, so the re-sync still treats the engine as this chapter's and
  // the voice returns to RVR1960 16:25 — not WEB under the RVR1960 text.
  it('round trip RVR1960 16:25 → WEB → RVR1960: back on RVR1960 16:25', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    await switchTo(r, WEB, 16);
    await waitFor(() => expect(engineAt()).toBe('14:24'));

    await switchTo(r, RVR, 16);
    await waitFor(() => expect(engineAt()).toBe('16:25'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engine!.verses[engine!.state.currentVerseIndex].text).toBe(
      'rvr 16:25',
    );
    expect(engine!.state.isPlaying).toBe(true);
    r.unmount();
  });

  it('round trip WEB 14:24 → RVR1960 → WEB: back on WEB 14:24', async () => {
    const r = await openOn(WEB, 14);
    await listenAndSeek(r, 24);
    await switchTo(r, RVR, 14);
    await waitFor(() => expect(engineAt()).toBe('16:25'));

    await switchTo(r, WEB, 14);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.verses[engine!.state.currentVerseIndex].text).toBe(
      'web 14:24',
    );
    r.unmount();
  });

  // Only the chapter the verse relocates TO counts: a reader of Romanos 15
  // leaves an engine on WEB 14:24 alone, as any engine elsewhere.
  it('control: the reader of Romanos 15 does not take WEB 14:24 as its own', async () => {
    const r = await openOn(WEB, 14);
    await listenAndSeek(r, 24);
    mockState.params = {book: 'Romanos', chapter: '15'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 15, 'WEB'),
    );
    await settle(r);

    await switchTo(r, RVR, 15);
    expect(engineAt()).toBe('14:24');
    expect(engine!.state.contentVersionId).toBe('WEB');
    r.unmount();
  });

  it('control: round trip on 16:3 stays on Romanos 16:3', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 3);
    await switchTo(r, WEB, 16);
    expect(engineAt()).toBe('16:3');
    await switchTo(r, RVR, 16);
    expect(engineAt()).toBe('16:3');
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  // The mapped chapter loads without the verse (a WEB with no doxology at
  // all) or fails: the old result stands — the last verse of the chapter on
  // screen — never a "verse -1" in the other chapter.
  it('mapped chapter without the verse: stays on 16:24, as before', async () => {
    mockOldWeb = true;
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);

    await switchTo(r, WEB, 16);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineAt()).toBe('16:24');
    r.unmount();
  });

  // Back to RVR1960 while WEB Romans 14 still loads: the late load must not
  // put the WEB voice under the RVR1960 text.
  it('a switch back during the load wins: stays on RVR1960 16:25', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    let release = () => {};
    mockGate = new Promise<void>(res => {
      release = res;
    });

    mockState.version = WEB;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 14, 'WEB'),
    );
    await switchTo(r, RVR, 16);
    await act(async () => {
      release();
      await avanza(1);
    });
    await letItSpeak();
    await settle(r);

    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engineAt()).toBe('16:25');
    r.unmount();
  });

  it('mapped chapter fails to load: stays on 16:24, as before', async () => {
    mockThrowOn = 14;
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);

    await switchTo(r, WEB, 16);
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engineAt()).toBe('16:24');
    r.unmount();
  });
});

// revLV (S200): the relocated re-sync is a SWITCH, not listening; and its
// late load applies only to the world it started from.
describe('R9-772 — the relocated re-sync, its limits (revLV)', () => {
  /** Listen to Romans `from`:`verse` in `version`, then move the reader to `to`. */
  async function listenThenRead(
    version: Version,
    from: number,
    verse: number,
    to: number,
  ) {
    const r = await openOn(version, from);
    await listenAndSeek(r, verse);
    mockState.params = {book: 'Romanos', chapter: String(to)};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, to, version.id),
    );
    await settle(r);
    return r;
  }

  async function reach(r: ReturnType<typeof render>, index: number) {
    act(() => engine!.goToVerse(index));
    await letItSpeak();
    await settle(r);
  }

  // revLV #1 (E): WEB Romans 14 straight through, the reader on Romanos 16
  // switched to RVR1960 BEFORE 14:24. Reaching 14:24 is listening: it goes
  // on in WEB (then Romans 15), it does not jump to RVR1960 16:25.
  it('WEB Romans 14 played through under a RVR1960 Romanos 16 reader stays WEB at 14:24', async () => {
    const r = await listenThenRead(WEB, 14, 23, 16);
    await switchTo(r, RVR, 16);
    expect(engineAt()).toBe('14:23');
    await reach(r, 23);
    expect(engineAt()).toBe('14:24');
    expect(engine!.state.contentVersionId).toBe('WEB');
    r.unmount();
  });

  // revLV #1b (E2): the inverse.
  it('RVR1960 Romanos 16 played through under a WEB Romans 14 reader stays RVR1960 at 16:25', async () => {
    const r = await listenThenRead(RVR, 16, 24, 14);
    await switchTo(r, WEB, 14);
    expect(engineAt()).toBe('16:24');
    await reach(r, 24);
    expect(engineAt()).toBe('16:25');
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  // revLV #7: only this BOOK's relocation counts. A reader of 1 Corintios 16
  // (numbered like Romanos 16 here) leaves WEB Romans 14:24 alone.
  it('a reader of 1 Corintios 16 does not take WEB Romans 14:24 as its 16:25', async () => {
    const r = await openOn(WEB, 14);
    await listenAndSeek(r, 24);
    mockState.params = {book: '1 Corintios', chapter: '16'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(46, 16, 'WEB'),
    );
    await settle(r);

    mockState.version = RVR;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(46, 16, 'RVR1960'),
    );
    await settle(r);
    await letItSpeak();
    expect(engineAt()).toBe('14:24');
    expect(engine!.verses[0].book).toBe('Romans');
    expect(engine!.state.contentVersionId).toBe('WEB');
    r.unmount();
  });

  // revLV #8: paused, the re-sync to the relocated chapter stays paused.
  it('paused on RVR1960 16:25 → WEB: WEB 14:24, still paused', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    await act(async () => {
      await engine!.pause();
    });
    expect(engine!.state.isPlaying).toBe(false);
    const before = mockSpeak.mock.calls.length;

    await switchTo(r, WEB, 16);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(engine!.state.isPlaying).toBe(false);
    expect(mockSpeak.mock.calls.length).toBe(before);
    r.unmount();
  });

  /** RVR1960 16:25 → WEB with WEB Romans 14 held back; `release` lets it land. */
  async function gatedSwitch() {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    let release = () => {};
    mockGate = new Promise<void>(res => {
      release = res;
    });
    mockState.version = WEB;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 14, 'WEB'),
    );
    return {r, release};
  }

  async function land(release: () => void) {
    await act(async () => {
      release();
      await avanza(1);
    });
    await act(async () => {
      await avanza(200);
    });
  }

  // revLV #3 (A): a pause while the relocated chapter loads stays a pause.
  it('a pause during the load: lands on WEB 14:24, paused, silent', async () => {
    const {r, release} = await gatedSwitch();
    await act(async () => {
      await engine!.pause();
    });
    const before = mockSpeak.mock.calls.length;
    await land(release);
    await settle(r);

    expect(engineAt()).toBe('14:24');
    expect(engine!.state.isPlaying).toBe(false);
    expect(mockSpeak.mock.calls.length).toBe(before);
    r.unmount();
  });

  // revLV dLV4 #2: the same pause, when the relocated chapter comes back
  // without the verse (a WEB with no doxology): the fallback to the chapter
  // on screen (16:24) also stays paused.
  it('a pause during the load, mapped chapter without the verse: 16:24, paused', async () => {
    mockOldWeb = true;
    const {r, release} = await gatedSwitch();
    await act(async () => {
      await engine!.pause();
    });
    const before = mockSpeak.mock.calls.length;
    await land(release);
    await settle(r);

    expect(engineAt()).toBe('16:24');
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.state.isPlaying).toBe(false);
    expect(mockSpeak.mock.calls.length).toBe(before);
    r.unmount();
  });

  // revLV #1 of 8d7227aa (sondas I, J): the version changed while the reader
  // was elsewhere. Arriving at Romanos 16 lands too, so the engine left on
  // WEB 14:24 follows RVR1960 to 16:25.
  it('reader unmounted, RVR1960 chosen, remounted on Romanos 16: RVR1960 16:25', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    await switchTo(r, WEB, 16);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    await act(async () => {
      r.rerender(
        <AudioPlayerProvider>
          <EngineProbe />
        </AudioPlayerProvider>,
      );
      await avanza(1);
    });
    mockState.version = RVR;
    await settle(r);
    await letItSpeak();
    await settle(r);

    await waitFor(() => expect(engineAt()).toBe('16:25'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  it('reader to Romanos 15, RVR1960 there, back to 16: RVR1960 16:25', async () => {
    const r = await openOn(RVR, 16);
    await listenAndSeek(r, 25);
    await switchTo(r, WEB, 16);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    mockState.params = {book: 'Romanos', chapter: '15'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 15, 'WEB'),
    );
    await settle(r);
    await switchTo(r, RVR, 15);
    // On Romanos 15 the engine (WEB 14:24) is not this chapter: untouched.
    expect(engineAt()).toBe('14:24');

    mockState.params = {book: 'Romanos', chapter: '16'};
    await settle(r);
    await letItSpeak();
    await settle(r);
    await waitFor(() => expect(engineAt()).toBe('16:25'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  // revLV #4 (B): closing the player while it loads keeps it closed.
  it('closing the player during the load keeps it closed', async () => {
    const {r, release} = await gatedSwitch();
    await act(async () => {
      await engine!.hidePlayer();
    });
    expect(engine!.isVisible).toBe(false);
    await land(release);
    await settle(r);

    expect(engine!.isVisible).toBe(false);
    r.unmount();
  });

  // revLV #2 (C2): the reader goes away and a list is queued while it loads:
  // the late load leaves the list alone.
  it('reader unmounted and a list queued during the load: the list stays', async () => {
    const {r, release} = await gatedSwitch();
    await act(async () => {
      r.rerender(
        <AudioPlayerProvider>
          <EngineProbe />
        </AudioPlayerProvider>,
      );
      await avanza(1);
    });
    act(() =>
      engine!.loadChapter(
        [
          {book: 'Juan', chapter: 3, verse: 16, text: 'juan 3:16'},
          {book: 'Juan', chapter: 3, verse: 17, text: 'juan 3:17'},
        ],
        {mode: 'playlist', label: 'L'},
      ),
    );
    await land(release);

    expect(engine!.verses.map(v => `${v.book} ${v.verse}`)).toEqual([
      'Juan 16',
      'Juan 17',
    ]);
    r.unmount();
  });

  // revLV #5 (D): a third version chosen before its text arrives: the late
  // WEB load does not land; the voice follows KJV once its text is there.
  it('a third version during the load: ends on KJV 16:25, not WEB text', async () => {
    const {r, release} = await gatedSwitch();
    let release2 = () => {};
    mockGate2 = new Promise<void>(res => {
      release2 = res;
    });
    mockState.version = KJV;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 16, 'KJV'),
    );
    await land(release);
    await settle(r);
    await land(release2);
    await settle(r);
    await letItSpeak();
    await settle(r);

    expect(engine!.state.contentVersionId).toBe('KJV');
    expect(engineAt()).toBe('16:25');
    expect(engine!.verses[engine!.state.currentVerseIndex].text).toBe(
      'kjv 16:25',
    );
    r.unmount();
  });
});

// revLV (S200) K0, a P2 older than R9-772: expo-router REUSES the reader's
// route. Back from Romanos 15 (switched to RVR1960 there) to Romanos 16, one
// pass has `chapterNum` 16 with `verses` still RVR1960 Romanos 15 (its
// version already the selected one): the re-sync loaded Romanos 15 as if it
// were 16 and the voice jumped to RVR1960 15:3.
describe('version re-sync on a reused route (revLV K0)', () => {
  it('WEB 16:3, reader to 15, RVR1960 there, back to 16: RVR1960 16:3, not 15:3', async () => {
    const r = await openOn(WEB, 16);
    await listenAndSeek(r, 3);
    mockState.params = {book: 'Romanos', chapter: '15'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(45, 15, 'WEB'),
    );
    await settle(r);
    await switchTo(r, RVR, 15);
    // The engine still voices WEB Romans 16 (not this chapter): untouched.
    expect(engineAt()).toBe('16:3');
    expect(engine!.state.contentVersionId).toBe('WEB');

    mockState.params = {book: 'Romanos', chapter: '16'};
    await settle(r);
    await letItSpeak();
    await settle(r);
    expect(engineAt()).toBe('16:3');
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    expect(engine!.verses[engine!.state.currentVerseIndex].text).toBe(
      'rvr 16:3',
    );
    r.unmount();
  });

  // The BOOK part of the guard (revLV, third pass: the mutation "only the
  // chapter" survived the K0 case): WEB Romans 3:3, the reader goes to Juan
  // 3 (a cross reference), RVR1960 there, back to Romanos 3. One pass has
  // `chapterNum` 3 and Romanos with `verses` still RVR1960 Juan 3: without
  // the book check the re-sync loaded Juan 3 as if it were Romanos 3.
  it('WEB Romans 3:3, reader to Juan 3, RVR1960 there, back to Romanos 3: RVR1960 Romanos 3:3, not Juan 3:3', async () => {
    const r = await openOn(WEB, 3);
    await listenAndSeek(r, 3);
    mockState.params = {book: 'Juan', chapter: '3'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'WEB'),
    );
    await settle(r);
    mockState.version = RVR;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'RVR1960'),
    );
    await settle(r);
    await letItSpeak();
    await settle(r);
    // The engine voices WEB Romans 3 (not this chapter): untouched.
    expect(engine!.verses[engine!.state.currentVerseIndex].book).toBe('Romans');
    expect(engine!.state.contentVersionId).toBe('WEB');

    mockState.params = {book: 'Romanos', chapter: '3'};
    await settle(r);
    await letItSpeak();
    await settle(r);
    const v = engine!.verses[engine!.state.currentVerseIndex];
    expect(`${v.book} ${v.chapter}:${v.verse}`).toBe('Romanos 3:3');
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });
});

describe('R9-772 — «Continuar escuchando» finds the doxology', () => {
  const toastInfo = () =>
    require('@context/ToastContext').useToast().info as jest.Mock;

  it('saved on RVR1960 16:25, resumed in WEB: 14:24, and the toast says so', async () => {
    await setLastPosition({
      book: 'Romanos',
      chapter: 16,
      verseIndex: 24,
      verse: 25,
      totalVerses: 27,
      updatedAt: Date.now(),
    });
    const r = await openOn(WEB, 16);
    toastInfo().mockClear();
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    await settle(r);

    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.state.isPlaying).toBe(true);
    // The header names the book in the version's language (WEB → "Romans").
    expect(toastInfo()).toHaveBeenCalledWith(
      t.audio.resume.toast.replace('{{ref}}', 'Romans 14:24'),
    );
    r.unmount();
  });

  it('saved on WEB 14:24, resumed in RVR1960: 16:25, not 14:23', async () => {
    await setLastPosition({
      book: 'Romans',
      chapter: 14,
      verseIndex: 23,
      verse: 24,
      totalVerses: 26,
      updatedAt: Date.now(),
    });
    const r = await openOn(RVR, 14);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    await settle(r);

    await waitFor(() => expect(engineAt()).toBe('16:25'));
    expect(engine!.state.contentVersionId).toBe('RVR1960');
    r.unmount();
  });

  // «Abrir el modo inmersivo al escuchar» (Sprint 77) opens on the verse the
  // engine resumes: the chapter it holds, not Romans 16 at Romans 14's index.
  it('with auto-immersive on, the immersive opens on WEB 14:24 too', async () => {
    await AsyncStorage.setItem(
      '@reader_preferences',
      JSON.stringify({autoImmersiveOnListen: true}),
    );
    await setLastPosition({
      book: 'Romanos',
      chapter: 16,
      verseIndex: 24,
      verse: 25,
      totalVerses: 27,
      updatedAt: Date.now(),
    });
    const r = await openOn(WEB, 16);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    await settle(r);

    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(mockImmersiveAt).toBe('14:24');
    r.unmount();
  });

  it('mapped chapter without the verse: resumes on 16:24, as before', async () => {
    mockOldWeb = true;
    await setLastPosition({
      book: 'Romanos',
      chapter: 16,
      verseIndex: 24,
      verse: 25,
      totalVerses: 27,
      updatedAt: Date.now(),
    });
    const r = await openOn(WEB, 16);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    await settle(r);

    expect(engineAt()).toBe('16:24');
    r.unmount();
  });
});
