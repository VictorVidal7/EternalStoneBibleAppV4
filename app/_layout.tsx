import {Stack} from 'expo-router';
import {useEffect, useState} from 'react';
import {
  AppState,
  View,
  Text,
  StyleSheet,
  LogBox,
  TouchableOpacity,
} from 'react-native';

// React Native Firebase v22+ emits a verbose namespaced-API deprecation
// warning on EVERY firestore/crashlytics call (collection/onSnapshot/log…),
// which buries genuine warnings in the LogBox. The namespaced API still works
// correctly — a full modular-API migration of the live sync layer is queued
// for a dedicated effort (it touches the user's synced data, so it needs real
// Firestore testing). Until then, use RNFirebase's own sanctioned flag to
// silence the advisory noise AT THE SOURCE (no console spam, no perf cost),
// so the LogBox only surfaces warnings that actually matter. Must run before
// any Firebase call (contexts mount after this module loads).
(
  globalThis as {RNFB_SILENCE_MODULAR_DEPRECATION_WARNINGS?: boolean}
).RNFB_SILENCE_MODULAR_DEPRECATION_WARNINGS = true;

// En produccion ignorar todo, en desarrollo ignorar warnings no criticos
if (!__DEV__) {
  LogBox.ignoreAllLogs();
} else {
  // In development, ignore non-critical warnings to reduce noise
  LogBox.ignoreLogs([
    'Remote debugger',
    'Debugger and device times',
    'Non-serializable values were found in the navigation state',
    'Require cycle',
    'ViewPropTypes',
    'ColorPropType',
    'EdgeInsetsPropType',
    'PointPropType',
    'Animated:',
    'componentWillReceiveProps',
    'componentWillMount',
    'Each child in a list',
    'VirtualizedLists should never',
    'Failed prop type',
    'Warning:',
    // Defensive belt-and-suspenders for the RNFirebase deprecation warning
    // (the source-level flag above is the primary silencer).
    'This method is deprecated',
    // Reanimated logs this in dev whenever the OS "reduce motion" a11y
    // setting is on (emulators default it on); it's informational only and
    // never affects production — the app already honors reduced motion.
    '[Reanimated] Reduced motion',
  ]);
}
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {initializeBibleData} from '@lib/database/data-loader';
import {loadReaderFonts} from '@lib/reader/fontAssets';
import {ThemeProvider, useTheme} from '@hooks/useTheme';
import {BibleVersionProvider, useBibleVersion} from '@hooks/useBibleVersion';
import {LanguageProvider, useLanguage} from '@hooks/useLanguage';
import {AccessibilityPreferencesProvider} from '@context/AccessibilityPreferencesContext';
import {ServicesProvider} from '@context/ServicesContext';
import {ToastProvider} from '@context/ToastContext';
import {ReadingProgressProvider} from '@context/ReadingProgressContext';
import {FavoritesProvider, useFavorites} from '@context/FavoritesContext';
import {ReadingPlanProgressProvider} from '@context/ReadingPlanProgressContext';
import {TogetherProvider} from '@context/TogetherContext';
import {CustomPlansProvider} from '@context/CustomPlansContext';
import {ReaderPreferencesProvider} from '@context/ReaderPreferencesContext';
import {MemoryDeckProvider} from '@context/MemoryDeckContext';
import {AuthProvider, useAuth} from '@context/AuthContext';
import {SyncEngineProvider} from '@context/SyncEngineContext';
import {migrateRetiredBookmarksToFavorites} from '@lib/migrations/retiredBookmarksMigration';
import {useOnboarding} from '@hooks/useOnboarding';
import {useReducedMotion} from '@hooks/useReducedMotion';
import {OnboardingScreen} from '@components/onboarding/OnboardingScreen';
import bibleDB from '@lib/database';
import {logger} from '@lib/utils/logger';
import {predictiveCacheService} from '@lib/cache/PredictiveCache';
import {badgeSystemService} from '@lib/badges/BadgeSystem';
import {versionComparisonService} from '@lib/comparison/VersionComparison';
import {widgetTaskHandler} from '@/widgets/WidgetTaskHandler';
// Achievement unlock celebration modal (driven by ServicesContext.notifyAchievements)
import {AchievementNotifications} from '@/components/AchievementNotifications';
// Audio Bible Feature
import {AudioPlayerProvider} from '@/features/audio/context/AudioPlayerContext';
import {MiniAudioPlayer} from '@/features/audio/components/MiniAudioPlayer';
// Cold-start player restore (Sprint 53)
import {AudioResumeRestorer} from '@/features/audio/components/AudioResumeRestorer';
import {ScreenAwakeManager} from '@components/ScreenAwakeManager';
// Continuous playback across chapters (Sprint 72)
import {AudioChapterAdvancer} from '@/features/audio/components/AudioChapterAdvancer';
import {AudioListeningTracker} from '@/features/audio/components/AudioListeningTracker';
// Premium entitlement (Sprint 50 — local feature flag)
import {PremiumProvider} from '@context/PremiumContext';
import {OfferingSheetProvider} from '@context/OfferingSheetContext';
import {DonationSheetProvider} from '@context/DonationSheetContext';
import {
  refreshDailyVerseNotifications,
  refreshMemoryReminders,
  refreshPrayerReminders,
  refreshDevotionReminders,
  refreshPropheticReminders,
  refreshSabiasQueReminders,
} from '@lib/notifications/NotificationService';
import {PropheticReminderRouter} from '@/components/PropheticReminderRouter';
import {ErrorBoundary} from '@/components/ErrorBoundary';
import {initialize as initializeOffering} from '@lib/offering/offeringService';

