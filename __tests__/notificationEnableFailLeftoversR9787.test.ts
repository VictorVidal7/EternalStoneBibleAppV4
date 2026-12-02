/**
 * R9-787 (S201, dN3) — an ON whose scheduling throws half-way saves nothing
 * (R9-770, pinned by R9-779), but it left the reminders it had already
 * scheduled. The refreshes returned early with the switch OFF without
 * cancelling, so up to 4 reminders could fire with the switch OFF, until the
 * user turned it ON and OFF again. Same in the six types.
 *
 * Two pieces, each pinned on its own:
 * 1. The failed ON cancels, in its own queue task, what it had scheduled of
 *    ITS type before rejecting (checked right after the ON, no refresh).
 * 2. A refresh that reads the switch OFF clears that type's leftovers (seeded
 *    straight into the store: an ON killed half-way, an older version). It
 *    re-reads the switch inside the type's queue, so an ON in flight keeps
 *    its window. A failed storage read (the getters say OFF) cancels nothing.
 * Another type's reminder survives both.
 *
 * Real producer: the real NotificationService. Only the boundaries are
 * simulated: expo-notifications as a stateful store whose scheduling can be
 * made to throw on its Nth call, AsyncStorage's official mock, and bibleDB.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

interface StoredNotification {
  identifier: string;
  content: {data: {type: string}};
  /** Hour of the trigger date (seeded leftovers have none). */
  hour?: number;
}
const mockStore = new Map<string, StoredNotification>();
let mockNextId = 0;
let mockScheduleCalls = 0;
/** 0 = never fails; N = the Nth schedule call of the test throws. */
let mockFailOnCall = 0;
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
    mockScheduleCalls++;
    if (mockScheduleCalls === mockFailOnCall) {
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
  getPermissionsAsync: async () => ({granted: true, canAskAgain: true}),
  requestPermissionsAsync: async () => ({granted: true}),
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
} from '../src/lib/notifications/NotificationService';

const OPTS = {hour: 8, language: 'es' as const};

/** [type, raw enabled key, turn ON, refresh] */
const TYPES: [string, string, () => Promise<boolean>, () => Promise<void>][] = [
  [
    'daily-verse',
    '@daily_notifications_enabled',
    () => setDailyVerseEnabled(true, {...OPTS, version: 'WEB'}),
    () => refreshDailyVerseNotifications({language: 'es', version: 'WEB'}),
  ],
  [
    'memory-reminder',
    '@memory_reminder_enabled',
    () => setMemoryReminderEnabled(true, OPTS),
    () => refreshMemoryReminders({language: 'es'}),
  ],
  [
    'prayer-reminder',
    '@prayer_reminder_enabled',
    () => setPrayerReminderEnabled(true, OPTS),
    () => refreshPrayerReminders({language: 'es'}),
  ],
  [
    'devotion-reminder',
    '@devotion_reminder_enabled',
    () => setDevotionReminderEnabled(true, OPTS),
    () => refreshDevotionReminders({language: 'es'}),
  ],
  [
    'prophecy-daily',
    '@prophecy_reminder_enabled',
    () => setPropheticReminderEnabled(true, OPTS),
    () => refreshPropheticReminders({language: 'es'}),
  ],
  [
    'sabias-que-reminder',
    '@sabias_que_reminder_enabled',
    () => setSabiasQueReminderEnabled(true, OPTS),
    () => refreshSabiasQueReminders({language: 'es'}),
  ],
];

const OTHER_TYPE = 'some-other-type';

const ofType = (type: string) =>
  [...mockStore.values()].filter(n => n.content.data.type === type);

function seed(type: string, count: number): void {
  for (let i = 0; i < count; i++) {
    const identifier = `seed-${type}-${i}`;
    mockStore.set(identifier, {identifier, content: {data: {type}}});
  }
}

/**
 * Lets every task still in a type's queue finish. Not a queued task of the
 * type: the only exported ones schedule, which would hide a stray cancel.
 * Each mocked native call waits one tick; 200 is far above a whole window.
 */
async function drainQueues(): Promise<void> {
  for (let i = 0; i < 200; i++) await mockTick();
}

