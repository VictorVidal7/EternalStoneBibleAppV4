/**
 * Consolidated notification-reminders entry point: a single row in Ajustes
 * that opens a full-screen modal containing six compact rows (Versículo del
 * día, Oración, Tiempo en la Palabra, Profecía del día, ¿Sabías qué?,
 * Memorización), replacing what used to be six separate full-width sections
 * permanently inline. Each row keeps its own {enabled, hour, busy} state and
 * calls its own NotificationService functions — a toggle in flight on one
 * type must never disable another type's switch. Purely a presentation
 * consolidation: NotificationService's scheduling logic is untouched.
 */

import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  AppState,
  Linking,
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {haptics} from '@lib/haptics';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {staticColors} from '@/styles/designTokens';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {focusTrapProps} from '@lib/a11y/focusTrap';
import {logger} from '@lib/utils/logger';
import NotificationReminderRow from './NotificationReminderRow';
import {
  getNotificationPermissionGranted,
  getNotificationPreferences,
  setDailyVerseEnabled,
  updateDailyVerseHour,
  getPrayerReminderPreferences,
  setPrayerReminderEnabled,
  updatePrayerReminderHour,
  getDevotionReminderPreferences,
  setDevotionReminderEnabled,
  updateDevotionReminderHour,
  getPropheticReminderPreferences,
  setPropheticReminderEnabled,
  updatePropheticReminderHour,
  getSabiasQueReminderPreferences,
  setSabiasQueReminderEnabled,
  updateSabiasQueReminderHour,
  getMemoryReminderPreferences,
  setMemoryReminderEnabled,
  updateMemoryReminderHour,
} from '@lib/notifications/NotificationService';

const DAILY_VERSE_HOURS = [6, 7, 8, 12, 18, 21];
const PRAYER_HOURS = [6, 7, 8, 12, 18, 20, 21];
const DEVOTION_HOURS = [6, 7, 8, 9, 12, 18, 21];
const PROPHETIC_HOURS = [6, 7, 8, 9, 12, 18, 21];
const SABIAS_QUE_HOURS = [6, 7, 8, 9, 12, 18, 21];
const MEMORY_HOURS = [6, 7, 8, 12, 18, 21];
const LINK_HIT_SLOP = {top: 14, bottom: 14, left: 8, right: 8};

interface ReminderState {
  enabled: boolean;
  hour: number;
  busy: boolean;
}

