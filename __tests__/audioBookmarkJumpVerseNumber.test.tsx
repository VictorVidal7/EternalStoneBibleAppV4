/**
 * revV #2 (S200) — an audio bookmark saved in one version, jumped to with
 * another: the pinned verse NUMBER may be missing from the pinned chapter.
 *
 * The queue sheet loaded the pin's chapter in the live version and looked
 * the number up exactly; missing, `findIndex` gave -1 and the jump fell on
 * verse 1. RVR1960 Hechos 8:37 (WEB has no 8:37) and RVR1960 Romanos 16:25
 * (the doxology is WEB Romans 14:24-26) both restarted the chapter. Now the
 * jump follows R9-746 and R9-772: a relocated verse loads its chapter (WEB
 * 14:24); a verse the version omits goes on with the next one (8:38).
 *
 * Lo REAL: AudioQueueSheet (the pin list and its jump), AudioPlayerProvider
 * (`loadChapter`, `goToVerse`, `play`), the bookmark store, `relocatedVerse`
 * and `verseIndexForNumber`. Lo sustituido: expo-speech, the SQLite layer
 * (Hechos 8, Romanos 14 and 16 numbered as in `bible-seed.db`), theme,
 * language, haptics, and the live version (WEB).
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('../src/hooks/useTheme', () => {
  const value = {colors: new Proxy({}, {get: () => '#888888'})};
  return {useTheme: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'WEB',
      language: 'en',
      name: 'WEB',
      abbreviation: 'WEB',
    },
  };
  return {useBibleVersion: () => value, useBibleVersionOptional: () => value};
});

// WEB as `bible-seed.db` numbers it: Acts 8 = 1-40 without 37; Romans
// 14 = 1-26 (the doxology at 24-26) and 16 = 1-24. `mockOldWeb`: a WEB
// with no doxology anywhere (14 = 1-23).
// eslint-disable-next-line no-var
var mockOldWeb = false;
// `mockThrowOn`: that chapter fails to load.
// eslint-disable-next-line no-var
var mockThrowOn: number | null = null;
const mockGetChapter = jest.fn(async (bookId: number, chapter: number) => {
  if (chapter === mockThrowOn) throw new Error('db down');
  const numbers =
    bookId === 44
      ? Array.from({length: 40}, (_, i) => i + 1).filter(v => v !== 37)
      : Array.from(
          {length: chapter === 14 ? (mockOldWeb ? 23 : 26) : 24},
          (_, i) => i + 1,
        );
  return numbers.map(verse => ({
    id: verse,
    bookNumber: bookId,
    book: bookId === 44 ? 'Acts' : 'Romans',
    chapter,
    verse,
    text: `web ${chapter}:${verse}`,
    version: 'WEB',
  }));
});
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getChapterVerseCounts: jest.fn(async () => new Map()),
    getChapter: (b: number, c: number) => mockGetChapter(b, c),
  };
  return {__esModule: true, default: db, chapterCountKey: () => 'k'};
});

import {AudioQueueSheet} from '../src/features/audio/components/AudioQueueSheet';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

const KEY = '@audio_bookmarks';

/** Pin `book chapter:verse` (saved on RVR1960), open the sheet, tap the pin. */
async function jumpTo(
  bookId: number,
  book: string,
  chapter: number,
  verse: number,
) {
  await AsyncStorage.setItem(
    KEY,
    JSON.stringify([{id: 'p', bookId, book, chapter, verse, createdAt: 1}]),
  );
  const screen = render(
    <AudioPlayerProvider>
      <AudioQueueSheet visible onClose={() => {}} />
      <EngineProbe />
    </AudioPlayerProvider>,
  );
  // The pin's label names the book in the live version's language (WEB).
  const label = `${book === 'Hechos' ? 'Acts' : 'Romans'} ${chapter}:${verse}`;
  await waitFor(() => expect(screen.getByLabelText(label)).toBeTruthy());
  fireEvent.press(screen.getByLabelText(label));
  // The jump loads, then seeks + plays after 150 ms.
  await act(async () => {
    await new Promise(res => setTimeout(res, 250));
  });
  return screen;
}

/** Chapter and verse the engine is on now («14:24»). */
const engineAt = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.chapter}:${v.verse}` : null;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  mockOldWeb = false;
  mockThrowOn = null;
  mockGetChapter.mockClear();
  engine = null;
});

describe('revV #2 — the bookmark jump keeps the verse number', () => {
  it('RVR1960 Romanos 16:25 with WEB: WEB 14:24, not 16:1', async () => {
    const screen = await jumpTo(45, 'Romanos', 16, 25);
    await waitFor(() => expect(engineAt()).toBe('14:24'));
    expect(engine!.verses).toHaveLength(26);
    screen.unmount();
  });

  it('RVR1960 Hechos 8:37 with WEB (no 8:37): goes on with 8:38, not 8:1', async () => {
    const screen = await jumpTo(44, 'Hechos', 8, 37);
    await waitFor(() => expect(engineAt()).toBe('8:38'));
    screen.unmount();
  });

  // The mapped chapter lacks the verse (a WEB with no doxology): the rule of
  // R9-746 in the pinned chapter — past its end, the last verse.
  it('mapped chapter without the verse: 16:24, the last of Romans 16', async () => {
    mockOldWeb = true;
    const screen = await jumpTo(45, 'Romanos', 16, 25);
    await waitFor(() => expect(engineAt()).toBe('16:24'));
    screen.unmount();
  });

  it('mapped chapter fails to load: 16:24, the jump still happens', async () => {
    mockThrowOn = 14;
    const screen = await jumpTo(45, 'Romanos', 16, 25);
    await waitFor(() => expect(engineAt()).toBe('16:24'));
    screen.unmount();
  });

  it('control: a verse the version has lands on it (Romanos 16:3)', async () => {
    const screen = await jumpTo(45, 'Romanos', 16, 3);
    await waitFor(() => expect(engineAt()).toBe('16:3'));
    screen.unmount();
  });
});
