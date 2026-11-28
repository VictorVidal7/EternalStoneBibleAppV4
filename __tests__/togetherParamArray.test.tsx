/**
 * R9-461 — a shared link with its `d` repeated (`?d=<p>&d=<p>`, only by
 * hand: the app never emits it) reaches the screens as an ARRAY, whatever the
 * param type says. `decodeTogetherParam` did `param.trim()` and the throw
 * («param.trim is not a function») took the whole app to the error screen:
 * in the render of the two landings and in the effect of Together.
 *
 * Lo REAL: `decodeTogetherParam`, the three screens, expo-router
 * (renderRouter, which turns the repeated key into an array). Lo sustituido:
 * the contexts the screens read, the DB, the theme.
 */
import {Text} from 'react-native';
import {Stack, Tabs} from 'expo-router';
import {renderRouter, screen} from 'expo-router/testing-library';
import {act} from '@testing-library/react-native';
import {
  makeCalBundle,
  makeStudyBundle,
  encodeBundleParam,
  decodeTogetherParam,
} from '@lib/together';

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

const Together = require('../app/features/together/index').default;
const DevShared = require('../app/features/devotional-shared/index').default;
const StudyShared = require('../app/features/study-shared/index').default;

const tt = require('@/i18n/translations').translations.es;

const S = (name: string) => () => <Text>{name}</Text>;
function routes() {
  return {
    _layout: () => (
      <Stack screenOptions={{headerShown: false}}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    ),
    '(tabs)/_layout': () => (
      <Tabs screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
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

/** Mount at the URL; what the render (or an effect) threw, or null. */
async function mountAt(url: string): Promise<string | null> {
  let thrown: string | null = null;
  try {
    renderRouter(routes(), {initialUrl: url});
    await act(async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
  } catch (e) {
    thrown = String((e as Error).message).split('\n')[0];
  }
  return thrown;
}

describe('R9-461 — a repeated d is a malformed link, not a crash', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('decodeTogetherParam: an array is a format failure', () => {
    expect(decodeTogetherParam([study, study])).toEqual({
      ok: false,
      reason: 'format',
    });
  });

  it('study-shared: ?d=<p>&d=<p> shows the invalid-link state', async () => {
    expect(
      await mountAt(`/features/study-shared?d=${study}&d=${study}`),
    ).toBeNull();
    expect(screen.getByText(tt.sharedStudy.title)).toBeTruthy();
  });

  it('devotional-shared: ?d=<p>&d=<p> shows the invalid-link state', async () => {
    expect(
      await mountAt(`/features/devotional-shared?d=${cal}&d=${cal}`),
    ).toBeNull();
    expect(screen.queryByText('DEVO A')).toBeNull();
  });

  it('together: ?d=<p>&d=<p> says the link is invalid', async () => {
    expect(await mountAt(`/features/together?d=${cal}&d=${cal}`)).toBeNull();
    expect(screen.getByText(tt.together.linkInvalid)).toBeTruthy();
  });

  it('CONTROL: a single d opens the landing', async () => {
    expect(await mountAt(`/features/devotional-shared?d=${cal}`)).toBeNull();
    expect(screen.getByText('DEVO A')).toBeTruthy();
  });
});
