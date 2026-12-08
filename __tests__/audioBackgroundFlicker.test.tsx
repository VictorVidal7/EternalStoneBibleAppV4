/**
 * Regression — the deep link that pauses (S206, measured on the emulator).
 *
 * A link (`eternalbible://...`) that reaches the app while it is open and in
 * front goes to the singleTask MainActivity through onNewIntent: Android
 * pauses and resumes the activity 6 to 15 ms apart, and React Native emits
 * AppState 'background' then 'active'. The background pause (R9-426) acted
 * on the 'background' alone: it cut the verse being read and left the
 * narration paused, although the app never left the front.
 *
 * Fix: decided by the order of the JS queue, not by the clock (the link's
 * navigation sits between the two events, 850 to 1600 ms on the emulator).
 * While the engine holds an utterance (asked for or sounding), 'background'
 * arms the pause, 'active' always disarms it, and the engine's next callback
 * that finds it armed settles it (a real background: Android freezes JS
 * timers with the host, the engine's callbacks still come). In the gap where
 * nothing is asked of the engine, 'background' pauses at once, as before.
 * The real background pause stays as designed (R9-426, R9-654: their tests
 * in audioScheduledContinuations.test.tsx stay green).
 *
 * The REAL provider; only the DB, the version hook and expo-speech are mocked
 * (Speech.speak and Speech.stop are the spies of what sounds).
 */
import React from 'react';
import {AppState} from 'react-native';
import {renderHook, act} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import type {AudioVerse} from '../src/features/audio/types/audio';

jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(() => Promise.resolve()),
    getChapter: jest.fn(() => Promise.resolve([])),
  },
}));
jest.mock('@hooks/useBibleVersion', () => {
  const version = {id: 'RVR1960', language: 'es'};
  return {
    useBibleVersion: () => ({selectedVersion: version}),
    useBibleVersionOptional: () => ({selectedVersion: version}),
  };
});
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

type Player = {current: ReturnType<typeof useAudioPlayer>};

const chapter3: AudioVerse[] = Array.from({length: 5}, (_, i) => ({
  book: 'Juan',
  chapter: 3,
  verse: i + 1,
  text: `Juan 3:${i + 1}`,
}));

const wrapper = ({children}: {children: React.ReactNode}) => (
  <AudioPlayerProvider>{children}</AudioPlayerProvider>
);

const speak = Speech.speak as jest.Mock;
const stop = Speech.stop as jest.Mock;
const spokenTexts = () => speak.mock.calls.map(call => call[0]);
const lastUtterance = () => speak.mock.calls.at(-1)?.[1];

async function tick(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

/** Juan 3:1 is sounding; the stops of the start itself are forgotten. */
async function startSounding(result: Player) {
  await act(async () => result.current.loadChapter(chapter3));
  await act(async () => result.current.play());
  act(() => lastUtterance()?.onStart());
  expect(result.current.state.isPlaying).toBe(true);
  stop.mockClear();
}

function sendAppState(next: string) {
  const handlers = (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .map(([, handler]) => handler as (s: string) => void);
  expect(handlers.length).toBeGreaterThan(0);
  handlers.forEach(handler => handler(next));
}

/** Android: the host is paused, JS timers do not run, the clock does. */
function clockMovesTimersFrozen(ms: number) {
  jest.setSystemTime(Date.now() + ms);
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('the deep link that pauses — background then active in a few ms', () => {
  it('does not cut the verse nor pause, and the narration goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    await tick(15);
    await act(async () => sendAppState('active'));
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);

    // The run survived: the end of Juan 3:1 still brings Juan 3:2.
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });

  // The link's own event and its navigation sit between 'background' and
  // 'active' in the JS queue (onPause → onNewIntent → onResume): with a busy
  // JS thread the two handlers run far more than the settle delay apart,
  // with no timer and no word from the engine in between.
  it('a busy JS thread between the two (the link navigates): a verse sounding goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(2000);
    await act(async () => sendAppState('active'));
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });

  // emu7: the next verse is asked for and the voice takes ~1 s to start; a
  // link in that second found «nothing sounding» and paused.
  it('the link lands while the next verse is asked for and not started yet: it goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60); // Juan 3:2 is asked for; its onStart has not come
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(1600);
    await act(async () => sendAppState('active'));
    act(() => lastUtterance()?.onStart());
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:3']);
  });

  it('a flicker, then a real background: the second one still pauses', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    await tick(10);
    await act(async () => sendAppState('active'));
    await act(async () => sendAppState('background'));
    await tick(100);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
  });
});

