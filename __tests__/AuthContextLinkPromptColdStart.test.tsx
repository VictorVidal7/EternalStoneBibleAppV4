/**
 * R9-166 — the link branch of `signInWithGoogle` asked AFTER linking.
 *
 * `linkWithCredential` turns the anonymous uid into the Google account for
 * good: on the server and in Firebase's persisted session. With the migration
 * question still open, a process death (swiped away from recents, or Android
 * reclaiming it in the background) left a LINKED user behind and no answer.
 * The cold start rehydrated it as non-anonymous, SyncEngineProvider started
 * the engine, and the initial bulk push uploaded the previous owner's whole
 * store into the new account without asking.
 *
 * The bug lives in the hand-off between the auth provider and the engine, so
 * both are REAL here: AuthProvider, SyncEngineProvider and SyncEngine. Only
 * the native edges are stubbed: Firebase Auth, Google Sign-In, Firestore
 * (every `doc().set()` is recorded as a push), NetInfo, and the adapter
 * registry (one in-memory "notes" adapter holding Ana's 12 notes).
 * AsyncStorage stands in for the disk, so it survives a kill:
 *  - kill the app = unmount the tree, stop its engine and drop the auth
 *    listeners (a dead process keeps nothing in memory);
 *  - cold start = mount a fresh tree and emit the session Firebase persisted.
 */

import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';

// ---- Firestore: every doc().set() is a push to the cloud ----
const mockPushes: Array<{path: string; id: string}> = [];
jest.mock('../src/lib/sync/firestore', () => {
  const query = (path: string): Record<string, unknown> => {
    const q: Record<string, unknown> = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      onSnapshot: (...args: unknown[]) => {
        // R9-126 option E — like the SDK, a listener gets its first snapshot (empty
        // here): the initial bulk push waits for it.
        const next = args.find(a => typeof a === 'function');
        setImmediate(() => {
          if (typeof next === 'function') next({docChanges: () => [], size: 0});
        });
        return () => {};
      },
      get: async () => ({docs: [], docChanges: () => [], size: 0}),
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
/** Firebase's persisted session: what a cold start rehydrates. */
let mockCurrentUser: MockFbUser | null = null;
const mockAuthListeners: Array<(user: unknown) => void> = [];
// A successful link upgrades the anonymous user in place (same uid) and, like
// the real SDK, does not fire onAuthStateChanged.
const mockLinkWithCredential = jest.fn(
  async (user: MockFbUser, _credential: unknown) => {
    user.isAnonymous = false;
    return {user};
  },
);
const mockSignInWithCredential = jest.fn(async (_credential: unknown) => ({
  user: mockCurrentUser,
}));
const mockSignInAnonymously = jest.fn(async () => ({user: mockCurrentUser}));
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
  signInAnonymously: () => mockSignInAnonymously(),
  signInWithCredential: (_auth: unknown, credential: unknown) =>
    mockSignInWithCredential(credential),
  signOut: async () => {},
  linkWithCredential: (user: MockFbUser, credential: unknown) =>
    mockLinkWithCredential(user, credential),
  updateProfile: async () => {},
  deleteUser: async () => {},
  reauthenticateWithCredential: async () => ({user: null}),
  GoogleAuthProvider: {
    credential: (idToken: string) => ({providerId: 'google.com', idToken}),
  },
}));

/** R9-268 — the Google account's own id, when the test says which one signs
 *  in. Null: a result with the token only, as before. */
let mockGoogleId: string | null = null;
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: () => {},
    hasPlayServices: async () => true,
    signIn: async () => ({
      idToken: 'beto-id-token',
      ...(mockGoogleId ? {user: {id: mockGoogleId}} : {}),
    }),
    signOut: async () => {},
    revokeAccess: async () => {},
  },
}));

// Side effects of an auth event that this file does not look at. These are
// the only named imports the provider tree takes from each module.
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

// ---- Ana's private notes, left on the shared phone after she signed out ----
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
import * as prepAccount from '../src/features/study/prepAccount';
import {translations} from '../src/i18n/translations';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const ANA = 'ana-uid';
/** Beto's anonymous uid. A successful link keeps it: it becomes his account. */
const BETO = 'anon-beto';
/** Beto's Google account when it ALREADY exists (the link collides). */
const BETO_EXISTING = 'beto-google-uid';
const JUST_SIGN_IN = 'Solo iniciar sesión';
const MIGRATE = 'Migrar';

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
  const account = !auth.user
    ? 'none'
    : auth.user.isAnonymous
      ? 'anonymous'
      : 'google';
  return <Text testID="account">{account}</Text>;
}

type Screen = ReturnType<typeof render>;

function launch(): Screen {
  return render(
    <AuthProvider>
      <SyncEngineProvider>
        <Probe />
      </SyncEngineProvider>
    </AuthProvider>,
  );
}

/** Firebase hands the provider whatever session it persisted. */
async function rehydrate() {
  await act(async () => {
    mockAuthListeners.forEach(l => l(mockCurrentUser));
  });
}

/** The process dies: only AsyncStorage and Firebase's session survive. */
function kill(screen: Screen) {
  const engine = app.engine;
  screen.unmount();
  engine?.stop();
  mockAuthListeners.length = 0;
  app.auth = null;
  app.engine = null;
}

/** Give a started engine every tick it needs: hydrate, attach, bulk push and
 *  flush. Long enough to see all 12 pushes land when the bug is present. */
