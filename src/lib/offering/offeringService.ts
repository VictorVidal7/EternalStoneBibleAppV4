/**
 * Offering service — the ONLY module that talks to react-native-purchases
 * (RevenueCat) directly. Everything else (premiumStore, PremiumContext, and
 * eventually the offering/donation UI in a later tanda) goes through this
 * wrapper, so the SDK itself can be swapped or mocked without touching
 * consumers. Mirrors the app's established lazy-require pattern (see
 * AuthContext.tsx / logger.ts's Crashlytics loader) so a missing/unlinked
 * native module never crashes the app or jest.
 *
 * Android-first: only an Android product/entitlement setup exists today (see
 * the plan) — nothing here hard-blocks iOS at the code level, so adding an
 * iOS key/products later needs no rewiring here. Dormant by design until:
 *  1. `apiKey` below is set to a real key from https://app.revenuecat.com
 *     (leave empty to keep the system dormant — the default today).
 *  2. The app is installed from an app store (Play Billing doesn't work on a
 *     sideloaded APK) — isBillingAvailable() reflects this at runtime.
 * Until both hold, every function here safely no-ops and usePremium()
 * behaves exactly as it did before this module existed (local flag only).
 *
 * Para la gloria de Dios Todopoderoso.
 */

import {logger} from '@lib/utils/logger';
import {withTimeout} from '@lib/utils/withTimeout';
import {setCachedEntitlement} from './entitlementCache';
import {getPendingLinkUid, setPendingLinkUid} from './pendingLink';
import type {
  CustomerInfo,
  PurchasesPackage,
  PurchasesStoreProduct,
} from 'react-native-purchases';

// RevenueCat's Android public SDK key for the "Eternal Stone Bible" app
// (project "Eternal Stone"). Client-safe public key (like a Firebase
// apiKey), not a secret — fine to commit.
let apiKey = 'goog_pNQZBGDwlYVmDydhAtPBIVvVDbY';

/** Test-only: simulates a configured API key without editing the constant above. */
export function __setApiKeyForTests(key: string): void {
  apiKey = key;
}

/** RevenueCat entitlement identifier configured in the dashboard. */
export const ENTITLEMENT_ID = 'extras';
/** RevenueCat offering identifier holding the 3 unlock-tier packages. */
export const OFFERING_ID = 'default';
/** Consumable donation product ids (Play Console), not tied to any entitlement. */
export const DONATION_PRODUCT_IDS = [
  'donacion_1',
  'donacion_2',
  'donacion_3',
  'donacion_4',
] as const;
/**
 * R9-585 — every offering ("ofrenda") product the store has sold at any time,
 * by its store id: the three tiers of OFFERING_ID. The offering only says
 * what is on sale today; a purchase is kept by the store account for good, so
 * «does this account hold an offering» (hasOfferingPurchase) cannot depend on
 * today's packages alone. The ids are the ones this repo's device logs show
 * (the Play Console was not opened to confirm that no other was ever sold).
 * A tier added later counts while it is in the offering; it has to be added
 * here before it is ever taken off it. Never a donation id.
 */
const OFFERING_PRODUCT_IDS_EVER_SOLD: readonly string[] = [
  'ofrenda_1',
  'ofrenda_2',
  'ofrenda_3',
];

/**
 * R9-655 — how long a store call that shows no store screen may take: the
 * wait before a purchase (a restore still alive, the logIn of the account in
 * session, the retry of a pending link: one deadline for all of it), the
 * re-read that confirms a purchase, and a restore, which has two in a row
 * since R9-593: the wait for the account link, then the store call (up to
 * twice this in all; the store call asked a second time, R9-666, runs inside
 * the deadline of the first). The sheets hold their one-call guard until the
 * call returns (R9-576), so one that never returned left them on «Procesando…»
 * until the app restarted. NOT the purchase itself (`purchasePackage`): it
 * is the store's own payment screen, alive for as long as the reader takes,
 * and returning early would release the guard beside a live purchase (two
 * tiers are two products: two charges).
 */
export const STORE_CALL_TIMEOUT_MS = 30_000;

export type EntitlementListener = (isUnlocked: boolean) => void;

export type PurchaseOutcome =
  | {status: 'success'}
  | {status: 'cancelled'}
  | {status: 'alreadyOwned'}
  /** The store charged, but the entitlement is not active (R9-17). */
  | {status: 'notActivated'}
  /** The payment was started and is awaiting confirmation (R9-18). */
  | {status: 'pending'}
  | {status: 'error'; message: string};

/**
 * `'notFound'` = the store answered, and the account holds no offering.
 * `'notActivated'` = the store answered, the account DOES hold an offering,
 * and the entitlement is not active (R9-574). `'error'` = the store could
 * not be asked. Never collapse any two of them (R9-16).
 */
export type RestoreOutcome =
  | {status: 'restored'}
  | {status: 'notActivated'}
  | {status: 'notFound'}
  | {status: 'error'};

type PurchasesStatic = {
  configure: (config: {apiKey: string; appUserID?: string}) => void;
  addCustomerInfoUpdateListener: (cb: (info: CustomerInfo) => void) => void;
  removeCustomerInfoUpdateListener: (cb: (info: CustomerInfo) => void) => void;
  getCustomerInfo: () => Promise<CustomerInfo>;
  getOfferings: () => Promise<{
    all: Record<string, {availablePackages: PurchasesPackage[]}>;
  }>;
  getProducts: (
    ids: string[],
    type?: 'SUBSCRIPTION' | 'NON_SUBSCRIPTION',
  ) => Promise<PurchasesStoreProduct[]>;
  purchasePackage: (
    pkg: PurchasesPackage,
  ) => Promise<{customerInfo: CustomerInfo}>;
  purchaseStoreProduct: (
    product: PurchasesStoreProduct,
  ) => Promise<{customerInfo: CustomerInfo}>;
  restorePurchases: () => Promise<CustomerInfo>;
  logIn: (uid: string) => Promise<{customerInfo: CustomerInfo}>;
  isAnonymous?: () => Promise<boolean>;
  getAppUserID?: () => Promise<string>;
  invalidateCustomerInfoCache: () => Promise<void>;
  canMakePayments: () => Promise<boolean>;
  setLogHandler: (handler: (level: string, message: string) => void) => void;
  PURCHASES_ERROR_CODE: {
    PURCHASE_CANCELLED_ERROR: string;
    PRODUCT_ALREADY_PURCHASED_ERROR: string;
    PAYMENT_PENDING_ERROR?: string;
  };
};

let _purchases: PurchasesStatic | null | undefined;
function getPurchases(): PurchasesStatic | null {
  if (_purchases !== undefined) return _purchases;
  try {
    const mod = require('react-native-purchases');
    _purchases = (mod.default || mod) as PurchasesStatic;
  } catch {
    _purchases = null;
  }
  return _purchases;
}

/** Test-only: forces the next getPurchases() call to re-resolve the module. */
export function __resetForTests(): void {
  _purchases = undefined;
  configured = false;
  lastKnownUnlocked = null;
  sessionUid = null;
  pendingUid = null;
  pendingLinkRead = null;
  newerAnswers = 0;
  requestedUid = null;
  linkAsks = 0;
  logInsOut = 0;
  answeredUid = null;
  linkInFlight = null;
  startLinkDecided = null;
  decideStartLink = null;
  linkAnswersApplied = 0;
  startedAnonymous = null;
  startedAnonymousSaid = false;
  startedOnAccountSaid = false;
  extrasAnswers = 0;
  sdkCustomer = null;
  sdkCustomerExtrasAnswers = 0;
  unreadLinkUid = null;
  whoAsksOut.clear();
  liveRestores.clear();
  listeners.clear();
  apiKey = '';
}

let configured = false;
/**
 * R9-582 — the account in session in the app, or `null` (anonymous, or
 * nobody). In memory only: Firebase's first auth event of every process says
 * it again. Written by setSessionAccount (AuthContext's listener, on every
 * event), by linkUser and linkUpgradedUser (whose callers pass the account
 * in session: the redemption only if its account is still in session when
 * the server answers, R9-592), and cleared by forgetSessionAccount. A pending link
 * is noted and retried only for this account.
 */
let sessionUid: string | null = null;
/** An account change whose logIn has not gone through yet (R9-135). */
let pendingUid: string | null = null;
/**
 * R9-594 — the pending link on disk, read once per process and shared by
 * initialize() and by a purchase or a restore (settleSessionLink), whichever
 * comes first. initialize() reads it only after its first getCustomerInfo(),
 * and the service is `configured` before that: a purchase or a restore made
 * meanwhile did not know of the pending link and went to the store on the
 * customer RevenueCat was still on. Resolves to what the disk held; never
 * rejects. A link noted in memory while the read was out is kept: it is newer.
 */
let pendingLinkRead: Promise<string | null> | null = null;
/**
 * R9-587 — how many logIn, purchase and restore calls RevenueCat has ANSWERED
 * in this process (one that failed, or a purchase that was cancelled, does
 * not count). Each of them hands back a CustomerInfo that is applied.
 * initialize() uses it to tell whether its first read was overtaken by a
 * newer answer.
 */
let newerAnswers = 0;
function readPendingLinkOnce(): Promise<string | null> {
  pendingLinkRead ??= getPendingLinkUid().then(stored => {
    if (stored !== null && pendingUid === null) pendingUid = stored;
    return stored;
  });
  return pendingLinkRead;
}
/**
 * The uid of the last logIn this process asked RevenueCat for. R9-809 — or
 * the one linkUser noted before reading the customer first. It stays noted
 * when that read fails and no logIn is asked, as it does after a logIn that
 * failed: initialize() and linkUpgradedUser then leave that account alone
 * for the rest of the process, and only another linkUser tries again.
 */
let requestedUid: string | null = null;
/**
 * R9-870 (round 3, revM3's A6) — how many times this process wrote
 * `requestedUid` (linkUser before its read, and every logIn asked), and how
 * many logIn calls are out with no answer yet (one that failed is answered).
 * The retry of an unread link compares the first before and after it asks
 * the SDK, and needs the second at zero (sdkSaysItIsOn).
 */
let linkAsks = 0;
let logInsOut = 0;
/**
 * R9-666 — the customer RevenueCat answers for, as far as this process
 * knows: the uid of the last logIn that ANSWERED (one that failed moved
 * nothing, the same rule as newerAnswers). `null` until one does: the SDK is
 * then on whoever it remembered from an earlier process, and only the SDK
 * can name them (R9-135; customerAskedOn asks it). A restore and
 * refreshEntitlement() read it before their store call and again when it
 * answers: if it changed, the answer is the picture of the customer that
 * left, and it is not applied to whoever came in. Not the account in session
 * (`sessionUid`): after a sign-out RevenueCat keeps answering for the last
 * uid linked (R9-119), so an answer for it is still the right one.
 */
