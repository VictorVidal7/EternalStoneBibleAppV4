/**
 * R9-554 — «Licencias de terceros» had a screen and a generated list, and no
 * way in. Settings → About now carries the row; this file pins that it is
 * there in both languages, that it navigates, and that the route it pushes
 * is a file that exists (a renamed screen would leave the row pointing at
 * nothing).
 *
 * The real Settings screen; its child sections are stubbed and the auth /
 * sync contexts are mocked (the setup of settingsSyncOffline.test.tsx).
 */
import {existsSync} from 'fs';
import {join} from 'path';
import {fireEvent, render, screen} from '@testing-library/react-native';

const mockAll = require('../src/i18n/translations').translations;
const mockEs = mockAll.es;
const mockPush = jest.fn();
// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// would hide a `useCallback` that is missing a dependency.
const mockRouter = {push: mockPush, back: jest.fn(), replace: jest.fn()};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => undefined,
}));
const mockIcons: string[] = [];
jest.mock('@expo/vector-icons', () => ({
  Ionicons: ({name}: {name: string}) => {
    mockIcons.push(name);
    return null;
  },
}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  mode: 'auto',
  setThemeMode: jest.fn(),
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111', '#222']},
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  setVersion: jest.fn(),
  availableVersions: [],
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockLang = {language: 'es', setLanguage: jest.fn(), t: mockEs};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockAuth = {
  user: {uid: 'u1', isAnonymous: false, email: 'a@b.c', displayName: 'A'},
  signInWithGoogle: jest.fn(),
  signOut: jest.fn(),
  deleteAccount: jest.fn(),
};
jest.mock('@context/AuthContext', () => ({useAuth: () => mockAuth}));
const mockSync = {
  state: {
    droppedWrites: 0,
    pendingWrites: 0,
    isOnline: true,
    lastSyncedAt: Date.now(),
  },
  engine: {acknowledgeDroppedWrites: jest.fn()},
};
const mockConflicts: unknown[] = [];
jest.mock('@context/SyncEngineContext', () => ({
  useSyncEngineOptional: () => mockSync,
  useConflicts: () => mockConflicts,
}));
jest.mock('@context/ToastContext', () => ({
  useToast: () => ({success: jest.fn(), error: jest.fn(), info: jest.fn()}),
}));
for (const m of [
  'NotificationsSettings',
  'GoalsSettings',
  'ManageVersionsSection',
  'ExtrasSettings',
  'RedeemCodeSheet',
  'DonationSettings',
  'TipsAndGuidesSettings',
  'FunctionalidadesSettings',
  'ColorThemeSettings',
  'AccessibilitySettings',
  'DataSettings',
  'FeedbackRow',
]) {
  jest.doMock(`@components/settings/${m}`, () => ({
    __esModule: true,
    default: () => null,
  }));
}
jest.mock('@components/ui/ConfirmDialog', () => ({ConfirmDialog: () => null}));

const SettingsScreen = require('../app/(tabs)/settings').default;

const ROUTE = '/features/third-party-licenses';

describe('R9-554 — Settings links to «Licencias de terceros»', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });
  afterEach(() => {
    mockLang.language = 'es';
    mockLang.t = mockEs;
  });

  test.each(['es', 'en'] as const)(
    'the row is in About (%s), is a button, and opens the licenses screen',
    lang => {
      mockLang.language = lang;
      mockLang.t = mockAll[lang];
      render(<SettingsScreen />);
      const title = mockAll[lang].thirdPartyLicenses.title;
      const row = screen.getByRole('button', {name: title});
      expect(screen.getByText(title)).toBeTruthy();
      fireEvent.press(row);
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledWith(ROUTE);
    },
  );

  test('the route the row pushes is a screen file that exists', () => {
    expect(existsSync(join(__dirname, '..', 'app', ROUTE + '.tsx'))).toBe(true);
  });
});
