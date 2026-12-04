/**
 * Regression — R9-426: what is paused, stopped or closed in a gap of the
 * narration must not sound again.
 *
 * Two gaps:
 * - between two verses: onDone schedules the next verse 50 ms later, and the
 *   scheduled call never asked whether playback was paused since (a timed
 *   sleep timer expiring there, a pause, backgrounding). Its onStart then
 *   overwrote the pause.
 * - between two chapters: AudioChapterAdvancer reads the next chapter from
 *   the DB, loads it (which reopens the player) and plays it 150 ms later,
 *   whether or not the user closed the player or paused in the meantime.
 *
 * Fix: the engine carries a private run id that pause / stop / background /
 * load / a direct start advance, and every scheduled continuation checks it;
 * the advancer gives up when the player was hidden, paused or started.
 * R9-425 (the end-of-chapter timer) is untouched: its own test stays green.
 *
 * The REAL provider and the REAL advancer; only the DB, the version hook and
 * expo-speech are mocked (Speech.speak is the spy of what sounds).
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
import {AudioChapterAdvancer} from '../src/features/audio/components/AudioChapterAdvancer';
import {getLastPosition} from '../src/features/audio/lib/playbackPositionStore';
import type {AudioVerse} from '../src/features/audio/types/audio';

const mockGetChapter = jest.fn();
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(() => Promise.resolve()),
    getChapter: (...args: unknown[]) => mockGetChapter(...args),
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

const chapterOf = (chapter: number, count = 2): AudioVerse[] =>
  Array.from({length: count}, (_, i) => ({
    book: 'Juan',
    chapter,
    verse: i + 1,
    text: `Juan ${chapter}:${i + 1}`,
  }));

const wrapper = ({children}: {children: React.ReactNode}) => (
  <AudioPlayerProvider>
    <AudioChapterAdvancer />
    {children}
  </AudioPlayerProvider>
);

const speak = Speech.speak as jest.Mock;
const spokenTexts = () => speak.mock.calls.map(call => call[0]);

async function tick(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

/** The utterance in flight starts and ends; the 50 ms gap is NOT run. */
async function endCurrentVerse(expectedText: string) {
  const call = speak.mock.calls.at(-1);
  expect(call?.[0]).toBe(expectedText);
  act(() => call?.[1].onStart());
  await act(async () => {
    call?.[1].onDone();
  });
}

async function startChapter(result: Player, chapter: number, count = 2) {
  await act(async () => result.current.loadChapter(chapterOf(chapter, count)));
  await act(async () => result.current.play());
}

function sendAppState(next: string) {
  const handlers = (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .map(([, handler]) => handler as (s: string) => void);
  expect(handlers.length).toBeGreaterThan(0);
  handlers.forEach(handler => handler(next));
}

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockGetChapter.mockImplementation(async (_bookId: number, chapter: number) =>
    chapterOf(chapter),
  );
});

afterEach(() => {
  jest.useRealTimers();
});

describe('R9-426 — the gap between two verses', () => {
  it('control: uninterrupted, verse after verse and into the next chapter', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3);
    await endCurrentVerse('Juan 3:1');
    await tick(60);
    await endCurrentVerse('Juan 3:2');
    for (let i = 0; i < 5; i++) await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 4:1']);
    expect(result.current.isVisible).toBe(true);
  });

  it('a timed sleep timer that expires in the gap stops the narration', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    act(() => speak.mock.calls.at(-1)?.[1].onStart());
    await act(async () => result.current.setSleepTimer(1));
    await tick(60 * 1000 - 20);
    await act(async () => {
      speak.mock.calls.at(-1)?.[1].onDone();
    });
    await tick(25); // the timer expires (pause + cancel)
    await tick(40); // the 50 ms continuation comes due
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
    expect(result.current.sleepTimer.isActive).toBe(false);
  });

  it('a pause in the gap holds', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await act(async () => result.current.pause());
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
  });

  it('control: pause, then play, speaks again from where it paused', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await act(async () => result.current.pause());
    await tick(200);
    await act(async () => result.current.play());
    act(() => speak.mock.calls.at(-1)?.[1].onStart());
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1']);
    expect(result.current.state.isPlaying).toBe(true);
    await act(async () => {
      speak.mock.calls.at(-1)?.[1].onDone();
    });
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1', 'Juan 3:2']);
  });

  it('backgrounding in the gap holds', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await act(async () => sendAppState('background'));
    await tick(200);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
  });

  it('a late onStart of the next verse does not undo a pause', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await tick(60); // Juan 3:2 is handed to the engine
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2']);
    await act(async () => result.current.pause());
    act(() => speak.mock.calls.at(-1)?.[1].onStart());
    expect(result.current.state.isPaused).toBe(true);
    expect(result.current.state.isPlaying).toBe(false);
  });

  it('a pause while the next verse is stopping the engine holds', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    // the continuation's own Speech.stop() hangs until released
    let releaseStop: () => void = () => undefined;
    (Speech.stop as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>(res => {
          releaseStop = res;
        }),
    );
    await tick(60);
    await act(async () => result.current.pause());
    await act(async () => releaseStop());
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
  });

  it('control: the repeat-verse loop keeps looping', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    act(() => result.current.setRepeatVerse(true));
    await endCurrentVerse('Juan 3:1');
    await tick(60);
    await endCurrentVerse('Juan 3:1');
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1', 'Juan 3:1']);
  });

  it('control: a repeating playlist wraps to its start', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await act(async () =>
      result.current.loadChapter(chapterOf(3), {
        mode: 'playlist',
        label: 'Lista',
      }),
    );
    act(() => result.current.setQueueRepeat(true));
    await act(async () => result.current.play());
    await endCurrentVerse('Juan 3:1');
    await tick(60);
    await endCurrentVerse('Juan 3:2');
    await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:1']);
  });
});

