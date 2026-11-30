/**
 * R9-464 — with the Favorites tab open, the app re-read the favorites table
 * in an endless loop (live in session 181: one load every ~1.5 s). The
 * provider builds `refreshFavorites` anew on every render; the screen had it
 * in the deps of its `useFocusEffect`, which expo-router re-runs when the
 * callback changes while the screen is focused. Each load ends in
 * `setFavorites(data)` with a fresh array -> the provider re-renders -> a new
 * `refreshFavorites` -> the focus effect runs again -> another load.
 *
 * The fix is in the screen (decided in session 194: memoizing the provider
 * would change the identity every consumer receives): the focus effect no
 * longer depends on the function's identity. It still re-reads on every
 * focus.
 *
 * Lo REAL: the screen, the real `FavoritesProvider`, expo-router's real
 * `useFocusEffect` over `renderRouter`. Lo sustituido: SQLite (an in-memory
 * read that returns a NEW array each time, as SQLite does), theme, language,
 * toast, memory deck, audio, the collections sheet, the sync engine.
 */
import {Text} from 'react-native';
import {Stack, router} from 'expo-router';
import {renderRouter, act, screen} from 'expo-router/testing-library';

// A NEW array per read, as SQLite returns. Safety cap so jest always ends:
// from read CAP on, the SAME array (React bails out of an equal state and
// the loop stops). Reaching the cap means the loop exists.
const CAP = 25;
const row = () => ({
  id: 'f1',
  verseId: 'John_3_16',
  book: 'John',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera',
  category: 'other',
  rating: 5,
  tags: [],
  createdAt: 1,
  updatedAt: 1,
});
const mockSame = [row()];
const mockGetFavorites: jest.Mock<Promise<ReturnType<typeof row>[]>> = jest.fn(
  async () => (mockGetFavorites.mock.calls.length >= CAP ? mockSame : [row()]),
);

jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getFavorites: () => mockGetFavorites(),
    getFavoriteById: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@lib/sync', () => ({
  ...jest.requireActual('@lib/sync'),
  getSyncEngine: () => null,
}));
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'eternalbible://' + p,
  resolveScheme: () => 'eternalbible',
  addEventListener: () => ({remove() {}}),
}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@lib/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    colors: actual.lightColors,
    isDark: false,
    gradient: {headerColors: ['#000', '#111', '#222']},
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {achievementService: null};
  return {useServices: () => value};
});
jest.mock('@context/MemoryDeckContext', () => {
  const value = {
    hasCard: () => false,
    addCard: jest.fn(),
    removeCard: jest.fn(),
  };
  return {useMemoryDeck: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  };
  return {useBibleVersion: () => value};
});
jest.mock('@/features/audio', () => {
  const value = {loadChapter: jest.fn(), play: jest.fn()};
  return {buildVersePlaylist: jest.fn(() => []), useAudioPlayer: () => value};
});
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});

import {FavoritesProvider} from '../src/context/FavoritesContext';
import FavoritesScreen from '../app/(tabs)/favorites';

function routes() {
  return {
    _layout: () => (
      <FavoritesProvider>
        <Stack screenOptions={{headerShown: false}} />
      </FavoritesProvider>
    ),
    favorites: FavoritesScreen,
    other: () => <Text>otra pantalla</Text>,
  };
}

// A bounded window: N turns, each letting promises run and the timers fire
// (renderRouter installs jest's fake timers).
async function turns(n: number) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      jest.advanceTimersByTime(50);
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  mockGetFavorites.mockClear();
});

describe('R9-464 — the Favorites tab reads the favorites once per focus', () => {
  it('open and idle: the provider load and one focus load, then nothing', async () => {
    renderRouter(routes(), {initialUrl: '/favorites'});
    await turns(40);
    expect(screen.getByText('Porque de tal manera')).toBeTruthy();
    // Without the fix: the loop runs up to the cap.
    expect(mockGetFavorites.mock.calls.length).toBe(2);
    await turns(40);
    expect(mockGetFavorites.mock.calls.length).toBe(2);
  });

  it('coming back to the tab still re-reads, once', async () => {
    renderRouter(routes(), {initialUrl: '/favorites'});
    await turns(30);
    const before = mockGetFavorites.mock.calls.length;
    act(() => router.push('/other' as never));
    await turns(10);
    expect(screen.getByText('otra pantalla')).toBeTruthy();
    act(() => router.back());
    await turns(30);
    expect(screen.getByText('Porque de tal manera')).toBeTruthy();
    expect(mockGetFavorites.mock.calls.length - before).toBe(1);
  });
});
