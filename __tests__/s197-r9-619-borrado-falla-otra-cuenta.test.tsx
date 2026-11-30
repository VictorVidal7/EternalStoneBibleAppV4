/**
 * R9-619 — a deletion of the account that fails after ANOTHER account signed
 * in must not start the engine again for the deleted account.
 *
 * Measured in S170 (probes P5a-c): Ana deletes her account, signs out half
 * way, Beto signs in, and the read of the wipe then fails
 * (`permission-denied`): the `catch` of `deleteAccount` did
 * `engine.start('ana')`, which stopped Beto's engine and started Ana's. An
 * edit of Beto went to Ana's queue, towards `users/ana/...`.
 *
 * REAL here: AuthProvider, SyncEngineProvider, SyncEngine and
 * deleteAllCloudData. Only the native edges are stubbed: Firebase Auth,
 * Google Sign-In, Firestore (every `doc().set()` is recorded as a push, and
 * the wipe's reads can be held and failed), NetInfo, and the adapter registry
 * (one in-memory "notes" adapter). The harness is the one of
 * `s197-r9-692-skip-lista-reintento.test.tsx`.
 */

import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, render} from '@testing-library/react-native';

// ---- Firestore ----
const mockPushes: Array<{path: string; id: string}> = [];
/** The wipe's reads (`limit().get()`) of this uid wait for `mockGate`. */
let mockHoldReadsOf: string | null = null;
let mockGate: {
  promise: Promise<void>;
  fail: (err: Error) => void;
} | null = null;
jest.mock('../src/lib/sync/firestore', () => {
  const query = (path: string): Record<string, unknown> => {
    const q: Record<string, unknown> = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      onSnapshot: (...args: unknown[]) => {
        const next = args.find(a => typeof a === 'function');
        setImmediate(() => {
          if (typeof next === 'function') next({docChanges: () => [], size: 0});
        });
        return () => {};
      },
      get: async () => {
        if (
          mockHoldReadsOf !== null &&
          path.startsWith(`users/${mockHoldReadsOf}/`) &&
          mockGate
        ) {
          await mockGate.promise;
        }
        return {docs: [], docChanges: () => [], size: 0};
      },
      doc: (id: string) => ({
        set: async () => {
          mockPushes.push({path, id});
        },
        get: async () => ({exists: false, id, data: () => undefined}),
        delete: async () => {},
      }),
    };
    return q;
  };
  return {
    __esModule: true,
    getFirestore: () => () => ({collection: query}),
    serverTimestamp: () => 'SERVER_TS',
    __resetFirestoreCacheForTests: () => {},
  };
});

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: () =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
  },
}));

// ---- Firebase Auth ----
type MockFbUser = {uid: string; isAnonymous: boolean};
let mockCurrentUser: MockFbUser | null = null;
const mockAuthListeners: Array<(user: unknown) => void> = [];
jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  getAuth: () => ({
    get currentUser() {
      return mockCurrentUser;
    },
  }),
  onAuthStateChanged: (_auth: unknown, cb: (user: unknown) => void) => {
    mockAuthListeners.push(cb);
    return () => {
      const i = mockAuthListeners.indexOf(cb);
      if (i >= 0) mockAuthListeners.splice(i, 1);
    };
  },
  signInAnonymously: async () => ({user: mockCurrentUser}),
  signInWithCredential: async () => ({user: mockCurrentUser}),
  signOut: async () => {},
  linkWithCredential: async (user: MockFbUser) => ({user}),
  updateProfile: async () => {},
  deleteUser: async () => {},
  reauthenticateWithCredential: async () => ({user: null}),
  GoogleAuthProvider: {
    credential: (idToken: string) => ({providerId: 'google.com', idToken}),
  },
}));

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: () => {},
    hasPlayServices: async () => true,
    signIn: async () => ({idToken: 'id-token'}),
    signOut: async () => {},
    revokeAccess: async () => {},
  },
}));

jest.mock('@lib/memory/memoryStatsSync', () => ({
  __esModule: true,
  seedMemoryStatsFloorIfFresh: async () => {},
  clearMemoryStatsFloor: async () => {},
}));
jest.mock('@lib/offering/offeringService', () => ({
  __esModule: true,
  linkUser: async () => {},
  linkUpgradedUser: async () => {},
  setSessionAccount: () => {},
  forgetSessionAccount: async () => {},
}));

type MockNote = {text: string; updatedAt: number};
const mockLocalNotes = new Map<string, MockNote>();
jest.mock('@lib/sync/registerOfflineAdapters', () => ({
  __esModule: true,
  registerOfflineAdapters: (engine: {register: (adapter: unknown) => void}) => {
    engine.register({
      collection: 'notes',
      getLocal: async (id: string) => mockLocalNotes.get(id) ?? null,
      applyRemoteUpsert: async (id: string, data: MockNote) => {
        mockLocalNotes.set(id, data);
      },
      applyRemoteDelete: async (id: string) => {
        mockLocalNotes.delete(id);
      },
      pullAllLocal: async () =>
        Array.from(mockLocalNotes, ([id, data]) => ({id, data})),
    });
  },
}));

