/**
 * R9-820 (S205, dN) — a good ON saves its switch and its hour (the hour the
 * screen showed when it was touched) at the end of its task in the type's
 * queue. An hour change made while that ON was in flight saves ON with the
 * new hour outside the queue and queues its schedule behind the ON. The ON
 * then saved its old hour over the new one: the window at the new hour (10),
 * the saved hour at the old one (8), and the next refresh moved the window
 * back to 8, so the hour change was lost.
 *
 * Now the hour change saves its hour again (only the hour) inside its own
 * task, right before its schedule: the window and the saved hour agree, and a
 * refresh keeps the window there. The ON still saves its switch and its hour.
 * (Round 2: the first fix, an ON that skipped its hour while an hour change
 * was pending, lost the ON's hour when that change then gave up: its save
 * failed late. Those rows are pinned below.)
 *
 * Pinned next to it, as controls: a lone ON saves its hour; an ON after an
 * hour change that has finished saves its own hour (the last one wins); an
 * hour change pending in ANOTHER type does not stop this type's ON from
 * saving its hour; an hour change whose save fails late, while an ON is in
 * flight, leaves the ON's hour saved with its window.
 *
 * Real producer: the real NotificationService. Only the boundaries are
 * simulated, as in notificationHourDuringEnableR9802: expo-notifications as a
 * stateful store, AsyncStorage's official mock, and bibleDB.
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

describe('R9-820 — a good ON does not save its old hour over an hour change made while it was in flight', () => {
  it.each(ROWS)(
    '%s (G8): a repeated ON in flight, the hour changes in between: ON with the window and the saved hour at 10, and a refresh keeps them',
    async (_type, r) => {
      const windowSize = await turnOnWithWindow(r);
      const on = outcome(r.turn(true));
      while (calls(r.type) < windowSize + 2) await mockTick();
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe('resolved(true)');
      expect(await hourChange).toBe('resolved(true)');
      await drainQueues();
      // It used to save 08 over the 10, with the window at 10.
      await expectOnWithWindowAt(r, NEW_HOUR);

      // The next refresh keeps the window at 10 (it used to move it to 08).
      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );

  it.each(ROWS)(
    '%s: the same turn, the hour change first and the ON queued ahead of its schedule: ON at 10',
    async (_type, r) => {
      await turnOnWithWindow(r);
      const hourChange = outcome(r.changeHour(NEW_HOUR));
      const on = outcome(r.turn(true));

      expect(await hourChange).toBe('resolved(true)');
      expect(await on).toBe('resolved(true)');
      await drainQueues();
      // The ON ran first (queued ahead), the hour change's window after it.
      await expectOnWithWindowAt(r, NEW_HOUR);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);
    },
  );
});

describe('R9-820 — controls: an ON with no hour change of its type pending saves its own hour', () => {
  it.each(ROWS)('%s: a lone ON saves its hour', async (_type, r) => {
    await AsyncStorage.setItem(r.hourKey, '15');

    expect(await outcome(r.turn(true))).toBe('resolved(true)');
    await drainQueues();
    await expectOnWithWindowAt(r, 8);
  });

  it.each(ROWS)(
    '%s: an ON after an hour change that has finished saves its own hour (the last one wins)',
    async (_type, r) => {
      await turnOnWithWindow(r);
      expect(await outcome(r.changeHour(NEW_HOUR))).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, NEW_HOUR);

      expect(await outcome(r.turn(true))).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, 8);
    },
  );

  it.each(ROWS)(
    '%s: an hour change pending in ANOTHER type does not stop this ON from saving its hour',
    async (_type, r) => {
      const other = REMINDERS[(REMINDERS.indexOf(r) + 1) % REMINDERS.length];
      const otherWindowSize = await turnOnWithWindow(other);
      await AsyncStorage.setItem(r.hourKey, '15');
      // The other type: a good repeated ON in flight, its hour change behind.
      const otherOn = outcome(other.turn(true));
      const otherHourChange = outcome(other.changeHour(NEW_HOUR));
      const on = outcome(r.turn(true));

      expect(await on).toBe('resolved(true)');
      // The other type's ON is still scheduling: its hour change is pending.
      expect(calls(other.type)).toBeLessThan(2 * otherWindowSize);
      expect(await AsyncStorage.getItem(r.hourKey)).toBe('8');

      expect(await otherOn).toBe('resolved(true)');
      expect(await otherHourChange).toBe('resolved(true)');
      await drainQueues();
      await expectOnWithWindowAt(r, 8);
      await expectOnWithWindowAt(other, NEW_HOUR);
    },
  );
});

/**
 * The next hour change's save (a multiSet) is slower than a whole window and
 * then fails: the change gives up while the ON is in flight.
 */
function failNextSaveLate(): void {
  (AsyncStorage.multiSet as jest.Mock).mockImplementationOnce(async () => {
    for (let i = 0; i < 60; i++) await mockTick();
    throw new Error('multiSet failed');
  });
}

describe('R9-820 — controls: an hour change that gives up late leaves the ON’s hour with its window', () => {
  it.each(ROWS)(
    '%s: no hour saved; a first ON at 08 in flight; the hour change’s save fails late: ON with the window and the saved hour at 08',
    async (_type, r) => {
      const on = outcome(r.turn(true));
      while (calls(r.type) < 2) await mockTick();
      failNextSaveLate();
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe('resolved(true)');
      expect(await hourChange).toBe('rejected(multiSet failed)');
      await drainQueues();
      await expectOnWithWindowAt(r, 8);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, 8);
    },
  );

  it.each(ROWS)(
    '%s: the hour saved at 09; an ON at 08 (a screen that still shows 08) in flight; the hour change’s save fails late: ON at 08',
    async (_type, r) => {
      await AsyncStorage.setItem(r.hourKey, '9');
      const on = outcome(r.turn(true));
      while (calls(r.type) < 2) await mockTick();
      failNextSaveLate();
      const hourChange = outcome(r.changeHour(NEW_HOUR));

      expect(await on).toBe('resolved(true)');
      expect(await hourChange).toBe('rejected(multiSet failed)');
      await drainQueues();
      await expectOnWithWindowAt(r, 8);

      await r.refresh();
      await drainQueues();
      await expectOnWithWindowAt(r, 8);
    },
  );
});
