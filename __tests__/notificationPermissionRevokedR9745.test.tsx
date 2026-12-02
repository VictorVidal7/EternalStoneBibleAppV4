/**
 * R9-745 (S197, barrido W3) — with the notification permission revoked in the
 * system, the cold start fired six `requestPermissionsAsync` at once (a
 * permission dialog with no context), left the scheduled windows in place and
 * Settings stayed ON while nothing arrived.
 *
 * The fix: every refresh (and every hour change) reads the permission with
 * `getPermissionsAsync` and never asks; without it, that type's window is
 * cancelled and nothing is scheduled, and the saved preference stays ON (the
 * reminders come back with the permission). Settings shows a notice when a
 * reminder is ON and the system blocks it. Only turning a switch ON asks.
 *
 * Real producers: `AppContent` from `app/_layout.tsx`, the real
 * NotificationService and the real `NotificationsSettings` screen. Only the
 * boundaries are simulated: expo-notifications as a stateful store, the
 * permission as a mutable value, bibleDB answering every verse.
 */
import React from 'react';
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import mockAsyncStorage from '@react-native-async-storage/async-storage/jest/async-storage-mock';

// ---- expo-notifications: a stateful store; every call yields a macrotask ----
interface StoredNotification {
  identifier: string;
  content: {title: string; body: string; data: {type: string}};
  trigger: {date: Date};
}
const mockStore = new Map<string, StoredNotification>();
let mockNextId = 0;
const mockTick = () => new Promise<void>(resolve => setImmediate(resolve));
// The OS permission: mutable, like the system settings.
let mockPermission: {granted: boolean; canAskAgain: boolean} = {
  granted: false,
  canAskAgain: true,
};
const mockGetPermissionsAsync = jest.fn(async () => {
  await mockTick();
  return {...mockPermission};
});
const mockRequestPermissionsAsync = jest.fn(async () => {
  await mockTick();
  return {granted: mockPermission.granted};
});

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: async () => {
    await mockTick();
  },
  scheduleNotificationAsync: async (arg: {
    content: StoredNotification['content'];
    trigger: StoredNotification['trigger'];
  }) => {
    await mockTick();
    const identifier = `n${mockNextId++}`;
    mockStore.set(identifier, {identifier, ...arg});
    return identifier;
  },
  getAllScheduledNotificationsAsync: async () => {
    await mockTick();
    return [...mockStore.values()];
  },
  cancelScheduledNotificationAsync: async (id: string) => {
    await mockTick();
    mockStore.delete(id);
  },
  getPermissionsAsync: () => mockGetPermissionsAsync(),
  requestPermissionsAsync: () => mockRequestPermissionsAsync(),
  AndroidImportance: {DEFAULT: 3},
  SchedulableTriggerInputTypes: {DATE: 'date'},
}));

jest.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => undefined,
    getVerse: async () => {
      await mockTick();
      return {text: 'texto WEB'};
    },
  },
}));

jest.mock('../src/hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: {id: 'WEB'}}),
}));

const mockColors = {
  background: '#ffffff',
  surface: '#f8fafc',
  text: '#0f172a',
  textSecondary: '#475569',
  textTertiary: '#64748b',
  primary: '#4f46e5',
  onPrimary: '#ffffff',
  error: '#dc2626',
  warning: '#f59e0b',
  border: '#cbd5e1',
};
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false}),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