// R9-660 — the run bumps of loadChapter and stop had no test of their own
// (mutations M3 and M6 of the S191 review stayed green). Each case catches
// its mutation: without `playbackRunRef.current++` in loadChapter, the 50 ms
// continuation of the old queue speaks verse 2 of the NEW queue; without it
// in stop, closing the player in the 50 ms gap still speaks «Juan 3:2».
describe('R9-660 — loading or stopping in the 50 ms gap between two verses', () => {
  it('another queue loaded in the gap (and played 150 ms later): no verse of the old continuation slips in', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await act(async () => {
      result.current.loadChapter(
        chapterOf(9, 5).map(v => ({...v, text: `Tema ${v.text}`})),
        {mode: 'playlist', label: 'Tema'},
      );
      setTimeout(() => result.current.play(), 150);
    });
    for (let i = 0; i < 4; i++) await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Tema Juan 9:1']);
    expect(result.current.state.currentVerseIndex).toBe(0);
  });

  it('closing the player (stop) in the gap: silence', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 5);
    await endCurrentVerse('Juan 3:1');
    await act(async () => {
      await result.current.hidePlayer();
    });
    for (let i = 0; i < 4; i++) await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPlaying).toBe(false);
  });

  // Mutation M11: without the run guard at the top of onDone, the late end
  // of the replaced last verse raises a chapter end, and the advancer rolls
  // into «Juan 4:1» over the verse the user went back to.
  it('a late onDone of the last verse after «previous» raises no chapter end', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 2);
    await endCurrentVerse('Juan 3:1');
    await tick(60);
    const lastVerse = speak.mock.calls.at(-1);
    expect(lastVerse?.[0]).toBe('Juan 3:2');
    act(() => lastVerse?.[1].onStart());
    await act(async () => result.current.previousVerse());
    expect(spokenTexts().at(-1)).toBe('Juan 3:1');
    await act(async () => {
      lastVerse?.[1].onDone();
    });
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:2', 'Juan 3:1']);
    expect(result.current.state.chapterEndCount).toBe(0);
  });
});

