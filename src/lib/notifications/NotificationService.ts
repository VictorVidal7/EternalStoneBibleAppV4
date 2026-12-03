/**
 * Daily Verse Notifications
 *
 * Schedules a local notification with the curated verse of the day. Because a
 * background task can't reach the SQLite database, we resolve the verse text
 * up front and schedule one dated notification per day for the next two weeks.
 * The rolling window is topped up every time the app launches and every time
 * it comes back from the background (R9-744, app/_layout.tsx).
 */

import * as Notifications from 'expo-notifications';
import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import bibleDB from '../database';
import {getDailyVerseRef} from '../../constants/daily-verses';
import {getBookById} from '../../constants/bible';
import {pickPrayerReminderCopy} from './prayerReminderCopy';
import {pickDevotionReminderCopy} from './devotionReminderCopy';
import {logger} from '../utils/logger';
import {translations} from '../../i18n/translations';
import {
  MESSIANIC_PROPHECIES,
  getDailyProphecyIndex,
} from '../../features/study/messianicProphecies';
import {getDailyFact} from '../../features/study/bibleFacts';

const ENABLED_KEY = '@daily_notifications_enabled';
const HOUR_KEY = '@daily_notifications_hour';
const DEFAULT_HOUR = 8;
/** How many days of notifications to keep scheduled ahead. */
const DAYS_AHEAD = 14;
const ANDROID_CHANNEL_ID = 'daily-verse';

/** Sprint 47 — the memorization review reminder is a SECOND notification
 *  type with its own prefs + channel, independent of the daily verse so the
 *  user can enable either, both, or neither. */
const MEMORY_ENABLED_KEY = '@memory_reminder_enabled';
const MEMORY_HOUR_KEY = '@memory_reminder_hour';
const MEMORY_DEFAULT_HOUR = 19;
const MEMORY_CHANNEL_ID = 'memory-reminder';

/** Sprint 95 — a gentle daily prayer reminder, a THIRD independent reminder
 *  type. The prayer companion (Sprint 93) had no nudge; this is a calm,
 *  pastoral invitation (NEVER a scold) whose copy rotates by day so it stays
 *  fresh. Like the memory reminder it needs no DB lookup. */
const PRAYER_ENABLED_KEY = '@prayer_reminder_enabled';
const PRAYER_HOUR_KEY = '@prayer_reminder_hour';
const PRAYER_DEFAULT_HOUR = 20;
const PRAYER_CHANNEL_ID = 'prayer-reminder';

/** Sprint 97 — a gentle daily invitation to spend time in the Word / Daily
 *  Light devotional, a FOURTH independent reminder type. Defaults to the
 *  morning (08:00) since devotions are most often a morning habit. Like the
 *  prayer reminder it needs no DB lookup and the copy is never a scold. */
const DEVOTION_ENABLED_KEY = '@devotion_reminder_enabled';
const DEVOTION_HOUR_KEY = '@devotion_reminder_hour';
const DEVOTION_DEFAULT_HOUR = 8;
const DEVOTION_CHANNEL_ID = 'devotion-reminder';

/** A FIFTH independent reminder type — the "Profecía del día" step of the
 *  Hilo profético (see messianicProphecies.ts). Unlike the memory/prayer/
 *  devotion reminders its copy is per-day dynamic (like the daily verse),
 *  but it needs no DB lookup: the label + note come straight from i18n, the
 *  same source the prophecy screens already render. */
const PROPHECY_ENABLED_KEY = '@prophecy_reminder_enabled';
const PROPHECY_HOUR_KEY = '@prophecy_reminder_hour';
const PROPHECY_DEFAULT_HOUR = 8;
const PROPHECY_CHANNEL_ID = 'prophecy-daily';

/** A SIXTH independent reminder type — a daily nudge for "¿Sabías qué?"
 *  (src/features/study/bibleFacts.ts). Shaped exactly like the prophecy-daily
 *  reminder: per-day dynamic content, no DB lookup needed (the facts catalog
 *  is a static in-memory array), title + body resolved from i18n via the
 *  fact's stable id (t.bibleFacts.items[id]), the same source the facts
 *  screen itself renders from. Defaults to midday (12:00) rather than
 *  stacking on the 08:00 cluster (daily-verse/devotion/prophecy already sit
 *  there) — a "curiosity break" reads naturally as a midday nudge, and since
 *  every reminder is independently toggled/timed, some proximity across
 *  types isn't actually a problem. Tapping it opens the "¿Sabías qué?" hub
 *  (app/features/facts/index.tsx), whose "Dato del día" hero already shows
 *  today's fact by default — see PropheticReminderRouter, which matches
 *  SABIAS_QUE_REMINDER_TYPE too. */
const SABIAS_QUE_ENABLED_KEY = '@sabias_que_reminder_enabled';
const SABIAS_QUE_HOUR_KEY = '@sabias_que_reminder_hour';
const SABIAS_QUE_DEFAULT_HOUR = 12;
const SABIAS_QUE_CHANNEL_ID = 'sabias-que-reminder';

/** Discriminator stored on each scheduled notification's `data.type` so we
 *  can cancel one kind without touching the other. Exported so the tap
 *  router (PropheticReminderRouter) can recognise this type without
 *  duplicating the literal. */
const DAILY_VERSE_TYPE = 'daily-verse';
const MEMORY_REMINDER_TYPE = 'memory-reminder';
const PRAYER_REMINDER_TYPE = 'prayer-reminder';
const DEVOTION_REMINDER_TYPE = 'devotion-reminder';
export const PROPHECY_REMINDER_TYPE = 'prophecy-daily';
export const SABIAS_QUE_REMINDER_TYPE = 'sabias-que-reminder';