// ---- The rest of AppContent's world, as in notificationRescheduleSerialized ----
jest.mock('../src/hooks/useOnboarding', () => ({
  useOnboarding: () => ({completed: null, complete: jest.fn()}),
}));
jest.mock('../src/lib/database/data-loader', () => ({
  initializeBibleData: async () => undefined,
}));
jest.mock('../src/lib/cache/PredictiveCache', () => ({
  predictiveCacheService: {
    initialize: async () => undefined,
    warmupCache: async () => undefined,
    cleanup: async () => undefined,
  },
}));
jest.mock('../src/lib/badges/BadgeSystem', () => ({
  badgeSystemService: {initialize: async () => undefined},
}));
jest.mock('../src/lib/comparison/VersionComparison', () => ({
  versionComparisonService: {initialize: async () => undefined},
}));
jest.mock('../src/widgets/WidgetTaskHandler', () => ({
  widgetTaskHandler: {initialize: async () => undefined},
}));
jest.mock('../src/lib/reader/fontAssets', () => ({
  loadReaderFonts: async () => undefined,
}));
jest.mock('../src/lib/offering/offeringService', () => ({
  initialize: async () => undefined,
}));
jest.mock('expo-router', () => ({
  Stack: Object.assign(() => null, {Screen: () => null}),
}));
jest.mock('../src/context/AccessibilityPreferencesContext', () => ({
  AccessibilityPreferencesProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/ServicesContext', () => ({
  ServicesProvider: ({children}: {children: React.ReactNode}) => children,
}));
const mockToast = {success: jest.fn(), warning: jest.fn(), error: jest.fn()};
jest.mock('../src/context/ToastContext', () => ({
  ToastProvider: ({children}: {children: React.ReactNode}) => children,
  useToast: () => mockToast,
}));
jest.mock('../src/context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {press: jest.fn(), tap: jest.fn()},
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../src/context/ReadingProgressContext', () => ({
  ReadingProgressProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/FavoritesContext', () => ({
  FavoritesProvider: ({children}: {children: React.ReactNode}) => children,
  useFavorites: () => ({
    favorites: [],
    loading: false,
    addFavorite: jest.fn(() => Promise.resolve()),
  }),
}));
jest.mock('../src/lib/migrations/retiredBookmarksMigration', () => ({
  migrateRetiredBookmarksToFavorites: jest.fn(() => Promise.resolve()),
}));
jest.mock('../src/context/ReadingPlanProgressContext', () => ({
  ReadingPlanProgressProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/TogetherContext', () => ({
  TogetherProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/CustomPlansContext', () => ({
  CustomPlansProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/ReaderPreferencesContext', () => ({
  ReaderPreferencesProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/MemoryDeckContext', () => ({
  MemoryDeckProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/AuthContext', () => ({
  AuthProvider: ({children}: {children: React.ReactNode}) => children,
  useAuth: () => ({user: null, isLoading: false}),
}));
jest.mock('../src/context/SyncEngineContext', () => ({
  SyncEngineProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/components/onboarding/OnboardingScreen', () => ({
  OnboardingScreen: () => null,
}));
jest.mock('../src/components/AchievementNotifications', () => ({
  AchievementNotifications: () => null,
}));
jest.mock('../src/features/audio/context/AudioPlayerContext', () => ({
  AudioPlayerProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/features/audio/components/MiniAudioPlayer', () => ({
  MiniAudioPlayer: () => null,
}));
jest.mock('../src/features/audio/components/AudioResumeRestorer', () => ({
  AudioResumeRestorer: () => null,
}));
jest.mock('../src/components/ScreenAwakeManager', () => ({
  ScreenAwakeManager: () => null,
}));
jest.mock('../src/features/audio/components/AudioChapterAdvancer', () => ({
  AudioChapterAdvancer: () => null,
}));
jest.mock('../src/features/audio/components/AudioListeningTracker', () => ({
  AudioListeningTracker: () => null,
}));
jest.mock('../src/context/PremiumContext', () => ({
  PremiumProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/OfferingSheetContext', () => ({
  OfferingSheetProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/DonationSheetContext', () => ({
  DonationSheetProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/components/PropheticReminderRouter', () => ({
  PropheticReminderRouter: () => null,
}));
jest.mock('../src/components/ErrorBoundary', () => ({
  ErrorBoundary: ({children}: {children: React.ReactNode}) => children,
}));

import {AppState} from 'react-native';
import {AppContent} from '../app/_layout';
import NotificationsSettings from '../src/components/settings/NotificationsSettings';
import {
  updatePrayerReminderHour,
  refreshPrayerReminders,
} from '../src/lib/notifications/NotificationService';
import {translations} from '../src/i18n/translations';

const t = translations.es.notifications;

const TYPES = [
  'daily-verse',
  'memory-reminder',
  'prayer-reminder',
  'devotion-reminder',
  'prophecy-daily',
  'sabias-que-reminder',
] as const;