describe('a real background still pauses (R9-426 by design)', () => {
  it('a background that lasts stops the voice and pauses', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    await tick(100);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);

    // The end of the stopped utterance drives nothing.
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  // No time passes: what settles it is the word coming before 'active'.
  it('timers frozen (Android): the next word settles it', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    act(() => lastUtterance()?.onBoundary({charIndex: 5, charLength: 1}));

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
  });

  it('timers frozen (Android): the end of the verse settles it, no next verse', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(5000);
    await act(async () => {
      lastUtterance()?.onDone();
    });

    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  it('timers frozen (Android): before the next verse is asked for, background pauses at once, as before', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    await act(async () => {
      lastUtterance()?.onDone(); // Juan 3:2 is scheduled, its timer frozen
    });

    await act(async () => sendAppState('background'));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    clockMovesTimersFrozen(5000);
    await act(async () => sendAppState('active'));

    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    await tick(200); // the frozen timers run now
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  // emu7: HOME while the next verse was asked for — it sounded ~0.75 s with
  // the app away (the base stopped it at once). Its start settles it now.
  it('timers frozen (Android): HOME while the next verse is asked for — its start settles it', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60); // Juan 3:2 is asked for; its onStart has not come
    stop.mockClear();

    await act(async () => sendAppState('background'));
    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
  });

  it('unmounting with a background pending leaves no timer behind', async () => {
    const {result, unmount} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background'));
    unmount();
    await tick(100);

    expect(stop).not.toHaveBeenCalled();
  });
});

// R9-823 (S206 revB, P3b) — with the pause armed, a stop() and a new play()
// still outside: the new verse sounds with isPlaying false until its onStart,
// and the settle bailed out on isPlaying alone. One verse sounded outside with
// the state "stopped".
describe('R9-823 — the pause armed, then stop() and play() still outside', () => {
  it('the new verse is stopped as it starts, and the state says paused', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background')); // armed: engine busy
    await act(async () => result.current.stop());
    await act(async () => result.current.play());
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1']);
    stop.mockClear();

    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1']);
  });

  // Busy means an utterance of the CURRENT run: the stopped one still sits in
  // the engine until its onStopped (late on a slow device) and must not turn
  // the stop into a pause when the fallback timer settles (revA, S207).
  it('armed, stop() outside, the timer runs (iOS): it stays stopped', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);

    await act(async () => sendAppState('background')); // armed: engine busy
    await act(async () => result.current.stop());
    stop.mockClear();
    await tick(100);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPaused).toBe(false);
    expect(result.current.state.isPlaying).toBe(false);
  });
});

// R9-824 (S206 revB, P1) — HOME before the onStart of the first verse after
// play(): isPlaying is still false, so the pause was never armed; on Android
// the verse sounded whole outside (on iOS the chapter went on). The engine
// holds the request: it arms, as for any verse asked for (R9-822).
describe('R9-824 — HOME before the first verse after play() has started', () => {
  /** play() asked Juan 3:1 of the engine; its onStart has not come. */
  async function askFirstVerse(result: Player) {
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPlaying).toBe(false);
    stop.mockClear();
  }

  it('timers frozen (Android): its start settles it, nothing goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await askFirstVerse(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(800);
    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  it('timers running (iOS): the fallback timer settles it; a late start is ignored', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await askFirstVerse(result);

    await act(async () => sendAppState('background'));
    await tick(100);

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isLoading).toBe(false);
    act(() => lastUtterance()?.onStart());
    expect(result.current.state.isPlaying).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  it('a link in that same second (background, then active) still does not pause', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await askFirstVerse(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(1600);
    await act(async () => sendAppState('active'));
    act(() => lastUtterance()?.onStart());
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });

  it('a start that threw holds nothing: HOME after it neither stops nor pauses', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    speak.mockImplementationOnce(() => {
      throw new Error('engine gone');
    });
    await act(async () => result.current.play());
    expect(result.current.state.isPlaying).toBe(false);
    stop.mockClear();

    await act(async () => sendAppState('background'));
    await tick(100);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPaused).toBe(false);
  });
});

