/**
 * R9-744 (S197, barrido W3) — the reminders are scheduled as a 14-day window
 * per type and were only topped up on a cold start: whoever kept the app
 * alive in the background (or did not open it) for two weeks stopped getting
 * them.
 *
 * The fix: AppContent tops the six windows up on every return from the
 * background too (AppState), without duplicating (each type is
 * cancel-then-schedule in its own queue, R9-570) and without asking for the
 * permission (R9-745).
 *
 * Real producers: `AppContent` from `app/_layout.tsx` and the real
 * NotificationService. Only the boundaries are simulated: expo-notifications
 * as a stateful store, AppState's change events, bibleDB answering every
 * verse.
 */
import React from 'react';
import {act, render, waitFor} from '@testing-library/react-native';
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
  granted: true,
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

const HOUR_KEYS = [
  '@daily_notifications_hour',
  '@memory_reminder_hour',
  '@prayer_reminder_hour',
  '@devotion_reminder_hour',
  '@prophecy_reminder_hour',
  '@sabias_que_reminder_hour',
];

function ofType(type: string): StoredNotification[] {
  return [...mockStore.values()].filter(n => n.content.data.type === type);
}

/** One window: as many notifications as distinct trigger dates. */
function windowShape(type: string) {
  const list = ofType(type);
  const dates = new Set(list.map(n => n.trigger.date.getTime()));
  return {count: list.length, distinctDates: dates.size};
}

function expectOneFullWindowPerType() {
  for (const type of TYPES) {
    const shape = windowShape(type);
    expect({type, ...shape}).toEqual({
      type,
      count: shape.distinctDates,
      distinctDates: shape.distinctDates,
    });
    expect({type, enough: shape.count >= 13}).toEqual({type, enough: true});
  }
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 400; i++) await mockTick();
  });
}

// AppState: capture the 'change' listeners to play the OS transitions.
type ChangeHandler = (state: string) => void;
let handlers: ChangeHandler[] = [];
async function emit(...states: string[]) {
  await act(async () => {
    for (const s of states) handlers.forEach(h => h(s));
  });
}

