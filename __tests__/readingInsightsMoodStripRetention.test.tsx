/**
 * R9-532 — the mood strip under the "Mi lectura" heatmap has one slot per
 * heatmap week column (HEATMAP_WEEKS = 17), and the feelings log used to keep
 * only 84 days (12 weeks): a reader who checks in EVERY day always saw 4 or 5
 * "no check-in" weeks on the left. The log now keeps the heatmap's 17 weeks.
 *
 * Real `recordTodayFeeling` over the (jest) AsyncStorage, real
 * `getFeelingsLog`, real `buildReadingInsights`, the real screen (it chunks
 * the heatmap cells into the strip); only the other stores are stand-ins.
 */
import {render, screen} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import ReadingInsightsScreen from '../app/features/reading-insights/index';
import {recordTodayFeeling} from '../src/features/study/feelingsLogStore';
import {
  FEELINGS_RETENTION_DAYS,
  feelingsDateKey,
} from '../src/features/study/feelingsLog';
import {HEATMAP_WEEKS} from '../src/lib/memory/history';
import {translations} from '../src/i18n/translations';

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// rebuilds every callback that lists `router` and hides a stale handler.
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@hooks/useContentBottomInset', () => ({
  useContentBottomInset: () => 0,
}));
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

const mockColors = {
  background: '#000000',
  border: '#222222',
  card: '#111111',
  primary: '#6366f1',
  primaryDark: '#4338ca',
  success: '#22c55e',
  surfaceVariant: '#1e293b',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
  warning: '#f59e0b',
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
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));

// One reading day per day of the last 130, so the screen has data and the
// heatmap is the real 17-column grid.
const mockReadingLog = Array.from({length: 130}, (_, i) => {
  const d = new Date();
  d.setDate(d.getDate() - i);
  return {date: feelingsDateKey(d.getTime()), versesRead: 20, timeSpent: 300};
});
// STABLE references: `load` is a useCallback over these.
const mockAchievementService = {
  getUserStats: jest.fn().mockResolvedValue({
    totalVersesRead: 2600,
    totalChaptersRead: 100,
    totalBooksCompleted: 0,
    totalReadingTime: 0,
  }),
  getReadingLog: jest.fn().mockResolvedValue(mockReadingLog),
  getBookReadingLog: jest.fn().mockResolvedValue([]),
};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => ({achievementService: mockAchievementService}),
}));
const mockProgress = {};
jest.mock('@context/ReadingProgressContext', () => ({
  useReadingProgress: () => ({progress: mockProgress}),
}));
jest.mock('@/features/audio', () => ({
  getListeningStats: jest.fn().mockResolvedValue([]),
  summarizeListening: jest.fn(() => ({totalMs: 0, thisWeekMs: 0, todayMs: 0})),
  listeningStreaks: jest.fn(() => ({currentStreak: 0, longestStreak: 0})),
}));
jest.mock('@/features/reading-insights/weeklyRecap', () => ({
  buildWeeklyRecap: jest.fn(() => null),
  RECAP_WINDOW_DAYS: 7,
}));
jest.mock('@/features/reading-insights/weekComparison', () => ({
  compareWeeks: jest.fn(() => ({
    hasAnyActivity: false,
    currentHasActivity: false,
    previousHasActivity: false,
    hasListening: false,
    versesRead: {current: 0, previous: 0, delta: 0, trend: 'same'},
    readingSeconds: {current: 0, previous: 0, delta: 0, trend: 'same'},
    listeningMs: {current: 0, previous: 0, delta: 0, trend: 'same'},
    versesHeard: {current: 0, previous: 0, delta: 0, trend: 'same'},
    daysActive: {current: 0, previous: 0, delta: 0, trend: 'same'},
  })),
}));
jest.mock('@components/insights/MoodImageModal', () => ({
  MoodImageModal: () => null,
}));

const ri = translations.es.readingInsights;
const stripLabel = (n: number) =>
  ri.heatmapMoodA11y
    .replace('{{n}}', String(n))
    .replace('{{total}}', String(HEATMAP_WEEKS));

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-532 — la tira de ánimo no tiene semanas que el registro ya borró', () => {
  it('quien registra su ánimo todos los días durante 130 días ve las 17 semanas llenas', async () => {
    for (let i = 129; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(12, 0, 0, 0);
      await recordTodayFeeling('anxious', d.getTime());
    }
    render(<ReadingInsightsScreen />);
    // The strip renders (some week has a check-in) and every column is full.
    const strip = await screen.findByLabelText(/^Ánimo por semana: \d+ de \d+/);
    expect(strip.props.accessibilityLabel).toBe(stripLabel(HEATMAP_WEEKS));
  });

  it('la retención cubre las semanas que la tira muestra', () => {
    expect(FEELINGS_RETENTION_DAYS).toBeGreaterThanOrEqual(HEATMAP_WEEKS * 7);
  });
});
