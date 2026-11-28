/**
 * R9-457 — a shared link opened cold (the app closed) put its screen alone on
 * the root stack: the arrow did nothing (router.back() with nothing below)
 * and the system back closed the app.
 *
 * Two pieces, each with its own test:
 * - The arrow (the recipe of dbd9a2f) is measured under a root layout WITHOUT
 *   `unstable_settings`, so nothing below hides a missing guard.
 * - The root (`unstable_settings.initialRouteName` of the REAL
 *   `app/_layout.tsx`) is measured with the system back, and the other
 *   starts (Home, a tab, a feature route, the R9-541 flow) keep their path.
 *
 * Lo REAL: expo-router (renderRouter), the three screens, the real
 * `redirectSystemPath` and the `unstable_settings` export of the real root
 * layout. Lo sustituido: the contexts the screens read, the DB, the theme;
 * the root layout's component (a bare Stack, like `RootStack`).
 */
import {Text, BackHandler} from 'react-native';
import {Stack, Tabs, router} from 'expo-router';
import {renderRouter, screen} from 'expo-router/testing-library';
import {act, fireEvent, waitFor} from '@testing-library/react-native';
import {makeCalBundle, makeStudyBundle, encodeBundleParam} from '@lib/together';

let mockUrlListener: ((e: {url: string}) => unknown) | null = null;
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'eternalbible://' + p,
  resolveScheme: () => 'eternalbible',
  addEventListener: (_ev: string, cb: (e: {url: string}) => unknown) => {
    mockUrlListener = cb;
    return {remove() {}};
  },
}));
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
  setStringAsync: jest.fn(),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
    warning: jest.fn(),
  },
}));
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(async (b: number, c: number, v: number) => ({
      text: `TEXTO-${b}-${c}-${v}`,
    })),
  };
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
  useBibleVersionOptional: () => mockVersion,
}));
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {showToast: jest.fn(), show: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockTogether = {joinPlan: jest.fn()};
jest.mock('@context/TogetherContext', () => ({
  useTogether: () => mockTogether,
}));
const mockCustom = {saveCustomPlan: jest.fn()};
jest.mock('@context/CustomPlansContext', () => ({
  useCustomPlans: () => mockCustom,
}));
const mockProgress = {setPlanStart: jest.fn()};
jest.mock('@context/ReadingPlanProgressContext', () => ({
  useReadingPlanProgress: () => mockProgress,
}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));

const {redirectSystemPath} = require('../app/+native-intent');
const Together = require('../app/features/together/index').default;
const DevShared = require('../app/features/devotional-shared/index').default;
const StudyShared = require('../app/features/study-shared/index').default;
const {store} = require('expo-router/build/global-state/store');

const back = require('@/i18n/translations').translations.es.bible.back;

const S = (name: string) => () => <Text>{name}</Text>;
const RootStack = () => (
  <Stack screenOptions={{headerShown: false}}>
    <Stack.Screen name="(tabs)" />
  </Stack>
);
function routes(withRootSettings: boolean) {
  return {
    _layout: withRootSettings
      ? {
          default: RootStack,
          unstable_settings: require('../app/_layout').unstable_settings,
        }
      : RootStack,
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="bible" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/bible': S('bible'),
    'features/prep/index': S('mesa'),
    '+native-intent': {redirectSystemPath},
    'features/together/index': Together,
    'features/devotional-shared/index': DevShared,
    'features/study-shared/index': StudyShared,
  } as never;
}

const cal = encodeBundleParam(
  makeCalBundle('2026-11-10', 'DEVO A', [
    {bookId: 43, chapter: 3, verse: 16},
    {bookId: 43, chapter: 3, verse: 17},
  ])!,
);
const study = encodeBundleParam(
  makeStudyBundle(
    {bookId: 19, chapter: 23, startVerse: 1, endVerse: 2},
    'ESTUDIO S',
    {observation: 'obs'},
  ),
);
const https = (d: string) => `https://eternalstonebible.github.io/o/#d=${d}`;
const asExpo = (u: string) => {
  try {
    const {origin, href} = new URL(u);
    return href.replace(origin, '');
  } catch {
    return u;
  }
};
const coldLink = (d: string) =>
  asExpo(String(redirectSystemPath({path: https(d), initial: true})));

async function pressArrow() {
  const arrows = await screen.findAllByLabelText(back);
  await act(async () => {
    fireEvent.press(arrows[0]);
  });
}

// The system back as Android dispatches it: the hardwareBackPress listeners
// from the last to the first; if none consumes it, the app exits.
type Sub = {fn: () => boolean | null | undefined};
let subs: Sub[] = [];
function pressSystemBack(): 'consumed' | 'exitApp' {
  let r: 'consumed' | 'exitApp' = 'exitApp';
  act(() => {
    for (const s of [...subs].reverse()) {
      if (s.fn()) {
        r = 'consumed';
        return;
      }
    }
  });
  return r;
}

let errors: unknown[][];
beforeEach(() => {
  subs = [];
  errors = [];
  jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_ev: unknown, fn: unknown) => {
      const s = {fn} as Sub;
      subs.push(s);
      return {remove: () => (subs = subs.filter(x => x !== s))} as never;
    });
  jest
    .spyOn(console, 'error')
    .mockImplementation((...a: unknown[]) => void errors.push(a));
});
afterEach(() => jest.restoreAllMocks());

