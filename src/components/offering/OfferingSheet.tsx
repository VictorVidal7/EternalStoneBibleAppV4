/**
 * OfferingSheet — the "ofrenda" unlock flow (plan section C3).
 *
 * A single reverent screen: what unlocks, three fixed-amount tiers (all
 * granting the identical entitlement), the store-requirement legend, a
 * transparency line, and a restore link. Renders nothing (returns null)
 * whenever there's nothing useful to show a free user — already-unlocked and
 * billing-unavailable both degrade quietly rather than showing broken UI,
 * per the plan's sideload-degradation decision.
 *
 * Follows this codebase's established sheet pattern (a plain RN `Modal`
 * sliding from the bottom, not @gorhom/bottom-sheet, which is installed but
 * unused elsewhere) — see AddToCollectionSheet.tsx.
 *
 * Para la gloria de Dios Todopoderoso.
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Modal,
  View,
  Pressable,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import type {PurchasesPackage} from 'react-native-purchases';
import {Ionicons} from '@expo/vector-icons';
import {AppText} from '@components/ui/AppText';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {usePremium} from '@context/PremiumContext';
import {haptics} from '@lib/haptics';
import {focusTrapProps, a11yHiddenProps} from '@lib/a11y/focusTrap';
import {scaledFontSize} from '@lib/a11y/fontScale';
import {
  isBillingAvailable,
  getUnlockPackages,
  purchaseUnlock,
  restore as restoreOffering,
  STORE_CALL_TIMEOUT_MS,
} from '@lib/offering/offeringService';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
} from '@/styles/designTokens';

interface Props {
  visible: boolean;
  onClose: () => void;
}

type SheetState =
  | {kind: 'loading'}
  | {kind: 'unavailable'}
  | {kind: 'alreadyUnlocked'}
  | {kind: 'available'; packages: PurchasesPackage[]}
  | {kind: 'purchasing'}
  | {kind: 'restoring'}
  | {kind: 'success'}
  // The store has the reader's money (or is about to) but there is nothing
  // to celebrate yet. Shown IN the sheet, with its own close button, never
  // as a toast over the tier picker: the picker is an invitation to pay
  // again, which is the one thing this state must not suggest.
  | {kind: 'notice'; title: string; message: string};

export const OfferingSheet: React.FC<Props> = ({visible, onClose}) => {
  const {colors} = useTheme();
  // R9-676 — on the device a fixed `lineHeight` does not obey
  // `maxFontSizeMultiplier`: at the system font's maximum (2.0) the intro's
  // letter stopped at the compact cap (1.2×) but its lines went from 20 to
  // ~34 dp (the legend, 17 to ~29), and that air took the extras' height.
  // These long texts are drawn at sizes computed here, letter AND line with
  // the same compact cap, so the line grows with the letter and no further.
  const {fontScale} = useWindowDimensions();
  const compactText = (size: number, lineHeight: number) => ({
    fontSize: scaledFontSize(size, fontScale, 'compact'),
    lineHeight: scaledFontSize(lineHeight, fontScale, 'compact'),
  });
  const {t} = useLanguage();
  const toast = useToast();
  const {isPremium, isLoading: premiumLoading} = usePremium();
  const [state, setState] = useState<SheetState>({kind: 'loading'});

  const load = useCallback(async () => {
    if (isPremium) {
      setState({kind: 'alreadyUnlocked'});
      return;
    }
    setState({kind: 'loading'});
    const available = await isBillingAvailable();
    if (!available) {
      setState({kind: 'unavailable'});
      return;
    }
    const packages = await getUnlockPackages();
    if (packages.length === 0) {
      setState({kind: 'unavailable'});
      return;
    }
    // Cheapest first — a predictable reading order, with no tier singled
    // out or emphasized, so the picker doesn't read as steering givers
    // toward spending more.
    const sorted = [...packages].sort(
      (a, b) => a.product.price - b.product.price,
    );
    setState({kind: 'available', packages: sorted});
  }, [isPremium]);

  // `load` closes over `isPremium`, which changes the instant a purchase
  // succeeds (the entitlement listener flips it before `handlePurchase`
  // finishes setting the 'success' state). Keying this effect on `load`
  // itself would re-run it right then and clobber 'success' with
  // 'alreadyUnlocked' — a ref keeps the effect scoped to visibility changes
  // only, while still calling the latest `load` whenever it does run.
  const loadRef = useRef(load);
  loadRef.current = load;

  // R9-576 — one store call at a time (see runExclusive below). Declared
  // here because the open effect reads it too, with the latest `isPremium`.
  const busyRef = useRef(false);
  const isPremiumRef = useRef(isPremium);
  isPremiumRef.current = isPremium;

  // R9-670 — the store call outlives the sheet being closed (R9-576), so its
  // result can land with nobody looking. `visibleRef` tells that moment, and
  // `unseenNoticeRef` remembers a notice set then: the next opening shows it
  // instead of loading the tiers over it (an invitation to pay again, right
  // after «cobrado y sin activar» or «pago pendiente»). One opening only.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const unseenNoticeRef = useRef(false);

  useEffect(() => {
    // Also wait out PremiumContext's own initial cache read — otherwise an
    // already-unlocked reader briefly sees the tier picker before `isPremium`
    // resolves to true. `premiumLoading` only ever flips once, at mount, so
    // (unlike `load`) it's safe to depend on without re-triggering later.
    //
    // R9-576 — this sheet stays mounted when closed, and so does a store
    // call that has not answered yet. Reopening used to load the tiers over
    // it, and those tiers did nothing (the guard was still held). The call
    // still owns the state ('purchasing'/'restoring'), so it is left on
    // screen; its own result lands when it comes. The guard is NOT released
    // here: the sheet cannot tell a hung call from one still alive in the
    // store, and a second purchase beside a live one can charge twice.
    // Unless the entitlement already arrived: then `load` shows
    // 'alreadyUnlocked', which has no tiers to charge twice with.
    if (
      visible &&
      !premiumLoading &&
      (!busyRef.current || isPremiumRef.current)
    ) {
      // R9-670 — unless a notice arrived while the sheet was closed and has
      // not been read yet (and the entitlement did not arrive after it:
      // then `load` shows 'alreadyUnlocked', as above).
      const keepNotice = unseenNoticeRef.current && !isPremiumRef.current;
      unseenNoticeRef.current = false;
      if (keepNotice) return;
      loadRef.current().catch(() => setState({kind: 'unavailable'}));
    }
  }, [visible, premiumLoading]);

  // R9-670 — `purchasePackage` has no deadline on purpose (it is the store's
  // own payment screen; returning early would release the guard beside a
  // live purchase), so one that never returned left «Procesando…» with no
  // way out until the app restarted. After the deadline of every other
  // store call, the wait gains one line and a «Cerrar». It only closes the
  // sheet, like the back button: nothing is cancelled and the guard is NOT
  // released, so reopening still shows the wait, never the tiers. It can
  // also show under the store's payment screen while that is legitimately
  // open, which is why it says nothing about the payment itself.
  const [purchaseIsSlow, setPurchaseIsSlow] = useState(false);
  useEffect(() => {
    if (state.kind !== 'purchasing') {
      setPurchaseIsSlow(false);
      return;
    }
    const timer = setTimeout(
      () => setPurchaseIsSlow(true),
      STORE_CALL_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [state.kind]);

  // R9-577 — the entitlement can arrive while the sheet is open (a pending
  // payment that settles, a restore that lands late). The load effect above is
  // scoped to visibility on purpose, so nothing used to react: the notice kept
  // saying the extras were not active yet, and the tiers stayed tappable for
  // a purchase that would be a second one. Only those two states move;
  // 'purchasing'/'restoring'/'success' are left to their own flow (the
  // listener flips `isPremium` before a purchase sets 'success').
  useEffect(() => {
    if (isPremium && (state.kind === 'notice' || state.kind === 'available')) {
      // R9-670 — the notice is gone, so there is nothing unread to keep. Left
      // set, and with the entitlement revoked while the sheet stayed closed,
      // the next opening skipped the load and showed this «unlocked» state
      // to someone without the extras.
      unseenNoticeRef.current = false;
      setState({kind: 'alreadyUnlocked'});
    }
  }, [isPremium, state.kind]);

  // R9-576 — one store call at a time. Hiding the tiers ('purchasing') takes
  // a re-render, and two taps inside the same frame used to start two
  // purchases (two charges for a donation), the second result overwriting
  // the first one's notice. A ref answers in the same frame; it is released
  // when the call is done, whatever it returned.
  const runExclusive = useCallback(async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      await task();
    } finally {
      busyRef.current = false;
    }
  }, []);

  // R9-670 — a notice is read in the sheet. If the sheet is closed when it
  // lands (a store call that answered late), a toast says so with the
  // notice's own title, and the notice is kept for the next opening.
  const showNotice = useCallback(
    (title: string, message: string) => {
      setState({kind: 'notice', title, message});
      if (!visibleRef.current) {
        unseenNoticeRef.current = true;
        toast.info(title);
      }
    },
    [toast],
  );

  const handlePurchase = useCallback(
    async (pkg: PurchasesPackage) => {
      haptics.tap();
      setState({kind: 'purchasing'});
      const outcome = await purchaseUnlock(pkg);
      if (outcome.status === 'success') {
        haptics.success();
        setState({kind: 'success'});
        // R9-670 — «Gracias» is in the sheet; closed, a toast says it. The
        // entitlement IS active here (R9-17), which is all the toast claims.
        if (!visibleRef.current) {
          toast.success(t.offering.purchaseLateSuccess);
        }
      } else if (outcome.status === 'cancelled') {
        // Silence, no guilt — just return to the tier picker.
        await load();
      } else if (outcome.status === 'notActivated') {
        // R9-17 — charged, but the entitlement is not active: neither
        // «Gracias» (everything is still locked) nor «Inténtalo de nuevo».
        showNotice(
          t.offering.notActivatedTitle,
          t.offering.notActivatedMessage,
        );
      } else if (outcome.status === 'pending') {
        // R9-18 — the payment is under way (cash/transfer): not a failure,
        // and above all not something to ask the reader to repeat.
        showNotice(t.offering.pendingTitle, t.offering.pendingMessage);
      } else if (outcome.status === 'alreadyOwned') {
        // The store already has a record of this entitlement (e.g. a
        // reinstall or a previous purchase that hasn't synced locally
        // yet) — restore it directly instead of surfacing a scary
        // generic error for something that isn't a failure.
        const restored = await restoreOffering();
        if (restored.status === 'restored') {
          haptics.success();
          toast.success(t.offering.restoreSuccess);
          setState({kind: 'success'});
        } else if (restored.status === 'error') {
          // R9-16 — the store could not be asked: say that, not "failed".
          toast.error(t.offering.restoreError);
          await load();
        } else {
          // R9-17 — the store says this offering is already theirs and it
          // answered the restore, yet the entitlement is not active
          // ('notFound': a payment still pending; 'notActivated': the
          // purchase is on the account without its entitlement).
          // This used to say «Inténtalo de nuevo» about something the
          // store already holds.
          showNotice(
            t.offering.notActivatedTitle,
            t.offering.notActivatedMessage,
          );
        }
      } else {
        toast.error(t.offering.purchaseError);
        await load();
      }
    },
    [load, showNotice, t, toast],
  );

  const handleRestore = useCallback(async () => {
    haptics.tap();
    setState({kind: 'restoring'});
    const restored = await restoreOffering();
    if (restored.status === 'restored') {
      toast.success(t.offering.restoreSuccess);
      setState({kind: 'success'});
    } else if (restored.status === 'notActivated') {
      // R9-574 — the store answered and the offering IS on the account, but
      // the entitlement is not active: the same notice that sent the reader
      // here, never «No encontramos una ofrenda».
      showNotice(t.offering.notActivatedTitle, t.offering.notActivatedMessage);
    } else if (restored.status === 'notFound') {
      // Only the store itself may say "no offering on this account" (R9-16),
      // and even then a payment still pending is not denied (R9-574).
      toast.info(t.offering.restoreNotFound);
      await load();
    } else {
      toast.error(t.offering.restoreError);
      await load();
    }
  }, [load, showNotice, t, toast]);

  const handleClose = useCallback(() => {
    haptics.tap();
    onClose();
  }, [onClose]);

  // Shared between the tier-picker ('available'/'purchasing'/'restoring')
  // and 'alreadyUnlocked' branches so the two never drift out of sync.
  const renderExtrasList = () => (
    <>
      <AppText
        scaleRole="compact"
        style={[styles.extrasListTitle, {color: colors.text}]}>
        {t.offering.extrasListTitle}
      </AppText>
      <View style={styles.extrasList}>
        {t.offering.extras.map((extra, index) => (
          <View key={index} style={styles.extraRow}>
            <Ionicons
              name="checkmark-circle-outline"
              size={16}
              color={colors.primary}
              style={styles.extraIcon}
            />
            <View style={styles.extraTextCol}>
              <AppText
                scaleRole="compact"
                style={[styles.extraTitle, {color: colors.text}]}>
                {extra.title}
              </AppText>
              <AppText
                scaleRole="compact"
                allowFontScaling={false}
                style={[
                  styles.extraText,
                  compactText(fontSizes.sm, 19),
                  {color: colors.textSecondary},
                ]}>
                {extra.desc}
              </AppText>
            </View>
          </View>
        ))}
      </View>
    </>
  );

  // Nothing useful to show — degrade quietly instead of a broken empty sheet.
  // Also resets `visible` in the parent context (not just local render
  // state): without this, a second `open()` call after an 'unavailable'
  // resolution sets an already-true `visible` to true again, React bails on
  // the no-op update, and the load effect (keyed on `visible`) never reruns
  // — every tap after the first silently does nothing.
  useEffect(() => {
    if (state.kind === 'unavailable') {
      onClose();
    }
  }, [state.kind, onClose]);

  if (visible && state.kind === 'unavailable') {
    return null;
  }

  return (
    <Modal
      visible={visible && state.kind !== 'unavailable'}
      transparent
      animationType="slide"
      onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropTouch}
          onPress={handleClose}
          {...a11yHiddenProps()}
        />
        <View
          style={[
            styles.sheet,
            {backgroundColor: colors.cardSolid, borderTopColor: colors.border},
          ]}
          {...focusTrapProps()}>
          <View style={styles.handle} />

          {state.kind === 'loading' && (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          )}

          {state.kind === 'alreadyUnlocked' && (
            <>
              {/* R9-418 — the same 7 extras as the picker: they scroll, the
                  close button stays in reach below. */}
              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}>
                <View style={styles.centerState}>
                  <View
                    style={[
                      styles.badge,
                      {backgroundColor: colors.primary + '22'},
                    ]}>
                    <Ionicons name="leaf" size={28} color={colors.primary} />
                  </View>
                  <AppText
                    scaleRole="display"
                    style={[styles.title, {color: colors.text}]}>
                    {t.offering.settingsUnlockedTitle}
                  </AppText>
                </View>

                {/* Full-width, unlike the centered badge/title above — this is
                  the same informational list the tier picker shows, just
                  with no pricing/purchase UI since there's nothing left to
                  unlock. */}
                {renderExtrasList()}
              </ScrollView>

              <TouchableOpacity
                style={[styles.doneButton, {backgroundColor: colors.primary}]}
                onPress={handleClose}
                accessibilityRole="button"
                accessibilityLabel={t.offering.close}>
                <AppText
                  scaleRole="compact"
                  style={[styles.doneText, {color: colors.onPrimary}]}>
                  {t.offering.close}
                </AppText>
              </TouchableOpacity>
            </>
          )}

          {state.kind === 'success' && (
            <View style={styles.centerState}>
              <View
                style={[
                  styles.badge,
                  {backgroundColor: colors.primary + '22'},
                ]}>
                <Ionicons name="leaf" size={28} color={colors.primary} />
              </View>
              <AppText
                scaleRole="display"
                style={[styles.title, {color: colors.text}]}>
                {t.offering.thankYouTitle}
              </AppText>
              <AppText
                scaleRole="compact"
                style={[styles.message, {color: colors.textSecondary}]}>
                {t.offering.thankYouMessage}
              </AppText>
              <TouchableOpacity
                style={[styles.doneButton, {backgroundColor: colors.primary}]}
                onPress={handleClose}
                accessibilityRole="button"
                accessibilityLabel={t.offering.close}>
                <AppText
                  scaleRole="compact"
                  style={[styles.doneText, {color: colors.onPrimary}]}>
                  {t.offering.close}
                </AppText>
              </TouchableOpacity>
            </View>
          )}

          {state.kind === 'notice' && (
            <View style={styles.centerState}>
              <View
                style={[
                  styles.badge,
                  {backgroundColor: colors.primary + '22'},
                ]}>
                <Ionicons
                  name="time-outline"
                  size={28}
                  color={colors.primary}
                />
              </View>
              <AppText
                scaleRole="display"
                style={[styles.title, {color: colors.text}]}>
                {state.title}
              </AppText>
              <AppText
                scaleRole="compact"
                style={[styles.message, {color: colors.textSecondary}]}>
                {state.message}
              </AppText>
              <TouchableOpacity
                style={[styles.doneButton, {backgroundColor: colors.primary}]}
                onPress={handleClose}
                accessibilityRole="button"
                accessibilityLabel={t.offering.close}>
                <AppText
                  scaleRole="compact"
                  style={[styles.doneText, {color: colors.onPrimary}]}>
                  {t.offering.close}
                </AppText>
              </TouchableOpacity>
            </View>
          )}

          {(state.kind === 'available' ||
            state.kind === 'purchasing' ||
            state.kind === 'restoring') && (
            <>
              {/* R9-418 — the title, the offering's framing and the extras
                  scroll inside a sheet capped below the top of the screen;
                  the tiers, the store legend, the transparency line and the
                  restore link stay outside the scroll, always in view. */}
              <ScrollView
                style={styles.scroll}
                contentContainerStyle={styles.scrollContent}>
                <AppText
                  scaleRole="display"
                  style={[styles.title, {color: colors.text}]}>
                  {t.offering.sheetTitle}
                </AppText>
                <AppText
                  scaleRole="compact"
                  allowFontScaling={false}
                  style={[
                    styles.intro,
                    compactText(fontSizes.sm, 20),
                    {color: colors.textSecondary},
                  ]}>
                  {t.offering.sheetIntro}
                </AppText>

                {renderExtrasList()}
              </ScrollView>

              {state.kind === 'available' && (
                <View style={styles.tierRow}>
                  {state.packages.map(pkg => (
                    <Pressable
                      key={pkg.identifier}
                      onPress={() => runExclusive(() => handlePurchase(pkg))}
                      accessibilityRole="button"
                      accessibilityLabel={pkg.product.priceString}
                      style={[styles.tierCard, {borderColor: colors.border}]}>
                      {/* R9-676 — the amount does not grow with the system
                          font: at the display cap (1.3) «MX$119.00» split
                          into «MX$119.0» / «0» in a third of the row, and the
                          taller row took its height from the scroll above
                          (the extras). At 18 it is still the largest text
                          outside the scroll, and it can wrap rather than
                          ever truncate (no `numberOfLines`). */}
                      <AppText
                        maxFontSizeMultiplier={1}
                        style={[styles.tierPrice, {color: colors.text}]}>
                        {pkg.product.priceString}
                      </AppText>
                    </Pressable>
                  ))}
                </View>
              )}

              {(state.kind === 'purchasing' || state.kind === 'restoring') && (
                <View style={styles.centerState}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <AppText
                    scaleRole="compact"
                    style={[styles.message, {color: colors.textSecondary}]}>
                    {state.kind === 'purchasing'
                      ? t.offering.purchasing
                      : t.offering.restoring}
                  </AppText>
                  {/* R9-670 — the way out of a purchase the store never
                      answered. It closes the sheet and nothing else. */}
                  {state.kind === 'purchasing' && purchaseIsSlow && (
                    <>
                      <AppText
                        scaleRole="compact"
                        style={[styles.message, {color: colors.textSecondary}]}>
                        {t.offering.purchaseSlowMessage}
                      </AppText>
                      <TouchableOpacity
                        style={[
                          styles.doneButton,
                          {backgroundColor: colors.primary},
                        ]}
                        onPress={handleClose}
                        accessibilityRole="button"
                        accessibilityLabel={t.offering.close}>
                        <AppText
                          scaleRole="compact"
                          style={[styles.doneText, {color: colors.onPrimary}]}>
                          {t.offering.close}
                        </AppText>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              )}

              <AppText
                scaleRole="compact"
                allowFontScaling={false}
                style={[
                  styles.legend,
                  compactText(fontSizes.xs, 17),
                  {color: colors.textTertiary},
                ]}>
                {t.offering.legend}
              </AppText>
              <AppText
                scaleRole="compact"
                allowFontScaling={false}
                style={[
                  styles.legend,
                  compactText(fontSizes.xs, 17),
                  {color: colors.textTertiary},
                ]}>
                {t.offering.transparency}
              </AppText>

              <Pressable
                onPress={() => runExclusive(handleRestore)}
                disabled={state.kind !== 'available'}
                accessibilityRole="button"
                accessibilityLabel={t.offering.restoreLink}
                style={styles.restoreLink}>
                <AppText
                  scaleRole="compact"
                  style={[styles.restoreLinkText, {color: colors.primary}]}>
                  {t.offering.restoreLink}
                </AppText>
              </Pressable>
            </>
          )}
        </View>
        {/* R9-560 — toasts fired while this modal is open draw here, in its window. */}
        <ToastHost />
      </View>
    </Modal>
  );
};