beforeEach(async () => {
  mockStore.clear();
  mockNextId = 0;
  mockPermission = {granted: true, canAskAgain: true};
  mockRequestPermissionsAsync.mockClear();
  mockGetPermissionsAsync.mockClear();
  await mockAsyncStorage.clear();
  await mockAsyncStorage.multiSet(ENABLED_KEYS.map(k => [k, 'true']));
  handlers = [];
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
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** AppContent past its loading gate, with the cold-start windows in place. */
async function renderPastColdStart() {
  const utils = render(<AppContent />);
  await waitFor(() =>
    expect(mockGetPermissionsAsync.mock.calls.length).toBeGreaterThanOrEqual(
      TYPES.length,
    ),
  );
  await settle();
  expectOneFullWindowPerType();
  return utils;
}

describe('R9-744 — the 14-day window and the return to the foreground (real AppContent)', () => {
  it('two weeks in the background (the window ran dry): coming back tops every type up again', async () => {
    await renderPastColdStart();
    // Every scheduled notification has fired: nothing is left.
    mockStore.clear();

    await emit('background', 'active');
    await settle();

    expectOneFullWindowPerType();
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('two quick returns in a row: still ONE window per type (no duplicates)', async () => {
    await renderPastColdStart();
    const scheduledAtColdStart = mockNextId;

    await emit('background', 'active', 'background', 'active');
    await settle();

    // Both returns rescheduled (more alarms were asked), and one window survives.
    expect(mockNextId).toBeGreaterThan(scheduledAtColdStart);
    expectOneFullWindowPerType();
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('the permission revoked while away: coming back asks nothing and empties; given back, the next return schedules again', async () => {
    await renderPastColdStart();

    // The user turns the app's notifications off in the system settings.
    mockPermission = {granted: false, canAskAgain: true};
    await emit('background', 'active');
    await settle();

    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    for (const type of TYPES) {
      expect({type, left: ofType(type).length}).toEqual({type, left: 0});
    }
    for (const key of ENABLED_KEYS) {
      expect({key, value: await mockAsyncStorage.getItem(key)}).toEqual({
        key,
        value: 'true',
      });
    }

    // ...and turns them back on: the next return brings the reminders back.
    mockPermission = {granted: true, canAskAgain: true};
    await emit('background', 'active');
    await settle();

    expectOneFullWindowPerType();
    expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('inactive then active, without background (an iOS sheet or the notification shade): no refresh', async () => {
    await renderPastColdStart();
    mockStore.clear();

    await emit('inactive', 'active');
    await settle();

    expect(mockStore.size).toBe(0);

    // ...and a real return afterwards still refreshes (the flag was not lost).
    await emit('background', 'active');
    await settle();

    expectOneFullWindowPerType();
  });

  it('control: once unmounted, a return to the foreground schedules nothing', async () => {
    const {unmount} = await renderPastColdStart();
    unmount();
    mockStore.clear();

    await emit('background', 'active');
    await settle();

    expect(mockStore.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// R9-744 follow-up (S199, revN #1) — a refresh decided its schedule BEFORE
// entering its type's queue: a switch turned OFF while the refresh was in
// flight left a full window with the preference false (the known cost of
// R9-570, now on every return). Each refresh task re-reads the switch, the
// hour and the permission inside the queue, right before scheduling.
// ---------------------------------------------------------------------------
import {
  refreshDailyVerseNotifications,
  refreshMemoryReminders,
  refreshPrayerReminders,
  refreshDevotionReminders,
  refreshPropheticReminders,
  refreshSabiasQueReminders,
  setDailyVerseEnabled,
  setMemoryReminderEnabled,
  setPrayerReminderEnabled,
  setDevotionReminderEnabled,
  setPropheticReminderEnabled,
  setSabiasQueReminderEnabled,
  updateDailyVerseHour,
  updateMemoryReminderHour,
  updatePrayerReminderHour,
  updateDevotionReminderHour,
  updatePropheticReminderHour,
  updateSabiasQueReminderHour,
} from '../src/lib/notifications/NotificationService';

const SERVICE = [
  {
    type: 'daily-verse',
    key: '@daily_notifications_enabled',
    refresh: () =>
      refreshDailyVerseNotifications({language: 'es', version: 'WEB'}),
    off: () =>
      setDailyVerseEnabled(false, {hour: 8, language: 'es', version: 'WEB'}),
    on: () =>
      setDailyVerseEnabled(true, {hour: 8, language: 'es', version: 'WEB'}),
    hour7: () =>
      updateDailyVerseHour({hour: 7, language: 'es', version: 'WEB'}),
  },
  {
    type: 'memory-reminder',
    key: '@memory_reminder_enabled',
    refresh: () => refreshMemoryReminders({language: 'es'}),
    off: () => setMemoryReminderEnabled(false, {hour: 8, language: 'es'}),
    on: () => setMemoryReminderEnabled(true, {hour: 8, language: 'es'}),
    hour7: () => updateMemoryReminderHour({hour: 7, language: 'es'}),
  },
  {
    type: 'prayer-reminder',
    key: '@prayer_reminder_enabled',
    refresh: () => refreshPrayerReminders({language: 'es'}),
    off: () => setPrayerReminderEnabled(false, {hour: 8, language: 'es'}),
    on: () => setPrayerReminderEnabled(true, {hour: 8, language: 'es'}),
    hour7: () => updatePrayerReminderHour({hour: 7, language: 'es'}),
  },
  {
    type: 'devotion-reminder',
    key: '@devotion_reminder_enabled',
    refresh: () => refreshDevotionReminders({language: 'es'}),
    off: () => setDevotionReminderEnabled(false, {hour: 8, language: 'es'}),
    on: () => setDevotionReminderEnabled(true, {hour: 8, language: 'es'}),
    hour7: () => updateDevotionReminderHour({hour: 7, language: 'es'}),
  },
  {
    type: 'prophecy-daily',
    key: '@prophecy_reminder_enabled',
    refresh: () => refreshPropheticReminders({language: 'es'}),
    off: () => setPropheticReminderEnabled(false, {hour: 8, language: 'es'}),
    on: () => setPropheticReminderEnabled(true, {hour: 8, language: 'es'}),
    hour7: () => updatePropheticReminderHour({hour: 7, language: 'es'}),
  },
  {
    type: 'sabias-que-reminder',
    key: '@sabias_que_reminder_enabled',
    refresh: () => refreshSabiasQueReminders({language: 'es'}),
    off: () => setSabiasQueReminderEnabled(false, {hour: 8, language: 'es'}),
    on: () => setSabiasQueReminderEnabled(true, {hour: 8, language: 'es'}),
    hour7: () => updateSabiasQueReminderHour({hour: 7, language: 'es'}),
  },
];

async function drain() {
  for (let i = 0; i < 400; i++) await mockTick();
}

/** The refresh's own permission read (its gate) answers `ticks` later. */
function slowFirstPermissionRead(ticks: number) {
  mockGetPermissionsAsync.mockImplementationOnce(async () => {
    for (let i = 0; i < ticks; i++) await mockTick();
    return {...mockPermission};
  });
}

async function untilPermissionRead(n: number) {
  for (let i = 0; i < 200; i++) {
    if (mockGetPermissionsAsync.mock.calls.length >= n) return;
    await mockTick();
  }
  throw new Error('permission never read');
}

/** The distinct hours of the day this type's notifications fire at. */
function hoursOf(type: string) {
  return [...new Set(ofType(type).map(n => n.trigger.date.getHours()))];
}

/**
 * dN3 (S199, revN2 #2) — the storage write of the OFF lands `extra` steps
 * later than usual (a slower AsyncStorage, or one more `await` before the
 * save). Only the next multiSet is delayed: the OFF's own save.
 */
function slowNextStorageWrite(extra: 'one microtask' | '30 ticks') {
  const storage = mockAsyncStorage as unknown as {multiSet: jest.Mock};
  const realMultiSet = storage.multiSet.getMockImplementation()!;
  storage.multiSet.mockImplementationOnce(async (...args: unknown[]) => {
    if (extra === 'one microtask') await Promise.resolve();
    else for (let i = 0; i < 30; i++) await mockTick();
    return realMultiSet(...args);
  });
}

describe('R9-744 follow-up — a refresh re-reads its switch inside the queue', () => {
  // revN2 #1: the daily verse lost this race (its OFF awaited one more hop
  // before saving); every type is covered, not only Prayer.
  it.each(SERVICE)(
    'real AppContent: $type turned OFF right after a return leaves none of it',
    async ({type, key, off}) => {
      await renderPastColdStart();

      await emit('background', 'active');
      await act(async () => {
        await off();
      });
      await settle();

      expect({
        type,
        left: ofType(type).length,
        pref: await mockAsyncStorage.getItem(key),
      }).toEqual({type, left: 0, pref: 'false'});
    },
  );

  // revN2 #2: the OFF must not win by a microtask. Its save lands later
  // than usual and still nothing of that type survives.
  describe.each(['one microtask', '30 ticks'] as const)(
    'the OFF save lands %s later',
    extra => {
      it.each(SERVICE)(
        'real AppContent: $type turned OFF right after a return leaves none of it',
        async ({type, key, off}) => {
          await renderPastColdStart();

          await emit('background', 'active');
          slowNextStorageWrite(extra);
          await act(async () => {
            await off();
          });
          await settle();

          expect({
            type,
            left: ofType(type).length,
            pref: await mockAsyncStorage.getItem(key),
          }).toEqual({type, left: 0, pref: 'false'});
        },
      );
    },
  );

  it.each(SERVICE)(
    '$type: a refresh in flight and OFF tapped at once -> nothing of that type survives',
    async ({type, key, refresh, off}) => {
      await Promise.all([refresh(), off()]);
      await drain();

      expect({
        type,
        left: ofType(type).length,
        pref: await mockAsyncStorage.getItem(key),
      }).toEqual({type, left: 0, pref: 'false'});
    },
  );

  it.each(SERVICE)(
    '$type: the permission revoked after the refresh read it -> its task schedules nothing',
    async ({type, refresh}) => {
      // The refresh's own read sees the permission; the system revokes it
      // right after (before the queued task runs).
      mockGetPermissionsAsync.mockImplementationOnce(async () => {
        await mockTick();
        const answer = {...mockPermission};
        mockPermission = {granted: false, canAskAgain: true};
        return answer;
      });
      await refresh();
      await drain();

      expect({type, left: ofType(type).length}).toEqual({type, left: 0});
      expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    },
  );

  // revN2 #4: the task itself cancels. A window is already in place; the
  // refresh's gate saw the permission, the system revoked it before the task
  // ran: only the task's own cancel can empty that window.
  it.each(SERVICE)(
    '$type: a window in place, the permission revoked before the task -> the task empties it',
    async ({type, key, refresh}) => {
      await refresh();
      await drain();
      expect({type, full: ofType(type).length >= 13}).toEqual({
        type,
        full: true,
      });

      mockGetPermissionsAsync.mockImplementationOnce(async () => {
        await mockTick();
        const answer = {...mockPermission};
        mockPermission = {granted: false, canAskAgain: true};
        return answer;
      });
      await refresh();
      await drain();

      expect({
        type,
        left: ofType(type).length,
        pref: await mockAsyncStorage.getItem(key),
      }).toEqual({type, left: 0, pref: 'true'});
      expect(mockRequestPermissionsAsync).not.toHaveBeenCalled();
    },
  );

  // revN2 #4, the OFF branch: the switch reads OFF when the task starts. It is
  // written straight into storage here (no set*Enabled, so no cancel of its
  // own behind the task): only the task's cancel can empty the window.
  it.each(SERVICE)(
    '$type: a window in place, the switch OFF before the task -> the task empties it',
    async ({type, key, refresh}) => {
      await refresh();
      await drain();
      expect({type, full: ofType(type).length >= 13}).toEqual({
        type,
        full: true,
      });
      const readsSoFar = mockGetPermissionsAsync.mock.calls.length;

      slowFirstPermissionRead(30);
      const pending = refresh();
      await untilPermissionRead(readsSoFar + 1);
      await mockAsyncStorage.setItem(key, 'false');
      await pending;
      await drain();

      expect({type, left: ofType(type).length}).toEqual({type, left: 0});
    },
  );
});

// The contrary case (revN2): OFF and then ON at once, with a refresh in
// flight. Saving OFF first must not leave ON without its window.
describe('R9-744 follow-up — OFF then ON quickly, a refresh in flight', () => {
  describe.each([10, 30, 100])(
    'the refresh gate answers %i ticks later',
    ticks => {
      it.each(SERVICE)(
        '$type ends ON with a full window',
        async ({type, key, refresh, off, on}) => {
          slowFirstPermissionRead(ticks);
          const pending = refresh();
          await untilPermissionRead(1);
          await off();
          const okOn = await on();
          await pending;
          await drain();

          expect({
            type,
            okOn,
            pref: await mockAsyncStorage.getItem(key),
            full: ofType(type).length >= 13,
          }).toEqual({type, okOn: true, pref: 'true', full: true});
        },
      );
    },
  );
});

// R9-770 (S200, dN): the ON must not win by a microtask either. With a
// refresh in flight, OFF then ON, and the ON's own save landing later than
// usual (a slower AsyncStorage, or one more `await` before it): the refresh
// task queued behind the ON read the stale OFF and cancelled the new window,
// leaving the preference true with 0 reminders. The ON is now saved inside
// its queue task, so the refresh task starts only after it.
describe('R9-770 — OFF then ON quickly, a refresh in flight, the ON save lands late', () => {
  describe.each(['one microtask', '30 ticks'] as const)(
    'the ON save lands %s later',
    extra => {
      describe.each([10, 30, 100])(
        'the refresh gate answers %i ticks later',
        ticks => {
          it.each(SERVICE)(
            '$type ends ON with a full window',
            async ({type, key, refresh, off, on}) => {
              slowFirstPermissionRead(ticks);
              const pending = refresh();
              await untilPermissionRead(1);
              await off();
              // Armed after the OFF: the next storage write is the ON's save.
              slowNextStorageWrite(extra);
              const okOn = await on();
              await pending;
              await drain();

              expect({
                type,
                okOn,
                pref: await mockAsyncStorage.getItem(key),
                full: ofType(type).length >= 13,
              }).toEqual({type, okOn: true, pref: 'true', full: true});
            },
          );
        },
      );
    },
  );
});

// revN2 #3: the task re-reads the HOUR too. A new hour chosen while a
// refresh is in flight (it read the old one) must not be undone by it.
describe('R9-744 follow-up — a refresh in flight never undoes a new hour', () => {
  it.each(SERVICE)(
    '$type: refresh read hour 8, the user picks 7 -> only 7 remains',
    async ({type, refresh, hour7}) => {
      await mockAsyncStorage.multiSet(
        HOUR_KEYS.map(k => [k, '8'] as [string, string]),
      );
      slowFirstPermissionRead(30);
      const pending = refresh();
      await untilPermissionRead(1);
      const ok = await hour7();
      await pending;
      await drain();

      expect({type, ok, hours: hoursOf(type)}).toEqual({
        type,
        ok: true,
        hours: [7],
      });
    },
  );
});
