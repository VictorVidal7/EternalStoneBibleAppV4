/**
 * R9-748 — «Ponte al día» listed the chapters of the CURATED days, not of the
 * duration the reader chose: on a plan squeezed into half the days, the card
 * asked for half of what stands between the reader and today, so they read
 * that and believed they were current.
 *
 * The real plan screen over the real Together / custom plans / plan progress
 * providers and the AsyncStorage mock of jest.setup; the progress is seeded
 * as the provider stores it (chosen duration, started days ago, day 1 done).
 */
import {render, screen, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockEs = require('../src/i18n/translations').translations.es;

const mockParams: {current: Record<string, string>} = {current: {}};
const mockRouter = {
  replace: jest.fn(),
  back: jest.fn(),
  push: jest.fn(),
  dismissTo: jest.fn(),
};
const mockNavigation = {getState: () => undefined};
jest.mock('expo-router', () => ({
  useFocusEffect: () => undefined,
  Stack: {Screen: () => null},
  useLocalSearchParams: () => mockParams.current,
  useRouter: () => mockRouter,
  useNavigation: () => mockNavigation,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
const mockInsets = {top: 0, bottom: 0, left: 0, right: 0};
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockInsets,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
jest.mock('@lib/database', () => {
  const db = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === '__esModule' ? undefined : jest.fn(async () => null),
    },
  );
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@/features/audio', () => ({
  useAudioPlayer: () => ({loadChapter: jest.fn(), play: jest.fn()}),
  toAudioVerses: () => [],
}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {language: 'es', setLanguage: jest.fn(), t: mockEs};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockToast = {
  show: jest.fn(),
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));

import PlanScreen from '../app/(tabs)/plan/[id]';
import {TogetherProvider} from '@context/TogetherContext';
import {CustomPlansProvider} from '@context/CustomPlansContext';
import {ReadingPlanProgressProvider} from '@context/ReadingPlanProgressContext';
import {READING_PLANS, type ReadingPlanDay} from '@/constants/reading-plans';
import {effectivePlanDays, isReflowable} from '@/lib/reading/planReflow';
import {formatDayReadings} from '@/lib/reading/planPace';
import {getBookByName} from '@/constants/bible';

const PROGRESS_KEY = '@reading_plan_progress';
const PLAN = READING_PLANS.find(p => isReflowable(p) && p.duration >= 20)!;
const CHOSEN = Math.floor(PLAN.duration / 2);
// Started 5 local days ago, only day 1 marked → scheduled day 6, behind;
// «Ponte al día» covers days 2..6 of the CHOSEN schedule.
const BEHIND_DAYS = [2, 3, 4, 5, 6];

function Providers({children}: {children: React.ReactNode}) {
  return (
    <TogetherProvider>
      <CustomPlansProvider>
        <ReadingPlanProgressProvider>{children}</ReadingPlanProgressProvider>
      </CustomPlansProvider>
    </TogetherProvider>
  );
}

async function flush() {
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
  });
}

const esLabel = (book: string) => getBookByName(book)?.name ?? book;
const catchUpText = (days: readonly ReadingPlanDay[]) => {
  const readings = BEHIND_DAYS.flatMap(
    n => days.find(d => d.day === n)?.readings ?? [],
  );
  return mockEs.readingPlan.catchUpToday.replace(
    '{{readings}}',
    formatDayReadings(readings, esLabel),
  );
};

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('R9-748 — «Ponte al día» con la duración elegida', () => {
  test('pide los capítulos de los días elegidos, no los del plan original', async () => {
    const started = new Date();
    started.setDate(started.getDate() - 5);
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        [PLAN.id]: {
          completedDays: [1],
          startedAt: started.toISOString(),
          customDuration: CHOSEN,
        },
      }),
    );
    const chosenDays = effectivePlanDays(PLAN, CHOSEN);
    expect(chosenDays).toHaveLength(CHOSEN);
    const expected = catchUpText(chosenDays);
    const curated = catchUpText(PLAN.days);
    // The two schedules really ask for different chapters on days 2..6.
    expect(expected).not.toBe(curated);

    mockParams.current = {id: PLAN.id};
    render(
      <Providers>
        <PlanScreen />
      </Providers>,
    );
    await flush();

    expect(screen.getByText(mockEs.readingPlan.catchUpTitle)).toBeTruthy();
    expect(screen.queryByText(curated)).toBeNull();
    expect(screen.getByText(expected)).toBeTruthy();
  });
});