// R9-412 — expo-router wraps a route in its `Try` only when the module exports
// `ErrorBoundary`. The boundary below sits inside 19 providers; a throw in one
// of them had nothing above it and closed the app.
export {RootErrorFallback as ErrorBoundary} from '@/components/ErrorBoundary';

// R9-457 — a link opened cold (a shared study, a devotional calendar, an
// invitation) put its screen alone on the root stack: the system back closed
// the app. With (tabs) as the initial route, Home sits below it.
export const unstable_settings = {initialRouteName: '(tabs)'};

// R9-417 — in release, an unhandled promise rejection left no trace: on Hermes
// the global `Promise` is Hermes' own, RN tracks its rejections only in
// `__DEV__` (`polyfillPromise.js`), and Crashlytics hooks the `promise`
// library instead. This turns Hermes' tracker on in release and only LOGS
// each rejection (`logger.error` → a Crashlytics non-fatal): nothing shown to
// the user. Capped per session against noise. The handler never throws: Hermes
// calls it from a timer, so a throw would reach the global error handler (in
// release, possibly a crash) where the rejection used to be silent. A value
// that `String()` cannot convert is logged with a fixed text; a throw from
// the logging itself is swallowed (same guard as RN's
// `promiseRejectionTrackingOptions.js`).
// In `__DEV__` RN already installed its own (LogBox): left alone.
const MAX_LOGGED_REJECTIONS = 20;
const UNCONVERTIBLE_REJECTION =
  'Unhandled promise rejection (value not convertible to text)';
function rejectionAsError(rejection: unknown): Error {
  try {
    return rejection instanceof Error
      ? rejection
      : new Error(String(rejection));
  } catch {
    return new Error(UNCONVERTIBLE_REJECTION);
  }
}
type HermesRejectionTracker = {
  hasPromise?: () => boolean;
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
    onHandled: (id: number) => void;
  }) => void;
};
export function trackUnhandledRejections(
  hermes: HermesRejectionTracker | undefined = (
    globalThis as {HermesInternal?: HermesRejectionTracker}
  ).HermesInternal,
): void {
  if (__DEV__ || !hermes?.hasPromise?.()) return;
  let logged = 0;
  hermes.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (id, rejection) => {
      try {
        if (logged >= MAX_LOGGED_REJECTIONS) return;
        logged += 1;
        logger.error(
          'Unhandled promise rejection',
          rejectionAsError(rejection),
          {
            component: 'RootLayout',
            action: 'unhandledRejection',
            id,
          },
        );
      } catch {
        // Nothing leaves this handler (see above).
      }
    },
    onHandled: () => undefined,
  });
}
trackUnhandledRejections();

