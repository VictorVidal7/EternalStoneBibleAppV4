/**
 * R9-754 — Home over a stored `@custom_plans` that a backup file brought
 * (it travels since S163, and nothing checked it): `[null]` made
 * `useCustomPlans` consumers throw, and a plan without `days` threw in «Mis
 * planes» (`plan.days…`). Home is the first screen, so the app fell into the
 * error boundary on every launch. Now the provider keeps only the plans a
 * screen can show: Home draws the good ones.
 *
 * Lo REAL: the Home screen, `CustomPlansProvider` and
 * `ReadingProgressProvider` (with the AsyncStorage
 * mock of `jest.setup.js`). Lo sustituido: the rest of Home's providers and
 * cards (the shape of `homeContinueReadingFocusR9438`); the plan card shows
 * its name in a `Text` (as the real card does).
 */
import {render, screen, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockRouter = {push: jest.fn(), back: jest.fn()};
// The focus runs Home's data load once (it ends the loading skeleton).
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (effect: () => void) => {
      React.useEffect(() => {
        effect();
      }, [effect]);
    },
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-blur', () => {
  const {View} = require('react-native');
  return {BlurView: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getVerse: jest.fn(async () => null),
    getRandomVerse: jest.fn(async () => null),
    getReadingProgress: jest.fn(async () => null),
    getFavoritesCount: jest.fn(async () => 0),
    getNotesCount: jest.fn(async () => 0),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@lib/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    breadcrumb: jest.fn(),
  },
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: undefined,
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockVersion = {
  selectedVersion: {
    id: 'RVR1960',
    language: 'es',
    abbreviation: 'RVR1960',
    name: 'RVR1960',
  },
  availableVersions: [],
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockServices = {
  achievementService: {
    getUserStats: jest.fn(async () => ({
      totalVersesRead: 0,
      currentStreak: 0,
      level: 1,
    })),
  },
  highlightService: {getAllHighlights: jest.fn(async () => [])},
  initialized: true,
};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('@/services/ShareService', () => ({__esModule: true, default: {}}));
// A plan the reader has started: Home reads the next day's readings.
const mockPlans = {
  getCompletedDays: () => [],
  getStartedAt: () => '2026-11-01T12:00:00.000Z',
  getPlanDuration: () => undefined,
};
jest.mock('@context/ReadingPlanProgressContext', () => ({
  useReadingPlanProgress: () => mockPlans,
}));
const mockTogether = {getMembership: () => null};
jest.mock('@context/TogetherContext', () => ({
  useTogether: () => mockTogether,
}));
const mockFav = {
  addFavorite: jest.fn(),
  removeFavorite: jest.fn(),
  isFavorite: () => false,
  favorites: [],
};
jest.mock('@context/FavoritesContext', () => ({
  useFavorites: () => mockFav,
  favoriteRemovalLosses: () => [],
}));
const mockDeck = {stats: new Proxy({}, {get: () => 0})};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockPremium = {isPremium: false};
jest.mock('@context/PremiumContext', () => ({usePremium: () => mockPremium}));
const mockToast = {
  show: jest.fn(),
  success: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockAudio = {
  isVisible: false,
  autoAdvanceChapter: false,
  state: {isPlaying: false, currentVerseIndex: 0},
  currentVerse: null,
  verses: [],
  play: jest.fn(),
};
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('@/features/audio');
  return {
    ...actual,
    useAudioPlayer: () => mockAudio,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@/features/study/crossReferences', () => ({
  getMergedStudyConnections: jest.fn(async () => ({totalConnections: 0})),
}));
jest.mock('@components/celestial', () => {
  const R = require('react');
  const {View, Text} = require('react-native');
  return {
    StatsCard: () => null,
    VerseOfDayCard: () => null,
    ReadingPlanCard: ({name, subtitle}: {name: string; subtitle?: string}) =>
      R.createElement(Text, {testID: 'plan-card'}, name, '|', subtitle),
    ShimmerCard: ({children}: {children: unknown}) =>
      R.createElement(View, null, children),
  };
});
jest.mock('@components/SkeletonLoader', () => ({Skeleton: () => null}));
jest.mock('@components/FeelingChips', () => ({FeelingChips: () => null}));
jest.mock('@components/MoodVerseCard', () => ({MoodVerseCard: () => null}));
jest.mock('@components/DevotionStreakCard', () => ({
  DevotionStreakCard: () => null,
}));
jest.mock('@components/ConstancyRingsCard', () => ({
  ConstancyRingsCard: () => null,
}));
jest.mock('@components/NextMilestoneCard', () => ({
  NextMilestoneCard: () => null,
}));
jest.mock('@components/PrayerCard', () => ({PrayerCard: () => null}));
jest.mock('@components/home/DiscoverTile', () => ({DiscoverTile: () => null}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
const mockHint = {visible: false, dismiss: jest.fn(), show: jest.fn()};
jest.mock('@hooks/useContextualHint', () => ({
  useContextualHint: () => mockHint,
}));

import HomeScreen from '../app/(tabs)/index';
import {CustomPlansProvider} from '../src/context/CustomPlansContext';
import {ReadingProgressProvider} from '../src/context/ReadingProgressContext';
import {customPlanFromBundle} from '../src/lib/reading/customPlans';
import {makeCustomPlanBundle} from '../src/lib/together';

const GOOD = customPlanFromBundle(
  makeCustomPlanBundle('Romanos corto', [[[45, 1]], [[45, 2]]]),
)!;
const OTHER = customPlanFromBundle(
  makeCustomPlanBundle('Salmos breves', [[[19, 1]], [[19, 2]]]),
)!;
const {days: _days, ...NO_DAYS} = OTHER;

async function openHomeWith(list: unknown[]) {
  await AsyncStorage.setItem('@custom_plans', JSON.stringify(list));
  render(
    <ReadingProgressProvider>
      <CustomPlansProvider>
        <HomeScreen />
      </CustomPlansProvider>
    </ReadingProgressProvider>,
  );
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}
const cards = () =>
  screen
    .queryAllByTestId('plan-card')
    .map(n => ([] as unknown[]).concat(n.props.children).join(''))
    .filter(s => /^(Romanos corto|Salmos breves)\|/.test(s));

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-754 — Home over an unusable custom plan list', () => {
  it('a null entry: Home opens and draws the good plan', async () => {
    await openHomeWith([null, GOOD]);
    expect(cards()).toEqual([expect.stringMatching(/^Romanos corto\|/)]);
  });

  it('a plan without days: Home opens and draws the good plan', async () => {
    await openHomeWith([NO_DAYS, GOOD]);
    expect(cards()).toEqual([expect.stringMatching(/^Romanos corto\|/)]);
  });

  it('CONTROL: two good plans are both drawn, with their next day', async () => {
    await openHomeWith([OTHER, GOOD]);
    expect(cards()).toEqual([
      expect.stringMatching(/^Salmos breves\|.*Salmos 1/),
      expect.stringMatching(/^Romanos corto\|.*Romanos 1/),
    ]);
  });
});
