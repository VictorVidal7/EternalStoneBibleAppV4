/**
 * R9-146 (revisor P, S193: 6-3 and 6-4) — «not in the list» proves nothing
 * until the list has been read. A plan that arrives while the stored list is
 * unknown keeps the progress it has: the tombstone (a plan new on this device
 * starts at day 1) only holds once `loaded` is true.
 *
 * - 6-4: a REJECTED read of the list leaves `loaded` false (the provider sets
 *   it only after a read that answered), so the tombstone never fires on it.
 * - 6-3: the BUILDER's guard (`customPlansLoaded &&`), opened cold, before the
 *   list read answers.
 *
 * R9-697 (S195) — and the save itself never writes over the list it has not
 * read: it waits for the read (6-3: «Crear» lands once the list answers, with
 * the other plan still there), and with a read that keeps failing it is
 * refused, with a toast (6-4: the import stays on screen, nothing lost).
 *
 * The real Together screen and the real builder over `renderRouter`, the real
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
import {logger} from '@lib/utils/logger';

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

// Génesis 1, 2, 3 — one chapter a day: the builder's «por día» at 1 makes
// exactly these days, so the plan made again gets the SAME id.
const BUNDLE = makeCustomPlanBundle('Génesis corto', [
  [[1, 1]],
  [[1, 2]],
  [[1, 3]],
]);
const PLAN = customPlanFromBundle(BUNDLE)!;
// Another plan of the user's, already in the list: no save may drop it.
const OTHER_BUNDLE = makeCustomPlanBundle('Salmos breves', [
  [[19, 1]],
  [[19, 2]],
]);
const OTHER = customPlanFromBundle(OTHER_BUNDLE)!;
const STARTED = '2026-09-01T12:00:00.000Z';

async function storedDays(id: string): Promise<number[] | undefined> {
  const map = JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY)) ?? '{}');
  return map[id]?.completedDays;
}

/** The list on disk, past the delayed or failing read the provider sees. */
async function storedPlanIds(): Promise<string[]> {
  return JSON.parse((await realGetItem(PLANS_KEY)) ?? '[]').map(
    (p: {id: string}) => p.id,
  );
}

async function seedPlanWithTwoDays() {
  await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([PLAN, OTHER]));
  await AsyncStorage.setItem(
    PROGRESS_KEY,
    JSON.stringify({[PLAN.id]: {completedDays: [1, 2], startedAt: STARTED}}),
  );
}

let realGetItem: (key: string) => Promise<string | null>;
beforeEach(async () => {
  ctxRef = null;
  jest.clearAllMocks();
  realGetItem = (AsyncStorage.getItem as jest.Mock).getMockImplementation()!;
  await AsyncStorage.clear();
});
afterEach(() => {
  (AsyncStorage.getItem as jest.Mock).mockImplementation(realGetItem);
});

describe('R9-146 — una lectura de la lista que falla no cuenta como lista leída (6-4)', () => {
  test('la lectura rechazada deja `loaded` en falso, y un plan que llega por Juntos conserva sus días (y la lista, R9-697)', async () => {
    await seedPlanWithTwoDays();
    const warn = jest.spyOn(logger, 'warn');
    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (key: string) => {
        if (key === PLANS_KEY) throw new Error('storage unavailable');
        return realGetItem(key);
      },
    );
    const r = renderRouter(routes(), {
      initialUrl: `/features/together?d=${encodeBundleParam(BUNDLE)}`,
    });
    const btn = await screen.findByLabelText(es.together.importPlan);
    // The rejection has been handled (not just «not answered yet»).
    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        'Could not load custom plans',
        expect.anything(),
      ),
    );
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    });
    expect(ctxRef!.loaded).toBe(false);
    expect(ctxRef!.customPlans).toEqual([]);

    await act(async () => {
      fireEvent.press(btn);
    });
    // R9-697 — the list could not be read (twice): the import is refused,
    // with a toast, rather than written over a list nobody has seen.
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.together.planListSaveError,
      ),
    );
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(r.getPathname()).toBe('/features/together');
    expect(await storedPlanIds()).toEqual([PLAN.id, OTHER.id]);
    expect(await storedDays(PLAN.id)).toEqual([1, 2]);
    warn.mockRestore();
  });

  test('control: con la lista leída, un plan que no está llega sin la huella', async () => {
    // The plan is not in the list, its progress is: the tombstone holds.
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: {completedDays: [1, 2], startedAt: STARTED}}),
    );
    const r = renderRouter(routes(), {initialUrl: '/'});
    await screen.findByText('HOME');
    await waitFor(() => expect(ctxRef?.loaded).toBe(true));
    act(() =>
      router.push(`/features/together?d=${encodeBundleParam(BUNDLE)}` as never),
    );
    const btn = await screen.findByLabelText(es.together.importPlan);
    await act(async () => {
      fireEvent.press(btn);
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    expect(await storedDays(PLAN.id)).toEqual([]);
  });
});

