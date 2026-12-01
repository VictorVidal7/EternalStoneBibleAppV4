/**
 * R9-742 — one level down from the `null` map: a stored membership whose
 * `startDate` is not text. The plan screen hands it to the invite sheet,
 * which seeds it on opening and splits it on every render: «Invitar» on the
 * curated plan threw `iso.split is not a function`.
 * `TogetherProvider` now drops an entry a screen cannot show.
 *
 * Lo REAL: the plan screen, ShareTogetherModal and the Together, custom
 * plans and plan progress providers, over the AsyncStorage mock. Lo
 * sustituido: router, theme, language, toast, icons, gradient, audio, DB.
 */
import {render, screen, act, fireEvent} from '@testing-library/react-native';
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
import {READING_PLANS} from '@/constants/reading-plans';

const tt = mockEs.together;
const PLAN = READING_PLANS[0];

async function openPlanWith(membership: unknown) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(
    '@together_groups',
    JSON.stringify({[PLAN.id]: membership}),
  );
  mockParams.current = {id: PLAN.id};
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

describe('R9-742 — a membership the plan screen cannot show', () => {
  it('a numeric start date: the plan and its invite sheet open, without the group', async () => {
    await openPlanWith({name: 'Familia', startDate: 20260622});
    await act(async () => {
      fireEvent.press(screen.getByLabelText(tt.shareTitle));
    });
    expect(screen.getByLabelText(tt.share)).toBeTruthy();
    expect(screen.queryByLabelText(tt.leaveGroup)).toBeNull();
  });

  it('CONTROL: a valid membership shows its group', async () => {
    await openPlanWith({name: 'Familia', startDate: '2026-06-22'});
    expect(screen.getByLabelText(tt.leaveGroup)).toBeTruthy();
    expect(
      screen.getByText(tt.readingWith.replace('{{group}}', 'Familia')),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(tt.shareTitle));
    });
    expect(screen.getByLabelText(tt.share)).toBeTruthy();
  });
});