let answeredUid: string | null = null;
/**
 * R9-666 — the customer RevenueCat was on when a store call was asked, for
 * that call to compare with `answeredUid` when its answer is back. Call it in
 * the same turn as the store call, right before it; read the function it
 * returns only once the answer is here.
 *
 * With a logIn already answered in this process, that is `answeredUid` as it
 * was. On a cold start (`answeredUid` still `null`) the first logIn that
 * answers meanwhile takes it from `null` to a uid, and that alone does not
 * say whether the customer changed: the SDK may have been on that same uid
 * all along (it remembered the account from an earlier process), on another
 * account, or on a `$RCAnonymousID`. Taking every such step for a change
 * dropped the restore of someone who had paid (`'error'`, the tiers back on
 * screen, and a tap on one went to the store); taking none for a change
 * lends the extras of the account the SDK remembered. So the SDK is asked
 * who it is on (getAppUserID), and only its own word counts:
 * - the same uid as the logIn that answered: no change, the answer applies;
 * - any other id, a `$RCAnonymousID` included (what a logIn does with what
 *   was restored under one has not been measured on a device, R9-135): a
 *   change, the answer is dropped, as before (a restore then asks the store
 *   once more for an answer asked on a `$RCAnonymousID`: askAgainOnceIf);
 * - no word from the SDK (an older SDK without the call, a rejection, or an
 *   answer that is not here yet when the store call is): unknown, and the
 *   answer is dropped, as before.
 * The SDK is asked and never waited for: nothing is added between the wait
 * for the session's link (settleSessionLink) and the store call, and a
 * getAppUserID() that never returns holds nothing.
 *
 * What this rests on: the SDK reads its id when it is ASKED. In the
 * installed SDK getAppUserID() and the store call asked right after it go
 * out in that order (read in its code, not measured on a device, and no
 * test here can hold it). An SDK that read the id when it DELIVERS would
 * name the customer the logIn moved it to: every first logIn would look
 * like no change, and nothing would be dropped on a cold start (as before
 * R9-666). To be read again when react-native-purchases is upgraded.
 */
function customerAskedOn(Purchases: PurchasesStatic): () => string | null {
  const known = answeredUid;
  if (known !== null) return () => known;
  let sdkUid: string | null = null;
  try {
    void Promise.resolve(Purchases.getAppUserID?.()).then(
      id => {
        if (typeof id === 'string' && id !== '') sdkUid = id;
      },
      () => undefined,
    );
  } catch {
    // The SDK could not be asked: unknown.
  }
  // Still no logIn answered: nobody moved the SDK, whoever it is on.
  return () => (answeredUid === null ? null : sdkUid);
}
/**
 * R9-593 — the last logIn asked for, while it is still out: whose it is, and
 * a promise that settles (it never rejects) when logInAs is done with it:
 * `true` if RevenueCat answered for that uid, `false` if it failed (and was
 * noted, or not: notePendingLink). Only the last one: the installed SDK sends
 * logIn requests one at a time and in order, so the earlier ones are back by
 * then. A purchase and a restore wait for it (settleSessionLink).
 * R9-667 — linkUpgradedUser's is in flight from before it asks
 * isAnonymous(), and settles `true` when it ends up asking for no logIn.
 * R9-809 — so is linkUser's while it reads the customer before its logIn.
 * R9-835 — and while it waits for the SDK to say whether it started
 * anonymous; if that does not come in time it settles `false`, with no
 * logIn asked (startedAnonymousInTime).
 */
let linkInFlight: {uid: string; done: Promise<boolean>} | null = null;
/**
 * R9-888 — set while initialize() runs its first read (and the pending
 * retry) after configuring the SDK: an account that came before configure
 * has no link in flight yet, and a purchase or a restore tapped then went
 * to the store on the customer the SDK was on (another account's).
 * settleSessionLink waits for it; it settles when the start link is in
 * flight or decided, or initialize() ends.
 */
let startLinkDecided: Promise<void> | null = null;
let decideStartLink: (() => void) | null = null;
/**
 * revM2 (variante) — the account whose linkUser asked no logIn because the
 * read before it failed (R9-809), or, R9-835, because the SDK did not say in
 * time whether it started anonymous; R9-834 — or that initialize() did not
 * link at its end because that read failed (P1); R9-857 (a) — or because
 * the SDK did not say who it is on (getAppUserID() rejected, or did not
 * answer in time: P1 again). Memory only. A purchase reads, if nothing was
 * read yet, and links it before calling the store (retryUnreadLink); if
 * that read fails again, or the SDK still has not said whether it started
 * anonymous (R9-835), nothing is charged (R9-870: unless, after that read
 * failed, the SDK asked again says it is on this account). Never cleared:
 * a logIn that answered retires it (answeredUid).
 */
let unreadLinkUid: string | null = null;
/**
 * R9-870 — the getAppUserID() calls of P1 and of the retry of an unread link
 * that have not settled yet (askWhoTheSdkIsOn). While one is out, the retry
 * does not ask again (sdkSaysItIsOn): an SDK that did not answer that
 * question once is not waited for again on every sale.
 */
const whoAsksOut = new Set<Promise<unknown>>();
/**
 * R9-667 — how many logIn answers of this process were APPLIED (answered,
 * and their CustomerInfo read: one that could not be read said nothing about
 * the extras). A purchase reads it before and after its wait for the
 * session's link: if it moved, what the app knows about the extras is what a
 * logIn said during that wait (purchaseUnlock).
 */
let linkAnswersApplied = 0;
/**
 * R9-135 (rama N) — whether the SDK was on one of its own `$RCAnonymousID`
 * ids when initialize() configured it (isAnonymous(), asked once right after
 * configure). RevenueCat's logOut is never called (R9-119), so the SDK's id
 * changes only through a logIn that answers: «started anonymous and no logIn
 * has answered» means «still on that anonymous id» (restoreAfterLogIn).
 * Resolves `false` if the SDK cannot say; never rejects. `null` until
 * initialize() asks.
 */
let startedAnonymous: Promise<boolean> | null = null;
/**
 * R9-835 — whether startedAnonymous has settled: the SDK said whether it
 * started anonymous, or could not say (`false`). While it has not, the
 * retry of an unread link neither reads nor links (retryUnreadLink).
 */
let startedAnonymousSaid = false;
/**
 * R9-869 (V1, decided by Victor, 2026-12-08) — `true` once isAnonymous()
 * ANSWERED `false` (not a rejection, not a silence): the SDK did not start on
 * a `$RCAnonymousID`. P1 then asks for the logIn of the account in session
 * even when getAppUserID() answered no id (linkSessionAccountAtStart).
 */
let startedOnAccountSaid = false;
/**
 * R9-835 — startedAnonymous, waited for no longer than a store call that
 * shows no store screen (STORE_CALL_TIMEOUT_MS, the deadline P1 puts on the
 * SDK's other word about itself, getAppUserID). `null` if the SDK has not
 * said by then. Only linkUser waits through this: with nothing read and an
 * isAnonymous() that never answered it stayed in flight for the whole
 * process, and a link in flight holds every purchase and every «Restaurar»
 * until their own deadline (`'error'` every 30 s, nothing charged; revM3's
 * Q1). One deadline per call: a later call asks again, and an answer that
 * came late is read then. Never rejects.
 */
async function startedAnonymousInTime(): Promise<boolean | null> {
  try {
    return await withTimeout(
      async () => (await startedAnonymous) === true,
      STORE_CALL_TIMEOUT_MS,
      'whether the SDK started anonymous',
    );
  } catch (err) {
    logger.warn(
      'offeringService: the SDK did not say whether it is anonymous',
      {
        component: 'offeringService',
        action: 'linkUser',
        error: err,
      },
    );
    return null;
  }
}
/**
 * R9-655 — the store calls of restore() that have not come back, each as a
 * promise that settles (never rejects) when its call is done with, answer
 * applied (and the one more call of R9-666, when it is made: both are one
 * entry here). restore()'s deadline answers the sheet and releases its
 * one-call guard (R9-576) while `restorePurchases` can still be alive in the
 * store: a purchase waits for these before it charges (purchaseUnlock).
 */
const liveRestores = new Set<Promise<void>>();
/**
 * R9-9 — `null` means "RevenueCat has not answered yet in this process", and
 * that is NOT the same as "not unlocked". This used to be a plain `boolean`
 * initialised to `false` on every process start, which made the dedupe below
 * read `false === false` on the first answer of any launch where the
 * entitlement was INACTIVE — so it returned early, before writing the cache
 * and before notifying. A stale `'true'` in the secure cache was therefore
 * never corrected: paid access survived a refund, and the second user of a
 * shared phone inherited the first one's premium. Only uninstalling cleared
 * it (`grep` of SecureStore: `entitlementCache.ts` is the sole writer, and
 * neither sign-out, nor delete-account, nor the Settings reset touch it).
 *
 * The defect was asymmetric — only the direction that TAKES ACCESS AWAY
 * failed — which is exactly why no test and no manual pass caught it.
 */
let lastKnownUnlocked: boolean | null = null;
const listeners = new Set<EntitlementListener>();
/**
 * R9-684 — how many answers WITH the extras have been handed to
 * handleCustomerInfo in this process (a logIn, a purchase, a restore, a read,
 * or the SDK's listener), counted before its dedupe: the listener can apply a
 * logIn's answer first, and the logIn's own call then changes nothing.
 * A restore and refreshEntitlement() read it in the same turn as their store
 * call and again when it answers (answeredLater). R9-814 — so does the silent
 * restore after a logIn (restoreAfterLogIn). Whose each answer was is not
 * looked at here; B2 has its own count (sdkCustomerExtrasAnswers, R9-813).
 */
let extrasAnswers = 0;
/**
 * R9-813 — the RevenueCat customer the last answer to a call of THIS service
 * was the picture of (customerOf: a read, a purchase, a restore, a logIn; not
 * the SDK's listener), or `null` if that answer did not say. The SDK answers
 * a call for the customer it is on, so while the SDK has not left the id it
 * started on (requestLogIn's nobodyMovedIt) this names that id's customer.
 * Only B2 reads it, through sdkCustomerExtrasAnswers.
 */
let sdkCustomer: string | null = null;
/**
 * R9-135 (B2), R9-813 — the answers WITH the extras handed to
 * handleCustomerInfo that are known to be the picture of the customer the SDK
 * was on, counted like extrasAnswers (before the dedupe):
 * - every answer to a call of this service (a read, a purchase, a restore, a
 *   logIn): the SDK answers its calls for the customer it is on;
 * - one handed over by the SDK's listener only when it names the customer
 *   the last of those answers named (sdkCustomer). The listener does not say
 *   whose picture it hands over: one that names another customer, or none,
 *   or that comes before any call of this service was answered, is not
 *   counted. It used to be (revD2's Q3c, built in a probe, not measured on a
 *   device): the picture of ANOTHER account handed over with a logIn out
 *   made B2 restore in silence, and that restore moved the other account's
 *   offering to the one coming in.
 * requestLogIn reads it in the same turn as it asks its logIn and again as
 * soon as that is back, before the logIn's own answer is counted. It only
 * asks whether it moved meanwhile (no answeredLater).
 */
let sdkCustomerExtrasAnswers = 0;

function isEntitlementActive(info: CustomerInfo): boolean {
  return Boolean(info.entitlements.active[ENTITLEMENT_ID]);
}

