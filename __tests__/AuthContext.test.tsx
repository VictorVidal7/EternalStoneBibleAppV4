/**
 * Sprint 41 - AuthContext unit tests.
 *
 * Mocks @react-native-firebase/auth and @react-native-google-signin so
 * the lazy `require()` inside AuthContext resolves to controllable
 * fakes. Each test asserts a specific invariant:
 *
 *  - mapFirebaseUser collapses Firebase user shapes into our AuthUser.
 *  - extractIdToken tolerates the three GoogleSignin response shapes.
 *  - The provider hydrates with isLoading=true then flips to false.
 *  - On first null user, signInAnonymously is called exactly once.
 *  - signInWithGoogle on an anonymous user calls linkWithCredential
 *    (the uid-preserving path that S42 sync depends on).
 *  - signInWithGoogle on no current user calls signInWithCredential.
 *  - signOut tears down both Google and Firebase Auth sessions.
 *  - useAuth throws outside the provider.
 */

import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, render, waitFor, fireEvent} from '@testing-library/react-native';

// Sprint 43 — mock the sync module so the migration block in
// AuthContext can interrogate a stub engine. We replace getSyncEngine
// only for tests that opt in by setting mockEngineStub; the default
// is null so the existing tests behave exactly as before.
const mockExportLocalData = jest.fn().mockResolvedValue([]);
const mockQueueSkipNextBulkPush = jest.fn();
// Sign-out race-fix test — records the ORDER stop()/signOut() actually
// fire in, not just whether they fired, since the bug this guards
// against is specifically about ordering (see AuthContext.signOut).
const callOrder: string[] = [];
const mockEngineStop = jest.fn(() => {
  callOrder.push('engine.stop');
});
let mockEngineStub: {
  exportLocalData: jest.Mock;
  queueSkipNextBulkPush: jest.Mock;
  queueSkipAfterAccountDeletion: jest.Mock;
  suspendSkipAfterAccountDeletion: jest.Mock;
  adoptHeldWrites?: jest.Mock;
  stop?: jest.Mock;
  forgetStoreOwner?: jest.Mock;
  forgetAccount?: jest.Mock;
} | null = null;
const mockDeleteAllCloudData = jest.fn().mockResolvedValue(undefined);
jest.mock('@lib/sync', () => ({
  __esModule: true,
  getSyncEngine: () => mockEngineStub,
  deleteAllCloudData: (uid: string) => mockDeleteAllCloudData(uid),
}));

// --- Mocks must be set up BEFORE importing AuthContext (which lazily
// resolves them via require). The factory returns plain jest.fn()s so
// each test can assert call counts/arguments.

type Listener = (user: unknown) => void;
const mockListeners: Listener[] = [];
const mockOnAuthStateChanged = jest.fn((cb: Listener) => {
  mockListeners.push(cb);
  return () => {
    const idx = mockListeners.indexOf(cb);
    if (idx >= 0) mockListeners.splice(idx, 1);
  };
});
const mockSignInAnonymously = jest
  .fn()
  .mockResolvedValue({user: {uid: 'anon-uid'}});
const mockSignInWithCredential = jest
  .fn()
  .mockResolvedValue({user: {uid: 'google-uid'}});
const mockSignOut = jest.fn(async () => {
  callOrder.push('firebaseAuth.signOut');
});
const mockLinkWithCredential = jest
  .fn()
  .mockResolvedValue({user: {uid: 'anon-uid'}});

type MockCurrentUser = {
  uid: string;
  isAnonymous: boolean;
  linkWithCredential?: jest.Mock;
} | null;
let mockCurrentUser: MockCurrentUser = null;

// Modular API (v26) — auth() is no longer a callable namespaced instance;
// getAuth() returns the instance and every verb (onAuthStateChanged,
// signInAnonymously, signInWithCredential, signOut, linkWithCredential,
// updateProfile, deleteUser, reauthenticateWithCredential) is a free
// function taking the instance/user as its first argument. Kept as one
// `mockAuthFn` object (rather than separate named exports) so the rest
// of this file's `mockAuthFn.GoogleAuthProvider...` references stay
// valid — jest.mock below spreads it into the module's named exports.
const mockUpdateProfile = jest.fn().mockResolvedValue(undefined);
const mockDeleteUser = jest.fn().mockResolvedValue(undefined);
const mockReauthenticateWithCredential = jest
  .fn()
  .mockResolvedValue({user: {uid: 'reauthed-uid'}});

const mockAuthFn: any = {
  getAuth: jest.fn(() => ({
    get currentUser() {
      return mockCurrentUser;
    },
  })),
  onAuthStateChanged: (_auth: unknown, cb: Listener) =>
    mockOnAuthStateChanged(cb),
  signInAnonymously: () => mockSignInAnonymously(),
  signInWithCredential: (_auth: unknown, credential: unknown) =>
    mockSignInWithCredential(credential),
  signOut: () => mockSignOut(),
  linkWithCredential: (_user: MockCurrentUser, credential: unknown) =>
    mockLinkWithCredential(credential),
  updateProfile: mockUpdateProfile,
  deleteUser: mockDeleteUser,
  reauthenticateWithCredential: mockReauthenticateWithCredential,
  GoogleAuthProvider: {
    credential: jest.fn((idToken: string) => ({
      providerId: 'google.com',
      idToken,
    })),
  },
};

jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  ...mockAuthFn,
}));

const mockGoogleSignin = {
  configure: jest.fn(),
  hasPlayServices: jest.fn().mockResolvedValue(true),
  signIn: jest.fn().mockResolvedValue({idToken: 'fake-id-token'}),
  signOut: jest.fn().mockResolvedValue(undefined),
  revokeAccess: jest.fn().mockResolvedValue(undefined),
};
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: mockGoogleSignin,
}));

import {logger} from '../src/lib/utils/logger';
import {
  AuthProvider,
  useAuth,
  mapFirebaseUser,
  extractIdToken,
  type AuthUser,
} from '../src/context/AuthContext';
import {
  __resetPrepAccountForTests,
  prepKey,
} from '../src/features/study/prepAccount';
import Purchases from 'react-native-purchases';
import * as SecureStore from 'expo-secure-store';
import {
  ENTITLEMENT_ID,
  getLastKnownEntitlement,
  initialize as initializeOffering,
  restore as restoreOffering,
  __resetForTests as resetOffering,
  __setApiKeyForTests as setOfferingApiKey,
} from '../src/lib/offering/offeringService';
import {
  ENTITLEMENT_CACHE_KEY,
  getCachedEntitlement,
} from '../src/lib/offering/entitlementCache';
import {
  getPendingLinkUid,
  setPendingLinkUid,
} from '../src/lib/offering/pendingLink';

// Spy on the real logger — the lazy Crashlytics require returns null
// in jest (no native binding), so logger calls are effectively no-ops
// at the boundary; the spy lets us assert call sites without
// double-mocking the module path that babel-resolver rewrites.
const mockSetUserId = jest
  .spyOn(logger, 'setUserId')
  .mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});

