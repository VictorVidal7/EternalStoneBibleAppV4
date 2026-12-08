/**
 * R9-851 (S209, by reading; measured S210 d5b) — «Escuchar» on a theme or a
 * feeling, then the app leaves inside the 150 ms before the play: the play
 * ran anyway and the playlist sounded with no new tap (Android freezes the
 * timer with the host, so it runs on the way back). The same class as the
 * reader's R9-845. The play is dropped if a 'background' came since the tap.
 *
 * Lo REAL: ThemeDetailScreen and FeelingDetailScreen inside the REAL
 * `AudioPlayerProvider` (`expo-speech` spied). Lo sustituido: the SQLite
 * layer, theme, language, toast, router, the deck and services (scaffold of
 * versionChangeOpenDetailScreens.test.tsx). AppState: the jest preset's mock;
 * the test calls the 'change' handlers of the tree it mounted.
 */
import type {ComponentType} from 'react';
import {render, fireEvent, waitFor, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Speech from 'expo-speech';
import {AppState} from 'react-native';
import {AudioPlayerProvider} from '../src/features/audio/context/AudioPlayerContext';
import ThemeDetailScreen from '../app/features/themes/[theme]';
import FeelingDetailScreen from '../app/features/feelings/[feeling]';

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
let mockParams: Record<string, string> = {};
const mockRouter = {push: jest.fn(), back: jest.fn(), replace: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View: RNView} = require('react-native');
  return {LinearGradient: RNView};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
const mockTheme = {
  colors: new Proxy({}, {get: () => '#888888'}),
  gradient: {headerColors: ['#000000', '#000000']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const TR = require('../src/i18n/translations').translations;
const mockLang = {language: 'es', t: TR.es};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockDeck = {hasCard: () => false, addCard: jest.fn()};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockServices = {achievementService: null};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockVer = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVer,
  useBibleVersionOptional: () => mockVer,
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(async (b: number, c: number, v: number, ver: string) => ({
      text: `${ver}|${b}:${c}:${v}`,
    })),
  },
}));

const speakCalls = () => (Speech.speak as jest.Mock).mock.calls.length;

/** The AppState 'change' handlers of the tree mounted in THIS test. */
function sendAppState(next: string) {
  const handlers = (AppState.addEventListener as jest.Mock).mock.calls
    .filter(([type]) => type === 'change')
    .map(([, handler]) => handler as (s: string) => void);
  expect(handlers.length).toBeGreaterThan(0);
  act(() => handlers.forEach(handler => handler(next)));
}

/** Past the screens' 150 ms play timer. */
const pastThePlay = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 400));
  });

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.setItem('@bible_version', 'RVR1960');
});

const cases: {
  name: string;
  Screen: ComponentType;
  params: Record<string, string>;
  listen: string;
}[] = [
  {
    name: 'a theme («Paz»)',
    Screen: ThemeDetailScreen,
    params: {theme: 'peace'},
    listen: TR.es.themes.listenAll as string,
  },
  {
    name: 'a feeling («Ansioso»)',
    Screen: FeelingDetailScreen,
    params: {feeling: 'anxious'},
    listen: TR.es.feelings.listenAll as string,
  },
];

describe.each(cases)(
  'R9-851 — «Escuchar» on $name, then the app leaves before the play',
  ({Screen, params, listen}) => {
    async function open() {
      mockParams = params;
      const u = render(
        <AudioPlayerProvider>
          <Screen />
        </AudioPlayerProvider>,
      );
      await waitFor(() =>
        expect(u.queryAllByText(/RVR1960\|/).length).toBeGreaterThan(0),
      );
      return u;
    }

    it('control: no background, the playlist sounds', async () => {
      const u = await open();
      fireEvent.press(u.getByLabelText(listen));
      await pastThePlay();
      expect(speakCalls()).toBe(1);
      u.unmount();
    });

    it('HOME inside the 150 ms, back: silent', async () => {
      const u = await open();
      fireEvent.press(u.getByLabelText(listen));
      sendAppState('background');
      sendAppState('active');
      await pastThePlay();
      expect(speakCalls()).toBe(0);
      u.unmount();
    });

    // A deep link with the app in front: its navigation runs between its
    // 'background' and its 'active' (R9-822). A tap made there still plays.
    it('control: the tap lands between a link’s background and active: it sounds', async () => {
      const u = await open();
      sendAppState('background');
      fireEvent.press(u.getByLabelText(listen));
      sendAppState('active');
      await pastThePlay();
      expect(speakCalls()).toBe(1);
      u.unmount();
    });
  },
);
