/**
 * S197 (carril SM) — an account deleted here leaves no sync state of its own
 * in AsyncStorage: its per-account keys (`@sync_first_push_done:`, the retry
 * list, the cursors, the unsettled / conflicted / reread sets, the own stamps,
 * the R9-663 marks, the give-up counter, the R9-595 docs that fail to apply)
 * and its entries in the queue were
 * orphans nobody would ever read again (nobody signs in as that uid). Removed
 * once the deletion WENT THROUGH; another account's keys stay, and a failed
 * deletion removes nothing (the account still exists and syncs on).
 *
 * The REAL `AuthProvider` and the REAL `SyncEngine`; Firestore, NetInfo,
 * Firebase Auth, Google Sign-In and `deleteAllCloudData` are mocked (the
 * shape of `s155-skip-por-uid.test.tsx`).
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, render, waitFor} from '@testing-library/react-native';

// ---- the native Firestore: a set succeeds, a listener gets one empty snapshot ----
function mockColl(): Record<string, unknown> {
  const coll: Record<string, unknown> = {
    where: () => coll,
    orderBy: () => coll,
    limit: () => coll,
    onSnapshot: (...args: unknown[]) => {
      const next = args.find(a => typeof a === 'function');
      setImmediate(() => {
        if (typeof next === 'function') next({docChanges: () => [], size: 0});
      });
      return () => {};
    },
    get: async () => ({docs: [], empty: true, size: 0}),
    doc: (id: string) => ({
      set: async () => {},
      get: async () => ({exists: false, id, data: () => undefined}),
      delete: async () => {},
    }),
  };
  return coll;
}
const mockFirestoreFn: jest.Mock & {
  FieldValue?: {serverTimestamp: () => string};
} = jest.fn(() => ({
  collection: () => mockColl(),
}));
mockFirestoreFn.FieldValue = {serverTimestamp: () => 'SERVER_TS'};
jest.mock('../src/lib/sync/firestore', () => ({
  __esModule: true,
  getFirestore: () => mockFirestoreFn,
  serverTimestamp: () => 'SERVER_TS',
  __resetFirestoreCacheForTests: () => {},
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

// ---- the REAL engine behind `getSyncEngine()` ----
let mockEngine!: SyncEngine;
const mockDeleteAllCloudData = jest.fn(async (_uid: string) => {});
jest.mock('@lib/sync', () => ({
  __esModule: true,
  getSyncEngine: () => mockEngine,
  deleteAllCloudData: (uid: string) => mockDeleteAllCloudData(uid),
}));

// ---- Firebase Auth and Google Sign-In ----
type Listener = (user: unknown) => void;
const mockListeners: Listener[] = [];
let mockCurrentUser: {uid: string; isAnonymous: boolean} | null = null;
jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  getAuth: () => ({
    get currentUser() {
      return mockCurrentUser;
    },
  }),
  onAuthStateChanged: (_a: unknown, cb: Listener) => {
    mockListeners.push(cb);
    return () => {
      const i = mockListeners.indexOf(cb);
      if (i >= 0) mockListeners.splice(i, 1);
    };
  },
  signInAnonymously: jest.fn(async () => {
    mockCurrentUser = {uid: 'anon-x', isAnonymous: true};
    return {user: mockCurrentUser};
  }),
  signInWithCredential: jest.fn(),
  signOut: jest.fn(async () => {}),
  linkWithCredential: jest.fn(async () => ({})),
  updateProfile: jest.fn(async () => {}),
  deleteUser: jest.fn(async () => {}),
  reauthenticateWithCredential: jest.fn(async () => ({})),
  GoogleAuthProvider: {credential: (idToken: string) => ({idToken})},
}));
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: jest.fn(),
    hasPlayServices: jest.fn(async () => true),
    signIn: jest.fn(async () => ({idToken: 'tok'})),
    signOut: jest.fn(async () => {}),
    revokeAccess: jest.fn(async () => {}),
  },
}));

import {SyncEngine} from '../src/lib/sync/SyncEngine';
import {AuthProvider, useAuth} from '../src/context/AuthContext';
import {__resetPrepAccountForTests} from '../src/features/study/prepAccount';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';
import {__resetNetInfoCacheForTests} from '../src/lib/sync/netinfo';
import {logger} from '../src/lib/utils/logger';
import type {SyncAdapter, SyncEntity} from '../src/lib/sync/types';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const flush = () => new Promise(r => setImmediate(r));
const drain = async () => {
  for (let i = 0; i < 8; i++) await flush();
};

function engineWithLocalNote(): SyncEngine {
  const rows = new Map<string, SyncEntity<{v: string}>>([
    ['n1', {v: 'mi nota', updatedAt: 1000}],
  ]);
  const adapter: SyncAdapter<{v: string}> = {
    collection: 'notes',
    getLocal: async id => rows.get(id) ?? null,
    applyRemoteUpsert: async (id, d) => {
      rows.set(id, d);
    },
    applyRemoteDelete: async id => {
      rows.delete(id);
    },
    pullAllLocal: async () =>
      Array.from(rows.entries()).map(([id, data]) => ({id, data})),
  };
  const engine = new SyncEngine();
  engine.register(adapter);
  return engine;
}

type AuthApi = ReturnType<typeof useAuth>;
function mount() {
  const ref: {current: AuthApi | null} = {current: null};
  function Probe() {
    const api = useAuth();
    React.useEffect(() => {
      ref.current = api;
    }, [api]);
    return <Text>{api.user?.uid ?? 'nadie'}</Text>;
  }
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  return ref;
}
function emit(user: unknown) {
  act(() => {
    mockListeners.forEach(l => l(user));
  });
}

/** Every per-account sync key of each kind for `uid`. */
function accountKeys(uid: string): Array<[string, string]> {
  return [
    [`@sync_first_push_done:${uid}`, '2'],
    [`@sync_first_push_retry:${uid}`, '["notes"]'],
    [`@sync_cursor_notes:${uid}`, '5000'],
    [`@sync_unsettled_notes:${uid}`, '{"n9":4000}'],
    [`@sync_conflicted_notes:${uid}`, '["n9"]'],
    [`@sync_reread_notes:${uid}`, '["n9"]'],
    [`@sync_own_notes:${uid}`, '{"n9":[3000]}'],
    [`@sync_marks:${uid}`, '{"theirs":{},"acked":{}}'],
    [`@sync_dropped_${uid}`, '1'],
    // R9-595 (S198, S5c) — the docs whose copy failed to apply here.
    [`@sync_applyfail_notes:${uid}`, '{"n9":{"at":4000,"n":3,"parked":true}}'],
  ];
}
async function syncKeysOf(uid: string): Promise<string[]> {
  return (await AsyncStorage.getAllKeys())
    .filter(
      k =>
        k.startsWith('@sync_') &&
        (k.endsWith(`:${uid}`) || k === `@sync_dropped_${uid}`),
    )
    .sort();
}
async function queuedUids(): Promise<string[]> {
  const raw = await AsyncStorage.getItem('@sync_queue_v1');
  return raw ? (JSON.parse(raw) as Array<{uid: string}>).map(e => e.uid) : [];
}

