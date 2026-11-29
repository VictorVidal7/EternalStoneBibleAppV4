/**
 * R9-146 (revisor P, S193: 6-1) — an EDIT that dies between its writes must
 * not lose progress the reader never deleted. The edit rebuilds the plan
 * under a new id: the progress moved to the new id first, then the list. When
 * the process died after the first write, the next launch found the OLD plan
 * in the list at 0/3 with its days stranded on the new id — and since R9-146
 * the new id's progress is a «plan not in the list», discarded when the edit
 * is saved again (`[1,2,3]` came back as `[1]` after re-ticking day 1).
 *
 * Now the edit COPIES the progress (the old entry stays), writes the list,
 * then drops the old entry. A death after the copy leaves the old plan with
 * its days; a death after the list leaves the new plan with its days and an
 * orphan the R9-146 arrival guards already discard.
 *
 * The real plan screen, builder and Together screen over `renderRouter`, the
 * real custom-plans and plan-progress providers over the AsyncStorage mock of
 * jest.setup. «The process dies» = a write that never returns (nothing after
 * it runs), then a fresh mount that reads the disk.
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
// The same days under another name: what a rename in the builder saves.
const B_BUNDLE = makeCustomPlanBundle('Génesis renombrado', DAYS);
const B = customPlanFromBundle(B_BUNDLE)!;
const STARTED = '2026-09-01T12:00:00.000Z';
const shows = (done: number) =>
  `${done}/3 ${es.readingPlan.daysCompleted} · ${Math.round((done / 3) * 100)}%`;

type Entry = {completedDays: number[]; startedAt: string};
async function storedProgress(): Promise<Record<string, Entry>> {
  return JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY)) ?? '{}');
}
async function storedPlanIds(): Promise<string[]> {
  return JSON.parse((await AsyncStorage.getItem(PLANS_KEY)) ?? '[]').map(
    (p: {id: string}) => p.id,
  );
}

async function launch(plansOnDisk: number) {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await screen.findByText('HOME');
  await waitFor(() => expect(ctxRef?.loaded).toBe(true));
  expect(ctxRef!.customPlans).toHaveLength(plansOnDisk);
  return r;
}

/** From the plan screen of A: «Editar», rename to B's name, «Guardar». */
async function renameAtoB() {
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
  await act(async () => {
    fireEvent.press(screen.getByLabelText(es.planBuilder.save));
  });
}

/** The save runs until `dies(key, nth)` says a write never returns. */
async function renameAndDie(dies: (key: string, nth: number) => boolean) {
  const setItem = AsyncStorage.setItem as jest.Mock;
  const realSetItem = setItem.getMockImplementation()!;
  const count: Record<string, number> = {};
  setItem.mockImplementation((key: string, value: string) => {
    count[key] = (count[key] ?? 0) + 1;
    return dies(key, count[key])
      ? new Promise(() => {})
      : realSetItem(key, value);
  });
  try {
    await renameAtoB();
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
  } finally {
    setItem.mockImplementation(realSetItem);
  }
}

beforeEach(async () => {
  ctxRef = null;
  jest.clearAllMocks();
  await AsyncStorage.clear();
  await AsyncStorage.setItem(PLANS_KEY, JSON.stringify([A]));
  await AsyncStorage.setItem(
    PROGRESS_KEY,
    JSON.stringify({[A.id]: {completedDays: [1, 2, 3], startedAt: STARTED}}),
  );
});

