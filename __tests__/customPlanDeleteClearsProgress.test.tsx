/**
 * R9-146 (decided in session 192) — deleting a custom plan deletes its
 * progress. Before, the progress stayed keyed by the plan's id (the hash of
 * its name and days), so creating or importing the same plan again brought
 * it back already finished: `{"completedDays":[1,2],"completedAt":true}`.
 *
 * «With its tombstone»: the deletion holds on every path the progress could
 * come back by — the delete itself (progress first, so a process that dies
 * between the two writes never leaves it orphaned), an orphan already on the
 * disk (an older app, a restored file, a delete that died halfway) when the
 * same plan arrives again by Juntos or by the builder, and an edit landing on
 * the id of a deleted plan (`migratePlanProgress`).
 *
 * The real plan screen, the real Together screen and the real builder over
 * `renderRouter` with the shape of the app's layouts, the real Together,
 * custom-plans and plan-progress providers over the AsyncStorage mock of
 * jest.setup.
 */
import {Text} from 'react-native';
import {Stack, Tabs, router} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {translations} from '@/i18n/translations';
import {encodeBundleParam, makeCustomPlanBundle} from '@lib/together';
import {customPlanFromBundle} from '@lib/reading/customPlans';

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
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(async () => ''),
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
    selection: jest.fn(),
  },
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
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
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
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {
  success: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
  show: jest.fn(),
  warning: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockAudio = {loadChapter: jest.fn(), play: jest.fn()};
jest.mock('@/features/audio', () => ({
  useAudioPlayer: () => mockAudio,
  toAudioVerses: () => [],
}));
jest.mock('@components/together/ShareTogetherModal', () => ({
  ShareTogetherModal: () => null,
}));
jest.mock('@components/together/ShareCustomPlanModal', () => ({
  ShareCustomPlanModal: () => null,
}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));

const {TogetherProvider} = require('@context/TogetherContext');
const {
  CustomPlansProvider,
  useCustomPlans,
} = require('@context/CustomPlansContext');
const {
  ReadingPlanProgressProvider,
} = require('@context/ReadingPlanProgressContext');
const PlanScreen = require('../app/(tabs)/plan/[id]').default;
const TogetherScreen = require('../app/features/together/index').default;
const BuilderScreen = require('../app/features/plan-builder/index').default;

const es = translations.es;
const PROGRESS_KEY = '@reading_plan_progress';
const PLANS_KEY = '@custom_plans';
const S = (name: string) => () => <Text>{name}</Text>;
let ctxRef: {customPlans: {id: string}[]; loaded: boolean} | null = null;
function Spy() {
  ctxRef = useCustomPlans();
  return null;
}
function routes() {
  return {
    _layout: () => (
      <ReadingPlanProgressProvider>
        <CustomPlansProvider>
          <TogetherProvider>
            <Spy />
            <Stack screenOptions={{headerShown: false}}>
              <Stack.Screen name="(tabs)" />
            </Stack>
          </TogetherProvider>
        </CustomPlansProvider>
      </ReadingPlanProgressProvider>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="plan/[id]" options={{href: null}} />
      </Tabs>
    ),
    '(tabs)/index': S('HOME'),
    '(tabs)/plan/[id]': PlanScreen,
    'features/together/index': TogetherScreen,
    'features/plan-builder/index': BuilderScreen,
  };
}

// Génesis 1, 2, 3 — one chapter a day. The builder's «por día» at 1 makes
// exactly these days, so a re-created plan gets the SAME id.
const BUNDLE = makeCustomPlanBundle('Génesis corto', [
  [[1, 1]],
  [[1, 2]],
  [[1, 3]],
]);
const PLAN = customPlanFromBundle(BUNDLE)!;
// Same name, other days: another id, its own progress.
const TWIN = customPlanFromBundle(
  makeCustomPlanBundle('Génesis corto', [[[1, 4]], [[1, 5]]]),
)!;
const FINISHED = {
  completedDays: [1, 2, 3],
  startedAt: '2026-09-01T12:00:00.000Z',
  completedAt: '2026-09-03T12:00:00.000Z',
};

async function storedProgress(): Promise<Record<string, unknown>> {
  return JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY)) ?? '{}');
}
async function storedPlanIds(): Promise<string[]> {
  return JSON.parse((await AsyncStorage.getItem(PLANS_KEY)) ?? '[]').map(
    (p: {id: string}) => p.id,
  );
}

