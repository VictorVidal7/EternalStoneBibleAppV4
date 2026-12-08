/**
 * Gift-code redemption — the client half of the `redeemGiftCode` Cloud
 * Function (functions/src/index.ts). Lets a signed-in, non-anonymous user
 * trade a one-time code (generated via scripts/generate-gift-codes.js) for
 * a REAL RevenueCat entitlement grant on `extras` — the same entitlement a
 * real "ofrenda" purchase grants (see offeringService.ts's ENTITLEMENT_ID).
 *
 * Calls the function with a plain fetch(), NOT
 * @react-native-firebase/functions' onCall wrapper — deliberately, to avoid
 * adding a new native dependency just for this feature (every existing
 * debug/release APK would need rebuilding). Mirrors the fetch() pattern
 * already used by src/lib/database/version-download-service.ts's catalog
 * fetch. The ID token comes from @react-native-firebase/auth, which the app
 * already depends on (see AuthContext.tsx's own lazy-require pattern,
 * mirrored here so this module is also safe to import under Jest without a
 * native binding).
 *
 * This module never touches PremiumContext/offeringService's cached
 * entitlement state directly — the grant happens server-side against
 * RevenueCat, which is the single source of truth (see offeringService.ts's
 * header comment). After a 'success' outcome, call
 * offeringService.refreshEntitlement() so the UI updates immediately
 * instead of waiting on RevenueCat's async CustomerInfo listener push.
 * After an 'already_redeemed' too (R9-651): it is also what the account
 * that redeemed the code gets when it tries again.
 *
 * Para la gloria de Dios Todopoderoso.
 */

import {logger} from '@lib/utils/logger';
import {TimeoutError, withTimeout} from '@lib/utils/withTimeout';
import {linkUser, STORE_CALL_TIMEOUT_MS} from './offeringService';

/**
 * Deployed endpoint URL. Points at the Vercel serverless port of this
 * function (vercel/gift-code-redeem/api/redeem.ts) rather than the Firebase
 * Cloud Function (functions/src/index.ts, same logic, kept in the repo but
 * deliberately left undeployed — Cloud Functions requires the Blaze billing
 * plan, which converts the WHOLE Firebase project to overage-billed; Vercel's
 * free Hobby tier hard-caps usage with no overage instead; functions/README.md
 * spells this out and warns that that copy is behind on maintenance). See
 * vercel/gift-code-redeem/README.md for the deploy steps and project memory
 * essb-gift-code-redemption for the full decision trail. This only resolves
 * AFTER that project is deployed to production — update this constant if the
 * real assigned Vercel URL differs from what's set here.
 */
export const REDEEM_GIFT_CODE_URL =
  'https://essb-gift-redeem.vercel.app/api/redeem';

/**
 * R9-620 — how long a redemption may take, answer included. Longer than the
 * 15 s of the version catalog: the endpoint verifies the token, runs a
 * Firestore transaction and calls RevenueCat, on a function that may be
 * starting cold.
 */
export const REDEEM_TIMEOUT_MS = 20_000;

/** Mirrors offeringService.ts's PurchaseOutcome shape/style for consistency. */
export type RedeemOutcome =
  | {status: 'success'}
  | {status: 'already_redeemed'}
  | {status: 'not_found'}
  | {status: 'invalid'}
  | {status: 'error'; message: string};

type FirebaseUser = {uid: string; getIdToken: () => Promise<string>};
type AuthModule = {(): {currentUser: FirebaseUser | null}};

// Modular API (v26) — getAuth() returns the instance; currentUser stays
// a plain property on it. Wrapped to the same callable shape this file
// used to get from the namespaced default export, so the call site
// below (getAuthModule()().currentUser) stays unchanged.
type FirebaseAuthModuleExports = {
  getAuth: () => {currentUser: FirebaseUser | null};
};

