/**
 * Sprint 41 - Firebase Auth context.
 *
 * Model: optional auth + anonymous-by-default + Google upgrade path.
 *  - At first launch (or after sign-out) we call signInAnonymously()
 *    so the user always has a stable uid. This is invisible to the user
 *    but lets S42's Firestore sync attach favorites/notes to the same
 *    document later, even if the user signs in months down the road.
 *  - When the user taps "Sign in with Google" while still anonymous,
 *    we call linkWithCredential (not signInWithCredential) so the
 *    same uid is preserved.
 *  - When the user signs in with Google AFTER a previous sign-out,
 *    no anonymous user exists yet; falls through to direct credential
 *    sign-in.
 *
 * Sign-out clears the Firebase Auth token; it does NOT touch the SQLite
 * stores (favorites/notes/highlights/memoria/bookmarks) or most of
 * AsyncStorage. Local data survives sign-out. The one deliberate exception
 * is the memoryStats restore floor (`clearMemoryStatsFloor`) — a
 * cross-device continuity aid, not the user's own local data, cleared so a
 * second account on a shared device never inherits the first account's
 * restored streak/heatmap/retention.
 *
 * Native modules are loaded lazily via require() inside try/catch so
 * jest unit tests work without explicit native mocks (mirrors the
 * Crashlytics pattern from Sprint 40).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from 'react';

import AsyncStorage from '@react-native-async-storage/async-storage';
import {logger} from '@lib/utils/logger';
import {getSyncEngine, deleteAllCloudData} from '@lib/sync';
import {
  DELETED_STORE_OWNER,
  LOCAL_STORE_OWNER_KEY,
  STORE_CLAIM_KEY,
} from '@lib/sync/localStoreOwner';
import {
  LAST_ACCOUNT_KEY,
  lastAccountBelievesOwner,
} from '@lib/sync/lastAccount';
import {useLanguage} from '@hooks/useLanguage';
import {ConfirmDialog} from '@components/ui/ConfirmDialog';
import {
  forgetSessionAccount as forgetOfferingSession,
  linkUser as linkOfferingUser,
  linkUpgradedUser as linkUpgradedOfferingUser,
  setSessionAccount as setOfferingSession,
} from '@lib/offering/offeringService';
import {clearMemoryStatsFloor} from '@lib/memory/memoryStatsSync';
import {
  adoptNoAccountPrep,
  managePrepAccount,
  releasePrepAccount,
  setPrepAccount,
} from '../features/study/prepAccount';

// Web OAuth client id from google-services.json (oauth_client where
// client_type === 3). It is already public in the bundled
// google-services.json, so embedding it directly is fine and avoids a
// runtime JSON parse.
const WEB_CLIENT_ID =
  '682262373872-i6vk5ncqi9sgd3sg7ulc0d6mfv48al90.apps.googleusercontent.com';

export interface AuthUser {
  uid: string;
  isAnonymous: boolean;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
}

export interface AuthContextValue {
  user: AuthUser | null;
  isLoading: boolean;
  signInWithGoogle: () => Promise<AuthUser | null>;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
}

/**
 * R9-23 — which signed-in account the local SQLite/AsyncStorage store last
 * belonged to. Local data deliberately survives sign-out, so on a shared
 * phone the store can outlive its owner: Ana signs out, an anonymous session
 * starts on top of HER data, and Beto signs in with a Google account that has
 * never touched this app. `linkWithCredential` then SUCCEEDS — it keeps the
 * anonymous uid and upgrades it — and the success branch asked nothing, so
 * `maybeRunInitialBulkPush` uploaded every one of Ana's private notes to
 * `users/{beto}/`, where she can no longer reach or delete them.
 *
 * The collision branch (`auth/credential-already-in-use`) already prompts;
 * that one fires when the Google account is ALREADY bound to a Firebase uid,
 * which is precisely the case this marker cannot be needed for. The success
 * branch is the one a brand-new Google account takes, and it had no guard at
 * all. Comparing the stored owner against the uid about to own the store
 * routes that case through the SAME `askMigration()` prompt.
 *
 * The marker is `LOCAL_STORE_OWNER_KEY`: R9-38 — the sync engine queues for
 * that account what is edited with no session.
 *
 * R9-158 — a marker that cannot be read is not an empty one. Read as `null`
 * («first sign-in, don't ask»), the sign-in asked nothing and the bulk push
 * uploaded the previous owner's store into the incoming account. It is
 * `UNKNOWN_STORE_OWNER`: no account's, so the sign-in asks (when there is
 * anything to ask about), and the rightful owner pays one dialog.
 */
const UNKNOWN_STORE_OWNER = Symbol('unknown local-store owner');
type StoreOwner = string | null | typeof UNKNOWN_STORE_OWNER;

/**
 * R9-158 — the claims of this process, counted: the last one that reached
 * disk and the last one that did not. A claim that failed leaves an older
 * owner on disk, or none, and the next sign-in read it as the truth. While the
 * latest failure is newer than the latest write, the owner is unknown, unless
 * the marker already names the account that claim was for (`failedFor`: the
 * session restored for the owner, its claim failing once, changed nothing).
 * Memory only: it holds for this process. In the next one a session that is
 * restored claims again (R9-270); for a process that ended signed out there
 * is `STORE_CLAIM_KEY`.
 */
type StoreClaims = {
  asked: number;
  written: number;
  failed: number;
  failedFor: string | null;
};

/**
 * R9-158 — `STORE_CLAIM_KEY` (in `localStoreOwner`) says who the latest claim
 * was for, written BEFORE the owner and never removed. The failed claim lived
 * in memory only: with the owner's write failing, signing out and closing the
 * app were enough for the next process to read the older marker (or none) as
 * the truth, ask nothing, and upload the store into the next account. A claim
 * whose owner never reached disk leaves the two apart, and apart is an
 * unknown owner in any process.
 * What it does not cover: a disk that takes NO write leaves nothing behind.
 */
async function getLocalStoreOwner(claims: StoreClaims): Promise<StoreOwner> {
  try {
    // One key at a time: either read that fails is an unknown owner.
    const claimed = await AsyncStorage.getItem(STORE_CLAIM_KEY);
    const owner = await AsyncStorage.getItem(LOCAL_STORE_OWNER_KEY);
    if (claimed !== null && claimed !== owner) return UNKNOWN_STORE_OWNER;
    return claims.failed > claims.written && claims.failedFor !== owner
      ? UNKNOWN_STORE_OWNER
      : owner;
  } catch {
    return UNKNOWN_STORE_OWNER;
  }
}

