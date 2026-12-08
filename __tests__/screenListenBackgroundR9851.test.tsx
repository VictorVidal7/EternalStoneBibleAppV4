/**
 * R9-851 (S209, by reading; measured S210 d5b) — the lectio verse, the
 * favorites and a collection: «Escuchar», then the app leaves inside the
 * 150 ms before the play. The play ran anyway and the queue sounded with no
 * new tap (Android freezes the timer with the host, so it runs on the way
 * back). The play is dropped if a 'background' came since the tap (rev5b,
 * S210: these screens had no test of their own).
 *
 * Lo REAL: LectioScreen, FavoritesScreen and CollectionDetailScreen inside
 * the REAL `AudioPlayerProvider` (`expo-speech` spied). Lo sustituido: the
 * SQLite layer (`getVerse`), the favorites store (a fixed list), theme,
 * language, toast, router, the deck, services, sync and the sheets and
 * modals these paths do not open. Fake timers once the screen is open: the
 * 150 ms timer only runs when the test moves the clock.
 */
import type {ReactElement} from 'react';
import {render, fireEvent, waitFor, act} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import {AppState} from 'react-native';

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
let mockParams: Record<string, string> = {};
const mockRouter = {push: jest.fn(), back: jest.fn(), replace: jest.fn()};
jest.mock('expo-router', () => {
  const {useEffect} = require('react');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (cb: () => void) => useEffect(() => cb(), [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    colors: actual.lightColors,
    isDark: false,
    gradient: {colors: ['#000', '#111'], headerColors: ['#000', '#111']},
    highContrast: false,
  };
  return {...actual, useTheme: () => value};
});
const TR = require('../src/i18n/translations').translations;
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  };
  return {useBibleVersion: () => value, useBibleVersionOptional: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    show: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {achievementService: null, notifyAchievements: jest.fn()};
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
// Two favorites, both in «Promesas».
jest.mock('@context/FavoritesContext', () => {
  const favorites = [
    {
      id: 'f1',
      verseId: 'v1',
      book: 'Juan',
      chapter: 3,
      verse: 16,
      text: 'guardado 3:16',
      category: 'general',
      rating: 0,
      tags: ['Promesas'],
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'f2',
      verseId: 'v2',
      book: 'Salmos',
      chapter: 23,
      verse: 1,
      text: 'guardado 23:1',
      category: 'general',
      rating: 0,
      tags: ['Promesas'],
      createdAt: 2,
      updatedAt: 2,
    },
  ];
  const value = {
    favorites,
    loading: false,
    removeFavorite: jest.fn(),
    updateFavorite: jest.fn(),
    refreshFavorites: jest.fn(async () => undefined),
  };
  return {useFavorites: () => value, favoriteRemovalLosses: () => []};
});
jest.mock('@lib/sync', () => ({
  getSyncEngine: () => ({queueWrite: jest.fn(), intend: jest.fn()}),
}));
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(async (b: number, c: number, v: number) => ({
      text: `rvr ${b}:${c}:${v}`,
    })),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@/features/collections/CollectionImageModal', () => ({
  CollectionImageModal: () => null,
}));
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
jest.mock('@/features/study/devotionLogStore', () => ({
  recordTodayDevotion: jest.fn(async () => undefined),
}));

import {AudioPlayerProvider} from '../src/features/audio/context/AudioPlayerContext';
import LectioScreen from '../app/features/lectio';
import FavoritesScreen from '../app/(tabs)/favorites';
import CollectionDetailScreen from '../app/features/collections/[name]';

const speakCalls = () => (Speech.speak as jest.Mock).mock.calls.length;

/** The AppState 'change' handlers of the tree mounted in THIS test. */
function sendAppState(next: string) {
  const handlers = (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .map(([, handler]) => handler as (s: string) => void);
  expect(handlers.length).toBeGreaterThan(0);
  act(() => handlers.forEach(handler => handler(next)));
}

/** Settles the screen's async reads without moving the (fake) clock. */
const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

/** Past the screen's 150 ms play timer, on the fake clock. */
const pastThePlay = async () => {
  act(() => {
    jest.advanceTimersByTime(400);
  });
  await flush();
};

afterEach(() => {
  jest.useRealTimers();
});

beforeEach(() => {
  jest.clearAllMocks();
});

const cases: {
  name: string;
  screen: () => ReactElement;
  params: Record<string, string>;
  listen: string;
}[] = [
  {
    name: 'the lectio verse (Juan 3:16)',
    screen: () => <LectioScreen />,
    params: {book: 'Juan', chapter: '3', verse: '16'},
    listen: TR.es.lectio.listen as string,
  },
  {
    name: 'the favorites',
    screen: () => <FavoritesScreen />,
    params: {},
    listen: TR.es.favorites.listenAll as string,
  },
  {
    name: 'a collection («Promesas»)',
    screen: () => <CollectionDetailScreen />,
    params: {name: 'Promesas'},
    listen: TR.es.collections.listen as string,
  },
];

describe.each(cases)(
  'R9-851 — «Escuchar» on $name, then the app leaves before the play',
  ({screen, params, listen}) => {
    async function open() {
      mockParams = params;
      const u = render(<AudioPlayerProvider>{screen()}</AudioPlayerProvider>);
      await waitFor(() => expect(u.getByLabelText(listen)).toBeTruthy());
      jest.useFakeTimers();
      return u;
    }

    it('control: no background, it sounds', async () => {
      const u = await open();
      fireEvent.press(u.getByLabelText(listen));
      await flush();
      await pastThePlay();
      expect(speakCalls()).toBe(1);
      u.unmount();
    });

    it('HOME inside the 150 ms, back: silent', async () => {
      const u = await open();
      fireEvent.press(u.getByLabelText(listen));
      await flush();
      sendAppState('background');
      sendAppState('active');
      await pastThePlay();
      expect(speakCalls()).toBe(0);
      u.unmount();
    });
  },
);
