/**
 * R9-806 (S202, dN4 and revN) — in Settings, the reminder handlers of
 * `NotificationsSettings` (the six switches and the six hour changes) were
 * `try/finally` with no `catch`: an operation that failed (the native
 * scheduler or the storage rejected) became an unhandled rejection and the
 * user saw nothing.
 *
 * The fix: every handler catches, logs, shows ONE warning toast
 * (`notifications.enableFailed`, never a success toast) and re-reads that
 * type's saved preference, so the row shows what is on the disk, not what
 * the user touched. `busy` is released afterwards, always.
 *
 * Real producers: the `NotificationsSettings` screen and the real
 * NotificationService. Only the boundaries are simulated: expo-notifications
 * as a stateful store whose scheduling can fail on a chosen call, the OS
 * permission as a mutable value, AsyncStorage (the library's own mock, whose
 * methods can be made to reject), bibleDB answering every verse.
 *
 * What the row shows is compared with the service's own getter, read at
 * assertion time, so the test follows a change in what the service saves
 * (R9-802 changes how `update*Hour` saves). A few cases also pin the saved
 * value itself (`saved.enabled`, `saved.hour`): they guard the scenario (the
 * failure left what the case says), not the screen.
 */
import React from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import mockAsyncStorage from '@react-native-async-storage/async-storage/jest/async-storage-mock';