/**
 * R9-684 — whether to drop an answer asked when extrasAnswers was `before`:
 * it came back WITHOUT the extras, an answer WITH them was handed over while
 * it was out (a logIn of the same customer after a redemption, or after a
 * purchase on another device), and the extras are on now. Applied, it
 * switched them off (cache `false`, the tiers back on the sheet) until the
 * next read. It is dropped like one of a customer that left (R9-666:
 * `'error'` for a restore, nothing for a read).
 * R9-814 — the silent restore after a logIn (restoreAfterLogIn) asks it too:
 * there the answer with the extras is, for instance, one the SDK's listener
 * handed over while that restore was out (the account was granted them on
 * the server), and the restore answered from before it, without them (built
 * in probes; not measured on a device). Applied, it left them off until the
 * next cold start, and another tier charged. Dropped, it says nothing (that
 * restore never does).
 *
 * What it does NOT know, said plainly:
 * - the order is the order of DELIVERY, not of asking: an answer with the
 *   extras that was asked earlier (initialize()'s first read, from a cache
 *   older than a refund) but handed over while this one was out also drops
 *   it. Then the refunded reader keeps the extras and reads `'error'` until
 *   the next restore or read, which is applied (nothing is in flight then);
 * - the counter is not per customer: with ana, beto, ana while this was out
 *   it can have been moved by beto's answer (the customer checks pass: the
 *   SDK is on ana again). That is why the extras must be on NOW: if ana's
 *   own logIn switched them off, nothing is dropped and the answer is
 *   applied as always (`'notActivated'` to someone the store charged without
 *   activating, not `'error'` and the tiers);
 * - nor whose the answer with the extras was: for the silent restore after
 *   a logIn it can be the picture of the anonymous id the SDK just left,
 *   handed over late by the listener. Then the answer dropped was the true
 *   one, and the extras stay on, lent, until the next cold start's read
 *   switches them off, with the purchase still on the anonymous id (revD2's
 *   P2i, built in a probe; where that row ended before B2, which asked no
 *   restore there).
 * An answer WITH the extras is never dropped by this (it could be the newer
 * word of the store: a receipt posted by a restore while a logIn was being
 * answered), and nothing is dropped while the extras are off, so this never
 * takes extras away. Called after the customer checks.
 */
function answeredLater(before: number, info: CustomerInfo): boolean {
  return (
    !isEntitlementActive(info) &&
    extrasAnswers !== before &&
    lastKnownUnlocked === true
  );
}

/**
 * R9-574 — whether the store account behind `info` holds an offering,
 * whatever the entitlement says. The app sells two families of one-time
 * products, and both show up in `nonSubscriptionTransactions`: a donation is
 * not an offering, so those ids are left out. Whether a payment that is
 * still pending shows up in the CustomerInfo has not been measured on a
 * device.
 *
 * R9-585 — by the positive side: a transaction counts when its product is an
 * offering product. Two sources, added together:
 * - OFFERING_PRODUCT_IDS_EVER_SOLD, asked first and without the offering;
 * - the offering's own packages (`product.identifier`, the store id the
 *   transaction carries), which say what is on sale today.
 * The packages alone were not enough: the offering can arrive without a tier
 * (a partial answer, a tier taken off in RevenueCat), and whoever had paid
 * that tier was told «no offering» again (R9-574). Any other product, or a
 * transaction without an id, is not an offering.
 *
 * If the offering's packages cannot be read (getOfferings rejects, or the
 * list is empty), it falls back to the old rule (anything that is not a
 * donation). What this does NOT promise:
 * - a getOfferings that never returns is not that fallback: it runs inside
 *   restore()'s deadline, so restore() answers `'error'` after
 *   STORE_CALL_TIMEOUT_MS. Only for a product outside the fixed list: one of
 *   the list is answered before the offering is asked for;
 * - with a readable offering, a reader who paid a product that is neither in
 *   the fixed list nor in the offering that arrived IS told «no offering».
 */
async function hasOfferingPurchase(
  Purchases: PurchasesStatic,
  info: CustomerInfo,
): Promise<boolean> {
  const transactions = info.nonSubscriptionTransactions ?? [];
  if (transactions.length === 0) return false;
  // A product id up to its first ':' (a subscription's base plan suffix), so
  // the same store product reads the same on both sides.
  const base = (id: string | undefined | null) => (id ?? '').split(':')[0];
  if (
    transactions.some(tx =>
      OFFERING_PRODUCT_IDS_EVER_SOLD.includes(base(tx.productIdentifier)),
    )
  ) {
    return true;
  }
  let offeringIds: string[] = [];
  try {
    const offerings = await Purchases.getOfferings();
    offeringIds = (offerings.all[OFFERING_ID]?.availablePackages ?? [])
      .map(pkg => base(pkg.product?.identifier))
      .filter(id => id !== '');
  } catch (err) {
    logger.warn('offeringService: reading the offering ids failed', {
      component: 'offeringService',
      action: 'restore',
      error: err,
    });
  }
  if (offeringIds.length > 0) {
    return transactions.some(tx =>
      offeringIds.includes(base(tx.productIdentifier)),
    );
  }
  const donationIds: readonly string[] = DONATION_PRODUCT_IDS;
  return transactions.some(tx => !donationIds.includes(tx.productIdentifier));
}

/**
 * R9-813 — the RevenueCat customer `info` is the picture of: its
 * `originalAppUserId` (one per customer, whichever of its ids it was asked
 * by; seen on a device: a new `$RCAnonymousID` carries its own, 194f 3B, and
 * one RevenueCat joined to an older customer carries that one's, S115), or
 * `null` if it carries none. Two pictures with the same one are of the same
 * customer; with two different ones, or without one, that is not known.
 */
function customerOf(info: CustomerInfo): string | null {
  const id: unknown = info.originalAppUserId;
  return typeof id === 'string' && id !== '' ? id : null;
}

/**
 * Applies an answer of RevenueCat. `fromListener`: handed over by the SDK's
 * listener, not by a call of this service (R9-813: sdkCustomerExtrasAnswers).
 */
async function handleCustomerInfo(
  info: CustomerInfo,
  fromListener = false,
): Promise<void> {
  const unlocked = isEntitlementActive(info);
  const customer = customerOf(info);
  if (!fromListener) sdkCustomer = customer;
  if (unlocked) {
    extrasAnswers += 1;
    // R9-813 — never `null === null`: a picture that names nobody is nobody's.
    if (!fromListener || (customer !== null && customer === sdkCustomer)) {
      sdkCustomerExtrasAnswers += 1;
    }
  }
  // R9-9 — deduping was never the problem; taking `false` for a KNOWN state
  // was. The first answer of a process is always a change (`null` !== either
  // boolean), so it always reaches the cache write and the listeners below.
  if (unlocked === lastKnownUnlocked) return;
  lastKnownUnlocked = unlocked;
  await setCachedEntitlement(unlocked);
  for (const cb of listeners) {
    try {
      cb(unlocked);
    } catch (err) {
      logger.warn('offeringService: entitlement listener threw', {
        component: 'offeringService',
        error: err,
      });
    }
  }
}

/** Configures the SDK and syncs the current entitlement. Safe to call more than once. */
export async function initialize(): Promise<void> {
  if (configured) return;
  if (!apiKey) {
    logger.info(
      'offeringService: no RevenueCat API key configured — offering system stays dormant',
      {component: 'offeringService', action: 'initialize'},
    );
    return;
  }
  const Purchases = getPurchases();
  if (!Purchases) {
    logger.warn(
      'offeringService: react-native-purchases native module unavailable',
      {
        component: 'offeringService',
        action: 'initialize',
      },
    );
    return;
  }
  try {
    // RevenueCat logs its own internal SDK activity straight to
    // console.error/warn, which LogBox surfaces as a scary red banner even
    // for conditions this module already handles gracefully (e.g. "billing
    // unavailable" on a sideloaded install — expected until the app is on
    // Play). Route it through our own logger instead, at low severity.
    Purchases.setLogHandler((level, message) => {
      logger.debug(`offeringService: [RevenueCat ${level}] ${message}`, {
        component: 'offeringService',
      });
    });
    Purchases.configure({apiKey});
    configured = true;
    // R9-888 — from here a purchase or a restore can be tapped (the sheet
    // only looks at `configured`), but the start link of the account in
    // session is not in flight until linkSessionAccountAtStart below.
    startLinkDecided = new Promise<void>(res => {
      decideStartLink = res;
    });
    // R9-135 (rama N) — asked once, never waited for here; a synchronous
    // throw must not skip the listener and the first read below.
    try {
      startedAnonymous = Promise.resolve(Purchases.isAnonymous?.()).then(
        v => {
          if (v === false) startedOnAccountSaid = true; // R9-869 (V1)
          return v === true;
        },
        () => false,
      );
    } catch {
      startedAnonymous = Promise.resolve(false);
    }
    // R9-835 — noted when it settles, late or not (retryUnreadLink).
    const asked = startedAnonymous;
    void asked.then(() => {
      if (startedAnonymous === asked) startedAnonymousSaid = true;
    });
    Purchases.addCustomerInfoUpdateListener(info => {
      handleCustomerInfo(info, true).catch(err =>
        logger.warn('offeringService: handling customerInfo update failed', {
          component: 'offeringService',
          error: err,
        }),
      );
    });
    // R9-594 — its own try: a first read that rejects (no cached answer for
    // the SDK's user, or any other failure) used to skip the pending link
    // below, so the pending account in session bought and restored without
    // its logIn for the whole process.
    try {
      // R9-587 — this read is the picture of the customer the SDK was on
      // when it was asked. A logIn that ANSWERED while it was out is newer,
      // and can be another customer's: applied after it, the read switched
      // off extras just restored or bought, or lent the previous account's.
      // So is a purchase or a restore that answered meanwhile, on the same
      // customer: the read is the picture from before it («Gracias», and
      // the extras off). Only one that answered: a call that was asked and
      // failed applied nothing, and skipping the read then left a stale
      // cache as it was (R9-9).
      const answersBefore = newerAnswers;
      const info = await Purchases.getCustomerInfo();
      if (newerAnswers === answersBefore) await handleCustomerInfo(info);
    } catch (err) {
      logger.error('offeringService: initialize failed', err as Error, {
        component: 'offeringService',
        action: 'initialize',
      });
    }
    // R9-135 — an account change that could not be completed in an earlier
    // process is retried here. R9-589 — only if that account is in session
    // when the retry is made, not when the SDK was configured: the session
    // can change during the awaits above (retryPendingLink decides).
    if ((await readPendingLinkOnce()) !== null) {
      await retryPendingLink(Purchases);
    }
    // R9-888 — its link is in flight from this turn (or it decided there
    // is none): what waited for the decision can now wait for that link.
    const atStart = linkSessionAccountAtStart(Purchases);
    endStartLinkWait();
    await atStart;
  } catch (err) {
    logger.error('offeringService: initialize failed', err as Error, {
      component: 'offeringService',
      action: 'initialize',
    });
  } finally {
    endStartLinkWait();
  }
}

/** R9-888 — releases what waits for initialize()'s start link. */
function endStartLinkWait(): void {
  decideStartLink?.();
  decideStartLink = null;
  startLinkDecided = null;
}

/** Whether Play Billing is actually usable right now (false on a sideloaded APK). */
export async function isBillingAvailable(): Promise<boolean> {
  if (!configured) return false;
  const Purchases = getPurchases();
  if (!Purchases) return false;
  try {
    return await Purchases.canMakePayments();
  } catch {
    return false;
  }
}

