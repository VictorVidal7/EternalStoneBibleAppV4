/**
 * 🤝 Together — join a shared reading plan (Sprint 107).
 *
 * Two ways in, one screen:
 *   - Deep link `eternalbible://features/together?d=<payload>` (tap the invite).
 *   - No param → a code-entry field (Settings → "Join a group").
 *
 * Decoding is treated as untrusted input (see src/lib/together). Joining seeds
 * the plan's start date so everyone's "Day N" lines up, records a device-local
 * group label, and opens the plan. 100% offline — nothing leaves the device,
 * no content of any other user is ever stored or shown.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {useEffect, useMemo, useState} from 'react';
import {
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {AppText as Text} from '@components/ui/AppText';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {useToast} from '@context/ToastContext';
import {haptics} from '@lib/haptics';
import {useTogether} from '@context/TogetherContext';
import {useCustomPlans} from '@context/CustomPlansContext';
import {useReadingPlanProgress} from '@context/ReadingPlanProgressContext';
import {
  READING_PLANS,
  getLocalizedPlan,
  getReadingPlanById,
  type ReadingPlan,
} from '@/constants/reading-plans';
import {
  decodePlanCode,
  decodeTogetherParam,
  encodeBundleParam,
  type DecodeFailure,
  type DecodeResult,
  type SharedPlanBundle,
} from '@lib/together';
import {customPlanFromBundle} from '@lib/reading/customPlans';
import {
  effectivePlanDays,
  isReflowable,
  maxReflowDays,
} from '@lib/reading/planReflow';
import {carryCompletedDays} from '@lib/reading/planCompletion';
import {ConfirmDialog} from '@components/ui/ConfirmDialog';
import {FeatureGuideModal} from '@components/FeatureGuideModal';
import {ThemedStatusBar} from '@components/ThemedStatusBar';
import {getFeatureGuideContent} from '@lib/onboarding/featureGuides';

const PLAN_IDS = READING_PLANS.map(p => p.id);

/**
 * Decode whatever the user pasted/typed: a full invite link, a raw `d=`
 * payload, or a short curated code. Returns a normal DecodeResult.
 */
