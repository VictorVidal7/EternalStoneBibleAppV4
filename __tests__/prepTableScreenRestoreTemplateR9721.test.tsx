/**
 * R9-721 (revisor 8, mutante M2) — the Mesa's re-read after a RESTORE puts
 * the template of the passage it paints, as the focus re-read does.
 *
 * `920a4f14` gave both re-reads the same rule: when the notes they put on
 * screen are of ANOTHER passage than the template on screen
 * (`templatePassageRef`), they set that passage's template, the stored one or
 * the default. Only the focus re-read had a test
 * (`prepTableScreenRereadKeepsPending.test.tsx`, «R9-721»); the restore's
 * could go back to the old rule («the template only when stored») and every
 * test stayed green.
 *
 * The way in: 3:16 is narrative; the range moves to 3:16-17 (no template
 * stored) with its load held, and its focus re-read fails (a strict read that
 * throws keeps the screen as it was: 3:16's notes and template). A restore
 * lands then: its re-read paints the range's notes, and has to paint them in
 * the default template. With the old rule the narrative one stayed, and the
 * range's load later swapped it to the default under whatever was typed in
 * the narrative sections.
 *
 * Lo REAL: the screen through `renderRouter` (expo-router's focus effect),
 * `prepNotesStore` over the AsyncStorage mock, and the restore signal. Lo
 * sustituido: the harness of `prepTableScreenRereadKeepsPending.test.tsx`
 * (theme, language, database, toast).
 */
import {Text} from 'react-native';
import {router, Stack} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
  waitFor,
} from 'expo-router/testing-library';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import PrepTableScreen from '../app/features/prep/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import * as prepNotesStore from '../src/features/study/prepNotesStore';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import {
  __resetBackupRestoredListenersForTests,
  emitBackupRestored,
} from '../src/lib/backup/restoreSignal';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {translations} from '../src/i18n/translations';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async () => ({uri: 'file://mock-prep.pdf'})),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
const mockTheme = {
  colors: {
    background: '#000000',
    card: '#111111',
    border: '#222222',
    primary: '#6366f1',
    primaryDark: '#4338ca',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
  },
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
jest.mock('@lib/database/originals-download-service', () => ({
  downloadAndImportOriginals: jest.fn(),
  importLocalOriginalsIfPresent: jest.fn(async () => false),
  isOriginalsUpdateAvailable: jest.fn(async () => false),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(async (_b: number, _c: number, v: number) => ({
      text: `Texto del versiculo ${v}`,
    })),
    getChapterVerseCount: jest.fn(async () => 36),
    originalsInstalled: jest.fn(async () => false),
  },
}));
jest.mock('@lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    getAvailableVersions: jest.fn(async () => []),
    compareVerseRange: jest.fn(async () => []),
  },
}));

const p = translations.es.prepTable;
const KEY = 'John/3/16';
const KEY2 = 'John/3/16-17';
const MESA_URL = '/features/prep?book=John&chapter=3&startVerse=16';
const BIG_IDEA = p.sections.bigIdea.label;
// `tension` is only in the narrative template, `interpretation` only in the
// expository one (the default).
const NARRATIVE_ONLY = p.sections.tension.label;
const EXPOSITORY_ONLY = p.sections.interpretation.label;
const SAVED = 'Lo guardado';
const RANGE_SAVED = 'Lo guardado del rango';

function routes() {
  return {
    _layout: () => (
      <PremiumProvider>
        <Stack screenOptions={{headerShown: false}} />
      </PremiumProvider>
    ),
    index: () => <Text>inicio</Text>,
    'features/prep/index': PrepTableScreen,
  };
}

async function drain() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

function bigIdeaOnScreen() {
  return screen.getByLabelText(BIG_IDEA).props.value;
}

function templateOnScreen() {
  const narrative = screen.queryByLabelText(NARRATIVE_ONLY) !== null;
  const expository = screen.queryByLabelText(EXPOSITORY_ONLY) !== null;
  if (narrative === expository) return narrative ? 'both' : 'neither';
  return narrative ? 'narrative' : 'expository';
}

beforeEach(async () => {
  Object.values(mockToast).forEach(fn => fn.mockClear());
  __resetPrepAccountForTests();
  __resetBackupRestoredListenersForTests();
  await AsyncStorage.clear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

describe('R9-721 — the re-read after a restore paints the range in ITS template', () => {
  it('3:16 narrative; the range moves with its load held and its focus re-read failing; a restore lands: the range shows in the default template', async () => {
    await savePrepNote(KEY, 'bigIdea', SAVED, undefined, 'narrative');
    // The range: notes, no template stored.
    await savePrepNote(KEY2, 'bigIdea', RANGE_SAVED);
    expect((await getPrepNotes(KEY2)).template).toBeUndefined();
    renderRouter(routes(), {initialUrl: MESA_URL});
    await screen.findByText('Juan 3:16');
    await waitFor(() => expect(bigIdeaOnScreen()).toBe(SAVED));
    // Control: 3:16's template is on screen.
    expect(templateOnScreen()).toBe('narrative');

    // The range's load is held; its first notes read (the focus re-read,
    // asked as the passage moves) fails.
    const db = require('@lib/database').default;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let loadResumed = false;
    db.getChapterVerseCount.mockImplementationOnce(async () => {
      await held;
      loadResumed = true;
      return 36;
    });
    const realGet = prepNotesStore.getPrepNotes;
    let rangeReads = 0;
    jest
      .spyOn(prepNotesStore, 'getPrepNotes')
      .mockImplementation(async (key, options) => {
        if (key === KEY2 && ++rangeReads === 1) {
          throw new Error('lectura fallida');
        }
        return realGet(key, options);
      });
    await act(async () => {
      router.setParams({endVerse: '17'} as never);
    });
    await drain();
    // Control: the range's header, its focus re-read failed (3:16's notes and
    // template stay on screen), its load still held.
    expect(screen.getByText('Juan 3:16-17')).toBeTruthy();
    expect(rangeReads).toBe(1);
    expect(bigIdeaOnScreen()).toBe(SAVED);
    expect(templateOnScreen()).toBe('narrative');
    expect(loadResumed).toBe(false);

    await act(async () => {
      emitBackupRestored();
    });
    await drain();
    // Control: the restore's re-read painted the range's notes.
    expect(rangeReads).toBe(2);
    expect(bigIdeaOnScreen()).toBe(RANGE_SAVED);
    // With the old rule («the template only when stored»): 'narrative', the
    // template of 3:16 over the range's notes.
    expect(templateOnScreen()).toBe('expository');

    // What is typed now stays in a section on screen when the load lands.
    const typed = 'Interpretación tecleada tras restaurar';
    await act(async () => {
      fireEvent.changeText(screen.getByLabelText(EXPOSITORY_ONLY), typed);
    });
    await act(async () => {
      release();
    });
    await drain();
    await screen.findByText('17 Texto del versiculo 17');
    await drain();
    expect(loadResumed).toBe(true);
    expect(templateOnScreen()).toBe('expository');
    expect(screen.getByLabelText(EXPOSITORY_ONLY).props.value).toBe(typed);
  }, 60000);
});