/**
 * Makes `uid` the RevenueCat user of this device (RevenueCat's logIn).
 * Best-effort and safe to call repeatedly.
 *
 * R9-119 — two callers. AuthContext calls it for an account that signed in,
 * never for an anonymous user. giftCodeService calls it for the account
 * that redeemed a code, because the server granted the entitlement to that
 * uid (the server refuses an anonymous token, so there is no anonymous
 * redemption), and only if that account is still in session when the server
 * answers (R9-592). Both pass the account in session, so `uid` is also noted
 * as that account (R9-582). An anonymous user that becomes an account by
 * linking is linked by linkUpgradedUser (R9-580), and also here if Firebase
 * sends an auth event for the link (not measured on a device). RevenueCat's
 * logOut is never called, so after a sign-out RevenueCat keeps answering for
 * the last uid linked here.
 *
 * Until initialize() has configured the SDK — which, on a cold start, is
 * after AuthContext's first call — it does not log in; initialize() links
 * that account at its end (R9-135 P1, linkSessionAccountAtStart).
 *
 * R9-809 (decided by Victor, 2026-12-03: always read before linking) — with
 * nothing read in this process (initialize()'s reads failed, or its first
 * one is still out) and the SDK still on the `$RCAnonymousID` it started on,
 * it used to log in without knowing what that id held: with a logIn that
 * does not merge (N) option B did not fire, the extras paid as the anonymous
 * id went off until «Restaurar», and another tier charged. The rule of P1
 * is now the rule here: the customer is read first (knownBeforeLinking); if
 * that read fails, or the account left the session meanwhile (R9-589), no
 * logIn is asked in this call. Nothing is noted then (a `$RCAnonymousID` is
 * never noted, notePendingLink): the SDK stays on the anonymous id, as when
 * the logIn itself fails there, and the next linkUser or the next cold
 * start tries again, reading first. So does the next purchase, before the
 * store is called (unreadLinkUid, retryUnreadLink): if it cannot read and
 * link, it charges nothing. So a redemption whose re-link could not read
 * says «not confirmed» (RedeemCodeSheet) and the sheet stays open; the same
 * code typed again while reads still fail gets the server's «already
 * redeemed», and the sheet says so to the account that did redeem it
 * (R9-833). Once a read answers (that retry's re-link reads first too), the
 * logIn is asked; when it answers, the sheet says the extras are on and
 * closes. The grant is the account's on the server either way.
 *
 * R9-835 (by delegation, 2026-12-07) — the SDK's word on whether it started
 * on a `$RCAnonymousID` is waited for with a deadline
 * (startedAnonymousInTime): with nothing read and an isAnonymous() that
 * never answered, this call stayed in flight for the whole process, and
 * every purchase and every «Restaurar» of the account ended at its own
 * deadline (`'error'` every 30 s). When the deadline runs out, no logIn is
 * asked (it is not known whether there is something to read first) and
 * nothing is charged: the link in flight settles `false`, so a purchase or
 * a «Restaurar» that waited for it ends as `'error'` without the store,
 * while that account is still in session (if it signed out meanwhile, what
 * waited goes to the store as with nobody in session, for the customer the
 * SDK is on: the rule of settleSessionLink, measured in a probe), and
 * the same notice as for a failed read is left (unreadLinkUid). While the
 * SDK stays silent, the next purchase is refused at once, with no read, no
 * logIn and no store (retryUnreadLink); once it says, however late, the
 * next purchase reads and links before the store, or charges nothing, and
 * the next linkUser links as always. A «Restaurar» tapped after the
 * deadline calls the store as before, for the customer the SDK is on (if
 * that is another account, its extras show until the account in session is
 * linked: revM's RS1, open). The other waits for that word of the SDK keep
 * no deadline (restoreAfterLogIn, notePendingLink, linkUpgradedUser).
 *
 * Only there. With something already read, or a logIn already answered in
 * this process (the SDK is on an account), the logIn is asked in the same
 * turn, as before. Nor is anything read when the SDK did not start on a
 * `$RCAnonymousID`, or could not say (startedAnonymous): the logIn is asked
 * as soon as that is known. B cannot fire then, and holding the logIn back
 * would leave the account that came in buying for the one that left.
 */
export async function linkUser(uid: string | null): Promise<void> {
  if (!uid) return;
  sessionUid = uid;
  if (!configured) return;
  const Purchases = getPurchases();
  if (!Purchases) return;
  // R9-809 — noted in this turn, read or no read, as when the logIn was
  // asked at once: initialize() (linkSessionAccountAtStart) and
  // linkUpgradedUser leave this account to the call that came first. Without
  // it, one of them starting while this reads became the link in flight,
  // settled at once on seeing this logIn asked, and a tier tapped then did
  // not wait for it (R9-593). It stays noted if the read below fails: an
  // auth event that came during initialize()'s first read and could not
  // read is not linked by initialize() either in this process (the SDK
  // stays on the anonymous id; the next linkUser or cold start links).
  requestedUid = uid;
  linkAsks += 1; // R9-870 (round 3)
  // In flight from this turn (R9-667): a purchase or a restore tapped while
  // this reads waits for the read and for the logIn. It settles `true` when
  // no logIn is asked: a restore calls the store as before; a purchase, if
  // the read failed, reads and links first (retryUnreadLink). Except when
  // the SDK did not say in time whether it started anonymous (R9-835):
  // `false`, and what waited ends without the store while this account is
  // still in session (if it left meanwhile, the store is called as with
  // nobody in session). With something read, or a logIn answered, nothing
  // is awaited before requestLogIn: the logIn goes out in this same turn.
  // Only the last link in flight is waited for (linkInFlight), and this one
  // can end with no logIn of its own while an earlier one of this account is
  // still reading or has its logIn out (two auth events, and only this
  // read failed): then it settles with that one, not before it.
  const earlier = linkInFlight;
  await keepAsLinkInFlight(
    uid,
    (async () => {
      if (lastKnownUnlocked === null && answeredUid === null) {
        const anonymous = await startedAnonymousInTime();
        if (anonymous === null) {
          // R9-835 — the SDK did not say in time: no logIn, and `false`,
          // so whatever waited for this link ends without the store, while
          // this account is still in session (settleSessionLink).
          if (sessionUid === uid) unreadLinkUid = uid;
          return false;
        }
        if (anonymous) {
          const known = await knownBeforeLinking(Purchases);
          if (!known || sessionUid !== uid) {
            if (!known && sessionUid === uid) unreadLinkUid = uid;
            return earlier !== null && earlier.uid === uid
              ? earlier.done
              : true;
          }
        }
      }
      return requestLogIn(Purchases, uid);
    })(),
  );
}

/**
 * R9-582 — who is in session in the app: the account's uid, or `null` for an
 * anonymous user or nobody. AuthContext's listener calls it on every auth
 * event. It does not move RevenueCat, and it does not touch the pending link
 * on disk: an auth event can go through `null` or an anonymous user while an
 * account is still signed in (Firebase restoring the session), so only an
 * explicit sign-out forgets it (forgetSessionAccount).
 */
export function setSessionAccount(uid: string | null): void {
  sessionUid = uid;
}

/**
 * R9-582 — the account in session signed out or was deleted: nobody is in
 * session, and its pending link, if any, is forgotten, in memory and on
 * disk. RevenueCat is not moved (R9-119: it keeps answering for the last uid
 * linked here). Never throws.
 */
export async function forgetSessionAccount(): Promise<void> {
  sessionUid = null;
  pendingUid = null;
  await setPendingLinkUid(null);
}

/**
 * R9-580 — the anonymous user in session just became an account (Firebase's
 * linkWithCredential: same uid). Whether Firebase sends an auth event for a
 * link, and so whether AuthContext's listener links it too, has not been
 * measured on a device; this does not count on it. It is linked here only if
 * RevenueCat is NOT on one of its own `$RCAnonymousID` ids (the SDK's
 * isAnonymous(): true for an id of that shape, or for the one an older SDK
 * version cached): then RevenueCat is answering for another uid, typically
 * the account that signed out on this device (R9-119), and the new account's
 * purchases would go to that one.
 *
 * On a `$RCAnonymousID` it used to do nothing: what logIn does with the
 * purchases made under that id was not measured, and a logIn that does not
 * merge would take them away from whoever paid as the anonymous user. R9-135
 * (P2 of the 146, S202, separate branch): the 194f measured that it does not
 * merge when the uid already has an anonymous alias (N), and option B
 * (restoreAfterLogIn) brings them back when the extras were on as the logIn
 * was asked, or (B2) an answer with them, known to be that id's (R9-813:
 * sdkCustomerExtrasAnswers), was handed over while it was out (its
 * condition (a)). So it links there too, but only once what that id
 * holds is known: if nothing has been read yet in this process
 * (lastKnownUnlocked `null`), the customer is read first, and if that read
 * fails it does not link (as before). The next cold start links it after a
 * read (linkSessionAccountAtStart); so does a linkUser before that, which
 * reads first too (R9-809; it used to link WITHOUT a read: revD's H2).
 * Not configured, or no answer from isAnonymous(): nothing. And nothing
 * if the last logIn asked for is already this uid (an auth event for the
 * link did reach linkUser first). Whatever it decides, this uid is now the
 * account in session (R9-582).
 */
export async function linkUpgradedUser(uid: string | null): Promise<void> {
  if (!uid) return;
  sessionUid = uid;
  if (!configured || requestedUid === uid) return;
  const Purchases = getPurchases();
  if (!Purchases?.isAnonymous) return;
  const isAnonymous = Purchases.isAnonymous.bind(Purchases);
  // R9-667 — the link is «in flight» from here, before isAnonymous() is
  // asked, and stays so until its logIn is done (one mark for both: no gap
  // between them). The account is in session already; while this waited for
  // isAnonymous() no logIn was out yet, so a purchase or a restore started
  // then had nothing to wait for (settleSessionLink) and went to the store
  // on the customer RevenueCat was still on: charged to the account that
  // left, and the logIn that followed switched the extras off. When no
  // logIn is made (a `$RCAnonymousID` whose customer could not be read, or no
  // answer from isAnonymous()) the mark settles `true`: the store is called
  // as before.
  await keepAsLinkInFlight(
    uid,
    (async () => {
      try {
        // R9-135 (P2, S202): from a `$RCAnonymousID` the account is linked
        // too, once what that id holds is known (knownBeforeLinking): option
        // B brings back what a logIn that does not merge leaves behind.
        if (
          (await isAnonymous()) &&
          (!(await knownBeforeLinking(Purchases)) ||
            sessionUid !== uid ||
            requestedUid === uid)
        ) {
          return true;
        }
      } catch (err) {
        logger.warn('offeringService: isAnonymous failed before linking', {
          component: 'offeringService',
          action: 'linkUpgradedUser',
          error: err,
        });
        return true;
      }
      return requestLogIn(Purchases, uid);
    })(),
  );
}

/**
 * Asks RevenueCat for `uid` (requestLogIn) and, R9-593, keeps that request
 * as the one in flight until it is done. `true` if RevenueCat answered for
 * `uid`.
 */
function logInAs(Purchases: PurchasesStatic, uid: string): Promise<boolean> {
  return keepAsLinkInFlight(uid, requestLogIn(Purchases, uid));
}

/** Keeps `done` as the link in flight (linkInFlight) until it settles. */
async function keepAsLinkInFlight(
  uid: string,
  done: Promise<boolean>,
): Promise<boolean> {
  const link = {uid, done};
  linkInFlight = link;
  try {
    return await link.done;
  } finally {
    if (linkInFlight === link) linkInFlight = null;
  }
}