/** Ana signed in and syncing; Beto used this phone before her. */
async function signedInAsAna() {
  await AsyncStorage.setItem('@local_store_owner_uid', 'ana');
  // Beto's write waits for him in the queue (R9-22).
  await AsyncStorage.setItem(
    '@sync_queue_v1',
    JSON.stringify([
      {
        uid: 'beto',
        collection: 'notes',
        id: 'b1',
        data: {v: 'de beto', updatedAt: 900},
        queuedAt: 900,
        attempts: 0,
      },
    ]),
  );
  await AsyncStorage.multiSet([...accountKeys('ana'), ...accountKeys('beto')]);
  mockCurrentUser = {uid: 'ana', isAnonymous: false};
  const ref = mount();
  emit(mockCurrentUser);
  await waitFor(() => expect(ref.current?.user?.uid).toBe('ana'));
  // Where SyncEngineProvider starts the engine for the account.
  await mockEngine.start('ana');
  await drain();
  // What a long session leaves: every kind of key, some of which this start
  // already settled (seeded again, as a session that had them left them).
  await AsyncStorage.multiSet(accountKeys('ana'));
  // An edit while the cloud copy is being deleted (the engine is stopped):
  // it goes to the store's owner, Ana, and waits in the queue for her (R9-38).
  mockDeleteAllCloudData.mockImplementation(async () => {
    mockEngine.queueWrite('notes', 'n2', {v: 'otra nota', updatedAt: 2000});
    await drain();
  });
  return ref;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetPrepAccountForTests();
  __resetFirestoreCacheForTests();
  __resetNetInfoCacheForTests();
  mockListeners.length = 0;
  mockCurrentUser = null;
  mockDeleteAllCloudData.mockReset();
  mockEngine = engineWithLocalNote();
});

afterEach(() => {
  mockEngine?.stop();
});

describe('S197 SM — borrar la cuenta borra su estado de sync, y solo el suyo', () => {
  it('tras un borrado exitoso no queda ninguna clave de sync de esa cuenta', async () => {
    const ref = await signedInAsAna();
    expect(await syncKeysOf('ana')).toHaveLength(10);
    const betoBefore = await AsyncStorage.multiGet(
      accountKeys('beto').map(([k]) => k),
    );

    await act(async () => {
      await ref.current!.deleteAccount();
    });
    await drain();

    expect(await syncKeysOf('ana')).toEqual([]);
    expect(await queuedUids()).toEqual(['beto']);
    // Another account's keys, untouched, with their values.
    expect(
      await AsyncStorage.multiGet(accountKeys('beto').map(([k]) => k)),
    ).toEqual(betoBefore);
    expect(betoBefore).toEqual(accountKeys('beto'));
    // Not the store's owner, which has its own flow (R9-38 / R9-23).
    expect(await AsyncStorage.getItem('@local_store_owner_uid')).toBe(
      '(deleted)',
    );
  });

  it('control: si el borrado falla, no se borra nada', async () => {
    const ref = await signedInAsAna();
    expect(await syncKeysOf('ana')).toHaveLength(10);
    mockDeleteAllCloudData.mockImplementation(async () => {
      throw new Error('network');
    });

    let failed: unknown = null;
    await act(async () => {
      await ref.current!.deleteAccount().catch((e: unknown) => {
        failed = e;
      });
    });
    await drain();

    expect(failed).toBeInstanceOf(Error);
    // The account still exists and its engine starts again: that start
    // settles the sets it reads (the seeded ones hold no real doc), but what
    // the account lives on stays.
    expect(await syncKeysOf('ana')).toEqual(
      expect.arrayContaining([
        '@sync_cursor_notes:ana',
        '@sync_dropped_ana',
        '@sync_first_push_done:ana',
        '@sync_marks:ana',
      ]),
    );
    expect(await syncKeysOf('beto')).toHaveLength(10);
  });
});