export default function NotificationsSettings() {
  const {colors, isDark} = useTheme();
  const {t, language} = useLanguage();
  const {selectedVersion} = useBibleVersion();
  const toast = useToast();
  const insets = useSafeAreaInsets();

  const [modalVisible, setModalVisible] = useState(false);

  const [dailyVerse, setDailyVerse] = useState<ReminderState>({
    enabled: false,
    hour: 8,
    busy: false,
  });
  const [prayer, setPrayer] = useState<ReminderState>({
    enabled: false,
    hour: 20,
    busy: false,
  });
  const [devotion, setDevotion] = useState<ReminderState>({
    enabled: false,
    hour: 8,
    busy: false,
  });
  const [prophetic, setProphetic] = useState<ReminderState>({
    enabled: false,
    hour: 8,
    busy: false,
  });
  const [sabiasQue, setSabiasQue] = useState<ReminderState>({
    enabled: false,
    hour: 12,
    busy: false,
  });
  const [memory, setMemory] = useState<ReminderState>({
    enabled: false,
    hour: 19,
    busy: false,
  });

  useEffect(() => {
    (async () => {
      const [dv, pr, dev, prop, sq, mem] = await Promise.all([
        getNotificationPreferences(),
        getPrayerReminderPreferences(),
        getDevotionReminderPreferences(),
        getPropheticReminderPreferences(),
        getSabiasQueReminderPreferences(),
        getMemoryReminderPreferences(),
      ]);
      setDailyVerse(s => ({...s, enabled: dv.enabled, hour: dv.hour}));
      setPrayer(s => ({...s, enabled: pr.enabled, hour: pr.hour}));
      setDevotion(s => ({...s, enabled: dev.enabled, hour: dev.hour}));
      setProphetic(s => ({...s, enabled: prop.enabled, hour: prop.hour}));
      setSabiasQue(s => ({...s, enabled: sq.enabled, hour: sq.hour}));
      setMemory(s => ({...s, enabled: mem.enabled, hour: mem.hour}));
    })();
  }, []);

  // R9-745 — the OS permission, read WITHOUT asking. Re-read when a switch
  // changes (turning one ON may have just granted it) and on every return to
  // the foreground (the user may have flipped it in the system settings).
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(
    null,
  );
  const refreshPermission = useCallback(async () => {
    setPermissionGranted(await getNotificationPermissionGranted());
  }, []);
  useEffect(() => {
    void refreshPermission();
  }, [
    refreshPermission,
    dailyVerse.enabled,
    prayer.enabled,
    devotion.enabled,
    prophetic.enabled,
    sabiasQue.enabled,
    memory.enabled,
  ]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') void refreshPermission();
    });
    return () => sub.remove();
  }, [refreshPermission]);
  // Shown only when it matters: a reminder is ON but the system blocks it.
  // The saved preference stays ON (the reminders come back with the permission).
  const showPermissionNotice =
    permissionGranted === false &&
    (dailyVerse.enabled ||
      prayer.enabled ||
      devotion.enabled ||
      prophetic.enabled ||
      sabiasQue.enabled ||
      memory.enabled);

  // R9-806 — a switch or an hour change that failed (the native scheduler or
  // the storage rejected): logged, ONE warning (never a success toast), and
  // the row re-reads its saved preference, so it shows what is on the disk
  // (after R9-787/R9-795 a failed ON is saved OFF; with an hour change of
  // its type pending it stays ON, R9-802), not what was touched.
  // Awaited in the handler's catch, so its `finally` frees `busy` only once
  // the row is real. The getters never throw (a failed read is OFF).
  const showSavedAfterFailure = useCallback(
    async (
      err: unknown,
      action: string,
      readSaved: () => Promise<{enabled: boolean; hour: number}>,
      setRow: Dispatch<SetStateAction<ReminderState>>,
    ) => {
      logger.error('Notification reminder update failed', err as Error, {
        component: 'NotificationsSettings',
        action,
      });
      toast.warning(t.notifications.enableFailed);
      const saved = await readSaved();
      setRow(s => ({...s, enabled: saved.enabled, hour: saved.hour}));
    },
    [toast, t],
  );

  // --- Versículo del día -----------------------------------------------
  const handleDailyVerseToggle = useCallback(
    async (value: boolean) => {
      if (dailyVerse.busy) return;
      setDailyVerse(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setDailyVerseEnabled(value, {
          hour: dailyVerse.hour,
          language,
          version: selectedVersion.id,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedMessage);
          setDailyVerse(s => ({...s, enabled: false}));
          return;
        }
        setDailyVerse(s => ({...s, enabled: value}));
        toast.success(
          value ? t.notifications.enabled : t.notifications.disabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'dailyVerse.toggle',
          getNotificationPreferences,
          setDailyVerse,
        );
      } finally {
        setDailyVerse(s => ({...s, busy: false}));
      }
    },
    [
      dailyVerse.busy,
      dailyVerse.hour,
      language,
      selectedVersion.id,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  const handleDailyVerseHourSelect = useCallback(
    async (selected: number) => {
      if (dailyVerse.busy || selected === dailyVerse.hour) return;
      setDailyVerse(s => ({...s, hour: selected}));
      haptics.tap();
      if (dailyVerse.enabled) {
        setDailyVerse(s => ({...s, busy: true}));
        try {
          const scheduled = await updateDailyVerseHour({
            hour: selected,
            language,
            version: selectedVersion.id,
          });
          // R9-745 — without the permission nothing was scheduled: never
          // say "activated"; say why it will not arrive.
          if (scheduled) toast.success(t.notifications.enabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'dailyVerse.hour',
            getNotificationPreferences,
            setDailyVerse,
          );
        } finally {
          setDailyVerse(s => ({...s, busy: false}));
        }
      }
    },
    [
      dailyVerse.busy,
      dailyVerse.hour,
      dailyVerse.enabled,
      language,
      selectedVersion.id,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  // --- Oración ------------------------------------------------------------
  const handlePrayerToggle = useCallback(
    async (value: boolean) => {
      if (prayer.busy) return;
      setPrayer(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setPrayerReminderEnabled(value, {
          hour: prayer.hour,
          language,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedReminderMessage);
          setPrayer(s => ({...s, enabled: false}));
          return;
        }
        setPrayer(s => ({...s, enabled: value}));
        toast.success(
          value
            ? t.notifications.prayerReminderEnabled
            : t.notifications.prayerReminderDisabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'prayer.toggle',
          getPrayerReminderPreferences,
          setPrayer,
        );
      } finally {
        setPrayer(s => ({...s, busy: false}));
      }
    },
    [prayer.busy, prayer.hour, language, t, toast, showSavedAfterFailure],
  );

  const handlePrayerHourSelect = useCallback(
    async (selected: number) => {
      if (prayer.busy || selected === prayer.hour) return;
      setPrayer(s => ({...s, hour: selected}));
      haptics.tap();
      if (prayer.enabled) {
        setPrayer(s => ({...s, busy: true}));
        try {
          const scheduled = await updatePrayerReminderHour({
            hour: selected,
            language,
          });
          if (scheduled) toast.success(t.notifications.prayerReminderEnabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'prayer.hour',
            getPrayerReminderPreferences,
            setPrayer,
          );
        } finally {
          setPrayer(s => ({...s, busy: false}));
        }
      }
    },
    [
      prayer.busy,
      prayer.hour,
      prayer.enabled,
      language,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  // --- Tiempo en la Palabra (devoción) ------------------------------------
  const handleDevotionToggle = useCallback(
    async (value: boolean) => {
      if (devotion.busy) return;
      setDevotion(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setDevotionReminderEnabled(value, {
          hour: devotion.hour,
          language,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedReminderMessage);
          setDevotion(s => ({...s, enabled: false}));
          return;
        }
        setDevotion(s => ({...s, enabled: value}));
        toast.success(
          value
            ? t.notifications.devotionReminderEnabled
            : t.notifications.devotionReminderDisabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'devotion.toggle',
          getDevotionReminderPreferences,
          setDevotion,
        );
      } finally {
        setDevotion(s => ({...s, busy: false}));
      }
    },
    [devotion.busy, devotion.hour, language, t, toast, showSavedAfterFailure],
  );

  const handleDevotionHourSelect = useCallback(
    async (selected: number) => {
      if (devotion.busy || selected === devotion.hour) return;
      setDevotion(s => ({...s, hour: selected}));
      haptics.tap();
      if (devotion.enabled) {
        setDevotion(s => ({...s, busy: true}));
        try {
          const scheduled = await updateDevotionReminderHour({
            hour: selected,
            language,
          });
          if (scheduled) toast.success(t.notifications.devotionReminderEnabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'devotion.hour',
            getDevotionReminderPreferences,
            setDevotion,
          );
        } finally {
          setDevotion(s => ({...s, busy: false}));
        }
      }
    },
    [
      devotion.busy,
      devotion.hour,
      devotion.enabled,
      language,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  // --- Profecía del día ----------------------------------------------------
  const handlePropheticToggle = useCallback(
    async (value: boolean) => {
      if (prophetic.busy) return;
      setProphetic(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setPropheticReminderEnabled(value, {
          hour: prophetic.hour,
          language,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedReminderMessage);
          setProphetic(s => ({...s, enabled: false}));
          return;
        }
        setProphetic(s => ({...s, enabled: value}));
        toast.success(
          value
            ? t.notifications.prophecyReminderEnabled
            : t.notifications.prophecyReminderDisabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'prophetic.toggle',
          getPropheticReminderPreferences,
          setProphetic,
        );
      } finally {
        setProphetic(s => ({...s, busy: false}));
      }
    },
    [prophetic.busy, prophetic.hour, language, t, toast, showSavedAfterFailure],
  );

  const handlePropheticHourSelect = useCallback(
    async (selected: number) => {
      if (prophetic.busy || selected === prophetic.hour) return;
      setProphetic(s => ({...s, hour: selected}));
      haptics.tap();
      if (prophetic.enabled) {
        setProphetic(s => ({...s, busy: true}));
        try {
          const scheduled = await updatePropheticReminderHour({
            hour: selected,
            language,
          });
          if (scheduled) toast.success(t.notifications.prophecyReminderEnabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'prophetic.hour',
            getPropheticReminderPreferences,
            setProphetic,
          );
        } finally {
          setProphetic(s => ({...s, busy: false}));
        }
      }
    },
    [
      prophetic.busy,
      prophetic.hour,
      prophetic.enabled,
      language,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  // --- ¿Sabías qué? --------------------------------------------------------
  const handleSabiasQueToggle = useCallback(
    async (value: boolean) => {
      if (sabiasQue.busy) return;
      setSabiasQue(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setSabiasQueReminderEnabled(value, {
          hour: sabiasQue.hour,
          language,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedReminderMessage);
          setSabiasQue(s => ({...s, enabled: false}));
          return;
        }
        setSabiasQue(s => ({...s, enabled: value}));
        toast.success(
          value
            ? t.notifications.sabiasQueReminderEnabled
            : t.notifications.sabiasQueReminderDisabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'sabiasQue.toggle',
          getSabiasQueReminderPreferences,
          setSabiasQue,
        );
      } finally {
        setSabiasQue(s => ({...s, busy: false}));
      }
    },
    [sabiasQue.busy, sabiasQue.hour, language, t, toast, showSavedAfterFailure],
  );

  const handleSabiasQueHourSelect = useCallback(
    async (selected: number) => {
      if (sabiasQue.busy || selected === sabiasQue.hour) return;
      setSabiasQue(s => ({...s, hour: selected}));
      haptics.tap();
      if (sabiasQue.enabled) {
        setSabiasQue(s => ({...s, busy: true}));
        try {
          const scheduled = await updateSabiasQueReminderHour({
            hour: selected,
            language,
          });
          if (scheduled)
            toast.success(t.notifications.sabiasQueReminderEnabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'sabiasQue.hour',
            getSabiasQueReminderPreferences,
            setSabiasQue,
          );
        } finally {
          setSabiasQue(s => ({...s, busy: false}));
        }
      }
    },
    [
      sabiasQue.busy,
      sabiasQue.hour,
      sabiasQue.enabled,
      language,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  // --- Memorización (mitad recordatorio) -----------------------------------
  const handleMemoryToggle = useCallback(
    async (value: boolean) => {
      if (memory.busy) return;
      setMemory(s => ({...s, busy: true}));
      haptics.tap();
      try {
        const ok = await setMemoryReminderEnabled(value, {
          hour: memory.hour,
          language,
        });
        if (value && !ok) {
          toast.warning(t.notifications.permissionDeniedReminderMessage);
          setMemory(s => ({...s, enabled: false}));
          return;
        }
        setMemory(s => ({...s, enabled: value}));
        toast.success(
          value
            ? t.notifications.memoryReminderEnabled
            : t.notifications.memoryReminderDisabled,
        );
      } catch (err) {
        await showSavedAfterFailure(
          err,
          'memory.toggle',
          getMemoryReminderPreferences,
          setMemory,
        );
      } finally {
        setMemory(s => ({...s, busy: false}));
      }
    },
    [memory.busy, memory.hour, language, t, toast, showSavedAfterFailure],
  );

  const handleMemoryHourSelect = useCallback(
    async (selected: number) => {
      if (memory.busy || selected === memory.hour) return;
      setMemory(s => ({...s, hour: selected}));
      haptics.tap();
      if (memory.enabled) {
        setMemory(s => ({...s, busy: true}));
        try {
          const scheduled = await updateMemoryReminderHour({
            hour: selected,
            language,
          });
          if (scheduled) toast.success(t.notifications.memoryReminderEnabled);
          else toast.warning(t.notifications.systemPermissionOff);
        } catch (err) {
          await showSavedAfterFailure(
            err,
            'memory.hour',
            getMemoryReminderPreferences,
            setMemory,
          );
        } finally {
          setMemory(s => ({...s, busy: false}));
        }
      }
    },
    [
      memory.busy,
      memory.hour,
      memory.enabled,
      language,
      t,
      toast,
      showSavedAfterFailure,
    ],
  );

  const remindersCard = (
    <View
      style={[
        styles.card,
        isDark ? styles.cardShadowDark : styles.cardShadowLight,
        {backgroundColor: colors.surface},
      ]}>
      <NotificationReminderRow
        isFirst
        icon="notifications-outline"
        label={t.notifications.dailyVerse}
        description={t.notifications.dailyVerseDesc}
        enabled={dailyVerse.enabled}
        hour={dailyVerse.hour}
        hourOptions={DAILY_VERSE_HOURS}
        busy={dailyVerse.busy}
        onToggle={handleDailyVerseToggle}
        onHourSelect={handleDailyVerseHourSelect}
      />
      <NotificationReminderRow
        icon="heart-outline"
        label={t.notifications.prayerReminder}
        description={t.notifications.prayerReminderDesc}
        enabled={prayer.enabled}
        hour={prayer.hour}
        hourOptions={PRAYER_HOURS}
        busy={prayer.busy}
        onToggle={handlePrayerToggle}
        onHourSelect={handlePrayerHourSelect}
      />
      <NotificationReminderRow
        icon="book-outline"
        label={t.notifications.devotionReminder}
        description={t.notifications.devotionReminderDesc}
        enabled={devotion.enabled}
        hour={devotion.hour}
        hourOptions={DEVOTION_HOURS}
        busy={devotion.busy}
        onToggle={handleDevotionToggle}
        onHourSelect={handleDevotionHourSelect}
      />
      <NotificationReminderRow
        icon="flame-outline"
        label={t.notifications.prophecyReminder}
        description={t.notifications.prophecyReminderDesc}
        enabled={prophetic.enabled}
        hour={prophetic.hour}
        hourOptions={PROPHETIC_HOURS}
        busy={prophetic.busy}
        onToggle={handlePropheticToggle}
        onHourSelect={handlePropheticHourSelect}
      />
      <NotificationReminderRow
        icon="bulb-outline"
        label={t.notifications.sabiasQueReminder}
        description={t.notifications.sabiasQueReminderDesc}
        enabled={sabiasQue.enabled}
        hour={sabiasQue.hour}
        hourOptions={SABIAS_QUE_HOURS}
        busy={sabiasQue.busy}
        onToggle={handleSabiasQueToggle}
        onHourSelect={handleSabiasQueHourSelect}
      />
      <NotificationReminderRow
        icon="school-outline"
        label={t.notifications.memoryReminder}
        description={t.notifications.memoryReminderDesc}
        enabled={memory.enabled}
        hour={memory.hour}
        hourOptions={MEMORY_HOURS}
        busy={memory.busy}
        onToggle={handleMemoryToggle}
        onHourSelect={handleMemoryHourSelect}
      />
    </View>
  );

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Ionicons
          name="notifications-outline"
          size={22}
          color={colors.primary}
        />
        <Text style={[styles.sectionTitle, {color: colors.text}]}>
          {t.notifications.title}
        </Text>
      </View>

      <TouchableOpacity
        style={[
          styles.card,
          isDark ? styles.cardShadowDark : styles.cardShadowLight,
          {backgroundColor: colors.surface},
        ]}
        onPress={() => setModalVisible(true)}
        accessibilityRole="button"
        accessibilityLabel={t.notifications.manageReminders}>
        <View style={styles.entryRow}>
          <View style={styles.rowInfo}>
            <Text style={[styles.label, {color: colors.text}]}>
              {t.notifications.manageReminders}
            </Text>
            <Text style={[styles.description, {color: colors.textSecondary}]}>
              {t.notifications.manageRemindersDesc}
            </Text>
          </View>
          <Ionicons
            name="chevron-forward"
            size={20}
            color={colors.textSecondary}
          />
        </View>
      </TouchableOpacity>

      <Modal
        visible={modalVisible}
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}>
        <View
          style={[modalStyles.container, {backgroundColor: colors.background}]}
          {...focusTrapProps()}>
          <View style={[modalStyles.header, {paddingTop: insets.top + 10}]}>
            <TouchableOpacity
              onPress={() => setModalVisible(false)}
              accessibilityRole="button"
              accessibilityLabel={t.close}>
              <Ionicons name="close" size={28} color={colors.text} />
            </TouchableOpacity>
            <Text style={[modalStyles.title, {color: colors.text}]}>
              {t.notifications.title}
            </Text>
            <View style={modalStyles.headerSpacer} />
          </View>
          <ScrollView contentContainerStyle={modalStyles.scrollContent}>
            {showPermissionNotice && (
              <View
                testID="notifications-permission-off"
                accessibilityRole="alert"
                style={[
                  styles.permissionNotice,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.warning,
                  },
                ]}>
                <Ionicons
                  name="warning-outline"
                  size={20}
                  color={colors.warning}
                />
                <View style={styles.permissionNoticeBody}>
                  <Text style={[styles.description, {color: colors.text}]}>
                    {t.notifications.systemPermissionOff}
                  </Text>
                  <TouchableOpacity
                    onPress={() => {
                      void Linking.openSettings();
                    }}
                    // The link is one line of 14-pt text (~20 dp tall): the
                    // slop brings the touch target to the 44 dp minimum.
                    hitSlop={LINK_HIT_SLOP}
                    accessibilityRole="button"
                    accessibilityLabel={t.notifications.openSystemSettings}>
                    <Text
                      style={[
                        styles.permissionNoticeLink,
                        {color: colors.primary},
                      ]}>
                      {t.notifications.openSystemSettings}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
            {remindersCard}
          </ScrollView>
        </View>
        <ToastHost />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: 24,
    paddingHorizontal: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
    paddingHorizontal: 4,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginLeft: 8,
  },
  card: {
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 4,
    shadowColor: staticColors.black,
    shadowOffset: {width: 0, height: 2},
    shadowRadius: 4,
    elevation: 3,
  },
  cardShadowDark: {shadowOpacity: 0.3},
  cardShadowLight: {shadowOpacity: 0.1},
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
  },
  rowInfo: {
    flex: 1,
    marginRight: 12,
  },
  label: {
    fontSize: 15,
    fontWeight: '600',
    marginBottom: 2,
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
  },
  permissionNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
  },
  permissionNoticeBody: {
    flex: 1,
    marginLeft: 10,
  },
  permissionNoticeLink: {
    fontSize: 14,
    fontWeight: '600',
    marginTop: 8,
  },
});

const modalStyles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
  },
  headerSpacer: {
    width: 28,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
});