function flushListenerWith(user: unknown) {
  act(() => {
    mockListeners.forEach(l => l(user));
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  // R9-59 — the Mesa account is module state: each test mounts its own.
  __resetPrepAccountForTests();
  mockListeners.length = 0;
  mockCurrentUser = null;
  mockOnAuthStateChanged.mockClear();
  mockSignInAnonymously.mockClear();
  mockSignInWithCredential.mockClear();
  mockSignOut.mockClear();
  mockLinkWithCredential.mockClear();
  mockGoogleSignin.configure.mockClear();
  mockGoogleSignin.hasPlayServices.mockClear();
  mockGoogleSignin.signIn.mockClear();
  mockGoogleSignin.signOut.mockClear();
  mockSetUserId.mockClear();
  mockAuthFn.GoogleAuthProvider.credential.mockClear();
  mockExportLocalData.mockClear();
  mockQueueSkipNextBulkPush.mockClear();
  mockEngineStop.mockClear();
  callOrder.length = 0;
  mockEngineStub = null;
});

describe('mapFirebaseUser', () => {
  it('returns null for null/undefined input', () => {
    expect(mapFirebaseUser(null)).toBeNull();
    expect(mapFirebaseUser(undefined)).toBeNull();
  });

  it('collapses an anonymous Firebase user', () => {
    const result = mapFirebaseUser({
      uid: 'abc123',
      isAnonymous: true,
      displayName: null,
      email: null,
      photoURL: null,
    });
    expect(result).toEqual({
      uid: 'abc123',
      isAnonymous: true,
      displayName: null,
      email: null,
      photoURL: null,
    });
  });

  it('collapses a fully-populated Google-signed user', () => {
    const result = mapFirebaseUser({
      uid: 'g-uid',
      isAnonymous: false,
      displayName: 'Jane Doe',
      email: 'jane@example.com',
      photoURL: 'https://example.com/pic.png',
    });
    expect(result?.uid).toBe('g-uid');
    expect(result?.isAnonymous).toBe(false);
    expect(result?.displayName).toBe('Jane Doe');
    expect(result?.email).toBe('jane@example.com');
    expect(result?.photoURL).toBe('https://example.com/pic.png');
  });

  it('coerces uid to string and missing fields to null', () => {
    const result = mapFirebaseUser({uid: 123});
    expect(result?.uid).toBe('123');
    expect(result?.displayName).toBeNull();
    expect(result?.email).toBeNull();
    expect(result?.photoURL).toBeNull();
    expect(result?.isAnonymous).toBe(false);
  });
});

describe('extractIdToken', () => {
  it('returns null for empty input', () => {
    expect(extractIdToken(null)).toBeNull();
    expect(extractIdToken(undefined)).toBeNull();
    expect(extractIdToken({})).toBeNull();
  });

  it('finds idToken at the root (legacy GoogleSignin shape)', () => {
    expect(extractIdToken({idToken: 'tok-a'})).toBe('tok-a');
  });

  it('finds idToken under .data (v15+ shape)', () => {
    expect(extractIdToken({data: {idToken: 'tok-b'}})).toBe('tok-b');
  });

  it('finds idToken under .user', () => {
    expect(extractIdToken({user: {idToken: 'tok-c'}})).toBe('tok-c');
  });

  it('ignores non-string idToken values', () => {
    expect(extractIdToken({idToken: 42})).toBeNull();
    expect(extractIdToken({data: {idToken: null}})).toBeNull();
  });
});

type AuthApi = ReturnType<typeof useAuth>;

function Probe({onReady}: {onReady: (api: AuthApi) => void}) {
  const api = useAuth();
  React.useEffect(() => {
    onReady(api);
  }, [api, onReady]);
  return <Text testID="probe">{api.user ? api.user.uid : 'no-user'}</Text>;
}

/**
 * Capture the latest `useAuth()` value via a ref-shaped object so TS
 * narrowing does not collapse it back to `null` between assignments
 * inside the React callback closure.
 */
function captureAuthApi() {
  const ref: {current: AuthApi | null} = {current: null};
  const onReady = (api: AuthApi) => {
    ref.current = api;
  };
  return {ref, onReady};
}

describe('AuthProvider', () => {
  it('starts in isLoading=true and flips to false on first auth event', async () => {
    const {ref, onReady} = captureAuthApi();

    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    // Listener registered exactly once on mount.
    expect(mockOnAuthStateChanged).toHaveBeenCalledTimes(1);
    expect(ref.current?.isLoading).toBe(true);

    // Simulate the first null-user event.
    flushListenerWith(null);

    await waitFor(() => expect(ref.current?.isLoading).toBe(false));
    // No user yet (anonymous sign-in fires async).
    expect(ref.current?.user).toBeNull();
  });

  it('calls signInAnonymously exactly once when the first user is null', () => {
    render(
      <AuthProvider>
        <Probe onReady={() => {}} />
      </AuthProvider>,
    );

    flushListenerWith(null);
    expect(mockSignInAnonymously).toHaveBeenCalledTimes(1);

    // A second null event (should not retrigger because we already
    // armed the ref).
    flushListenerWith(null);
    expect(mockSignInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('exposes the anonymous user once the listener reports one', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    flushListenerWith({uid: 'anon-1', isAnonymous: true});

    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-1'));
    expect(ref.current?.user?.isAnonymous).toBe(true);
    expect(mockSetUserId).toHaveBeenCalledWith('anon-1');
  });

  it('uses linkWithCredential when signing in over an anonymous user (preserves uid)', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    // Establish an anonymous current user so the link path triggers.
    mockCurrentUser = {
      uid: 'anon-keep',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-keep'));

    await act(async () => {
      await ref.current!.signInWithGoogle();
    });

    expect(mockGoogleSignin.signIn).toHaveBeenCalledTimes(1);
    expect(mockAuthFn.GoogleAuthProvider.credential).toHaveBeenCalledWith(
      'fake-id-token',
    );
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
    // The direct signInWithCredential path must NOT fire when linking
    // succeeded — that is the whole point of preserving the uid.
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('falls back to signInWithCredential when no current user exists', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    mockCurrentUser = null;
    flushListenerWith(null);
    // (signInAnonymously fires but we ignore it for this scenario.)

    await act(async () => {
      await ref.current!.signInWithGoogle();
    });

    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    expect(mockLinkWithCredential).not.toHaveBeenCalled();
  });

  it('falls back to signInWithCredential when linkWithCredential reports the credential already in use', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    const collidingErr = Object.assign(new Error('already in use'), {
      code: 'auth/credential-already-in-use',
    });
    mockLinkWithCredential.mockRejectedValueOnce(collidingErr);
    mockCurrentUser = {
      uid: 'anon-collide',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-collide'));

    await act(async () => {
      await ref.current!.signInWithGoogle();
    });

    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
  });

  it('Sprint 43 — credential-already-in-use + user declines migration → queueSkipNextBulkPush', async () => {
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
    };
    mockExportLocalData.mockResolvedValueOnce([
      {collection: 'favorites', count: 3},
      {collection: 'notes', count: 1},
    ]);

    // UX audit (2026-07-01) replaced the native Alert.alert with a themed,
    // state-driven ConfirmDialog — simulate the user tapping "Solo iniciar
    // sesión" (cancel) on it instead of spying on Alert.
    const {getByText} = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    const collidingErr = Object.assign(new Error('already in use'), {
      code: 'auth/credential-already-in-use',
    });
    mockLinkWithCredential.mockRejectedValueOnce(collidingErr);
    mockCurrentUser = {
      uid: 'anon-decline',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-decline'));

    let signInPromise!: Promise<AuthUser | null>;
    act(() => {
      signInPromise = ref.current!.signInWithGoogle();
    });
    const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
    await act(async () => {
      fireEvent.press(cancelBtn);
      await signInPromise;
    });

    expect(mockExportLocalData).toHaveBeenCalledTimes(1);
    expect(mockQueueSkipNextBulkPush).toHaveBeenCalledTimes(1);
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);

    mockEngineStub = null;
  });

  it('R9-23 — a NEW Google account inheriting another owner’s local store is prompted', async () => {
    // Ana signed out (local data survives by design), an anonymous session
    // started on top of her store, and Beto signs in with a Google account
    // that has never touched this app — so linkWithCredential SUCCEEDS and
    // the pre-fix success branch asked nothing before bulk-pushing her notes
    // into his account.
    await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
    };
    mockExportLocalData.mockResolvedValueOnce([
      {collection: 'notes', count: 12},
    ]);

    const {getByText} = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {
      uid: 'anon-beto',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-beto'));

    let signInPromise!: Promise<AuthUser | null>;
    act(() => {
      signInPromise = ref.current!.signInWithGoogle();
    });
    const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
    await act(async () => {
      fireEvent.press(cancelBtn);
      await signInPromise;
    });

    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
    expect(mockExportLocalData).toHaveBeenCalledTimes(1);
    expect(mockQueueSkipNextBulkPush).toHaveBeenCalledTimes(1);
    // R9-166 — asked BEFORE the link, which is what makes the account for
    // good (a question left open after it dies with the process and leaves a
    // linked user behind); the skip is queued only once the link succeeded.
    // AuthContextLinkPromptColdStart.test.tsx drives the same order through
    // the real engine.
    expect(mockExportLocalData.mock.invocationCallOrder[0]).toBeLessThan(
      mockLinkWithCredential.mock.invocationCallOrder[0],
    );
    expect(mockLinkWithCredential.mock.invocationCallOrder[0]).toBeLessThan(
      mockQueueSkipNextBulkPush.mock.invocationCallOrder[0],
    );
    // The store now belongs to whoever just claimed it.
    expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
      'anon-beto',
    );

    mockEngineStub = null;
  });

  it('R9-23 — a first-ever sign-in is NOT interrogated (no previous owner)', async () => {
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
    };
    mockExportLocalData.mockResolvedValueOnce([
      {collection: 'notes', count: 12},
    ]);

    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {
      uid: 'anon-fresh',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-fresh'));

    await act(async () => {
      await ref.current!.signInWithGoogle();
    });

    // This is the ordinary upgrade path — the data IS theirs. No prompt, no
    // export probe, and the bulk push proceeds.
    expect(mockExportLocalData).not.toHaveBeenCalled();
    expect(mockQueueSkipNextBulkPush).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
      'anon-fresh',
    );

    mockEngineStub = null;
  });

  it('R9-23 — the same owner signing in again is NOT interrogated', async () => {
    await AsyncStorage.setItem('@local_store_owner_uid', 'anon-same');
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
    };

    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {
      uid: 'anon-same',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-same'));

    await act(async () => {
      await ref.current!.signInWithGoogle();
    });

    expect(mockExportLocalData).not.toHaveBeenCalled();
    expect(mockQueueSkipNextBulkPush).not.toHaveBeenCalled();

    mockEngineStub = null;
  });

  it('R9-270 — el almacen se reclama tambien con la sesion restaurada, y otra vez al cerrarla', async () => {
    const setItemMock = AsyncStorage.setItem as unknown as jest.Mock;
    const realSet = setItemMock.getMockImplementation()!;
    let falla = false;
    setItemMock.mockImplementation((k: string, v: string) =>
      falla && k === '@local_store_owner_uid'
        ? Promise.reject(new Error('disco'))
        : realSet(k, v),
    );
    const marcador = () => AsyncStorage.getItem('@local_store_owner_uid');
    const vueltas = () =>
      act(async () => {
        for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
      });
    const montar = async () => {
      mockListeners.length = 0;
      const api = captureAuthApi();
      const r = render(
        <AuthProvider>
          <Probe onReady={api.onReady} />
        </AuthProvider>,
      );
      mockCurrentUser = {uid: 'beto-uid', isAnonymous: false};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(api.ref.current?.user?.uid).toBe('beto-uid'));
      await vueltas();
      return {api, r};
    };
    try {
      // 1. Arranque en frio con la sesion de Beto restaurada y el marcador en
      //    Ana (el claim de Beto fallo, o el proceso murio antes).
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const uno = await montar();
      const restaurada = await marcador();
      uno.r.unmount();

      // 2. Con sesion, el claim falla; despues Beto cierra sesion.
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      falla = true;
      const dos = await montar();
      const conSesion = await marcador(); // CONTROL: fallo
      falla = false;
      await act(async () => {
        await dos.api.ref.current!.signOut();
      });
      const alCerrar = await marcador();
      dos.r.unmount();

      // Sin R9-270, el marcador seguia en Ana: lo editado sin sesion en el
      // proceso siguiente esperaba a Ana y subia a su nube.
      expect({restaurada, conSesion, alCerrar}).toEqual({
        restaurada: 'beto-uid',
        conSesion: 'ana-uid',
        alCerrar: 'beto-uid',
      });
    } finally {
      setItemMock.mockImplementation(realSet);
    }
  });

  describe('R9-125 / R9-130 — the previous owner is checked on EVERY branch', () => {
    // `signInWithCredential` must leave a real current user behind (the
    // default mock doesn't), since the direct path claims the store for
    // whatever `currentUser` is once it resolves.
    function nextSignInLandsAs(uid: string) {
      mockSignInWithCredential.mockImplementationOnce(async () => {
        mockCurrentUser = {uid, isAnonymous: false};
        return {user: mockCurrentUser};
      });
    }

    // A fresh stub per test: the shared `mockExportLocalData` carries
    // `mockResolvedValueOnce` values that earlier tests never consume, and
    // `mockClear()` does not drop them.
    function freshEngine(localNotes: {count: number}) {
      const engine = {
        exportLocalData: jest.fn(async () =>
          localNotes.count > 0
            ? [{collection: 'notes', count: localNotes.count}]
            : [],
        ),
        queueSkipNextBulkPush: jest.fn(),
        queueSkipAfterAccountDeletion: jest.fn(),
        suspendSkipAfterAccountDeletion: jest.fn(),
        adoptHeldWrites: jest.fn(),
        stop: jest.fn(),
      };
      mockEngineStub = engine;
      return engine;
    }

    const collision = () =>
      Object.assign(new Error('already in use'), {
        code: 'auth/credential-already-in-use',
      });

    afterEach(() => {
      mockEngineStub = null;
    });

    it('R9-265: con una coleccion que no se pudo leer, un total de 0 no basta para no preguntar', async () => {
      const engine = freshEngine({count: 0});
      (engine.exportLocalData as jest.Mock).mockImplementation(async () => [
        {collection: 'notes', count: 0, unread: true},
      ]);
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const {ref, onReady} = captureAuthApi();
      const {getByText, queryByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockCurrentUser = {uid: 'anon-beto', isAnonymous: true};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-beto'));

      // Beto enlaza una cuenta nueva sobre el almacen de Ana, y las notas no
      // se pudieron leer. Sin R9-265 no habia pregunta: el enlace seguia, y el
      // bulk push subia las notas de Ana a la cuenta de Beto en cuanto se
      // pudieran leer (el reintento de R9-257).
      let signInPromise!: Promise<AuthUser | null>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
      const sinNumero = queryByText(/No pudimos contar los cambios locales/);
      await act(async () => {
        fireEvent.press(cancelBtn);
        await signInPromise;
      });
      expect({
        sinNumero: sinNumero !== null,
        exportados: engine.exportLocalData.mock.calls.length, // CONTROL
        enlazado: mockLinkWithCredential.mock.calls.length,
        saltar: engine.queueSkipNextBulkPush.mock.calls.length,
      }).toEqual({sinNumero: true, exportados: 1, enlazado: 1, saltar: 1});
    });

    it('R9-265: lo mismo en la rama de colision (la pregunta del Sprint 43)', async () => {
      const engine = freshEngine({count: 0});
      (engine.exportLocalData as jest.Mock).mockImplementation(async () => [
        {collection: 'notes', count: 0, unread: true},
      ]);
      const {ref, onReady} = captureAuthApi();
      const {getByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockCurrentUser = {uid: 'anon-ana', isAnonymous: true};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-ana'));
      mockLinkWithCredential.mockRejectedValueOnce(collision());
      nextSignInLandsAs('ana-uid');
      let signInPromise!: Promise<AuthUser | null>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
      await act(async () => {
        fireEvent.press(cancelBtn);
        await signInPromise;
      });
      expect({
        enlazado: mockLinkWithCredential.mock.calls.length, // CONTROL: colision
        exportados: engine.exportLocalData.mock.calls.length,
        saltar: engine.queueSkipNextBulkPush.mock.calls.length,
      }).toEqual({enlazado: 1, exportados: 1, saltar: 1});
    });

    it('walks the three branches — collision, no anonymous user, link success — and each one hands the store to the next guard', async () => {
      const localNotes = {count: 0};
      const engine = freshEngine(localNotes);
      const {ref, onReady} = captureAuthApi();
      const {getByText, queryByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );

      // 1. COLLISION. Ana's Google account already exists (new phone), so the
      //    link is refused and she signs in directly. The store is empty, so
      //    there is nothing to ask about — but the store is now HERS, and
      //    that claim is the only thing that lets step 2 recognise her data
      //    as someone else's (R9-130).
      mockCurrentUser = {uid: 'anon-ana', isAnonymous: true};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-ana'));
      mockLinkWithCredential.mockRejectedValueOnce(collision());
      nextSignInLandsAs('ana-uid');
      await act(async () => {
        await ref.current!.signInWithGoogle();
      });
      flushListenerWith(mockCurrentUser);
      expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
      expect(engine.exportLocalData).toHaveBeenCalledTimes(1); // Sprint 43's check
      expect(queryByText('Solo iniciar sesión')).toBeNull();
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'ana-uid',
      );

      // Ana writes 12 private notes, then signs out. The anonymous sign-in
      // that follows FAILS (no network), so there is no anonymous user.
      localNotes.count = 12;
      await act(async () => {
        await ref.current!.signOut();
      });
      mockCurrentUser = null;
      mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        mockListeners.forEach(l => l(null));
      });
      expect(mockSignInAnonymously).toHaveBeenCalledTimes(1);
      expect(ref.current?.user).toBeNull();

      // 2. NO ANONYMOUS USER. Beto signs in with a Google account that has
      //    never used the app. Nothing to link, so the pre-fix code went
      //    straight to signInWithCredential and bulk-pushed Ana's notes into
      //    Beto's cloud without a word (R9-125).
      nextSignInLandsAs('beto-uid');
      let signInPromise!: Promise<AuthUser | null>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
      await act(async () => {
        fireEvent.press(cancelBtn);
        await signInPromise;
      });
      flushListenerWith(mockCurrentUser);
      expect(mockLinkWithCredential).toHaveBeenCalledTimes(1); // still step 1's
      expect(engine.exportLocalData).toHaveBeenCalledTimes(2);
      expect(engine.queueSkipNextBulkPush).toHaveBeenCalledTimes(1);
      // The skip has to be queued BEFORE the sign-in: that sign-in is what
      // fires onAuthStateChanged, and SyncEngineContext starts the engine
      // (and its bulk push) on it. A skip queued after it is too late.
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(2);
      expect(
        engine.queueSkipNextBulkPush.mock.invocationCallOrder[0],
      ).toBeLessThan(mockSignInWithCredential.mock.invocationCallOrder[1]);
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'beto-uid',
      );

      // 3. LINK SUCCESS. Beto signs out; this time the anonymous session
      //    starts, and Carla links a brand-new Google account on top of it.
      //    The store still holds data that is not hers, and it now belongs to
      //    Beto — the claim from step 2 is what makes this guard fire.
      await act(async () => {
        await ref.current!.signOut();
      });
      mockCurrentUser = {uid: 'anon-carla', isAnonymous: true};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-carla'));
      expect(queryByText('Solo iniciar sesión')).toBeNull();
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const cancelBtn2 = await waitFor(() => getByText('Solo iniciar sesión'));
      await act(async () => {
        fireEvent.press(cancelBtn2);
        await signInPromise;
      });
      expect(mockLinkWithCredential).toHaveBeenCalledTimes(2);
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(2); // linked, not signed in
      expect(engine.exportLocalData).toHaveBeenCalledTimes(3);
      expect(engine.queueSkipNextBulkPush).toHaveBeenCalledTimes(2);
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'anon-carla',
      );
    });

    it('R9-125 — no anonymous user and no previous owner: a first-ever sign-in is NOT interrogated', async () => {
      const engine = freshEngine({count: 12});
      const {ref, onReady} = captureAuthApi();
      render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        mockListeners.forEach(l => l(null));
      });
      expect(mockCurrentUser).toBeNull();

      nextSignInLandsAs('first-uid');
      await act(async () => {
        await ref.current!.signInWithGoogle();
      });

      // Same rule as the link branch: an unclaimed store is the signer's own.
      expect(engine.exportLocalData).not.toHaveBeenCalled();
      expect(engine.queueSkipNextBulkPush).not.toHaveBeenCalled();
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'first-uid',
      );
    });

    it('R9-125 — no anonymous user, another owner, but an EMPTY store: nothing to ask, the sign-in goes through', async () => {
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const engine = freshEngine({count: 0});
      const {ref, onReady} = captureAuthApi();
      const {queryByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        mockListeners.forEach(l => l(null));
      });

      nextSignInLandsAs('beto-uid');
      await act(async () => {
        await ref.current!.signInWithGoogle();
      });

      // The owner check ran, found nothing to migrate, and did not park the
      // sign-in behind a "migrate 0 items?" dialog.
      expect(engine.exportLocalData).toHaveBeenCalledTimes(1);
      expect(queryByText('Solo iniciar sesión')).toBeNull();
      expect(engine.queueSkipNextBulkPush).not.toHaveBeenCalled();
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'beto-uid',
      );
    });

    it('R9-125 — a failed owner check never blocks the sign-in itself', async () => {
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const engine = freshEngine({count: 12});
      engine.exportLocalData.mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      const {ref, onReady} = captureAuthApi();
      render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        mockListeners.forEach(l => l(null));
      });

      // The check now sits in FRONT of the only sign-in call this branch
      // has, so a local read failure that escaped it would make Google
      // sign-in impossible, not just unprompted.
      nextSignInLandsAs('beto-uid');
      let signedIn: AuthUser | null = null;
      await act(async () => {
        signedIn = await ref.current!.signInWithGoogle();
      });

      expect(engine.exportLocalData).toHaveBeenCalledTimes(1);
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
      expect(signedIn).toEqual(expect.objectContaining({uid: 'beto-uid'}));
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'beto-uid',
      );
    });

    it('R9-166 — a previous-owner check that fails before the link does not silence the collision branch’s own question', async () => {
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const engine = freshEngine({count: 12});
      engine.exportLocalData.mockRejectedValueOnce(new Error('SQLITE_BUSY'));
      const {ref, onReady} = captureAuthApi();
      const {getByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockCurrentUser = {uid: 'anon-beto', isAnonymous: true};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-beto'));

      mockLinkWithCredential.mockRejectedValueOnce(collision());
      nextSignInLandsAs('beto-uid');
      let signInPromise!: Promise<AuthUser | null>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
      await act(async () => {
        fireEvent.press(cancelBtn);
        await signInPromise;
      });

      // The collision branch only reuses an ANSWER from before the link. The
      // check there could not run, so its own (Sprint 43) check runs as it
      // always did, and it is the one that asks.
      expect(engine.exportLocalData).toHaveBeenCalledTimes(2);
      expect(engine.queueSkipNextBulkPush).toHaveBeenCalledTimes(1);
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    });

    it('R9-125 — no anonymous user, another owner, and the user ACCEPTS: the bulk push is NOT skipped', async () => {
      await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
      const engine = freshEngine({count: 12});
      const {ref, onReady} = captureAuthApi();
      const {getByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
      await act(async () => {
        mockListeners.forEach(l => l(null));
      });

      nextSignInLandsAs('beto-uid');
      let signInPromise!: Promise<AuthUser | null>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle();
      });
      const migrateBtn = await waitFor(() => getByText('Migrar'));
      await act(async () => {
        fireEvent.press(migrateBtn);
        await signInPromise;
      });

      expect(engine.exportLocalData).toHaveBeenCalledTimes(1);
      expect(engine.queueSkipNextBulkPush).not.toHaveBeenCalled();
      expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
      expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
        'beto-uid',
      );
    });
  });

  it('Sprint 43 — credential-already-in-use + user accepts migration → bulk push NOT skipped', async () => {
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
    };
    mockExportLocalData.mockResolvedValueOnce([
      {collection: 'favorites', count: 2},
    ]);

    // Simulate the user tapping "Migrar" (confirm) on the themed dialog.
    const {getByText} = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    const collidingErr = Object.assign(new Error('already in use'), {
      code: 'auth/credential-already-in-use',
    });
    mockLinkWithCredential.mockRejectedValueOnce(collidingErr);
    mockCurrentUser = {
      uid: 'anon-accept',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-accept'));

    let signInPromise!: Promise<AuthUser | null>;
    act(() => {
      signInPromise = ref.current!.signInWithGoogle();
    });
    const migrateBtn = await waitFor(() => getByText('Migrar'));
    await act(async () => {
      fireEvent.press(migrateBtn);
      await signInPromise;
    });

    expect(mockQueueSkipNextBulkPush).not.toHaveBeenCalled();
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);

    mockEngineStub = null;
    mockQueueSkipNextBulkPush.mockClear();
  });

  // R9-664 — «Migrar» le dice al motor que lo retenido con el dueño
  // desconocido es de la cuenta que ESTE inicio de sesion produce. Como el
  // skip de R9-127: se pide en la respuesta (antes de saber el uid) y se
  // asienta despues; si el inicio de sesion falla, es para nadie.
  it.each([
    ['la colision entra', 'entra', ['anon-664']],
    ['el signInWithCredential de la colision falla', 'falla', [null]],
    ['el link falla por otra razon', 'link', [null]],
  ])(
    'R9-664 — «Migrar» toma lo retenido para la cuenta que el inicio de sesion produce, y para nadie si falla: %s',
    async (_caso, modo, asentado) => {
      const {ref, onReady} = captureAuthApi();
      const settle = jest.fn();
      const adoptHeldWrites = jest.fn(() => ({settle}));
      mockEngineStub = {
        exportLocalData: mockExportLocalData,
        queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
        queueSkipAfterAccountDeletion: jest.fn(),
        suspendSkipAfterAccountDeletion: jest.fn(),
        adoptHeldWrites,
      };
      mockExportLocalData.mockResolvedValueOnce([
        {collection: 'favorites', count: 2},
      ]);
      // The store is another account's: asked before the link.
      await AsyncStorage.setItem('@local_store_owner_uid', 'otra-664');
      const {getByText} = render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockLinkWithCredential.mockRejectedValueOnce(
        Object.assign(new Error('link'), {
          code:
            modo === 'link'
              ? 'auth/network-request-failed'
              : 'auth/credential-already-in-use',
        }),
      );
      if (modo === 'falla') {
        mockSignInWithCredential.mockRejectedValueOnce(new Error('red'));
      }
      mockCurrentUser = {
        uid: 'anon-664',
        isAnonymous: true,
        linkWithCredential: mockLinkWithCredential,
      };
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-664'));

      let signInPromise!: Promise<unknown>;
      act(() => {
        signInPromise = ref.current!.signInWithGoogle().catch(() => 'fallo');
      });
      const migrateBtn = await waitFor(() => getByText('Migrar'));
      const pedidoAntesDeContestar = adoptHeldWrites.mock.calls.length;
      let resultado: unknown;
      await act(async () => {
        fireEvent.press(migrateBtn);
        resultado = await signInPromise;
      });

      expect({
        pedidoAntesDeContestar,
        pedido: adoptHeldWrites.mock.calls.length,
        asentado: settle.mock.calls.map(c => c[0]),
        fallo: resultado === 'fallo',
      }).toEqual({
        pedidoAntesDeContestar: 0,
        pedido: 1,
        asentado,
        fallo: modo !== 'entra',
      });

      mockEngineStub = null;
      await AsyncStorage.removeItem('@local_store_owner_uid');
    },
  );

  it('signOut tears down Google and Firebase sessions', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    flushListenerWith({uid: 'logged-in', isAnonymous: false});
    await waitFor(() => expect(ref.current?.user?.uid).toBe('logged-in'));

    await act(async () => {
      await ref.current!.signOut();
    });

    expect(mockGoogleSignin.signOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it('stops the sync engine BEFORE invalidating the Firebase Auth session (permission-denied race fix)', async () => {
    // Regression test: a Firestore onSnapshot listener still attached at
    // the instant the Auth token is invalidated gets a permission-denied
    // error and flashes a red LogBox toast. The fix is ORDERING — the
    // engine's listeners must be torn down first — so this test asserts
    // sequence, not just that both calls happened.
    const {ref, onReady} = captureAuthApi();
    mockEngineStub = {
      exportLocalData: mockExportLocalData,
      queueSkipNextBulkPush: mockQueueSkipNextBulkPush,
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
      stop: mockEngineStop,
    };

    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );

    flushListenerWith({uid: 'logged-in', isAnonymous: false});
    await waitFor(() => expect(ref.current?.user?.uid).toBe('logged-in'));

    await act(async () => {
      await ref.current!.signOut();
    });

    expect(mockEngineStop).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(['engine.stop', 'firebaseAuth.signOut']);

    mockEngineStub = null;
  });

  it('clears the Crashlytics userId when the user becomes null', async () => {
    render(
      <AuthProvider>
        <Probe onReady={() => {}} />
      </AuthProvider>,
    );

    flushListenerWith({uid: 'temp', isAnonymous: false});
    await waitFor(() => expect(mockSetUserId).toHaveBeenCalledWith('temp'));

    flushListenerWith(null);
    expect(mockSetUserId).toHaveBeenLastCalledWith('');
  });
});