describe('R9-426 — the gap between two chapters', () => {
  // R9-660, mutation M10: without `isPlaying` in the advancer's
  // userSteppedIn, a play the user starts while the next chapter is read
  // from the DB is cut off by the advance (loadChapter + play «Juan 4:1»).
  it('a play started while the next chapter is read from the DB keeps sounding', async () => {
    let releaseChapter: () => void = () => undefined;
    mockGetChapter.mockImplementation(
      (_bookId: number, chapter: number) =>
        new Promise(res => {
          releaseChapter = () => res(chapterOf(chapter));
        }),
    );
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    expect(mockGetChapter).toHaveBeenCalledTimes(1);
    await act(async () => result.current.play());
    act(() => speak.mock.calls.at(-1)?.[1].onStart());
    await act(async () => releaseChapter());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Juan 3:1');
    expect(result.current.state.isPlaying).toBe(true);
  });

  it('closing the player while the next chapter is read from the DB keeps it closed and silent', async () => {
    let releaseChapter: () => void = () => undefined;
    mockGetChapter.mockImplementation(
      (_bookId: number, chapter: number) =>
        new Promise(res => {
          releaseChapter = () => res(chapterOf(chapter));
        }),
    );
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    expect(mockGetChapter).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.hidePlayer();
    });
    await act(async () => releaseChapter());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.isVisible).toBe(false);
    expect(await getLastPosition()).toBeNull();
  });

  it('closing the player in the 150 ms before the next chapter plays keeps it silent', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    // getChapter resolved and the next chapter is loaded; play() is due
    expect(result.current.verses[0]?.text).toBe('Juan 4:1');
    await act(async () => {
      await result.current.hidePlayer();
    });
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.isVisible).toBe(false);
    expect(await getLastPosition()).toBeNull();
  });

  it('a pause in the chapter gap (a sleep timer expiring) holds', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await act(async () => result.current.pause());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.state.isPaused).toBe(true);
  });

  // R9-654 — at a chapter end nothing is sounding, so the engine's own
  // background pause (only while playing) does nothing, and the advance used
  // to load and play the next chapter unseen («Juan 4:1»).
  it('R9-654 — backgrounding while the next chapter is read from the DB keeps it silent', async () => {
    let releaseChapter: () => void = () => undefined;
    mockGetChapter.mockImplementation(
      (_bookId: number, chapter: number) =>
        new Promise(res => {
          releaseChapter = () => res(chapterOf(chapter));
        }),
    );
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    expect(mockGetChapter).toHaveBeenCalledTimes(1);
    await act(async () => sendAppState('background'));
    await act(async () => releaseChapter());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Juan 3:1');
  });

  it('R9-654 — backgrounding in the 150 ms before the next chapter plays keeps it silent', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    expect(result.current.verses[0]?.text).toBe('Juan 4:1');
    await act(async () => sendAppState('background'));
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });

  // R9-654 — the app may already be in the background when the advancer's
  // listener starts (the 'change' event came before it): the initial state
  // counts too. Mutation: `let backgroundArmed = false` → «Juan 4:1» sounds.
  it('R9-654 — the app already in the background at the chapter end keeps it silent', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    const prev = AppState.currentState;
    (AppState as {currentState: string}).currentState = 'background';
    try {
      await endCurrentVerse('Juan 3:1');
      for (let i = 0; i < 4; i++) await tick(100);
      expect(spokenTexts()).toEqual(['Juan 3:1']);
      expect(result.current.verses[0]?.text).toBe('Juan 3:1');
    } finally {
      (AppState as {currentState: string}).currentState = prev;
    }
  });

  it('R9-654 control: a background that came and went mid-chapter does not stop a later advance', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    act(() => speak.mock.calls.at(-1)?.[1].onStart());
    await act(async () => sendAppState('background'));
    // A real background lasts: back-to-back is the deep link that pauses
    // (S206), which no longer pauses (audioBackgroundFlicker.test.tsx).
    await tick(100);
    await act(async () => sendAppState('active'));
    expect(result.current.state.isPaused).toBe(true);
    await act(async () => result.current.play());
    await endCurrentVerse('Juan 3:1');
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 3:1', 'Juan 4:1']);
  });
});

// R9-825 — a deep link with the app in front sends 'background' and 'active'
// back to back (R9-822). In the chapter gap it used to drop the advance like
// a real background. While the next chapter is read from the DB, the order of
// the queue tells them apart: 'active' before the read comes back is the link.
describe('R9-825 — the deep link in the chapter gap', () => {
  function holdNextChapter() {
    const held = {release: () => undefined as void};
    mockGetChapter.mockImplementation(
      (_bookId: number, chapter: number) =>
        new Promise(res => {
          held.release = () => res(chapterOf(chapter));
        }),
    );
    return held;
  }

  it('a link while the next chapter is read from the DB: the next chapter still plays', async () => {
    const held = holdNextChapter();
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    expect(mockGetChapter).toHaveBeenCalledTimes(1);
    await act(async () => sendAppState('background'));
    await act(async () => sendAppState('active'));
    await act(async () => held.release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 4:1']);
  });

  it('control: a link, then a real background, while the DB is read: silent', async () => {
    const held = holdNextChapter();
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    await act(async () => sendAppState('background'));
    await act(async () => sendAppState('active'));
    await act(async () => sendAppState('background'));
    await act(async () => held.release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Juan 3:1');
  });

  it('control: the read comes back while still in the background, then back to the front: silent', async () => {
    const held = holdNextChapter();
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    await tick(10);
    await act(async () => sendAppState('background'));
    await act(async () => held.release());
    await act(async () => sendAppState('active'));
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Juan 3:1');
  });

  // Not fixed, on purpose: once the next chapter is loaded the play waits on
  // a timer, and Android freezes timers with the host. A real HOME there,
  // back later, reads exactly like this: 'background', 'active', the timer.
  // It stays silent, as before (R9-654); a link here still drops the advance.
  it('control: background then active in the 150 ms before play: silent, as before', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await startChapter(result, 3, 1);
    await endCurrentVerse('Juan 3:1');
    expect(result.current.verses[0]?.text).toBe('Juan 4:1');
    await act(async () => sendAppState('background'));
    await act(async () => sendAppState('active'));
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
  });
});
