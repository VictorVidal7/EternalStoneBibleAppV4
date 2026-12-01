/**
 * R9-746 — the cold-start restore reopens the player on the saved verse
 * NUMBER, in whatever version is selected now.
 *
 * The saved position is an index into the chapter as the version of that day
 * numbered it. The restorer loads the chapter in the version selected NOW;
 * in `bible-seed.db` RVR1960 has Acts 8:37 and WEB does not, so the saved
 * index 37 (RVR1960 8:38) reopened on WEB 8:39, and WEB 8:38 (index 36)
 * reopened on RVR1960 8:37.
 *
 * Lo REAL: AudioResumeRestorer, `resolveColdStartRestore`, AudioPlayerProvider
 * (`loadChapter`, `goToVerse`) and the position store (over the AsyncStorage
 * mock). Lo sustituido: expo-speech, the SQLite layer (rows numbered as in
 * `bible-seed.db`), premium (on) and the selected version.
 */
import {act, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Version = {
  id: string;
  language: string;
  name: string;
  abbreviation: string;
};

// eslint-disable-next-line no-var
var mockVersion: Version = {
  id: 'WEB',
  language: 'en',
  name: 'WEB',
  abbreviation: 'WEB',
};

// Acts 8 as `bible-seed.db` numbers it: RVR1960 1..40, WEB 1..40 without 37.
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    Array.from({length: 40}, (_, i) => i + 1)
      .filter(v => !(version === 'WEB' && v === 37))
      .map(v => ({
        id: v,
        bookNumber: bookId,
        book: version === 'WEB' ? 'Acts' : 'Hechos',
        chapter,
        verse: v,
        text: (version === 'WEB' ? 'web ' : 'rvr ') + v,
        version,
      })),
);

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('@hooks/useBibleVersion', () => {
  let cached: {selectedVersion: unknown} | null = null;
  const get = () => {
    if (!cached || cached.selectedVersion !== mockVersion) {
      cached = {selectedVersion: mockVersion};
    }
    return cached;
  };
  return {useBibleVersion: get, useBibleVersionOptional: get};
});
jest.mock('@/context/PremiumContext', () => {
  const value = {isPremium: true, isLoading: false};
  return {usePremium: () => value, usePremiumOptional: () => value};
});
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => {}),
    getChapter: (b: number, c: number, v: string) => mockGetChapter(b, c, v),
  },
}));

import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {AudioResumeRestorer} from '../src/features/audio/components/AudioResumeRestorer';
import {setLastPosition} from '../src/features/audio/lib/playbackPositionStore';

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

async function launchWith(versionId: 'WEB' | 'RVR1960') {
  mockVersion = {
    id: versionId,
    language: versionId === 'WEB' ? 'en' : 'es',
    name: versionId,
    abbreviation: versionId,
  };
  const r = render(
    <AudioPlayerProvider>
      <AudioResumeRestorer />
      <EngineProbe />
    </AudioPlayerProvider>,
  );
  await waitFor(() =>
    expect(mockGetChapter).toHaveBeenCalledWith(44, 8, versionId),
  );
  await waitFor(() => expect(engine!.isVisible).toBe(true));
  await act(async () => {
    await new Promise(res => setTimeout(res, 0));
  });
  return r;
}

const engineVerse = () =>
  engine!.verses[engine!.state.currentVerseIndex]?.verse;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockGetChapter.mockClear();
  engine = null;
});

describe('R9-746 — cold-start restore keeps the verse number', () => {
  it('saved on RVR1960 8:38, launched with WEB (no 8:37): 8:38, not 8:39', async () => {
    await setLastPosition({
      book: 'Hechos',
      chapter: 8,
      verseIndex: 37,
      verse: 38,
      totalVerses: 40,
      updatedAt: Date.now(),
    });
    const r = await launchWith('WEB');
    expect(engine!.verses[0].book).toBe('Acts');
    expect(engineVerse()).toBe(38);
    // Restored paused, never auto-plays.
    expect(engine!.state.isPlaying).toBe(false);
    r.unmount();
  });

  it('saved on WEB 8:38, launched with RVR1960: 8:38, not 8:37', async () => {
    await setLastPosition({
      book: 'Acts',
      chapter: 8,
      verseIndex: 36,
      verse: 38,
      totalVerses: 39,
      updatedAt: Date.now(),
    });
    const r = await launchWith('RVR1960');
    expect(engine!.verses[0].book).toBe('Hechos');
    expect(engineVerse()).toBe(38);
    r.unmount();
  });
});