describe('R9-457 — the arrow of a landing opened cold (no initialRouteName)', () => {
  test('study-shared: the arrow goes Home', async () => {
    const r = renderRouter(routes(false), {
      initialUrl: `/features/study-shared?d=${study}`,
    });
    await screen.findAllByLabelText(back);
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });

  test('study-shared with a broken link: the arrow goes Home', async () => {
    const r = renderRouter(routes(false), {
      initialUrl: '/features/study-shared?d=roto',
    });
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });

  test('devotional-shared: the arrow goes Home', async () => {
    const r = renderRouter(routes(false), {
      initialUrl: `/features/devotional-shared?d=${cal}`,
    });
    await waitFor(() => expect(screen.queryByText('DEVO A')).not.toBeNull());
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });

  test('devotional-shared with a broken link: the arrow goes Home', async () => {
    const r = renderRouter(routes(false), {
      initialUrl: '/features/devotional-shared?d=roto',
    });
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });

  test('together (an invitation): the arrow goes Home', async () => {
    const r = renderRouter(routes(false), {
      initialUrl: '/features/together',
    });
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });

  test('CONTROL: warm (Home, then the link), the arrow goes back to Home', async () => {
    const r = renderRouter(routes(false), {initialUrl: '/'});
    act(() => router.push(`/features/study-shared?d=${study}`));
    await screen.findAllByLabelText(back);
    await pressArrow();
    expect(r.getPathname()).toBe('/');
  });
});

describe('R9-457 — the real root layout puts (tabs) below a cold link', () => {
  test('the exported setting is (tabs)', () => {
    expect(require('../app/_layout').unstable_settings).toEqual({
      initialRouteName: '(tabs)',
    });
  }, 120000);

  test('a shared study opened cold through its https link: the system back goes Home', async () => {
    const r = renderRouter(routes(true), {initialUrl: coldLink(study)});
    await screen.findAllByLabelText(back);
    expect(r.getPathname()).toBe('/features/study-shared');
    expect(pressSystemBack()).toBe('consumed');
    expect(r.getPathname()).toBe('/');
  });

  test('a devotional calendar opened cold: the system back goes Home', async () => {
    const r = renderRouter(routes(true), {initialUrl: coldLink(cal)});
    await waitFor(() => expect(screen.queryByText('DEVO A')).not.toBeNull());
    expect(pressSystemBack()).toBe('consumed');
    expect(r.getPathname()).toBe('/');
  });

  test('the other starts keep their path: Home, a tab, a feature route', () => {
    for (const url of ['/', '/bible', '/features/prep']) {
      const r = renderRouter(routes(true), {initialUrl: url});
      expect(r.getPathname()).toBe(url);
      r.unmount();
    }
  });

  test('R9-541 still holds: the same link tapped again leaves one landing, without together', async () => {
    renderRouter(routes(true), {initialUrl: coldLink(cal)});
    await waitFor(() => expect(screen.queryByText('DEVO A')).not.toBeNull());
    expect(mockUrlListener).not.toBeNull();
    await act(async () => {
      await mockUrlListener!({url: https(cal)});
    });
    await act(async () => {
      jest.advanceTimersByTime(50);
    });
    const root = store.navigationRef.getRootState();
    const st =
      root.routes.length === 1 && root.routes[0].state
        ? root.routes[0].state
        : root;
    expect(st.routes.map((x: {name: string}) => x.name)).toEqual([
      '(tabs)',
      'features/devotional-shared/index',
    ]);
  });
});