let _authModule: AuthModule | null | undefined;
function getAuthModule(): AuthModule | null {
  if (_authModule !== undefined) return _authModule;
  try {
    const mod =
      require('@react-native-firebase/auth') as FirebaseAuthModuleExports;
    const instance = mod.getAuth();
    _authModule = (() => instance) as AuthModule;
  } catch {
    _authModule = null;
  }
  return _authModule;
}

/** Test-only: forces the next getAuthModule() call to re-resolve the module. */
export function __resetForTests(): void {
  _authModule = undefined;
}

/** Shape of the Cloud Function's JSON response (see functions/src/index.ts's RedeemResult). */
interface RedeemResponseBody {
  status?: string;
  message?: string;
}

/** Maps the function's response status string to this module's RedeemOutcome. */
function outcomeFromResponse(
  httpStatus: number,
  body: RedeemResponseBody,
): RedeemOutcome {
  switch (body.status) {
    case 'success':
      return {status: 'success'};
    case 'already_redeemed':
      return {status: 'already_redeemed'};
    case 'not_found':
      return {status: 'not_found'};
    // The function returns two distinct server-side reasons (a malformed
    // request vs. a bad/missing/anonymous token) that the UI doesn't need
    // to tell apart — both mean "this can't be redeemed as-is."
    case 'invalid_request':
    case 'invalid_token':
      return {status: 'invalid'};
    default:
      return {
        status: 'error',
        message: body.message ?? `Unexpected response (HTTP ${httpStatus})`,
      };
  }
}

/**
 * Redeems a one-time gift code for a real RevenueCat entitlement grant.
 * Requires a signed-in, non-anonymous Firebase user — the UI entry point
 * should already gate on that (see RedeemCodeSheet / settings.tsx), so the
 * "not signed in" case here mostly guards against a stale/transient auth
 * state rather than being the primary check; the server re-verifies the
 * token either way and is the actual source of truth.
 */