// ---- expo-notifications: a stateful store; every call yields a macrotask ----
interface StoredNotification {
  identifier: string;
  content: {data: {type: string}};
}
const mockStore = new Map<string, StoredNotification>();
let mockNextId = 0;
let mockScheduleCalls = 0;
let mockFailOnCall = 0;
const mockTick = () => new Promise<void>(resolve => setImmediate(resolve));
let mockPermission: {granted: boolean; canAskAgain: boolean} = {
  granted: true,
  canAskAgain: true,
};

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: async () => {
    await mockTick();
  },
  scheduleNotificationAsync: async (arg: {content: {data: {type: string}}}) => {
    await mockTick();
    mockScheduleCalls++;
    if (mockScheduleCalls === mockFailOnCall) {
      throw new Error('native scheduling failed');
    }
    const identifier = `n${mockNextId++}`;
    mockStore.set(identifier, {identifier, content: arg.content});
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
  getPermissionsAsync: async () => {
    await mockTick();
    return {...mockPermission};
  },
  requestPermissionsAsync: async () => {
    await mockTick();
    return {granted: mockPermission.granted};
  },
  AndroidImportance: {DEFAULT: 3},
  SchedulableTriggerInputTypes: {DATE: 'date'},
}));
jest.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => undefined,
    getVerse: async () => ({text: 'texto WEB'}),
  },
}));
jest.mock('../src/hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: {id: 'WEB'}}),
}));
const mockColors = {
  background: '#ffffff',
  surface: '#f8fafc',
  surfaceVariant: '#f1f5f9',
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
const mockToast = {
  success: jest.fn(),
  warning: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
};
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

import NotificationsSettings from '../src/components/settings/NotificationsSettings';
import * as NS from '../src/lib/notifications/NotificationService';
import {logger} from '../src/lib/utils/logger';
import {translations} from '../src/i18n/translations';

const t = translations.es.notifications;

interface Row {
  type: string;
  key: string;
  label: string;
  onToast: string;
  offToast: string;
  deniedToast: string;
  read: () => Promise<{enabled: boolean; hour: number}>;
  turnOn: () => Promise<boolean>;
}
const ROWS: Row[] = [
  {
    type: 'daily-verse',
    key: '@daily_notifications_enabled',
    label: t.dailyVerse,
    onToast: t.enabled,
    offToast: t.disabled,
    deniedToast: t.permissionDeniedMessage,
    read: NS.getNotificationPreferences,
    turnOn: () =>
      NS.setDailyVerseEnabled(true, {hour: 8, language: 'es', version: 'WEB'}),
  },
  {
    type: 'prayer-reminder',
    key: '@prayer_reminder_enabled',
    label: t.prayerReminder,
    onToast: t.prayerReminderEnabled,
    offToast: t.prayerReminderDisabled,
    deniedToast: t.permissionDeniedReminderMessage,
    read: NS.getPrayerReminderPreferences,
    turnOn: () => NS.setPrayerReminderEnabled(true, {hour: 20, language: 'es'}),
  },
  {
    type: 'devotion-reminder',
    key: '@devotion_reminder_enabled',
    label: t.devotionReminder,
    onToast: t.devotionReminderEnabled,
    offToast: t.devotionReminderDisabled,
    deniedToast: t.permissionDeniedReminderMessage,
    read: NS.getDevotionReminderPreferences,
    turnOn: () =>
      NS.setDevotionReminderEnabled(true, {hour: 8, language: 'es'}),
  },
  {
    type: 'prophecy-daily',
    key: '@prophecy_reminder_enabled',
    label: t.prophecyReminder,
    onToast: t.prophecyReminderEnabled,
    offToast: t.prophecyReminderDisabled,
    deniedToast: t.permissionDeniedReminderMessage,
    read: NS.getPropheticReminderPreferences,
    turnOn: () =>
      NS.setPropheticReminderEnabled(true, {hour: 8, language: 'es'}),
  },
  {
    type: 'sabias-que-reminder',
    key: '@sabias_que_reminder_enabled',
    label: t.sabiasQueReminder,
    onToast: t.sabiasQueReminderEnabled,
    offToast: t.sabiasQueReminderDisabled,
    deniedToast: t.permissionDeniedReminderMessage,
    read: NS.getSabiasQueReminderPreferences,
    turnOn: () =>
      NS.setSabiasQueReminderEnabled(true, {hour: 12, language: 'es'}),
  },
  {
    type: 'memory-reminder',
    key: '@memory_reminder_enabled',
    label: t.memoryReminder,
    onToast: t.memoryReminderEnabled,
    offToast: t.memoryReminderDisabled,
    deniedToast: t.permissionDeniedReminderMessage,
    read: NS.getMemoryReminderPreferences,
    turnOn: () => NS.setMemoryReminderEnabled(true, {hour: 19, language: 'es'}),
  },
];
// One case per type and per failing call: the first one, and one mid-window.
const FAIL_CASES = ROWS.flatMap(row => [1, 5].map(call => ({...row, call})));

const ofType = (type: string) =>
  [...mockStore.values()].filter(n => n.content.data.type === type).length;

async function settle(n = 400) {
  await act(async () => {
    for (let i = 0; i < n; i++) await mockTick();
  });
}
async function openModal(utils: ReturnType<typeof render>) {
  await settle();
  fireEvent.press(utils.getByLabelText(t.manageReminders));
  await settle();
}
/** The hour chips that show as selected, by label ("07:00"). */
function selectedHours(utils: ReturnType<typeof render>): string[] {
  return utils
    .getAllByRole('button')
    .filter(
      el =>
        /^\d\d:00$/.test(String(el.props.accessibilityLabel)) &&
        el.props.accessibilityState?.selected === true,
    )
    .map(el => String(el.props.accessibilityLabel));
}
function chipLabels(utils: ReturnType<typeof render>): string[] {
  return utils
    .getAllByRole('button')
    .map(el => String(el.props.accessibilityLabel))
    .filter(label => /^\d\d:00$/.test(label));
}
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** What the row shows equals what the service reads from the disk now. */
async function expectRowShowsDisk(utils: ReturnType<typeof render>, row: Row) {
  const saved = await row.read();
  const sw = utils.getByLabelText(row.label);
  expect(sw.props.value).toBe(saved.enabled);
  expect(sw.props.disabled).toBe(false);
  if (saved.enabled) {
    const label = hourLabel(saved.hour);
    expect(selectedHours(utils)).toEqual(
      chipLabels(utils).includes(label) ? [label] : [],
    );
  }
  return saved;
}

const asyncStorageFn = (name: 'getItem' | 'setItem' | 'multiSet') =>
  mockAsyncStorage[name] as unknown as jest.Mock;
const realImpl = {
  getItem: asyncStorageFn('getItem').getMockImplementation()!,
  setItem: asyncStorageFn('setItem').getMockImplementation()!,
  multiSet: asyncStorageFn('multiSet').getMockImplementation()!,
};
function failStorage(name: 'getItem' | 'setItem' | 'multiSet') {
  asyncStorageFn(name).mockImplementation(async () => {
    throw new Error(`storage ${name} failed`);
  });
}
function restoreStorage() {
  asyncStorageFn('getItem').mockImplementation(realImpl.getItem);
  asyncStorageFn('setItem').mockImplementation(realImpl.setItem);
  asyncStorageFn('multiSet').mockImplementation(realImpl.multiSet);
}

/**
 * Fires the event and keeps what the screen's handler returned (the Switch's
 * `onValueChange` and the hour chip's `onPress` return the handler's
 * promise), caught at once: how it settled. A rejection here is exactly the
 * unhandled rejection the app would get (nobody awaits a Switch handler).
 */
function fire(
  element: Parameters<typeof fireEvent>[0],
  eventName: string,
  ...data: unknown[]
): Promise<string> {
  const returned: unknown = fireEvent(element, eventName, ...data);
  return Promise.resolve(returned).then(
    () => 'resolved',
    (e: Error) => `rejected: ${e?.message}`,
  );
}

let loggerError: jest.SpyInstance;
beforeEach(async () => {
  restoreStorage();
  mockStore.clear();
  mockNextId = 0;
  mockScheduleCalls = 0;
  mockFailOnCall = 0;
  mockPermission = {granted: true, canAskAgain: true};
  jest.clearAllMocks();
  await mockAsyncStorage.clear();
  // logger.error prints with console.error: keep the run readable.
  loggerError = jest.spyOn(logger, 'error').mockImplementation(() => {});
});
afterEach(() => {
  restoreStorage();
  loggerError.mockRestore();
});

describe('R9-806 — a switch turned ON that fails (real NotificationsSettings + NotificationService)', () => {
  it.each(FAIL_CASES)(
    '$type, scheduling fails on call $call: no unhandled rejection, one warning, the row shows the disk, busy released',
    async row => {
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      mockFailOnCall = row.call;

      const outcome = fire(
        utils.getByLabelText(row.label),
        'valueChange',
        true,
      );
      await settle();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[t.enableFailed]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalledTimes(1);
      const saved = await expectRowShowsDisk(utils, row);
      expect(saved.enabled).toBe(false);
      expect(ofType(row.type)).toBe(0);

      // busy was released: a second touch goes through and succeeds.
      mockFailOnCall = 0;
      const second = fire(utils.getByLabelText(row.label), 'valueChange', true);
      await settle();

      expect(await second).toBe('resolved');
      expect(mockToast.success.mock.calls).toEqual([[row.onToast]]);
      expect(mockToast.warning).toHaveBeenCalledTimes(1);
      expect(await mockAsyncStorage.getItem(row.key)).toBe('true');
      expect(ofType(row.type)).toBeGreaterThanOrEqual(13);
      await expectRowShowsDisk(utils, row);
      utils.unmount();
    },
  );

  // The screen and the disk diverge: the mount read failed (the switch shows
  // OFF with the key ON), the ON fails mid-window and its write of OFF fails
  // too, so the key stays ON. The row must end ON (the disk), not OFF.
  it.each(ROWS)(
    '$type: the mount read failed, the ON fails and so does its write of OFF -> the row shows the saved ON',
    async row => {
      await row.turnOn();
      mockScheduleCalls = 0;
      mockFailOnCall = 5;
      failStorage('getItem');
      const utils = render(<NotificationsSettings />);
      await settle();
      restoreStorage();
      fireEvent.press(utils.getByLabelText(t.manageReminders));
      await settle();
      expect(utils.getByLabelText(row.label).props.value).toBe(false);
      failStorage('setItem');

      const outcome = fire(
        utils.getByLabelText(row.label),
        'valueChange',
        true,
      );
      await settle();
      restoreStorage();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[t.enableFailed]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(await mockAsyncStorage.getItem(row.key)).toBe('true');
      const saved = await expectRowShowsDisk(utils, row);
      expect(saved.enabled).toBe(true);
      utils.unmount();
    },
  );
});

describe('R9-806 — a switch turned OFF that fails', () => {
  it.each(ROWS)(
    '$type: the save of OFF fails -> one warning, no success, the row shows the saved ON',
    async row => {
      await row.turnOn();
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      expect(utils.getByLabelText(row.label).props.value).toBe(true);
      failStorage('multiSet');

      const outcome = fire(
        utils.getByLabelText(row.label),
        'valueChange',
        false,
      );
      await settle();
      restoreStorage();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[t.enableFailed]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalledTimes(1);
      const saved = await expectRowShowsDisk(utils, row);
      expect(saved.enabled).toBe(true);
      utils.unmount();
    },
  );
});

describe('R9-806 — an hour change that fails', () => {
  // The handler shows the new hour before the call: if the save fails, the
  // disk keeps the old hour and the chip must come back to it. Every write
  // fails (multiSet and setItem), whichever one `update*Hour` uses.
  it.each(ROWS)(
    '$type: the save of the new hour fails -> one warning, no success, the chip shows the saved hour',
    async row => {
      await mockAsyncStorage.setItem(row.key, 'true');
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      const before = await row.read();
      expect(before.hour).not.toBe(7);
      failStorage('multiSet');
      failStorage('setItem');

      const outcome = fire(utils.getByLabelText('07:00'), 'press');
      await settle();
      restoreStorage();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[t.enableFailed]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalledTimes(1);
      const saved = await expectRowShowsDisk(utils, row);
      expect(saved.hour).toBe(before.hour);
      utils.unmount();
    },
  );

  it.each(ROWS)(
    '$type: the new hour fails to schedule mid-window -> one warning, no success, the row shows the disk (OFF, R9-816), busy released',
    async row => {
      await mockAsyncStorage.setItem(row.key, 'true');
      const utils = render(<NotificationsSettings />);
      await openModal(utils);
      mockScheduleCalls = 0;
      mockFailOnCall = 5;

      const outcome = fire(utils.getByLabelText('07:00'), 'press');
      await settle();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[t.enableFailed]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      const saved = await expectRowShowsDisk(utils, row);
      // R9-816 (S205): the half window is cancelled and the switch saved
      // OFF, as a failed ON; the new hour stays saved.
      expect(saved).toEqual({enabled: false, hour: 7});
      expect(ofType(row.type)).toBe(0);

      // busy was released: the switch turns ON again, at the saved hour.
      mockFailOnCall = 0;
      const second = fire(utils.getByLabelText(row.label), 'valueChange', true);
      await settle();
      expect(await second).toBe('resolved');
      expect(mockToast.success.mock.calls).toEqual([[row.onToast]]);
      expect(selectedHours(utils)).toEqual(['07:00']);
      utils.unmount();
    },
  );
});

describe('R9-806 — controls: what already worked keeps its single toast', () => {
  it.each(ROWS)(
    '$type: an ON that succeeds -> its success toast, no warning',
    async row => {
      const utils = render(<NotificationsSettings />);
      await openModal(utils);

      const outcome = fire(
        utils.getByLabelText(row.label),
        'valueChange',
        true,
      );
      await settle();

      expect(await outcome).toBe('resolved');
      expect(mockToast.success.mock.calls).toEqual([[row.onToast]]);
      expect(mockToast.warning).not.toHaveBeenCalled();
      expect(loggerError).not.toHaveBeenCalled();
      expect(ofType(row.type)).toBeGreaterThanOrEqual(13);
      await expectRowShowsDisk(utils, row);
      utils.unmount();
    },
  );

  it.each(ROWS)(
    '$type: an OFF that succeeds -> its success toast, no warning',
    async row => {
      await row.turnOn();
      const utils = render(<NotificationsSettings />);
      await openModal(utils);

      fireEvent(utils.getByLabelText(row.label), 'valueChange', false);
      await settle();

      expect(mockToast.success.mock.calls).toEqual([[row.offToast]]);
      expect(mockToast.warning).not.toHaveBeenCalled();
      expect(ofType(row.type)).toBe(0);
      await expectRowShowsDisk(utils, row);
      utils.unmount();
    },
  );

  it.each(ROWS)(
    '$type: the permission denied -> its usual warning only, not the failure one',
    async row => {
      mockPermission = {granted: false, canAskAgain: false};
      const utils = render(<NotificationsSettings />);
      await openModal(utils);

      const outcome = fire(
        utils.getByLabelText(row.label),
        'valueChange',
        true,
      );
      await settle();

      expect(await outcome).toBe('resolved');
      expect(mockToast.warning.mock.calls).toEqual([[row.deniedToast]]);
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(loggerError).not.toHaveBeenCalled();
      expect(utils.getByLabelText(row.label).props.value).toBe(false);
      utils.unmount();
    },
  );
});
