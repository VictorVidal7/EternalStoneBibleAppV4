/**
 * R9-816 (S205, dN) — the six update*Hour save ON with the new hour and
 * queue a schedule of the whole window at that hour. When that schedule
 * failed half-way (the native scheduler threw on its call #5), the first
 * reminders stayed scheduled at the new hour, with the switch saved ON, until
 * the next refresh brought the rest.
 *
 * Now the hour change cleans up as a failed ON does (R9-787, R9-795): the
 * reminders of its type are cancelled and the switch is saved OFF; the new
 * hour stays saved. The screen (R9-806) re-reads the disk: OFF, one warning.
 * With another hour change of the same type pending (R9-802), the switch is
 * not saved OFF: that change's window comes right behind.
 *
 * Pinned next to it, as controls: a good hour change; an ON that comes after
 * the failed change wins; an hour change pending in ANOTHER type does not
 * keep this type's switch ON.
 *
 * Real producer: the real NotificationService. Only the boundaries are
 * simulated, as in notificationHourDuringEnableR9802: expo-notifications as a
 * stateful store (its scheduling can be made to throw on the Nth call of one
 * type), AsyncStorage's official mock, and bibleDB.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

interface StoredNotification {
  identifier: string;
  content: {data: {type: string}};
  /** Hour of the trigger date. */
  hour: number;
}
const mockStore = new Map<string, StoredNotification>();
let mockNextId = 0;
/** Schedule calls so far, per reminder type. */
const mockCalls = new Map<string, number>();
/** The schedule call number `onCall` of `type` throws. */
let mockFail: {type: string; onCall: number} | null = null;
let mockPermission: 'granted' | 'revoked' | 'throws' = 'granted';
const mockTick = () => new Promise<void>(resolve => setImmediate(resolve));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: async () => {
    await mockTick();
  },
  scheduleNotificationAsync: async (arg: {
    content: StoredNotification['content'];
    trigger: {date: Date};
  }) => {
    await mockTick();
    const type = arg.content.data.type;
    const call = (mockCalls.get(type) ?? 0) + 1;
    mockCalls.set(type, call);
    if (mockFail && mockFail.type === type && mockFail.onCall === call) {
      throw new Error('native scheduling failed');
    }
    const identifier = `n${mockNextId++}`;
    mockStore.set(identifier, {
      identifier,
      content: arg.content,
      hour: arg.trigger.date.getHours(),
    });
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
    if (mockPermission === 'throws') throw new Error('permission read failed');
    return {granted: mockPermission === 'granted', canAskAgain: true};
  },
  requestPermissionsAsync: async () => ({
    granted: mockPermission === 'granted',
  }),
  AndroidImportance: {DEFAULT: 3},
  SchedulableTriggerInputTypes: {DATE: 'date'},
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => undefined,
    getVerse: async () => ({text: 'texto WEB'}),
  },
}));

import {
  refreshDailyVerseNotifications,
  refreshDevotionReminders,
  refreshMemoryReminders,
  refreshPrayerReminders,
  refreshPropheticReminders,
  refreshSabiasQueReminders,
  setDailyVerseEnabled,
  setDevotionReminderEnabled,
  setMemoryReminderEnabled,
  setPrayerReminderEnabled,
  setPropheticReminderEnabled,
  setSabiasQueReminderEnabled,
  updateDailyVerseHour,
  updateDevotionReminderHour,
  updateMemoryReminderHour,
  updatePrayerReminderHour,
  updatePropheticReminderHour,
  updateSabiasQueReminderHour,
} from '../src/lib/notifications/NotificationService';

const OPTS = {hour: 8, language: 'es' as const};
const DAILY = {...OPTS, version: 'WEB'};
const NEW_HOUR = 10;
const LATER_HOUR = 11;

