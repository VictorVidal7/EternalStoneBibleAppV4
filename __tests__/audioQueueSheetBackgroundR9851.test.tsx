/**
 * R9-851 (S209, by reading; measured S210 d5b) — the queue sheet's jumps (an
 * upcoming chapter, a bookmark) read the chapter, load it and play after
 * 150 ms. A HOME in that time (the read or the 150 ms) froze the timer with
 * the host on Android, and on the way back the chapter sounded with no new
 * tap. The same class as the reader's R9-845: the play is dropped if a
 * 'background' came since the tap (the bookmark is still sought, so ▶ starts
 * at the pin).
 *
 * Lo REAL: AudioQueueSheet (the upcoming chapters, the pin list and their
 * jumps), AudioPlayerProvider (`loadChapter`, `goToVerse`, `play`), the
 * bookmark store. Lo sustituido: expo-speech, the SQLite layer (one read can
 * be held), theme, language, haptics, the live version (WEB). Scaffold of
 * audioBookmarkJumpVerseNumber.test.tsx.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import {AppState} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Speech from 'expo-speech';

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
  const web = {
    selectedVersion: {
      id: 'WEB',
      language: 'en',
      name: 'WEB',
      abbreviation: 'WEB',
    },
  };
  return {useBibleVersion: () => web, useBibleVersionOptional: () => web};
});

// Every chapter: 5 verses, «web <chapter>:<verse>». `mockHold.gate`, when
// set, keeps the next read until released.
const mockHold: {gate: Promise<void> | null} = {gate: null};
const mockGetChapter = jest.fn(async (bookId: number, chapter: number) => {
  if (mockHold.gate) await mockHold.gate;
  return Array.from({length: 5}, (_, i) => ({
    id: i + 1,
    bookNumber: bookId,
    book: bookId === 45 ? 'Romans' : '1 Corinthians',
    chapter,
    verse: i + 1,
    text: `web ${chapter}:${i + 1}`,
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

const spoken = () =>
  (Speech.speak as jest.Mock).mock.calls.map(c => String(c[0]));

/** The AppState 'change' handlers of the tree mounted in THIS test. */
function sendAppState(next: string) {
  const handlers = (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .map(([, handler]) => handler as (s: string) => void);
  expect(handlers.length).toBeGreaterThan(0);
  act(() => handlers.forEach(handler => handler(next)));
}

const wait = (ms: number) =>
  act(async () => {
    await new Promise(r => setTimeout(r, ms));
  });

function mount() {
  return render(
    <AudioPlayerProvider>
      <AudioQueueSheet visible onClose={() => {}} />
      <EngineProbe />
    </AudioPlayerProvider>,
  );
}

/** Romans 16 loaded (not playing); the sheet lists 1 Corinthians 1 next. */
async function openOnRomans16() {
  const screen = mount();
  await waitFor(() => expect(engine).not.toBeNull());
  act(() => {
    engine!.loadChapter(
      Array.from({length: 5}, (_, i) => ({
        book: 'Romans',
        chapter: 16,
        verse: i + 1,
        text: `web 16:${i + 1}`,
      })),
    );
  });
  await waitFor(() =>
    expect(screen.getByLabelText('1 Corinthians 1')).toBeTruthy(),
  );
  return screen;
}

/** Pin Romanos 16:3 and open the sheet on its pin list. */
async function openWithPin() {
  await AsyncStorage.setItem(
    '@audio_bookmarks',
    JSON.stringify([
      {
        id: 'p',
        bookId: 45,
        book: 'Romanos',
        chapter: 16,
        verse: 3,
        createdAt: 1,
      },
    ]),
  );
  const screen = mount();
  await waitFor(() =>
    expect(screen.getByLabelText('Romans 16:3')).toBeTruthy(),
  );
  return screen;
}

const engineAt = () => {
  const v = engine!.verses[engine!.state.currentVerseIndex];
  return v ? `${v.chapter}:${v.verse}` : null;
};

/** Settles the jump's async read without moving the (fake) clock. */
const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

/** Past the sheet's 150 ms play timer, on the fake clock. */
const pastThePlay = async () => {
  act(() => {
    jest.advanceTimersByTime(400);
  });
  await flush();
};

afterEach(() => {
  jest.useRealTimers();
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockHold.gate = null;
  engine = null;
});

describe('R9-851 — a queue jump, then the app leaves before the play', () => {
  it('control: an upcoming chapter, no background: it sounds', async () => {
    const screen = await openOnRomans16();
    fireEvent.press(screen.getByLabelText('1 Corinthians 1'));
    await wait(400);
    expect(spoken()).toEqual(['web 1:1']);
    screen.unmount();
  });

  // Fake timers once the sheet is open: the 150 ms timer is armed and only
  // runs when the test moves the clock, so a slow machine cannot run it
  // before the HOME (rev5b, S210).
  it('an upcoming chapter, HOME inside the 150 ms, back: silent', async () => {
    const screen = await openOnRomans16();
    jest.useFakeTimers();
    fireEvent.press(screen.getByLabelText('1 Corinthians 1'));
    await flush();
    expect(engineAt()).toBe('1:1');
    sendAppState('background');
    sendAppState('active');
    await pastThePlay();
    expect(spoken()).toEqual([]);
    screen.unmount();
  });

  // The ask is the tap: a HOME while the chapter is still read counts too.
  it('an upcoming chapter, HOME while the chapter is read, back: silent', async () => {
    const screen = await openOnRomans16();
    let release: () => void = () => undefined;
    mockHold.gate = new Promise<void>(r => (release = r));
    fireEvent.press(screen.getByLabelText('1 Corinthians 1'));
    await wait(30);
    expect(engineAt()).toBe('16:1');
    sendAppState('background');
    sendAppState('active');
    mockHold.gate = null;
    await act(async () => release());
    await wait(400);
    expect(engineAt()).toBe('1:1');
    expect(spoken()).toEqual([]);
    screen.unmount();
  });

  it('control: a bookmark, no background: it sounds at the pin', async () => {
    const screen = await openWithPin();
    fireEvent.press(screen.getByLabelText('Romans 16:3'));
    await wait(400);
    expect(spoken()).toEqual(['web 16:3']);
    screen.unmount();
  });

  it('a bookmark, HOME inside the 150 ms, back: silent, and ▶ starts at the pin', async () => {
    const screen = await openWithPin();
    jest.useFakeTimers();
    fireEvent.press(screen.getByLabelText('Romans 16:3'));
    await flush();
    sendAppState('background');
    sendAppState('active');
    await pastThePlay();
    expect(spoken()).toEqual([]);
    expect(engineAt()).toBe('16:3');
    act(() => engine!.play());
    await flush();
    expect(spoken()).toEqual(['web 16:3']);
    screen.unmount();
  });
});