import {logger} from '../src/lib/utils/logger';
import {AuthProvider, useAuth} from '../src/context/AuthContext';
import {
  SyncEngineProvider,
  useSyncEngine,
} from '../src/context/SyncEngineContext';
import type {SyncEngine} from '../src/lib/sync';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const ANA = 'ana-uid';
const BETO = 'beto-uid';

const app: {
  auth: ReturnType<typeof useAuth> | null;
  engine: SyncEngine | null;
} = {auth: null, engine: null};

function Probe() {
  const auth = useAuth();
  const {engine} = useSyncEngine();
  React.useEffect(() => {
    app.auth = auth;
    app.engine = engine;
  }, [auth, engine]);
  return <Text>{auth.user?.uid ?? 'none'}</Text>;
}

function launch() {
  return render(
    <AuthProvider>
      <SyncEngineProvider>
        <Probe />
      </SyncEngineProvider>
    </AuthProvider>,
  );
}

/** Firebase tells the provider who is signed in now. */
async function authEvent(user: MockFbUser | null) {
  mockCurrentUser = user;
  await act(async () => {
    mockAuthListeners.forEach(l => l(mockCurrentUser));
  });
}

async function settle() {
  for (let i = 0; i < 25; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockPushes.length = 0;
  mockAuthListeners.length = 0;
  mockLocalNotes.clear();
  mockHoldReadsOf = null;
  mockGate = null;
  // Both accounts made their first push already: only what is queued goes up.
  await AsyncStorage.setItem(`@sync_first_push_done:${ANA}`, '2');
  await AsyncStorage.setItem(`@sync_first_push_done:${BETO}`, '2');
  mockCurrentUser = {uid: ANA, isAnonymous: false};
});

afterEach(() => {
  app.engine?.stop();
});

describe('R9-619 — un borrado que falla con otra cuenta ya conectada', () => {
  /** Ana deletes; the wipe's first read waits. `then` runs in that window,
   *  and the read then fails with `permission-denied`. */
  async function deleteThatFails(then: () => Promise<void>) {
    const screen = launch();
    await authEvent(mockCurrentUser);
    await settle();
    expect(app.engine!.getActiveUid()).toBe(ANA);

    let fail!: (err: Error) => void;
    const promise = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    promise.catch(() => {});
    mockGate = {promise, fail};
    mockHoldReadsOf = ANA;

    let deletion!: Promise<void>;
    act(() => {
      deletion = app.auth!.deleteAccount();
    });
    let outcome: string = 'pending';
    deletion.then(
      () => {
        outcome = 'resolved';
      },
      () => {
        outcome = 'rejected';
      },
    );
    await settle();
    expect(app.engine!.getActiveUid()).toBeNull();

    await then();

    await act(async () => {
      mockGate!.fail(
        Object.assign(new Error('[firestore/permission-denied]'), {
          code: 'firestore/permission-denied',
        }),
      );
    });
    await settle();
    return {screen, outcome: () => outcome};
  }

  it('Ana cierra sesión a mitad y entra Beto: el motor sigue con Beto y su edición va a su nube', async () => {
    const {screen, outcome} = await deleteThatFails(async () => {
      await act(async () => {
        await app.auth!.signOut();
      });
      await authEvent(null);
      await authEvent({uid: 'anon-1', isAnonymous: true});
      await authEvent({uid: BETO, isAnonymous: false});
      await settle();
      // CONTROL: Beto's session is the one running when the wipe fails.
      expect(app.engine!.getActiveUid()).toBe(BETO);
    });
    expect(outcome()).toBe('rejected');

    const marca = mockPushes.length;
    const edit = {text: 'nota de Beto', updatedAt: Date.now()};
    mockLocalNotes.set('note-beto', edit);
    app.engine!.queueWrite('notes', 'note-beto', edit);
    await settle();

    // With the bug: `activeUid: 'ana-uid'` and the note goes to
    // `users/ana-uid/notes`.
    expect({
      activeUid: app.engine!.getActiveUid(),
      pushes: mockPushes.slice(marca),
    }).toEqual({
      activeUid: BETO,
      pushes: [{path: `users/${BETO}/notes`, id: 'note-beto'}],
    });
    screen.unmount();
  }, 30000);

  it('Ana cierra sesión a mitad y queda anónima: el motor no vuelve a arrancar para Ana', async () => {
    const {screen, outcome} = await deleteThatFails(async () => {
      await act(async () => {
        await app.auth!.signOut();
      });
      await authEvent(null);
      await authEvent({uid: 'anon-1', isAnonymous: true});
      await settle();
    });
    expect(outcome()).toBe('rejected');
    expect(app.engine!.getActiveUid()).toBeNull();
    screen.unmount();
  }, 30000);

  it('control: Ana sigue conectada, el motor vuelve a arrancar para ella (lo de antes)', async () => {
    const {screen, outcome} = await deleteThatFails(async () => {});
    expect(outcome()).toBe('rejected');
    expect(app.engine!.getActiveUid()).toBe(ANA);
    screen.unmount();
  }, 30000);
});