/** In the open builder: «Génesis corto», Génesis 1-3, one chapter a day. */
async function buildSamePlan() {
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
}

describe('R9-146 — el constructor abierto en frío, con la lista sin leer (6-3)', () => {
  test('crear un plan que ya está, antes de que la lista responda, conserva sus días (y el otro plan, R9-697)', async () => {
    await seedPlanWithTwoDays();
    // The plan list's read has not answered when «Crear» is tapped.
    let release: () => void = () => {};
    const gate = new Promise<void>(res => (release = res));
    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (key: string) => {
        if (key === PLANS_KEY) await gate;
        return realGetItem(key);
      },
    );
    try {
      const r = renderRouter(routes(), {
        initialUrl: '/features/plan-builder',
      });
      await buildSamePlan();
      expect(ctxRef!.loaded).toBe(false);
      await act(async () => {
        fireEvent.press(screen.getByLabelText(es.planBuilder.create));
      });
      // R9-697 — the save waits for the list: nothing written over it yet.
      expect(await storedPlanIds()).toEqual([PLAN.id, OTHER.id]);
      expect(r.getPathname()).toBe('/features/plan-builder');
      release();
      await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    } finally {
      release();
    }
    expect(await storedDays(PLAN.id)).toEqual([1, 2]);
    expect(await storedPlanIds()).toEqual([PLAN.id, OTHER.id]);
  });

  test('control: con la lista leída, la huella de un plan que no está no vuelve', async () => {
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({[PLAN.id]: {completedDays: [1, 2], startedAt: STARTED}}),
    );
    const r = renderRouter(routes(), {initialUrl: '/'});
    await screen.findByText('HOME');
    await waitFor(() => expect(ctxRef?.loaded).toBe(true));
    act(() => router.push('/features/plan-builder' as never));
    await buildSamePlan();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(es.planBuilder.create));
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    expect(await storedDays(PLAN.id)).toEqual([]);
  });
});

// Revisor E (S195) — a list that answers but cannot be read is set aside by
// the first save (`@custom_plans_unreadable`) and the new list is written.
// R9-146 still holds: the plans in the rescue are «not in the list» without
// being deleted, so neither that save nor a later one — after a relaunch —
// may clear their days: they stay on disk, recoverable with the rescue.
describe('R9-146 — una lista ilegible apartada no borra los días de sus planes', () => {
  test('importar con la lista ilegible conserva los días; al relanzar, el otro plan apartado también', async () => {
    const broken = JSON.stringify([PLAN, OTHER]).slice(0, -3);
    await AsyncStorage.setItem(PLANS_KEY, broken);
    await AsyncStorage.setItem(
      PROGRESS_KEY,
      JSON.stringify({
        [PLAN.id]: {completedDays: [1, 2], startedAt: STARTED},
        [OTHER.id]: {completedDays: [1], startedAt: STARTED},
      }),
    );
    const first = renderRouter(routes(), {
      initialUrl: `/features/together?d=${encodeBundleParam(BUNDLE)}`,
    });
    const btn = await screen.findByLabelText(es.together.importPlan);
    expect(ctxRef!.loaded).toBe(false);
    await act(async () => {
      fireEvent.press(btn);
    });
    await waitFor(() => expect(first.getPathname()).toBe(`/plan/${PLAN.id}`));
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem('@custom_plans_unreadable')).toBe(broken);
    expect(await storedPlanIds()).toEqual([PLAN.id]);
    expect(await storedDays(PLAN.id)).toEqual([1, 2]);
    expect(await storedDays(OTHER.id)).toEqual([1]);
    first.unmount();

    // Relaunch: the list reads fine ([PLAN]); OTHER is only in the rescue.
    const again = renderRouter(routes(), {
      initialUrl: `/features/together?d=${encodeBundleParam(OTHER_BUNDLE)}`,
    });
    const btn2 = await screen.findByLabelText(es.together.importPlan);
    await waitFor(() =>
      expect(ctxRef!.customPlans.map(p => p.id)).toEqual([PLAN.id]),
    );
    expect(ctxRef!.loaded).toBe(false);
    await act(async () => {
      fireEvent.press(btn2);
    });
    await waitFor(() => expect(again.getPathname()).toBe(`/plan/${OTHER.id}`));
    expect(await storedPlanIds()).toEqual([OTHER.id, PLAN.id]);
    expect(await storedDays(OTHER.id)).toEqual([1]);
    expect(await storedDays(PLAN.id)).toEqual([1, 2]);
  });
});
