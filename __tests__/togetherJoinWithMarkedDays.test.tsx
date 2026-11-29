/**
 * R9-652 — joining a group's plan with days already marked kept the
 * joiner's duration (`setPlanDuration` does nothing once a day is marked)
 * while the card named the group's: the group read other chapters on the
 * same day, the shape of R9-512, and nobody was told.
 *
 * Decided (default, Victor can change it): on a clash the card says both
 * durations and offers both — «join over the group's days» (the marked days
 * move onto the new layout by chapter; if that unmarks any, a ConfirmDialog
 * says how many first) or «join with my days» (the toast says the group
 * reads differently). The link and the code (R9-512) are untouched.
 *
 * The real Together screen and the real plan screen over `renderRouter`, the
 * real Together, custom-plans and plan-progress providers over the
 * AsyncStorage mock of jest.setup.
 */
import {Text} from 'react-native';
import {Stack, Tabs} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {translations} from '@/i18n/translations';
import {encodeBundleParam, makePlanBundle} from '@lib/together';
import {
  READING_PLANS,
  getLocalizedPlan,
  type ReadingPlan,
} from '@/constants/reading-plans';
import {
  effectivePlanDays,
  isReflowable,
  maxReflowDays,
} from '@/lib/reading/planReflow';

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
const {CustomPlansProvider} = require('@context/CustomPlansContext');
const {
  ReadingPlanProgressProvider,
} = require('@context/ReadingPlanProgressContext');
const PlanScreen = require('../app/(tabs)/plan/[id]').default;
const TogetherScreen = require('../app/features/together/index').default;

const tt = translations.es.together;
const es = translations.es;
const PROGRESS_KEY = '@reading_plan_progress';
const GROUPS_KEY = '@together_groups';
const START = '2026-10-01T12:00:00.000Z';

// A plan that reflows to twice its days and whose name carries them («Los 4
// Evangelios en {{n}} Días»), so the card's heading tells which days it names.
const PLAN: ReadingPlan = READING_PLANS.find(
  p =>
    isReflowable(p) &&
    maxReflowDays(p) >= p.duration * 2 &&
    getLocalizedPlan(p, es, 1).name !== getLocalizedPlan(p, es, 2).name,
)!;
const DEFAULT = PLAN.duration;
const DOUBLE = PLAN.duration * 2;

