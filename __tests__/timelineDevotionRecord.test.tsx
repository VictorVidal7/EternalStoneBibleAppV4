/**
 * R9-522 — «Tu línea de tiempo» remembers the devotion-streak record.
 *
 * The devotion log keeps 400 days (`recordDevotion` prunes the rest), and the
 * timeline used to walk only what was left: once a long run fell out of the
 * window its "record" milestone vanished, and a later, SHORTER run was shown
 * as a new record. The log now carries its best run (length + end date) in the
 * same `@devotion_log` blob, and the timeline counts it.
 *
 * Real `recordTodayDevotion` over the (jest) AsyncStorage, real
 * `getDevotionLog`, real `buildTimeline`, the real screen; only the other
 * stores the screen reads are empty stand-ins.
 */
import {render, screen, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import TimelineScreen from '../app/features/timeline';
import {recordTodayDevotion} from '../src/features/study/devotionLogStore';

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// would hide a `useCallback` that is missing a dependency.
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn()},
}));
jest.mock('@components/insights/TimelineImageModal', () => ({
  TimelineImageModal: () => null,
}));

const mockColors = {
  background: '#000000',
  border: '#222222',
  card: '#111111',
  surface: '#111111',
  primary: '#6366f1',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
};
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, gradient: {}, highContrast: false}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

// STABLE references: `load` is a useCallback over these.
const mockAchievementService = {
  getCompletedBooks: jest.fn().mockResolvedValue([]),
  getAllAchievements: jest.fn().mockResolvedValue([]),
  getReadingLog: jest.fn().mockResolvedValue([]),
};
const mockHighlightService = {
  getAllHighlights: jest.fn().mockResolvedValue([]),
};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => ({
    achievementService: mockAchievementService,
    highlightService: mockHighlightService,
  }),
}));
const mockFavorites: unknown[] = [];
jest.mock('@context/FavoritesContext', () => ({
  useFavorites: () => ({favorites: mockFavorites}),
}));
const mockGetStartedAt = () => null;
const mockGetCompletedAt = () => null;
const mockGetPlanDuration = () => 0;
jest.mock('@context/ReadingPlanProgressContext', () => ({
  useReadingPlanProgress: () => ({
    getStartedAt: mockGetStartedAt,
    getCompletedAt: mockGetCompletedAt,
    getPlanDuration: mockGetPlanDuration,
  }),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn().mockResolvedValue(undefined),
    getNotes: jest.fn().mockResolvedValue([]),
  },
}));

const t = require('../src/i18n/translations').translations.es;
const record = (n: number) =>
  t.readingInsights.timeline.devotionStreak.replace('{{n}}', String(n));

/** Record a devotion at local noon of each of `days` consecutive days. */
async function devotionRun(y: number, m: number, d: number, days: number) {
  for (let i = 0; i < days; i++) {
    await recordTodayDevotion(new Date(y, m - 1, d + i, 12).getTime());
  }
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-522 — la línea de tiempo recuerda el récord de racha de devoción', () => {
  it('una racha de 30 días que la poda de 400 ya borró sigue siendo el récord; la de 10 de después no es hito', async () => {
    // 30 days ending 2025-01-30, then 10 days ending 2026-03-06 (400 days
    // later): recording the last one prunes the whole first run.
    await devotionRun(2025, 1, 1, 30);
    await devotionRun(2026, 2, 25, 10);
    // Control: the first run really is gone from the retained days.
    const stored = JSON.parse((await AsyncStorage.getItem('@devotion_log'))!);
    expect(Object.keys(stored.days).filter(k => k < '2026')).toEqual([]);

    render(<TimelineScreen />);
    // Control: the feed loaded (the 10-day run's days are there).
    await waitFor(() =>
      expect(
        screen.queryByText(record(30)) ?? screen.queryByText(record(10)),
      ).toBeTruthy(),
    );

    expect({
      record30: screen.queryByText(record(30)) !== null,
      record10: screen.queryByText(record(10)) !== null,
    }).toEqual({record30: true, record10: false});
  });

  it('control: sin poda, la de 30 es el récord y la de 10 no es hito', async () => {
    await devotionRun(2025, 1, 1, 30);
    await devotionRun(2025, 3, 1, 10);
    render(<TimelineScreen />);
    await waitFor(() => expect(screen.queryByText(record(30))).toBeTruthy());
    expect(screen.queryByText(record(10))).toBeNull();
  });
});
