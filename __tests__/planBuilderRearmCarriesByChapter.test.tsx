/**
 * R9-653 — changing the pace or the passages of a custom plan rebuilds it,
 * and `migratePlanProgress` carried `completedDays` by DAY NUMBER: «Juan en
 * 10 días» with days 1-5 done (John 1-10) rebuilt over 3 days kept days 1-3
 * — now John 1-21 — so eleven chapters never marked showed as read.
 *
 * Decided (default, Victor can change it): the progress travels by chapter.
 * A new day is done only if every one of its chapters sat in a completed old
 * day; what does not fill a whole new day is unmarked, and the builder says
 * how many BEFORE saving (a ConfirmDialog). A rebuild that drops nothing
 * saves straight away.
 *
 * The real builder screen in edit mode with the real custom-plans and
 * plan-progress providers over the AsyncStorage mock of jest.setup.
 */
import {render, screen, act, fireEvent} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockEs = require('../src/i18n/translations').translations.es;

const mockParams: {editId?: string} = {};
const mockRouter = {
  replace: jest.fn(),
  back: jest.fn(),
  push: jest.fn(),
  dismissTo: jest.fn(),
};
jest.mock('expo-router', () => ({
  // R9-715 — ThemedStatusBar's focus hook; the bar is not under test here.
  useFocusEffect: () => undefined,
  Stack: {Screen: () => null},
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
const mockInsets = {top: 0, bottom: 0, left: 0, right: 0};
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockInsets,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {isDark: false, colors: mockColors};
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

import PlanBuilderScreen from '../app/features/plan-builder/index';
import {CustomPlansProvider} from '@context/CustomPlansContext';
import {ReadingPlanProgressProvider} from '@context/ReadingPlanProgressContext';
import {buildCustomPlan} from '@/lib/reading/customPlanBuild';
import {customPlanFromBundle} from '@/lib/reading/customPlans';
import type {ReadingPlan} from '@/constants/reading-plans';

const tb = mockEs.planBuilder;
const PROGRESS_KEY = '@reading_plan_progress';
const PLANS_KEY = '@custom_plans';
const START = '2026-10-01T12:00:00.000Z';

function Tree() {
  return (
    <CustomPlansProvider>
      <ReadingPlanProgressProvider>
        <PlanBuilderScreen />
      </ReadingPlanProgressProvider>
    </CustomPlansProvider>
  );
}

async function flush() {
  await act(async () => {
    await new Promise(r => setTimeout(r, 0));
    await new Promise(r => setTimeout(r, 0));
  });
}

/** The chapters the given days of a plan cover («Juan 3»…). */
const chaptersOf = (plan: ReadingPlan, days: number[]) =>
  plan.days
    .filter(d => days.includes(d.day))
    .flatMap(d => d.readings.map(r => `${r.book} ${r.chapter}`));

async function seed(plan: ReadingPlan, completedDays: number[]) {
  await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([plan]));
  await AsyncStorage.setItem(
    PROGRESS_KEY,
    JSON.stringify({[plan.id]: {completedDays, startedAt: START}}),
  );
  mockParams.editId = plan.id;
}

async function openAndSetPace(from: string, label: string, value: string) {
  render(<Tree />);
  await flush();
  await screen.findByDisplayValue(from);
  if (label === tb.paceTotalDays) {
    await act(async () => {
      fireEvent.press(screen.getByText(tb.paceTotalDays));
    });
  }
  const field = screen.getByLabelText(label);
  fireEvent.changeText(field, value);
  await act(async () => {
    fireEvent(field, 'blur');
  });
  await act(async () => {
    fireEvent.press(screen.getByLabelText(tb.save));
  });
  await flush();
}

async function saved(): Promise<{plan: ReadingPlan; done: number[]}> {
  const plans: ReadingPlan[] = JSON.parse(
    (await AsyncStorage.getItem(PLANS_KEY)) ?? '[]',
  );
  expect(plans).toHaveLength(1);
  const progress = JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY))!);
  return {plan: plans[0], done: progress[plans[0].id]?.completedDays ?? []};
}

beforeEach(async () => {
  await AsyncStorage.clear();
  delete mockParams.editId;
  jest.clearAllMocks();
});

const JUAN_10 = () =>
  customPlanFromBundle(
    buildCustomPlan(
      'Juan en 10 días',
      [{bookId: 43, fromChapter: 1, toChapter: 21}],
      {mode: 'totalDays', days: 10},
    ),
  )!;

describe('R9-653 — rearmar un plan con progreso lo lleva por capítulo', () => {
  test('10 → 3 días: avisa cuántos capítulos se desmarcan y no marca ninguno sin leer', async () => {
    const plan = JUAN_10();
    await seed(plan, [1, 2, 3, 4, 5]);
    const marked = chaptersOf(plan, [1, 2, 3, 4, 5]);
    await openAndSetPace('Juan en 10 días', tb.paceTotalDays, '3');

    // Before saving: the confirm, and nothing written yet.
    // Days 1-5 are John 1-10; over 3 days, day 1 is John 1-7 (all marked)
    // and day 2 John 8-14 (only 8-10 marked): John 8-10 get unmarked.
    const dropped = 3;
    expect(marked).toHaveLength(10);
    expect(
      screen.getByText(tb.rearmDropMessage.replace('{{n}}', String(dropped))),
    ).toBeTruthy();
    expect((await saved()).plan.id).toBe(plan.id);

    await act(async () => {
      fireEvent.press(screen.getByLabelText(tb.rearmConfirm));
    });
    await flush();
    const after = await saved();
    expect(after.plan.days).toHaveLength(3);
    expect(after.done).toEqual([1]);
    // Every chapter the new plan shows as read was marked before.
    for (const ch of chaptersOf(after.plan, after.done)) {
      expect(marked).toContain(ch);
    }
    expect(mockRouter.dismissTo).toHaveBeenCalledWith(`/plan/${after.plan.id}`);
  });

  test('«Cancelar» no guarda nada: el plan y su progreso quedan como estaban', async () => {
    const plan = JUAN_10();
    await seed(plan, [1, 2, 3, 4, 5]);
    await openAndSetPace('Juan en 10 días', tb.paceTotalDays, '3');
    await act(async () => {
      fireEvent.press(screen.getByLabelText(mockEs.cancel));
    });
    await flush();
    const after = await saved();
    expect(after.plan.id).toBe(plan.id);
    expect(after.done).toEqual([1, 2, 3, 4, 5]);
    expect(mockRouter.dismissTo).not.toHaveBeenCalled();
  });

  test('un reparto más fino no pierde nada: guarda sin preguntar, con los mismos capítulos marcados', async () => {
    const plan = customPlanFromBundle(
      buildCustomPlan(
        'Juan a 2',
        [{bookId: 43, fromChapter: 1, toChapter: 21}],
        {mode: 'perDay', chaptersPerDay: 2},
      ),
    )!;
    await seed(plan, [1, 2, 3, 4, 5]);
    const marked = chaptersOf(plan, [1, 2, 3, 4, 5]);
    await openAndSetPace('Juan a 2', tb.pacePerDay, '1');
    expect(screen.queryByText(tb.rearmTitle)).toBeNull();
    const after = await saved();
    expect(after.plan.days).toHaveLength(21);
    expect(chaptersOf(after.plan, after.done)).toEqual(marked);
  });
});
