/**
 * R9-440 — offline with writes in the queue, Settings said «Sincronizando N
 * cambios…»: the «syncing» branch looked at `pendingWrites` before
 * `isOnline`, so the «Sin conexión — N cambios encolados» branches were
 * never reached (and the icon was the upload cloud).
 *
 * The real Settings screen; its child sections are stubbed and the auth /
 * sync contexts are mocked with a signed-in user and a mutable sync state.
 */
import {render, screen} from '@testing-library/react-native';

const mockEs = require('../src/i18n/translations').translations.es;

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// would hide a `useCallback` that is missing a dependency.
const mockRouter = {push: jest.fn(), back: jest.fn(), replace: jest.fn()};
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

const s = mockEs.sync;
function show(pendingWrites: number, isOnline: boolean) {
  mockSync.state.pendingWrites = pendingWrites;
  mockSync.state.isOnline = isOnline;
  mockIcons.length = 0;
  render(<SettingsScreen />);
}

describe('R9-440 — offline with a queue, Settings says offline', () => {
  test('offline, 2 queued: «Sin conexión — 2 cambios…», not «Sincronizando 2…», with the offline cloud', () => {
    show(2, false);
    expect(
      screen.getByText(s.offlineWithQueue.replace('{{count}}', '2')),
    ).toBeTruthy();
    expect(screen.queryByText(s.syncing.replace('{{count}}', '2'))).toBeNull();
    expect(mockIcons).toContain('cloud-offline-outline');
    expect(mockIcons).not.toContain('cloud-upload-outline');
  });

  test('offline, 1 queued: the singular', () => {
    show(1, false);
    expect(screen.getByText(s.offlineWithQueueSingular)).toBeTruthy();
    expect(screen.queryByText(s.syncingSingular)).toBeNull();
  });

  test('CONTROL: online, 2 queued: «Sincronizando 2 cambios…» and the upload cloud', () => {
    show(2, true);
    expect(screen.getByText(s.syncing.replace('{{count}}', '2'))).toBeTruthy();
    expect(mockIcons).toContain('cloud-upload-outline');
  });

  test('CONTROL: offline, nothing queued: «Sin conexión»', () => {
    show(0, false);
    expect(screen.getByText(s.offline)).toBeTruthy();
  });
});
