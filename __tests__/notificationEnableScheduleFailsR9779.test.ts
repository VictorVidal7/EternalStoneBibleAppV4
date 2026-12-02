/**
 * R9-779 (S200, revisor N, M2) — turning a reminder ON saves the preference
 * only after its window was scheduled (R9-770 keeps both in one task of the
 * type's queue). The comment there says "a failed schedule still saves
 * nothing", but no test pinned it: saving ON before scheduling, inside the
 * same task, left 226 of 226 tests green.
 *
 * If the native scheduling throws, the switch must stay OFF: a saved ON with
 * no window would make every later refresh try again silently, while the
 * screen (which sees the error) shows the switch OFF.
 *
 * Real producer: the real NotificationService (the six set*Enabled). Only the
 * boundaries are simulated: expo-notifications as a stateful store whose
 * scheduling can be made to throw on its Nth call, AsyncStorage's official
 * mock, and bibleDB (the daily verse reads its text from it).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

interface StoredNotification {
  identifier: string;
  content: {data: {type: string}};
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
  }) => {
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
  getDevotionReminderPreferences,
  getMemoryReminderPreferences,
  getNotificationPreferences,
  getPrayerReminderPreferences,
  getPropheticReminderPreferences,
  getSabiasQueReminderPreferences,
  setDailyVerseEnabled,
  setDevotionReminderEnabled,
  setMemoryReminderEnabled,
  setPrayerReminderEnabled,
  setPropheticReminderEnabled,
  setSabiasQueReminderEnabled,
} from '../src/lib/notifications/NotificationService';

const OPTS = {hour: 8, language: 'es' as const};

/** [type, raw enabled key, turn ON, read the saved switch] */
const TYPES: [
  string,
  string,
  () => Promise<boolean>,
  () => Promise<boolean>,
][] = [
  [
    'daily-verse',
    '@daily_notifications_enabled',
    () => setDailyVerseEnabled(true, {...OPTS, version: 'WEB'}),
    async () => (await getNotificationPreferences()).enabled,
  ],
  [
    'memory-reminder',
    '@memory_reminder_enabled',
    () => setMemoryReminderEnabled(true, OPTS),
    async () => (await getMemoryReminderPreferences()).enabled,
  ],
  [
    'prayer-reminder',
    '@prayer_reminder_enabled',
    () => setPrayerReminderEnabled(true, OPTS),
    async () => (await getPrayerReminderPreferences()).enabled,
  ],
  [
    'devotion-reminder',
    '@devotion_reminder_enabled',
    () => setDevotionReminderEnabled(true, OPTS),
    async () => (await getDevotionReminderPreferences()).enabled,
  ],
  [
    'prophecy-daily',
    '@prophecy_reminder_enabled',
    () => setPropheticReminderEnabled(true, OPTS),
    async () => (await getPropheticReminderPreferences()).enabled,
  ],
  [
    'sabias-que-reminder',
    '@sabias_que_reminder_enabled',
    () => setSabiasQueReminderEnabled(true, OPTS),
    async () => (await getSabiasQueReminderPreferences()).enabled,
  ],
];

const ofType = (type: string) =>
  [...mockStore.values()].filter(n => n.content.data.type === type);

beforeEach(async () => {
  mockStore.clear();
  mockNextId = 0;
  mockScheduleCalls = 0;
  mockFailOnCall = 0;
  await AsyncStorage.clear();
});

describe('R9-779 — turning a reminder ON when scheduling throws saves nothing', () => {
  // The window has at least 13 days ahead whatever the hour of the run, so
  // both the first and the fifth schedule call exist.
  describe.each([1, 5])('the schedule call #%i throws', failOn => {
    it.each(TYPES)(
      '%s: the call rejects and the saved switch stays OFF',
      async (_type, enabledKey, turnOn, readEnabled) => {
        mockFailOnCall = failOn;
        await expect(turnOn()).rejects.toThrow('native scheduling failed');
        expect(mockScheduleCalls).toBe(failOn);
        expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
        expect(await readEnabled()).toBe(false);
      },
    );
  });

  it.each(TYPES)(
    '%s control: the same ON, with no failure, saves ON and schedules the window',
    async (type, enabledKey, turnOn, readEnabled) => {
      await expect(turnOn()).resolves.toBe(true);
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(await readEnabled()).toBe(true);
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
    },
  );

  it.each(TYPES)(
    '%s: after a failed ON, the next ON runs (the queue is not jammed) and saves ON',
    async (type, enabledKey, turnOn) => {
      mockFailOnCall = 1;
      await expect(turnOn()).rejects.toThrow('native scheduling failed');
      expect(await AsyncStorage.getItem(enabledKey)).not.toBe('true');
      await expect(turnOn()).resolves.toBe(true);
      expect(await AsyncStorage.getItem(enabledKey)).toBe('true');
      expect(ofType(type).length).toBeGreaterThanOrEqual(13);
    },
  );
});