/**
 * R9-593 — whether the store may be called for whoever is in session: a
 * purchase or a restore goes to the store only once the logIn of the account
 * in session has come back, and came back well. In the installed SDK
 * (`purchases` 10.16.1, read, not measured on a device) a receipt carries the
 * user the SDK is on when the store reports the purchase, and logIn changes
 * that user only when its answer comes back: a purchase made meanwhile was
 * written to the customer the SDK was on before, even when that logIn then
 * succeeded (the reader paid, saw «success» and ended without the extras).
 *
 * One rule for both ways a link can be unsettled:
 * - a logIn of the account in session that is still out is waited for. Only
 *   for that account, read again after every wait (the session can change
 *   meanwhile, R9-589): a logIn of an account that left is not waited for;
 * - a link noted as pending for the account in session (R9-135) gets its one
 *   more try, as before.
 * `false` if, after that, the last logIn of the account in session failed
 * (or, R9-835, its linkUser gave up waiting for the SDK without asking one):
 * the caller then neither charges nor restores (`'error'`, and the reader
 * tries again), instead of writing to the customer RevenueCat is still on.
 * Before R9-593 a pending link whose retry failed went on to the store.
 *
 * It asks for no logIn of its own: it waits for one that linkUser,
 * linkUpgradedUser, initialize() (linkSessionAccountAtStart) or a retry
 * already asked for, and retries only what notePendingLink noted. So a logIn
 * that failed on a `$RCAnonymousID` (never noted) is not retried here and
 * stops only the call that waited for it; with nothing in flight and nothing
 * pending this is `true` without asking anything, except (R9-888) while
 * initialize() has not decided the start link of an account in session that
 * came before configure: then it asks getAppUserID() and, unless the SDK
 * names that account or a `$RCAnonymousID` before the decision, waits for
 * it inside the deadline. A purchase then asks it
 * again, after this, only when that account's linkUser, or P1 (R9-834,
 * R9-857), left the notice of a failed read (unreadLinkUid,
 * retryUnreadLink); a restore does not.
 *
 * The callers put a deadline on it (R9-655); once `signal` aborts it asks for
 * nothing more.
 */
async function settleSessionLink(
  Purchases: PurchasesStatic,
  signal: AbortSignal,
): Promise<boolean> {
  // R9-594 — the pending link is known before anything is decided, without
  // waiting for initialize() (its getCustomerInfo() can still be out).
  await readPendingLinkOnce();
  if (signal.aborted) return false;
  // R9-888 — an account in session that came before configure has no link
  // in flight until initialize()'s first read (no deadline) is done: a
  // purchase or a restore asked meanwhile went to the store on the customer
  // the SDK was on: another account's. So, unless the SDK says it is on
  // that account already (P1 asks nothing then either) or on a
  // `$RCAnonymousID` (revD's row 4: B2, decided by Victor on 2026-12-02),
  // wait for initialize() to decide the start link, inside the caller's
  // deadline. An answer that is not an id (V1) waits too. Not when its
  // logIn was already asked (a linkUser after configure) or its own pending
  // link is retried below.
  if (
    startLinkDecided !== null &&
    sessionUid !== null &&
    requestedUid !== sessionUid &&
    pendingUid !== sessionUid
  ) {
    const uid = sessionUid;
    const decided = startLinkDecided;
    const said = (async () => {
      try {
        const sdkUid = await Purchases.getAppUserID?.();
        return (
          typeof sdkUid === 'string' &&
          (sdkUid === uid || sdkUid.startsWith(ANONYMOUS_ID_PREFIX))
        );
      } catch {
        return false;
      }
    })();
    // R9-888 (round 2, revM's H2) — the question races the decision: once
    // initialize() has decided the start link, this goes on as before
    // (waiting below for the link in flight), however long the SDK takes
    // to answer.
    const first = await Promise.race([
      said.then(onIt => (onIt ? 'onIt' : 'notOnIt')),
      decided.then(() => 'decided' as const),
    ]);
    if (signal.aborted) return false;
    const noWait =
      first === 'decided' || (first === 'onIt' && sessionUid === uid);
    if (!noWait && startLinkDecided !== null) {
      await startLinkDecided;
      if (signal.aborted) return false;
    }
  }
  let failedUid: string | null = null;
  while (linkInFlight !== null && linkInFlight.uid === sessionUid) {
    const {uid, done} = linkInFlight;
    failedUid = (await done) ? null : uid;
    if (signal.aborted) return false;
  }
  if (pendingUid !== null && pendingUid === sessionUid) {
    return logInAs(Purchases, pendingUid);
  }
  return failedUid === null || failedUid !== sessionUid;
}

/**
 * revM2 (variante) — a linkUser of the account in session asked no logIn
 * because its read failed (or P1 did not, R9-834; or the SDK did not say in
 * time whether it started anonymous, R9-835), and the SDK is still on the id
 * it started on: read now, and link if the read answers. `false` if the read
 * fails again (the caller charges nothing). Session read after the read.
 * R9-857 (a) — the same when P1 could not ask the SDK who it is on: that id
 * can then be a `$RCAnonymousID`, another account or this very account, and
 * the logIn is asked all the same, after a read only if nothing was read
 * yet (P1's first read may have answered: then there is no read here). A
 * logIn that fails away from a `$RCAnonymousID` is noted and retried as
 * always (notePendingLink).
 *
 * R9-835 — `false` at once, with no read and no logIn, while the SDK has
 * not said whether it started anonymous (startedAnonymousSaid): the sale is
 * refused there and then, and the store is not called. A logIn asked then
 * can end on two waits for that same word that have no deadline (the silent
 * restore after it, restoreAfterLogIn; notePendingLink if it fails), and
 * giving those up at a deadline charged, in probes, the tier that had
 * waited, or the account that left (S210, revM: RB1, RB2, T3, H1, H2). Once
 * the SDK says, however late, the next purchase reads and links as above.
 *
 * R9-870 (decided by Victor, 2026-12-08) — when that read fails, the SDK is
 * asked again who it is on (sdkSaysItIsOn) before the sale is refused: a
 * getAppUserID() that rejected once in P1 left the notice, and with the
 * reads still down every sale was refused, also with the SDK already on
 * this account (revM's K3; the base charged it, rightly). If it now says
 * this account, the store is called with no logIn, as P1 would have left
 * it; anything else is refused, as before (another account is not linked
 * here without a read).
 */
async function retryUnreadLink(Purchases: PurchasesStatic): Promise<boolean> {
  const uid = unreadLinkUid;
  if (uid === null || uid !== sessionUid || answeredUid !== null) return true;
  if (!startedAnonymousSaid) return false;
  // R9-870 (round 2; round 3: counted, not the uid) — the links asked for
  // as this retry starts: a linkUser that comes while it reads or asks
  // moves the count.
  const asksBefore = linkAsks;
  return keepAsLinkInFlight(
    uid,
    (async () => {
      if (!(await knownBeforeLinking(Purchases))) {
        // R9-870 — before refusing, the SDK is asked again who it is on.
        return sdkSaysItIsOn(Purchases, uid, asksBefore);
      }
      if (sessionUid !== uid) return false;
      // Not cleared here: a logIn that fails on a `$RCAnonymousID` is never
      // noted, so the next purchase must try again. Once a logIn answers,
      // answeredUid retires this.
      return requestLogIn(Purchases, uid);
    })(),
  );
}

/**
 * R9-870 — the SDK's getAppUserID(), counted in whoAsksOut until it settles.
 * A synchronous throw is a rejection.
 */
function askWhoTheSdkIsOn(
  Purchases: PurchasesStatic,
): Promise<string | undefined> {
  let asked: Promise<string | undefined>;
  try {
    asked = Promise.resolve(Purchases.getAppUserID?.());
  } catch (err) {
    return Promise.reject(err);
  }
  whoAsksOut.add(asked);
  const settled = () => {
    whoAsksOut.delete(asked);
  };
  void asked.then(settled, settled);
  return asked;
}

/**
 * R9-870 — whether the SDK says, now, that it is on `uid` (getAppUserID(),
 * with P1's deadline), with `uid` still in session and no logIn of another
 * account answered meanwhile. Only that lets the store be called: an answer
 * that names a `$RCAnonymousID` or another account, an empty one, a
 * rejection or the deadline are `false`, as before. Not asked (`false` at
 * once, as before) while an earlier getAppUserID() of P1 or of this retry
 * has not settled: the SDK that did not answer is not waited for again on
 * every sale; once it answers, however late, the next sale asks. Never
 * rejects.
 *
 * R9-870 (round 2, revM2's A1 and A5) — nor if a logIn was asked meanwhile:
 * an account that came in while the retry read or asked, even this same one
 * again, has its logIn out, and the old answer «on `uid`» let the store be
 * called with it out (charged to whoever answers first, R9-593). Refused as
 * before; the next sale waits for that logIn.
 * R9-870 (round 3, revM3's A6) — told by the count of links asked
 * (`linkAsks` is no longer `asksBefore`, the count as the retry started),
 * not by the uid of the last one: when that uid was already `uid` (its logIn
 * failed and was not noted), beto and then `uid` coming in brought it back
 * to `uid`, and the old answer called the store with both logIn calls out
 * (main refused). And not with any logIn still out (`logInsOut`), one asked
 * before the retry started included.
 */
async function sdkSaysItIsOn(
  Purchases: PurchasesStatic,
  uid: string,
  asksBefore: number,
): Promise<boolean> {
  if (whoAsksOut.size > 0) return false;
  try {
    const sdkUid = await withTimeout(
      () => askWhoTheSdkIsOn(Purchases),
      STORE_CALL_TIMEOUT_MS,
      'who the SDK is on',
    );
    return (
      sdkUid === uid &&
      sessionUid === uid &&
      (answeredUid === null || answeredUid === uid) &&
      linkAsks === asksBefore &&
      logInsOut === 0
    );
  } catch (err) {
    logger.warn('offeringService: the SDK did not say who it is on', {
      component: 'offeringService',
      action: 'purchaseUnlock',
      error: err,
    });
    return false;
  }
}

/** `true` if RevenueCat answered for `uid`; never rejects. */
async function requestLogIn(
  Purchases: PurchasesStatic,
  uid: string,
): Promise<boolean> {
  requestedUid = uid;
  linkAsks += 1; // R9-870 (round 3)
  // R9-135 (rama N) — read in the same turn as the logIn is asked: the SDK's
  // listener can apply the account's answer before this call resumes.
  const anonHadExtras = lastKnownUnlocked === true;
  // R9-135 (B2; revD's row 4) — and an answer WITH the extras can be handed
  // over while this logIn is out, for the id the SDK is still on: a tier
  // tapped during initialize()'s first read is at the store already, and it
  // answers now, charged to the anonymous id. With N the logIn then switched
  // the extras off right after «Gracias», and another tier charged again. So
  // it counts as «the anonymous id had the extras». R9-813 — only an answer
  // known to be that id's (sdkCustomerExtrasAnswers): one to a call of this
  // service (a purchase, a «Restaurar», a read: nobodyMovedIt here and
  // startedAnonymous there, restoreAfterLogIn's condition (b), say that the
  // SDK was still on the anonymous id it started on until this logIn
  // answered), or one the listener handed over naming the customer those
  // calls were answered for. The listener handing over another customer's
  // picture in that window does not count (revD2's Q3c). Compared as soon as
  // the logIn is back, before its own answer is counted.
  const extrasBefore = sdkCustomerExtrasAnswers;
  let customerInfo: CustomerInfo;
  let nobodyMovedIt: boolean;
  let extrasCameMeanwhile: boolean;
  try {
    logInsOut += 1; // R9-870 (round 3)
    try {
      ({customerInfo} = await Purchases.logIn(uid));
    } finally {
      logInsOut -= 1;
    }
    extrasCameMeanwhile = sdkCustomerExtrasAnswers !== extrasBefore;
    newerAnswers += 1;
    nobodyMovedIt = answeredUid === null;
    answeredUid = uid;
  } catch (err) {
    logger.warn('offeringService: linkUser failed', {
      component: 'offeringService',
      action: 'linkUser',
      error: err,
    });
    await notePendingLink(Purchases, uid);
    return false;
  }
  try {
    // RevenueCat answers for `uid` now: nothing is left to retry.
    pendingUid = null;
    await setPendingLinkUid(null);
    await handleCustomerInfo(customerInfo);
    linkAnswersApplied += 1;
  } catch (err) {
    logger.warn('offeringService: syncing after linkUser failed', {
      component: 'offeringService',
      action: 'linkUser',
      error: err,
    });
  }
  if ((anonHadExtras || extrasCameMeanwhile) && nobodyMovedIt) {
    await restoreAfterLogIn(Purchases, uid, customerInfo);
  }
  return true;
}