interface Reminder {
  type: string;
  enabledKey: string;
  hourKey: string;
  /** The switch, at the old hour (8), as a screen that still shows it. */
  turn: (enabled: boolean) => Promise<boolean>;
  refresh: () => Promise<void>;
  changeHour: (hour: number) => Promise<boolean>;
}

const REMINDERS: Reminder[] = [
  {
    type: 'daily-verse',
    enabledKey: '@daily_notifications_enabled',
    hourKey: '@daily_notifications_hour',
    turn: enabled => setDailyVerseEnabled(enabled, DAILY),
    refresh: () =>
      refreshDailyVerseNotifications({language: 'es', version: 'WEB'}),
    changeHour: hour =>
      updateDailyVerseHour({hour, language: 'es', version: 'WEB'}),
  },
  {
    type: 'memory-reminder',
    enabledKey: '@memory_reminder_enabled',
    hourKey: '@memory_reminder_hour',
    turn: enabled => setMemoryReminderEnabled(enabled, OPTS),
    refresh: () => refreshMemoryReminders({language: 'es'}),
    changeHour: hour => updateMemoryReminderHour({hour, language: 'es'}),
  },
  {
    type: 'prayer-reminder',
    enabledKey: '@prayer_reminder_enabled',
    hourKey: '@prayer_reminder_hour',
    turn: enabled => setPrayerReminderEnabled(enabled, OPTS),
    refresh: () => refreshPrayerReminders({language: 'es'}),
    changeHour: hour => updatePrayerReminderHour({hour, language: 'es'}),
  },
  {
    type: 'devotion-reminder',
    enabledKey: '@devotion_reminder_enabled',
    hourKey: '@devotion_reminder_hour',
    turn: enabled => setDevotionReminderEnabled(enabled, OPTS),
    refresh: () => refreshDevotionReminders({language: 'es'}),
    changeHour: hour => updateDevotionReminderHour({hour, language: 'es'}),
  },
  {
    type: 'prophecy-daily',
    enabledKey: '@prophecy_reminder_enabled',
    hourKey: '@prophecy_reminder_hour',
    turn: enabled => setPropheticReminderEnabled(enabled, OPTS),
    refresh: () => refreshPropheticReminders({language: 'es'}),
    changeHour: hour => updatePropheticReminderHour({hour, language: 'es'}),
  },
  {
    type: 'sabias-que-reminder',
    enabledKey: '@sabias_que_reminder_enabled',
    hourKey: '@sabias_que_reminder_hour',
    turn: enabled => setSabiasQueReminderEnabled(enabled, OPTS),
    refresh: () => refreshSabiasQueReminders({language: 'es'}),
    changeHour: hour => updateSabiasQueReminderHour({hour, language: 'es'}),
  },
];
const ROWS: [string, Reminder][] = REMINDERS.map(r => [r.type, r]);

const FAILED = 'rejected(native scheduling failed)';

const ofType = (type: string) =>
  [...mockStore.values()].filter(n => n.content.data.type === type);
const calls = (type: string) => mockCalls.get(type) ?? 0;

/** How a call ended. The handler is attached at once: nothing is left unhandled. */
function outcome(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    value => `resolved(${String(value)})`,
    error => `rejected(${(error as Error).message})`,
  );
}

/**
 * Lets every task still in the queues finish. Each mocked native call waits
 * one tick; 300 is far above the longest chain here (three whole windows).
 */
async function drainQueues(): Promise<void> {
  for (let i = 0; i < 300; i++) await mockTick();
}

/** The switch saved ON at `hour`, with a whole window, all of it at `hour`. */
async function expectOnWithWindowAt(r: Reminder, hour: number): Promise<void> {
  expect(await AsyncStorage.getItem(r.enabledKey)).toBe('true');
  expect(await AsyncStorage.getItem(r.hourKey)).toBe(String(hour));
  const window = ofType(r.type);
  expect(window.length).toBeGreaterThanOrEqual(13);
  expect([...new Set(window.map(n => n.hour))]).toEqual([hour]);
}