// R9-828 (S207 dA, Q2) — HOME while play() waits on the Speech.stop that
// clears the engine before the request: the engine did not count as busy
// yet and isPlaying was false, so 'background' did nothing; the verse then
// sounded outside with isPlaying true. The engine counts as busy from that
// stop now: 'background' arms, the request's onStart settles.
describe('R9-828 — HOME while play() waits on the Speech.stop before the request', () => {
  /** The next Speech.stop does not answer until the test releases it. */
  function holdStop() {
    const held = {release: () => undefined as void};
    stop.mockImplementationOnce(
      () => new Promise<void>(res => (held.release = () => res())),
    );
    return held;
  }

  it('timers frozen (Android): the start of the verse settles it, nothing goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    const held = holdStop();
    await act(async () => result.current.play());
    expect(spokenTexts()).toEqual([]);
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(30);
    await act(async () => held.release());
    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  it('timers running (iOS): the fallback timer settles it, the verse is never asked for', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    const held = holdStop();
    await act(async () => result.current.play());
    stop.mockClear();

    await act(async () => sendAppState('background'));
    await tick(100);
    await act(async () => held.release());

    expect(spokenTexts()).toEqual([]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isLoading).toBe(false);
  });

  // What changes for a direct start while a verse sounds (next, previous, a
  // tap on a verse): HOME in that round trip settled at once; now the new
  // verse is asked for and stopped as it starts — the same pause.
  it('control: sounding, «next», HOME in its round trip: the new verse is stopped as it starts', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    const held = holdStop();
    await act(async () => result.current.nextVerse());
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(30);
    await act(async () => held.release());
    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.currentVerseIndex).toBe(1);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });

  // A link there used to pause (it settled at once); now 'active' disarms.
  it('control: sounding, «next», a link in its round trip: it goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    const held = holdStop();
    await act(async () => result.current.nextVerse());
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(1600);
    await act(async () => sendAppState('active'));
    await act(async () => held.release());
    act(() => lastUtterance()?.onStart());
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:3']);
  });

  /** Juan 3:1 ends; the continuation to Juan 3:2 waits on its Speech.stop. */
  async function continuationInStopRoundTrip(result: Player) {
    await startSounding(result);
    const held = holdStop();
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60); // the 50 ms continuation ran; its Speech.stop is held
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(stop).toHaveBeenCalledTimes(1);
    stop.mockClear();
    return held;
  }

  // The continuation (the next verse of the same run) counts as busy from
  // its stop too (revA, S209): a link there goes on, as mid-verse.
  it('the continuation: a link in its stop round trip goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    const held = await continuationInStopRoundTrip(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(1600);
    await act(async () => sendAppState('active'));
    await act(async () => held.release());
    act(() => lastUtterance()?.onStart());
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:3']);
  });

  it('the continuation, timers frozen (Android): HOME in its round trip — asked, stopped as it starts, paused at 3:2', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    const held = await continuationInStopRoundTrip(result);

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(30);
    await act(async () => held.release());
    act(() => lastUtterance()?.onStart());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.currentVerseIndex).toBe(1);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    await act(async () => sendAppState('active'));
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    expect(result.current.state.isPaused).toBe(true);
  });
});