/**
 * R9-135 (rama N, measured in the 194f, 3B) — a logIn from a `$RCAnonymousID`
 * to a uid RevenueCat already knows with an anonymous alias neither merges
 * nor transfers (RevenueCat, «Identifying Customers»): someone who paid on
 * this device before ever signing in on it (a second device, a reinstall)
 * signed in and lost the extras, and the sheet offered the tiers again
 * (another tier charges: R9-707). So the store is asked, silently, the same
 * restorePurchases() as «Restaurar» (in 3B it brought the extras back in
 * under 1.5 s, aliasing the anonymous id to the account, with no screen).
 * Decided by delegation of Victor (2026-12-01, option B of D6).
 *
 * Only with the four conditions together; any one missing leaves things as
 * before: (a) the extras were on when the logIn was asked, or (B2) an answer
 * WITH them, known to be that id's (R9-813: sdkCustomerExtrasAnswers), was
 * handed over while it was out (both read in requestLogIn): with (b) that is
 * «the anonymous id had the extras»; (b) the SDK was still on that anonymous id:
 * it started on one (startedAnonymous: waited for with no deadline, so an
 * isAnonymous() that never answers keeps this logIn's link in flight, and
 * whatever waits for it ends at its own deadline, nothing charged: revM3's
 * Q1f, left as it was) and no logIn had answered before this one; (c) the logIn did not bring the extras; (d) the account is still in
 * session AND RevenueCat still answers for it (answeredUid; the rule of X1:
 * never restore for someone who did not ask). The session alone is not
 * enough: ana, beto, ana while ana's first logIn was writing to disk puts ana
 * back in session with the SDK still on beto, and the restore went out as
 * beto (beto kept the ofrenda, ana saw beto's answer).
 *
 * It runs inside requestLogIn, so inside the link in flight: a purchase or a
 * «Restaurar» tapped meanwhile waits for it (settleSessionLink), and it is a
 * live restore too (R9-655): with its deadline gone and the store call still
 * out, a purchase still waits. Its answer is applied only while RevenueCat
 * still answers for `uid` (the rule of R9-666) and, R9-814 (the rule of
 * R9-684, answeredLater), not when it comes back WITHOUT the extras after an
 * answer WITH them was handed over while it was out and they are on: it used
 * to switch them off until the next cold start, and another tier charged. A
 * rejection or the deadline leaves what the logIn said («Restaurar» is still
 * there). Never throws; no text, no pending link.
 */
async function restoreAfterLogIn(
  Purchases: PurchasesStatic,
  uid: string,
  customerInfo: CustomerInfo,
): Promise<void> {
  try {
    if (isEntitlementActive(customerInfo)) return;
    if (!(await (startedAnonymous ?? Promise.resolve(false)))) return;
    if (sessionUid !== uid || answeredUid !== uid) return;
    await withTimeout(
      () =>
        keepAsLiveRestore(
          (async () => {
            const extrasBeforeRestore = extrasAnswers;
            const answered = await Purchases.restorePurchases();
            if (answeredUid !== uid) return;
            if (answeredLater(extrasBeforeRestore, answered)) return; // R9-814 (R9-684)
            newerAnswers += 1;
            await handleCustomerInfo(answered);
          })(),
        ),
      STORE_CALL_TIMEOUT_MS,
      'restore after logIn',
    );
  } catch (err) {
    logger.warn('offeringService: restore after logIn failed', {
      component: 'offeringService',
      action: 'linkUser',
      error: err,
    });
  }
}

/**
 * R9-135 — a logIn that failed while RevenueCat was NOT on one of its own
 * `$RCAnonymousID` ids (see linkUpgradedUser for what isAnonymous() means)
 * is noted, in memory and on disk, and retried: at the end of the next
 * initialize(), and before a purchase or a restore, in both cases only while
 * that account is in session (R9-582, R9-589). That id is usually
 * the account that left, but it can be the same uid, or a Firebase anonymous
 * uid linked by a build older than R9-119's fix. Without it the account that
 * came in kept the extras of the one that left, on every later start, and
 * its purchases went to the other customer.
 *
 * A logIn that failed while RevenueCat was on a `$RCAnonymousID` is NOT
 * noted. The SDK remembers its user across starts, so that is where it stays
 * for whoever has never been linked on this device; and what a logIn does
 * with the purchases made under that id has not been measured on a device:
 * retrying it here would make that call for people it is not made for today.
 */
async function notePendingLink(
  Purchases: PurchasesStatic,
  uid: string,
): Promise<void> {
  // R9-581 — a rejection can arrive after a later logIn was asked for: then
  // this uid is no longer the one RevenueCat should end on, and noting it
  // would send the next purchase to it. The installed SDK sends logIn
  // requests one at a time and in order, so that later one has not finished
  // yet. R9-582 — nor is it noted once this account has left the session (a
  // sign-out while its logIn was out). Both checked after the await, so what
  // happened meanwhile counts too.
  try {
    // No deadline on this isAnonymous(), on purpose: one that never answers
    // keeps this logIn's link in flight, and the purchases that wait for it
    // end at their own deadline, nothing charged. Given up at a deadline
    // with nothing noted, the next purchase went to the store on the
    // customer the SDK was still on, the account that left (measured in
    // probes, S210: d2's Q1u and Q1v, revM's H1 and H2).
    if (!Purchases.isAnonymous || (await Purchases.isAnonymous())) return;
    if (requestedUid !== uid) return;
    if (sessionUid !== uid) return;
    pendingUid = uid;
    await setPendingLinkUid(uid);
  } catch (err) {
    logger.warn('offeringService: noting the pending link failed', {
      component: 'offeringService',
      action: 'linkUser',
      error: err,
    });
  }
}

/**
 * R9-582 — only for the account in session, read now: a pending link of an
 * account that signed out, or of another account, is not retried (an
 * anonymous user never changes RevenueCat's owner, R9-119).
 */
async function retryPendingLink(Purchases: PurchasesStatic): Promise<void> {
  if (pendingUid === null || pendingUid !== sessionUid) return;
  await logInAs(Purchases, pendingUid);
}

/**
 * R9-135 (P1 of the 146, on top of option B; separate branch, S202) — the
 * account in session at the end of initialize() is linked if the SDK is not
 * on its uid. On a cold start AuthContext's linkUser comes before the SDK is
 * configured and does nothing (R9-135), so an account came back with the SDK
 * on a `$RCAnonymousID` (its purchases on another device never showed; one
 * made here stayed on that id) or on ANOTHER account (the root of the 151:
 * the process died with its logIn out, or its logIn and the disk write both
 * failed, or it signed in where initialize() never configured the SDK): it
 * saw that account's extras and bought for it.
 *
 * From a `$RCAnonymousID` the logIn may not merge (the 194f, 3B: N); option B
 * (restoreAfterLogIn) brings the extras back, but only if they were on when
 * the logIn was asked (lastKnownUnlocked === true) or, B2, an answer with
 * them, known to be that id's (R9-813: sdkCustomerExtrasAnswers), was handed
 * over while it was out (its condition (a)). So with the SDK
 * on one, the customer must have been read first: if initialize()'s read
 * failed (no network and no cache, R9-594) and nothing else answered, it is
 * read once more here; if that fails too, the account is NOT linked in this
 * process (nothing is noted: a logIn on a `$RCAnonymousID` is never noted,
 * notePendingLink). The next cold start tries again, reading first. So
 * does a linkUser before that (another auth event, a gift code's relink):
 * R9-809 — it reads first too, and does not link if that read fails (it
 * used to link WITHOUT reading, and with N whoever paid as the anonymous id
 * was left without the extras until «Restaurar»: revD's H2).
 * R9-834 — and so does the next purchase, before the store is called: the
 * notice linkUser leaves for a failed read is left here too (unreadLinkUid,
 * retryUnreadLink), if the account is still in session. Without it, on a
 * cold start with no linkUser afterwards, a tier tapped went to the store
 * with no read and no logIn, charged to the anonymous id (measured), also
 * for an account that already had the extras. If it cannot read and link,
 * it charges nothing. Memory only, as there: nothing on disk.
 * R9-857 (a) (the rule of R9-834, by the same delegation) — the same notice
 * is left when the SDK does not say who it is on: getAppUserID() rejects,
 * or has not answered at its deadline (STORE_CALL_TIMEOUT_MS). Nothing is
 * linked here then, as before, but a tier tapped afterwards went to the
 * store on whoever the SDK was on, with the account in session: charged to
 * the anonymous id, or to the account that left (both measured). Now that
 * purchase links first, reading before that if nothing was read yet, or
 * charges nothing. With nothing read, until a read answers, that also
 * refuses the sale when the SDK was on this account all along, or on
 * another one (where P1, had it known, links without reading): it is not
 * known here which (R9-870: unless the SDK, asked again by that purchase,
 * then says this account). «Restaurar» does not look at the notice, as there.
 * With the SDK on another account there is no read: B cannot fire there, and
 * a logIn that fails is noted and retried before any purchase
 * (notePendingLink, settleSessionLink).
 *
 * Nothing is asked when: nobody (or an anonymous user, R9-119) is in session;
 * a logIn for that account was already asked in this process (a pending
 * retry just now, or a linkUser that came after configure); the SDK cannot
 * say who it is on (no link, as before; with the notice of R9-857 (a) when
 * it rejected or ran out of time, and, R9-869, also when it answered
 * something that is not an id: `undefined`, `''`; R9-869 V1: with that
 * empty answer, if isAnonymous() answered «not anonymous», the logIn of the
 * account in session is asked all the same). The session is read again
 * after every await (R9-589). It is the link in flight from its first await
 * (R9-667): a purchase or a restore tapped meanwhile waits for it.
 */