async function boot(plansOnDisk: number) {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await screen.findByText('HOME');
  await waitFor(() => expect(ctxRef?.loaded).toBe(true));
  expect(ctxRef!.customPlans).toHaveLength(plansOnDisk);
  return r;
}

async function deleteFromPlanScreen(
  r: ReturnType<typeof renderRouter>,
  {waitForBack = true} = {},
) {
  act(() => router.push(`/plan/${PLAN.id}` as never));
  await screen.findAllByText('Génesis corto');
  await act(async () => {
    fireEvent.press(screen.getAllByLabelText(es.together.deletePlan)[0]);
  });
  expect(screen.getByText(es.together.deletePlanConfirm)).toBeTruthy();
  const buttons = screen.getAllByLabelText(es.together.deletePlan);
  await act(async () => {
    fireEvent.press(buttons[buttons.length - 1]);
  });
  if (waitForBack) await waitFor(() => expect(r.getPathname()).toBe('/'));
}

async function importFromTogether(r: ReturnType<typeof renderRouter>) {
  act(() =>
    router.push(`/features/together?d=${encodeBundleParam(BUNDLE)}` as never),
  );
  const btn = await screen.findByLabelText(es.together.importPlan);
  await act(async () => {
    fireEvent.press(btn);
  });
  await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
}