export async function redeemGiftCode(code: string): Promise<RedeemOutcome> {
  const trimmed = code.trim();
  if (!trimmed) {
    return {status: 'invalid'};
  }

  const authMod = getAuthModule();
  const currentUser = authMod ? authMod().currentUser : null;
  if (!currentUser) {
    logger.warn(
      'giftCodeService: redeemGiftCode called with no signed-in user',
      {
        component: 'giftCodeService',
        action: 'redeemGiftCode',
      },
    );
    return {status: 'invalid'};
  }

  // R9-620 — a deadline over the request AND its body: on a network that
  // accepts the connection and never answers, the redemption used to spin
  // with no way out. Safe for money because a deadline that fires after the
  // server claimed the code is fixed by trying again, and the SAME account's
  // retry gets one of two answers (R9-21, R9-651):
  // - claimed and not known to be delivered: a success, with the grant;
  // - delivered: a 409 «already redeemed», the same one another account
  //   gets, and no second grant. That account HAS the entitlement, so what
  //   fixes it is on this side: the re-link below, and the caller's refresh.
  // R9-655 — the token goes inside the deadline too (refreshing it is a
  // network call of its own), and a token that lands after the deadline
  // sends nothing: nobody is waiting for that redemption any more.
  let httpStatus: number;
  let body: RedeemResponseBody = {};
  let tokenFailed = false;
  try {
    ({httpStatus, body} = await withTimeout(
      async signal => {
        let idToken: string;
        try {
          idToken = await currentUser.getIdToken();
        } catch (err) {
          tokenFailed = true;
          throw err;
        }
        if (signal.aborted) throw new Error('aborted before the request');
        const res = await fetch(REDEEM_GIFT_CODE_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({code: trimmed}),
          signal,
        });
        let parsed: RedeemResponseBody = {};
        try {
          parsed = await res.json();
        } catch (err) {
          if (signal.aborted) throw err;
          // Non-JSON body (e.g. a proxy/edge error page) — falls through to
          // the generic error mapping below via the empty `body`.
        }
        return {httpStatus: res.status, body: parsed};
      },
      REDEEM_TIMEOUT_MS,
      'gift-code redemption',
    ));
  } catch (err) {
    if (tokenFailed) {
      logger.warn('giftCodeService: getIdToken failed', {
        component: 'giftCodeService',
        action: 'redeemGiftCode',
        error: err,
      });
      return {status: 'error', message: 'Could not get an auth token'};
    }
    logger.warn('giftCodeService: network request failed', {
      component: 'giftCodeService',
      action: 'redeemGiftCode',
      error: err,
    });
    return {
      status: 'error',
      message: err instanceof TimeoutError ? 'Timed out' : 'Network error',
    };
  }

  const outcome = outcomeFromResponse(httpStatus, body);
  // R9-651 — «already redeemed» gets the same re-link as a success. The
  // endpoint answers it to the account that DID redeem the code too, once
  // the grant is recorded: a retry after an answer that was lost, or with
  // this SDK never linked to the account, used to get a success and heal
  // here; it now gets the 409, with the entitlement already in RevenueCat.
  // A 409 does not say WHO redeemed the code, and nothing below assumes it:
  // what is linked is the account in session, the customer RevenueCat should
  // be on anyway, never anybody else. Whether the extras are there is read
  // by the caller after its refresh.
  if (outcome.status === 'success' || outcome.status === 'already_redeemed') {
    // Defensive re-link — closes a real gap, not a hypothetical one: on
    // cold start, AuthContext's onAuthStateChanged can call
    // offeringService.linkUser(uid) BEFORE offeringService.initialize()
    // has finished configuring the RevenueCat SDK (while `!configured`,
    // linkUser only notes the uid as the account in session). initialize()
    // links that account at its end (R9-135 P1, linkSessionAccountAtStart),
    // but not always: from the SDK's own anonymous id it reads the customer
    // first and does not link if that read fails, and its logIn can fail.
    // So the local RevenueCat SDK session can still be bound to its own
    // anonymous id instead of this Firebase uid.
    // The Cloud Function just granted the entitlement to `uid` specifically
    // (see functions/src/index.ts; on an «already redeemed» it granted it
    // earlier, if this account is the one that redeemed, R9-651) — if the
    // local SDK session isn't ALSO
    // bound to `uid`, the caller's refreshEntitlement() would read back a
    // different RevenueCat customer that never received the grant. This
    // re-link is one more try, not a sure one: with nothing read and no
    // logIn answered in this process, on the anonymous id the SDK started
    // on, linkUser reads first too (R9-809) and asks no logIn if that read
    // fails. The caller's refresh then does not see the extras, and the
    // sheet says only what is known (RedeemCodeSheet).
    //
    // R9-592 — only while the account that asked is still the one in
    // session, read again now: the session can change while the server
    // answers (the sheet closes with "Back" mid-redemption, and "Sign out" is
    // on the same screen). Linking the account that left would move
    // RevenueCat away from whoever is in session now, and note the account
    // that left as the one in session (R9-582). There is no await between
    // this read and linkUser, which notes the account before its own first
    // await.
    //
    // R9-670 — the re-link is a RevenueCat logIn, and one that never
    // returned left the redemption spinning with no way out. It gets the
    // deadline of every store call that shows no store screen. The code IS
    // redeemed by now, so the answer stays what the server said either way,
    // exactly as when the re-link fails; whether the extras are on is for
    // the caller to read after its refresh (RedeemCodeSheet). The logIn is not
    // cancelled: a late answer is still applied by offeringService, and a
    // purchase or a restore made meanwhile waits for it (R9-593).
    const inSessionNow = authMod ? authMod().currentUser : null;
    if (inSessionNow?.uid === currentUser.uid) {
      await withTimeout(
        () => linkUser(currentUser.uid),
        STORE_CALL_TIMEOUT_MS,
        're-link after the redemption',
      ).catch(() => {});
    }
  }
  return outcome;
}
