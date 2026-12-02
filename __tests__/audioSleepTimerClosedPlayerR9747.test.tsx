/**
 * R9-747 — closing the player with the X cancels the sleep timer.
 *
 * Bug: `hidePlayer` stopped the voice and dropped the saved position, but the
 * sleep timer stayed armed. A later, unrelated listen then stopped on its own:
 * at the minutes left over ("time"), or at the end of its first chapter
 * ("end of chapter"), with the continuous playback the user expected cut off.
 *
 * Fix: `hidePlayer` calls `cancelSleepTimer()` (before `stop()`, so a timer
 * expiring during the await cannot fire either).
 *
 * Real AudioPlayerProvider; only expo-speech and haptics are mocked.
 */
import React from 'react';
import {renderHook, act} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import type {AudioVerse} from '../src/features/audio/types/audio';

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

const speak = Speech.speak as jest.Mock;

const chapter = (book: string, n: number, count: number): AudioVerse[] =>
  Array.from({length: count}, (_, i) => ({
    book,
    chapter: n,
    verse: i + 1,
    text: `${book} ${n}:${i + 1}`,
  }));

const wrapper = ({children}: {children: React.ReactNode}) => (
  <AudioPlayerProvider>{children}</AudioPlayerProvider>
);

type Result = {current: ReturnType<typeof useAudioPlayer>};

async function listen(result: Result, verses: AudioVerse[]) {
  await act(async () => result.current.loadChapter(verses));
  await act(async () => result.current.play());
  const call = speak.mock.calls.at(-1);
  expect(call?.[0]).toBe(verses[0].text);
  act(() => call?.[1].onStart());
  expect(result.current.state.isPlaying).toBe(true);
}

describe('R9-747 — the X cancels the sleep timer', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it('"time": after the X, a later listen is not paused at the minutes left over', async () => {
    jest.useFakeTimers();
    try {
      const {result} = renderHook(() => useAudioPlayer(), {wrapper});
      await listen(result, chapter('Juan', 3, 5));
      await act(async () => result.current.setSleepTimer(5));
      expect(result.current.sleepTimer.mode).toBe('time');

      await act(async () => {
        await result.current.hidePlayer();
      });
      expect(result.current.sleepTimer.isActive).toBe(false);
      expect(result.current.sleepTimer.mode).toBeNull();

      // Two minutes later, another listen; then the old timer's end passes.
      await act(async () => {
        jest.advanceTimersByTime(2 * 60 * 1000);
      });
      await listen(result, chapter('Salmos', 23, 6));
      await act(async () => {
        jest.advanceTimersByTime(3 * 60 * 1000 + 1);
      });
      expect(result.current.state.isPlaying).toBe(true);
      expect(result.current.state.isPaused).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('"end of chapter": after the X, a later listen rolls on at its chapter end', async () => {
    const {result} = renderHook(() => useAudioPlayer(), {wrapper});
    await listen(result, chapter('Juan', 3, 5));
    await act(async () => result.current.setSleepTimerEndOfChapter());
    expect(result.current.sleepTimer.mode).toBe('end-of-chapter');

    await act(async () => {
      await result.current.hidePlayer();
    });
    expect(result.current.sleepTimer.isActive).toBe(false);
    expect(result.current.sleepTimer.mode).toBeNull();

    // A one-verse chapter: its onDone is the chapter end. With no timer left
    // the engine raises the chapter-end signal the advancer rolls on from.
    await listen(result, chapter('Abdías', 1, 1));
    const before = result.current.state.chapterEndCount;
    const call = speak.mock.calls.at(-1);
    await act(async () => call?.[1].onDone());
    expect(result.current.state.chapterEndCount).toBe(before + 1);
  });
});