async function claimLocalStore(
  uid: string,
  claims: StoreClaims,
): Promise<void> {
  const turn = ++claims.asked;
  let claimWritten = false;
  let ownerWritten = false;
  try {
    await AsyncStorage.setItem(STORE_CLAIM_KEY, uid);
    claimWritten = true;
  } catch {
    // Not counted as a failed claim: it is written once more below, whether
    // the owner's write goes through or not (R9-664).
  }
  try {
    await AsyncStorage.setItem(LOCAL_STORE_OWNER_KEY, uid);
    claims.written = Math.max(claims.written, turn);
    ownerWritten = true;
  } catch (err) {
    if (turn > claims.failed) {
      claims.failed = turn;
      claims.failedFor = uid;
    }
    logger.warn('AuthProvider: could not record local-store owner', {
      component: 'AuthProvider',
      error: err instanceof Error ? err.message : String(err),
    });
    // R9-664 — no `return` here: a claim key that was refused as well is tried
    // once more below. Left alone, nothing of this claim was on disk: the two
    // keys stayed together on the previous account, the next process believed
    // them, and what was edited there with no session waited for that account
    // and went up to its cloud. With the retry taken, the keys are apart.
  }
  // With the claim key refused and the marker written, the marker now names
  // `uid` and the claim key whoever came before: apart, which reads as an
  // unknown owner although the marker is right. With neither written, the two
  // still agree on whoever came before, which is worse (see the `catch`
  // above). Either way the claim is tried once more, unless a later claim
  // began meanwhile (it writes its own, and this one would land on top).
  if (claimWritten || turn !== claims.asked) return;
  try {
    await AsyncStorage.setItem(STORE_CLAIM_KEY, uid);
    return;
  } catch {
    // Refused twice: with the owner written the keys stay apart and the owner
    // unknown (the sign-in asks) until a later claim lands; with the owner
    // refused too, nothing of this claim is on disk, and the count above is
    // what asks in this process.
  }
  if (!ownerWritten) await leaveStoreOwnerInDoubt(uid, turn, claims);
}

/**
 * R9-692 (S197, the neighbour the reviewer measured) — a claim with neither
 * key on disk left both naming the previous owner (Beto), in agreement: the
 * count in memory asked in this process, and the next one believed the disk.
 * This account's session (Carla's) writes rows into the store all the same,
 * so Beto's next sign-in in a new process was not asked (his own store, his
 * first push over) and his retry list uploaded Carla's private note into his
 * cloud. With the marker removed, the claim key still names Beto and the
 * marker nobody: apart, an unknown owner for every reader in any process
 * (here, the engine, the Mesa), so the next sign-in asks and nothing goes up
 * without an answer. A removal, not a third key: a disk that refused the
 * claim's two writes may still take a delete, and the readers need nothing
 * new. Only when it changes hands (the marker already naming `uid` lost
 * nothing) and the two keys agree: with no claim key (a phone from before
 * R9-158), no marker reads as «first sign-in, don't ask», which is worse.
 * What it does not cover: a disk that takes no write and no delete.
 */
async function leaveStoreOwnerInDoubt(
  uid: string,
  turn: number,
  claims: StoreClaims,
): Promise<void> {
  try {
    const claimed = await AsyncStorage.getItem(STORE_CLAIM_KEY);
    const owner = await AsyncStorage.getItem(LOCAL_STORE_OWNER_KEY);
    // A later claim writes its own keys: this one would remove its marker.
    if (turn !== claims.asked) return;
    // Apart already (or no claim key at all): nothing to do, see above.
    if (claimed !== owner || owner === uid) return;
    await AsyncStorage.removeItem(LOCAL_STORE_OWNER_KEY);
  } catch {
    // Unread or not removed: the count in memory asks in this process.
  }
}

/**
 * R9-268 — which Firebase account each Google account signed in as on this
 * phone (`{[google id]: uid}`), written after every Google sign-in. The
 * question is asked BEFORE the sign-in (R9-166), when the uid it will produce
 * is not known; the Google account is. With it, a sign-in can tell an account
 * that already made its first push here (`SyncEngine.initialBulkPushOver`),
 * for which «Migrar» uploads nothing, and not ask it. Not read, not written,
 * or a Google account never seen here: no uid, and the sign-in asks as it
 * always did. It stays on the device (not in the backup).
 */
const GOOGLE_ACCOUNT_UIDS_KEY = '@auth_google_account_uids';

/** The Google account's own id, from the shapes `extractGoogleProfile` reads. */
export function extractGoogleId(signInResult: any): string | null {
  const u = signInResult?.user ?? signInResult?.data?.user ?? null;
  return typeof u?.id === 'string' && u.id !== '' ? u.id : null;
}

async function readGoogleAccountUids(): Promise<Map<string, string>> {
  const known = new Map<string, string>();
  const parsed: unknown = JSON.parse(
    (await AsyncStorage.getItem(GOOGLE_ACCOUNT_UIDS_KEY)) ?? '{}',
  );
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [googleId, uid] of Object.entries(parsed)) {
      if (typeof uid === 'string' && uid !== '') known.set(googleId, uid);
    }
  }
  return known;
}

async function knownAccountUid(
  googleId: string | null,
): Promise<string | null> {
  if (googleId === null) return null;
  try {
    return (await readGoogleAccountUids()).get(googleId) ?? null;
  } catch {
    return null;
  }
}

/**
 * R9-692 (S197, N6) — the neighbour S3 left: a store of nobody (neither key
 * written) whose first account's claim the disk refused, both keys, stayed
 * nobody's. That account (Carla) wrote rows into it all the same, and in a
 * new process (no claims in memory) the next new account (Beto) read
 * «first sign-in, don't ask»: his bulk push took Carla's private note. There
 * is no marker to remove (S3's trace), and a third key is one more write to a
 * disk that just refused two. The trace is one already written, after the
 * claim, by every Google sign-in: this record. Nobody's store and an account
 * other than `returning` signed in here: someone's whose claim never landed,
 * an unknown owner, so the sign-in asks. A fresh phone has no record: its
 * first sign-in still asks nothing; nor does the only account that signed in
 * here, coming back. Unreadable: asked (in doubt, ask). What it does not
 * cover: the record refused too, or a sign-in with no Google id.
 */
async function signedInHereBefore(returning: string | null): Promise<boolean> {
  try {
    for (const uid of (await readGoogleAccountUids()).values()) {
      if (uid !== returning) return true;
    }
    return false;
  } catch {
    return true;
  }
}

// R9-740 (S198) — `LAST_ACCOUNT_KEY` (the last account that signed in here)
// and its rule live in `@lib/sync/lastAccount`: the sync engine reads the
// same rule for what is edited with no session (`loadStoreOwner` there).
// Owner unknown by that rule: the sign-in asks.

