/**
 * R9-802 (S204, dN2) — an ON that fails half-way cancels its type and saves
 * the switch OFF (R9-787, R9-795). The six update*Hour save ON outside the
 * type's queue and queue their schedule. With an hour change made while that
 * ON was in flight, the ON's cleanup saved OFF over the hour change's ON,
 * and the hour change then scheduled its whole window: the switch OFF with
 * 13 reminders, which the next refresh cancelled with the screen showing ON.
 *
 * Now the failed ON leaves the switch alone while an hour change of its type
 * is pending (from its first line until its schedule starts in the queue):
 * the switch stays ON, with the hour change's window, and a refresh keeps it.
 *
 * Pinned next to it, as controls that must not move:
 * - an OFF that comes after the hour change still wins (H3 of the S202
 *   matrix: no ON fails; and the same with an ON that fails);
 * - an hour change that already gave up, one of ANOTHER type, or one that has
 *   finished, does not keep a failed ON's switch ON (R9-795).
 *
 * Real producer: the real NotificationService. Only the boundaries are
 * simulated, as in notificationEnableFailLeftoversR9787: expo-notifications
 * as a stateful store (its scheduling can be made to throw on the Nth call
 * of one type, its permission can be changed), AsyncStorage's official mock,
 * and bibleDB.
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

const ON_FAILED = 'rejected(native scheduling failed)';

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

async function ticks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await mockTick();
}

/** The switch saved ON at `hour`, with a whole window, all of it at `hour`. */
async function expectOnWithWindowAt(r: Reminder, hour: number): Promise<void> {
  expect(await AsyncStorage.getItem(r.enabledKey)).toBe('true');
  expect(await AsyncStorage.getItem(r.hourKey)).toBe(String(hour));
  const window = ofType(r.type);
  expect(window.length).toBeGreaterThanOrEqual(13);
  expect([...new Set(window.map(n => n.hour))]).toEqual([hour]);
}

/** The switch saved OFF, with nothing of the type scheduled. */
async function expectOffWithNothing(r: Reminder): Promise<void> {
  expect(await AsyncStorage.getItem(r.enabledKey)).toBe('false');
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

describe('R9-802 — an hour change made while an ON that fails is in flight keeps the switch ON, with its window', () => {
  it.each(ROWS)(
    '%s (G): the switch saved ON, a repeated ON fails on its call #5, the hour changes in between',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);

      // The next refresh keeps the window (it used to cancel all of it).
      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s (G1): no switch saved, the first ON fails on its call #5, the hour changes in between',
    async (_type, r) => {
      mockFail = {type: r.type, onCall: 5};
      const on = outcome(r.turn(true));
      while (calls(r.type) < 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: the hour change saved ON just BEFORE the ON that fails began, and queued its schedule behind it',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      // Same turn: the hour change saves first; the ON is queued first.
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      const on = outcome(r.turn(true));

      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      // The failed call #5 was the ON's: the hour change came after it.
      expect(calls(r.type)).toBeGreaterThanOrEqual(windowSize + 5 + 13);
      await expectOnWithWindowAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: both wait behind a refresh in flight (refresh, the ON that fails, the hour change)',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      const refreshing = r.refresh();
      while (calls(r.type) < windowSize + 2) await mockTick();
      // The refresh ends at call 2 x window; the ON fails on its own #5.
      mockFail = {type: r.type, onCall: 2 * windowSize + 5};
      const on = outcome(r.turn(true));
      await ticks(3);
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      expect(calls(r.type)).toBeLessThan(2 * windowSize);

      await refreshing;
      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: the hour change finds the permission revoked: its ON stays saved, nothing is scheduled, and the window comes back with the permission (R9-745)',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      mockPermission = 'revoked';
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(false)');
      await drainQueues();
      expect(await AsyncStorage.getItem(r.enabledKey)).toBe('true');
      expect(await AsyncStorage.getItem(r.hourKey)).toBe(String(NEW_HOUR));
      expect(ofType(r.type)).toHaveLength(0);

      await r.refresh();
      await drainQueues();
      expect(await AsyncStorage.getItem(r.enabledKey)).toBe('true');
      expect(ofType(r.type)).toHaveLength(0);

      mockPermission = 'granted';
      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );
});

describe('R9-802 — controls: an OFF that comes after the hour change still wins', () => {
  it.each(ROWS)(
    '%s (H3): a refresh in flight, the hour changes, 6 ticks later OFF: the switch OFF with nothing, and a refresh brings nothing back',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      const refreshing = r.refresh();
      while (calls(r.type) < windowSize + 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      await ticks(6);
      // The refresh is still scheduling: the hour change waits behind it.
      expect(calls(r.type)).toBeLessThan(2 * windowSize);
      const off = outcome(r.turn(false));

      await refreshing;
      expect(await hourChange).toBe('resolved(true)');
      expect(await off).toBe('resolved(true)');
      await drainQueues();
      await expectOffWithNothing(r);

      await r.refresh();
      await drainQueues();
      await expectOffWithNothing(r);
    },
  );

  it.each(ROWS)(
    '%s: an ON that fails in flight, the hour changes, 6 ticks later OFF: the switch OFF with nothing',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 12};
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      await ticks(6);
      // The ON has not failed yet.
      expect(calls(r.type)).toBeLessThan(windowSize + 12);
      const off = outcome(r.turn(false));

      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      expect(await off).toBe('resolved(true)');
      await drainQueues();
      await expectOffWithNothing(r);

      await r.refresh();
      await drainQueues();
      await expectOffWithNothing(r);
    },
  );
});

describe('R9-802 — controls: only a PENDING hour change of the SAME type keeps a failed ON’s switch (R9-795)', () => {
  it.each(ROWS)(
    '%s: the hour change gave up (the permission read failed) before the ON failed: the switch OFF with nothing',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      mockPermission = 'throws';
      // Saves ON with the new hour, schedules nothing, and is over.
      await expect(r.changeHour(NEW_HOUR)).resolves.toBe(false);
      expect(calls(r.type)).toBeLessThan(windowSize + 5);

      expect(await on).toBe(ON_FAILED);
      await drainQueues();
      await expectOffWithNothing(r);

      mockPermission = 'granted';
      await r.refresh();
      await drainQueues();
      await expectOffWithNothing(r);
    },
  );

  it.each(ROWS)(
    '%s: after a whole hour change, a repeated ON that fails on its own leaves the switch OFF with nothing',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      mockFail = {type: r.type, onCall: windowSize + 5};
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      expect(await on).toBe(ON_FAILED);
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);

      // Nothing is pending any more.
      mockFail = {type: r.type, onCall: calls(r.type) + 5};
      await expect(r.turn(true)).rejects.toThrow('native scheduling failed');
      await drainQueues();
      await expectOffWithNothing(r);

      await r.refresh();
      await drainQueues();
      await expectOffWithNothing(r);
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
      const on = outcome(r.turn(true));

      expect(await on).toBe(ON_FAILED);
      // The other type's ON is still scheduling: its hour change is pending.
      expect(calls(other.type)).toBeLessThan(2 * otherWindowSize);
      await expectOffWithNothing(r);

      expect(await otherOn).toBe('resolved(true)');
      expect(await otherHourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOffWithNothing(r);
      expect(await AsyncStorage.getItem(other.enabledKey)).toBe('true');
      expect(ofType(other.type).length).toBeGreaterThanOrEqual(13);
    },
  );
});
