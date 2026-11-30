/**
 * R9-698 — a write of the custom-plan list that REJECTS (disk full) used to be
 * swallowed by the provider's `persist`: the builder then dropped the old
 * plan's progress and said «¡Plan actualizado!», Together said «importado»
 * and the plan screen «Plan eliminado», with nothing on disk. Now the write
 * rejects to its caller, and every caller says so: no «saved» toast, no
 * progress dropped after the failed write, no navigation as if it landed, no
 * unhandled rejection, and the list in memory stays the list on disk.
 *
 * The real plan screen, builder and Together screen over `renderRouter`, the
 * real custom-plans and plan-progress providers over the AsyncStorage mock of
 * jest.setup; only `setItem` of the plan list rejects.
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

const DAYS = [[[1, 1]], [[1, 2]], [[1, 3]]] as [number, number][][];
const A = customPlanFromBundle(makeCustomPlanBundle('Génesis corto', DAYS))!;
const B = customPlanFromBundle(
  makeCustomPlanBundle('Génesis renombrado', DAYS),
)!;
const OTHER_BUNDLE = makeCustomPlanBundle('Salmos breves', [
  [[19, 1]],
  [[19, 2]],
]);
const OTHER = customPlanFromBundle(OTHER_BUNDLE)!;
const STARTED = '2026-09-01T12:00:00.000Z';

type Entry = {completedDays: number[]; startedAt: string};
async function storedProgress(): Promise<Record<string, Entry>> {
  return JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY)) ?? '{}');
}
async function storedPlanIds(): Promise<string[]> {
  return JSON.parse((await AsyncStorage.getItem(PLANS_KEY)) ?? '[]').map(
    (p: {id: string}) => p.id,
  );
}

const unhandled: unknown[] = [];
const onUnhandled = (r: unknown) => unhandled.push(r);
beforeAll(() => process.on('unhandledRejection', onUnhandled));
afterAll(() => process.off('unhandledRejection', onUnhandled));

let realSetItem: (key: string, value: string) => Promise<void>;
beforeEach(async () => {
  ctxRef = null;
  unhandled.length = 0;
  jest.clearAllMocks();
  realSetItem = (AsyncStorage.setItem as jest.Mock).getMockImplementation()!;
  await AsyncStorage.clear();
  await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([A]));
  await AsyncStorage.setItem(
    PROGRESS_KEY,
    JSON.stringify({[A.id]: {completedDays: [1, 2, 3], startedAt: STARTED}}),
  );
});
afterEach(() => {
  (AsyncStorage.setItem as jest.Mock).mockImplementation(realSetItem);
});

async function launch() {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await screen.findByText('HOME');
  await waitFor(() => expect(ctxRef?.loaded).toBe(true));
  expect(ctxRef!.customPlans.map(p => p.id)).toEqual([A.id]);
  return r;
}

/** From here on, writing the plan list rejects (disk full). */
function listWritesReject() {
  (AsyncStorage.setItem as jest.Mock).mockImplementation(
    (key: string, value: string) =>
      key === PLANS_KEY
        ? Promise.reject(new Error('disk full'))
        : realSetItem(key, value),
  );
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

/** Nothing on disk or in memory changed, and nobody said «saved». */
async function expectListUntouched() {
  expect(await storedPlanIds()).toEqual([A.id]);
  expect(ctxRef!.customPlans.map(p => p.id)).toEqual([A.id]);
  expect(mockToast.success).not.toHaveBeenCalled();
  expect(unhandled).toEqual([]);
}

describe('R9-698 — la escritura de la lista que falla no se da por hecha', () => {
  test('el constructor, al editar: no dice «actualizado», no borra los días del plan viejo y no sale', async () => {
    const r = await launch();
    act(() => router.push(`/plan/${A.id}` as never));
    await screen.findAllByText('Génesis corto');
    const edit = await screen.findAllByLabelText(es.planBuilder.editTitle);
    await act(async () => {
      fireEvent.press(edit[0]);
    });
    fireEvent.changeText(
      await screen.findByDisplayValue('Génesis corto'),
      'Génesis renombrado',
    );
    listWritesReject();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(es.planBuilder.save));
    });
    await settle();
    await expectListUntouched();
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(es.planBuilder.saveError),
    );
    expect((await storedProgress())[A.id]?.completedDays).toEqual([1, 2, 3]);
    expect(r.getPathname()).toBe('/features/plan-builder');
    expect(B.id).not.toBe(A.id);
  });

  test('el constructor, al crear: no dice «creado», no siembra el inicio y no sale', async () => {
    const r = await launch();
    act(() => router.push('/features/plan-builder' as never));
    await screen.findByText(es.planBuilder.title);
    fireEvent.changeText(
      screen.getByPlaceholderText(es.planBuilder.namePlaceholder),
      'Génesis entero',
    );
    await act(async () => {
      fireEvent.press(screen.getAllByLabelText(es.planBuilder.addPassage)[0]);
    });
    await act(async () => {
      fireEvent.press(screen.getByText('Génesis'));
    });
    const confirm = screen.getAllByLabelText(es.planBuilder.addThisPassage);
    await act(async () => {
      fireEvent.press(confirm[confirm.length - 1]);
    });
    listWritesReject();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(es.planBuilder.create));
    });
    await settle();
    await expectListUntouched();
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(es.planBuilder.saveError),
    );
    // No start seeded for a plan that is not in the list.
    expect(Object.keys(await storedProgress())).toEqual([A.id]);
    expect(r.getPathname()).toBe('/features/plan-builder');
  });

  test('Juntos, al importar: no dice «importado», no siembra el inicio y no sale', async () => {
    const r = await launch();
    act(() =>
      router.push(
        `/features/together?d=${encodeBundleParam(OTHER_BUNDLE)}` as never,
      ),
    );
    const btn = await screen.findByLabelText(es.together.importPlan);
    listWritesReject();
    await act(async () => {
      fireEvent.press(btn);
    });
    await settle();
    await expectListUntouched();
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.together.planListSaveError,
      ),
    );
    expect((await storedProgress())[OTHER.id]).toBeUndefined();
    expect(r.getPathname()).toBe('/features/together');
  });

  test('la pantalla del plan, al eliminar: no dice «eliminado» y se queda en el plan', async () => {
    const r = await launch();
    act(() => router.push(`/plan/${A.id}` as never));
    await screen.findAllByText('Génesis corto');
    await act(async () => {
      fireEvent.press(screen.getAllByLabelText(es.together.deletePlan)[0]);
    });
    listWritesReject();
    const buttons = screen.getAllByLabelText(es.together.deletePlan);
    await act(async () => {
      fireEvent.press(buttons[buttons.length - 1]);
    });
    await settle();
    await expectListUntouched();
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.together.planListSaveError,
      ),
    );
    expect(r.getPathname()).toBe(`/plan/${A.id}`);
  });

  test('control: sin fallo, Juntos dice «importado» y abre el plan', async () => {
    const r = await launch();
    act(() =>
      router.push(
        `/features/together?d=${encodeBundleParam(OTHER_BUNDLE)}` as never,
      ),
    );
    const btn = await screen.findByLabelText(es.together.importPlan);
    await act(async () => {
      fireEvent.press(btn);
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${OTHER.id}`));
    expect(mockToast.success).toHaveBeenCalledWith(es.together.importedToast);
    expect(await storedPlanIds()).toEqual([OTHER.id, A.id]);
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});