// R9-829 (S207 dA, Q3) — an engine that sends no onStart (isPlaying stays
// false) with the pause armed: onDone released the engine before it settled,
// so the settle found nothing busy nor playing and bailed out; isLoading
// stayed true. It settles before the engine is released now.
describe('R9-829 — an engine without onStart, the pause armed, then onDone', () => {
  it('timers frozen (Android): onDone settles it, isLoading is cleared, nothing goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    expect(result.current.state.isLoading).toBe(true);
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(800);
    await act(async () => {
      lastUtterance()?.onDone();
    });

    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isLoading).toBe(false);
  });

  // Only the CURRENT run's onDone settles (revA C7, S209): the late end of
  // a verse already replaced (by «next») must not settle a link's pause.
  it('the late onDone of a replaced verse, with a link armed: it goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    const first = lastUtterance();
    await act(async () => result.current.nextVerse());
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(800);
    await act(async () => {
      first?.onDone();
    });
    await act(async () => sendAppState('active'));
    act(() => lastUtterance()?.onStart());
    await tick(500);

    expect(stop).not.toHaveBeenCalled();
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);
  });
});

// R9-849 (S209 d1) — the same engine without onStart, the pause NOT armed (no
// background at all, or a link's 'active' that disarmed it, A9 of revA): its
// onDone found isPlaying false and skipped the advance as «paused or
// stopped»; isLoading stayed true and the narration stopped at the first
// verse. The current run's onDone now does what the missing onStart would
// have done, then goes on as usual.
describe('R9-849 — an engine without onStart, the pause not armed, then onDone', () => {
  it('no background: each onDone goes on to the next verse, and isLoading is cleared', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    expect(result.current.state.isLoading).toBe(true);
    const endsBefore = result.current.state.chapterEndCount;

    await act(async () => {
      lastUtterance()?.onDone();
    });
    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.isPlaying).toBe(true);
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    expect(result.current.state.currentVerseIndex).toBe(1);

    for (let i = 0; i < 4; i++) {
      await act(async () => {
        lastUtterance()?.onDone();
      });
      await tick(60);
    }
    expect(spokenTexts()).toEqual(chapter3.map(v => v.text));
    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isPaused).toBe(false);
    // The end of the chapter is signalled (continuous playback can go on).
    expect(result.current.state.chapterEndCount).toBe(endsBefore + 1);
  });

  it('a resume after a pause: its onDone goes on too, and it is no longer paused', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    await act(async () => {
      lastUtterance()?.onDone();
    });
    await tick(60);
    await act(async () => result.current.pause());
    expect(result.current.state.isPaused).toBe(true);

    await act(async () => result.current.play());
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:2']);
    await act(async () => {
      lastUtterance()?.onDone();
    });
    expect(result.current.state.isPaused).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
    await tick(60);
    expect(spokenTexts()).toEqual([
      'Juan 3:1',
      'Juan 3:2',
      'Juan 3:2',
      'Juan 3:3',
    ]);
  });

  it('HOME right after its onDone (the gap before the next verse): it pauses at once', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    stop.mockClear();

    await act(async () => {
      lastUtterance()?.onDone();
      sendAppState('background');
    });
    await tick(200);

    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.state.isLoading).toBe(false);
  });

  // Only the CURRENT run's onDone stands in for the missing onStart: the late
  // end of a verse already replaced (by «next») must not mark the new one,
  // still being asked for, as started.
  it('the late onDone of a replaced verse: the new one stays loading', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startSounding(result);
    const first = lastUtterance();
    await act(async () => result.current.nextVerse());
    expect(result.current.state.isLoading).toBe(true);

    await act(async () => {
      first?.onDone();
    });
    expect(result.current.state.isLoading).toBe(true);
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });

  it('a link (background, then active) before its onDone: it goes on', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () => result.current.loadChapter(chapter3));
    await act(async () => result.current.play());
    stop.mockClear();

    await act(async () => sendAppState('background'));
    clockMovesTimersFrozen(900);
    await act(async () => sendAppState('active'));
    expect(stop).not.toHaveBeenCalled();
    await act(async () => {
      lastUtterance()?.onDone();
    });
    expect(result.current.state.isLoading).toBe(false);
    expect(result.current.state.isPlaying).toBe(true);
    expect(result.current.state.isPaused).toBe(false);
    await tick(60);

    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
  });
});