beforeEach(async () => {
  ctxRef = null;
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('R9-146 — borrar un plan propio borra su progreso', () => {
  test('borrar y volver a importarlo desde Juntos: empieza desde el día 1, sin «terminado»', async () => {
    await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN]));
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: FINISHED}),
    );
    const r = await boot(1);
    await deleteFromPlanScreen(r);
    expect(await storedPlanIds()).toEqual([]);
    expect((await storedProgress())[PLAN.id]).toBeUndefined();

    await importFromTogether(r);
    const entry = (await storedProgress())[PLAN.id] as typeof FINISHED;
    expect(entry.completedDays).toEqual([]);
    expect(entry.completedAt).toBeUndefined();
    await screen.findByText(`0/3 ${es.readingPlan.daysCompleted} · 0%`);
  });

  test('una huella que quedó en el disco (app vieja, respaldo, borrado cortado) no vuelve al importar', async () => {
    // The plan is not in the list, its progress is.
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: FINISHED}),
    );
    const r = await boot(0);
    await importFromTogether(r);
    const entry = (await storedProgress())[PLAN.id] as typeof FINISHED;
    expect(entry.completedDays).toEqual([]);
    expect(entry.completedAt).toBeUndefined();
  });

  test('la huella tampoco vuelve al crear el mismo plan en el constructor', async () => {
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: FINISHED}),
    );
    const r = await boot(0);
    act(() => router.push('/features/plan-builder' as never));
    await screen.findByText(es.planBuilder.title);
    fireEvent.changeText(
      screen.getByPlaceholderText(es.planBuilder.namePlaceholder),
      'Génesis corto',
    );
    await act(async () => {
      fireEvent.press(screen.getAllByLabelText(es.planBuilder.addPassage)[0]);
    });
    await act(async () => {
      fireEvent.press(screen.getByText('Génesis'));
    });
    const to = screen.getByLabelText(es.planBuilder.toChapter);
    fireEvent.changeText(to, '3');
    await act(async () => {
      fireEvent(to, 'blur');
    });
    const confirm = screen.getAllByLabelText(es.planBuilder.addThisPassage);
    await act(async () => {
      fireEvent.press(confirm[confirm.length - 1]);
    });
    const perDay = screen.getByDisplayValue('3');
    fireEvent.changeText(perDay, '1');
    await act(async () => {
      fireEvent(perDay, 'blur');
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText(es.planBuilder.create));
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    const entry = (await storedProgress())[PLAN.id] as typeof FINISHED;
    expect(entry.completedDays).toEqual([]);
    expect(entry.completedAt).toBeUndefined();
  });

  test('el proceso que muere entre las dos escrituras: el plan queda en 0, nunca su progreso huérfano', async () => {
    await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN]));
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: FINISHED}),
    );
    const r = await boot(1);
    // The process dies on the plan list's write: it never lands, and nothing
    // after it runs (a rejected write would be caught and run on).
    const setItem = AsyncStorage.setItem as jest.Mock;
    const realSetItem = setItem.getMockImplementation()!;
    setItem.mockImplementation((key: string, value: string) =>
      key === PLANS_KEY ? new Promise(() => {}) : realSetItem(key, value),
    );
    try {
      await deleteFromPlanScreen(r, {waitForBack: false});
      await act(async () => {
        for (let i = 0; i < 20; i++) await Promise.resolve();
      });
    } finally {
      setItem.mockImplementation(realSetItem);
    }
    // What the next launch reads: the plan, at 0 — never its progress alone.
    expect(await storedPlanIds()).toEqual([PLAN.id]);
    expect((await storedProgress())[PLAN.id]).toBeUndefined();
  });

  test('control: el otro plan con el mismo nombre conserva su progreso', async () => {
    await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN, TWIN]));
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        [PLAN.id]: FINISHED,
        [TWIN.id]: {completedDays: [1], startedAt: '2026-10-01T12:00:00.000Z'},
      }),
    );
    expect(TWIN.id).not.toBe(PLAN.id);
    const r = await boot(2);
    await deleteFromPlanScreen(r);
    const progress = await storedProgress();
    expect(progress[PLAN.id]).toBeUndefined();
    expect((progress[TWIN.id] as typeof FINISHED).completedDays).toEqual([1]);
    expect(await storedPlanIds()).toEqual([TWIN.id]);
  });

  test('control: importar otra vez un plan que sigue aquí conserva sus días (R9-513)', async () => {
    await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN]));
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        [PLAN.id]: {completedDays: [1, 2], startedAt: FINISHED.startedAt},
      }),
    );
    const r = await boot(1);
    await importFromTogether(r);
    const entry = (await storedProgress())[PLAN.id] as typeof FINISHED;
    expect(entry.completedDays).toEqual([1, 2]);
  });

  test('control: con la lista aún sin leer (un enlace en frío), un plan que ya está conserva sus días', async () => {
    await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN]));
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        [PLAN.id]: {completedDays: [1, 2], startedAt: FINISHED.startedAt},
      }),
    );
    // The plan list's read has not answered yet when «Importar» is tapped.
    const getItem = AsyncStorage.getItem as jest.Mock;
    const realGetItem = getItem.getMockImplementation()!;
    let release: () => void = () => {};
    const gate = new Promise<void>(res => (release = res));
    getItem.mockImplementation(async (key: string) => {
      if (key === PLANS_KEY) await gate;
      return realGetItem(key);
    });
    try {
      const r = renderRouter(routes(), {
        initialUrl: `/features/together?d=${encodeBundleParam(BUNDLE)}`,
      });
      const btn = await screen.findByLabelText(es.together.importPlan);
      expect(ctxRef!.loaded).toBe(false);
      await act(async () => {
        fireEvent.press(btn);
      });
      // R9-697 (S195) — the save waits for the list before writing it: the
      // import lands once the read answers.
      release();
      await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    } finally {
      getItem.mockImplementation(realGetItem);
      release();
    }
    const entry = (await storedProgress())[PLAN.id] as typeof FINISHED;
    expect(entry.completedDays).toEqual([1, 2]);
  });
});