/**
 * R9-762 (S199) — the neighbour of `signedInHereBefore` that a deletion
 * leaves: nobody's store, the claim of its account (Carla's) refused, and
 * then she deletes the account with the disk still refusing both keys. The
 * deletion empties her entry in the record of accounts (`forgetGoogleAccount`)
 * and its skip lives in memory only, so in a new process the next new account
 * (Beto) read «first sign-in, don't ask» and his bulk push took her rows. A
 * deletion that lands leaves the marker on `(deleted)`, never nobody; nobody's
 * store with `(deleted)` as the last account in is one whose claim never
 * landed: an unknown owner, so the sign-in asks. Unreadable: asked.
 */
async function deletionLeftNoClaim(): Promise<boolean> {
  try {
    return (
      (await AsyncStorage.getItem(LAST_ACCOUNT_KEY)) === DELETED_STORE_OWNER
    );
  } catch {
    return true;
  }
}

/** Best-effort, never throws: `uid` (or `(deleted)`) is the last one in. */
async function rememberLastAccount(uid: string): Promise<void> {
  try {
    await AsyncStorage.setItem(LAST_ACCOUNT_KEY, uid);
  } catch (err) {
    logger.warn('AuthProvider: could not record the last account', {
      component: 'AuthProvider',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** See `LAST_ACCOUNT_KEY`: the owner on disk is believed, or unknown. */
async function lastAccountAgrees(diskOwner: StoreOwner): Promise<boolean> {
  if (typeof diskOwner !== 'string' || diskOwner === DELETED_STORE_OWNER) {
    return true;
  }
  try {
    const last = await AsyncStorage.getItem(LAST_ACCOUNT_KEY);
    return lastAccountBelievesOwner(diskOwner, last);
  } catch {
    return false;
  }
}

/** After a Google sign-in: `googleId` signed in as `uid` here. */
function rememberGoogleAccount(
  googleId: string | null,
  uid: string,
): Promise<void> {
  if (googleId === null) return Promise.resolve();
  return updateGoogleAccountUids(known => {
    if (known.get(googleId) === uid) return false;
    known.set(googleId, uid);
    return true;
  });
}

/** `uid` was deleted: no Google account signs in as it again. */
function forgetGoogleAccount(uid: string): Promise<void> {
  return updateGoogleAccountUids(known => {
    let changed = false;
    known.forEach((knownUid, googleId) => {
      if (knownUid === uid) changed = known.delete(googleId) || changed;
    });
    return changed;
  });
}

/** Best-effort: `change` says whether it changed anything worth writing. */
async function updateGoogleAccountUids(
  change: (known: Map<string, string>) => boolean,
): Promise<void> {
  try {
    let known: Map<string, string>;
    try {
      known = await readGoogleAccountUids();
    } catch {
      // Unreadable or not a map: started again, with what this sign-in knows.
      known = new Map();
    }
    if (!change(known)) return;
    const record: Record<string, string> = {};
    known.forEach((uid, googleId) => {
      record[googleId] = uid;
    });
    await AsyncStorage.setItem(GOOGLE_ACCOUNT_UIDS_KEY, JSON.stringify(record));
  } catch (err) {
    logger.warn('AuthProvider: could not record the Google account', {
      component: 'AuthProvider',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

// Modular API (v26) — the require() returns named functions taking the
// Auth instance as the first argument, plus a GoogleAuthProvider class
// with a static `.credential()`. currentUser stays a plain property on
// the instance (unlike the verb methods, which all became free functions).
type FirebaseAuthInstance = {currentUser: any};
type FirebaseAuthModuleExports = {
  getAuth: () => FirebaseAuthInstance;
  onAuthStateChanged: (
    auth: FirebaseAuthInstance,
    cb: (user: any) => void,
  ) => () => void;
  signInAnonymously: (auth: FirebaseAuthInstance) => Promise<{user: any}>;
  signInWithCredential: (
    auth: FirebaseAuthInstance,
    credential: any,
  ) => Promise<{user: any}>;
  signOut: (auth: FirebaseAuthInstance) => Promise<void>;
  linkWithCredential: (user: any, credential: any) => Promise<{user: any}>;
  updateProfile: (
    user: any,
    profile: {displayName?: string | null; photoURL?: string | null},
  ) => Promise<void>;
  deleteUser: (user: any) => Promise<void>;
  reauthenticateWithCredential: (
    user: any,
    credential: any,
  ) => Promise<{user: any}>;
  GoogleAuthProvider: {credential: (idToken: string) => any};
};

/** Wraps the modular auth module behind the same shape the rest of this
 *  file used to call directly on the namespaced `auth()` instance, so
 *  the call sites below stay unchanged. */
type FirebaseAuthModule = {
  (): {
    onAuthStateChanged: (cb: (user: any) => void) => () => void;
    currentUser: any;
    signInAnonymously: () => Promise<{user: any}>;
    signInWithCredential: (credential: any) => Promise<{user: any}>;
    signOut: () => Promise<void>;
  };
  GoogleAuthProvider: {credential: (idToken: string) => any};
  linkWithCredential: (user: any, credential: any) => Promise<{user: any}>;
  updateProfile: (
    user: any,
    profile: {displayName?: string | null; photoURL?: string | null},
  ) => Promise<void>;
  deleteUser: (user: any) => Promise<void>;
  reauthenticateWithCredential: (
    user: any,
    credential: any,
  ) => Promise<{user: any}>;
};

type GoogleSigninApi = {
  configure: (config: {webClientId: string}) => void;
  hasPlayServices: (opts?: {
    showPlayServicesUpdateDialog?: boolean;
  }) => Promise<boolean>;
  signIn: () => Promise<any>;
  signOut: () => Promise<void>;
  revokeAccess: () => Promise<void>;
};

let _authModule: FirebaseAuthModule | null | undefined;
function getAuth(): FirebaseAuthModule | null {
  if (_authModule !== undefined) return _authModule;
  try {
    const mod =
      require('@react-native-firebase/auth') as FirebaseAuthModuleExports;
    const instance = mod.getAuth();
    const wrapped: FirebaseAuthModule = Object.assign(
      () => ({
        onAuthStateChanged: (cb: (user: any) => void) =>
          mod.onAuthStateChanged(instance, cb),
        get currentUser() {
          return instance.currentUser;
        },
        signInAnonymously: () => mod.signInAnonymously(instance),
        signInWithCredential: (credential: any) =>
          mod.signInWithCredential(instance, credential),
        signOut: () => mod.signOut(instance),
      }),
      {
        GoogleAuthProvider: mod.GoogleAuthProvider,
        linkWithCredential: mod.linkWithCredential,
        updateProfile: mod.updateProfile,
        deleteUser: mod.deleteUser,
        reauthenticateWithCredential: mod.reauthenticateWithCredential,
      },
    );
    _authModule = wrapped;
  } catch {
    _authModule = null;
  }
  return _authModule;
}

let _googleSignin: GoogleSigninApi | null | undefined;
function getGoogleSignin(): GoogleSigninApi | null {
  if (_googleSignin !== undefined) return _googleSignin;
  try {
    const mod = require('@react-native-google-signin/google-signin');
    _googleSignin = mod.GoogleSignin as GoogleSigninApi;
  } catch {
    _googleSignin = null;
  }
  return _googleSignin;
}

export function mapFirebaseUser(fbUser: any): AuthUser | null {
  if (!fbUser) return null;
  return {
    uid: String(fbUser.uid),
    isAnonymous: Boolean(fbUser.isAnonymous),
    displayName: fbUser.displayName ?? null,
    email: fbUser.email ?? null,
    photoURL: fbUser.photoURL ?? null,
  };
}

/**
 * Extract an id token from any of the shapes returned by
 * GoogleSignin.signIn(). The library has had several response shapes
 * across versions: {idToken, user} (legacy), {data: {idToken}} (v15+),
 * and on some platforms {user: {idToken}}. We probe all of them so
 * the call site stays version-agnostic.
 */
export function extractIdToken(signInResult: any): string | null {
  if (!signInResult) return null;
  if (typeof signInResult.idToken === 'string') return signInResult.idToken;
  if (signInResult.data && typeof signInResult.data.idToken === 'string') {
    return signInResult.data.idToken;
  }
  if (signInResult.user && typeof signInResult.user.idToken === 'string') {
    return signInResult.user.idToken;
  }
  return null;
}

/**
 * Extract {name, photo} from the same GoogleSignin.signIn() result shapes
 * extractIdToken() already tolerates. linkWithCredential (unlike a fresh
 * signInWithCredential) does not copy these onto the Firebase user's
 * profile on its own, so the caller must set them explicitly or the
 * account UI falls back to the "Guest"/"Invitado" label forever.
 */
export function extractGoogleProfile(signInResult: any): {
  displayName: string | null;
  photoURL: string | null;
} {
  const u = signInResult?.user ?? signInResult?.data?.user ?? null;
  return {
    displayName: typeof u?.name === 'string' ? u.name : null,
    photoURL: typeof u?.photo === 'string' ? u.photo : null,
  };
}

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({children}: AuthProviderProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const {t} = useLanguage();
  // Track whether we have kicked off the initial anonymous sign-in so
  // we do not loop if the first onAuthStateChanged fires with a null
  // user (which it will on a fresh install). Re-armed on signOut.
  const triggeredAnonymousRef = useRef(false);
  // R9-158 — see `StoreClaims`.
  const storeClaims = useRef<StoreClaims>({
    asked: 0,
    written: 0,
    failed: 0,
    failedFor: null,
  });
  // R9-59 — the Mesa is kept per account (see `prepAccount`): its keys wait
  // for the first auth state's work (see `prepKey`), said here before any
  // screen below can ask.
  const prepManaged = useRef(false);
  if (!prepManaged.current) {
    prepManaged.current = true;
    managePrepAccount();
  }
  useEffect(() => {
    if (isLoading) return;
    void setPrepAccount(user && !user.isAnonymous ? user.uid : null);
    // R9-270 — the store is claimed on every state with a Google account,
    // not only by the sign-in: a claim that failed there (or a process that
    // died before it) left the previous account on disk, and what was edited
    // signed out in the next process waited for that account and went up to
    // its cloud. The account here already went through the question (it is
    // asked before signing in), and a restored session is one that did.
    // R9-740 — and it is the last account in, after its claim, as in the
    // sign-in: a process that died between the sign-in's claim and that
    // write left the account before as the last one, and the keys (rightly
    // on this account) were not believed. Another account that came back
    // then was asked about an unknown owner instead of being told «no se
    // suman», and its «Migrar» uploaded this account's store.
    if (user && !user.isAnonymous) {
      const uid = user.uid;
      void claimLocalStore(uid, storeClaims.current).then(() =>
        rememberLastAccount(uid),
      );
    }
  }, [user, isLoading]);
  // Themed replacement for the old Alert.alert-wrapped migration prompt
  // (UX audit): the dialog is state-driven, but the calling code below still
  // needs to `await` a yes/no answer, so a pending resolver bridges the two.
  // R9-265 — `count` is null when a collection could not be read: the
  // dialog asks without a number.
  // R9-158 — `unknownOwner`: asked because the store's owner could not be
  // known, which the rightful owner gets too. The dialog then says so, and
  // what declining does, instead of naming an account «already registered».
  const [migrationPrompt, setMigrationPrompt] = useState<{
    count: number | null;
    unknownOwner: boolean;
  } | null>(null);
  const migrationResolveRef = useRef<((wantMigrate: boolean) => void) | null>(
    null,
  );
  const askMigration = useCallback(
    (count: number | null, unknownOwner = false): Promise<boolean> => {
      return new Promise(resolve => {
        migrationResolveRef.current = resolve;
        setMigrationPrompt({count, unknownOwner});
      });
    },
    [],
  );
  const resolveMigrationPrompt = useCallback((wantMigrate: boolean) => {
    setMigrationPrompt(null);
    migrationResolveRef.current?.(wantMigrate);
    migrationResolveRef.current = null;
  }, []);
  // R9-268 — the notice an account gets INSTEAD of the question when «Migrar»
  // would upload nothing for it (see `signInWithGoogle`): one button, and the
  // sign-in goes on once it is read.
  const [notAddedNotice, setNotAddedNotice] = useState(false);
  const notAddedResolveRef = useRef<(() => void) | null>(null);
  const tellNotAdded = useCallback((): Promise<void> => {
    return new Promise(resolve => {
      notAddedResolveRef.current = resolve;
      setNotAddedNotice(true);
    });
  }, []);
  const resolveNotAddedNotice = useCallback(() => {
    setNotAddedNotice(false);
    notAddedResolveRef.current?.();
    notAddedResolveRef.current = null;
  }, []);

  useEffect(() => {
    const gs = getGoogleSignin();
    if (gs) {
      try {
        gs.configure({webClientId: WEB_CLIENT_ID});
      } catch (err) {
        logger.warn('GoogleSignin.configure failed', {
          component: 'AuthProvider',
          action: 'configure',
          error: err,
        });
      }
    }

    const authMod = getAuth();
    if (!authMod) {
      setIsLoading(false);
      return;
    }

    const unsubscribe = authMod().onAuthStateChanged(fbUser => {
      const next = mapFirebaseUser(fbUser);
      setUser(next);
      setIsLoading(false);

      try {
        logger.setUserId(next?.uid ?? '');
      } catch {
        // setUserId is best-effort; wrap defensively just in case.
      }

      // R9-119 — only an ACCOUNT is linked to RevenueCat here; an anonymous
      // user never is. The anonymous user created right below after a
      // sign-out is therefore not linked, RevenueCat keeps answering for
      // whoever it had, and the extras stay on this device. Best-effort and
      // non-blocking — never awaited. R9-582 — the service is told who is in
      // session on every event, so that it retries a pending link only for
      // that account.
      setOfferingSession(next && !next.isAnonymous ? next.uid : null);
      if (next && !next.isAnonymous) {
        linkOfferingUser(next.uid).catch(() => {});
      }

      if (!fbUser && !triggeredAnonymousRef.current) {
        triggeredAnonymousRef.current = true;
        authMod()
          .signInAnonymously()
          .catch(err => {
            logger.error('Anonymous sign-in failed', err as Error, {
              component: 'AuthProvider',
              action: 'signInAnonymously',
            });
            triggeredAnonymousRef.current = false;
          });
      }
    });

    return () => {
      try {
        unsubscribe();
      } catch {
        // listener may already be torn down.
      }
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    // R9-59 — whether this sign-in keeps the local data: false once the bulk
    // push is skipped (the person declined). The Mesa «sin cuenta» follows
    // the same answer (see `prepAccount`).
    let keepsLocal = true;
    // R9-127 — the skip is for the account this sign-in produces. With its
    // uid unknown (it is asked before `signInWithCredential`), it is settled
    // below: bound to the uid that sign-in produced, or dropped when it fails.
    let pendingSkip: {settle: (uid: string | null) => void} | undefined;
    const skipBulkPush = (uid: string | null = null) => {
      keepsLocal = false;
      // R9-692 — with the owner this provider knows (its claims in memory):
      // the disk alone may still name an owner whose claim was refused.
      pendingSkip = getSyncEngine()?.queueSkipNextBulkPush(
        uid,
        undefined,
        previousOwner === UNKNOWN_STORE_OWNER ? null : previousOwner,
      );
    };
    // R9-127 — an explicit «Migrar» overrules the skip an account deletion
    // left: suspended at the answer, and put back if this sign-in fails.
    let resumeDeletionSkip: (() => void) | undefined;
    // R9-664 — and it takes what was edited with no session while the owner
    // of the store could not be known (the engine holds it for this answer):
    // for the account this sign-in produces, or for no one if it fails.
    let pendingAdoption: {settle: (uid: string | null) => void} | undefined;
    const migrates = () => {
      const engine = getSyncEngine();
      resumeDeletionSkip = engine?.suspendSkipAfterAccountDeletion();
      pendingAdoption = engine?.adoptHeldWrites();
    };
    const authMod = getAuth();
    const gs = getGoogleSignin();
    if (!authMod || !gs) {
      throw new Error('Auth native modules not available');
    }

    await gs.hasPlayServices({showPlayServicesUpdateDialog: true});
    const result = await gs.signIn();
    const idToken = extractIdToken(result);
    if (!idToken) {
      throw new Error('GoogleSignin returned no idToken');
    }
    const credential = authMod.GoogleAuthProvider.credential(idToken);

    // R9-125 — read the store's owner BEFORE branching. The R9-23 guard used
    // to live only inside the link branch, so a sign-in with NO anonymous
    // user to link (the `signInAnonymously()` after a sign-out failed
    // offline, and nothing retries it until the next auth event or cold
    // start) went straight to `signInWithCredential` and bulk-pushed the
    // previous owner's notes into the incoming account without a word.
    // R9-158 — unknown (unreadable, or its last claim never reached disk) is
    // another owner's on every branch below: it is neither `null` nor a uid.
    const diskOwner = await getLocalStoreOwner(storeClaims.current);
    // R9-268 — an account that already made its first push on this phone (or
    // declined it) is not asked «¿Migrar?»: the bulk push runs once per
    // account, so its «Migrar» uploaded nothing, and the text promised it
    // would. Which account this is going to be is not known yet (the uid
    // comes with the sign-in); the Google account is, and what it signed in
    // as here before (`returning`). Not with the owner unknown: there the
    // question decides what happens to the edits the engine holds (R9-664).
    const googleId = extractGoogleId(result);
    const returning = await knownAccountUid(googleId);
    // R9-692 (S197, N6) — a store nobody claimed, after another account
    // signed in here, is not nobody's: see `signedInHereBefore`.
    // R9-740 — nor is an account's store when another one signed in here
    // after it: see `LAST_ACCOUNT_KEY`.
    // R9-762 — nor a store nobody claimed after a deletion: see
    // `deletionLeftNoClaim`.
    const previousOwner =
      (diskOwner === null &&
        ((await signedInHereBefore(returning)) ||
          (await deletionLeftNoClaim()))) ||
      !(await lastAccountAgrees(diskOwner))
        ? UNKNOWN_STORE_OWNER
        : diskOwner;
    const pushOver =
      returning !== null &&
      previousOwner !== UNKNOWN_STORE_OWNER &&
      (await getSyncEngine()?.initialBulkPushOver(returning)) === true;
    // What that account gets instead of the question; resolves as the
    // question would (`true`: nothing of the store goes into it).
    // - The store is its own (or nobody's): nothing to say. What it edited
    //   signed out is in the queue under its uid and goes up as always.
    //   `returning` is a guess until the sign-in is over: should it produce
    //   ANOTHER account (this one was deleted elsewhere and made again), that
    //   one was never asked, and its bulk push is skipped.
    // - The store is another account's: it is told that the data here is not
    //   added to its own, and the skip is queued as for «Solo iniciar sesión»
    //   (it also drops a retry list that would push the other owner's rows).
    let expectsReturning = false;
    const insteadOfAsking = async (): Promise<boolean> => {
      if (previousOwner === null || previousOwner === returning) {
        expectsReturning = true;
        pendingSkip = getSyncEngine()?.queueSkipNextBulkPush(
          null,
          returning ?? undefined,
        );
        return false;
      }
      await tellNotAdded();
      return true;
    };
    // The store belongs to a DIFFERENT account than the one signing in: the
    // person in front of the phone is not the one whose notes are on it, and
    // the engine is about to bulk-push all of them into the incoming account.
    // Resolves `true` when they decline, `false` when there is nothing to ask
    // or they accept, and `undefined` when the check could not run. Declining
    // marks the device already-migrated so only the remote side is pulled —
    // which the CALLER queues, because it only works if it runs before that
    // account starts the engine, and only once that sign-in is going ahead.
    const declinesPreviousOwnersData = async (): Promise<
      boolean | undefined
    > => {
      const engine = getSyncEngine();
      if (!engine) return undefined;
      try {
        const localData = await engine.exportLocalData();
        const total = localData.reduce((acc, d) => acc + d.count, 0);
        // R9-265 — a collection that could not be read may hold rows: a total
        // of 0 does not say there is nothing to ask about.
        const unread = localData.some(d => d.unread);
        if (total === 0 && !unread) return false;
        if (pushOver) return await insteadOfAsking();
        if (
          await askMigration(
            unread ? null : total,
            previousOwner === UNKNOWN_STORE_OWNER,
          )
        ) {
          migrates();
          return false;
        }
        logger.info(
          'AuthProvider: declined migrating a previous owner’s local data',
          {component: 'AuthProvider', localItems: total},
        );
        return true;
      } catch (exportErr) {
        logger.warn('AuthProvider: owner-change migration check failed', {
          component: 'AuthProvider',
          error:
            exportErr instanceof Error ? exportErr.message : String(exportErr),
        });
        return undefined;
      }
    };

    const current = authMod().currentUser;
    if (current && current.isAnonymous) {
      // R9-166 — ask BEFORE linking. A successful link turns this anonymous
      // uid into the Google account for good, on the server and in Firebase's
      // persisted session. Asked after it, the question left that account
      // behind for as long as it stayed open: if the process died there, the
      // cold start rehydrated the LINKED user, SyncEngineProvider started the
      // engine, and the bulk push uploaded the previous owner's store with no
      // answer at all. Asked first, a question that dies with the process
      // leaves the anonymous user it found — nothing linked, nothing pushed —
      // and the next sign-in asks again. The other two branches already work
      // this way: they ask before the `signInWithCredential` below.
      const declined =
        previousOwner !== null && previousOwner !== current.uid
          ? await declinesPreviousOwnersData()
          : undefined;
      try {
        await authMod.linkWithCredential(current, credential);
        // R9-580 — this uid is an account now. Whether Firebase sends an
        // auth event for a link (and the listener above links it) has not
        // been measured on a device, so it is not counted on. Same terms as
        // there: best-effort, never awaited. The service decides whether
        // RevenueCat may be moved (see linkUpgradedUser).
        linkUpgradedOfferingUser(current.uid).catch(() => {});

        // R9-23 — the link SUCCEEDED, so this Google account has never been
        // used with this app: a previous owner's data goes into it only if
        // the person said so above. The skip is queued only now — armed
        // before a link that then fails, it would outlive this attempt and
        // swallow the bulk push of whichever account starts the engine next.
        // R9-268 — or nobody was asked because another account was expected
        // (`insteadOfAsking`): this one is new, and it is not that one.
        if (declined || expectsReturning) skipBulkPush(String(current.uid));
        pendingAdoption?.settle(String(current.uid));
        await claimLocalStore(current.uid, storeClaims.current);
        // R9-740 — after the claim: see `LAST_ACCOUNT_KEY`.
        await rememberLastAccount(String(current.uid));
        if (keepsLocal) await adoptNoAccountPrep(current.uid);
        await rememberGoogleAccount(googleId, String(current.uid));

        // linkWithCredential doesn't copy the Google profile onto the
        // Firebase user the way a fresh signInWithCredential does, so
        // without this the account UI would show "Guest"/"Invitado"
        // forever instead of the person's real name. Best-effort: a
        // failure here shouldn't fail the sign-in itself.
        const profile = extractGoogleProfile(result);
        if (profile.displayName || profile.photoURL) {
          try {
            await authMod.updateProfile(current, profile);
          } catch (err) {
            logger.warn('Failed to set profile after linking', {
              component: 'AuthProvider',
              action: 'signInWithGoogle',
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        // updateProfile() doesn't reliably re-fire onAuthStateChanged, so
        // update local state directly instead of waiting for a listener
        // event that may never come. Also RETURN the merged user directly
        // (rather than relying on a caller's own `user` from context) —
        // that context value is a stale closure until the next render, so
        // a caller reading it immediately after this resolves (e.g. for a
        // "Welcome, {name}!" toast) would see the pre-sign-in value.
        const mergedUser: AuthUser = {
          uid: current.uid,
          isAnonymous: false,
          displayName: profile.displayName ?? current.displayName ?? null,
          email: current.email ?? null,
          photoURL: profile.photoURL ?? current.photoURL ?? null,
        };
        setUser(prev => (prev ? mergedUser : prev));
        return mergedUser;
      } catch (err: any) {
        if (err?.code !== 'auth/credential-already-in-use') {
          resumeDeletionSkip?.();
          pendingAdoption?.settle(null);
          // R9-268 — the skip `insteadOfAsking` left for this attempt.
          pendingSkip?.settle(null);
          throw err;
        }
        logger.warn('Google credential already linked, signing in directly', {
          component: 'AuthProvider',
          action: 'signInWithGoogle',
        });

        // Sprint 43 — the Google account already has a different Firebase
        // uid, so linkWithCredential refused. We're about to drop the
        // anonymous uid and sign in as that existing user. The local
        // SQLite/AsyncStorage data on this device would normally get
        // bulk-pushed to the new uid on engine.start (S42 behaviour).
        // Ask the user first: if they decline, we mark the bulk-push
        // flag pre-emptively so the engine treats this device as
        // already-migrated and only pulls the existing remote data.
        //
        // R9-166 — unless the previous-owner question above already ran,
        // before the link: it was about the same data going into this same
        // sign-in, so apply that answer instead of asking twice.
        if (declined) skipBulkPush();
        const engine = declined === undefined ? getSyncEngine() : null;
        if (engine) {
          try {
            const localData = await engine.exportLocalData();
            const total = localData.reduce((acc, d) => acc + d.count, 0);
            // R9-265 — as in `declinesPreviousOwnersData`.
            const unread = localData.some(d => d.unread);
            if (pushOver && (total > 0 || unread)) {
              // R9-268 — with the store nobody's, nothing is said. It can
              // be another account's here too: the count before the link
              // failed (`declined` is undefined) and this one did not. The
              // person is told then, and the skip is queued as the question
              // would have: with the answer dropped, that owner's rows went
              // up to this account right after it was told they would not.
              if (await insteadOfAsking()) skipBulkPush();
            } else if (total > 0 || unread) {
              const wantMigrate = await askMigration(unread ? null : total);
              if (!wantMigrate) {
                skipBulkPush();
                logger.info('AuthProvider: user declined migration', {
                  component: 'AuthProvider',
                  localItems: total,
                });
              } else {
                migrates();
                logger.info('AuthProvider: user accepted migration', {
                  component: 'AuthProvider',
                  localItems: total,
                });
              }
            }
          } catch (exportErr) {
            // Non-fatal: fall through to the default bulk-push behaviour
            // (which still does the right thing via LWW).
            logger.warn('AuthProvider: migration check failed', {
              component: 'AuthProvider',
              error:
                exportErr instanceof Error
                  ? exportErr.message
                  : String(exportErr),
            });
          }
        }
      }
    } else if (previousOwner !== null) {
      // R9-125 — no anonymous user to link. The incoming uid is unknown until
      // `signInWithCredential` resolves, and that sign-in is what fires
      // onAuthStateChanged and starts the engine's bulk push, so ask NOW —
      // the collision branch above has the same blind spot and does the
      // same. A returning owner was asked there too; since R9-268 it is not,
      // when its Google account is known here and its first push is over (a
      // Google account never seen here still is: harmless, the data is
      // theirs). An unclaimed store is still the signer's own: no question.
      if (await declinesPreviousOwnersData()) {
        skipBulkPush();
      }
    }

    try {
      await authMod().signInWithCredential(credential);
    } catch (err) {
      // R9-127 — the answer was for this attempt. Left armed, the next
      // `start()` took it, and a «Migrar» in the retry was overruled for good.
      pendingSkip?.settle(null);
      resumeDeletionSkip?.();
      pendingAdoption?.settle(null);
      throw err;
    }
    const signedIn = authMod().currentUser;
    if (signedIn?.uid && expectsReturning) {
      // R9-268 — the account expected came, and the skip left for any other
      // goes; another one keeps it (it was never asked), and the Mesa «sin
      // cuenta» stays where it is, as with a sign-in that declined.
      if (String(signedIn.uid) === returning) pendingSkip?.settle(null);
      else keepsLocal = false;
    }
    if (signedIn?.uid) pendingSkip?.settle(String(signedIn.uid));
    if (signedIn?.uid) pendingAdoption?.settle(String(signedIn.uid));
    // R9-130 — the ONLY place an existing account (the collision branch) or a
    // sign-in with no anonymous user claims the store. Without it the marker
    // stays `null`, which every guard above reads as "first sign-in, don't
    // ask", and the next account to sign in inherits this one's data.
    if (signedIn?.uid) {
      await claimLocalStore(signedIn.uid, storeClaims.current);
      // R9-740 — after the claim: see `LAST_ACCOUNT_KEY`.
      await rememberLastAccount(String(signedIn.uid));
    }
    if (signedIn?.uid && keepsLocal) await adoptNoAccountPrep(signedIn.uid);
    if (signedIn?.uid) {
      await rememberGoogleAccount(googleId, String(signedIn.uid));
    }
    // Same reasoning as the linked-anonymous-account return above: return
    // the fresh user directly instead of making the caller read `user`
    // from context, which won't reflect this sign-in until the
    // onAuthStateChanged listener fires and this provider re-renders.
    return mapFirebaseUser(authMod().currentUser);
  }, [askMigration, tellNotAdded]);

  const signOut = useCallback(async () => {
    const authMod = getAuth();
    const gs = getGoogleSignin();

    // Detach every Firestore onSnapshot listener BEFORE invalidating the
    // Auth token below. SyncEngineContext also stops the engine reactively
    // (watching `user` go null), but that round-trips through
    // onAuthStateChanged + a React re-render — by then the token is
    // already gone, so a listener still attached in that window gets a
    // permission-denied error from Firestore and logs it as a real error
    // (a startling red LogBox toast right as the user signs out, for
    // something that isn't actually a bug). Stopping synchronously here
    // closes that race instead of relying on the reactive teardown.
    // Mirrors deleteAccount's engine.stop()-before-anything-auth-related
    // ordering below.
    getSyncEngine()?.stop();
    // R9-270 — the account leaving owns the store, and what is edited signed
    // out from now on waits for it (R9-38): its claim is written once more
    // here, so one that failed in this process does not leave the previous
    // account on disk for the next one.
    const leaving = authMod?.().currentUser;
    if (leaving && !leaving.isAnonymous) {
      await claimLocalStore(leaving.uid, storeClaims.current);
    }

    if (gs) {
      try {
        await gs.signOut();
      } catch {
        // user might not have a Google session
      }
    }
    if (authMod) {
      triggeredAnonymousRef.current = false;
      await authMod().signOut();
    }
    // R9-582 — the account that left is no longer the one a pending
    // RevenueCat link is retried for. Only once the sign-out went through:
    // an auth event alone can go through `null` for an account still signed
    // in. Never throws.
    await forgetOfferingSession();
    // Shared-device guard — see the file header comment. Tied to this
    // explicit action, not to the reactive `user` state in
    // SyncEngineContext, which can tick through null/anonymous transiently
    // during ordinary Auth rehydration for an account that's still signed
    // in (that raced with a real seed and broke the restore banner).
    void clearMemoryStatsFloor();
  }, []);

  /**
   * Full account deletion (Play Store account-deletion policy). Sequence
   * matters: cloud data must be fully gone BEFORE the Firebase Auth user
   * is deleted — deleting the Auth user first would orphan the Firestore
   * subcollections under the old uid with no way to reach them again
   * (a fresh sign-in gets a brand-new uid).
   *
   *  1. Stop the sync engine first — while it's running, its onSnapshot
   *     listeners echo every remote delete back into local SQLite
   *     (applyRemoteDelete), which would silently wipe on-device data
   *     too. Account deletion is scoped to the cloud copy only, same as
   *     sign-out ("Local data survives sign-out" above) — stopping the
   *     engine keeps that deterministic instead of racing the listeners.
   *  2. Once steps 3 and 4 went through, queue a bulk-push skip for the next
   *     account to start (R9-127). SyncEngineContext only calls
   *     engine.start() for a non-anonymous user, so the fresh anonymous
   *     session created below does NOT push anything on its own. The skip
   *     guards a sign-in in this same app session (no restart) that does
   *     not ask: the store is claimed for `(deleted)` below, so a sign-in
   *     asks first (R9-23; with that marker unreadable, or its claim not
   *     recorded in this process, too: R9-158), but one whose check could
   *     not run (the local data could not be counted) would upload the exact
   *     data just deleted. An answer overrules it: «Migrar» suspends it,
   *     declining queues its own. (R9-268 — an account that already made its
   *     first push here is told instead of asked, and its skip is queued as
   *     if it had declined.)
   *     Not before step 3: a wipe that fails restarts the engine for this
   *     account, and that start took the skip and wrote 'skip' over it.
   *  3. Delete every users/{uid}/* doc (see deleteAllCloudData — verified
   *     against the live Firestore rules, a permissive wildcard, so this
   *     is safe to do client-side for every collection incl. `conflicts`).
   *  4. Delete the Firebase Auth user itself, re-authenticating with a
   *     fresh Google credential if the session isn't "recent" enough.
   *  5. Best-effort revoke the on-device Google session so no stale token
   *     lingers, then let the existing null-user handler take over.
   */
  const deleteAccount = useCallback(async () => {
    const authMod = getAuth();
    const gs = getGoogleSignin();
    if (!authMod) {
      throw new Error('Auth native modules not available');
    }
    const current = authMod().currentUser;
    if (!current) {
      throw new Error('No signed-in user to delete');
    }
    const uid = String(current.uid);
    const engine = getSyncEngine();

    engine?.stop();

    // R9-619 — sync resumes for this account only while it is still the one
    // signed in. «Cerrar sesión» stays usable during the deletion: once
    // another account signed in, starting this one stopped that account's
    // engine and sent its edits to this account's queue (`users/<uid>/...`).
    // Signed out or replaced, the engine is left to SyncEngineProvider.
    const restoreSync = () => {
      if (authMod().currentUser?.uid !== uid) return;
      void engine?.start(uid);
    };

    try {
      await deleteAllCloudData(uid);
    } catch (err) {
      // Cloud wipe failed — resume normal sync for the still-valid
      // account instead of leaving it stuck with sync off, then
      // propagate so the caller can surface a retry to the user.
      restoreSync();
      throw err;
    }

    // R9-26 — re-armed BEFORE the deletion, as `signOut` does: its `null`
    // event arrives while the rest of this function still runs. Re-armed at
    // the end, that event found the ref set by an earlier `null` of this
    // process (a first launch, a sign-out) and started no anonymous sign-in:
    // no user at all until the next cold start. A deletion that fails leaves
    // it re-armed, which is what an account in session has after a cold start.
    triggeredAnonymousRef.current = false;
    try {
      await authMod.deleteUser(current);
    } catch (err: any) {
      // Cloud data is already gone at this point — the account still
      // exists (Auth delete failed/was cancelled), so resume normal sync
      // for it rather than leaving the engine silently stopped until the
      // next cold start.
      if (err?.code !== 'auth/requires-recent-login') {
        restoreSync();
        throw err;
      }
      try {
        if (!gs) throw err;
        await gs.hasPlayServices({showPlayServicesUpdateDialog: true});
        const result = await gs.signIn();
        const idToken = extractIdToken(result);
        if (!idToken) throw err;
        const credential = authMod.GoogleAuthProvider.credential(idToken);
        await authMod.reauthenticateWithCredential(current, credential);
        await authMod.deleteUser(current);
      } catch (reauthErr) {
        restoreSync();
        throw reauthErr;
      }
    }

    // R9-127 — the cloud copy and the account are gone: the next account to
    // start does not get the rows still here unless its sign-in asks and the
    // person says «Migrar». Right after the deletion, before any await, so
    // nothing that follows can leave the next account without it.
    engine?.queueSkipAfterAccountDeletion();
    // R9-582 — the deleted account's pending RevenueCat link is forgotten:
    // nobody signs in as that uid again. Never throws.
    await forgetOfferingSession();
    // R9-38 — the account the local store belonged to is gone: what is edited
    // from now on waits for no account (this one never comes back to take
    // it). The marker keeps a value that is no account's, so the next sign-in
    // still asks before taking the store, as with the deleted uid there.
    engine?.forgetStoreOwner();
    // S197 (carril SM) — its sync state on this phone goes with it (the keys
    // under its uid, its entries in the queue). After `forgetStoreOwner`: no
    // edit from now on is queued for it. Never throws.
    await engine?.forgetAccount(uid);
    // R9-59 — its Mesa was never in the cloud: it goes back to the Mesa
    // «sin cuenta» instead of staying under a uid nobody signs in as again.
    // R9-274 — before the claim below: it notes the give-back on disk first,
    // and the next start finishes it if this process ends. A process that
    // ends before the claim leaves the store owned by the deleted uid, which
    // gets nothing (nobody signs in as it) and is still asked about.
    await releasePrepAccount(uid);
    await claimLocalStore(DELETED_STORE_OWNER, storeClaims.current);
    // R9-740 — its uid is no longer the last one in: `(deleted)` is (see
    // `LAST_ACCOUNT_KEY`). Never throws.
    await rememberLastAccount(DELETED_STORE_OWNER);
    // R9-268 — its Google account is no longer known here as this uid: signed
    // in again it is a new account, and it is asked like one.
    await forgetGoogleAccount(uid);

    if (gs) {
      try {
        await gs.revokeAccess();
      } catch {
        // best-effort — device may already lack a Google session.
      }
      try {
        await gs.signOut();
      } catch {
        // best-effort
      }
    }

    // Shared-device guard — see signOut above. The deleted account's own
    // restore floor (if any) must not leak into whoever signs in next.
    void clearMemoryStatsFloor();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({user, isLoading, signInWithGoogle, signOut, deleteAccount}),
    [user, isLoading, signInWithGoogle, signOut, deleteAccount],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}

      {/* Themed data-migration prompt (UX audit, replaces native Alert.alert) */}
      <ConfirmDialog
        visible={!!migrationPrompt}
        title={t.conflicts.migrationTitle}
        message={
          !migrationPrompt
            ? ''
            : migrationPrompt.unknownOwner
              ? t.conflicts.migrationBodyUnknownOwner
              : migrationPrompt.count === null
                ? t.conflicts.migrationBodyUnread
                : t.conflicts.migrationBody.replace(
                    '{{count}}',
                    String(migrationPrompt.count),
                  )
        }
        confirmLabel={t.conflicts.migrationYes}
        cancelLabel={t.conflicts.migrationNo}
        onConfirm={() => resolveMigrationPrompt(true)}
        onCancel={() => resolveMigrationPrompt(false)}
        icon="cloud-upload-outline"
      />
      {/* R9-268 — said instead of asking; no `cancelLabel`: one button. */}
      <ConfirmDialog
        visible={notAddedNotice}
        title={t.conflicts.migrationNotAddedTitle}
        message={t.conflicts.migrationNotAddedBody}
        confirmLabel={t.ok}
        onConfirm={resolveNotAddedNotice}
        onCancel={resolveNotAddedNotice}
        icon="information-circle-outline"
      />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