async function settle() {
  for (let i = 0; i < 25; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}

function tapSignIn(): Promise<unknown> {
  let pending!: Promise<unknown>;
  act(() => {
    pending = app.auth!.signInWithGoogle();
  });
  return pending;
}

async function answer(screen: Screen, label: string) {
  const button = await waitFor(() => screen.getByText(label));
  await act(async () => {
    fireEvent.press(button);
  });
}

const account = (screen: Screen) =>
  screen.getByTestId('account').props.children;
const pushesInto = (uid: string) =>
  mockPushes.filter(p => p.path === `users/${uid}/notes`).length;
const bulkPushFlag = (uid: string) =>
  AsyncStorage.getItem(`@sync_first_push_done:${uid}`);
const storeOwner = () => AsyncStorage.getItem('@local_store_owner_uid');

beforeEach(async () => {
  await AsyncStorage.clear();
  mockGoogleId = null;
  mockPushes.length = 0;
  mockAuthListeners.length = 0;
  mockLocalNotes.clear();
  for (let i = 1; i <= 12; i++) {
    mockLocalNotes.set(`note-${i}`, {
      text: `Nota privada ${i} de Ana`,
      updatedAt: 1_000 + i,
    });
  }
  // Ana signed out (local data survives by design): the store is still hers,
  // and the anonymous session that started on top of it is Beto's.
  await AsyncStorage.setItem('@local_store_owner_uid', ANA);
  mockCurrentUser = {uid: BETO, isAnonymous: true};
  mockLinkWithCredential.mockClear();
  mockSignInWithCredential.mockClear();
  mockSignInAnonymously.mockClear();
});

afterEach(() => {
  app.engine?.stop();
});

describe('R9-166 — the link branch decides before the account exists', () => {
  it.each([
    [JUST_SIGN_IN, 0, 'skip'],
    [MIGRATE, 12, '2'],
  ])(
    'the app dies with the question open: the cold start uploads nothing, and the next sign-in asks again (%s → %i)',
    async (label, pushes, flag) => {
      let screen = launch();
      await rehydrate();
      expect(account(screen)).toBe('anonymous');

      void tapSignIn();
      await waitFor(() => screen.getByText(JUST_SIGN_IN));
      kill(screen);

      screen = launch();
      await rehydrate();
      await settle();
      expect(pushesInto(BETO)).toBe(0);
      expect(await bulkPushFlag(BETO)).toBeNull();
      // No answer, no account: Beto is still the anonymous session he was,
      // and Ana's store is still unclaimed by anyone else.
      expect(account(screen)).toBe('anonymous');
      expect(await storeOwner()).toBe(ANA);
      expect(mockSignInAnonymously).not.toHaveBeenCalled();

      // He taps «Iniciar sesión» again, and the question comes back.
      const signIn = tapSignIn();
      await answer(screen, label);
      await act(async () => {
        await signIn;
      });
      await waitFor(async () => expect(await bulkPushFlag(BETO)).toBe(flag));
      await settle();
      expect(pushesInto(BETO)).toBe(pushes);
      expect(account(screen)).toBe('google');
      expect(await storeOwner()).toBe(BETO);
    },
  );

  it.each([
    [JUST_SIGN_IN, 0, 'skip'],
    [MIGRATE, 12, '2'],
  ])(
    'control — answered normally, the link branch does what the answer says (%s → %i)',
    async (label, pushes, flag) => {
      const screen = launch();
      await rehydrate();

      const signIn = tapSignIn();
      await answer(screen, label);
      await act(async () => {
        await signIn;
      });
      await waitFor(async () => expect(await bulkPushFlag(BETO)).toBe(flag));
      await settle();
      expect(mockLinkWithCredential).toHaveBeenCalledTimes(1);
      expect(pushesInto(BETO)).toBe(pushes);
      expect(await storeOwner()).toBe(BETO);

      // And the answer outlives the process: a later cold start of the same
      // account neither re-asks nor pushes again.
      kill(screen);
      const again = launch();
      await rehydrate();
      await settle();
      expect(again.queryByText(JUST_SIGN_IN)).toBeNull();
      expect(pushesInto(BETO)).toBe(pushes);
    },
  );

  it('a link that fails for another reason leaves nothing armed: the next sign-in asks again and «Migrar» uploads', async () => {
    const screen = launch();
    await rehydrate();

    mockLinkWithCredential.mockRejectedValueOnce(
      Object.assign(new Error('network'), {
        code: 'auth/network-request-failed',
      }),
    );
    const first = tapSignIn();
    first.catch(() => {});
    await answer(screen, JUST_SIGN_IN);
    await expect(first).rejects.toMatchObject({
      code: 'auth/network-request-failed',
    });
    // The sign-in never happened, so neither did the answer's consequences:
    // no account, and the store is not claimed.
    expect(account(screen)).toBe('anonymous');
    expect(await storeOwner()).toBe(ANA);

    const second = tapSignIn();
    await answer(screen, MIGRATE);
    await act(async () => {
      await second;
    });
    await waitFor(() => expect(pushesInto(BETO)).toBe(12));
    expect(await bulkPushFlag(BETO)).toBe('2');
    expect(mockLinkWithCredential).toHaveBeenCalledTimes(2);
  });

  describe('the collision branch (the Google account already exists)', () => {
    beforeEach(() => {
      mockLinkWithCredential.mockRejectedValueOnce(
        Object.assign(new Error('already in use'), {
          code: 'auth/credential-already-in-use',
        }),
      );
      mockSignInWithCredential.mockImplementationOnce(async () => {
        mockCurrentUser = {uid: BETO_EXISTING, isAnonymous: false};
        // A real sign-in fires onAuthStateChanged: that starts the engine.
        mockAuthListeners.forEach(l => l(mockCurrentUser));
        return {user: mockCurrentUser};
      });
    });

    it('the app dies with the question open: the user is still anonymous, nothing uploads', async () => {
      let screen = launch();
      await rehydrate();
      void tapSignIn();
      await waitFor(() => screen.getByText(JUST_SIGN_IN));
      kill(screen);

      screen = launch();
      await rehydrate();
      await settle();
      expect(mockSignInWithCredential).not.toHaveBeenCalled();
      expect(account(screen)).toBe('anonymous');
      expect(pushesInto(BETO)).toBe(0);
      expect(pushesInto(BETO_EXISTING)).toBe(0);
    });

    it.each([
      [JUST_SIGN_IN, 0, 'skip'],
      [MIGRATE, 12, '2'],
    ])(
      'asked once, and the answer holds for the existing account (%s → %i)',
      async (label, pushes, flag) => {
        const screen = launch();
        await rehydrate();

        const signIn = tapSignIn();
        await answer(screen, label);
        // One question: nothing asks again once the link has collided.
        await waitFor(() =>
          expect(mockSignInWithCredential).toHaveBeenCalledTimes(1),
        );
        expect(screen.queryByText(JUST_SIGN_IN)).toBeNull();
        await act(async () => {
          await signIn;
        });
        await waitFor(async () =>
          expect(await bulkPushFlag(BETO_EXISTING)).toBe(flag),
        );
        await settle();
        expect(pushesInto(BETO_EXISTING)).toBe(pushes);
        expect(pushesInto(BETO)).toBe(0);
        expect(await storeOwner()).toBe(BETO_EXISTING);
      },
    );
  });
});

/**
 * R9-158 — the owner guard failed OPEN. `getLocalStoreOwner` answered `null`
 * for a marker it could not read, which every branch reads as «first sign-in,
 * don't ask», and `claimLocalStore` swallowed a write that failed, so the
 * marker on disk stayed an older owner (or none) and the next sign-in took it
 * for the truth. Either way the bulk push uploaded Ana's 12 notes into Beto's
 * account without a word (measured in session 25). Decided: fail CLOSED, ask.
 *
 * Same harness as above: the real AuthProvider, SyncEngineProvider and engine.
 * AsyncStorage fails for the marker's key only, a read or a write.
 */
describe('R9-158 — con el dueño del almacén sin poder saberse, se pregunta', () => {
  const OWNER = '@local_store_owner_uid';
  const getItem = AsyncStorage.getItem as unknown as jest.Mock;
  const setItem = AsyncStorage.setItem as unknown as jest.Mock;
  const realGet = getItem.getMockImplementation()!;
  const realSet = setItem.getMockImplementation()!;
  /** How many times the marker was asked for and could not be read. */
  let failedReads = 0;
  /** How many claims did not reach disk. */
  let failedClaims = 0;

  function markerUnreadable() {
    getItem.mockImplementation(async (k: string, ...rest: unknown[]) => {
      if (k === OWNER) {
        failedReads += 1;
        throw new Error('marca ilegible');
      }
      return realGet(k, ...rest);
    });
  }
  function claimsFail() {
    setItem.mockImplementation(
      async (k: string, v: string, ...rest: unknown[]) => {
        if (k === OWNER) {
          failedClaims += 1;
          throw new Error('disco');
        }
        return realSet(k, v, ...rest);
      },
    );
  }
  /** Whether the question came up; answered with `label` if it did. */
  async function answerIfAsked(screen: Screen, label: string) {
    const asked = await waitFor(() => screen.getByText(label)).then(
      () => true,
      () => false,
    );
    if (asked) await answer(screen, label);
    return asked;
  }

  beforeEach(() => {
    failedReads = 0;
    failedClaims = 0;
    // The collision tests above queue a `...Once` each that the one killed
    // with the question open never takes, and `mockClear()` keeps it: left
    // there, the first link here collided.
    mockLinkWithCredential.mockReset();
    mockLinkWithCredential.mockImplementation(async user => {
      user.isAnonymous = false;
      return {user};
    });
    mockSignInWithCredential.mockReset();
    mockSignInWithCredential.mockImplementation(async () => ({
      user: mockCurrentUser,
    }));
  });
  afterEach(() => {
    getItem.mockImplementation(realGet);
    setItem.mockImplementation(realSet);
  });

  it.each([
    [JUST_SIGN_IN, 0, 'skip'],
    [MIGRATE, 12, '2'],
  ])(
    'la marca ilegible, rama del link: pregunta, y el inicio de sesion termina con cualquiera de las dos respuestas (%s → %i)',
    async (label, pushes, flag) => {
      markerUnreadable();
      const screen = launch();
      await rehydrate();

      const signIn = tapSignIn();
      const asked = await answerIfAsked(screen, label);
      await act(async () => {
        await signIn;
      });
      await settle();
      // Sin R9-158: asked false y 12 subidas, con las dos respuestas.
      expect({
        ilegible: failedReads > 0, // CONTROL: la lectura fallo de verdad
        asked,
        subidas: pushesInto(BETO),
        flag: await bulkPushFlag(BETO),
        cuenta: account(screen),
        sigueAbierta: screen.queryByText(JUST_SIGN_IN) !== null,
      }).toEqual({
        ilegible: true,
        asked: true,
        subidas: pushes,
        flag,
        cuenta: 'google',
        sigueAbierta: false,
      });
    },
  );

  it('la marca ilegible, sin anonimo que enlazar: pregunta antes del signInWithCredential', async () => {
    markerUnreadable();
    // The anonymous sign-in after Ana's sign-out failed offline (R9-125).
    mockCurrentUser = null;
    mockSignInAnonymously.mockRejectedValueOnce(new Error('offline'));
    mockSignInWithCredential.mockImplementationOnce(async () => {
      mockCurrentUser = {uid: BETO_EXISTING, isAnonymous: false};
      mockAuthListeners.forEach(l => l(mockCurrentUser));
      return {user: mockCurrentUser};
    });
    const screen = launch();
    await rehydrate();
    expect(account(screen)).toBe('none');

    const signIn = tapSignIn();
    const asked = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    // Sin R9-158: asked false y 12 subidas a la cuenta que entra.
    expect({
      ilegible: failedReads > 0, // CONTROL
      asked,
      subidas: pushesInto(BETO_EXISTING),
      cuenta: account(screen),
    }).toEqual({ilegible: true, asked: true, subidas: 0, cuenta: 'google'});
  });

  it('una lectura que sigue fallando: una pregunta por intento, nunca sola ni dos veces', async () => {
    markerUnreadable();
    const screen = launch();
    await rehydrate();

    // First attempt: asked, and the link fails for another reason.
    mockLinkWithCredential.mockRejectedValueOnce(
      Object.assign(new Error('network'), {
        code: 'auth/network-request-failed',
      }),
    );
    const first = tapSignIn();
    first.catch(() => {});
    const askedFirst = await answerIfAsked(screen, JUST_SIGN_IN);
    await expect(first).rejects.toMatchObject({
      code: 'auth/network-request-failed',
    });
    await settle();
    // Nobody tapped «Iniciar sesión» again: nothing asks on its own.
    const askedAlone = screen.queryByText(JUST_SIGN_IN) !== null;

    const second = tapSignIn();
    const askedSecond = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await second;
    });
    await settle();
    expect({
      askedFirst,
      askedAlone,
      askedSecond,
      askedAgain: screen.queryByText(JUST_SIGN_IN) !== null,
      subidas: pushesInto(BETO),
      cuenta: account(screen),
    }).toEqual({
      askedFirst: true,
      askedAlone: false,
      askedSecond: true,
      askedAgain: false,
      subidas: 0,
      cuenta: 'google',
    });
  });

  it('control — la marca ilegible con el almacen vacio: nada que preguntar, y el inicio de sesion termina solo', async () => {
    markerUnreadable();
    mockLocalNotes.clear();
    const screen = launch();
    await rehydrate();

    // Nobody answers anything here: it resolves on its own or the test hangs.
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    expect({
      ilegible: failedReads > 0, // CONTROL
      preguntando: screen.queryByText(JUST_SIGN_IN) !== null,
      cuenta: account(screen),
    }).toEqual({ilegible: true, preguntando: false, cuenta: 'google'});
  });

  it('el gemelo: un reclamo que no llego al disco no deja pasar a la cuenta siguiente sin pregunta, en el mismo proceso', async () => {
    // Ana's first session on this phone: the store was never claimed, and no
    // claim of hers reaches disk (the session restored, and her sign-out).
    await AsyncStorage.removeItem(OWNER);
    claimsFail();
    mockCurrentUser = {uid: ANA, isAnonymous: false};
    const screen = launch();
    await rehydrate();
    await settle();
    const deAna = pushesInto(ANA);
    await act(async () => {
      await app.auth!.signOut();
    });
    const trasAna = await realGet(OWNER);

    // Same process: the anonymous session that follows, and Beto signs in.
    mockCurrentUser = {uid: BETO, isAnonymous: true};
    await rehydrate();
    expect(account(screen)).toBe('anonymous');
    const signIn = tapSignIn();
    const asked = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    // Sin R9-158: la marca leida es null («primer inicio»), asked false, y
    // las 12 notas de Ana suben a Beto.
    expect({
      deAna, // CONTROL: Ana tuvo su sesion, con sus notas
      reclamosFallidos: failedClaims >= 2, // CONTROL: el restaurado y el cierre
      trasAna, // CONTROL: en disco no quedo nadie
      asked,
      subidas: pushesInto(BETO),
      cuenta: account(screen),
    }).toEqual({
      deAna: 12,
      reclamosFallidos: true,
      trasAna: null,
      asked: true,
      subidas: 0,
      cuenta: 'google',
    });
  });

  // R9-158 — con las DOS claves sin poder escribirse (la marca y el reclamo)
  // no queda senal en disco: las dos se leen `null`, iguales. Lo unico que
  // hace preguntar es la cuenta en memoria de reclamos fallidos
  // (`claims.failed > claims.written`). `claimsFail()` solo falla la marca, y
  // ahi pregunta la clave del reclamo: esa cuenta quedaba sin prueba.
  it('el gemelo con las dos claves fallando: sin senal en disco, la cuenta en memoria de reclamos fallidos hace preguntar', async () => {
    await AsyncStorage.removeItem(OWNER);
    setItem.mockImplementation(
      async (k: string, v: string, ...rest: unknown[]) => {
        if (k === OWNER || k === `${OWNER}:claiming`) {
          failedClaims += 1;
          throw new Error('disco');
        }
        return realSet(k, v, ...rest);
      },
    );
    mockCurrentUser = {uid: ANA, isAnonymous: false};
    const screen = launch();
    await rehydrate();
    await settle();
    const deAna = pushesInto(ANA);
    await act(async () => {
      await app.auth!.signOut();
    });
    const trasAna = {
      marca: await realGet(OWNER),
      reclamo: await realGet(`${OWNER}:claiming`),
    };

    // Same process: the anonymous session that follows, and Beto signs in.
    mockCurrentUser = {uid: BETO, isAnonymous: true};
    await rehydrate();
    expect(account(screen)).toBe('anonymous');
    const signIn = tapSignIn();
    const asked = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    // Sin la cuenta en memoria (`return owner`): asked false, y las 12 notas
    // de Ana suben a Beto.
    expect({
      deAna, // CONTROL: Ana tuvo su sesion, con sus notas
      reclamosFallidos: failedClaims >= 4, // CONTROL: dos claves, dos reclamos
      trasAna, // CONTROL: en disco no quedo NINGUNA de las dos claves
      asked,
      subidas: pushesInto(BETO),
      cuenta: account(screen),
    }).toEqual({
      deAna: 12,
      reclamosFallidos: true,
      trasAna: {marca: null, reclamo: null},
      asked: true,
      subidas: 0,
      cuenta: 'google',
    });
  });

  // R9-158, lo residual — el reclamo fallido vivia solo en memoria. Con la
  // escritura del dueño fallando, cerrar sesion y cerrar la app bastaban: el
  // proceso siguiente leia la marca vieja (o ninguna) como la verdad.
  it('el reclamo no llego al disco y el proceso termina sin sesion: el proceso SIGUIENTE pregunta', async () => {
    // Ana's first session on this phone: the store was never claimed, and no
    // claim of hers reaches the marker (the session restored, her sign-out).
    await AsyncStorage.removeItem(OWNER);
    claimsFail();
    mockCurrentUser = {uid: ANA, isAnonymous: false};
    let screen = launch();
    await rehydrate();
    await settle();
    const deAna = pushesInto(ANA);
    await act(async () => {
      await app.auth!.signOut();
    });
    const trasAna = await realGet(OWNER);
    kill(screen);

    // Another process, with the disk healthy again: the anonymous session
    // that follows, and Beto signs in.
    setItem.mockImplementation(realSet);
    mockCurrentUser = {uid: BETO, isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const signIn = tapSignIn();
    const asked = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    // Sin la marca del reclamo: asked false, y las 12 notas de Ana suben a
    // la cuenta de Beto.
    expect({
      deAna, // CONTROL: Ana tuvo su sesion, con sus notas
      reclamosFallidos: failedClaims >= 2, // CONTROL: el restaurado y el cierre
      trasAna, // CONTROL: en la marca del dueño no quedo nadie
      asked,
      subidas: pushesInto(BETO),
      cuenta: account(screen),
      dueno: await storeOwner(),
    }).toEqual({
      deAna: 12,
      reclamosFallidos: true,
      trasAna: null,
      asked: true,
      subidas: 0,
      cuenta: 'google',
      dueno: BETO,
    });
  });

  it('con el reclamo sin llegar al disco, lo editado sin sesion en el proceso siguiente no espera a la cuenta anterior', async () => {
    // The store is Ana's on disk. Beto links his account on top of it (he
    // declines her notes), and his claim never reaches the marker.
    claimsFail();
    let screen = launch();
    await rehydrate();
    const signIn = tapSignIn();
    await answer(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    await act(async () => {
      await app.auth!.signOut();
    });
    const enLaMarca = await realGet(OWNER);
    kill(screen);

    // The next process starts signed out, and a note is edited there. The
    // engine (the real one) queues what is edited with no session for the
    // owner of the store (R9-38).
    setItem.mockImplementation(realSet);
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const nota = {text: 'editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set('note-1', nota);
    app.engine!.queueWrite('notes', 'note-1', nota);
    await settle();
    // Sin la marca del reclamo: en cola para Ana, cuya nube la recibe en su
    // proximo inicio de sesion. R9-664 — desde entonces no se descarta: queda
    // retenida, a nombre de ninguna cuenta (antes `enColaPara: []`).
    expect({
      enLaMarca, // CONTROL: el disco sigue diciendo Ana
      reclamosFallidos: failedClaims >= 2, // CONTROL: el del link y el cierre
      cuenta: account(screen), // CONTROL: sin sesion de cuenta
      enColaPara: app.engine!.__getQueueForTests().map(q => q.uid),
    }).toEqual({
      enLaMarca: ANA,
      reclamosFallidos: true,
      cuenta: 'anonymous',
      enColaPara: ['(unknown)'],
    });
  });

  it('control — con el disco sano, lo editado sin sesion en el proceso siguiente espera a la cuenta que cerro sesion', async () => {
    let screen = launch();
    await rehydrate();
    const signIn = tapSignIn();
    await answer(screen, JUST_SIGN_IN);
    await act(async () => {
      await signIn;
    });
    await settle();
    await act(async () => {
      await app.auth!.signOut();
    });
    kill(screen);

    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const nota = {text: 'editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set('note-1', nota);
    app.engine!.queueWrite('notes', 'note-1', nota);
    await settle();
    expect({
      enLaMarca: await storeOwner(),
      enColaPara: app.engine!.__getQueueForTests().map(q => q.uid),
    }).toEqual({enLaMarca: BETO, enColaPara: [BETO]});
  });

  // R9-664 (b) — el disco rechaza la marca SIEMPRE y la clave del reclamo las
  // primeras veces. El reclamo se reintentaba solo si la marca se habia
  // escrito: con la marca fallando, las dos claves quedaban iguales y viejas
  // (Ana, Ana), el proceso siguiente las creia, y lo que Beto editaba sin
  // sesion esperaba a Ana y subia a su nube aunque ella dijera que no.
  it('R9-664 (b) — la marca rechazada siempre y el reclamo las primeras veces: el reclamo se reintenta igual, las claves quedan distintas y nada espera a la cuenta anterior', async () => {
    const CLAIM = `${OWNER}:claiming`;
    // A phone that already ran this version with Ana: both keys say Ana.
    await AsyncStorage.setItem(CLAIM, ANA);
    const disco = {marcasRechazadas: 0, rechazadas: 0, aceptadas: 0};
    setItem.mockImplementation(
      async (k: string, v: string, ...rest: unknown[]) => {
        if (k === OWNER) {
          disco.marcasRechazadas += 1;
          throw new Error('disco');
        }
        if (k === CLAIM) {
          if (disco.rechazadas < 3) {
            disco.rechazadas += 1;
            throw new Error('disco');
          }
          disco.aceptadas += 1;
        }
        return realSet(k, v, ...rest);
      },
    );
    // Beto links his account on Ana's store (he declines her notes), and signs
    // out: three claims, none of them reaches the marker.
    let screen = launch();
    await rehydrate();
    await settle();
    const primero = tapSignIn();
    await answer(screen, JUST_SIGN_IN);
    await act(async () => {
      await primero;
    });
    await settle();
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    const enDisco = {
      marca: await realGet(OWNER),
      reclamo: await realGet(CLAIM),
    };
    const enElProceso = {...disco};
    kill(screen);

    // The next process starts signed out, with the disk healthy, and Beto
    // edits a note there.
    setItem.mockImplementation(realSet);
    mockPushes.length = 0;
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const cuentaDeLaCola = await app.engine!.queueAccount();
    const nota = {text: 'editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set('note-1', nota);
    app.engine!.queueWrite('notes', 'note-1', nota);
    await settle();
    const enColaPara = app.engine!.__getQueueForTests().map(q => q.uid);

    // Ana comes back (her account exists: the link collides) and declines.
    mockLinkWithCredential.mockImplementationOnce(async () => {
      throw Object.assign(new Error('in use'), {
        code: 'auth/credential-already-in-use',
      });
    });
    mockSignInWithCredential.mockImplementationOnce(async () => {
      mockCurrentUser = {uid: ANA, isAnonymous: false};
      mockAuthListeners.forEach(l => l(mockCurrentUser));
      return {user: mockCurrentUser};
    });
    const vuelveAna = tapSignIn();
    const asked = await answerIfAsked(screen, JUST_SIGN_IN);
    await act(async () => {
      await vuelveAna;
    });
    await settle();
    // Sin el reintento con la marca fallida: reclamo ANA (ninguna escritura
    // aceptada), la cola es de Ana, la edicion de Beto queda en cola para ella
    // y sube a su nube.
    expect({
      disco: enElProceso, // CONTROL: tres reclamos, y lo que el disco hizo
      enDisco,
      laColaEsDeAna: cuentaDeLaCola === ANA,
      enColaParaAna: enColaPara.includes(ANA),
      asked,
      subeALaNubeDeAna: mockPushes
        .filter(p => p.path === `users/${ANA}/notes`)
        .map(p => p.id),
    }).toEqual({
      disco: {marcasRechazadas: 3, rechazadas: 3, aceptadas: 2},
      // R9-692 vecino (S197, S3): el primer reclamo no dejó nada en disco, y
      // la marca de Ana se borra para que las claves queden distintas en
      // cualquier proceso; después el reclamo de Beto llega. Distintas igual.
      enDisco: {marca: null, reclamo: BETO},
      laColaEsDeAna: false,
      enColaParaAna: false,
      asked: true,
      subeALaNubeDeAna: [],
    });
  }, 30000);

  // R9-665 — de punta a punta (el caso M1 del revisor G): `migrateLegacyPrep`
  // leia la marca sin la clave del reclamo. Con el reclamo de Beto sin llegar
  // a la marca, y la marca de la mudanza de la Mesa sin escribir (la misma
  // falla de disco), el sermon que Beto escribio sin sesion se mudaba, en el
  // proceso siguiente, a la Mesa de Ana.
  it.each([
    [
      'fallan la marca del dueño y la de la mudanza: el sermon no se muda a la cuenta anterior',
      ['@local_store_owner_uid', '@prep_by_account'],
      {marca: ANA, reclamo: BETO, migrada: null},
    ],
    [
      'control — solo falla la marca del dueño: la mudanza ya estaba marcada, no se mueve',
      ['@local_store_owner_uid'],
      {marca: ANA, reclamo: BETO, migrada: '1'},
    ],
  ])(
    'R9-665 — la Mesa escrita sin sesion con el reclamo sin llegar a la marca; %s',
    async (_caso, fallan, enDisco) => {
      const SERMON = JSON.stringify({
        'juan-3': {text: 'sermon escrito sin sesion', updatedAt: 5},
      });
      const mesaEn = async () =>
        (await AsyncStorage.getAllKeys())
          .filter(k => k.startsWith('@prep_notes'))
          .sort();
      prepAccount.__resetPrepAccountForTests();
      setItem.mockImplementation(
        async (k: string, v: string, ...rest: unknown[]) => {
          if (fallan.includes(k)) throw new Error('disco');
          return realSet(k, v, ...rest);
        },
      );
      // Beto links his account on Ana's store (he declines her notes), signs
      // out, and writes a sermon with no session, the way the stores do.
      let screen = launch();
      await rehydrate();
      await settle();
      const signIn = tapSignIn();
      await answer(screen, JUST_SIGN_IN);
      await act(async () => {
        await signIn;
      });
      await settle();
      await act(async () => {
        await app.auth!.signOut();
      });
      mockCurrentUser = {uid: 'anon-tras-beto', isAnonymous: true};
      await rehydrate();
      await settle();
      let escritaEn = '';
      await prepAccount.prepWrite(
        prepAccount.prepKey('@prep_notes'),
        async (key: string) => {
          escritaEn = key;
          await AsyncStorage.setItem(key, SERMON);
        },
      );
      const antes = {
        marca: await realGet(OWNER),
        reclamo: await realGet(`${OWNER}:claiming`),
        migrada: await realGet('@prep_by_account'),
      };
      // The process ends: the Mesa's module starts from scratch too.
      kill(screen);
      prepAccount.__resetPrepAccountForTests();

      setItem.mockImplementation(realSet);
      mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      // Sin R9-665, en el primer caso: `mesaEn: ['@prep_notes:ana-uid']`, y la
      // pantalla (que lee `@prep_notes`) la muestra vacia.
      expect({
        escritaEn, // CONTROL: sin sesion, a la Mesa «sin cuenta»
        antes, // CONTROL: lo que el disco dejo
        cuenta: account(screen), // CONTROL: sin sesion de cuenta
        mesaEn: await mesaEn(),
        laPantallaLee: await prepAccount.prepKey('@prep_notes'),
      }).toEqual({
        escritaEn: '@prep_notes',
        antes: enDisco,
        cuenta: 'anonymous',
        mesaEn: ['@prep_notes'],
        laPantallaLee: '@prep_notes',
      });
      prepAccount.__resetPrepAccountForTests();
    },
    30000,
  );

  // R9-158, fila 1 del revisor G (S192d) — la escritura del reclamo falla y
  // la de la marca NO. Las dos claves quedan distintas con la marca diciendo
  // al dueño de verdad: en el proceso siguiente el motor no nombra dueño. El
  // reclamo se reintenta una vez, despues de la marca (desde R9-664, tambien
  // si la marca fallo). Lo que se edita ahi sin sesion no se encolaba ni
  // subia; desde R9-664 queda retenido, y lo decide el «Migrar» de quien entre.
  describe('falla la escritura del reclamo y no la de la marca', () => {
    const CLAIM = `${OWNER}:claiming`;
    /** What the disk did with each write of the two keys. */
    let disco = {marcas: 0, rechazadas: 0, aceptadas: 0};

    /**
     * A disk that takes the marker and refuses the first `veces` writes of
     * the claim key.
     */
    function elDiscoRechazaElReclamo(veces: number) {
      setItem.mockImplementation(
        async (k: string, v: string, ...rest: unknown[]) => {
          if (k === CLAIM) {
            if (disco.rechazadas < veces) {
              disco.rechazadas += 1;
              throw new Error('disco');
            }
            disco.aceptadas += 1;
          }
          const written = await realSet(k, v, ...rest);
          if (k === OWNER) disco.marcas += 1;
          return written;
        },
      );
    }

    beforeEach(async () => {
      disco = {marcas: 0, rechazadas: 0, aceptadas: 0};
      // A phone that already ran this version with Ana: both keys say Ana.
      await AsyncStorage.setItem(CLAIM, ANA);
    });

    // Tres reclamos en el proceso: el del link, el de la sesion con cuenta
    // (R9-270) y el del cierre. Un reclamo bueno cualquiera deja las claves
    // iguales: sin el reintento hacian falta tres rechazos, uno por reclamo.
    it.each([
      [
        'tantas veces como reclamos hace el proceso: un reintento entra, las dos claves quedan iguales y el dueño se sabe',
        3,
        {
          disco: {marcas: 3, rechazadas: 3, aceptadas: 2},
          enDisco: {marca: BETO, reclamo: BETO},
          cuentaDeLaCola: BETO,
          enColaPara: [BETO],
          subeAlVolver: ['note-1'],
        },
      ],
      [
        // R9-664 (a) — era «queda el residual, falla cerrado»: cuentaDeLaCola
        // null, nada en cola y nada subia cuando Beto volvia, ni con «Migrar».
        'siempre, el reintento tambien: dueño desconocido, lo editado sin sesion se retiene y sube cuando el dueño vuelve y dice «Migrar»',
        Infinity,
        {
          disco: {marcas: 3, rechazadas: 6, aceptadas: 0},
          enDisco: {marca: BETO, reclamo: ANA},
          cuentaDeLaCola: '(unknown)',
          enColaPara: ['(unknown)'],
          subeAlVolver: ['note-1'],
        },
      ],
    ])(
      'el reclamo rechazado %s',
      async (_caso, veces, esperado) => {
        const {enDisco, enElProceso, cuentaDeLaCola, enColaPara} =
          await editaSinSesionEnElProcesoSiguiente(veces);

        // Beto comes back: his account exists by now, so the link collides.
        await vuelve(pantalla, BETO, MIGRATE);
        // Sin el reintento, el primer caso da lo del segundo: reclamo ANA (y
        // el disco ve tres escrituras del reclamo, no seis). Sin R9-664, el
        // segundo: cuentaDeLaCola null, nada en cola y nada sube.
        expect({
          disco: enElProceso, // CONTROL: tres reclamos, y lo que el disco hizo
          enDisco,
          cuentaDeLaCola,
          enColaPara,
          subeAlVolver: subidasA(BETO),
        }).toEqual(esperado);
      },
      30000,
    );

    /** The screen of the process `editaSinSesionEnElProcesoSiguiente` left. */
    let pantalla: Screen;
    const subidasA = (uid: string) =>
      mockPushes.filter(p => p.path === `users/${uid}/notes`).map(p => p.id);

    /** `uid`'s account exists (the link collides): it signs in, and answers
     *  `label` if it is asked. */
    async function vuelve(screen: Screen, uid: string, label: string) {
      mockLinkWithCredential.mockImplementationOnce(async () => {
        throw Object.assign(new Error('in use'), {
          code: 'auth/credential-already-in-use',
        });
      });
      mockSignInWithCredential.mockImplementationOnce(async () => {
        mockCurrentUser = {uid, isAnonymous: false};
        mockAuthListeners.forEach(l => l(mockCurrentUser));
        return {user: mockCurrentUser};
      });
      const signIn = tapSignIn();
      const asked = await answerIfAsked(screen, label);
      await act(async () => {
        await signIn;
      });
      await settle();
      return asked;
    }

    /**
     * Beto links his account on Ana's store with the disk refusing the claim
     * key `veces` times, signs out, and the process ends. In the next one,
     * signed out and with the disk healthy, `note-1` is edited.
     */
    async function editaSinSesionEnElProcesoSiguiente(veces: number) {
      elDiscoRechazaElReclamo(veces);
      // Beto links his account on Ana's store (he declines her notes), and
      // signs out: the store is his, and the marker says so.
      let screen = launch();
      await rehydrate();
      await settle();
      const primero = tapSignIn();
      await answer(screen, JUST_SIGN_IN);
      await act(async () => {
        await primero;
      });
      await settle();
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      const enDisco = {
        marca: await realGet(OWNER),
        reclamo: await realGet(CLAIM),
      };
      const enElProceso = {...disco};
      kill(screen);

      // The next process starts signed out, with the disk healthy, and a
      // note is edited there.
      setItem.mockImplementation(realSet);
      mockPushes.length = 0;
      mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      const cuentaDeLaCola = await app.engine!.queueAccount();
      const nota = {text: 'editada sin sesion', updatedAt: Date.now()};
      mockLocalNotes.set('note-1', nota);
      app.engine!.queueWrite('notes', 'note-1', nota);
      await settle();
      const enColaPara = app.engine!.__getQueueForTests().map(q => q.uid);
      pantalla = screen;
      return {enDisco, enElProceso, cuentaDeLaCola, enColaPara};
    }

    // R9-664 (a) — ninguna de las dos claves dice cual es la vieja: lo
    // retenido no es de la cuenta que la marca nombra ni de la del reclamo.
    // Lo decide la respuesta del inicio de sesion que sigue, que con el dueño
    // desconocido siempre pregunta.
    it.each([
      [
        'el dueño vuelve y dice «Solo iniciar sesion»: no sube, y deja de estar retenida',
        BETO,
        JUST_SIGN_IN,
        {beto: [], ana: []},
      ],
      [
        'otra cuenta, con su primer push ya hecho aqui, dice «Migrar»: la recibe porque lo eligio',
        ANA,
        MIGRATE,
        {beto: [], ana: ['note-1']},
      ],
      [
        'otra cuenta dice «Solo iniciar sesion»: no la recibe',
        ANA,
        JUST_SIGN_IN,
        {beto: [], ana: []},
      ],
    ])(
      'R9-664 (a) — lo retenido con el dueño desconocido: %s',
      async (_caso, uid, label, suben) => {
        // Ana's first push was made on this phone long ago: only what is
        // queued for her goes up, never the whole store again.
        await AsyncStorage.setItem(`@sync_first_push_done:${ANA}`, '2');
        const {enColaPara} = await editaSinSesionEnElProcesoSiguiente(Infinity);
        const asked = await vuelve(pantalla, uid, label);
        // Con «la marca nombra a la cuenta» en vez de la respuesta, Beto la
        // recibe aunque diga «Solo iniciar sesion». Sin soltar lo retenido al
        // arrancar, sigue en la cola a nombre de nadie.
        expect({
          retenida: enColaPara, // CONTROL: quedo retenida
          asked, // CONTROL: con el dueño desconocido se pregunta
          suben: {beto: subidasA(BETO), ana: subidasA(ANA)},
          enCola: app.engine!.__getQueueForTests().map(q => q.uid),
        }).toEqual({
          retenida: ['(unknown)'],
          asked: true,
          suben,
          enCola: [],
        });
      },
      30000,
    );

    it('R9-664 (a) — la sesion del dueño restaurada en el proceso siguiente (nadie contesto nada): lo retenido se suelta y no sube', async () => {
      const {enColaPara} = await editaSinSesionEnElProcesoSiguiente(Infinity);
      kill(pantalla);

      // The process ended with the note held. In the next one Firebase
      // restores Beto's session: no sign-in, so no question and no answer.
      mockPushes.length = 0;
      mockCurrentUser = {uid: BETO, isAnonymous: false};
      const screen = launch();
      await rehydrate();
      await settle();
      expect({
        retenida: enColaPara, // CONTROL
        cuenta: account(screen), // CONTROL: la sesion de Beto
        preguntando: screen.queryByText(JUST_SIGN_IN) !== null,
        suben: subidasA(BETO),
        enCola: app.engine!.__getQueueForTests().map(q => q.uid),
      }).toEqual({
        retenida: ['(unknown)'],
        cuenta: 'google',
        preguntando: false,
        suben: [],
        enCola: [],
      });
    }, 30000);

    it('un reintento que llega tarde no pisa el reclamo de la cuenta que entro despues', async () => {
      // Ana's session is restored. Her claim: the claim key is refused, and
      // the marker's write is taken by the disk but does not answer yet.
      let rechazadas = 0;
      let suelta!: () => void;
      const retenida = new Promise<void>(resolve => {
        suelta = resolve;
      });
      let retuvo = false;
      setItem.mockImplementation(
        async (k: string, v: string, ...rest: unknown[]) => {
          if (k === CLAIM && rechazadas === 0) {
            rechazadas += 1;
            throw new Error('disco');
          }
          const written = await realSet(k, v, ...rest);
          if (k === OWNER && !retuvo) {
            retuvo = true;
            await retenida;
          }
          return written;
        },
      );
      mockCurrentUser = {uid: ANA, isAnonymous: false};
      const screen = launch();
      await rehydrate();
      await settle();

      // Meanwhile she signs out, and Beto links his account (two claims of
      // their own, both on disk).
      await act(async () => {
        await app.auth!.signOut();
      });
      mockCurrentUser = {uid: BETO, isAnonymous: true};
      await rehydrate();
      const signIn = tapSignIn();
      await answer(screen, JUST_SIGN_IN);
      await act(async () => {
        await signIn;
      });
      await settle();
      const antes = {
        marca: await realGet(OWNER),
        reclamo: await realGet(CLAIM),
      };

      // Ana's write answers now: her claim is not the latest any more.
      await act(async () => {
        suelta();
      });
      await settle();
      // Con el reintento sin mirar si el reclamo sigue siendo el ultimo:
      // reclamo ANA, y las dos claves quedan distintas.
      expect({
        rechazadas, // CONTROL: el reclamo de Ana no entro
        retuvo, // CONTROL: su marca quedo sin contestar
        antes, // CONTROL: los reclamos de Beto llegaron al disco
        despues: {
          marca: await realGet(OWNER),
          reclamo: await realGet(CLAIM),
        },
      }).toEqual({
        rechazadas: 1,
        retuvo: true,
        antes: {marca: BETO, reclamo: BETO},
        despues: {marca: BETO, reclamo: BETO},
      });
    }, 30000);
  });

  // R9-158, lo residual — con el dueño sin poder saberse se le pregunta
  // tambien al dueño legitimo, y el texto hablaba de «una cuenta de Google ya
  // registrada» sin decir que «Solo iniciar sesion» deja sus datos sin subir.
  describe('el texto de la pregunta', () => {
    const PROPIO = /No pudimos comprobar de qué cuenta son los datos/;
    const AVISA = /se quedan en este dispositivo y no se suben a esa cuenta/;
    const DE_SIEMPRE = /Encontramos una cuenta de Google ya registrada/;

    /** The question's text, read while it is open; then «Solo iniciar sesión». */
    async function textoDeLaPregunta(screen: Screen) {
      const signIn = tapSignIn();
      const asked = await waitFor(() => screen.getByText(JUST_SIGN_IN)).then(
        () => true,
        () => false,
      );
      const texto = {
        asked,
        propio: screen.queryByText(PROPIO) !== null,
        avisa: screen.queryByText(AVISA) !== null,
        deSiempre: screen.queryByText(DE_SIEMPRE) !== null,
      };
      if (asked) await answer(screen, JUST_SIGN_IN);
      await act(async () => {
        await signIn;
      });
      await settle();
      return texto;
    }

    it.each([
      ['la marca ilegible', () => markerUnreadable()],
      [
        'un reclamo de otro proceso que no llego a la marca',
        () => AsyncStorage.setItem(`${OWNER}:claiming`, 'otra-cuenta'),
      ],
    ])(
      '%s: el texto propio, que no nombra una cuenta ya registrada y dice que hace «Solo iniciar sesion»',
      async (_caso, arm) => {
        // The rightful owner's first sign-in: the store was never claimed.
        await AsyncStorage.removeItem(OWNER);
        await arm();
        const screen = launch();
        await rehydrate();

        // Sin el texto propio: propio y avisa false, deSiempre true.
        expect(await textoDeLaPregunta(screen)).toEqual({
          asked: true,
          propio: true,
          avisa: true,
          deSiempre: false,
        });
        expect(account(screen)).toBe('google');
      },
    );

    it('control — una marca de antes (sin la clave del reclamo) que nombra a otra cuenta: el texto de siempre', async () => {
      // The harness's own start: Ana's marker, written by a version with no
      // claim key.
      const screen = launch();
      await rehydrate();

      expect({
        reclamo: await AsyncStorage.getItem(`${OWNER}:claiming`), // CONTROL
        ...(await textoDeLaPregunta(screen)),
      }).toEqual({
        reclamo: null,
        asked: true,
        propio: false,
        avisa: false,
        deSiempre: true,
      });
    });

    it('control — el reclamo que falla es el de la cuenta que la marca ya nombra: su dueño sigue sabido, el texto de siempre', async () => {
      // Ana's session is restored and her claim fails; the marker already
      // says Ana. She signs out, and signs in again in the same process.
      claimsFail();
      mockCurrentUser = {uid: ANA, isAnonymous: false};
      const screen = launch();
      await rehydrate();
      await settle();
      await act(async () => {
        await app.auth!.signOut();
      });
      mockCurrentUser = {uid: 'anon-de-ana', isAnonymous: true};
      await rehydrate();
      expect(account(screen)).toBe('anonymous');

      // Sin `failedFor`: propio true (dueño desconocido por un reclamo que no
      // cambiaba nada).
      expect({
        reclamosFallidos: failedClaims >= 2, // CONTROL
        enLaMarca: await realGet(OWNER), // CONTROL
        ...(await textoDeLaPregunta(screen)),
      }).toEqual({
        reclamosFallidos: true,
        enLaMarca: ANA,
        asked: true,
        propio: false,
        avisa: false,
        deSiempre: true,
      });
    });
  });
});

// R9-268 — a una cuenta que ya hizo su primer push en este telefono se le
// preguntaba «¿Migrar?» cada vez que volvia, y «Migrar» no subia nada (el
// bulk push corre una vez por cuenta). Decidido en la 192: no se le pregunta;
// se le dice que los datos locales no se suman. Cual cuenta va a entrar no se
// sabe antes del inicio de sesion (el uid llega despues): se sabe la cuenta
// de Google, y con que uid entro aqui antes.
describe('R9-268 — a una cuenta que ya subio lo suyo en este telefono no se le pregunta', () => {
  const OWNER = '@local_store_owner_uid';
  const CUENTAS = '@auth_google_account_uids';
  const NO_SE_SUMAN = /no se suman a la tuya/;
  const subidasA = (uid: string) =>
    mockPushes.filter(p => p.path === `users/${uid}/notes`).map(p => p.id);
  const enCola = () => app.engine!.__getQueueForTests().map(q => q.uid);

  beforeEach(() => {
    mockLinkWithCredential.mockReset();
    mockLinkWithCredential.mockImplementation(async user => {
      user.isAnonymous = false;
      return {user};
    });
    mockSignInWithCredential.mockReset();
    mockSignInWithCredential.mockImplementation(async () => ({
      user: mockCurrentUser,
    }));
  });

  /**
   * Beto's first sign-in on this phone, with nobody's store: nothing is asked,
   * his 12 notes go up (the flag says `'2'`), and he signs out. The process
   * ends, and the next one starts signed out.
   */
  async function betoYaSubioLoSuyo(): Promise<Screen> {
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    kill(screen);
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    const siguiente = launch();
    await rehydrate();
    await settle();
    return siguiente;
  }

  /** A note edited with no session, the way a screen does it; and a sermon
   *  in the Mesa «sin cuenta», which follows a sign-in that keeps the data. */
  async function editaSinSesion(id: string) {
    const nota = {text: 'editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set(id, nota);
    app.engine!.queueWrite('notes', id, nota);
    await AsyncStorage.setItem(
      '@prep_notes',
      JSON.stringify({'juan-3': {text: 'sermon sin sesion', updatedAt: 5}}),
    );
    await settle();
  }
  const mesaEn = async () =>
    (await AsyncStorage.getAllKeys())
      .filter(k => k.startsWith('@prep_notes'))
      .sort();

  /**
   * The Google account signs in and ends up as `uid`: by a link that collides
   * (the account exists) or, with `nueva`, by a link that goes through (it
   * does not exist any more: `uid` is the anonymous one). Says what came up
   * on the way, answering the question with `label` and the notice with OK.
   */
  async function entra(
    screen: Screen,
    uid: string,
    {label = JUST_SIGN_IN, nueva = false} = {},
  ) {
    if (!nueva) {
      mockLinkWithCredential.mockImplementationOnce(async () => {
        throw Object.assign(new Error('in use'), {
          code: 'auth/credential-already-in-use',
        });
      });
      mockSignInWithCredential.mockImplementationOnce(async () => {
        mockCurrentUser = {uid, isAnonymous: false};
        mockAuthListeners.forEach(l => l(mockCurrentUser));
        return {user: mockCurrentUser};
      });
    }
    const signIn = tapSignIn();
    signIn.catch(() => {});
    // To its dialog, or to the end if it shows none.
    await settle();
    const pregunta = screen.queryByText(JUST_SIGN_IN) !== null;
    const aviso = screen.queryByText(NO_SE_SUMAN) !== null;
    const unSoloBoton = aviso && screen.queryByText(MIGRATE) === null;
    const texto = pregunta
      ? [
          /No pudimos comprobar de qué cuenta son los datos/,
          /Si esa cuenta ya se usó en este dispositivo, solo se suben los cambios hechos sin sesión/,
        ].map(t => screen.queryByText(t) !== null)
      : [];
    if (pregunta) await answer(screen, label);
    if (aviso) await answer(screen, 'OK');
    await act(async () => {
      await signIn;
    });
    await settle();
    return {pregunta, aviso, unSoloBoton, texto};
  }

  it('el dueño que vuelve: ni pregunta ni aviso, y lo que edito sin sesion sigue subiendo (solo eso)', async () => {
    const screen = await betoYaSubioLoSuyo();
    const antes = {
      subidas: subidasA(BETO).length,
      flag: await bulkPushFlag(BETO),
      dueno: await storeOwner(),
      cuentas: JSON.parse((await AsyncStorage.getItem(CUENTAS)) ?? 'null'),
    };
    mockPushes.length = 0;
    await editaSinSesion('note-1');
    const visto = await entra(screen, BETO);
    // Sin R9-268: `pregunta: true` (se le pregunta a quien vuelve a lo suyo).
    expect({
      antes, // CONTROL: su primer push, y lo que quedo en disco
      visto,
      cuenta: account(screen),
      suben: subidasA(BETO),
      flag: await bulkPushFlag(BETO),
      mesaEn: await mesaEn(), // lo suyo escrito sin sesion va con el
    }).toEqual({
      antes: {
        subidas: 12,
        flag: '2',
        dueno: BETO,
        cuentas: {'g-beto': BETO},
      },
      visto: {pregunta: false, aviso: false, unSoloBoton: false, texto: []},
      cuenta: 'google',
      suben: ['note-1'],
      flag: '2',
      mesaEn: [`@prep_notes:${BETO}`],
    });
  }, 30000);

  it('el almacen de nadie (la marca nunca se escribio): tampoco se le pregunta, y nada vuelve a subir', async () => {
    let screen = await betoYaSubioLoSuyo();
    await AsyncStorage.removeItem(OWNER);
    await AsyncStorage.removeItem(`${OWNER}:claiming`);
    kill(screen);
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    mockPushes.length = 0;
    const visto = await entra(screen, BETO);
    // Sin R9-268 en la pregunta propia de la colision: `pregunta: true`.
    expect({
      visto,
      cuenta: account(screen),
      suben: subidasA(BETO),
      flag: await bulkPushFlag(BETO),
    }).toEqual({
      visto: {pregunta: false, aviso: false, unSoloBoton: false, texto: []},
      cuenta: 'google',
      suben: [],
      flag: '2',
    });
  }, 30000);

  it('un intento que falla (el link, por la red) no deja armado el skip de la cuenta esperada: el «Migrar» de la que entra despues sube', async () => {
    const screen = await betoYaSubioLoSuyo();
    mockPushes.length = 0;
    mockLinkWithCredential.mockRejectedValueOnce(
      Object.assign(new Error('network'), {
        code: 'auth/network-request-failed',
      }),
    );
    const fallido = tapSignIn();
    await expect(fallido).rejects.toMatchObject({
      code: 'auth/network-request-failed',
    });
    await settle();
    // Another person, with a Google account never seen here: asked (the store
    // is Beto's), says «Migrar», and the link goes through.
    mockGoogleId = 'g-de-otro';
    const visto = await entra(screen, 'anon-siguiente', {
      label: MIGRATE,
      nueva: true,
    });
    // Con el skip del intento fallido armado: lo toma esta cuenta, `suben: 0`.
    expect({
      pregunta: visto.pregunta,
      suben: subidasA('anon-siguiente').length,
      flag: await bulkPushFlag('anon-siguiente'),
    }).toEqual({pregunta: true, suben: 12, flag: '2'});
  }, 30000);

  it('otra cuenta que ya subio lo suyo aqui, sobre el almacen de Ana: no se le pregunta, se le dice que no se suman, y no sube nada', async () => {
    let screen = await betoYaSubioLoSuyo();
    // Since then the phone was Ana's: the store is hers, and she edits a note
    // signed out (it waits for her). R9-740 — she signed in after Beto: the
    // last account in is hers.
    await AsyncStorage.setItem(OWNER, ANA);
    await AsyncStorage.setItem(`${OWNER}:claiming`, ANA);
    await AsyncStorage.setItem('@auth_last_account_uid', ANA);
    kill(screen);
    mockCurrentUser = {uid: 'anon-de-ana', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    mockPushes.length = 0;
    await editaSinSesion('note-1');
    const visto = await entra(screen, BETO);
    // Sin R9-268: `pregunta: true, aviso: false`.
    expect({
      visto,
      cuenta: account(screen),
      suben: subidasA(BETO),
      flag: await bulkPushFlag(BETO),
      enCola: enCola(), // lo de Ana sigue esperandola
      mesaEn: await mesaEn(), // y la Mesa «sin cuenta» no se va con Beto
    }).toEqual({
      visto: {pregunta: false, aviso: true, unSoloBoton: true, texto: []},
      cuenta: 'google',
      suben: [],
      flag: 'skip',
      enCola: [ANA],
      mesaEn: ['@prep_notes'],
    });
  }, 30000);

  // S193 (revisor I, hallazgo 5) — la rama de la colision vuelve a contar lo
  // local cuando la cuenta de antes del link no pudo correr, y tiraba el
  // `true` de `insteadOfAsking()`: a Beto se le decia «no se suman» y las
  // notas de Ana subian igual. Latente: `exportLocalData` no lanza hoy
  // (atrapa por coleccion), asi que el rechazo se fuerza aqui.
  it.each([
    ['la primera cuenta de lo local falla y la de la colision no', true, 2],
    ['CONTROL: no falla ninguna', false, 1],
  ])(
    'otra cuenta que ya subio lo suyo aqui, sobre el almacen de Ana; %s: se le dice que no se suman, y no sube nada',
    async (_caso, falla, cuentas) => {
      let screen = await betoYaSubioLoSuyo();
      await AsyncStorage.setItem(OWNER, ANA);
      await AsyncStorage.setItem(`${OWNER}:claiming`, ANA);
      // R9-740 — as above: Ana is the last account in.
      await AsyncStorage.setItem('@auth_last_account_uid', ANA);
      // Beto dejo una lista de reintento de su primer push (R9-257): sin el
      // skip, por ella suben las filas del almacen (las de Ana).
      const REINTENTO = `@sync_first_push_retry:${BETO}`;
      await AsyncStorage.setItem(REINTENTO, JSON.stringify(['notes']));
      kill(screen);
      mockCurrentUser = {uid: 'anon-de-ana', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      mockPushes.length = 0;
      await editaSinSesion('note-1');
      const engine = app.engine! as unknown as {
        exportLocalData: () => Promise<unknown>;
      };
      const real = engine.exportLocalData.bind(engine);
      let llamadas = 0;
      engine.exportLocalData = async () => {
        llamadas += 1;
        if (falla && llamadas === 1) throw new Error('no se pudo contar');
        return real();
      };
      const visto = await entra(screen, BETO);
      engine.exportLocalData = real;
      // Sin usar lo que `insteadOfAsking()` devuelve: el mismo aviso, y
      // `suben` las 12 notas, `flag: '2'`, `reintento: null` y la Mesa en
      // `@prep_notes:<Beto>`.
      expect({
        llamadas,
        visto,
        suben: subidasA(BETO),
        flag: await bulkPushFlag(BETO),
        reintento: await AsyncStorage.getItem(REINTENTO),
        enCola: enCola(),
        mesaEn: await mesaEn(),
      }).toEqual({
        llamadas: cuentas, // CONTROL: la que fallo, y la de la colision
        visto: {pregunta: false, aviso: true, unSoloBoton: true, texto: []},
        suben: [],
        flag: 'skip',
        reintento: '["notes"]',
        enCola: [ANA],
        mesaEn: ['@prep_notes'],
      });
    },
    30000,
  );

  // R9-704 (S193, revisor I2) — la otra rama de ese mismo `if`: en la colision
  // `insteadOfAsking()` da `false` cuando el almacen es de la cuenta esperada
  // o de nadie, y entonces NO se salta nada. Saltar siempre (la mutacion a2)
  // dejaba todo verde: al dueño que vuelve se le iba su Mesa «sin cuenta», y
  // si su `start()` corre antes de que el inicio de sesion vuelva (el evento
  // de auth llega primero), `'skip'` sobre su `'2'` y su lista de reintento
  // (R9-257) sin subir.
  const DE_NADIE = 'el almacen de nadie';
  const PROPIO = 'el almacen propio, y la primera cuenta de lo local falla';
  const DESPUES = 'la sesion arranca cuando el inicio de sesion ya volvio';
  const ANTES = 'la sesion arranca ANTES de que el inicio de sesion vuelva';
  it.each([
    [DE_NADIE, DESPUES, 'deNadie' as const, false, 1],
    [DE_NADIE, ANTES, 'deNadie' as const, true, 1],
    [PROPIO, DESPUES, 'propio' as const, false, 2],
    [PROPIO, ANTES, 'propio' as const, true, 2],
  ])(
    'R9-704: el dueño que vuelve por la colision, con %s, y %s: no se le salta nada (el flag sigue en 2, su lista de reintento sube y la Mesa «sin cuenta» va con el)',
    async (_caso, _orden, almacen, arrancaAntes, cuentas) => {
      let screen = await betoYaSubioLoSuyo();
      if (almacen === 'deNadie') {
        await AsyncStorage.removeItem(OWNER);
        await AsyncStorage.removeItem(`${OWNER}:claiming`);
      }
      // Beto dejo una lista de reintento de su primer push (R9-257): la
      // coleccion sube en su `start()` siguiente, si el bulk push no se salta.
      const REINTENTO = `@sync_first_push_retry:${BETO}`;
      await AsyncStorage.setItem(REINTENTO, JSON.stringify(['notes']));
      kill(screen);
      mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      const antes = {
        flag: await bulkPushFlag(BETO),
        dueno: await storeOwner(),
      };
      mockPushes.length = 0;
      await editaSinSesion('note-1');
      // Con el almacen propio la pregunta de antes del link ya contesta (y la
      // colision no vuelve a contar): solo si esa cuenta no pudo correr llega
      // la colision a su propio `insteadOfAsking()`.
      const engine = app.engine! as unknown as {
        exportLocalData: () => Promise<unknown>;
      };
      const real = engine.exportLocalData.bind(engine);
      let llamadas = 0;
      engine.exportLocalData = async () => {
        llamadas += 1;
        if (almacen === 'propio' && llamadas === 1) {
          throw new Error('no se pudo contar');
        }
        return real();
      };
      // El evento de auth de `signInWithCredential` es el que arranca el
      // motor. En el segundo orden la promesa del inicio de sesion vuelve
      // recien cuando ese `start()` ya paso por su bulk push (consumio la
      // lista, o escribio el skip): va primero que el de `entra`.
      let elPushCorrioAntes: boolean | null = null;
      if (arrancaAntes) {
        const corrio = async () =>
          (await AsyncStorage.getItem(REINTENTO)) === null ||
          (await bulkPushFlag(BETO)) === 'skip';
        mockSignInWithCredential.mockImplementationOnce(async () => {
          mockCurrentUser = {uid: BETO, isAnonymous: false};
          mockAuthListeners.forEach(l => l(mockCurrentUser));
          for (let i = 0; i < 200 && !(await corrio()); i++) {
            await new Promise(resolve => setImmediate(resolve));
          }
          elPushCorrioAntes = await corrio();
          return {user: mockCurrentUser};
        });
      }
      const visto = await entra(screen, BETO);
      engine.exportLocalData = real;
      const todas = Array.from({length: 12}, (_, i) => `note-${i + 1}`).sort();
      // Con «saltar siempre» (a2): `mesaEn: ['@prep_notes']` en los cuatro, y
      // con la sesion arrancada antes, ademas `flag: 'skip'`, `reintento:
      // '["notes"]'` y `suben` sin las filas de la lista.
      expect({
        antes,
        llamadas,
        elPushCorrioAntes,
        visto,
        cuenta: account(screen),
        suben: [...new Set(subidasA(BETO))].sort(),
        flag: await bulkPushFlag(BETO),
        reintento: await AsyncStorage.getItem(REINTENTO),
        mesaEn: await mesaEn(),
      }).toEqual({
        // CONTROL: su primer push ya estaba hecho, y de quien es el almacen.
        antes: {flag: '2', dueno: almacen === 'propio' ? BETO : null},
        // CONTROL: la colision conto lo local ella misma (llego a su `if`).
        llamadas: cuentas,
        // CONTROL: el orden que el caso dice.
        elPushCorrioAntes: arrancaAntes ? true : null,
        visto: {pregunta: false, aviso: false, unSoloBoton: false, texto: []},
        cuenta: 'google',
        suben: todas,
        flag: '2',
        reintento: null,
        mesaEn: [`@prep_notes:${BETO}`],
      });
    },
    30000,
  );

  it.each([
    [
      'el link choca y entra OTRA cuenta (la borraron en otro telefono y la hicieron de nuevo)',
      'beto-rehecho',
      false,
    ],
    [
      'el link pasa: la cuenta ya no existia, y la nueva es la anonima',
      'anon-siguiente',
      true,
    ],
  ])(
    'no se pregunto porque se esperaba a la cuenta de antes, y %s: su bulk push se salta',
    async (_caso, uid, nueva) => {
      const screen = await betoYaSubioLoSuyo();
      mockPushes.length = 0;
      await editaSinSesion('note-1');
      const visto = await entra(screen, uid, {nueva});
      // Sin la guarda (`except`): las 12 notas suben a una cuenta a la que
      // nadie le pregunto.
      expect({
        visto,
        cuenta: account(screen),
        suben: subidasA(uid),
        flag: await bulkPushFlag(uid),
        flagDeAntes: await bulkPushFlag(BETO),
        mesaEn: await mesaEn(), // tampoco se lleva la Mesa «sin cuenta»
      }).toEqual({
        visto: {pregunta: false, aviso: false, unSoloBoton: false, texto: []},
        cuenta: 'google',
        suben: [],
        flag: 'skip',
        flagDeAntes: '2',
        mesaEn: ['@prep_notes'],
      });
    },
    30000,
  );

  it('con el dueño sin poder saberse se le pregunta igual, el texto dice que solo sube lo editado sin sesion, y «Migrar» sube eso', async () => {
    let screen = await betoYaSubioLoSuyo();
    // A claim of another account never reached the marker: the keys are apart.
    await AsyncStorage.setItem(`${OWNER}:claiming`, 'otra-cuenta');
    kill(screen);
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    mockPushes.length = 0;
    await editaSinSesion('note-1');
    const retenida = enCola();
    const visto = await entra(screen, BETO, {label: MIGRATE});
    // Sin preguntar tambien ahi: lo retenido se suelta y `note-1` no sube.
    expect({retenida, visto, suben: subidasA(BETO)}).toEqual({
      retenida: ['(unknown)'],
      visto: {
        pregunta: true,
        aviso: false,
        unSoloBoton: false,
        texto: [true, true],
      },
      suben: ['note-1'],
    });
  }, 30000);

  it('una cuenta de Google que nunca entro aqui, o un resultado sin su id: se pregunta como siempre', async () => {
    const screen = await betoYaSubioLoSuyo();
    mockGoogleId = 'g-de-otro';
    const otra = await entra(screen, BETO_EXISTING);
    await act(async () => {
      await app.auth!.signOut();
    });
    mockCurrentUser = {uid: 'anon-otra-vez', isAnonymous: true};
    await rehydrate();
    await settle();
    const cuentas = JSON.parse((await AsyncStorage.getItem(CUENTAS)) ?? 'null');
    mockGoogleId = null;
    const sinId = await entra(screen, BETO);
    expect({otra: otra.pregunta, sinId: sinId.pregunta, cuentas}).toEqual({
      otra: true,
      sinId: true,
      // La que entro por la colision queda anotada tambien.
      cuentas: {'g-beto': BETO, 'g-de-otro': BETO_EXISTING},
    });
  }, 30000);

  // Los dos idiomas dicen lo mismo: lo que el dialogo muestra arriba es el
  // español (el idioma del arnes); el ingles se lee de la misma tabla.
  it('los textos, en español y en ingles: el dueño desconocido ya no promete migrar todo, y el aviso dice que no se suman', () => {
    const frases = (lang: 'es' | 'en') => {
      const c = translations[lang].conflicts;
      return {
        soloLoEditadoSinSesion: (lang === 'es'
          ? /Si esa cuenta ya se usó en este dispositivo, solo se suben los cambios hechos sin sesión\./
          : /If that account was already used on this device, only the changes made while signed out are uploaded\./
        ).test(c.migrationBodyUnknownOwner),
        yaSeUso: (lang === 'es'
          ? /^Esta cuenta ya se usó en este dispositivo\./
          : /^This account was already used on this device\./
        ).test(c.migrationNotAddedBody),
        noSeSuman: (lang === 'es'
          ? /no se suman a la tuya: se quedan en este dispositivo\.$/
          : /is not added to yours: it stays on this device\.$/
        ).test(c.migrationNotAddedBody),
        titulo: c.migrationNotAddedTitle.length > 0,
      };
    };
    const todo = {
      soloLoEditadoSinSesion: true,
      yaSeUso: true,
      noSeSuman: true,
      titulo: true,
    };
    expect({es: frases('es'), en: frases('en')}).toEqual({es: todo, en: todo});
  });

  it('borrar la cuenta olvida con que uid entro su cuenta de Google', async () => {
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    const antes = JSON.parse((await AsyncStorage.getItem(CUENTAS)) ?? 'null');
    await act(async () => {
      await app.auth!.deleteAccount();
    });
    await settle();
    // Sin olvidarla: al volver a entrar (una cuenta nueva) se la tomaba por la
    // borrada, y no se le preguntaba.
    expect({
      antes,
      despues: JSON.parse((await AsyncStorage.getItem(CUENTAS)) ?? 'null'),
      dueno: await storeOwner(),
    }).toEqual({antes: {'g-beto': BETO}, despues: {}, dueno: '(deleted)'});
    screen.unmount();
  }, 30000);
});