export default OfferingSheet;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: staticColors.overlayBlack45,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    ...StyleSheet.absoluteFill,
  },
  sheet: {
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    paddingBottom: spacing['2xl'],
    gap: spacing.sm,
    // R9-418 — taller content used to run off the top of the screen.
    maxHeight: '90%',
  },
  scroll: {flexShrink: 1},
  scrollContent: {gap: spacing.sm},
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: staticColors.glassWhite25,
    marginBottom: spacing.xs,
  },
  centerState: {
    alignItems: 'center',
    paddingVertical: spacing.xl,
    gap: spacing.sm,
  },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xs,
  },
  title: {fontSize: fontSizes.lg, fontWeight: '800', textAlign: 'center'},
  intro: {
    fontSize: fontSizes.sm,
    lineHeight: 20,
    textAlign: 'center',
    marginBottom: spacing.xs,
  },
  message: {
    fontSize: fontSizes.sm,
    lineHeight: 20,
    textAlign: 'center',
  },
  extrasListTitle: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
  },
  extrasList: {gap: spacing.sm},
  extraRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
  },
  extraIcon: {marginTop: 2},
  extraTextCol: {flex: 1, gap: 1},
  extraTitle: {fontSize: fontSizes.sm, fontWeight: '700'},
  extraText: {fontSize: fontSizes.sm, lineHeight: 19},
  tierRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  tierCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    paddingVertical: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  tierPrice: {fontSize: fontSizes.md, fontWeight: '800'},
  legend: {
    fontSize: fontSizes.xs,
    lineHeight: 17,
    marginTop: spacing.sm,
  },
  restoreLink: {
    alignSelf: 'center',
    paddingVertical: spacing.sm,
  },
  restoreLinkText: {fontSize: fontSizes.sm, fontWeight: '600'},
  doneButton: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: borderRadius.lg,
    alignItems: 'center',
    alignSelf: 'center',
    marginTop: spacing.sm,
  },
  doneText: {
    fontSize: fontSizes.md,
    fontWeight: '700',
  },
});
