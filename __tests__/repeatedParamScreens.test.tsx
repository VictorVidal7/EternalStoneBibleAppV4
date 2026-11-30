/**
 * R9-461 — a link with a repeated key (`?book=a&book=b`) reaches the screen
 * as an ARRAY (expo-router's useLocalSearchParams), whatever its type says.
 * Each screen here passed that value to a string function in its render
 * (`getBookByName` → «name.toLowerCase is not a function», `.trim()`), and
 * the throw took the whole app to the error screen.
 *
 * Lo REAL: the screens. Lo sustituido: the router (the params, with the key
 * repeated), the contexts, the DB (empty answers), the cross-reference web.
 */
import {render, act} from '@testing-library/react-native';

let mockParams: Record<string, string | string[]> = {};
// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// rebuilds every callback that lists `router` and hides a stale handler.
const mockRouter = {push: jest.fn(), back: jest.fn(), replace: jest.fn()};
jest.mock('expo-router', () => ({
  Stack: {Screen: () => null},
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: jest.fn(),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => jest.fn()}),
}));
jest.mock('../src/lib/database', () => {
  const db = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === '__esModule' || k === 'then'
          ? undefined
          : jest.fn(async () => null),
    },
  );
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/features/study/crossReferences', () => ({
  getMergedStudyConnections: jest.fn(async () => ({
    focus: null,
    references: [],
    referencedBy: [],
    totalConnections: 0,
  })),
  getMergedCrossReferences: jest.fn(async () => []),
}));
const mockTheme = {
  colors: new Proxy({}, {get: () => '#123456'}),
  gradient: null,
  highContrast: false,
  isDark: false,
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {
    id: 'RVR1960',
    language: 'es',
    abbreviation: 'RVR1960',
    name: 'RVR1960',
  },
  availableVersions: [],
};
jest.mock('../src/hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
  useBibleVersionOptional: () => mockVersion,
}));
const mockToast = new Proxy({}, {get: () => jest.fn()});
jest.mock('../src/context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('../src/components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
jest.mock('../src/context/ServicesContext', () => ({
  useServices: () => ({
    achievementService: null,
    notifyAchievements: jest.fn(),
  }),
}));
jest.mock('../src/context/MemoryDeckContext', () => ({
  useMemoryDeck: () => ({addCard: jest.fn(), hasCard: () => false}),
}));
jest.mock('../src/features/audio', () => ({
  useAudioPlayer: () => ({loadChapter: jest.fn(), play: jest.fn()}),
}));
jest.mock('../src/components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('../src/lib/sync', () => ({
  getSyncEngine: () => ({queueWrite: jest.fn()}),
}));
const mockSheet = {open: jest.fn()};
jest.mock('../src/context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
const mockPremium = {isPremium: true};
jest.mock('../src/context/PremiumContext', () => ({
  usePremium: () => mockPremium,
}));
jest.mock('../src/features/study/originals', () => {
  const actual = jest.requireActual('../src/features/study/originals');
  return {...actual, isOriginalsInstalled: jest.fn().mockResolvedValue(false)};
});

import StudyScreen from '../app/(tabs)/features/study';
import WordStudyScreen from '../app/(tabs)/features/word-study';
import LectioScreen from '../app/features/lectio';
import ConstellationScreen from '../app/(tabs)/features/constellation';
import ReferenceChainScreen from '../app/(tabs)/features/reference-chain';

async function settle() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

/** Mount the screen; what it threw in its render, or null. */
async function mountWith(
  Screen: () => React.ReactElement | null,
  params: Record<string, string | string[]>,
): Promise<string | null> {
  mockParams = params;
  let thrown: string | null = null;
  try {
    render(<Screen />);
    await settle();
  } catch (e) {
    thrown = String((e as Error).message).split('\n')[0];
  }
  return thrown;
}

const repeated = {book: ['John', 'John'], chapter: '3', verse: '16'};
const single = {book: 'John', chapter: '3', verse: '16'};

describe('R9-461 — a repeated key does not take the screen down', () => {
  let errSpy: jest.SpyInstance;
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errSpy.mockRestore());

  it.each([
    ['constellation', ConstellationScreen, repeated],
    ['reference-chain', ReferenceChainScreen, repeated],
    ['lectio', LectioScreen, {...repeated, book: ['Juan', 'Juan']}],
    ['word-study (strongs)', WordStudyScreen, {strongs: ['G26', 'G26']}],
    [
      'word-study (gloss)',
      WordStudyScreen,
      {strongs: 'G26', gloss: ['a', 'b']},
    ],
  ] as const)('%s: the repeated key mounts', async (_name, Screen, params) => {
    expect(await mountWith(Screen as never, params as never)).toBeNull();
  });

  // Measured, not a crash: the study mode resolves ook inside its load's
  // try/catch, so the repeated key never reaches the render. Left as it is.
  it('MEASURED: study with the repeated key mounts without the fix too', async () => {
    expect(await mountWith(StudyScreen as never, repeated)).toBeNull();
  });

  it.each([
    ['constellation', ConstellationScreen, single],
    ['reference-chain', ReferenceChainScreen, single],
    ['lectio', LectioScreen, {...single, book: 'Juan'}],
    ['word-study', WordStudyScreen, {strongs: 'G26', gloss: 'amor'}],
  ] as const)(
    'CONTROL %s: a single value mounts',
    async (_name, Screen, params) => {
      expect(await mountWith(Screen as never, params as never)).toBeNull();
    },
  );
});