function decodeJoinInput(raw: string): DecodeResult {
  const trimmed = raw.trim();
  // R9-506 — the share messages ask to paste the WHOLE message here, so the
  // link may sit between other text. A pasted invite carries its payload after
  // `?d=` (the eternalbible:// scheme link) or `#d=` (the https redirector
  // keeps it in the fragment): take only the base64url run that follows.
  const link = trimmed.match(/[?#]d=([A-Za-z0-9_-]+)/);
  // A generated code (`EB1-<date>-<PLAN>`, plus `-<days>` when it carries a
  // chosen duration, R9-512) quoted inside a message.
  const quotedCode = trimmed.match(
    /\bEB1-[0-9A-Z]+-[0-9A-Z]+(?:-[0-9A-Z]+)?\b/,
  );
  if (link) {
    const fromLink = decodeTogetherParam(link[1]);
    if (fromLink.ok || !quotedCode) return fromLink;
    return decodePlanCode(quotedCode[0], PLAN_IDS);
  }
  if (/^eb1[- ]/i.test(trimmed)) return decodePlanCode(trimmed, PLAN_IDS);
  // Try as a raw bundle payload first, then a code quoted in a message, then
  // the whole input as a curated code.
  const asPayload = decodeTogetherParam(trimmed);
  if (asPayload.ok) return asPayload;
  return decodePlanCode(quotedCode ? quotedCode[0] : trimmed, PLAN_IDS);
}

/** Total chapters across a plan's days — for the custom-plan meta line. */
function countPlanChapters(plan: ReadingPlan): number {
  return plan.days.reduce((sum, d) => sum + d.readings.length, 0);
}

/** ISO timestamp at LOCAL midnight of a `YYYY-MM-DD` calendar date. */
function dateToISO(calendarDate: string): string {
  const [y, m, d] = calendarDate.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

function formatDate(iso: string, language: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  try {
    return date.toLocaleDateString(language === 'en' ? 'en-US' : 'es-ES', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
  } catch {
    return iso;
  }
}

export default function TogetherJoinScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const {colors} = useTheme();
  const {t, language} = useLanguage();
  const tt = t.together;
  const toast = useToast();
  const {joinPlan} = useTogether();
  const {
    saveCustomPlan,
    getCustomPlanById,
    loaded: customPlansLoaded,
  } = useCustomPlans();
  const {
    setPlanStart,
    setPlanDuration,
    getPlanDuration,
    clearPlanProgress,
    getCompletedDays,
    changePlanDuration,
  } = useReadingPlanProgress();
  // R9-652 — the marked chapters a switch to the group's days would unmark,
  // while its confirm is up (null = no confirm).
  const [switchDrop, setSwitchDrop] = useState<number | null>(null);

  const params = useLocalSearchParams<{d?: string}>();

  // A confirmation is either a curated shared plan (carries start/group) or a
  // resolved custom plan (carries its own content); at most one is set.
  const [shared, setShared] = useState<SharedPlanBundle | null>(null);
  const [custom, setCustom] = useState<ReadingPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [guideVisible, setGuideVisible] = useState(false);

  /** Map a decode failure to a friendly, localized message. */
  const messageFor = (reason: DecodeFailure, fromLink: boolean): string => {
    switch (reason) {
      case 'version':
        return tt.linkVersion;
      case 'unknown-plan':
        return tt.codeUnknownPlan;
      case 'unsupported':
        return tt.linkVersion;
      default:
        return fromLink ? tt.linkInvalid : tt.codeInvalid;
    }
  };

  /**
   * Swap this screen for a read-only landing. R9-541 — the same link tapped
   * again (back in the messenger) pushes another `together` on top of the
   * landing it opened before: when that landing, with the same bundle, is
   * right below, go back to it instead of stacking an identical copy.
   */
  const openLanding = (route: string, d: string) => {
    const state = navigation.getState();
    const below = state ? state.routes[state.index - 1] : undefined;
    const belowD = (below?.params as {d?: unknown} | undefined)?.d;
    if (below?.name === `${route}/index` && typeof belowD === 'string') {
      const decoded = decodeTogetherParam(belowD);
      if (decoded.ok && encodeBundleParam(decoded.bundle) === d) {
        router.back();
        return;
      }
    }
    router.replace(`/${route}?d=${d}` as never);
  };

  // R9-457 — an invitation opened cold leaves nothing below this screen:
  // router.back() alone did nothing (the recipe of dbd9a2f).
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/' as never);
  };

  /** Accept a decoded bundle into the right confirmation state. */
  const applyResult = (res: DecodeResult, fromLink: boolean) => {
    if (!res.ok) {
      setError(messageFor(res.reason, fromLink));
      return;
    }
    if (res.bundle.t === 'plan') {
      if (!getReadingPlanById(res.bundle.p)) {
        setError(tt.codeUnknownPlan);
        return;
      }
      setShared(res.bundle);
      setCustom(null);
      setError(null);
      return;
    }
    if (res.bundle.t === 'cplan') {
      const plan = customPlanFromBundle(res.bundle);
      if (!plan) {
        setError(tt.linkInvalid);
        return;
      }
      setCustom(plan);
      setShared(null);
      setError(null);
      return;
    }
    if (res.bundle.t === 'study') {
      // A shared study isn't a group to join — open the read-only viewer.
      openLanding('features/study-shared', encodeBundleParam(res.bundle));
      return;
    }
    if (res.bundle.t === 'cal') {
      // A baked devotional calendar isn't a group either — open its viewer.
      openLanding('features/devotional-shared', encodeBundleParam(res.bundle));
      return;
    }
    setError(tt.linkInvalid);
  };

  // Decode the deep-link payload once, when present.
  useEffect(() => {
    if (!params.d) return;
    applyResult(decodeTogetherParam(params.d), true);
  }, [params.d]);

  // On the manual code-entry screen, peek the clipboard once: many users land
  // here right after copying a non-clickable `eternalbible://` link from
  // WhatsApp. If it already holds a valid invitation (pasted link, raw payload
  // or EB1 code) offer a one-tap paste so they don't fight the keyboard.
  const [pasteCandidate, setPasteCandidate] = useState<string | null>(null);
  useEffect(() => {
    if (params.d) return; // arrived via deep link — no manual entry needed
    let alive = true;
    (async () => {
      try {
        const clip = (await Clipboard.getStringAsync()).trim();
        if (alive && clip && decodeJoinInput(clip).ok) setPasteCandidate(clip);
      } catch {
        // clipboard unavailable — skip the hint, no harm
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.d]);

  const usePasteCandidate = () => {
    if (!pasteCandidate) return;
    haptics.tap();
    setCodeInput(pasteCandidate);
    setError(null);
    applyResult(decodeJoinInput(pasteCandidate), false);
  };

  const plan = shared ? getReadingPlanById(shared.p) : undefined;
  // R9-512 — the inviter's chosen duration (untrusted: bounded to what this
  // plan can be spread over); the plan's default when none travels.
  const groupDays =
    plan && shared?.n && isReflowable(plan)
      ? Math.min(shared.n, maxReflowDays(plan))
      : plan?.duration;
  // R9-652 — with days already marked, `setPlanDuration` does nothing: the
  // joiner kept their own days while the card named the group's. When the
  // two differ, the card says so and the joiner picks (`changePlanDuration`
  // carries the marked days by chapter).
  const myDays = plan
    ? effectivePlanDays(plan, getPlanDuration(plan.id)).length
    : undefined;
  const durationClash =
    !!plan &&
    groupDays !== undefined &&
    getCompletedDays(plan.id).length > 0 &&
    myDays !== groupDays;
  // The heading names the days the plan reads over: on a clash, the
  // joiner's own until they pick (the group's are in the line below).
  const headingDays = durationClash ? myDays : groupDays;
  const planName = useMemo(
    () => (plan ? getLocalizedPlan(plan, t, headingDays).name : ''),
    [plan, t, headingDays],
  );

  const submitCode = () => {
    haptics.tap();
    applyResult(decodeJoinInput(codeInput), false);
  };

  /**
   * `choice` only matters on a duration clash (R9-652): `group` moves the
   * marked days onto the group's layout (by chapter), `keep` joins with the
   * joiner's own days and says so.
   */
  const onJoin = async (choice: 'group' | 'keep' = 'group') => {
    if (!shared || !plan) return;
    haptics.success();
    // R9-512 — read the plan over the group's days. Before the start write
    // (both rewrite the same progress entry), and only when it changes
    // something: a chosen duration, or one of our own to reset.
    if (durationClash && groupDays !== undefined) {
      if (choice === 'group') await changePlanDuration(shared.p, groupDays);
    } else if (
      groupDays !== undefined &&
      (groupDays !== plan.duration || getPlanDuration(shared.p) !== null)
    ) {
      await setPlanDuration(shared.p, groupDays);
    }
    await Promise.all([
      joinPlan(shared.p, {name: shared.g, startDate: shared.s}),
      setPlanStart(shared.p, dateToISO(shared.s)),
    ]);
    toast.success(
      durationClash && choice === 'keep'
        ? tt.joinedKeepToast
            .replace('{{mine}}', String(myDays))
            .replace('{{group}}', String(groupDays))
        : tt.joinedToast,
    );
    router.replace(`/plan/${shared.p}` as never);
  };

  // R9-652 — switching to the group's days unmarks what no longer fills a
  // whole day: say how much first; nothing lost, join straight away.
  const onJoinGroupDays = () => {
    if (!plan || groupDays === undefined) return;
    const dropped = carryCompletedDays(
      effectivePlanDays(plan, getPlanDuration(plan.id)),
      getCompletedDays(plan.id),
      effectivePlanDays(plan, groupDays),
    ).droppedReadings;
    if (dropped > 0) {
      haptics.tap();
      setSwitchDrop(dropped);
      return;
    }
    void onJoin('group');
  };

  const onImport = async () => {
    if (!custom) return;
    haptics.success();
    // R9-146 — a plan new on this device arrives without progress: what a
    // deleted twin left (an older app, a restored file, a delete that died
    // halfway) does not come back, finished. Only when the list is known;
    // a plan already here keeps its days (R9-513).
    if (customPlansLoaded && !getCustomPlanById(custom.id)) {
      await clearPlanProgress(custom.id);
    }
    try {
      await saveCustomPlan(custom);
    } catch {
      // R9-698 — not in the list: no start seeded, no «imported».
      toast.error(tt.planListSaveError);
      return;
    }
    await setPlanStart(custom.id, new Date().toISOString());
    toast.success(tt.importedToast);
    router.replace(`/plan/${custom.id}` as never);
  };

  return (
    <View style={[styles.container, {backgroundColor: colors.background}]}>
      <Stack.Screen options={{headerShown: false}} />
      <ThemedStatusBar />

      {/* Header */}
      <View style={[styles.header, {paddingTop: insets.top + 12}]}>
        <TouchableOpacity
          onPress={goBack}
          style={[styles.backBtn, {borderColor: colors.border}]}
          accessibilityRole="button"
          accessibilityLabel={t.bible.back}
          hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
          <Ionicons name="arrow-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, {color: colors.text}]}>
          {shared ? tt.importTitle : custom ? tt.customInvitedTo : tt.enterCode}
        </Text>
        <TouchableOpacity
          onPress={() => {
            haptics.tap();
            setGuideVisible(true);
          }}
          style={[styles.backBtn, {borderColor: colors.border}]}
          accessibilityRole="button"
          accessibilityLabel={tt.guide.openLabel}
          hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
          <Ionicons name="help-circle-outline" size={22} color={colors.text} />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled">
        {shared && plan ? (
          // ── Curated plan confirmation (date + optional group) ──
          <View style={[styles.card, {backgroundColor: colors.card}]}>
            <Ionicons
              name="people-circle-outline"
              size={48}
              color={colors.primary}
              style={styles.cardIcon}
            />
            <Text style={[styles.invitedTo, {color: colors.textSecondary}]}>
              {tt.invitedTo}
            </Text>
            <Text style={[styles.planName, {color: colors.text}]}>
              {planName}
            </Text>
            {shared.g ? (
              <View style={styles.metaRow}>
                <Ionicons
                  name="people-outline"
                  size={16}
                  color={colors.primary}
                />
                <Text style={[styles.metaText, {color: colors.text}]}>
                  {tt.withGroup.replace('{{group}}', shared.g)}
                </Text>
              </View>
            ) : null}
            <View style={styles.metaRow}>
              <Ionicons
                name="calendar-outline"
                size={16}
                color={colors.primary}
              />
              <Text style={[styles.metaText, {color: colors.text}]}>
                {tt.willStart.replace(
                  '{{date}}',
                  formatDate(shared.s, language),
                )}
              </Text>
            </View>
            {durationClash ? (
              <View style={styles.metaRow}>
                <Ionicons
                  name="information-circle-outline"
                  size={16}
                  color={colors.primary}
                />
                <Text style={[styles.clashText, {color: colors.text}]}>
                  {tt.durationClash
                    .replace('{{mine}}', String(myDays))
                    .replace('{{group}}', String(groupDays))}
                </Text>
              </View>
            ) : null}
            <Text style={[styles.privacyNote, {color: colors.textSecondary}]}>
              {tt.privateProgress}
            </Text>
            {durationClash ? (
              <>
                <TouchableOpacity
                  style={[styles.primaryBtn, {backgroundColor: colors.primary}]}
                  onPress={onJoinGroupDays}
                  accessibilityRole="button"
                  accessibilityLabel={tt.joinGroupDuration.replace(
                    '{{n}}',
                    String(groupDays),
                  )}>
                  <Text
                    style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                    {tt.joinGroupDuration.replace('{{n}}', String(groupDays))}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.secondaryBtn, {borderColor: colors.primary}]}
                  onPress={() => void onJoin('keep')}
                  accessibilityRole="button"
                  accessibilityLabel={tt.joinKeepDuration.replace(
                    '{{n}}',
                    String(myDays),
                  )}>
                  <Text
                    style={[styles.primaryBtnText, {color: colors.primary}]}>
                    {tt.joinKeepDuration.replace('{{n}}', String(myDays))}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity
                style={[styles.primaryBtn, {backgroundColor: colors.primary}]}
                onPress={() => void onJoin()}
                accessibilityRole="button"
                accessibilityLabel={tt.join}>
                <Ionicons
                  name="checkmark-circle-outline"
                  size={20}
                  color={colors.onPrimary}
                />
                <Text
                  style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                  {tt.join}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        ) : custom ? (
          // ── Custom plan confirmation (its own content) ──
          <View style={[styles.card, {backgroundColor: colors.card}]}>
            <Ionicons
              name="create-outline"
              size={48}
              color={colors.primary}
              style={styles.cardIcon}
            />
            <Text style={[styles.invitedTo, {color: colors.textSecondary}]}>
              {tt.customInvitedTo}
            </Text>
            <Text style={[styles.planName, {color: colors.text}]}>
              {custom.name}
            </Text>
            <View style={styles.metaRow}>
              <Ionicons
                name="calendar-outline"
                size={16}
                color={colors.primary}
              />
              <Text style={[styles.metaText, {color: colors.text}]}>
                {tt.customMeta
                  .replace('{{days}}', String(custom.duration))
                  .replace('{{chapters}}', String(countPlanChapters(custom)))}
              </Text>
            </View>
            <Text style={[styles.privacyNote, {color: colors.textSecondary}]}>
              {tt.privateProgress}
            </Text>
            <TouchableOpacity
              style={[styles.primaryBtn, {backgroundColor: colors.primary}]}
              onPress={onImport}
              accessibilityRole="button"
              accessibilityLabel={tt.importPlan}>
              <Ionicons
                name="download-outline"
                size={20}
                color={colors.onPrimary}
              />
              <Text style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                {tt.importPlan}
              </Text>
            </TouchableOpacity>
          </View>
        ) : (
          // ── Code / link entry ──
          <View style={[styles.card, {backgroundColor: colors.card}]}>
            <Ionicons
              name="key-outline"
              size={44}
              color={colors.primary}
              style={styles.cardIcon}
            />
            <Text style={[styles.intro, {color: colors.textSecondary}]}>
              {tt.pasteOrCodeIntro}
            </Text>
            {pasteCandidate && !codeInput.trim() ? (
              <TouchableOpacity
                style={[
                  styles.pasteHint,
                  {
                    borderColor: colors.primary,
                    backgroundColor: colors.primary + '14',
                  },
                ]}
                onPress={usePasteCandidate}
                accessibilityRole="button"
                accessibilityLabel={tt.pasteDetected}>
                <Ionicons
                  name="clipboard-outline"
                  size={18}
                  color={colors.primary}
                />
                <Text style={[styles.pasteHintText, {color: colors.primary}]}>
                  {tt.pasteDetected}
                </Text>
              </TouchableOpacity>
            ) : null}
            <TextInput
              style={[
                styles.codeInput,
                {
                  color: colors.text,
                  borderColor: colors.border,
                  backgroundColor: colors.background,
                },
              ]}
              value={codeInput}
              onChangeText={text => {
                setCodeInput(text);
                if (error) setError(null);
              }}
              placeholder={tt.pasteOrCodePlaceholder}
              placeholderTextColor={colors.textSecondary}
              // A pasted link/payload is case-sensitive (base64url); curated
              // codes are upper-cased on decode anyway, so don't auto-capitalize.
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              onSubmitEditing={submitCode}
            />
            <TouchableOpacity
              style={[
                styles.primaryBtn,
                {backgroundColor: colors.primary},
                !codeInput.trim() && styles.btnDisabled,
              ]}
              disabled={!codeInput.trim()}
              onPress={submitCode}
              accessibilityRole="button"
              accessibilityLabel={tt.continueLabel}>
              <Text style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                {tt.continueLabel}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {error ? (
          <View style={styles.errorRow}>
            <Ionicons
              name="alert-circle-outline"
              size={18}
              color={colors.error}
            />
            <Text style={[styles.errorText, {color: colors.error}]}>
              {error}
            </Text>
          </View>
        ) : null}
      </ScrollView>

      <FeatureGuideModal
        visible={guideVisible}
        onClose={() => setGuideVisible(false)}
        {...getFeatureGuideContent('together', t)}
      />

      {/* R9-652 — switching to the group's days unmarks chapters: ask first. */}
      <ConfirmDialog
        visible={switchDrop !== null}
        title={tt.switchDurationTitle.replace('{{n}}', String(groupDays))}
        message={
          switchDrop === 1
            ? tt.switchDurationDropOne
            : tt.switchDurationDrop.replace(
                '{{dropped}}',
                String(switchDrop ?? 0),
              )
        }
        confirmLabel={tt.switchDurationConfirm.replace(
          '{{n}}',
          String(groupDays),
        )}
        cancelLabel={t.cancel}
        onConfirm={() => {
          setSwitchDrop(null);
          void onJoin('group');
        }}
        onCancel={() => setSwitchDrop(null)}
        destructive
        icon="warning-outline"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {fontSize: 20, fontWeight: '700', flex: 1},
  body: {padding: 16, paddingBottom: 40},
  card: {borderRadius: 20, padding: 24, alignItems: 'center'},
  cardIcon: {marginBottom: 8},
  invitedTo: {fontSize: 14, textAlign: 'center'},
  planName: {
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 12,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  metaText: {fontSize: 15, fontWeight: '600'},
  clashText: {fontSize: 14, lineHeight: 20, flexShrink: 1},
  privacyNote: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 18,
    marginBottom: 4,
  },
  intro: {fontSize: 14, lineHeight: 20, textAlign: 'center', marginBottom: 18},
  pasteHint: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginBottom: 14,
    alignSelf: 'stretch',
  },
  pasteHintText: {fontSize: 15, fontWeight: '700'},
  codeInput: {
    width: '100%',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
    fontSize: 18,
    letterSpacing: 1,
    textAlign: 'center',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 24,
    marginTop: 20,
    alignSelf: 'stretch',
  },
  secondaryBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
    borderWidth: 1.5,
    paddingVertical: 13,
    paddingHorizontal: 24,
    marginTop: 12,
    alignSelf: 'stretch',
  },
  btnDisabled: {opacity: 0.45},
  primaryBtnText: {fontSize: 16, fontWeight: '700', textAlign: 'center'},
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 16,
    paddingHorizontal: 8,
  },
  errorText: {flex: 1, fontSize: 14},
});