async function linkSessionAccountAtStart(
  Purchases: PurchasesStatic,
): Promise<void> {
  const uid = sessionUid;
  if (uid === null || requestedUid === uid) return;
  await keepAsLinkInFlight(
    uid,
    (async () => {
      try {
        const sdkUid = await withTimeout(
          () => askWhoTheSdkIsOn(Purchases),
          STORE_CALL_TIMEOUT_MS,
          'who the SDK is on',
        );
        if (typeof sdkUid !== 'string' || sdkUid === '') {
          // R9-869 (decided by Victor, 2026-12-08) — an answer that is not
          // an id says nothing either: the notice of R9-857 (a).
          if (sessionUid === uid) unreadLinkUid = uid; // R9-869
          // R9-869 (V1) — but if isAnonymous() answered that the SDK did not
          // start on a `$RCAnonymousID`, there is nothing to read first: the
          // logIn of the account in session is asked, as with the SDK on
          // another account. Not on a rejection or a silence: only the
          // notice is left, and the next sale reads and links first
          // (retryUnreadLink); while the reads are down it is refused (C5),
          // unless the SDK, asked again, then names this account (R9-870).
          // With a silence (E8) every sale is refused at once until the SDK
          // says (R9-835); once it says «not anonymous» this does not run
          // again, so with the reads still down the sales stay refused on
          // the same terms (E8r).
          if (
            startedOnAccountSaid &&
            sessionUid === uid &&
            requestedUid !== uid
          ) {
            return await requestLogIn(Purchases, uid);
          }
          return true;
        }
        if (sdkUid === uid) return true;
        if (
          sdkUid.startsWith(ANONYMOUS_ID_PREFIX) &&
          !(await knownBeforeLinking(Purchases))
        ) {
          if (sessionUid === uid) unreadLinkUid = uid; // R9-834
          return true;
        }
        if (sessionUid !== uid || requestedUid === uid) return true;
        return await requestLogIn(Purchases, uid);
      } catch (err) {
        logger.warn('offeringService: linking the account at start failed', {
          component: 'offeringService',
          action: 'initialize',
          error: err,
        });
        // R9-857 (a) — getAppUserID() rejected or ran out of time: the
        // notice of R9-834. Still `true`: a «Restaurar» that waited for
        // this goes to the store as before. Only while this account is
        // still in session, here as there: another account that came in
        // meanwhile may have left its own notice, and writing this one
        // over it sent that account's tier to the store unlinked (revM's
        // K1 and K15).
        if (sessionUid === uid) unreadLinkUid = uid;
        return true;
      }
    })(),
  );
}

/**
 * R9-135 (P1, P2) — whether what the SDK's current customer holds is known
 * (lastKnownUnlocked not `null`), reading it once if it is not. The read
 * has the guard of initialize()'s first read (R9-587): an answer that came
 * in while it was out is newer, and it is not applied over it. Never throws.
 */
async function knownBeforeLinking(
  Purchases: PurchasesStatic,
): Promise<boolean> {
  if (lastKnownUnlocked !== null) return true;
  try {
    await withTimeout(
      async () => {
        const answersBefore = newerAnswers;
        const info = await Purchases.getCustomerInfo();
        if (newerAnswers === answersBefore) await handleCustomerInfo(info);
      },
      STORE_CALL_TIMEOUT_MS,
      'read before linking',
    );
  } catch (err) {
    logger.warn('offeringService: the read before linking failed', {
      component: 'offeringService',
      action: 'linkUser',
      error: err,
    });
  }
  return lastKnownUnlocked !== null;
}

/** The 3 one-time "ofrenda" unlock packages, all granting the same entitlement. */
export async function getUnlockPackages(): Promise<PurchasesPackage[]> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) return [];
  try {
    const offerings = await Purchases.getOfferings();
    return offerings.all[OFFERING_ID]?.availablePackages ?? [];
  } catch (err) {
    logger.warn('offeringService: getUnlockPackages failed', {
      component: 'offeringService',
      error: err,
    });
    return [];
  }
}

/** The repeatable, non-entitlement "donación" products. */
export async function getDonationProducts(): Promise<PurchasesStoreProduct[]> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) return [];
  try {
    // Play Console's donación products are one-time ("Productos únicos"),
    // not subscriptions — the SDK's getProducts() defaults to querying
    // SUBSCRIPTION when no type is passed, which silently returned an
    // empty array for these ids on every real device (confirmed live
    // 2026-08-19: the sheet auto-closed instantly, no error surfaced).
    return await Purchases.getProducts(
      [...DONATION_PRODUCT_IDS],
      'NON_SUBSCRIPTION',
    );
  } catch (err) {
    logger.warn('offeringService: getDonationProducts failed', {
      component: 'offeringService',
      error: err,
    });
    return [];
  }
}

function outcomeFromError(err: unknown): PurchaseOutcome {
  const code = (err as {code?: string})?.code;
  // `code` matching PURCHASE_CANCELLED_ERROR is RevenueCat's recommended
  // check; `userCancelled` is its older, now-deprecated equivalent — kept
  // as a fallback in case a store/platform only reports the boolean.
  const codes = getPurchases()?.PURCHASES_ERROR_CODE;
  // Never `undefined === undefined`: an error without a code, compared with
  // a constant this SDK version does not have, must stay a plain error.
  const is = (known: string | undefined): boolean =>
    code !== undefined && known !== undefined && code === known;
  const cancelled =
    (err as {userCancelled?: boolean})?.userCancelled === true ||
    is(codes?.PURCHASE_CANCELLED_ERROR);
  if (cancelled) return {status: 'cancelled'};
  if (is(codes?.PRODUCT_ALREADY_PURCHASED_ERROR)) {
    return {status: 'alreadyOwned'};
  }
  // R9-18 — a payment that is PENDING (cash at a convenience store, a bank
  // transfer: OXXO and SPEI in this app's main market) is reported by the
  // SDK as a rejection, but it is not a failure: the payment is under way.
  // It used to fall through to the generic error below, and both sheets
  // asked the reader to «try again» — to repeat a payment already started.
  if (is(codes?.PAYMENT_PENDING_ERROR)) return {status: 'pending'};
  return {
    status: 'error',
    message: err instanceof Error ? err.message : String(err),
  };
}

/**
 * Purchases one of the unlock-tier packages. All three grant the same entitlement.
 *
 * R9-17 — `'success'` means the entitlement IS active, not "the store call
 * resolved". This used to return `'success'` without looking at the
 * `CustomerInfo` it had just been handed (while `restore()` did look, at the
 * same data): if the entitlement was not on it — a product not attached to
 * the entitlement in the dashboard, a stale snapshot — the store charged, the
 * sheet said «Gracias por sembrar en esta obra» and everything stayed locked.
 *
 * Only the store call itself may answer `'error'`/`'cancelled'`. Once it has
 * resolved the reader HAS been charged, so nothing after it may tell them to
 * try again: it re-reads once (bypassing the SDK's cache) and, if the
 * entitlement still is not there, answers `'notActivated'`.
 */
export async function purchaseUnlock(
  pkg: PurchasesPackage,
): Promise<PurchaseOutcome> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) {
    return {status: 'error', message: 'Offering system not initialized'};
  }
  // R9-135 — before a purchase is written to a customer, the account
  // change that is still pending gets one more try.
  // R9-655 — nothing is charged yet: a retry that never returns ends the
  // attempt as an error (not a purchase sent to the wrong customer).
  // R9-593 — and before that retry, the logIn of the account in session that
  // is still out comes back first, inside the same deadline. One rule for
  // both (settleSessionLink): while the link of the account in session has
  // not come back well, the store is not called, because the purchase would
  // be written to the customer RevenueCat is still on. Nothing is charged,
  // and the reader can try again.
  // R9-655 — and before all of it, a restore that is still alive in the
  // store comes back first, inside the same deadline: its own deadline
  // released the sheet's guard, the tiers are back on screen, and a purchase
  // beside a live restore is two store calls at once. If that restore
  // unlocked the extras meanwhile, nothing is charged either: the store
  // already holds the offering (`'alreadyOwned'`, which the sheet answers
  // with a restore).
  // R9-667 — the same after the wait for the link: the logIn it waited for,
  // or the retry of the pending one, came back with the entitlement (an
  // offering bought on another device, a gift code). The store used to be
  // called all the same, for something the account already has. Two ways to
  // know it, and the extras must be active when the wait ends in both: they
  // were not active when it began, or a logIn's answer was applied during
  // it (then the extras that were on before, the previous account's
  // perhaps, are now the word of the customer RevenueCat is on). With
  // neither (the extras on from before and no logIn applied: nothing was
  // waited for, or its answer could not be read), the store is called as it
  // always was.
  let ready: 'charge' | 'unlocked' | 'notLinked';
  try {
    ready = await withTimeout(
      async signal => {
        const live = [...liveRestores];
        if (live.length > 0) {
          await Promise.all(live);
          if (signal.aborted) return 'notLinked';
          if (lastKnownUnlocked === true) return 'unlocked';
        }
        const wasUnlocked = lastKnownUnlocked === true;
        const appliedBefore = linkAnswersApplied;
        if (!(await settleSessionLink(Purchases, signal))) return 'notLinked';
        if (signal.aborted) return 'notLinked';
        if (!(await retryUnreadLink(Purchases))) return 'notLinked';
        const linkSaidSo = linkAnswersApplied !== appliedBefore;
        if (lastKnownUnlocked === true && (!wasUnlocked || linkSaidSo)) {
          return 'unlocked';
        }
        return 'charge';
      },
      STORE_CALL_TIMEOUT_MS,
      'wait before the purchase',
    );
  } catch (err) {
    logger.warn('offeringService: the wait before the purchase timed out', {
      component: 'offeringService',
      action: 'purchaseUnlock',
      error: err,
    });
    return {status: 'error', message: 'Timed out'};
  }
  if (ready === 'unlocked') return {status: 'alreadyOwned'};
  if (ready === 'notLinked') {
    logger.warn('offeringService: the account in session is not linked', {
      component: 'offeringService',
      action: 'purchaseUnlock',
    });
    return {status: 'error', message: 'Account link failed'};
  }
  let customerInfo: CustomerInfo;
  try {
    ({customerInfo} = await Purchases.purchasePackage(pkg));
    newerAnswers += 1;
  } catch (err) {
    return outcomeFromError(err);
  }
  try {
    // R9-655 — the reader IS charged here: a re-read that never returns is
    // the same `'notActivated'` as one that fails. A late answer still goes
    // through handleCustomerInfo (the sheet reacts to it, R9-577).
    const confirmed = await withTimeout(
      async () => {
        await handleCustomerInfo(customerInfo);
        if (isEntitlementActive(customerInfo)) return true;
        await Purchases.invalidateCustomerInfoCache();
        const fresh = await Purchases.getCustomerInfo();
        await handleCustomerInfo(fresh);
        return isEntitlementActive(fresh);
      },
      STORE_CALL_TIMEOUT_MS,
      'purchase confirmation',
    );
    if (confirmed) return {status: 'success'};
  } catch (err) {
    logger.warn('offeringService: confirming the entitlement failed', {
      component: 'offeringService',
      action: 'purchaseUnlock',
      error: err,
    });
  }
  logger.warn('offeringService: purchase resolved without the entitlement', {
    component: 'offeringService',
    action: 'purchaseUnlock',
  });
  return {status: 'notActivated'};
}

/** Purchases one donation tier (consumable, no entitlement granted). */
export async function purchaseDonation(
  product: PurchasesStoreProduct,
): Promise<PurchaseOutcome> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) {
    return {status: 'error', message: 'Offering system not initialized'};
  }
  try {
    await Purchases.purchaseStoreProduct(product);
    return {status: 'success'};
  } catch (err) {
    return outcomeFromError(err);
  }
}

/**
 * R9-655 — keeps a restore's store call in liveRestores until it is done,
 * whatever it answers and whether or not its deadline has passed.
 */
function keepAsLiveRestore<T>(work: Promise<T>): Promise<T> {
  const live: Promise<void> = work
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      liveRestores.delete(live);
    });
  liveRestores.add(live);
  return work;
}

/**
 * RevenueCat's own id for a customer nobody has named starts with this. (The
 * SDK's isAnonymous() also takes for one the id an older SDK version cached;
 * that one is not told apart here, and counts as any other id.)
 */
const ANONYMOUS_ID_PREFIX = '$RCAnonymousID';

/**
 * R9-666 — asks the store through `ask` and, if `ask` dropped its answer
 * (`null`) and `mayAskAgain()` says so right then, asks once more, telling
 * `ask` that it is the second time. Never a third: a second answer that is
 * dropped stays dropped. A call that rejects is not asked again.
 */