beforeEach(async () => {
  mockStore.clear();
  mockNextId = 0;
  mockScheduleCalls = 0;
  mockFailOnCall = 0;
  await AsyncStorage.clear();
});

describe('R9-787 — a failed ON leaves nothing of its type scheduled', () => {
  it.each(TYPES)(
    '%s: the schedule call #5 throws; right after the ON, 0 reminders of the type (another type kept)',
    async (type, enabledKey, turnOn) => {
      seed(OTHER_TYPE, 2);
      mockFailOnCall = 5;
      await expect(turnOn()).rejects.toThrow('native scheduling failed');
      expect(mockScheduleCalls).toBe(5);
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
      expect(ofType(type)).toHaveLength(0);
      expect(ofType(OTHER_TYPE)).toHaveLength(2);
    },
  );

  it.each(TYPES)(
    '%s: a second ON queued behind the failed one keeps its whole window and saves ON',
    async (type, enabledKey, turnOn) => {
      mockFailOnCall = 5;
      const first = turnOn();
      const second = turnOn();
      await expect(first).rejects.toThrow('native scheduling failed');
      await expect(second).resolves.toBe(true);
      // Count only once the queue has drained: a cleanup queued behind the
      // second ON (instead of run inside the failed task) would land after it.
      await drainQueues();
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
    },
  );
});

describe('R9-787 — a refresh with the switch OFF clears that type', () => {
  it.each(TYPES)(
    '%s: leftovers with no saved switch are cancelled (another type kept)',
    async (type, _enabledKey, _turnOn, refresh) => {
      seed(type, 3);
      seed(OTHER_TYPE, 2);
      await refresh();
      expect(ofType(type)).toHaveLength(0);
      expect(ofType(OTHER_TYPE)).toHaveLength(2);
      expect(mockScheduleCalls).toBe(0);
    },
  );

  it.each(TYPES)(
    '%s: leftovers with the switch saved OFF are cancelled',
    async (type, enabledKey, _turnOn, refresh) => {
      await AsyncStorage.setItem(enabledKey, 'false');
      seed(type, 3);
      await refresh();
      expect(ofType(type)).toHaveLength(0);
      expect(mockScheduleCalls).toBe(0);
    },
  );

  it.each(TYPES)(
    '%s: a refresh that read OFF while an ON was scheduling does not cancel that ON',
    async (type, enabledKey, turnOn, refresh) => {
      const on = turnOn();
      // The ON's queue task is half-way through its window: nothing saved.
      while (mockScheduleCalls < 2) await mockTick();
      expect(await AsyncStorage.getItem(enabledKey)).toBeNull();
      const refreshing = refresh();
      await expect(on).resolves.toBe(true);
      await refreshing;
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
    },
  );

  it.each(TYPES)(
    '%s: with the switch ON and the storage read failing, the refresh keeps the window and resolves',
    async (type, enabledKey, turnOn, refresh) => {
      await expect(turnOn()).resolves.toBe(true);
      const before = ofType(type).length;
      expect(before).toBeGreaterThanOrEqual(13);
      // The getters turn a failed read into OFF; that is not a real OFF.
      const getItem = AsyncStorage.getItem as jest.Mock;
      const realGetItem = getItem.getMockImplementation();
      getItem.mockImplementation(async () => {
        throw new Error('storage read failed');
      });
      try {
        await expect(refresh()).resolves.toBeUndefined();
      } finally {
        getItem.mockImplementation(realGetItem);
      }
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type)).toHaveLength(before);
    },
  );
});

/**
 * R9-795 (S202, dN4) — a repeated ON (the switch already saved ON) that
 * failed half-way left the switch ON with nothing scheduled; the next refresh
 * brought the window back while the screen kept showing OFF (the screen's
 * real paths: remounted with an ON in flight, or its read at mount failed;
 * measured in S202-sondas/dN4-sonda-pantalla). A failed ON now saves OFF.
 * Service level: through the screen, jest fails the test on the toggle
 * handler's unhandled rejection.
 */
