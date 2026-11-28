/**
 * R9-542 (the rest) — a `TouchableOpacity` groups its children into one
 * focus and its `accessibilityLabel` REPLACES their text. The shared
 * devotional's today card and each day had a fixed label (the citation): a
 * screen reader never heard the note, the one thing the sender wrote. The
 * shared study's cross references hid their verse text the same way.
 * Decision of the 191 (§7): the visible text is the label, the action goes
 * to the hint (as 281cfe6e did in Settings).
 *
 * Lo REAL: the two landings over expo-router (renderRouter), the bundles.
 * Lo sustituido: the contexts the screens read, the DB (`getVerse` gives
 * TEXTO-b-c-v), the theme.
 */
import {Text} from 'react-native';
import {Stack} from 'expo-router';
import {renderRouter, screen} from 'expo-router/testing-library';
import {act} from '@testing-library/react-native';
import {
  makeCalBundle,
  makeStudyBundle,
  encodeBundleParam,
  todayDateISO,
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

const DevShared = require('../app/features/devotional-shared/index').default;
const StudyShared = require('../app/features/study-shared/index').default;

const tr = require('@/i18n/translations').translations.es;

function routes() {
  return {
    _layout: () => <Stack screenOptions={{headerShown: false}} />,
    index: () => <Text>home</Text>,
    'features/devotional-shared/index': DevShared,
    'features/study-shared/index': StudyShared,
  } as never;
}

// Starts today: day 1 is the today card.
const cal = encodeBundleParam(
  makeCalBundle(todayDateISO(), 'DEVO A', [
    {bookId: 43, chapter: 3, verse: 16, note: 'NOTA DEL DÍA UNO'},
    {bookId: 43, chapter: 3, verse: 17, note: 'NOTA DEL DÍA DOS'},
  ])!,
);
const study = encodeBundleParam(
  makeStudyBundle(
    {bookId: 43, chapter: 3, startVerse: 16, endVerse: 16},
    'ESTUDIO S',
    {observation: 'obs', interpretation: 'interp'},
  ),
);

async function mountAt(url: string) {
  renderRouter(routes(), {initialUrl: url});
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

describe('R9-542 — the shared landings say what they show', () => {
  test('devotional: the today card and each day carry the note in their label; the action is the hint', async () => {
    await mountAt(`/features/devotional-shared?d=${cal}`);
    await screen.findByText('DEVO A');
    const nodes = screen.getAllByLabelText(/NOTA DEL DÍA (UNO|DOS)/);
    for (const n of nodes) {
      expect(n.props.accessibilityHint).toBe(tr.devotionalShared.openVerseHint);
    }
    const labels = nodes.map(n => n.props.accessibilityLabel as string);
    // The card (day 1) and the rows of both days.
    expect(labels.filter(l => l.includes('NOTA DEL DÍA UNO')).length).toBe(2);
    expect(labels.filter(l => l.includes('NOTA DEL DÍA DOS')).length).toBe(1);
    expect(labels.some(l => l.includes('TEXTO-43-3-17'))).toBe(true);
  });

  test('study: each cross reference carries its verse text in the label; the action is the hint', async () => {
    await mountAt(`/features/study-shared?d=${study}`);
    const rows = await screen.findAllByLabelText(/TEXTO-/);
    const withHint = rows.filter(
      n => n.props.accessibilityHint === tr.sharedStudy.openVerseHint,
    );
    expect(withHint.length).toBeGreaterThan(0);
    for (const n of withHint) {
      expect(n.props.accessibilityLabel).toMatch(
        /^.+ \d+:\d+\. TEXTO-\d+-\d+-\d+$/,
      );
    }
  });
});
