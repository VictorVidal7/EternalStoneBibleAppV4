/**
 * R9-558 (the rest, part a) — the study mode read `@bible_version` straight
 * from disk. After a reset by an older build (the packs wiped) or a restored
 * backup that names a pack this device never downloaded (RV1909), the key
 * names a version without rows: the reader falls back to a bundled one, and
 * the study mode showed «text not available» on every row.
 *
 * Lo REAL: the study screen and `BibleVersionProvider` (the cold start: the
 * saved id, then the DB's answer, then the safety net). Lo sustituido: the
 * DB (it holds RVR1960 and WEB; `getVerse` answers only for those), the
 * cross-reference web (one fixed connection), the UI language, the router.
 */
import {render, screen, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const INSTALLED = ['RVR1960', 'WEB'];
// A run for this version waits here until the test releases it.
let mockHeld: {version: string; waiting: (() => void)[]} | null = null;
const mockAsked: string[] = [];
jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getDatabaseStats: jest.fn(async () => ({
      totalVerses: 62000,
      versions: ['RVR1960', 'WEB'],
    })),
    getVerse: jest.fn(
      async (b: number, c: number, v: number, version: string) => {
        mockAsked.push(version);
        if (mockHeld && mockHeld.version === version) {
          await new Promise<void>(resolve => {
            mockHeld!.waiting.push(resolve);
          });
        }
        return ['RVR1960', 'WEB'].includes(version)
          ? {text: `TEXTO ${b}-${c}-${v} ${version}`}
          : null;
      },
    ),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/features/study/crossReferences', () => ({
  getMergedStudyConnections: jest.fn(async () => ({
    focus: 'John/3/16',
    references: ['Romans/5/8'],
    referencedBy: [],
    totalConnections: 1,
  })),
}));
// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// would hide a `useCallback` that is missing a dependency.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  Stack: {Screen: () => null},
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({book: 'John', chapter: '3', verse: '16'}),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../src/lib/haptics', () => ({haptics: {tap: jest.fn()}}));
const mockTheme = {
  colors: new Proxy({}, {get: () => '#123456'}),
  gradient: null,
  highContrast: false,
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));

import StudyScreen from '../app/(tabs)/features/study';
import {BibleVersionProvider} from '../src/hooks/useBibleVersion';
import {translations} from '../src/i18n/translations';

const missing = translations.es.study.missingText;

async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}
function mount() {
  return render(
    <BibleVersionProvider>
      <StudyScreen />
    </BibleVersionProvider>,
  );
}

describe('R9-558 — the study mode follows the reader version, not the disk key', () => {
  beforeEach(async () => {
    mockAsked.length = 0;
    mockHeld = null;
    await AsyncStorage.clear();
  });

  it('the key names a pack this device lacks (RV1909): the rows show the fallback text (RVR1960), not «text not available»', async () => {
    await AsyncStorage.setItem('@bible_version', 'RV1909');
    mount();
    await settle();
    expect(screen.queryAllByText(missing)).toHaveLength(0);
    expect(screen.getByText('TEXTO 43-3-16 RVR1960')).toBeTruthy();
    expect(screen.getAllByText('TEXTO 45-5-8 RVR1960').length).toBeGreaterThan(
      0,
    );
    // The key is left alone (the choice stays, R9-424 / R9-608).
    expect(await AsyncStorage.getItem('@bible_version')).toBe('RV1909');
  });

  it('a slow run in the version before the fallback does not land over the newer one', async () => {
    await AsyncStorage.setItem('@bible_version', 'RV1909');
    mockHeld = {version: 'RV1909', waiting: []};
    mount();
    await settle();
    // The RVR1960 run has landed; a run started in RV1909 (the saved id,
    // before the DB answered) is either already dropped or still waiting.
    expect(screen.getByText('TEXTO 43-3-16 RVR1960')).toBeTruthy();
    const held = mockHeld as {waiting: (() => void)[]};
    mockHeld = null;
    await act(async () => {
      held.waiting.forEach(release => release());
    });
    await settle();
    expect(screen.queryAllByText(missing)).toHaveLength(0);
    expect(screen.getByText('TEXTO 43-3-16 RVR1960')).toBeTruthy();
  });

  it('CONTROL: an installed saved version (WEB) is the one the rows use', async () => {
    await AsyncStorage.setItem('@bible_version', 'WEB');
    mount();
    await settle();
    expect(screen.getByText('TEXTO 43-3-16 WEB')).toBeTruthy();
    expect(INSTALLED).toContain(mockAsked[mockAsked.length - 1]);
  });
});