async function askAgainOnceIf<T>(
  mayAskAgain: () => boolean,
  ask: (again: boolean) => Promise<T | null>,
): Promise<T | null> {
  const first = await ask(false);
  if (first !== null || !mayAskAgain()) return first;
  return ask(true);
}

/**
 * Restores a previous offering on a new install / device, via the store account.
 *
 * R9-16 — three answers, not two. This used to return `{unlocked: false}`
 * both when the store answered "no previous offering" and when the store
 * could not be asked at all (no network, store problem, not configured), and
 * the sheet turned both into «No encontramos una ofrenda anterior en esta
 * cuenta». Someone who HAD paid and restored on a bad connection was told
 * their purchase did not exist. `'notFound'` is now only ever said by the
 * store itself; everything else is `'error'`.
 *
 * R9-574 — and "the store answered without the entitlement" is not "there is
 * no offering" either. The notice of R9-17 sends the reader to «Restaurar mi
 * ofrenda anterior»; in that very state the store answers, the purchase is
 * on the account and the entitlement is not, and this used to say
 * `'notFound'` — «No encontramos una ofrenda anterior», to someone the
 * store had charged. That case is `'notActivated'`.
 */
export async function restore(): Promise<RestoreOutcome> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) return {status: 'error'};
  // R9-666 — the account in session when this restore is asked for: the only
  // one the store is ever asked a second time for (fromStore, below).
  const askedBy = sessionUid;
  try {
    // R9-135 — a restore hands the purchases to the current customer: the
    // account change that is still pending gets one more try first.
    // R9-593 — and the logIn of the account in session that is still out
    // comes back before that. The same rule as a purchase
    // (settleSessionLink): while that link has not come back well, the
    // store is not asked (`'error'`, which the reader can retry). It has its
    // OWN deadline, before the restore's: inside it, a link that took the
    // whole deadline left the store call to start afterwards, with nobody
    // waiting for it.
    const linked = await withTimeout(
      signal => settleSessionLink(Purchases, signal),
      STORE_CALL_TIMEOUT_MS,
      'pending link retry',
    );
    if (!linked) {
      logger.warn('offeringService: the account in session is not linked', {
        component: 'offeringService',
        action: 'restore',
      });
      return {status: 'error'};
    }
    // R9-655 — a restore shows no store screen and charges nothing: the
    // store call has a deadline, and one that never returns is `'error'`
    // («No pudimos comprobar…»), which the reader can retry. A late answer
    // still goes through handleCustomerInfo. Until then the call stays in
    // liveRestores: a purchase waits for it before it charges. Only the
    // store call and its answer being applied: what comes after is a read
    // of the offering (hasOfferingPurchase), and one that never returned
    // kept an answered restore «alive», so every later purchase waited its
    // whole deadline and ended as an error.
    // R9-666 — the answer is the picture of the customer RevenueCat was on
    // when the store was asked. If a logIn moved it to another one meanwhile
    // (the account changed with the restore still out, or expired and still
    // alive), the answer is dropped: applied, it switched off the extras of
    // the account that came in, or lent it the ones of the account that left
    // (a purchase waiting for this restore then answered `'alreadyOwned'`
    // without charging, and the sheet said «Tu ofrenda ya está registrada»
    // to someone who never paid). Nothing was asked for whoever is here now:
    // `'error'`, which the reader can retry. It counts as no answer at all
    // (newerAnswers), and it is decided inside the live restore, so a
    // purchase that waited for it goes on with what is really known.
    // On a cold start the first logIn of the process is a change only if
    // the SDK was on another customer when the store was asked
    // (customerAskedOn): the restore of an account the SDK was already on
    // is applied, and a purchase that waited for it is not charged.
    // One dropped answer is asked for again: the one the store was asked
    // while the SDK itself said it was on a `$RCAnonymousID`, when the logIn
    // that answered meanwhile is the one of the account that asked for this
    // restore: the reader who asked was named to RevenueCat for the first
    // time. (What is checked is who is in session and whom RevenueCat
    // answers for when the answer is back, not the way there: ana, beto, ana
    // during the first call passes too, R9-709.) Left at the drop, the restore
    // of someone who had paid ended as `'error'`, and a tap on a tier while
    // it was still alive went to the store. The picture asked as the
    // anonymous id is still NOT applied (whose it is has not been measured
    // on a device, R9-135): the store is asked once more, now as the
    // customer RevenueCat is on. Only while the account in session is still
    // the one that asked and RevenueCat answers for it (a logIn answered, so
    // it is an account, never nobody): otherwise it would restore for
    // someone who did not ask. That second answer is dropped by the same
    // rule as the first, and also if the account that asked is no longer the
    // one in session when it is back, whether or not the logIn of whoever
    // came in has answered: it was asked for that reader and nobody else. An
    // answer asked on another account, or with no word from the SDK, is
    // dropped and that is all, as before. Once: there is no third call. And
    // no new deadline: the second call runs inside the deadline of the first
    // and is the same live restore, so a purchase waits for both; one that
    // never returns holds what a first call that never returns already held.
    // R9-709 — and the second call waits first for the link of the account
    // in session (settleSessionLink, the wait of every restore): with ana,
    // beto, ana during the first call it went out with both logIn requests
    // still out, and in the SDK it could be asked as beto. Then it checks
    // the account again: if it is no longer the one that asked, or
    // RevenueCat answers for someone else (beto's logIn answered and ana's
    // did not), it is not made (`'error'`). A logIn of that same account
    // that failed (and its retry) does not stop it: RevenueCat stays on the
    // account that asked, and taking that failure for a «no» left whoever
    // had paid with `'error'`, the tiers on screen, and a tap that charged
    // (measured). Not under the restore's deadline signal: an expired
    // restore that is still alive must still ask again (a purchase waiting
    // for it would otherwise go to the store, X1). So a logIn that never
    // comes back keeps this restore alive until it does (or the process
    // ends), and every purchase waits for a live restore: each one ends at
    // its own deadline as an error (`'Timed out'`), nothing charged. That
    // holds even after the account signs out (the wait already started; a
    // purchase with nobody in session would otherwise have gone to the store
    // at once).
    const fromStore = async (): Promise<RestoreOutcome> => {
      let sdkWasOn: string | null = null;
      const sameReaderJustNamed = () =>
        sdkWasOn?.startsWith(ANONYMOUS_ID_PREFIX) === true &&
        sessionUid === askedBy &&
        answeredUid === askedBy;
      const info = await keepAsLiveRestore(
        askAgainOnceIf(sameReaderJustNamed, async again => {
          if (again) {
            await settleSessionLink(Purchases, new AbortController().signal);
            if (!sameReaderJustNamed()) return null;
          }
          const whoWasAsked = customerAskedOn(Purchases);
          const extrasBefore = extrasAnswers;
          const answered = await Purchases.restorePurchases();
          const askedOn = whoWasAsked();
          sdkWasOn = askedOn;
          if (answeredUid !== askedOn) return null;
          if (again && sessionUid !== askedBy) return null;
          // R9-684 — after the customer checks: never a licence to ask again.
          if (answeredLater(extrasBefore, answered)) return null;
          newerAnswers += 1;
          await handleCustomerInfo(answered);
          return answered;
        }),
      );
      if (info === null) {
        logger.warn(
          'offeringService: the account changed during the restore, or a newer answer brought the extras; its answer was dropped',
          {component: 'offeringService', action: 'restore'},
        );
        return {status: 'error'};
      }
      if (isEntitlementActive(info)) return {status: 'restored'};
      return {
        status: (await hasOfferingPurchase(Purchases, info))
          ? 'notActivated'
          : 'notFound',
      };
    };
    return await withTimeout(fromStore, STORE_CALL_TIMEOUT_MS, 'restore');
  } catch (err) {
    logger.warn('offeringService: restore failed', {
      component: 'offeringService',
      error: err,
    });
    return {status: 'error'};
  }
}

/**
 * Forces an immediate re-sync with RevenueCat's CustomerInfo, bypassing the
 * wait for its async `addCustomerInfoUpdateListener` push. Used right after
 * an entitlement was granted out-of-band from a normal in-app purchase —
 * today that's only gift-code redemption (see giftCodeService.ts's
 * redeemGiftCode(), which grants the entitlement server-side via the
 * RevenueCat REST API) — so the UI reflects it immediately instead of
 * waiting on RevenueCat's next push, which can lag by several seconds.
 * Reuses the same handleCustomerInfo() the listener itself calls, so this
 * stays the identical single source of truth described at the top of this
 * file — it's just an on-demand trigger for it, not a new state path.
 *
 * Explicitly invalidates the SDK's own CustomerInfo cache first —
 * RevenueCat's docs call this out by name for exactly this situation
 * ("customer information...updated outside of the app, like if a
 * promotional subscription is granted through the RevenueCat dashboard"),
 * which is precisely what a gift-code redemption is. Without this,
 * getCustomerInfo() can keep serving a pre-grant cached snapshot for its
 * normal TTL, silently defeating the whole point of this function.
 *
 * R9-666 — the read is the picture of the customer RevenueCat was on when it
 * was asked. If a logIn moved it to another one while the read was out (the
 * account changed during the redemption), the read is not applied: that
 * logIn's own answer already was, and it is the newer one. A logIn of the
 * SAME uid does not drop it: this read is the fresh one, asked for after
 * the cache was invalidated (see answeredUid). On a cold start that holds
 * when the SDK itself says it was on that uid when the read was asked; a
 * first logIn of the process that answers meanwhile with the SDK on another
 * id, on a `$RCAnonymousID`, or not saying, does drop it (customerAskedOn).
 * R9-684 — except one case: the read came back WITHOUT the extras, an
 * answer WITH them (that logIn's, for instance) was handed over while it was
 * out, and the extras are on now; then it is not applied (answeredLater,
 * which decides by the order of delivery, not of asking).
 *
 * R9-670 — it has the deadline of every store call that shows no store
 * screen: a read that never returned left the redemption sheet spinning
 * until the app restarted. Never throws, deadline included; a late answer is
 * still applied (with the check above). The caller reads the result with
 * getLastKnownEntitlement(), not from this having returned.
 */
export async function refreshEntitlement(): Promise<void> {
  const Purchases = getPurchases();
  if (!configured || !Purchases) return;
  try {
    await withTimeout(
      async () => {
        await Purchases.invalidateCustomerInfoCache();
        const whoWasAsked = customerAskedOn(Purchases);
        const extrasBefore = extrasAnswers;
        const info = await Purchases.getCustomerInfo();
        const askedOn = whoWasAsked();
        if (answeredUid !== askedOn) return;
        if (answeredLater(extrasBefore, info)) return; // R9-684
        await handleCustomerInfo(info);
      },
      STORE_CALL_TIMEOUT_MS,
      'entitlement refresh',
    );
  } catch (err) {
    logger.warn('offeringService: refreshEntitlement failed', {
      component: 'offeringService',
      error: err,
    });
  }
}

/** Subscribes to entitlement changes; returns an unsubscribe function. */
export function onEntitlementChange(cb: EntitlementListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * The last entitlement state seen from RevenueCat (not the persisted cache).
 * Reports `false` while still unresolved (R9-9's `null`): callers asking
 * "is this unlocked" must never be told `true` on a guess.
 */
export function getLastKnownEntitlement(): boolean {
  return lastKnownUnlocked === true;
}