const ENABLED_KEYS = [
  '@daily_notifications_enabled',
  '@memory_reminder_enabled',
  '@prayer_reminder_enabled',
  '@devotion_reminder_enabled',
  '@prophecy_reminder_enabled',
  '@sabias_que_reminder_enabled',
];

function ofType(type: string): StoredNotification[] {
  return [...mockStore.values()].filter(n => n.content.data.type === type);
}

/** The window scheduled before the permission was revoked: 3 per type. */
function seedScheduledWindows() {
  const base = Date.now() + 86_400_000;
  for (const type of TYPES) {
    for (let i = 0; i < 3; i++) {
      const identifier = `seed-${type}-${i}`;
      mockStore.set(identifier, {
        identifier,
        content: {title: type, body: type, data: {type}},
        trigger: {date: new Date(base + i * 86_400_000)},
      });
    }
  }
}

/** AppContent is past its loading gate and every reminder type read the permission. */
async function appContentRefreshed() {
  await waitFor(() =>
    expect(mockGetPermissionsAsync.mock.calls.length).toBeGreaterThanOrEqual(
      TYPES.length,
    ),
  );
  await settle();
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 400; i++) await mockTick();
  });
}

beforeEach(async () => {
  mockStore.clear();
  mockNextId = 0;
  mockPermission = {granted: false, canAskAgain: true};
  mockRequestPermissionsAsync.mockClear();
  mockGetPermissionsAsync.mockClear();
  mockToast.success.mockClear();
  mockToast.warning.mockClear();
  await mockAsyncStorage.clear();
});

