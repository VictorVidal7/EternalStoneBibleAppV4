/**
 * R9-754 — the plan screen over a stored `@custom_plans` that a backup file
 * brought (it travels since S163, and nothing checked it). Measured at the
 * base: a `null` in the list made `getCustomPlanById` throw for every plan
 * the catalog lacks, and a custom plan without `description` threw in
 * `getLocalizedPlan` (`description.replace`). Now the provider keeps only
 * the plans a screen can show: the good one opens; the bad one is «not
 * found», as a deleted plan.
 *
 * Lo REAL: the plan screen and the Together, custom plans and plan progress
 * providers, over the AsyncStorage mock. Lo sustituido: router, theme,
 * language, toast, icons, gradient, audio, DB (the shape of
 * `togetherGroupsUnusablePlanScreen`).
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
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(async () => ''),
  setStringAsync: jest.fn(async () => true),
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
import {customPlanFromBundle} from '@lib/reading/customPlans';
import {makeCustomPlanBundle} from '@lib/together';

const GOOD = customPlanFromBundle(
  makeCustomPlanBundle('Romanos corto', [[[45, 1]], [[45, 2]]]),
)!;
const OTHER = customPlanFromBundle(
  makeCustomPlanBundle('Salmos breves', [[[19, 1]], [[19, 2]]]),
)!;
const {description: _description, ...NO_DESCRIPTION} = OTHER;

async function openPlanWith(list: unknown[], id: string) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@custom_plans', JSON.stringify(list));
  mockParams.current = {id};
  render(
    <TogetherProvider>
      <CustomPlansProvider>
        <ReadingPlanProgressProvider>
          <PlanScreen />
        </ReadingPlanProgressProvider>
      </CustomPlansProvider>
    </TogetherProvider>,
  );
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
  });
}

describe('R9-754 — a custom plan list the plan screen cannot show', () => {
  it('a null entry: the good plan opens', async () => {
    await openPlanWith([null, GOOD], GOOD.id);
    expect(screen.getAllByText('Romanos corto').length).toBeGreaterThan(0);
  });

  it('a plan without description: the screen says not found', async () => {
    await openPlanWith([NO_DESCRIPTION, GOOD], OTHER.id);
    expect(screen.getByText(mockEs.bible.bookNotFound)).toBeTruthy();
  });

  it('CONTROL: a good plan opens', async () => {
    await openPlanWith([OTHER, GOOD], OTHER.id);
    expect(screen.getAllByText('Salmos breves').length).toBeGreaterThan(0);
    expect(screen.queryByText(mockEs.bible.bookNotFound)).toBeNull();
  });
});