describe('useAuth', () => {
  it('throws when used outside an AuthProvider', () => {
    // Suppress the React error boundary warning for this expected throw.
    const origError = console.error;
    console.error = jest.fn();
    function Outside() {
      useAuth();
      return null;
    }
    expect(() => render(<Outside />)).toThrow(
      /useAuth must be used within an AuthProvider/,
    );
    console.error = origError;
  });
});

describe('R9-38 — deleteAccount', () => {
  it('la cuenta borrada deja de ser la duena del almacen: lo editado despues no la espera, y el siguiente inicio de sesion sigue preguntando', async () => {
    const engine = {
      exportLocalData: jest.fn(async () => []),
      queueSkipNextBulkPush: jest.fn(),
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
      stop: jest.fn(),
      forgetStoreOwner: jest.fn(),
      forgetAccount: jest.fn(async () => {}),
    };
    mockEngineStub = engine;
    await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'ana-uid', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('ana-uid'));
    await act(async () => {
      await ref.current!.deleteAccount();
    });
    // Sin R9-38 el motor no sabia de la cuenta borrada: lo editado despues se
    // encolaba para ella, para siempre.
    expect({
      borrada: mockDeleteUser.mock.calls.length, // CONTROL
      olvidado: engine.forgetStoreOwner.mock.calls.length,
      dueno: await AsyncStorage.getItem('@local_store_owner_uid'),
    }).toEqual({borrada: 1, olvidado: 1, dueno: '(deleted)'});
    mockEngineStub = null;
  });

  it('R9-274 — la Mesa se devuelve antes que el reclamo: si el proceso termina en el reclamo, ya esta en la «sin cuenta»', async () => {
    mockEngineStub = {
      exportLocalData: jest.fn(async () => []),
      queueSkipNextBulkPush: jest.fn(),
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
      stop: jest.fn(),
      forgetStoreOwner: jest.fn(),
      forgetAccount: jest.fn(async () => {}),
    };
    const P = 'John/3/16-21';
    await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
    await AsyncStorage.setItem(
      '@prep_notes:ana-uid',
      JSON.stringify({[P]: {sections: {observation: 'de Ana'}, updatedAt: 1}}),
    );
    const ms = AsyncStorage.multiSet as unknown as jest.Mock;
    const real = ms.getMockImplementation()!;
    // El reclamo de `(deleted)` no vuelve nunca: el proceso termina ahi.
    ms.mockImplementation(async (pairs: Array<[string, string]>) =>
      pairs.some(
        ([k, v]) => k === '@local_store_owner_uid' && v === '(deleted)',
      )
        ? new Promise(() => {})
        : real(pairs),
    );
    const antes = mockDeleteUser.mock.calls.length;
    try {
      const {ref, onReady} = captureAuthApi();
      render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      mockCurrentUser = {uid: 'ana-uid', isAnonymous: false};
      flushListenerWith(mockCurrentUser);
      await waitFor(() => expect(ref.current?.user?.uid).toBe('ana-uid'));
      await act(async () => {
        void ref.current!.deleteAccount();
        for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
      });
      const notas = (k: string) =>
        AsyncStorage.getItem(k).then(v =>
          v ? Object.keys(JSON.parse(v)) : null,
        );
      // Sin R9-274 la union iba despues del reclamo, y quedaba sin hacer.
      expect({
        borrada: mockDeleteUser.mock.calls.length - antes, // CONTROL
        dueno: await AsyncStorage.getItem('@local_store_owner_uid'), // CONTROL
        sinCuenta: await notas('@prep_notes'),
        ana: await notas('@prep_notes:ana-uid'),
      }).toEqual({borrada: 1, dueno: 'ana-uid', sinCuenta: [P], ana: null});
    } finally {
      ms.mockImplementation(real);
      mockEngineStub = null;
    }
  });
});

