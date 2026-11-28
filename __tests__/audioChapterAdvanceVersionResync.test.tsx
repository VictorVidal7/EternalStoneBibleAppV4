/**
 * Regression — R9-656: continuous playback, end of a chapter. If the reader's
 * version re-sync (`[chapter].tsx`, "Re-syncing audio to switched reading
 * version") reloads the queue while AudioChapterAdvancer is still reading the
 * next chapter from the DB, the advance used to be dropped: the advancer
 * compared the queue's array reference, and the re-sync's reload of the SAME
 * chapter (new version) looked like "the user replaced the queue". Silence,
 * with the queue left on the finished chapter.
 *
 * Fix: the advancer compares the finished chapter's identity (book id +
 * chapter, chapter queue), and reads the next chapter again when the version
 * changed during the read, so it narrates the version now selected.
 * Correction (S192d): the same chapter reloaded in the SAME version is the
 * user's "Listen from here" and still wins; only a reload whose
 * `contentVersionId` changed (the re-sync) lets the advance through.
 *
 * The REAL provider and the REAL advancer; only the DB, the version hook and
 * expo-speech are mocked (Speech.speak is the spy of what sounds).
 */
import React from 'react';
import {renderHook, act} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {AudioChapterAdvancer} from '../src/features/audio/components/AudioChapterAdvancer';
import type {AudioVerse} from '../src/features/audio/types/audio';

const mockGetChapter = jest.fn();
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(() => Promise.resolve()),
    getChapter: (...args: unknown[]) => mockGetChapter(...args),
  },
}));
const mockVersion: {current: {id: string; language: string}} = {
  current: {id: 'RVR1960', language: 'es'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockVersion.current}),
  useBibleVersionOptional: () => ({selectedVersion: mockVersion.current}),
}));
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

const RVR = {id: 'RVR1960', language: 'es'};
const WEB = {id: 'WEB', language: 'en'};

/** RVR1960 rows say "Juan"; WEB rows say "John" (another book name). */
const chapterOf = (chapter: number, versionId: string, count = 2) =>
  Array.from({length: count}, (_, i) =>
    versionId === 'WEB'
      ? {book: 'John', chapter, verse: i + 1, text: `John ${chapter}:${i + 1}`}
      : {book: 'Juan', chapter, verse: i + 1, text: `Juan ${chapter}:${i + 1}`},
  ) as AudioVerse[];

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

/** The utterance in flight starts and ends (the engine's onDone). */
async function endCurrentVerse(expectedText: string) {
  const call = speak.mock.calls.at(-1);
  expect(call?.[0]).toBe(expectedText);
  act(() => call?.[1].onStart());
  await act(async () => {
    call?.[1].onDone();
  });
}

/** The DB read of the next chapter hangs until the test releases it. */
const pendingReads: Array<{
  versionId: string;
  release: () => void;
}> = [];

beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockVersion.current = RVR;
  pendingReads.length = 0;
  mockGetChapter.mockImplementation(
    (_bookId: number, chapter: number, versionId: string) =>
      new Promise(res => {
        pendingReads.push({
          versionId,
          release: () => res(chapterOf(chapter, versionId)),
        });
      }),
  );
});

afterEach(() => {
  jest.useRealTimers();
});

async function finishChapter3(result: Player) {
  await act(async () => result.current.loadChapter(chapterOf(3, 'RVR1960', 1)));
  await act(async () => result.current.play());
  await endCurrentVerse('Juan 3:1');
  await tick(10);
  expect(pendingReads.map(r => r.versionId)).toEqual(['RVR1960']);
}

describe('R9-656 — a version re-sync during the chapter-end DB read', () => {
  it('control: no re-sync, the next chapter plays', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    await act(async () => pendingReads[0].release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'Juan 4:1']);
    expect(result.current.state.isPlaying).toBe(false); // onStart not fired
  });

  it('the advance survives the re-sync and plays the next chapter in the new version', async () => {
    const {result, rerender} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    // The user picks WEB; the reader re-syncs the finished chapter
    // (wasPlaying false at a chapter end: only the reload).
    mockVersion.current = WEB;
    rerender({});
    await act(async () => result.current.loadChapter(chapterOf(3, 'WEB', 1)));
    await act(async () => pendingReads[0].release());
    await tick(10);
    if (pendingReads[1]) await act(async () => pendingReads[1].release());
    for (let i = 0; i < 4; i++) await tick(100);
    // Not silence: the next chapter plays, in WEB.
    expect(spokenTexts()).toEqual(['Juan 3:1', 'John 4:1']);
    expect(result.current.verses[0]?.text).toBe('John 4:1');
    // The advancer read chapter 4 again, in the version now selected.
    expect(pendingReads.map(r => r.versionId)).toEqual(['RVR1960', 'WEB']);
  });

  it('control: another chapter loaded during the read still wins (the advance is dropped)', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    await act(async () => result.current.loadChapter(chapterOf(7, 'RVR1960')));
    await act(async () => pendingReads[0].release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Juan 7:1');
  });

  it('"Listen from here" on the SAME chapter (same version) during the read wins: verse 2 sounds, once', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    speak.mockClear();
    // The reader's handleListenFromSelected: load -> goToVerse -> play at 100 ms.
    await act(async () => {
      result.current.loadChapter(chapterOf(3, 'RVR1960', 3));
      result.current.goToVerse(1);
      setTimeout(() => result.current.play(), 100);
    });
    await act(async () => pendingReads[0].release());
    for (let i = 0; i < 5; i++) await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:2']);
    expect(result.current.verses[0]?.text).toBe('Juan 3:1');
  });

  it("the reader's real re-sync (load + goToVerse(last)) still lets the advance through, in the new version", async () => {
    const {result, rerender} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    mockVersion.current = WEB;
    rerender({});
    await act(async () => {
      result.current.loadChapter(chapterOf(3, 'WEB', 3));
      result.current.goToVerse(2);
    });
    await act(async () => pendingReads[0].release());
    await tick(10);
    if (pendingReads[1]) await act(async () => pendingReads[1].release());
    for (let i = 0; i < 5; i++) await tick(60);
    expect(spokenTexts()).toEqual(['Juan 3:1', 'John 4:1']);
    expect(result.current.state.currentVerseIndex).toBe(0);
  });

  // Mutation: drop the book comparison in stillOnFinishedChapter → the
  // advance plays «John 4:1» over the user's Romans 3.
  it('control: another BOOK at the same chapter number, in the new version, still wins', async () => {
    const {result, rerender} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    mockVersion.current = WEB;
    rerender({});
    await act(async () =>
      result.current.loadChapter([
        {book: 'Romans', chapter: 3, verse: 1, text: 'Romans 3:1'},
      ] as AudioVerse[]),
    );
    await act(async () => pendingReads[0].release());
    await tick(10);
    if (pendingReads[1]) await act(async () => pendingReads[1].release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.verses[0]?.text).toBe('Romans 3:1');
  });

  it('control: a list ending on the same chapter loaded during the read still wins', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await finishChapter3(result);
    await act(async () =>
      result.current.loadChapter(chapterOf(3, 'RVR1960', 1), {
        mode: 'playlist',
        label: 'Tema',
      }),
    );
    await act(async () => pendingReads[0].release());
    for (let i = 0; i < 4; i++) await tick(100);
    expect(spokenTexts()).toEqual(['Juan 3:1']);
    expect(result.current.queueInfo.mode).toBe('playlist');
  });
});