describe('R9-745 — the cold start with the permission revoked (real AppContent)', () => {
  beforeEach(async () => {
    await mockAsyncStorage.multiSet(ENABLED_KEYS.map(k => [k, 'true']));
    seedScheduledWindows();
  });

  it('asks for nothing, cancels every scheduled window and keeps the saved ON', async () => {
    render(<AppContent />);
    await appContentRefreshed();

    // No permission dialog without context (it was 6 requests at once).
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    // Nothing stays scheduled that the system would never show.
    for (const type of TYPES) {
      expect({type, left: ofType(type).length}).toEqual({type, left: 0});
    }
    // The user's choice is not touched: with the permission back, they return.
    for (const key of ENABLED_KEYS) {
      expect({key, value: await mockAsyncStorage.getItem(key)}).toEqual({
        key,
        value: 'true',
      });
    }
  });

  it('with the permission back, the next refresh schedules again (without asking)', async () => {
    render(<AppContent />);
    await appContentRefreshed();
    expect(mockStore.size).toBe(0);

    mockPermission = {granted: true, canAskAgain: true};
    await act(async () => {
      await refreshPrayerReminders({language: 'es'});
    });
    expect(ofType('prayer-reminder').length).toBeGreaterThanOrEqual(13);
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('control: with the permission granted, one window per type and no request', async () => {
    mockStore.clear();
    mockPermission = {granted: true, canAskAgain: true};
    render(<AppContent />);
    await appContentRefreshed();

    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    for (const type of TYPES) {
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
    }
  });
});

describe('R9-745 — the twins on the real NotificationService', () => {
  it('an hour change with the permission revoked saves the hour but schedules nothing', async () => {
    await mockAsyncStorage.setItem('@prayer_reminder_enabled', 'true');
    seedScheduledWindows();
    await updatePrayerReminderHour({hour: 7, language: 'es'});
    await settle();

    expect(ofType('prayer-reminder')).toHaveLength(0);
    expect(await mockAsyncStorage.getItem('@prayer_reminder_hour')).toBe('7');
    expect(await mockAsyncStorage.getItem('@prayer_reminder_enabled')).toBe(
      'true',
    );
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('control: an unknown permission (the read fails) neither schedules nor cancels', async () => {
    await mockAsyncStorage.setItem('@prayer_reminder_enabled', 'true');
    seedScheduledWindows();
    mockGetPermissionsAsync.mockRejectedValueOnce(new Error('bridge down'));
    await refreshPrayerReminders({language: 'es'});
    await settle();

    expect(ofType('prayer-reminder')).toHaveLength(3);
    expect(
      ofType('prayer-reminder').every(n => n.identifier.startsWith('seed-')),
    ).toBe(true);
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('R9-745 — Ajustes › Notificaciones (real NotificationsSettings)', () => {
  async function openModal(utils: ReturnType<typeof render>) {
    await settle();
    fireEvent.press(utils.getByLabelText(t.manageReminders));
    await settle();
  }

  it('a reminder ON and the permission revoked: the notice says the system blocks it', async () => {
    await mockAsyncStorage.setItem('@daily_notifications_enabled', 'true');
    const utils = render(<NotificationsSettings />);
    await openModal(utils);

    expect(utils.getByTestId('notifications-permission-off')).toBeTruthy();
    expect(utils.getByText(t.systemPermissionOff)).toBeTruthy();
    expect(utils.getByLabelText(t.openSystemSettings)).toBeTruthy();
    // S199 (revN #4) — the link is one line of 14-pt text (~20 dp): its
    // vertical slop has to bring the target to 44 dp (the real size is only
    // measurable on the device).
    const slop = utils.getByLabelText(t.openSystemSettings).props.hitSlop as
      {top?: number; bottom?: number} | undefined;
    expect(20 + (slop?.top ?? 0) + (slop?.bottom ?? 0)).toBeGreaterThanOrEqual(
      44,
    );
    // The switch keeps the saved ON.
    expect(utils.getByLabelText(t.dailyVerse).props.value).toBe(true);
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('control: the permission granted shows no notice', async () => {
    mockPermission = {granted: true, canAskAgain: true};
    await mockAsyncStorage.setItem('@daily_notifications_enabled', 'true');
    const utils = render(<NotificationsSettings />);
    await openModal(utils);

    expect(utils.queryByTestId('notifications-permission-off')).toBeNull();
  });

  it('control: no reminder ON shows no notice, and turning one ON is the only place that asks', async () => {
    const utils = render(<NotificationsSettings />);
    await openModal(utils);
    expect(utils.queryByTestId('notifications-permission-off')).toBeNull();
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();

    // The user grants it in the dialog that the switch opens.
    mockRequestPermissionsAsync.mockImplementationOnce(async () => {
      await mockTick();
      mockPermission = {granted: true, canAskAgain: true};
      return {granted: true};
    });
    fireEvent(utils.getByLabelText(t.prayerReminder), 'valueChange', true);
    await settle();

    expect(mockRequestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(ofType('prayer-reminder').length).toBeGreaterThanOrEqual(13);
    expect(utils.queryByTestId('notifications-permission-off')).toBeNull();
  });

  it('the notice goes away when the user comes back with the permission turned on in the system', async () => {
    type ChangeHandler = (state: string) => void;
    let handlers: ChangeHandler[] = [];
    jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation((type: string, handler: unknown) => {
        const h = handler as ChangeHandler;
        if (type === 'change') handlers.push(h);
        return {
          remove: () => {
            handlers = handlers.filter(x => x !== h);
          },
        } as ReturnType<typeof AppState.addEventListener>;
      });
    try {
      await mockAsyncStorage.setItem('@prayer_reminder_enabled', 'true');
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      expect(utils.getByTestId('notifications-permission-off')).toBeTruthy();

      mockPermission = {granted: true, canAskAgain: true};
      await act(async () => {
        handlers.forEach(h => h('background'));
        handlers.forEach(h => h('active'));
      });
      await settle();

      expect(utils.queryByTestId('notifications-permission-off')).toBeNull();
    } finally {
      jest.restoreAllMocks();
    }
  });
});

// R9-745 follow-up (S199, revN #3) — an hour change with the permission
// revoked schedules nothing, but the toast said "Recordatorio … activado".
const HOUR_ROWS = [
  {
    type: 'daily-verse',
    key: '@daily_notifications_enabled',
    label: t.dailyVerse,
    enabledToast: t.enabled,
  },
  {
    type: 'prayer-reminder',
    key: '@prayer_reminder_enabled',
    label: t.prayerReminder,
    enabledToast: t.prayerReminderEnabled,
  },
  {
    type: 'devotion-reminder',
    key: '@devotion_reminder_enabled',
    label: t.devotionReminder,
    enabledToast: t.devotionReminderEnabled,
  },
  {
    type: 'prophecy-daily',
    key: '@prophecy_reminder_enabled',
    label: t.prophecyReminder,
    enabledToast: t.prophecyReminderEnabled,
  },
  {
    type: 'sabias-que-reminder',
    key: '@sabias_que_reminder_enabled',
    label: t.sabiasQueReminder,
    enabledToast: t.sabiasQueReminderEnabled,
  },
  {
    type: 'memory-reminder',
    key: '@memory_reminder_enabled',
    label: t.memoryReminder,
    enabledToast: t.memoryReminderEnabled,
  },
];

describe('R9-745 follow-up — the hour toast tells the truth (real NotificationsSettings)', () => {
  async function openModal(utils: ReturnType<typeof render>) {
    await settle();
    fireEvent.press(utils.getByLabelText(t.manageReminders));
    await settle();
  }

  it.each(HOUR_ROWS)(
    '$type: a new hour with the permission revoked never says "activated"',
    async ({type, key, label, enabledToast}) => {
      await mockAsyncStorage.setItem(key, 'true');
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      expect(utils.getByLabelText(label).props.value).toBe(true);

      fireEvent.press(utils.getByLabelText('07:00'));
      await settle();

      expect(ofType(type).length).toBe(0);
      expect(mockToast.success).not.toHaveBeenCalledWith(enabledToast);
      expect(mockToast.warning).toHaveBeenCalledWith(t.systemPermissionOff);
    },
  );

  it.each(HOUR_ROWS)(
    'control $type: with the permission granted, the new hour is scheduled and says so',
    async ({type, key, enabledToast}) => {
      mockPermission = {granted: true, canAskAgain: true};
      await mockAsyncStorage.setItem(key, 'true');
      const utils = render(<NotificationsSettings />);
      await openModal(utils);

      fireEvent.press(utils.getByLabelText('07:00'));
      await settle();

      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
      expect(mockToast.success).toHaveBeenCalledWith(enabledToast);
      expect(mockToast.warning).not.toHaveBeenCalled();
    },
  );
});

// R9-778 (S200, dN) — the toast for a permission denied when turning a
// reminder ON said "Para recibir el versículo diario…" for all six types.
// The daily verse keeps its sentence; the other five say "este recordatorio".
describe('R9-778 — the permission-denied toast names the right reminder (real NotificationsSettings)', () => {
  async function openModal(utils: ReturnType<typeof render>) {
    await settle();
    fireEvent.press(utils.getByLabelText(t.manageReminders));
    await settle();
  }

  it.each(HOUR_ROWS.filter(row => row.type !== 'daily-verse'))(
    '$type: turned ON and the permission denied -> the generic reminder sentence, not the daily verse',
    async ({type, key, label}) => {
      const utils = render(<NotificationsSettings />);
      await openModal(utils);

      fireEvent(utils.getByLabelText(label), 'valueChange', true);
      await settle();

      expect(mockRequestPermissionsAsync).toHaveBeenCalledTimes(1);
      expect(mockToast.warning.mock.calls).toEqual([
        [t.permissionDeniedReminderMessage],
      ]);
      expect(ofType(type)).toHaveLength(0);
      expect(await mockAsyncStorage.getItem(key)).toBeNull();
      expect(utils.getByLabelText(label).props.value).toBe(false);
    },
  );

  it('control daily-verse: turned ON and the permission denied -> its own sentence', async () => {
    const utils = render(<NotificationsSettings />);
    await openModal(utils);

    fireEvent(utils.getByLabelText(t.dailyVerse), 'valueChange', true);
    await settle();

    expect(mockToast.warning.mock.calls).toEqual([[t.permissionDeniedMessage]]);
    expect(t.permissionDeniedMessage).toMatch(/versículo/);
    expect(t.permissionDeniedReminderMessage).not.toMatch(/versículo/);
  });
});