describe('R9-795 — a failed repeated ON leaves the switch OFF', () => {
  it.each(TYPES)(
    '%s: ON saved, a second ON fails at its call #5: switch not ON, a refresh schedules nothing',
    async (type, enabledKey, turnOn, refresh) => {
      await expect(turnOn()).resolves.toBe(true);
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
      mockFailOnCall = mockScheduleCalls + 5;
      await expect(turnOn()).rejects.toThrow('native scheduling failed');
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
      expect(ofType(type)).toHaveLength(0);
      const calls = mockScheduleCalls;
      await refresh();
      await drainQueues();
      expect(mockScheduleCalls).toBe(calls);
      expect(ofType(type)).toHaveLength(0);
    },
  );

  it.each(TYPES)(
    '%s: two overlapping ONs, the second fails at its call #5: switch not ON, a refresh schedules nothing',
    async (type, enabledKey, turnOn, refresh) => {
      // One whole window of this type, now (13 or 14 by the hour).
      await turnOn();
      const windowCalls = mockScheduleCalls;
      mockStore.clear();
      mockScheduleCalls = 0;
      await AsyncStorage.clear();
      mockFailOnCall = windowCalls + 5;
      const first = turnOn();
      const second = turnOn();
      await expect(first).resolves.toBe(true);
      await expect(second).rejects.toThrow('native scheduling failed');
      await drainQueues();
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
      expect(ofType(type)).toHaveLength(0);
      await refresh();
      await drainQueues();
      expect(ofType(type)).toHaveLength(0);
    },
  );

  it.each(TYPES)(
    '%s: a failed ON saves OFF only in its own switch: the other five switches stay ON',
    async (_type, enabledKey, turnOn) => {
      const others = TYPES.map(([, key]) => key).filter(k => k !== enabledKey);
      expect(others).toHaveLength(5);
      for (const key of others) await AsyncStorage.setItem(key, 'true');
      mockFailOnCall = 5;
      await expect(turnOn()).rejects.toThrow('native scheduling failed');
      for (const key of others) {
        expect([key, await AsyncStorage.getItem(key)]).toEqual([key, 'true']);
      }
      expect(await AsyncStorage.getItem(enabledKey)).toBe('false');
    },
  );

  it.each(TYPES)(
    '%s: the write of OFF also fails: the ON still rejects with its own error and cancels',
    async (type, enabledKey, turnOn) => {
      await expect(turnOn()).resolves.toBe(true);
      mockFailOnCall = mockScheduleCalls + 5;
      const setItem = AsyncStorage.setItem as jest.Mock;
      const realSetItem = setItem.getMockImplementation()!;
      setItem.mockImplementation(async () => {
        throw new Error('storage write failed');
      });
      try {
        await expect(turnOn()).rejects.toThrow('native scheduling failed');
      } finally {
        setItem.mockImplementation(realSetItem);
      }
      expect(ofType(type)).toHaveLength(0);
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
    },
  );
});

/**
 * R9-796 (S202, dN4) — when the ON's save failed after a whole window was
 * scheduled, the ON rejected with that window scheduled and the switch not
 * saved ON (the screen kept showing OFF) until the next refresh. The save now
 * runs inside the ON's try: a failed save cancels like a failed schedule.
 */
describe('R9-796 — a failed save of ON leaves nothing of its type scheduled', () => {
  function failNextSave(): void {
    (AsyncStorage.multiSet as jest.Mock).mockImplementationOnce(async () => {
      throw new Error('storage write failed');
    });
  }

  it.each(TYPES)(
    '%s: first ON, the save fails: right after the ON, 0 reminders of the type (another type kept)',
    async (type, enabledKey, turnOn) => {
      seed(OTHER_TYPE, 2);
      failNextSave();
      await expect(turnOn()).rejects.toThrow('storage write failed');
      expect(mockScheduleCalls).toBeGreaterThanOrEqual(13);
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
      expect(ofType(type)).toHaveLength(0);
      expect(ofType(OTHER_TYPE)).toHaveLength(2);
    },
  );

  it.each(TYPES)(
    '%s: ON saved, a second ON whose save fails: 0 reminders and the switch not ON',
    async (type, enabledKey, turnOn) => {
      await expect(turnOn()).resolves.toBe(true);
      failNextSave();
      await expect(turnOn()).rejects.toThrow('storage write failed');
      expect(ofType(type)).toHaveLength(0);
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
    },
  );
});