// The root native-stack — (tabs) plus every `app/features/*` route pushed on
// top of it (Expo Router auto-registers those from the file system; this is
// the ONLY explicit `<Stack.Screen>` because the rest inherit `screenOptions`
// below). "Alive but calm" backlog item: give screen-to-screen pushes an
// intentional, consistent transition instead of leaving `animation`
// unconfigured. `slide_from_right` is a no-op on iOS (native-stack already
// resolves the platform "default" to a slide-from-right push there — see
// react-navigation's own docs on the `animation` prop), so this only changes
// Android, making its push transition match iOS instead of drifting across
// OEM skins/OS versions. `useReducedMotion()` lives in this small child
// component — not in `AppContent` itself — so it only mounts once onboarding
// has resolved and the real navigator renders; `__tests__/_layout.test.tsx`
// renders `<AppContent />` directly with onboarding left `null` on purpose
// and does not mock `useAccessibilityPreferences`, so keeping the hook out of
// `AppContent`'s unconditional render path preserves that test's bare-mount
// contract.
function RootStack() {
  const reduceMotion = useReducedMotion();

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: reduceMotion ? 'none' : 'slide_from_right',
      }}>
      <Stack.Screen name="(tabs)" />
    </Stack>
  );
}

// Exported (in addition to the default `RootLayout`) so tests can mount just
// this component's init logic without standing up every ancestor provider —
// see __tests__/_layout.test.tsx (Tanda N).
export function AppContent() {
  const {t, language} = useLanguage();
  const {colors} = useTheme();
  const {selectedVersion} = useBibleVersion();
  const {completed: onboardingCompleted, complete: completeOnboarding} =
    useOnboarding();
  const [isLoading, setIsLoading] = useState(true);
  const [loadingProgress, setLoadingProgress] = useState({loaded: 0, total: 0});
  const [error, setError] = useState<string | null>(null);
  const {favorites, loading: favoritesLoading, addFavorite} = useFavorites();
  const {user} = useAuth();

  useEffect(() => {
    initializeApp();
  }, []);

  // One-time migration for the retired "Marcadores" (Bookmarks) feature: any
  // verse a user had already bookmarked becomes a Favorito instead of just
  // disappearing (see retiredBookmarksMigration.ts for the full data-safety
  // rationale). `migrationUid` in the dependency array lets this re-fire once
  // if the user signs in AFTER the first (anonymous/local-only) pass, so the
  // Firestore safety-net for bookmarks synced from ANOTHER device still gets
  // a chance to run — the migration's own AsyncStorage flag makes every call
  // beyond the first genuinely necessary one a cheap no-op.
  const migrationUid = user && !user.isAnonymous ? user.uid : null;
  useEffect(() => {
    if (isLoading || favoritesLoading) return;
    migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: favorites.map(f => f.verseId),
      addFavorite: (verse, category, rating, tags, note) =>
        addFavorite(verse, category, rating, tags, note),
      uid: migrationUid,
    }).catch(() => {
      // Best-effort — never block the app; a failure just means a retry on
      // a future qualifying render (see the migration's own flag semantics).
    });
    // favorites/addFavorite intentionally excluded — this should only
    // reconsider running when the loading gate or the signed-in uid changes,
    // not on every favorites list mutation.
  }, [isLoading, favoritesLoading, migrationUid]);

  // Once the app is ready, top up the rolling window of daily-verse
  // notifications (a reminder that is OFF schedules nothing; R9-787: its
  // leftovers, if any, are cancelled). Re-runs if the language or Bible
  // version changes so the verse text stays correct.
  useEffect(() => {
    if (isLoading) return;
    const refreshAllReminders = () => {
      refreshDailyVerseNotifications({
        language,
        version: selectedVersion.id,
      }).catch(() => {
        // Notifications are best-effort; never block the app on them.
      });
      // Sprint 47 — top up the memorization review reminder window too.
      refreshMemoryReminders({language}).catch(() => {});
      // Sprint 95 — and the gentle prayer reminder window.
      refreshPrayerReminders({language}).catch(() => {});
      // Sprint 97 — and the gentle "time in the Word" devotion reminder window.
      refreshDevotionReminders({language}).catch(() => {});
      // Hilo profético round 3 — and the "Profecía del día" reminder window.
      refreshPropheticReminders({language}).catch(() => {});
      // v2 — and the "¿Sabías qué?" daily-facts reminder window.
      refreshSabiasQueReminders({language}).catch(() => {});
    };
    refreshAllReminders();
    // R9-744 — the window is 14 days; topping it up only on a cold start let
    // it run dry for whoever kept the app alive in the background (or did
    // not open it) for two weeks. Every return from the background tops it
    // up too. No duplicates: each type's reschedule is cancel-then-schedule
    // in its own queue (R9-570). No dialog: the refreshes never ask (R9-745).
    let wentToBackground = false;
    const sub = AppState.addEventListener('change', next => {
      if (next === 'background') {
        wentToBackground = true;
      } else if (next === 'active' && wentToBackground) {
        wentToBackground = false;
        refreshAllReminders();
      }
    });
    return () => sub.remove();
  }, [isLoading, language, selectedVersion.id]);

  async function initializeApp() {
    try {
      // initializeBibleData is idempotent + INCREMENTAL: bibleDB.initialize() is
      // safe to re-run and each bundled version (RVR1960 + WEB) is guarded by
      // its own AsyncStorage flag, so a normally-seeded install just does a few
      // cheap flag reads, while a fallback (seed copy failed / Settings reset)
      // rebuilds the base from the in-repo JS data. KJV/BSB are downloadable
      // packs imported separately — not part of this startup load. (Until
      // Sprint 66 this was gated on checkDataStatus().isLoaded, which
      // short-circuited the WHOLE init the moment ANY version was present.)
      await initializeBibleData((loaded, total) => {
        setLoadingProgress({loaded, total});
      });

      // Bible data is the ONLY thing the UI genuinely needs before it can
      // render (Tanda N). Everything below — predictive cache, badges,
      // version comparison, widget registration, reader fonts, RevenueCat
      // offering — is best-effort and, per investigation, nothing mounted
      // right after this point (tab stack, achievement/audio widgets) has a
      // hard runtime dependency on any of it having ALREADY finished; each
      // is either unreferenced at first paint, reads a persisted/self-healing
      // default, or is gated behind an explicit user tap. So unblock the
      // loading screen NOW instead of waiting on a Promise.all + warmup +
      // cleanup that can add real, user-visible latency — e.g. a cold
      // RevenueCat network round-trip — with nothing to show for it. This
      // matters most on a process-death resume, which reruns this whole
      // init indistinguishably from a cold start.
      setIsLoading(false);

      // ✨ Inicializar servicios V5.1 — fired WITHOUT awaiting (see above).
      // Still fully error-tolerant: caught internally so a rejection here
      // can never surface as an unhandled-promise warning or affect the UI.
      logger.info('Inicializando servicios V5.1', {
        component: 'RootLayout',
        action: 'initializeApp',
      });
      void (async () => {
        try {
          await Promise.all([
            predictiveCacheService.initialize(),
            badgeSystemService.initialize(),
            versionComparisonService.initialize(),
            widgetTaskHandler.initialize(),
            // Register the bundled reader typefaces (Sprint 82) so the reader's
            // first paint already has the chosen face. Best-effort: a font load
            // failure must never abort the other services or the app, and the
            // text falls back to the system default until a later load lands.
            loadReaderFonts().catch(() => undefined),
            // Offering infrastructure (RevenueCat wrapper) — stays dormant
            // until a real API key + Play Store install are both present; see
            // offeringService.ts. Best-effort, never blocks startup.
            initializeOffering().catch(() => undefined),
          ]);

          // Precalentar caché con contenido popular
          await predictiveCacheService.warmupCache();

          // Limpiar entradas expiradas del caché
          await predictiveCacheService.cleanup();

          logger.info('Servicios V5.1 inicializados correctamente', {
            component: 'RootLayout',
            action: 'initializeApp',
          });
        } catch (serviceError) {
          logger.warn('Algunos servicios V5.1 no se pudieron inicializar', {
            component: 'RootLayout',
            action: 'initializeApp',
            error: serviceError,
          });
          // No fallar la app, solo continuar sin los servicios V5.1
        }
      })();
    } catch (err) {
      logger.error('Initialization error', err as Error, {
        component: 'RootLayout',
        action: 'initializeApp',
      });
      setError(err instanceof Error ? err.message : 'Failed to initialize app');
      setIsLoading(false);
    }
  }

  if (isLoading) {
    return (
      <View
        style={[styles.loadingContainer, {backgroundColor: colors.background}]}>
        <Text style={[styles.progressText, {color: colors.textSecondary}]}>
          {loadingProgress.total === 0
            ? t.app.preparing
            : t.app.loadingProgress.replace(
                '{{percent}}',
                String(
                  Math.round(
                    (loadingProgress.loaded / loadingProgress.total) * 100,
                  ),
                ),
              )}
        </Text>
      </View>
    );
  }

  if (error) {
    return (
      <View
        style={[styles.errorContainer, {backgroundColor: colors.background}]}>
        <Text style={[styles.errorTitle, {color: colors.error}]}>
          {t.error}
        </Text>
        <Text style={[styles.errorText, {color: colors.text}]}>{error}</Text>
        <TouchableOpacity
          style={[styles.retryButton, {backgroundColor: colors.primary}]}
          onPress={() => {
            setError(null);
            setIsLoading(true);
            setLoadingProgress({loaded: 0, total: 0});
            initializeApp();
          }}
          accessibilityRole="button"
          accessibilityLabel={t.app.retry}>
          <Text style={[styles.retryButtonText, {color: colors.onPrimary}]}>
            {t.app.retry}
          </Text>
        </TouchableOpacity>
        <Text style={[styles.errorHint, {color: colors.textTertiary}]}>
          {t.app.errorHint}
        </Text>
      </View>
    );
  }

  // Onboarding gate — show the first-run wizard before the tabs ever
  // mount. `null` = still hydrating the flag, so render a tick of nothing
  // rather than briefly flashing either UI.
  if (onboardingCompleted === null) {
    return (
      <View
        style={[styles.loadingContainer, {backgroundColor: colors.background}]}
      />
    );
  }
  if (onboardingCompleted === false) {
    return <OnboardingScreen onDone={completeOnboarding} />;
  }

  return (
    <>
      <RootStack />
      {/* Celebrates freshly-earned achievements app-wide. Inert until
          ServicesContext.notifyAchievements is called (Sprint 64 wired it — the
          modal was previously a no-op because setNewAchievements was never
          invoked, so it had been left commented out). */}
      <AchievementNotifications />
      {/* Routes a tap on the "Profecía del día" notification to that step of
          the Hilo profético (Sprint: prophecy-thread-round3). Render-less. */}
      <PropheticReminderRouter />
      <MiniAudioPlayer />
      {/* Re-opens the floating player at the last position on cold start
          (premium, paused) — Sprint 53. Render-less. */}
      <AudioResumeRestorer />
      {/* Holds the screen awake on the long-dwell reading/study/memory/prayer
          screens when the user enabled the setting (UX review). Render-less. */}
      <ScreenAwakeManager />
      {/* Continuous playback: auto-advances into the next chapter when the
          current one finishes (Sprint 72). Render-less. */}
      <AudioChapterAdvancer />
      {/* Tracks listening time + voiced verses into per-day buckets for the
          "Mi lectura" listening card (Sprint 75). Render-less. */}
      <AudioListeningTracker />
    </>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  // Colors for these loading/error styles are theme-derived (`colors.*`,
  // applied inline where each style is used) rather than hardcoded here — no
  // hardcoded colors, per repo convention — so dark mode and "Alto
  // contraste" are respected instead of always painting white.
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  progressText: {
    fontSize: 16,
    marginTop: 16,
    textAlign: 'center',
  },
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  errorTitle: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  errorText: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 24,
  },
  errorHint: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 16,
  },
  retryButton: {
    paddingVertical: 12,
    paddingHorizontal: 32,
    borderRadius: 8,
    alignItems: 'center',
  },
  retryButtonText: {
    fontSize: 16,
    fontWeight: '700',
  },
});

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <LanguageProvider>
        <ThemeProvider>
          <AccessibilityPreferencesProvider>
            <BibleVersionProvider>
              <ServicesProvider database={bibleDB}>
                <AuthProvider>
                  <SyncEngineProvider>
                    <ReadingProgressProvider>
                      <ReadingPlanProgressProvider>
                        <CustomPlansProvider>
                          <TogetherProvider>
                            <FavoritesProvider>
                              <ReaderPreferencesProvider>
                                <MemoryDeckProvider>
                                  <ToastProvider>
                                    <PremiumProvider>
                                      <OfferingSheetProvider>
                                        <DonationSheetProvider>
                                          <AudioPlayerProvider>
                                            <ErrorBoundary>
                                              <AppContent />
                                            </ErrorBoundary>
                                          </AudioPlayerProvider>
                                        </DonationSheetProvider>
                                      </OfferingSheetProvider>
                                    </PremiumProvider>
                                  </ToastProvider>
                                </MemoryDeckProvider>
                              </ReaderPreferencesProvider>
                            </FavoritesProvider>
                          </TogetherProvider>
                        </CustomPlansProvider>
                      </ReadingPlanProgressProvider>
                    </ReadingProgressProvider>
                  </SyncEngineProvider>
                </AuthProvider>
              </ServicesProvider>
            </BibleVersionProvider>
          </AccessibilityPreferencesProvider>
        </ThemeProvider>
      </LanguageProvider>
    </GestureHandlerRootView>
  );
}
