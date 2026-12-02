/**
 * R9-772 — the cold-start restore finds the doxology of Romans across
 * versions.
 *
 * In `bible-seed.db` the doxology is Romans 16:25-27 in RVR1960 and 14:24-26
 * in WEB (Romans 14: 23 verses in RVR1960, 26 in WEB; Romans 16: 27 and 24).
 * Listening to RVR1960 16:25 and relaunching with WEB selected (the version
 * changed while that position was saved), the number-only lookup of R9-746
 * found no 16:25 in WEB and reopened on its last verse, 16:24; the other way,
 * WEB 14:24 reopened on RVR1960 14:23.
 *
 * Lo REAL: AudioResumeRestorer, `resolveColdStartRestore`, the relocation
 * table, AudioPlayerProvider (`loadChapter`, `goToVerse`) and the position
 * store (over the AsyncStorage mock). Lo sustituido: expo-speech, the SQLite
 * layer (rows numbered as in `bible-seed.db`), premium (on) and the selected
 * version.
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

// Romans 14 and 16 as `bible-seed.db` numbers them.
const ROMANS_COUNTS: Record<string, Record<number, number>> = {
  RVR1960: {14: 23, 16: 27},
  WEB: {14: 26, 16: 24},
};
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    Array.from(
      {length: ROMANS_COUNTS[version]?.[chapter] ?? 0},
      (_, i) => i + 1,
    ).map(v => ({
      id: v,
      bookNumber: bookId,
      book: version === 'WEB' ? 'Romans' : 'Romanos',
      chapter,
      verse: v,
      text: `${version} ${chapter}:${v}`,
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
import {relocatedVerse} from '../src/features/audio/lib/verseRelocations';

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

async function launchWith(versionId: 'WEB' | 'RVR1960', savedChapter: number) {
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
    expect(mockGetChapter).toHaveBeenCalledWith(45, savedChapter, versionId),
  );
  await waitFor(() => expect(engine!.isVisible).toBe(true));
  await act(async () => {
    await new Promise(res => setTimeout(res, 0));
  });
  return r;
}

const engineAt = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.chapter}:${v.verse}` : undefined;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockGetChapter.mockClear();
  engine = null;
});

describe('R9-772 — the relocation table', () => {
  it('maps the doxology both ways and nothing around it', () => {
    expect(relocatedVerse(45, 16, 25)).toEqual({chapter: 14, verse: 24});
    expect(relocatedVerse(45, 16, 27)).toEqual({chapter: 14, verse: 26});
    expect(relocatedVerse(45, 14, 25)).toEqual({chapter: 16, verse: 26});
    expect(relocatedVerse(45, 16, 24)).toBeNull();
    expect(relocatedVerse(45, 16, 28)).toBeNull();
    expect(relocatedVerse(45, 14, 23)).toBeNull();
    expect(relocatedVerse(44, 8, 37)).toBeNull();
  });
});

describe('R9-772 — cold-start restore follows the doxology of Romans', () => {
  it('saved on RVR1960 16:25, launched with WEB: 14:24, not 16:24', async () => {
    await setLastPosition({
      book: 'Romanos',
      chapter: 16,
      verseIndex: 24,
      verse: 25,
      totalVerses: 27,
      updatedAt: Date.now(),
    });
    const r = await launchWith('WEB', 16);
    expect(engine!.verses[0].book).toBe('Romans');
    expect(engineAt()).toBe('14:24');
    expect(engine!.state.isPlaying).toBe(false);
    r.unmount();
  });

  it('saved on WEB 14:26, launched with RVR1960: 16:27, not 14:23', async () => {
    await setLastPosition({
      book: 'Romans',
      chapter: 14,
      verseIndex: 25,
      verse: 26,
      totalVerses: 26,
      updatedAt: Date.now(),
    });
    const r = await launchWith('RVR1960', 14);
    expect(engine!.verses[0].book).toBe('Romanos');
    expect(engineAt()).toBe('16:27');
    r.unmount();
  });

  it('saved on WEB 14:24, launched with RVR1960: 16:25, not 14:23', async () => {
    await setLastPosition({
      book: 'Romans',
      chapter: 14,
      verseIndex: 23,
      verse: 24,
      totalVerses: 26,
      updatedAt: Date.now(),
    });
    const r = await launchWith('RVR1960', 14);
    expect(engineAt()).toBe('16:25');
    r.unmount();
  });

  it('control: saved on RVR1960 16:24 (in both), launched with WEB: 16:24, chapter 14 never loaded', async () => {
    await setLastPosition({
      book: 'Romanos',
      chapter: 16,
      verseIndex: 23,
      verse: 24,
      totalVerses: 27,
      updatedAt: Date.now(),
    });
    const r = await launchWith('WEB', 16);
    expect(engineAt()).toBe('16:24');
    expect(mockGetChapter).not.toHaveBeenCalledWith(45, 14, 'WEB');
    r.unmount();
  });
});