/**
 * R9-788 (S201, revN2) — the refresh's task re-reads the switch inside the
 * type's queue (scheduleRefreshInQueue). Through the getter, a failed read
 * there looked like OFF and cancelled the window of someone with the switch
 * ON. An unknown switch now neither cancels nor schedules.
 */
describe('R9-788 — a refresh whose in-queue read fails keeps an ON window', () => {
  it.each(TYPES)(
    '%s: the refresh read ON, the read inside the queue fails: the window stays',
    async (type, enabledKey, turnOn, refresh) => {
      await expect(turnOn()).resolves.toBe(true);
      const before = ofType(type).length;
      expect(before).toBeGreaterThanOrEqual(13);
      const getItem = AsyncStorage.getItem as jest.Mock;
      const realGetItem = getItem.getMockImplementation()!;
      // The refresh's own read (switch + hour) works; the next ones, inside
      // the type's queue, fail.
      let reads = 0;
      getItem.mockImplementation(async (...args: [string]) => {
        reads++;
        if (reads <= 2) return realGetItem(...args);
        throw new Error('storage read failed');
      });
      try {
        await expect(refresh()).resolves.toBeUndefined();
        await drainQueues();
      } finally {
        getItem.mockImplementation(realGetItem);
      }
      expect(reads).toBeGreaterThan(2);
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type)).toHaveLength(before);
    },
  );

  // 10 is no type's default hour (8, 19, 20, 8, 8, 12): a window scheduled
  // at the getter's fallback hour shows up in every type.
  const SAVED_HOUR = 10;
  /** [type, raw hour key, turn ON at an hour] */
  const AT_HOUR: [string, string, (hour: number) => Promise<boolean>][] = [
    [
      'daily-verse',
      '@daily_notifications_hour',
      hour => setDailyVerseEnabled(true, {...OPTS, hour, version: 'WEB'}),
    ],
    [
      'memory-reminder',
      '@memory_reminder_hour',
      hour => setMemoryReminderEnabled(true, {...OPTS, hour}),
    ],
    [
      'prayer-reminder',
      '@prayer_reminder_hour',
      hour => setPrayerReminderEnabled(true, {...OPTS, hour}),
    ],
    [
      'devotion-reminder',
      '@devotion_reminder_hour',
      hour => setDevotionReminderEnabled(true, {...OPTS, hour}),
    ],
    [
      'prophecy-daily',
      '@prophecy_reminder_hour',
      hour => setPropheticReminderEnabled(true, {...OPTS, hour}),
    ],
    [
      'sabias-que-reminder',
      '@sabias_que_reminder_hour',
      hour => setSabiasQueReminderEnabled(true, {...OPTS, hour}),
    ],
  ];

  it.each(AT_HOUR)(
    '%s: only the hour read inside the queue fails: nothing is rescheduled at the default hour',
    async (type, hourKey, turnOnAt) => {
      await expect(turnOnAt(SAVED_HOUR)).resolves.toBe(true);
      const before = ofType(type).length;
      expect(before).toBeGreaterThanOrEqual(13);
      expect(ofType(type).every(n => n.hour === SAVED_HOUR)).toBe(true);
      const refresh = TYPES.find(([t]) => t === type)![3];
      const getItem = AsyncStorage.getItem as jest.Mock;
      const realGetItem = getItem.getMockImplementation()!;
      // The refresh's own read works; inside the queue the raw switch reads
      // ON but the getter's hour read fails (the getter then says OFF at its default hour).
      let hourReads = 0;
      getItem.mockImplementation(async (...args: [string]) => {
        if (args[0] === hourKey && ++hourReads > 1) {
          throw new Error('storage read failed');
        }
        return realGetItem(...args);
      });
      try {
        await expect(refresh()).resolves.toBeUndefined();
        await drainQueues();
      } finally {
        getItem.mockImplementation(realGetItem);
      }
      expect(hourReads).toBe(2);
      expect(ofType(type)).toHaveLength(before);
      expect(ofType(type).map(n => n.hour)).toEqual(
        Array(before).fill(SAVED_HOUR),
      );
    },
  );
});