/** The switch saved OFF at `hour`, with nothing of the type scheduled. */
async function expectOffWithNothingAt(
  r: Reminder,
  hour: number,
): Promise<void> {
  expect(await AsyncStorage.getItem(r.enabledKey)).toBe('false');
  expect(await AsyncStorage.getItem(r.hourKey)).toBe(String(hour));
  expect(ofType(r.type)).toHaveLength(0);
}

/** A first, good ON at 08:00. Returns the size of its window. */
async function turnOnWithWindow(r: Reminder): Promise<number> {
  await expect(r.turn(true)).resolves.toBe(true);
  const windowSize = calls(r.type);
  expect(windowSize).toBeGreaterThanOrEqual(13);
  return windowSize;
}

beforeEach(async () => {
  await drainQueues();
  mockStore.clear();
  mockNextId = 0;
  mockCalls.clear();
  mockFail = null;
  mockPermission = 'granted';
  await AsyncStorage.clear();
});

describe('R9-816 — an hour change whose schedule fails leaves no partial window: OFF, nothing scheduled, the new hour saved', () => {
  it.each(ROWS)(
    '%s: the switch ON with its window at 08:00; the new hour fails on its call #5',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};

      expect(await outcome(r.changeHour(NEW_HOUR))).toBe(FAILED);
      await drainQueues();
      // It used to leave 4 reminders at 10:00 with the switch ON.
      await expectOffWithNothingAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOffWithNothingAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: the new hour fails on its very first call',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 1};

      expect(await outcome(r.changeHour(NEW_HOUR))).toBe(FAILED);
      await drainQueues();
      // It used to leave the switch ON with nothing until the next refresh.
      await expectOffWithNothingAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOffWithNothingAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: two hour changes in a row; the first fails on its call #5: the second one’s ON and window stay (R9-802)',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const first = outcome(r.changeHour(NEW_HOUR));
      const second = outcome(r.changeHour(LATER_HOUR));

      expect(await first).toBe(FAILED);
      expect(await second).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, LATER_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, LATER_HOUR);
    },
  );
});

describe('R9-816 — controls', () => {
  it.each(ROWS)(
    '%s: a good hour change: ON, its whole window at the new hour',
    async (_type, r) => {
      await turnOnWithWindow(r);

      expect(await outcome(r.changeHour(NEW_HOUR))).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: an ON that comes right after the failed hour change wins: ON, its window at its own hour',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      // The hour change is scheduling: the ON queues behind it.
      while (calls(r.type) < windowSize + 2) await mockTick();
      const on = outcome(r.turn(true));

      expect(await hourChange).toBe(FAILED);
      expect(await on).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, 8);
    },
  );

  it.each(ROWS)(
    '%s: an hour change pending in ANOTHER type does not keep this type’s switch ON',
    async (_type, r) => {
      const other = REMINDERS[(REMINDERS.indexOf(r) + 1) % REMINDERS.length];
      const windowSize = await turnOnWithWindow(r);
      const otherWindowSize = await turnOnWithWindow(other);
      // The other type: a good repeated ON in flight, its hour change behind.
      const otherOn = outcome(other.turn(true));
      const otherHourChange = outcome(other.changeHour(NEW_HOUR));
      mockFail = {type: r.type, onCall: windowSize + 5};
      const hourChange = outcome(r.changeHour(LATER_HOUR));

      expect(await hourChange).toBe(FAILED);
      // The other type's ON is still scheduling: its hour change is pending.
      expect(calls(other.type)).toBeLessThan(2 * otherWindowSize);
      await expectOffWithNothingAt(r, LATER_HOUR);

      expect(await otherOn).toBe('resolved(true)');
      expect(await otherHourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOffWithNothingAt(r, LATER_HOUR);
      expect(await AsyncStorage.getItem(other.enabledKey)).toBe('true');
      expect(ofType(other.type).length).toBeGreaterThanOrEqual(13);
    },
  );
});