function routes() {
  return {
    _layout: () => (
      <ReadingPlanProgressProvider>
        <CustomPlansProvider>
          <TogetherProvider>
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
    '(tabs)/index': () => <Text>HOME</Text>,
    '(tabs)/plan/[id]': PlanScreen,
    'features/together/index': TogetherScreen,
  };
}

/** The chapters the given days of the plan cover, at a duration. */
const chaptersOf = (duration: number | undefined, days: number[]) =>
  effectivePlanDays(PLAN, duration)
    .filter(d => days.includes(d.day))
    .flatMap(d => d.readings.map(r => `${r.book} ${r.chapter}`));

async function stored() {
  const progress = JSON.parse((await AsyncStorage.getItem(PROGRESS_KEY))!);
  const groups = JSON.parse((await AsyncStorage.getItem(GROUPS_KEY)) ?? '{}');
  return {entry: progress[PLAN.id], member: !!groups[PLAN.id]};
}

/** Open an invitation over `groupDays` with `completedDays` marked. */
async function openInvite(
  groupDays: number | undefined,
  completedDays: number[],
  customDuration?: number,
) {
  await AsyncStorage.setItem(
    PROGRESS_KEY,
    JSON.stringify({
      [PLAN.id]: {completedDays, startedAt: START, customDuration},
    }),
  );
  const d = encodeBundleParam(
    makePlanBundle(PLAN.id, '2026-12-01', 'Familia', groupDays),
  );
  const r = renderRouter(routes(), {initialUrl: `/features/together?d=${d}`});
  await screen.findByText(tt.invitedTo);
  return r;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

describe('R9-652 — unirse con días marcados a un plan con otra duración', () => {
  test('la tarjeta dice las dos duraciones; «como el grupo» lleva lo marcado por capítulo', async () => {
    const r = await openInvite(DOUBLE, [1, 2, 3, 4, 5]);
    expect(
      screen.getByText(
        tt.durationClash
          .replace('{{mine}}', String(DEFAULT))
          .replace('{{group}}', String(DOUBLE)),
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText(tt.join)).toBeNull();
    // The heading names the days the plan reads over now (the joiner's),
    // never the group's while the joiner keeps their own.
    expect(screen.getByText(getLocalizedPlan(PLAN, es, DEFAULT).name));
    expect(screen.queryByText(getLocalizedPlan(PLAN, es, DOUBLE).name)).toBe(
      null,
    );
    const marked = chaptersOf(undefined, [1, 2, 3, 4, 5]);

    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          tt.joinGroupDuration.replace('{{n}}', String(DOUBLE)),
        ),
      );
    });
    // A finer layout loses nothing: no confirm, straight in.
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    const {entry, member} = await stored();
    expect(member).toBe(true);
    expect(entry.customDuration).toBe(DOUBLE);
    expect(chaptersOf(DOUBLE, entry.completedDays)).toEqual(marked);
    await screen.findByText(
      new RegExp(`^${entry.completedDays.length}/${DOUBLE} `),
    );
  });

  test('«con mis días»: se une con su duración, y el aviso lo dice', async () => {
    const r = await openInvite(DOUBLE, [1, 2, 3, 4, 5]);
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          tt.joinKeepDuration.replace('{{n}}', String(DEFAULT)),
        ),
      );
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    const {entry, member} = await stored();
    expect(member).toBe(true);
    expect(entry.customDuration).toBeUndefined();
    expect(entry.completedDays).toEqual([1, 2, 3, 4, 5]);
    expect(mockToast.success).toHaveBeenCalledWith(
      tt.joinedKeepToast
        .replace('{{mine}}', String(DEFAULT))
        .replace('{{group}}', String(DOUBLE)),
    );
    await screen.findByText(
      `5/${DEFAULT} ${es.readingPlan.daysCompleted} · ${Math.round((5 / DEFAULT) * 100)}%`,
    );
  });

  test('pasar a menos días desmarca: pregunta antes; «Cancelar» no une ni toca nada', async () => {
    // Mine: DOUBLE days with day 1 marked; the group reads the default, whose
    // day 1 holds more chapters: what was marked no longer fills a day.
    const marked = chaptersOf(DOUBLE, [1]);
    const r = await openInvite(undefined, [1], DOUBLE);
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          tt.joinGroupDuration.replace('{{n}}', String(DEFAULT)),
        ),
      );
    });
    expect(
      screen.getByText(
        tt.switchDurationTitle.replace('{{n}}', String(DEFAULT)),
      ),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(es.cancel));
    });
    expect(r.getPathname()).toBe('/features/together');
    let s = await stored();
    expect(s.member).toBe(false);
    expect(s.entry.customDuration).toBe(DOUBLE);
    expect(s.entry.completedDays).toEqual([1]);

    // Confirm: the group's days, and nothing unmarked shows as read.
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          tt.joinGroupDuration.replace('{{n}}', String(DEFAULT)),
        ),
      );
    });
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          tt.switchDurationConfirm.replace('{{n}}', String(DEFAULT)),
        ),
      );
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    s = await stored();
    expect(s.member).toBe(true);
    expect(s.entry.customDuration).toBe(DEFAULT);
    for (const ch of chaptersOf(DEFAULT, s.entry.completedDays)) {
      expect(marked).toContain(ch);
    }
  });

  test('control: sin días marcados, un solo botón y la duración del grupo', async () => {
    const r = await openInvite(DOUBLE, []);
    expect(screen.queryByText(/El grupo lo lee/)).toBeNull();
    expect(screen.getByText(getLocalizedPlan(PLAN, es, DOUBLE).name));
    await act(async () => {
      fireEvent.press(screen.getByLabelText(tt.join));
    });
    await waitFor(() => expect(r.getPathname()).toBe(`/plan/${PLAN.id}`));
    expect((await stored()).entry.customDuration).toBe(DOUBLE);
  });
});