describe('R9-146 — la edición que muere entre sus escrituras no pierde días (6-1)', () => {
  test('muere en la escritura de la lista: el plan de antes sigue con sus días, y rehacer la edición los lleva', async () => {
    const first = await launch(1);
    expect(B.id).not.toBe(A.id);
    await renameAndDie(key => key === PLANS_KEY);
    first.unmount();
    // What the next launch reads: plan A, with its days.
    expect(await storedPlanIds()).toEqual([A.id]);
    expect((await storedProgress())[A.id]?.completedDays).toEqual([1, 2, 3]);

    const second = await launch(1);
    act(() => router.push(`/plan/${A.id}` as never));
    await screen.findByText(shows(3));
    // The reader saves the same rename again.
    await renameAtoB();
    await waitFor(() => expect(second.getPathname()).toBe(`/plan/${B.id}`));
    expect(await storedPlanIds()).toEqual([B.id]);
    const progress = await storedProgress();
    expect(progress[B.id].completedDays).toEqual([1, 2, 3]);
    expect(progress[A.id]).toBeUndefined();
  });

  test('muere en la escritura de la lista; el lector desmarca un día y rehace la edición: lo de la pantalla manda', async () => {
    const first = await launch(1);
    await renameAndDie(key => key === PLANS_KEY);
    first.unmount();

    const second = await launch(1);
    act(() => router.push(`/plan/${A.id}` as never));
    await screen.findByText(shows(3));
    await act(async () => {
      fireEvent.press(screen.getByLabelText(`${es.readingPlan.dayLabel} 3`));
    });
    await screen.findByText(shows(2));
    await renameAtoB();
    await waitFor(() => expect(second.getPathname()).toBe(`/plan/${B.id}`));
    // The stale copy on B's id (from the death) is not merged back.
    expect((await storedProgress())[B.id].completedDays).toEqual([1, 2]);
  });

  test('muere después de la lista: el plan nuevo tiene sus días; la huella del viejo no vuelve al traerlo otra vez', async () => {
    const first = await launch(1);
    // The progress map's 2nd write in the save (dropping A's entry) never
    // returns: the copy and the list landed.
    await renameAndDie((key, nth) => key === PROGRESS_KEY && nth === 2);
    first.unmount();
    expect(await storedPlanIds()).toEqual([B.id]);
    expect((await storedProgress())[B.id]?.completedDays).toEqual([1, 2, 3]);
    // The death point: A's entry was still to be dropped.
    expect((await storedProgress())[A.id]?.completedDays).toEqual([1, 2, 3]);

    const r = await launch(1);
    act(() => router.push(`/plan/${B.id}` as never));
    await screen.findByText(shows(3));
    // R9-146: A is not in the list; what it left does not come back when the
    // same plan arrives again (Juntos).
    act(() =>
      router.push(
        `/features/together?d=${encodeBundleParam(
          makeCustomPlanBundle('Génesis corto', DAYS),
        )}` as never,
      ),
    );
    const btn = await screen.findByLabelText(es.together.importPlan);
    await act(async () => {
      fireEvent.press(btn);
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${A.id}`));
    expect((await storedProgress())[A.id].completedDays).toEqual([]);
    expect((await storedProgress())[B.id].completedDays).toEqual([1, 2, 3]);
  });

  test('R9-146 sigue: tras la muerte, borrar el plan y volver a traerlo empieza en 0', async () => {
    const first = await launch(1);
    await renameAndDie(key => key === PLANS_KEY);
    first.unmount();

    const r = await launch(1);
    act(() => router.push(`/plan/${A.id}` as never));
    await screen.findAllByText('Génesis corto');
    await act(async () => {
      fireEvent.press(screen.getAllByLabelText(es.together.deletePlan)[0]);
    });
    const buttons = screen.getAllByLabelText(es.together.deletePlan);
    await act(async () => {
      fireEvent.press(buttons[buttons.length - 1]);
    });
    await waitFor(() => expect(r.getPathname()).toBe('/'));
    expect(await storedPlanIds()).toEqual([]);
    expect((await storedProgress())[A.id]).toBeUndefined();

    // Neither the deleted plan nor the edit it was halfway into come back.
    for (const [bundle, plan] of [
      [makeCustomPlanBundle('Génesis corto', DAYS), A],
      [B_BUNDLE, B],
    ] as const) {
      act(() =>
        router.push(
          `/features/together?d=${encodeBundleParam(bundle)}` as never,
        ),
      );
      const btn = await screen.findByLabelText(es.together.importPlan);
      await act(async () => {
        fireEvent.press(btn);
      });
      await waitFor(() => expect(r.getPathname()).toBe(`/plan/${plan.id}`));
      expect((await storedProgress())[plan.id].completedDays).toEqual([]);
    }
  });

  test('control: sin morir, renombrar lleva los días y no deja el viejo', async () => {
    const r = await launch(1);
    await renameAtoB();
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${B.id}`));
    expect(await storedPlanIds()).toEqual([B.id]);
    const progress = await storedProgress();
    expect(progress[B.id].completedDays).toEqual([1, 2, 3]);
    expect(progress[B.id].startedAt).toBe(STARTED);
    expect(progress[A.id]).toBeUndefined();
  });
});