export interface NotificationPreferences {
  enabled: boolean;
  hour: number;
}

export interface ScheduleOptions {
  hour: number;
  language: 'es' | 'en';
  version: string;
}

let handlerConfigured = false;

/**
 * Sets the foreground handler and Android channels. Safe to call repeatedly
 * — every scheduling/refresh call re-runs this with the current language, so
 * Android's per-channel display name (visible in the OS notification
 * settings) stays in sync with the app's language instead of freezing at
 * whichever language was active the first time a channel was created.
 */
export async function initNotifications(
  language: 'es' | 'en' = 'es',
): Promise<void> {
  if (!handlerConfigured) {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    handlerConfigured = true;
  }

  if (Platform.OS === 'android') {
    const n = translations[language].notifications;
    try {
      await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
        name: n.dailyVerse,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(MEMORY_CHANNEL_ID, {
        name: n.memoryReminder,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(PRAYER_CHANNEL_ID, {
        name: n.prayerReminderTitle,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(DEVOTION_CHANNEL_ID, {
        name: n.devotionReminderTitle,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(PROPHECY_CHANNEL_ID, {
        name: n.prophecyReminderTitle,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
      await Notifications.setNotificationChannelAsync(SABIAS_QUE_CHANNEL_ID, {
        name: n.sabiasQueReminderTitle,
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    } catch (err) {
      logger.warn('Could not create notification channel', {
        component: 'NotificationService',
        error: err,
      });
    }
  }
}

/** Reads the user's saved notification preferences. */
export async function getNotificationPreferences(): Promise<NotificationPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(ENABLED_KEY),
      AsyncStorage.getItem(HOUR_KEY),
    ]);
    const hour = hourRaw != null ? parseInt(hourRaw, 10) : DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: DEFAULT_HOUR};
  }
}

async function savePreferences(prefs: NotificationPreferences): Promise<void> {
  await AsyncStorage.multiSet([
    [ENABLED_KEY, String(prefs.enabled)],
    [HOUR_KEY, String(prefs.hour)],
  ]);
}

/** Requests OS permission for notifications. Returns true if granted. */
export async function requestNotificationPermission(): Promise<boolean> {
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    if (!current.canAskAgain) return false;
    const requested = await Notifications.requestPermissionsAsync();
    return requested.granted;
  } catch (err) {
    logger.error('Notification permission request failed', err as Error, {
      component: 'NotificationService',
    });
    return false;
  }
}

/**
 * Cancels only the scheduled notifications carrying `data.type === type`.
 * Sprint 47 — the daily verse and the memory reminder coexist, so we can no
 * longer `cancelAllScheduledNotificationsAsync()` (that would wipe the other
 * kind); we filter by the type discriminator and cancel by identifier.
 */
async function cancelNotificationsByType(type: string): Promise<void> {
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter(
          n => (n.content?.data as {type?: string} | undefined)?.type === type,
        )
        .map(n => Notifications.cancelScheduledNotificationAsync(n.identifier)),
    );
  } catch (err) {
    logger.warn('Could not cancel scheduled notifications', {
      component: 'NotificationService',
      type,
      error: err,
    });
  }
}

/**
 * R9-570 (S180) — one queue per reminder type. A reschedule is "cancel this
 * type, then ~14 awaited schedules"; two of them interleaved (the cold start
 * whose version falls back a second later, two quick changes in Settings)
 * each cancelled before the other had finished scheduling, and both windows
 * survived. Every reschedule and every cancel of a type now starts after the
 * previous one of the same type ends: the last call wins. A failed task does
 * not jam the queue (the next one still runs; the caller still sees the error).
 */
const typeQueues = new Map<string, Promise<unknown>>();

function serializeByType<T>(type: string, task: () => Promise<T>): Promise<T> {
  const previous = typeQueues.get(type) ?? Promise.resolve();
  const run = previous.then(task);
  typeQueues.set(
    type,
    run.catch(() => undefined),
  );
  return run;
}

/** Cancels one type's notifications, in that type's queue. */
function cancelTypeSerialized(type: string): Promise<void> {
  return serializeByType(type, () => cancelNotificationsByType(type));
}

/**
 * R9-745 — reads the OS notification permission WITHOUT asking. `null` when
 * the read itself failed (unknown is not "revoked"). Only a switch turned ON
 * in Settings asks (requestNotificationPermission); the refreshes never do.
 */
export async function getNotificationPermissionGranted(): Promise<
  boolean | null
> {
  try {
    const current = await Notifications.getPermissionsAsync();
    return current.granted === true;
  } catch (err) {
    logger.warn('Could not read the notification permission', {
      component: 'NotificationService',
      error: err,
    });
    return null;
  }
}

/**
 * R9-745 — the gate of every refresh / hour change. With the permission
 * revoked in the system, this type's window is cancelled (it would never be
 * shown) and nothing is scheduled; the saved preference is NOT touched, so
 * the reminders come back on the next refresh once the permission returns.
 * An unknown permission neither schedules nor cancels.
 */
async function canScheduleWithoutAsking(type: string): Promise<boolean> {
  const granted = await getNotificationPermissionGranted();
  if (granted === false) {
    await cancelTypeSerialized(type);
    return false;
  }
  return granted === true;
}

/**
 * R9-744 follow-up (S199) — a refresh's schedule, decided INSIDE its type's
 * queue. The refresh's own checks ran earlier, and its task may wait behind
 * another task of the same type. When the task starts, it reads the saved
 * switch and hour and the OS permission, once:
 * - switch OFF or permission revoked: cancels this type's window, schedules
 *   nothing (returns 0);
 * - switch or permission unknown (the read failed): neither cancels nor
 *   schedules (R9-788: the getters turn a failed read into OFF, so the switch
 *   is also read raw; a getter that failed after a raw ON schedules nothing);
 * - otherwise: schedules the window at the hour it has just read.
 * A switch turned OFF after that read is not seen here: set*Enabled(false)
 * saves OFF and only then queues its cancel, behind this task.
 */
function scheduleRefreshInQueue(
  type: string,
  enabledKey: string,
  readPrefs: () => Promise<{enabled: boolean; hour: number}>,
  schedule: (hour: number) => Promise<number>,
): Promise<number> {
  return serializeByType(type, async () => {
    const [enabled, prefs, granted] = await Promise.all([
      readEnabledKey(enabledKey),
      readPrefs(),
      getNotificationPermissionGranted(),
    ]);
    if (granted === false || enabled === false) {
      await cancelNotificationsByType(type);
      return 0;
    }
    if (enabled === null || granted !== true || !prefs.enabled) return 0;
    return schedule(prefs.hour);
  });
}

/** A type's saved switch, read raw: null when the read itself failed. */
async function readEnabledKey(enabledKey: string): Promise<boolean | null> {
  try {
    return (await AsyncStorage.getItem(enabledKey)) === 'true';
  } catch {
    return null;
  }
}

/**
 * R9-787 (S201) — a refresh that read the switch OFF still clears this type's
 * leftovers (an ON killed or failed half-way, an older version). The switch
 * is re-read INSIDE the type's queue: an ON queued ahead of this task has
 * saved ON by then, so its window is never cancelled here. The raw key is
 * read (the getters turn a failed read into OFF): an unknown switch neither
 * cancels nor throws.
 */
function cancelInQueueIfOff(type: string, enabledKey: string): Promise<void> {
  return serializeByType(type, async () => {
    let raw: string | null;
    try {
      raw = await AsyncStorage.getItem(enabledKey);
    } catch {
      return;
    }
    if (raw !== 'true') await cancelNotificationsByType(type);
  });
}

/**
 * R9-802 (S204) — per type, the hour changes that have begun to save ON and
 * whose schedule has not started in the type's queue yet.
 */
const pendingHourChanges = new Map<string, number>();

/**
 * R9-787 (S201) — the ON's schedule, run inside its type's queue task. If it
 * throws half-way, the reminders it already scheduled are cancelled before
 * the error goes on: nothing of this type may fire. schedule*Now cancels the
 * type first, so at that point the type holds only what this attempt
 * scheduled (an earlier window is already gone).
 * R9-795 (S202) — the switch is then saved OFF, so it matches what is
 * scheduled: a repeated ON (the switch already saved ON: a screen remounted
 * with an ON in flight, or whose read failed) left ON with nothing scheduled,
 * and the next refresh brought the window back with the screen showing OFF.
 * A failed write of OFF is swallowed; the caller still sees the first error.
 * R9-796 (S202) — the ON's save of ON runs inside the same try: a save that
 * failed after a whole window was scheduled left that window with the switch
 * not saved ON, until the next refresh.
 * R9-802 (S204) — with an hour change of this type pending (changeHour), OFF
 * is NOT saved: that change's ON stays, and its window (without the
 * permission, its cancel: R9-745) comes right behind in the queue.
 * R9-816 (S205) — an hour change runs its schedule through here too
 * (changeHour).
 */
async function scheduleOrCancelOnFailure(
  type: string,
  enabledKey: string,
  scheduleAndSave: () => Promise<void>,
): Promise<void> {
  try {
    await scheduleAndSave();
  } catch (err) {
    await cancelNotificationsByType(type);
    if (!pendingHourChanges.get(type)) {
      try {
        await AsyncStorage.setItem(enabledKey, 'false');
      } catch {
        // The switch keeps its old value; the next refresh follows it.
      }
    }
    throw err;
  }
}

/**
 * R9-820 (S205) — the save of a good ON, inside its type's queue task. With an
 * hour change of this type pending (it began saving ON with its hour, and
 * its schedule comes behind this ON in the queue), only the switch is saved:
 * the ON's hour, the one the screen showed when it was touched, saved over
 * the newer one, and the hour change then scheduled its window at the new
 * hour with the old one saved, until the next refresh moved it back.
 */
async function saveOnKeepingPendingHour(
  type: string,
  enabledKey: string,
  saveWithHour: () => Promise<void>,
): Promise<void> {
  if (pendingHourChanges.get(type)) {
    await AsyncStorage.setItem(enabledKey, 'true');
    return;
  }
  await saveWithHour();
}

/**
 * An hour change (the six update*Hour): saves ON with the new hour OUTSIDE
 * the queue, as before (an OFF that comes later saves over it and wins), and
 * queues its schedule unless the permission says no (R9-745).
 * R9-802 (S204) — from its first line until its schedule STARTS in the queue
 * (or until it gives up: no permission, a failed save) the change counts as
 * pending. An ON of the same type that fails in that span is ahead of it in
 * the queue; its cleanup (R9-795) saved OFF over this ON, and this window
 * was then scheduled with the switch OFF, until a refresh cancelled it with
 * the screen showing ON. The pending count is what that cleanup reads.
 * R9-816 (S205) — its schedule runs through scheduleOrCancelOnFailure, as a
 * failed ON does: a window that fails half-way is cancelled and the switch
 * saved OFF (unless another hour change of this type is pending: it keeps
 * its ON and its window comes behind), the new hour stays saved. It left the
 * first reminders scheduled at the new hour with the switch ON until the next
 * refresh. Not "back to the old hour": that window is already cancelled
 * (schedule*Now cancels first), and scheduling it again could fail too. The
 * change settles BEFORE that cleanup, so it does not count itself as pending.
 */
async function changeHour(
  type: string,
  enabledKey: string,
  saveOn: () => Promise<void>,
  scheduleNow: () => Promise<number>,
): Promise<boolean> {
  let pending = true;
  const settle = () => {
    if (!pending) return;
    pending = false;
    pendingHourChanges.set(type, (pendingHourChanges.get(type) ?? 1) - 1);
  };
  pendingHourChanges.set(type, (pendingHourChanges.get(type) ?? 0) + 1);
  try {
    await saveOn();
    if (!(await canScheduleWithoutAsking(type))) return false;
    await serializeByType(type, () => {
      settle();
      return scheduleOrCancelOnFailure(type, enabledKey, async () => {
        await scheduleNow();
      });
    });
    return true;
  } finally {
    settle();
  }
}

/** Cancels every scheduled daily-verse notification. */
export async function cancelDailyVerseNotifications(): Promise<void> {
  await cancelTypeSerialized(DAILY_VERSE_TYPE);
}

/** scheduleDailyVerseNotifications, in its type's queue (R9-570). */
export function scheduleDailyVerseNotifications(
  opts: ScheduleOptions,
): Promise<number> {
  return serializeByType(DAILY_VERSE_TYPE, () =>
    scheduleDailyVerseNotificationsNow(opts),
  );
}

/**
 * Reschedules the rolling window of daily-verse notifications. Cancels any
 * existing ones first so the schedule never drifts or duplicates.
 */
async function scheduleDailyVerseNotificationsNow(
  opts: ScheduleOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(DAILY_VERSE_TYPE);

  try {
    await bibleDB.initialize();
  } catch {
    // The reader will have initialised it already in normal use.
  }

  const now = new Date();
  let scheduled = 0;

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    // Skip a time that has already passed today.
    if (triggerDate.getTime() <= now.getTime()) continue;

    const ref = getDailyVerseRef(triggerDate);
    const book = getBookById(ref.book);
    const bookName = (opts.language === 'en' ? book?.nameEn : book?.name) ?? '';
    const reference = `${bookName} ${ref.chapter}:${ref.verse}`.trim();

    let verseText = '';
    try {
      const verse = await bibleDB.getVerse(
        ref.book,
        ref.chapter,
        ref.verse,
        opts.version,
      );
      verseText = verse?.text ?? '';
    } catch {
      verseText = '';
    }

    const title =
      opts.language === 'en'
        ? `📖 Verse of the day · ${reference}`
        : `📖 Versículo del día · ${reference}`;

    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body:
          verseText ||
          (opts.language === 'en'
            ? 'Open the app to read today’s verse'
            : 'Abre la app para leer el versículo de hoy'),
        data: {
          type: DAILY_VERSE_TYPE,
          book: ref.book,
          chapter: ref.chapter,
          verse: ref.verse,
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: ANDROID_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Daily verse notifications scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/**
 * Turns the daily reminder on or off. When enabling, the OS permission is
 * requested; returns false if the user denied it.
 */
export async function setDailyVerseEnabled(
  enabled: boolean,
  opts: Omit<ScheduleOptions, 'hour'> & {hour: number},
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON is saved INSIDE the type's queue, right after its
    // schedule. If the schedule or (R9-796) the save fails, it cancels this
    // type (R9-787) and saves OFF (R9-795); if that write of OFF fails too,
    // the switch keeps its old value (ON after an earlier ON). A refresh task
    // queued behind it starts only once ON is stored: it reads ON, never a
    // stale OFF.
    await serializeByType(DAILY_VERSE_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        DAILY_VERSE_TYPE,
        ENABLED_KEY,
        async () => {
          await scheduleDailyVerseNotificationsNow(opts);
          await saveOnKeepingPendingHour(DAILY_VERSE_TYPE, ENABLED_KEY, () =>
            savePreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await savePreferences({enabled, hour: opts.hour});
    await cancelDailyVerseNotifications();
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updateDailyVerseHour(opts: ScheduleOptions): Promise<boolean> {
  return changeHour(
    DAILY_VERSE_TYPE,
    ENABLED_KEY,
    () => savePreferences({enabled: true, hour: opts.hour}),
    () => scheduleDailyVerseNotificationsNow(opts),
  );
}

/**
 * Called on app launch: if the reminder is enabled, refresh the rolling
 * window so the next two weeks are always populated with fresh verse text.
 * R9-745 — never asks for the permission (see canScheduleWithoutAsking).
 */
export async function refreshDailyVerseNotifications(
  opts: Omit<ScheduleOptions, 'hour'>,
): Promise<void> {
  const prefs = await getNotificationPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(DAILY_VERSE_TYPE, ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(DAILY_VERSE_TYPE))) return;
  await scheduleRefreshInQueue(
    DAILY_VERSE_TYPE,
    ENABLED_KEY,
    getNotificationPreferences,
    hour => scheduleDailyVerseNotificationsNow({...opts, hour}),
  );
}

// ---------------------------------------------------------------------------
// 🧠 Memorization review reminder (Sprint 47)
//
// A second, independent reminder nudging the user to keep their review streak
// alive. Unlike the daily verse it needs no DB lookup — the copy is a fixed
// motivational line — so it just schedules a rolling window of dated triggers.
// ---------------------------------------------------------------------------

export interface MemoryReminderPreferences {
  enabled: boolean;
  hour: number;
}

export interface MemoryReminderOptions {
  hour: number;
  language: 'es' | 'en';
}

/** Reads the saved memory-reminder preferences. */
export async function getMemoryReminderPreferences(): Promise<MemoryReminderPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(MEMORY_ENABLED_KEY),
      AsyncStorage.getItem(MEMORY_HOUR_KEY),
    ]);
    const hour = hourRaw != null ? parseInt(hourRaw, 10) : MEMORY_DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : MEMORY_DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: MEMORY_DEFAULT_HOUR};
  }
}

async function saveMemoryReminderPreferences(
  prefs: MemoryReminderPreferences,
): Promise<void> {
  await AsyncStorage.multiSet([
    [MEMORY_ENABLED_KEY, String(prefs.enabled)],
    [MEMORY_HOUR_KEY, String(prefs.hour)],
  ]);
}

/** scheduleMemoryReminders, in its type's queue (R9-570). */
export function scheduleMemoryReminders(
  opts: MemoryReminderOptions,
): Promise<number> {
  return serializeByType(MEMORY_REMINDER_TYPE, () =>
    scheduleMemoryRemindersNow(opts),
  );
}

/**
 * Reschedules the rolling window of memorization reminders. Cancels only the
 * existing memory reminders first (never the daily verse).
 */
async function scheduleMemoryRemindersNow(
  opts: MemoryReminderOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(MEMORY_REMINDER_TYPE);

  const now = new Date();
  let scheduled = 0;

  const title =
    opts.language === 'en' ? '🧠 Time to review' : '🧠 Hora de repasar';
  const body =
    opts.language === 'en'
      ? 'Keep your memorization streak alive — review today’s verses.'
      : 'Mantén viva tu racha de memorización — repasa los versículos de hoy.';

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    if (triggerDate.getTime() <= now.getTime()) continue;

    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: {type: MEMORY_REMINDER_TYPE},
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: MEMORY_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Memory reminders scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/** Turns the memorization reminder on or off (requesting permission on). */
export async function setMemoryReminderEnabled(
  enabled: boolean,
  opts: MemoryReminderOptions,
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON saved inside the queue (see setDailyVerseEnabled).
    await serializeByType(MEMORY_REMINDER_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        MEMORY_REMINDER_TYPE,
        MEMORY_ENABLED_KEY,
        async () => {
          await scheduleMemoryRemindersNow(opts);
          await saveOnKeepingPendingHour(
            MEMORY_REMINDER_TYPE,
            MEMORY_ENABLED_KEY,
            () => saveMemoryReminderPreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await saveMemoryReminderPreferences({enabled, hour: opts.hour});
    await cancelTypeSerialized(MEMORY_REMINDER_TYPE);
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updateMemoryReminderHour(
  opts: MemoryReminderOptions,
): Promise<boolean> {
  return changeHour(
    MEMORY_REMINDER_TYPE,
    MEMORY_ENABLED_KEY,
    () => saveMemoryReminderPreferences({enabled: true, hour: opts.hour}),
    () => scheduleMemoryRemindersNow(opts),
  );
}

/** Called on app launch: top up the rolling window if the reminder is on. */
export async function refreshMemoryReminders(
  opts: Omit<MemoryReminderOptions, 'hour'>,
): Promise<void> {
  const prefs = await getMemoryReminderPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(MEMORY_REMINDER_TYPE, MEMORY_ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(MEMORY_REMINDER_TYPE))) return;
  await scheduleRefreshInQueue(
    MEMORY_REMINDER_TYPE,
    MEMORY_ENABLED_KEY,
    getMemoryReminderPreferences,
    hour => scheduleMemoryRemindersNow({...opts, hour}),
  );
}

// ---------------------------------------------------------------------------
// 🙏 Prayer reminder (Sprint 95)
//
// A gentle daily invitation to pray, mirroring the memory reminder's shape but
// with PASTORAL, rotating copy — never a scold, always an open door. The line
// is chosen deterministically by day-of-year (so every notification on a given
// day matches and it refreshes tomorrow), reusing the pure dailyLight rotation.
// ---------------------------------------------------------------------------

export interface PrayerReminderPreferences {
  enabled: boolean;
  hour: number;
}

export interface PrayerReminderOptions {
  hour: number;
  language: 'es' | 'en';
}

/** Reads the saved prayer-reminder preferences. */
export async function getPrayerReminderPreferences(): Promise<PrayerReminderPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(PRAYER_ENABLED_KEY),
      AsyncStorage.getItem(PRAYER_HOUR_KEY),
    ]);
    const hour = hourRaw != null ? parseInt(hourRaw, 10) : PRAYER_DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : PRAYER_DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: PRAYER_DEFAULT_HOUR};
  }
}

async function savePrayerReminderPreferences(
  prefs: PrayerReminderPreferences,
): Promise<void> {
  await AsyncStorage.multiSet([
    [PRAYER_ENABLED_KEY, String(prefs.enabled)],
    [PRAYER_HOUR_KEY, String(prefs.hour)],
  ]);
}

/** schedulePrayerReminders, in its type's queue (R9-570). */
export function schedulePrayerReminders(
  opts: PrayerReminderOptions,
): Promise<number> {
  return serializeByType(PRAYER_REMINDER_TYPE, () =>
    schedulePrayerRemindersNow(opts),
  );
}

/**
 * Reschedules the rolling window of prayer reminders. Cancels only the
 * existing prayer reminders first (never the daily verse or memory reminder).
 */
async function schedulePrayerRemindersNow(
  opts: PrayerReminderOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(PRAYER_REMINDER_TYPE);

  const now = new Date();
  let scheduled = 0;

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    if (triggerDate.getTime() <= now.getTime()) continue;

    const copy = pickPrayerReminderCopy(opts.language, triggerDate);

    await Notifications.scheduleNotificationAsync({
      content: {
        title: copy.title,
        body: copy.body,
        data: {type: PRAYER_REMINDER_TYPE},
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: PRAYER_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Prayer reminders scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/** Turns the prayer reminder on or off (requesting permission on enable). */
export async function setPrayerReminderEnabled(
  enabled: boolean,
  opts: PrayerReminderOptions,
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON saved inside the queue (see setDailyVerseEnabled).
    await serializeByType(PRAYER_REMINDER_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        PRAYER_REMINDER_TYPE,
        PRAYER_ENABLED_KEY,
        async () => {
          await schedulePrayerRemindersNow(opts);
          await saveOnKeepingPendingHour(
            PRAYER_REMINDER_TYPE,
            PRAYER_ENABLED_KEY,
            () => savePrayerReminderPreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await savePrayerReminderPreferences({enabled, hour: opts.hour});
    await cancelTypeSerialized(PRAYER_REMINDER_TYPE);
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updatePrayerReminderHour(
  opts: PrayerReminderOptions,
): Promise<boolean> {
  return changeHour(
    PRAYER_REMINDER_TYPE,
    PRAYER_ENABLED_KEY,
    () => savePrayerReminderPreferences({enabled: true, hour: opts.hour}),
    () => schedulePrayerRemindersNow(opts),
  );
}

/** Called on app launch: top up the rolling window if the reminder is on. */
export async function refreshPrayerReminders(
  opts: Omit<PrayerReminderOptions, 'hour'>,
): Promise<void> {
  const prefs = await getPrayerReminderPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(PRAYER_REMINDER_TYPE, PRAYER_ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(PRAYER_REMINDER_TYPE))) return;
  await scheduleRefreshInQueue(
    PRAYER_REMINDER_TYPE,
    PRAYER_ENABLED_KEY,
    getPrayerReminderPreferences,
    hour => schedulePrayerRemindersNow({...opts, hour}),
  );
}

// ---------------------------------------------------------------------------
// 📖 Devotion reminder (Sprint 97)
//
// A gentle daily invitation to spend time in the Word / the Daily Light
// devotional, mirroring the prayer reminder's shape with its own pastoral,
// rotating copy (never a scold). The line is chosen deterministically by
// day-of-year, reusing the pure dailyLight rotation.
// ---------------------------------------------------------------------------

export interface DevotionReminderPreferences {
  enabled: boolean;
  hour: number;
}

export interface DevotionReminderOptions {
  hour: number;
  language: 'es' | 'en';
}

/** Reads the saved devotion-reminder preferences. */
export async function getDevotionReminderPreferences(): Promise<DevotionReminderPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(DEVOTION_ENABLED_KEY),
      AsyncStorage.getItem(DEVOTION_HOUR_KEY),
    ]);
    const hour =
      hourRaw != null ? parseInt(hourRaw, 10) : DEVOTION_DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : DEVOTION_DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: DEVOTION_DEFAULT_HOUR};
  }
}

async function saveDevotionReminderPreferences(
  prefs: DevotionReminderPreferences,
): Promise<void> {
  await AsyncStorage.multiSet([
    [DEVOTION_ENABLED_KEY, String(prefs.enabled)],
    [DEVOTION_HOUR_KEY, String(prefs.hour)],
  ]);
}

/** scheduleDevotionReminders, in its type's queue (R9-570). */
export function scheduleDevotionReminders(
  opts: DevotionReminderOptions,
): Promise<number> {
  return serializeByType(DEVOTION_REMINDER_TYPE, () =>
    scheduleDevotionRemindersNow(opts),
  );
}

/**
 * Reschedules the rolling window of devotion reminders. Cancels only the
 * existing devotion reminders first (never the other reminder types).
 */
async function scheduleDevotionRemindersNow(
  opts: DevotionReminderOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(DEVOTION_REMINDER_TYPE);

  const now = new Date();
  let scheduled = 0;

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    if (triggerDate.getTime() <= now.getTime()) continue;

    const copy = pickDevotionReminderCopy(opts.language, triggerDate);

    await Notifications.scheduleNotificationAsync({
      content: {
        title: copy.title,
        body: copy.body,
        data: {type: DEVOTION_REMINDER_TYPE},
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: DEVOTION_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Devotion reminders scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/** Turns the devotion reminder on or off (requesting permission on enable). */
export async function setDevotionReminderEnabled(
  enabled: boolean,
  opts: DevotionReminderOptions,
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON saved inside the queue (see setDailyVerseEnabled).
    await serializeByType(DEVOTION_REMINDER_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        DEVOTION_REMINDER_TYPE,
        DEVOTION_ENABLED_KEY,
        async () => {
          await scheduleDevotionRemindersNow(opts);
          await saveOnKeepingPendingHour(
            DEVOTION_REMINDER_TYPE,
            DEVOTION_ENABLED_KEY,
            () => saveDevotionReminderPreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await saveDevotionReminderPreferences({enabled, hour: opts.hour});
    await cancelTypeSerialized(DEVOTION_REMINDER_TYPE);
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updateDevotionReminderHour(
  opts: DevotionReminderOptions,
): Promise<boolean> {
  return changeHour(
    DEVOTION_REMINDER_TYPE,
    DEVOTION_ENABLED_KEY,
    () => saveDevotionReminderPreferences({enabled: true, hour: opts.hour}),
    () => scheduleDevotionRemindersNow(opts),
  );
}

/** Called on app launch: top up the rolling window if the reminder is on. */
export async function refreshDevotionReminders(
  opts: Omit<DevotionReminderOptions, 'hour'>,
): Promise<void> {
  const prefs = await getDevotionReminderPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(DEVOTION_REMINDER_TYPE, DEVOTION_ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(DEVOTION_REMINDER_TYPE))) return;
  await scheduleRefreshInQueue(
    DEVOTION_REMINDER_TYPE,
    DEVOTION_ENABLED_KEY,
    getDevotionReminderPreferences,
    hour => scheduleDevotionRemindersNow({...opts, hour}),
  );
}

// ---------------------------------------------------------------------------
// ✝️ Prophecy-of-the-day reminder (Hilo profético robustness round 3)
//
// A FIFTH independent reminder, nudging the reader to today's step of the
// prophetic thread. Shaped like the daily verse (per-day dynamic content,
// tied to a date via getDailyProphecyIndex) but needs no DB round-trip: the
// label + note already live in i18n, the same source the prophecy screens
// render from. Tapping it should land on that exact step — see
// PropheticReminderRouter, which matches PROPHECY_REMINDER_TYPE.
// ---------------------------------------------------------------------------

export interface PropheticReminderPreferences {
  enabled: boolean;
  hour: number;
}

export interface PropheticReminderOptions {
  hour: number;
  language: 'es' | 'en';
}

/** Reads the saved prophecy-reminder preferences. */
export async function getPropheticReminderPreferences(): Promise<PropheticReminderPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(PROPHECY_ENABLED_KEY),
      AsyncStorage.getItem(PROPHECY_HOUR_KEY),
    ]);
    const hour =
      hourRaw != null ? parseInt(hourRaw, 10) : PROPHECY_DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : PROPHECY_DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: PROPHECY_DEFAULT_HOUR};
  }
}

async function savePropheticReminderPreferences(
  prefs: PropheticReminderPreferences,
): Promise<void> {
  await AsyncStorage.multiSet([
    [PROPHECY_ENABLED_KEY, String(prefs.enabled)],
    [PROPHECY_HOUR_KEY, String(prefs.hour)],
  ]);
}

/** schedulePropheticReminders, in its type's queue (R9-570). */
export function schedulePropheticReminders(
  opts: PropheticReminderOptions,
): Promise<number> {
  return serializeByType(PROPHECY_REMINDER_TYPE, () =>
    schedulePropheticRemindersNow(opts),
  );
}

/**
 * Reschedules the rolling window of prophecy-of-the-day reminders. Cancels
 * only the existing prophecy reminders first (never the other types).
 */
async function schedulePropheticRemindersNow(
  opts: PropheticReminderOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(PROPHECY_REMINDER_TYPE);

  const now = new Date();
  let scheduled = 0;
  const items = translations[opts.language].prophecies.items as Record<
    string,
    {label: string; note: string}
  >;

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    if (triggerDate.getTime() <= now.getTime()) continue;

    const index = getDailyProphecyIndex(triggerDate);
    const prophecy = MESSIANIC_PROPHECIES[index];
    const item = items[prophecy.id];
    if (!item) continue;

    const title =
      opts.language === 'en'
        ? `✝️ Prophecy of the day · ${item.label}`
        : `✝️ Profecía del día · ${item.label}`;

    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body: item.note,
        data: {
          type: PROPHECY_REMINDER_TYPE,
          index,
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: PROPHECY_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Prophetic reminders scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/** Turns the prophecy reminder on or off (requesting permission on enable). */
export async function setPropheticReminderEnabled(
  enabled: boolean,
  opts: PropheticReminderOptions,
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON saved inside the queue (see setDailyVerseEnabled).
    await serializeByType(PROPHECY_REMINDER_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        PROPHECY_REMINDER_TYPE,
        PROPHECY_ENABLED_KEY,
        async () => {
          await schedulePropheticRemindersNow(opts);
          await saveOnKeepingPendingHour(
            PROPHECY_REMINDER_TYPE,
            PROPHECY_ENABLED_KEY,
            () => savePropheticReminderPreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await savePropheticReminderPreferences({enabled, hour: opts.hour});
    await cancelTypeSerialized(PROPHECY_REMINDER_TYPE);
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updatePropheticReminderHour(
  opts: PropheticReminderOptions,
): Promise<boolean> {
  return changeHour(
    PROPHECY_REMINDER_TYPE,
    PROPHECY_ENABLED_KEY,
    () => savePropheticReminderPreferences({enabled: true, hour: opts.hour}),
    () => schedulePropheticRemindersNow(opts),
  );
}

/** Called on app launch: top up the rolling window if the reminder is on. */
export async function refreshPropheticReminders(
  opts: Omit<PropheticReminderOptions, 'hour'>,
): Promise<void> {
  const prefs = await getPropheticReminderPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(PROPHECY_REMINDER_TYPE, PROPHECY_ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(PROPHECY_REMINDER_TYPE))) return;
  await scheduleRefreshInQueue(
    PROPHECY_REMINDER_TYPE,
    PROPHECY_ENABLED_KEY,
    getPropheticReminderPreferences,
    hour => schedulePropheticRemindersNow({...opts, hour}),
  );
}

// ---------------------------------------------------------------------------
// 💡 "¿Sabías qué?" reminder (v2 daily-facts nudge)
//
// A SIXTH independent reminder, nudging the reader to today's "Dato del día"
// in the Bible-facts catalog. Shaped exactly like the prophecy-of-the-day
// reminder above (per-day dynamic content resolved via getDailyFact, which
// needs no DB round-trip since bibleFacts.ts is a static in-memory array):
// the label + detail already live in i18n, the same source the facts screen
// renders from. Tapping it opens the facts hub — see PropheticReminderRouter,
// which matches SABIAS_QUE_REMINDER_TYPE.
// ---------------------------------------------------------------------------

export interface SabiasQueReminderPreferences {
  enabled: boolean;
  hour: number;
}

export interface SabiasQueReminderOptions {
  hour: number;
  language: 'es' | 'en';
}

/** Reads the saved "¿Sabías qué?" reminder preferences. */
export async function getSabiasQueReminderPreferences(): Promise<SabiasQueReminderPreferences> {
  try {
    const [enabledRaw, hourRaw] = await Promise.all([
      AsyncStorage.getItem(SABIAS_QUE_ENABLED_KEY),
      AsyncStorage.getItem(SABIAS_QUE_HOUR_KEY),
    ]);
    const hour =
      hourRaw != null ? parseInt(hourRaw, 10) : SABIAS_QUE_DEFAULT_HOUR;
    return {
      enabled: enabledRaw === 'true',
      hour: Number.isFinite(hour) ? hour : SABIAS_QUE_DEFAULT_HOUR,
    };
  } catch {
    return {enabled: false, hour: SABIAS_QUE_DEFAULT_HOUR};
  }
}

async function saveSabiasQueReminderPreferences(
  prefs: SabiasQueReminderPreferences,
): Promise<void> {
  await AsyncStorage.multiSet([
    [SABIAS_QUE_ENABLED_KEY, String(prefs.enabled)],
    [SABIAS_QUE_HOUR_KEY, String(prefs.hour)],
  ]);
}

/** scheduleSabiasQueReminders, in its type's queue (R9-570). */
export function scheduleSabiasQueReminders(
  opts: SabiasQueReminderOptions,
): Promise<number> {
  return serializeByType(SABIAS_QUE_REMINDER_TYPE, () =>
    scheduleSabiasQueRemindersNow(opts),
  );
}

/**
 * Reschedules the rolling window of "¿Sabías qué?" reminders. Cancels only
 * the existing reminders of this type first (never the other five types).
 */
async function scheduleSabiasQueRemindersNow(
  opts: SabiasQueReminderOptions,
): Promise<number> {
  await initNotifications(opts.language);
  await cancelNotificationsByType(SABIAS_QUE_REMINDER_TYPE);

  const now = new Date();
  let scheduled = 0;
  const items = translations[opts.language].bibleFacts.items as Record<
    string,
    {label: string; detail: string}
  >;

  for (let i = 0; i < DAYS_AHEAD; i++) {
    const triggerDate = new Date(now);
    triggerDate.setDate(now.getDate() + i);
    triggerDate.setHours(opts.hour, 0, 0, 0);
    if (triggerDate.getTime() <= now.getTime()) continue;

    const fact = getDailyFact(triggerDate);
    const item = items[fact.id];
    if (!item) continue;

    const title =
      opts.language === 'en'
        ? `💡 Did you know? · ${item.label}`
        : `💡 ¿Sabías qué? · ${item.label}`;

    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body: item.detail,
        data: {
          type: SABIAS_QUE_REMINDER_TYPE,
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
        channelId: SABIAS_QUE_CHANNEL_ID,
      },
    });
    scheduled++;
  }

  logger.info('Sabias que reminders scheduled', {
    component: 'NotificationService',
    scheduled,
    hour: opts.hour,
  });
  return scheduled;
}

/** Turns the "¿Sabías qué?" reminder on or off (requesting permission on enable). */
export async function setSabiasQueReminderEnabled(
  enabled: boolean,
  opts: SabiasQueReminderOptions,
): Promise<boolean> {
  if (enabled) {
    const granted = await requestNotificationPermission();
    if (!granted) return false;
    // R9-770 (S200): ON saved inside the queue (see setDailyVerseEnabled).
    await serializeByType(SABIAS_QUE_REMINDER_TYPE, async () => {
      await scheduleOrCancelOnFailure(
        SABIAS_QUE_REMINDER_TYPE,
        SABIAS_QUE_ENABLED_KEY,
        async () => {
          await scheduleSabiasQueRemindersNow(opts);
          await saveOnKeepingPendingHour(
            SABIAS_QUE_REMINDER_TYPE,
            SABIAS_QUE_ENABLED_KEY,
            () => saveSabiasQueReminderPreferences({enabled, hour: opts.hour}),
          );
        },
      );
    });
  } else {
    // R9-744 (S199, dN3): OFF is saved BEFORE the cancel is queued. A
    // refresh task that runs after the save reads OFF and cancels; one
    // that read ON earlier is ahead of this cancel, which undoes it.
    await saveSabiasQueReminderPreferences({enabled, hour: opts.hour});
    await cancelTypeSerialized(SABIAS_QUE_REMINDER_TYPE);
  }
  return true;
}

/**
 * Updates the reminder hour and reschedules if enabled. Resolves false when
 * nothing was scheduled (R9-745: no permission; the hour is still saved).
 */
export function updateSabiasQueReminderHour(
  opts: SabiasQueReminderOptions,
): Promise<boolean> {
  return changeHour(
    SABIAS_QUE_REMINDER_TYPE,
    SABIAS_QUE_ENABLED_KEY,
    () => saveSabiasQueReminderPreferences({enabled: true, hour: opts.hour}),
    () => scheduleSabiasQueRemindersNow(opts),
  );
}

/** Called on app launch: top up the rolling window if the reminder is on. */
export async function refreshSabiasQueReminders(
  opts: Omit<SabiasQueReminderOptions, 'hour'>,
): Promise<void> {
  const prefs = await getSabiasQueReminderPreferences();
  await initNotifications(opts.language);
  if (!prefs.enabled) {
    await cancelInQueueIfOff(SABIAS_QUE_REMINDER_TYPE, SABIAS_QUE_ENABLED_KEY);
    return;
  }
  if (!(await canScheduleWithoutAsking(SABIAS_QUE_REMINDER_TYPE))) return;
  await scheduleRefreshInQueue(
    SABIAS_QUE_REMINDER_TYPE,
    SABIAS_QUE_ENABLED_KEY,
    getSabiasQueReminderPreferences,
    hour => scheduleSabiasQueRemindersNow({...opts, hour}),
  );
}