describe('R9-59 — la Mesa por cuenta, desde AuthProvider', () => {
  const MESA = JSON.stringify({
    'Rom/8/28': {sections: {observation: 'sin cuenta'}, updatedAt: 1},
  });
  const stubEngine = () => {
    const engine = {
      exportLocalData: jest.fn(async () => [{collection: 'notes', count: 3}]),
      queueSkipNextBulkPush: jest.fn(),
      queueSkipAfterAccountDeletion: jest.fn(),
      suspendSkipAfterAccountDeletion: jest.fn(),
      adoptHeldWrites: jest.fn(),
      stop: jest.fn(),
      forgetStoreOwner: jest.fn(),
      forgetAccount: jest.fn(async () => {}),
    };
    mockEngineStub = engine;
    return engine;
  };
  /** Resuelve `prepKey`, o 'colgada' si no resuelve pronto. */
  const claveAhora = () =>
    Promise.race([
      prepKey('@prep_notes'),
      new Promise<string>(r => setTimeout(() => r('colgada'), 200)),
    ]);
  afterEach(() => {
    mockEngineStub = null;
  });

  it('la cuenta se dice: la Mesa de un usuario de Google es la suya, y la de un anonimo, la «sin cuenta»', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    const antes = await claveAhora();
    mockCurrentUser = {uid: 'anon-x', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-x'));
    const anonimo = await claveAhora();
    mockCurrentUser = {uid: 'ana-uid', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('ana-uid'));
    expect({antes, anonimo, ana: await claveAhora()}).toEqual({
      antes: 'colgada', // CONTROL: espera al primer estado de auth
      anonimo: '@prep_notes',
      ana: '@prep_notes:ana-uid',
    });
  });

  it('un enlace sin dueno anterior se lleva la Mesa «sin cuenta»; uno que rechaza la migracion la deja', async () => {
    stubEngine();
    await AsyncStorage.setItem('@prep_notes', MESA);
    const {ref, onReady} = captureAuthApi();
    const {getByText} = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    // 1. Ana, anonima, enlaza una cuenta nueva: sin dueno, no hay pregunta.
    mockCurrentUser = {uid: 'anon-ana', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-ana'));
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    const deAna = await AsyncStorage.getItem('@prep_notes:anon-ana');
    const sinCuentaTrasAna = await AsyncStorage.getItem('@prep_notes');

    // 2. Ana sale; alguien escribe en la Mesa «sin cuenta»; Beto, anonimo,
    //    enlaza su cuenta y dice «Solo iniciar sesion».
    await AsyncStorage.setItem('@prep_notes', MESA);
    mockCurrentUser = {uid: 'anon-beto', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-beto'));
    let signInPromise!: Promise<AuthUser | null>;
    act(() => {
      signInPromise = ref.current!.signInWithGoogle();
    });
    const cancelBtn = await waitFor(() => getByText('Solo iniciar sesión'));
    await act(async () => {
      fireEvent.press(cancelBtn);
      await signInPromise;
    });

    // Sin R9-59 no habia nada que llevar: una sola clave para todos.
    expect({
      deAna: deAna !== null,
      sinCuentaTrasAna,
      deBeto: await AsyncStorage.getItem('@prep_notes:anon-beto'),
      sinCuentaTrasBeto: (await AsyncStorage.getItem('@prep_notes')) !== null,
    }).toEqual({
      deAna: true,
      sinCuentaTrasAna: null,
      deBeto: null,
      sinCuentaTrasBeto: true,
    });
  });

  it('en la rama de colision, «Migrar» se lleva la Mesa «sin cuenta» a la cuenta que ya existia', async () => {
    stubEngine();
    await AsyncStorage.setItem('@prep_notes', MESA);
    const {ref, onReady} = captureAuthApi();
    const {getByText} = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'anon-carla', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-carla'));
    mockLinkWithCredential.mockRejectedValueOnce(
      Object.assign(new Error('already in use'), {
        code: 'auth/credential-already-in-use',
      }),
    );
    mockSignInWithCredential.mockImplementationOnce(async () => {
      mockCurrentUser = {uid: 'carla-uid', isAnonymous: false};
      return {user: mockCurrentUser};
    });
    let signInPromise!: Promise<AuthUser | null>;
    act(() => {
      signInPromise = ref.current!.signInWithGoogle();
    });
    const migrar = await waitFor(() => getByText('Migrar'));
    await act(async () => {
      fireEvent.press(migrar);
      await signInPromise;
    });
    expect({
      enlazado: mockLinkWithCredential.mock.calls.length, // CONTROL: colision
      deCarla: (await AsyncStorage.getItem('@prep_notes:carla-uid')) !== null,
      sinCuenta: await AsyncStorage.getItem('@prep_notes'),
    }).toEqual({enlazado: 1, deCarla: true, sinCuenta: null});
  });

  it('borrar la cuenta devuelve su Mesa a la «sin cuenta»', async () => {
    stubEngine();
    await AsyncStorage.setItem('@local_store_owner_uid', 'ana-uid');
    await AsyncStorage.setItem('@prep_notes:ana-uid', MESA);
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'ana-uid', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('ana-uid'));
    await act(async () => {
      await ref.current!.deleteAccount();
    });
    expect({
      deAna: await AsyncStorage.getItem('@prep_notes:ana-uid'),
      sinCuenta: (await AsyncStorage.getItem('@prep_notes')) !== null,
    }).toEqual({deAna: null, sinCuenta: true});
  });
});

// ---------------------------------------------------------------------------
// De quien es el premium (R9-119). El AuthProvider y el offeringService REALES;
// react-native-purchases simulado en su frontera (__mocks__).
// ---------------------------------------------------------------------------
describe('R9-119 — un anonimo nunca le cambia el dueno a RevenueCat', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    setOfferingApiKey('test-key');
    await initializeOffering();
  });
  afterEach(() => {
    // Las demas pruebas de este archivo corren con el servicio sin configurar.
    resetOffering();
    sdk.__reset();
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  };

  async function anaSignedInWithPremium() {
    const captured = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={captured.onReady} />
      </AuthProvider>,
    );
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    mockCurrentUser = {uid: 'uid-ana', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
    return captured.ref;
  }

  async function signOutAndBecomeAnonymous(ref: {current: AuthApi | null}) {
    await act(async () => {
      await ref.current!.signOut();
    });
    mockCurrentUser = null;
    flushListenerWith(null);
    mockCurrentUser = {uid: 'anon-nuevo', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await settle();
  }

  it('el anonimo que nace tras cerrar sesion no se enlaza: los extras siguen en el aparato', async () => {
    const ref = await anaSignedInWithPremium();
    await signOutAndBecomeAnonymous(ref);

    expect(mockSignInAnonymously).toHaveBeenCalledTimes(1);
    expect(sdk.logIn.mock.calls).toEqual([['uid-ana']]);
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
  });

  it('el anonimo de un primer arranque tampoco se enlaza', async () => {
    render(
      <AuthProvider>
        <Probe onReady={() => {}} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'anon-primero', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await settle();

    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('otra cuenta en el mismo aparato muestra lo de esa cuenta', async () => {
    const ref = await anaSignedInWithPremium();
    await signOutAndBecomeAnonymous(ref);

    // Beto inicia sesion: RevenueCat responde por el, que no dio la ofrenda.
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(false));

    expect(sdk.logIn.mock.calls).toEqual([['uid-ana'], ['uid-beto']]);
    await expect(getCachedEntitlement()).resolves.toBe(false);
  });

  it('una cuenta sin la ofrenda que cierra sesion sigue sin ella', async () => {
    const captured = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={captured.onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(sdk.logIn).toHaveBeenCalledWith('uid-beto'));
    await signOutAndBecomeAnonymous(captured.ref);

    expect(sdk.logIn.mock.calls).toEqual([['uid-beto']]);
    expect(getLastKnownEntitlement()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// R9-135, rama N (la 194f, 3B), el camino entero: el SDK en un $RCAnonymousID
// nuevo con la compra hecha ahi, «Iniciar sesion con Google» choca con la
// cuenta que ya existe, la app entra directo en ella, y el logIn de esa cuenta
// vuelve SIN los extras (no une: la cuenta ya tenia un alias anonimo). El
// AuthProvider y el offeringService REALES; el SDK simulado en su frontera.
// ---------------------------------------------------------------------------
describe('R9-135 N — entrar con Google tras comprar como anonimo no apaga los extras', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    restorePurchases: jest.Mock;
    __setAppUserID: (id: string) => void;
    __setCustomerInfo: (info: unknown) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive = {entitlements: {active: {}, all: {}}};

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    setOfferingApiKey('test-key');
    await initializeOffering(); // el SDK arranca en su id anonimo, sin extras
    // La compra como el anonimo: el SDK empuja su CustomerInfo con los extras.
    sdk.__setCustomerInfo(active);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
  });
  afterEach(() => {
    resetOffering();
    sdk.__reset();
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  };

  it('T10 — el camino de 3B: linkWithCredential choca, signInWithCredential, el listener enlaza, el logIn vuelve sin extras: un restore silencioso los devuelve', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {
      uid: 'anon-tras-cerrar',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() =>
      expect(ref.current?.user?.uid).toBe('anon-tras-cerrar'),
    );

    mockLinkWithCredential.mockRejectedValueOnce({
      code: 'auth/credential-already-in-use',
    });
    mockSignInWithCredential.mockImplementationOnce(async () => {
      mockCurrentUser = {uid: 'uid-qdly', isAnonymous: false};
      return {user: {uid: 'uid-qdly'}};
    });
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    await settle();
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1); // CONTROL
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1); // CONTROL

    // El logIn de la cuenta no une la compra del anonimo (la fila 3 de D6 §0),
    // y mueve al SDK a la cuenta, como el real: desde aqui isAnonymous() da
    // false, asi que (b) tiene que venir de antes del logIn (startedAnonymous).
    sdk.logIn.mockImplementationOnce(async (uid: string) => {
      sdk.__setAppUserID(uid);
      return {customerInfo: inactive};
    });
    flushListenerWith(mockCurrentUser);
    await settle();

    expect(sdk.logIn.mock.calls).toEqual([['uid-qdly']]);
    // Antes: ningun restore, y Ajustes volvia a «Extras de la app».
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
  });

  it('T11 — CONTROL: el listener con un usuario anonimo no enlaza ni restaura (R9-119)', async () => {
    render(
      <AuthProvider>
        <Probe onReady={() => {}} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'anon-tras-cerrar', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await settle();

    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
    expect(getLastKnownEntitlement()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// R9-135 — el vecino que abre R9-119: RevenueCat queda quieto en la cuenta que
// salio, y si el logIn de la que ENTRA falla, esta veria los extras de la
// anterior en cada arranque. El AuthProvider y el servicio reales.
// ---------------------------------------------------------------------------
describe('R9-135 — el logIn de la cuenta que entra falla', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    setOfferingApiKey('test-key');
    await initializeOffering();
  });
  afterEach(async () => {
    resetOffering();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  };

  it('la sesion sigue viendo los extras de la anterior, y el arranque siguiente lo corrige', async () => {
    const {ref, onReady} = captureAuthApi();
    const first = render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    mockCurrentUser = {uid: 'uid-ana', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
    sdk.__setAppUserID('uid-ana');

    await act(async () => {
      await ref.current!.signOut();
    });
    mockCurrentUser = null;
    flushListenerWith(null);
    mockCurrentUser = {uid: 'anon-nuevo', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await settle();

    // Beto inicia sesion sin red: su logIn falla.
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await settle();
    expect(sdk.logIn.mock.calls).toEqual([['uid-ana'], ['uid-beto']]);
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');

    // El arranque siguiente: Firebase avisa la sesion de Beto ANTES de
    // initialize(), y el SDK sigue en la cuenta de Ana.
    first.unmount();
    resetOffering();
    sdk.logIn.mockClear();
    setOfferingApiKey('test-key');
    render(
      <AuthProvider>
        <Probe onReady={() => {}} />
      </AuthProvider>,
    );
    flushListenerWith(mockCurrentUser);
    // R9-584 — el getCustomerInfo del arranque responde por el usuario en que
    // esta el SDK: sigue en Ana, con la ofrenda. Solo el logIn de Beto hace que
    // se vea lo de Beto (el global, vacio). Con el global vacio por quien sea,
    // lo que se ve daba `false` con y sin el reintento.
    (Purchases.getCustomerInfo as jest.Mock).mockImplementationOnce(async () =>
      (await Purchases.getAppUserID()) === 'uid-ana'
        ? active
        : {entitlements: {active: {}, all: {}}},
    );
    await initializeOffering();
    await settle();

    expect(sdk.logIn.mock.calls).toEqual([['uid-beto']]);
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getCachedEntitlement()).resolves.toBe(false);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  // R9-582 — el pendiente es de la cuenta en sesion: cerrar sesion o eliminar
  // la cuenta lo borran, y un anonimo no lo reintenta. Afirman LLAMADAS y el
  // disco, no de quien quedan las compras.
  async function betoPendingAfterAna() {
    const captured = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={captured.onReady} />
      </AuthProvider>,
    );
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    mockCurrentUser = {uid: 'uid-ana', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
    sdk.__setAppUserID('uid-ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await settle();
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');
    return captured.ref;
  }

  it('R9-582 — cerrar sesion borra el pendiente', async () => {
    const ref = await betoPendingAfterAna();

    await act(async () => {
      await ref.current!.signOut();
    });

    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('R9-582 — eliminar la cuenta borra el pendiente', async () => {
    mockEngineStub = null;
    // R9-591 (S152) — ningún beforeEach limpia mockDeleteUser: sin esto, el
    // CONTROL de abajo pasaba con las llamadas de pruebas anteriores.
    mockDeleteUser.mockClear();
    const ref = await betoPendingAfterAna();

    await act(async () => {
      await ref.current!.deleteAccount();
    });

    expect(mockDeleteUser).toHaveBeenCalled(); // CONTROL
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('R9-582 — si Firebase pasa a un anonimo sin cerrar sesion en la app, restaurar no reintenta el pendiente', async () => {
    await betoPendingAfterAna();
    mockCurrentUser = null;
    flushListenerWith(null);
    mockCurrentUser = {uid: 'anon-nuevo', isAnonymous: true};
    flushListenerWith(mockCurrentUser);
    await settle();

    await act(async () => {
      await restoreOffering();
    });

    expect(sdk.logIn.mock.calls).toEqual([['uid-ana'], ['uid-beto']]);
  });
});

// ---------------------------------------------------------------------------
// R9-591 — dos lugares del diff que ninguna prueba fijaba: la colision no
// enlaza el uid anonimo (pieza h de la 149), y el pendiente se olvida solo
// DESPUES de que el signOut de Firebase salio bien (pieza l de la 151). El
// AuthProvider y el servicio reales; el id del SDK, dicho a mano.
// ---------------------------------------------------------------------------
describe('R9-591 — la colision y el cierre de sesion que falla', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    setOfferingApiKey('test-key');
    await initializeOffering();
  });
  afterEach(async () => {
    resetOffering();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  };

  it('en la colision (credential-already-in-use) no hay logIn del uid anonimo, aunque RevenueCat este en otra cuenta', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    // RevenueCat quedo en la cuenta que salio: es el caso en que
    // linkUpgradedUser SI moveria RevenueCat al uid que se le pase.
    sdk.__setAppUserID('uid-ana');
    mockCurrentUser = {
      uid: 'anon-nuevo',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-nuevo'));

    // La cuenta de Google ya existe (carla): el link se rechaza y la app
    // inicia sesion directo en ella. El uid anonimo se descarta.
    mockLinkWithCredential.mockRejectedValueOnce({
      code: 'auth/credential-already-in-use',
    });
    mockSignInWithCredential.mockImplementationOnce(async () => {
      mockCurrentUser = {uid: 'uid-carla', isAnonymous: false};
      return {user: {uid: 'uid-carla'}};
    });
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    await settle();
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1); // CONTROL
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1); // CONTROL
    expect(sdk.logIn).not.toHaveBeenCalledWith('anon-nuevo');

    // El evento de Firebase de carla enlaza a carla, y solo a ella.
    flushListenerWith(mockCurrentUser);
    await settle();
    expect(sdk.logIn.mock.calls).toEqual([['uid-carla']]);
  });

  it('si el signOut de Firebase rechaza, el pendiente de la cuenta que sigue en sesion sobrevive', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    mockCurrentUser = {uid: 'uid-ana', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
    sdk.__setAppUserID('uid-ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await settle();
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto'); // precondicion

    // Beto toca «Cerrar sesion» y el signOut de Firebase falla: beto sigue
    // en sesion, y su pendiente tiene que seguir anotado.
    mockSignOut.mockRejectedValueOnce(new Error('signOut fallo'));
    await act(async () => {
      await expect(ref.current!.signOut()).rejects.toThrow('signOut fallo');
    });
    expect(mockSignOut).toHaveBeenCalledTimes(1); // CONTROL
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');

    // Y se le sigue reintentando: «Restaurar» hace su logIn otra vez.
    await act(async () => {
      await restoreOffering();
    });
    expect(sdk.logIn.mock.calls).toEqual([
      ['uid-ana'],
      ['uid-beto'],
      ['uid-beto'],
    ]);
  });
});

// ---------------------------------------------------------------------------
// R9-580 — la regresion de R9-119: tras un cierre de sesion, RevenueCat queda
// en la cuenta que salio; el anonimo crea su cuenta con linkWithCredential, que
// no dispara el listener, y sin este enlace su compra iba a la otra cuenta. El
// AuthProvider y el servicio reales; el id del SDK, dicho a mano.
// ---------------------------------------------------------------------------
describe('R9-580 — una cuenta creada por link tras un cierre de sesion', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    setOfferingApiKey('test-key');
    await initializeOffering();
  });
  afterEach(async () => {
    resetOffering();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  async function anonymousAfter(rcUser: string) {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    sdk.__setAppUserID(rcUser);
    mockCurrentUser = {
      uid: 'anon-nuevo',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-nuevo'));
    return ref;
  }

  it('con RevenueCat en la cuenta que salio, la cuenta nueva se enlaza', async () => {
    const ref = await anonymousAfter('uid-ana');
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    await waitFor(() => expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo']]));
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
  });

  // Antes: «con RevenueCat en su id anonimo, no se enlaza» (ningun logIn).
  // R9-135 P2 (S202): se enlaza tambien desde un $RCAnonymousID; si el logIn
  // no une (N), la opcion B devuelve lo que el anonimo tenia.
  it('R9-135 P2 — con RevenueCat en su id anonimo, la cuenta nueva tambien se enlaza', async () => {
    const ref = await anonymousAfter(
      '$RCAnonymousID:0123456789abcdef0123456789abcdef',
    );
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
    expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo']]);
  });
});

// ---------------------------------------------------------------------------
// R9-591 — cerrar sesion y eliminar la cuenta ESPERAN el borrado del pendiente
// (`await forgetOfferingSession()`): no terminan con el pendiente todavia en el
// disco. El borrado se detiene en una compuerta; las llamadas, no el dueño.
// ---------------------------------------------------------------------------
describe('R9-591 — el await del borrado del pendiente', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const {
    PENDING_LINK_KEY,
  }: {PENDING_LINK_KEY: string} = require('../src/lib/offering/pendingLink');
  const deleteItem = SecureStore.deleteItemAsync as jest.Mock;
  const originalDelete = deleteItem.getMockImplementation()!;

  beforeEach(async () => {
    resetOffering();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    setOfferingApiKey('test-key');
    await initializeOffering();
  });
  afterEach(async () => {
    deleteItem.mockImplementation(originalDelete);
    resetOffering();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  };

  // Ana entra; beto entra y su logIn falla: beto queda anotado en el disco.
  async function betoPending() {
    const captured = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={captured.onReady} />
      </AuthProvider>,
    );
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    mockCurrentUser = {uid: 'uid-ana', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(getLastKnownEntitlement()).toBe(true));
    sdk.__setAppUserID('uid-ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    mockCurrentUser = {uid: 'uid-beto', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await settle();
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');
    return captured.ref;
  }

  // El borrado de la clave del pendiente espera a `release()`.
  function gatePendingDelete() {
    let release!: () => void;
    const gate = new Promise<void>(r => {
      release = r;
    });
    deleteItem.mockImplementation((key: string) =>
      key === PENDING_LINK_KEY
        ? gate.then(() => originalDelete(key))
        : originalDelete(key),
    );
    return () => release();
  }

  it('cerrar sesion no termina antes de borrar el pendiente del disco', async () => {
    const ref = await betoPending();
    const release = gatePendingDelete();

    let done = false;
    let signingOut!: Promise<void>;
    await act(async () => {
      signingOut = ref.current!.signOut().then(() => {
        done = true;
      });
    });
    await settle();

    expect(mockSignOut).toHaveBeenCalled(); // CONTROL: llego al borrado
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');
    expect(done).toBe(false);

    release();
    await act(async () => {
      await signingOut;
    });
    expect(done).toBe(true);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('eliminar la cuenta no termina antes de borrar el pendiente del disco', async () => {
    mockEngineStub = null;
    mockDeleteUser.mockClear();
    const ref = await betoPending();
    const release = gatePendingDelete();

    let done = false;
    let deleting!: Promise<void>;
    await act(async () => {
      deleting = ref.current!.deleteAccount().then(() => {
        done = true;
      });
    });
    await settle();

    expect(mockDeleteUser).toHaveBeenCalled(); // CONTROL: llego al borrado
    await expect(getPendingLinkUid()).resolves.toBe('uid-beto');
    expect(done).toBe(false);

    release();
    await act(async () => {
      await deleting;
    });
    expect(done).toBe(true);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });
});

/**
 * R9-26 — after deleting the account the app was left with no user until the
 * next cold start. `deleteAccount` re-armed the anonymous sign-in at its very
 * end, after `deleteUser`; the `null` event of that deletion arrives while the
 * rest of it still runs (five awaits, two of them Google's), found the ref
 * still armed from an earlier `null` of this process, and started nothing.
 * `signOut` re-arms BEFORE signing out.
 */
describe('R9-26 — tras eliminar la cuenta vuelve a haber un usuario anonimo', () => {
  /** `deleteUser` as the SDK does it: the session is gone, and the listener
   *  hears `null`. `before`: the event comes before the promise resolves. */
  function deleteUserEmitsNull(when: 'before' | 'after') {
    mockDeleteUser.mockImplementationOnce(async () => {
      mockCurrentUser = null;
      const emit = () => mockListeners.forEach(l => l(null));
      if (when === 'before') emit();
      else setTimeout(emit, 0);
    });
  }

  /** A first launch: `null`, the anonymous user it triggers, and that user
   *  linked to a Google account, all in this process. */
  async function firstLaunchThenLink(ref: {current: AuthApi | null}) {
    flushListenerWith(null);
    mockCurrentUser = {
      uid: 'anon-uid',
      isAnonymous: true,
      linkWithCredential: mockLinkWithCredential,
    };
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('anon-uid'));
    await act(async () => {
      await ref.current!.signInWithGoogle();
    });
    mockCurrentUser = {uid: 'anon-uid', isAnonymous: false};
    expect(ref.current?.user?.isAnonymous).toBe(false);
  }

  it.each(['before', 'after'] as const)(
    'una cuenta creada en este proceso (null, anonimo, link): el null del borrado relanza el anonimo (evento %s de resolver)',
    async when => {
      const {ref, onReady} = captureAuthApi();
      render(
        <AuthProvider>
          <Probe onReady={onReady} />
        </AuthProvider>,
      );
      await firstLaunchThenLink(ref);
      const antes = mockSignInAnonymously.mock.calls.length;

      deleteUserEmitsNull(when);
      await act(async () => {
        await ref.current!.deleteAccount();
        await new Promise(r => setTimeout(r, 5));
      });

      // Sin R9-26, con el evento antes de resolver: relanzados 0, y la app
      // se queda sin usuario hasta el arranque siguiente.
      expect({
        antes, // CONTROL: el anonimo del primer arranque ya se habia pedido
        relanzados: mockSignInAnonymously.mock.calls.length - antes,
        usuario: ref.current?.user ?? null,
      }).toEqual({antes: 1, relanzados: 1, usuario: null});

      // Re-armed once, not again at the end: a second `null` (the anonymous
      // sign-in still on its way) starts no second one.
      flushListenerWith(null);
      expect(mockSignInAnonymously.mock.calls.length - antes).toBe(1);
    },
  );

  it('control — con la sesion de Google restaurada en frio ya lo relanzaba', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    mockCurrentUser = {uid: 'ana-uid', isAnonymous: false};
    flushListenerWith(mockCurrentUser);
    await waitFor(() => expect(ref.current?.user?.uid).toBe('ana-uid'));

    deleteUserEmitsNull('before');
    await act(async () => {
      await ref.current!.deleteAccount();
    });
    expect(mockSignInAnonymously).toHaveBeenCalledTimes(1);
  });

  it('un borrado que falla no relanza nada: la cuenta sigue en sesion', async () => {
    const {ref, onReady} = captureAuthApi();
    render(
      <AuthProvider>
        <Probe onReady={onReady} />
      </AuthProvider>,
    );
    await firstLaunchThenLink(ref);
    const antes = mockSignInAnonymously.mock.calls.length;

    mockDeleteUser.mockRejectedValueOnce(
      Object.assign(new Error('net'), {code: 'auth/network-request-failed'}),
    );
    let err: unknown = null;
    await act(async () => {
      await ref.current!.deleteAccount().catch(e => {
        err = e;
      });
    });
    expect({
      fallo: err instanceof Error, // CONTROL
      relanzados: mockSignInAnonymously.mock.calls.length - antes,
      usuario: ref.current?.user?.uid,
    }).toEqual({fallo: true, relanzados: 0, usuario: 'anon-uid'});
  });
});
