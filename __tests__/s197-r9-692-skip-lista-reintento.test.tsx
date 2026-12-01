/**
 * R9-692 — the skip of «Solo iniciar sesión» and the bulk push retry list.
 *
 * The skip lives in the hand-off between the auth provider and the engine, so
 * both are REAL here, as in the S195 probe that measured it (carril C9):
 * AuthProvider, SyncEngineProvider and SyncEngine. Only the native edges are
 * stubbed: Firebase Auth, Google Sign-In, Firestore (every `doc().set()` is
 * recorded as a push), NetInfo, and the adapter registry (one in-memory
 * "notes" adapter whose `pullAllLocal` can be made to fail, R9-257).
 * AsyncStorage stands in for the disk, so it survives a kill. The harness is
 * the one of `AuthContextLinkPromptColdStart.test.tsx`.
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
/** SONDA R9-692: la lectura de la coleccion falla (R9-257). */
let mockPullFalla = false;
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
      pullAllLocal: async () => {
        if (mockPullFalla) throw new Error('no se pudo leer');
        return Array.from(mockLocalNotes, ([id, data]) => ({id, data}));
      },
    });
  },
}));

import {logger} from '../src/lib/utils/logger';
import {LanguageProvider} from '../src/hooks/useLanguage';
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
/** Beto's account: his first sign-in links the anonymous uid, and he comes
 *  back to it through the collision. */
const BETO = 'anon-beto';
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

const bulkPushFlag = (uid: string) =>
  AsyncStorage.getItem(`@sync_first_push_done:${uid}`);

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

// R9-692 — «Solo iniciar sesión» (o el aviso «no se suman») deja un skip, y el
// skip escrito sobre el `'2'` del dueño dejaba su lista de reintento (R9-257)
// en disco sin leerse nunca: 10 de 12 notas suyas no subían si no se editaban
// (medido en la S195, carril C9). Decidido (delegación de Victor): el skip es
// «no subir lo local de antes»; no anula lo que esa misma cuenta ya aceptó
// subir. La lista sube si el almacén era de esa cuenta cuando se pidió el
// skip; si era de otra o no se sabe, no sube nada y la lista se queda.

describe('R9-692 — el skip y la lista de reintento del primer push', () => {
  const OWNER = '@local_store_owner_uid';
  const CUENTAS = '@auth_google_account_uids';
  const REINTENTO = `@sync_first_push_retry:${BETO}`;
  const CARLA = 'carla-google-uid';
  const NO_SE_SUMAN = /no se suman a la tuya/;
  const TODAS = Array.from({length: 12}, (_, i) => `note-${i + 1}`);
  const num = (id: string) => Number(id.split('-')[1]);
  const unicas = (ids: string[]) =>
    [...new Set(ids)].sort((a, b) => num(a) - num(b));
  const subidasA = (uid: string, desde = 0) =>
    unicas(
      mockPushes
        .slice(desde)
        .filter(p => p.path === `users/${uid}/notes`)
        .map(p => p.id),
    );
  const disco = async () => ({
    flag: await bulkPushFlag(BETO),
    reintento: await AsyncStorage.getItem(REINTENTO),
  });

  beforeEach(() => {
    mockPullFalla = false;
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

  /** La cuenta de Google entra por la colisión y termina siendo `uid`. */
  async function entra(screen: Screen, uid: string, label: string) {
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
    signIn.catch(() => {});
    await settle();
    const pregunta = screen.queryByText(JUST_SIGN_IN) !== null;
    const aviso = screen.queryByText(NO_SE_SUMAN) !== null;
    if (pregunta) await answer(screen, label);
    if (aviso) await answer(screen, 'OK');
    await act(async () => {
      await signIn;
    });
    await settle();
    return pregunta ? label : aviso ? 'aviso' : 'nada';
  }

  /** Una cuenta de Google nueva: el link de la sesión anónima sale bien. Si
   *  se le pregunta, responde `label`. */
  async function nueva(screen: Screen, label: string = JUST_SIGN_IN) {
    const signIn = tapSignIn();
    signIn.catch(() => {});
    await settle();
    const pregunta = screen.queryByText(JUST_SIGN_IN) !== null;
    if (pregunta) await answer(screen, label);
    await act(async () => {
      await signIn;
    });
    await settle();
    return pregunta ? label : 'nada';
  }

  type Caso = {
    almacen: 'propio' | 'desconocido' | 'deAna' | 'borrado';
    reconocido: boolean;
    respuesta: string;
    cuentaFalla?: boolean;
    /** La colección tampoco se puede leer en el start que toma el skip. */
    vuelveAFallar?: boolean;
  };

  /** El escenario de la sonda de la S195: el primer push de Beto deja
   *  `["notes"]`; sin sesión edita note-1; vuelve por la colisión; y un
   *  arranque en frío con su sesión. */
  async function corre(caso: Caso) {
    // 1. El primer push de Beto (almacén de nadie): `notes` no se puede leer.
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    let screen = launch();
    await rehydrate();
    await settle();
    mockPullFalla = true;
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    mockPullFalla = false;
    // CONTROL: el escenario es el que se dice.
    expect({...(await disco()), subidas: subidasA(BETO).length}).toEqual({
      flag: '2',
      reintento: '["notes"]',
      subidas: 0,
    });
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    kill(screen);
    mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();

    // 2. Sin sesión, Beto edita note-1: espera en la cola a su nombre.
    const n1 = {text: 'note-1 editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set('note-1', n1);
    app.engine!.queueWrite('notes', 'note-1', n1);
    await settle();

    // 3. De quién es el almacén cuando Beto vuelve.
    if (caso.almacen === 'desconocido') {
      await AsyncStorage.setItem(`${OWNER}:claiming`, 'otra-cuenta');
    }
    if (caso.almacen === 'deAna') {
      await AsyncStorage.setItem(OWNER, ANA);
      await AsyncStorage.setItem(`${OWNER}:claiming`, ANA);
      // R9-740 — the two keys on Ana after Beto signed in: Ana signed in
      // after him, and she is the last account in (`ULTIMA`, below).
      await AsyncStorage.setItem('@auth_last_account_uid', ANA);
    }
    if (caso.almacen === 'borrado') {
      // En el MISMO proceso: entra Carla (no migra), borra su cuenta.
      mockGoogleId = 'g-carla';
      await entra(screen, CARLA, JUST_SIGN_IN);
      await act(async () => {
        await app.auth!.deleteAccount();
      });
      await settle();
      mockCurrentUser = {uid: 'anon-tras-borrar', isAnonymous: true};
      await rehydrate();
      await settle();
      mockGoogleId = 'g-beto';
    } else {
      kill(screen);
      mockCurrentUser = {uid: 'anon-siguiente', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
    }
    if (!caso.reconocido) await AsyncStorage.removeItem(CUENTAS);

    // 4. Beto vuelve (la colisión: su cuenta existe).
    const marca = mockPushes.length;
    const engine = app.engine! as unknown as {
      exportLocalData: () => Promise<unknown>;
    };
    const real = engine.exportLocalData.bind(engine);
    if (caso.cuentaFalla) {
      engine.exportLocalData = async () => {
        throw new Error('no se pudo contar');
      };
    }
    if (caso.vuelveAFallar) mockPullFalla = true;
    const visto = await entra(screen, BETO, caso.respuesta);
    mockPullFalla = false;
    engine.exportLocalData = real;
    const alEntrar = {visto, ...(await disco()), suben: subidasA(BETO, marca)};

    // 5. El `start()` siguiente: un arranque en frío con la sesión de Beto.
    kill(screen);
    mockCurrentUser = {uid: BETO, isAnonymous: false};
    const marca2 = mockPushes.length;
    screen = launch();
    await rehydrate();
    await settle();
    const startSiguiente = {...(await disco()), suben: subidasA(BETO, marca2)};
    screen.unmount();
    return {alEntrar, startSiguiente};
  }

  // Lo del dueño: la lista sube al entrar, y el flag sigue en '2'.
  it.each([
    [
      'D2: el dueño no reconocido, con el almacén propio, responde «Solo iniciar sesión»',
      {almacen: 'propio', reconocido: false, respuesta: JUST_SIGN_IN},
      JUST_SIGN_IN,
    ],
    [
      'D1 (control, R9-268): el dueño reconocido, con el almacén propio; no se le pregunta',
      {almacen: 'propio', reconocido: true, respuesta: JUST_SIGN_IN},
      'nada',
    ],
    [
      'D3 (control): el dueño no reconocido, con el almacén propio, responde «Migrar»',
      {almacen: 'propio', reconocido: false, respuesta: MIGRATE},
      MIGRATE,
    ],
  ] as const)(
    '%s: su lista de reintento sube al entrar (las 12), el flag sigue en 2 y no queda lista',
    async (_caso, caso, visto) => {
      // Con el bug, en D2: `flag: 'skip'`, `reintento: '["notes"]'` y solo
      // sube note-1 (la de la cola); note-2..12 no suben nunca.
      expect(await corre(caso)).toEqual({
        alEntrar: {visto, flag: '2', reintento: null, suben: TODAS},
        startSiguiente: {flag: '2', reintento: null, suben: []},
      });
    },
    60000,
  );

  it('D2, y la colección tampoco se puede leer en ese start: la lista se queda con el flag en 2 y sube en el start siguiente', async () => {
    // Con el skip escrito (`'skip'`), el start siguiente tampoco la leería.
    expect(
      await corre({
        almacen: 'propio',
        reconocido: false,
        respuesta: JUST_SIGN_IN,
        vuelveAFallar: true,
      }),
    ).toEqual({
      alEntrar: {
        visto: JUST_SIGN_IN,
        flag: '2',
        reintento: '["notes"]',
        suben: ['note-1'],
      },
      startSiguiente: {flag: '2', reintento: null, suben: TODAS},
    });
  }, 60000);

  // Lo de otra cuenta, o de un dueño que no se sabe: no sube nada más que lo
  // que Beto editó sin sesión (en la cola a su nombre), y la lista se queda.
  it.each([
    [
      'D4: el dueño del almacén no se sabe (otro reclamo en curso); «Solo iniciar sesión»',
      {almacen: 'desconocido', reconocido: true, respuesta: JUST_SIGN_IN},
      JUST_SIGN_IN,
    ],
    [
      'O1: el almacén es de Ana; la cuenta reconocida recibe el aviso «no se suman»',
      {almacen: 'deAna', reconocido: true, respuesta: JUST_SIGN_IN},
      'aviso',
    ],
    [
      'O2: el almacén es de Ana; la cuenta no reconocida responde «Solo iniciar sesión»',
      {almacen: 'deAna', reconocido: false, respuesta: JUST_SIGN_IN},
      JUST_SIGN_IN,
    ],
    [
      'B1: tras borrar la cuenta de Carla en el mismo proceso; aviso «no se suman»',
      {almacen: 'borrado', reconocido: true, respuesta: JUST_SIGN_IN},
      'aviso',
    ],
    [
      'B3: tras borrar la cuenta de Carla; la cuenta de lo local no corre (sin pregunta ni aviso)',
      {
        almacen: 'borrado',
        reconocido: true,
        respuesta: JUST_SIGN_IN,
        cuentaFalla: true,
      },
      'nada',
    ],
  ] as const)(
    '%s: la lista no sube ni se borra, y el flag queda en skip',
    async (_caso, caso, visto) => {
      expect(await corre(caso)).toEqual({
        alEntrar: {
          visto,
          flag: 'skip',
          reintento: '["notes"]',
          suben: ['note-1'],
        },
        startSiguiente: {flag: 'skip', reintento: '["notes"]', suben: []},
      });
    },
    60000,
  );

  // Revisor 6 (S197): el disco rechaza los reclamos de Carla, así que sigue
  // diciendo «Beto»; AuthContext sabe por sus reclamos en memoria que el dueño
  // no se sabe, y pregunta. Solo el dueño del disco no basta: tienen que
  // coincidir los dos, o la lista sube la nota privada de Carla a Beto.
  it('D5: los reclamos de Carla no llegan al disco y Beto declina con el dueño desconocido: no sube nada, la lista se queda', async () => {
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    mockPullFalla = true;
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    mockPullFalla = false;
    expect(await disco()).toEqual({flag: '2', reintento: '["notes"]'});
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    mockCurrentUser = {uid: 'anon-2', isAnonymous: true};
    await rehydrate();
    await settle();
    const mSet = AsyncStorage.setItem as unknown as jest.Mock;
    const impl = mSet.getMockImplementation()!;
    mSet.mockImplementation(async (k: string, v: string) => {
      if (k === OWNER || k === OWNER + ':claiming') throw new Error('disco');
      return impl(k, v);
    });
    mockGoogleId = 'g-carla';
    const vistoCarla = await entra(screen, CARLA, JUST_SIGN_IN);
    const nc = {text: 'privada de Carla', updatedAt: Date.now()};
    mockLocalNotes.set('note-carla', nc);
    app.engine!.queueWrite('notes', 'note-carla', nc);
    await settle();
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    await rehydrate();
    await settle();
    mSet.mockImplementation(impl);
    mockGoogleId = 'g-beto';
    const marca = mockPushes.length;
    const visto = await entra(screen, BETO, JUST_SIGN_IN);
    const res = {
      vistoCarla,
      visto,
      owner: await AsyncStorage.getItem(OWNER),
      ...(await disco()),
      suben: subidasA(BETO, marca),
    };
    screen.unmount();
    expect(res).toEqual({
      vistoCarla: JUST_SIGN_IN,
      visto: JUST_SIGN_IN,
      owner: BETO,
      flag: 'skip',
      reintento: '["notes"]',
      suben: [],
    });
  }, 60000);

  // S197, carril S3 — el vecino de D5 en un PROCESO NUEVO: sin los reclamos en
  // memoria de AuthContext, el disco dice «Beto» (las dos claves) y no se le
  // preguntaba (D1): la lista de reintento subía la nota privada de Carla a la
  // cuenta de Beto. Un reclamo que no llegó al disco tiene que dejar el dueño
  // desconocido también para el proceso siguiente.
  it.each([
    ['«Solo iniciar sesión»', JUST_SIGN_IN],
    ['«Migrar»', MIGRATE],
  ] as const)(
    'D6: los reclamos de Carla no llegan al disco y Beto vuelve en un proceso nuevo: se le pregunta, %s',
    async (_r, respuesta) => {
      mockGoogleId = 'g-beto';
      await AsyncStorage.removeItem(OWNER);
      let screen = launch();
      await rehydrate();
      await settle();
      mockPullFalla = true;
      await act(async () => {
        await app.auth!.signInWithGoogle();
      });
      await settle();
      mockPullFalla = false;
      expect(await disco()).toEqual({flag: '2', reintento: '["notes"]'});
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      mockCurrentUser = {uid: 'anon-2', isAnonymous: true};
      await rehydrate();
      await settle();
      const mSet = AsyncStorage.setItem as unknown as jest.Mock;
      const impl = mSet.getMockImplementation()!;
      mSet.mockImplementation(async (k: string, v: string) => {
        if (k === OWNER || k === OWNER + ':claiming') throw new Error('disco');
        return impl(k, v);
      });
      mockGoogleId = 'g-carla';
      const vistoCarla = await entra(screen, CARLA, JUST_SIGN_IN);
      const nc = {text: 'privada de Carla', updatedAt: Date.now()};
      mockLocalNotes.set('note-carla', nc);
      app.engine!.queueWrite('notes', 'note-carla', nc);
      await settle();
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      mSet.mockImplementation(impl);
      // El proceso muere: providers y motor nuevos sobre el mismo disco.
      kill(screen);
      mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      mockGoogleId = 'g-beto';
      const marca = mockPushes.length;
      const visto = await entra(screen, BETO, respuesta);
      const res = {
        vistoCarla,
        visto,
        ...(await disco()),
        suben: subidasA(BETO, marca),
      };
      screen.unmount();
      // Sin la pieza: visto 'nada', flag '2', sin lista, y suben las 12 y
      // note-carla, con cualquier respuesta (no se pregunta).
      expect(res).toEqual(
        respuesta === JUST_SIGN_IN
          ? {
              vistoCarla: JUST_SIGN_IN,
              visto: JUST_SIGN_IN,
              flag: 'skip',
              reintento: '["notes"]',
              suben: [],
            }
          : {
              vistoCarla: JUST_SIGN_IN,
              visto: MIGRATE,
              flag: '2',
              reintento: null,
              suben: [...TODAS, 'note-carla'],
            },
      );
    },
    60000,
  );

  // El control de D6: los reclamos que el disco rechaza son los de Beto mismo
  // (su sesión, el almacén ya suyo). Nada cambió de manos: en el proceso
  // nuevo sigue siendo D1, sin pregunta, y su lista sube.
  it('D7 (control de D6): los reclamos rechazados son los del dueño mismo; en un proceso nuevo no se le pregunta y su lista sube', async () => {
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    let screen = launch();
    await rehydrate();
    await settle();
    mockPullFalla = true;
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    mockPullFalla = false;
    expect(await disco()).toEqual({flag: '2', reintento: '["notes"]'});
    const mSet = AsyncStorage.setItem as unknown as jest.Mock;
    const impl = mSet.getMockImplementation()!;
    mSet.mockImplementation(async (k: string, v: string) => {
      if (k === OWNER || k === OWNER + ':claiming') throw new Error('disco');
      return impl(k, v);
    });
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    mSet.mockImplementation(impl);
    kill(screen);
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const marca = mockPushes.length;
    const visto = await entra(screen, BETO, JUST_SIGN_IN);
    const res = {visto, ...(await disco()), suben: subidasA(BETO, marca)};
    screen.unmount();
    expect(res).toEqual({
      visto: 'nada',
      flag: '2',
      reintento: null,
      suben: TODAS,
    });
  }, 60000);

  // El otro borde de D6: un teléfono de antes de R9-158 (solo la marca, de
  // Ana; sin clave del reclamo). Borrar la marca dejaría las dos vacías, que
  // se lee «primer inicio, no preguntes»: la cuenta siguiente se llevaría todo
  // sin pregunta. Ahí la marca se queda, y a otra cuenta se le pregunta.
  it('D8: sin clave del reclamo (teléfono viejo) y los reclamos de Beto rechazados: la marca de Ana se queda, y a Dani se le pregunta', async () => {
    const DANI = 'dani-uid';
    const mSet = AsyncStorage.setItem as unknown as jest.Mock;
    const impl = mSet.getMockImplementation()!;
    mSet.mockImplementation(async (k: string, v: string) => {
      if (k === OWNER || k === OWNER + ':claiming') throw new Error('disco');
      return impl(k, v);
    });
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
    mSet.mockImplementation(impl);
    const enDisco = {
      marca: await AsyncStorage.getItem(OWNER),
      reclamo: await AsyncStorage.getItem(`${OWNER}:claiming`),
    };
    kill(screen);
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-dani';
    const marca = mockPushes.length;
    const visto = await entra(screen, DANI, JUST_SIGN_IN);
    const res = {enDisco, visto, suben: subidasA(DANI, marca)};
    screen.unmount();
    expect(res).toEqual({
      enDisco: {marca: ANA, reclamo: null},
      visto: JUST_SIGN_IN,
      suben: [],
    });
  }, 60000);

  // S197, carril N6 — el residuo de S3: un almacén de nadie (las dos claves
  // vacías). Carla entra (primer inicio legítimo: no se le pregunta) y el
  // disco rechaza su reclamo: no hay marca que borrar. Escribe una nota
  // privada y sale. En un proceso nuevo entra Beto: el almacén seguía «de
  // nadie», no se le preguntaba y su primer push subía la nota de Carla.
  /** El escenario de N6 hasta que el proceso de Carla muere. `rechazadas`:
   *  las claves que el disco rechaza mientras Carla está. */
  async function nadieConCarla(
    rechazadas: string[],
    sale: 'signOut' | 'borra' = 'signOut',
  ) {
    await AsyncStorage.removeItem(OWNER);
    const mSet = AsyncStorage.setItem as unknown as jest.Mock;
    const impl = mSet.getMockImplementation()!;
    mSet.mockImplementation(async (k: string, v: string) => {
      if (rechazadas.includes(k)) throw new Error('disco');
      return impl(k, v);
    });
    const screen = launch();
    await rehydrate();
    await settle();
    // Carla es una cuenta nueva: el link convierte la sesión anónima en la
    // suya (sin colisión, que siempre pregunta).
    mockCurrentUser = {uid: CARLA, isAnonymous: true};
    await rehydrate();
    await settle();
    mockGoogleId = 'g-carla';
    const vistoCarla = await nueva(screen);
    const subenACarla = subidasA(CARLA);
    const nc = {text: 'privada de Carla', updatedAt: Date.now()};
    mockLocalNotes.set('note-carla', nc);
    app.engine!.queueWrite('notes', 'note-carla', nc);
    await settle();
    await act(async () => {
      if (sale === 'borra') await app.auth!.deleteAccount();
      else await app.auth!.signOut();
    });
    await settle();
    mSet.mockImplementation(impl);
    const enDisco = {
      marca: await AsyncStorage.getItem(OWNER),
      reclamo: await AsyncStorage.getItem(`${OWNER}:claiming`),
      cuentas: await AsyncStorage.getItem(CUENTAS),
      ...(sale === 'borra'
        ? {ultima: await AsyncStorage.getItem('@auth_last_account_uid')}
        : {}),
    };
    kill(screen);
    return {vistoCarla, subenACarla, enDisco};
  }
  const RECLAMO = [OWNER, `${OWNER}:claiming`];

  it.each([
    ['«Solo iniciar sesión»', JUST_SIGN_IN],
    ['«Migrar»', MIGRATE],
  ] as const)(
    'D9: almacén de nadie, el reclamo de Carla no llega al disco; en un proceso nuevo a Beto (cuenta nueva) se le pregunta, %s',
    async (_r, respuesta) => {
      const antes = await nadieConCarla(RECLAMO);
      // Beto, cuenta nueva también: la sesión anónima de este proceso.
      mockCurrentUser = {uid: BETO, isAnonymous: true};
      const screen = launch();
      await rehydrate();
      await settle();
      mockGoogleId = 'g-beto';
      const marca = mockPushes.length;
      const visto = await nueva(screen, respuesta);
      const res = {...antes, visto, suben: subidasA(BETO, marca)};
      screen.unmount();
      // Sin la pieza: visto 'nada' y suben las 12 y note-carla a Beto, con
      // cualquier respuesta (no se pregunta).
      expect(res).toEqual({
        vistoCarla: 'nada',
        subenACarla: TODAS,
        enDisco: {
          marca: null,
          reclamo: null,
          cuentas: JSON.stringify({'g-carla': CARLA}),
        },
        visto: respuesta,
        suben: respuesta === MIGRATE ? [...TODAS, 'note-carla'] : [],
      });
    },
    60000,
  );

  // El control de D9: la que vuelve es Carla, la única cuenta que entró aquí.
  // El almacén es de nadie o suyo: no se le pregunta (R9-268, su primer push
  // ya pasó) y nada nuevo sube.
  it('D10 (control de D9): almacén de nadie tras el reclamo rechazado de Carla; en un proceso nuevo vuelve Carla: no se le pregunta', async () => {
    const antes = await nadieConCarla(RECLAMO);
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    const screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-carla';
    const marca = mockPushes.length;
    const visto = await entra(screen, CARLA, JUST_SIGN_IN);
    const res = {enDisco: antes.enDisco, visto, suben: subidasA(CARLA, marca)};
    screen.unmount();
    expect(res).toEqual({
      enDisco: {
        marca: null,
        reclamo: null,
        cuentas: JSON.stringify({'g-carla': CARLA}),
      },
      visto: 'nada',
      suben: [],
    });
  }, 60000);

  // El límite medido: si el disco rechaza también el registro de cuentas, no
  // queda rastro y a Beto no se le pregunta (como antes). Solo lo cubriría
  // que la sesión no escriba filas hasta que el reclamo llegue al disco.
  it('D11 (límite): el disco rechaza también el registro de cuentas: a Beto no se le pregunta y sube la nota de Carla', async () => {
    const antes = await nadieConCarla([...RECLAMO, CUENTAS]);
    mockCurrentUser = {uid: BETO, isAnonymous: true};
    const screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-beto';
    const marca = mockPushes.length;
    const visto = await nueva(screen);
    const res = {enDisco: antes.enDisco, visto, suben: subidasA(BETO, marca)};
    screen.unmount();
    expect(res).toEqual({
      enDisco: {marca: null, reclamo: null, cuentas: null},
      visto: 'nada',
      suben: [...TODAS, 'note-carla'],
    });
  }, 60000);

  // S199, carril dI — R9-762 (revisor N6, por lectura): el estado de D9, pero
  // Carla BORRA su cuenta con el disco rechazando todavía las dos claves del
  // reclamo. El borrado vacía el registro de cuentas (`forgetGoogleAccount`) y
  // su skip vive solo en memoria: en un proceso nuevo el almacén era «de
  // nadie» sin rastro de que alguien entró, a Beto no se le preguntaba y su
  // primer push subía la nota de Carla. La última cuenta (`(deleted)`, R9-740)
  // es ese rastro.
  it.each([
    ['«Solo iniciar sesión»', JUST_SIGN_IN],
    ['«Migrar»', MIGRATE],
  ] as const)(
    'R9-762: almacén de nadie, Carla borra su cuenta con el disco rechazando el reclamo; en un proceso nuevo a Beto se le pregunta, %s',
    async (_r, respuesta) => {
      const antes = await nadieConCarla(RECLAMO, 'borra');
      mockCurrentUser = {uid: BETO, isAnonymous: true};
      const screen = launch();
      await rehydrate();
      await settle();
      mockGoogleId = 'g-beto';
      const marca = mockPushes.length;
      const visto = await nueva(screen, respuesta);
      const res = {...antes, visto, suben: subidasA(BETO, marca)};
      screen.unmount();
      // Sin la pieza: visto 'nada' y suben las 12 y note-carla a Beto, con
      // cualquier respuesta (no se pregunta).
      expect(res).toEqual({
        vistoCarla: 'nada',
        subenACarla: TODAS,
        enDisco: {
          marca: null,
          reclamo: null,
          cuentas: '{}',
          ultima: '(deleted)',
        },
        visto: respuesta,
        suben: respuesta === MIGRATE ? [...TODAS, 'note-carla'] : [],
      });
    },
    60000,
  );

  // S199, carril dI2 — R9-762 (revisor revI, caso C): el mismo estado, y en el
  // proceso nuevo el disco no deja leer la última cuenta. Sin saber si hubo un
  // borrado, se pregunta (en la duda, preguntar).
  it('R9-762: igual, y la lectura de la última cuenta falla: a Beto se le pregunta, y con «Solo» no sube nada', async () => {
    const antes = await nadieConCarla(RECLAMO, 'borra');
    const mGet = AsyncStorage.getItem as unknown as jest.Mock;
    const impl = mGet.getMockImplementation()!;
    mGet.mockImplementation(async (k: string) => {
      if (k === '@auth_last_account_uid') throw new Error('disco');
      return impl(k);
    });
    let res;
    try {
      mockCurrentUser = {uid: BETO, isAnonymous: true};
      const screen = launch();
      await rehydrate();
      await settle();
      mockGoogleId = 'g-beto';
      const marca = mockPushes.length;
      const visto = await nueva(screen, JUST_SIGN_IN);
      res = {ultima: antes.enDisco.ultima, visto, suben: subidasA(BETO, marca)};
      screen.unmount();
    } finally {
      mGet.mockImplementation(impl);
    }
    // Sin el `catch` que pregunta: visto 'nada' y suben las 12 y note-carla.
    expect(res).toEqual({ultima: '(deleted)', visto: JUST_SIGN_IN, suben: []});
  }, 60000);

  // S198, carril P740 — R9-740 (el caso c8 del sondeador N2, y la variante P3
  // del revisor de N6): como D6, y el disco rechaza también el borrado de la
  // marca (S3). Las dos claves siguen diciendo «Beto» en el proceso nuevo, y
  // ese dueño del disco era el que contaba (R9-692, `knownOwner`): con «Solo
  // iniciar sesión» la lista de Beto subía las 12 y la nota de Carla, y si
  // Beto era reconocido no se le preguntaba. La última cuenta que entró
  // (Carla) dice que ese acuerdo de las dos claves no es de fiar.
  const ULTIMA = '@auth_last_account_uid';
  const RETENIDO = '(unknown)';

  /** S198 (P740b) — sin sesión se edita una nota: a nombre de quién espera en
   *  la cola (vacío: no se encoló). */
  async function editaSinSesion(): Promise<string[]> {
    const ns = {text: 'editada sin sesion', updatedAt: Date.now()};
    mockLocalNotes.set('note-sinsesion', ns);
    app.engine!.queueWrite('notes', 'note-sinsesion', ns);
    await settle();
    return app
      .engine!.__getQueueForTests()
      .filter(q => q.id === 'note-sinsesion')
      .map(q => q.uid);
  }

  const retenidos = () =>
    app.engine!.__getQueueForTests().filter(q => q.uid === RETENIDO).length;

  /** D6 con el `removeItem` de las dos claves rechazado también, hasta que
   *  Beto vuelve en un proceso nuevo y responde `respuesta`. `sinSesion`
   *  (S198, P740b): en ese proceso, antes de que Beto entre, se edita una
   *  nota sin sesión. */
  async function c8(
    reconocido: boolean,
    respuesta: string,
    sale: 'signOut' | 'borra' = 'signOut',
    sinSesion = false,
  ) {
    mockGoogleId = 'g-beto';
    await AsyncStorage.removeItem(OWNER);
    let screen = launch();
    await rehydrate();
    await settle();
    mockPullFalla = true;
    await act(async () => {
      await app.auth!.signInWithGoogle();
    });
    await settle();
    mockPullFalla = false;
    expect(await disco()).toEqual({flag: '2', reintento: '["notes"]'});
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    mockCurrentUser = {uid: 'anon-2', isAnonymous: true};
    await rehydrate();
    await settle();
    const mSet = AsyncStorage.setItem as unknown as jest.Mock;
    const impl = mSet.getMockImplementation()!;
    mSet.mockImplementation(async (k: string, v: string) => {
      if (RECLAMO.includes(k)) throw new Error('disco');
      return impl(k, v);
    });
    const mRem = AsyncStorage.removeItem as unknown as jest.Mock;
    const implR = mRem.getMockImplementation()!;
    mRem.mockImplementation(async (k: string) => {
      if (RECLAMO.includes(k)) throw new Error('disco');
      return implR(k);
    });
    mockGoogleId = 'g-carla';
    const vistoCarla = await entra(screen, CARLA, JUST_SIGN_IN);
    const nc = {text: 'privada de Carla', updatedAt: Date.now()};
    mockLocalNotes.set('note-carla', nc);
    app.engine!.queueWrite('notes', 'note-carla', nc);
    await settle();
    await act(async () => {
      if (sale === 'borra') await app.auth!.deleteAccount();
      else await app.auth!.signOut();
    });
    await settle();
    mSet.mockImplementation(impl);
    mRem.mockImplementation(implR);
    const enDisco = {
      marca: await AsyncStorage.getItem(OWNER),
      reclamo: await AsyncStorage.getItem(`${OWNER}:claiming`),
      ultima: await AsyncStorage.getItem(ULTIMA),
    };
    kill(screen);
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    if (!reconocido) await AsyncStorage.removeItem(CUENTAS);
    const cola = sinSesion ? await editaSinSesion() : null;
    mockGoogleId = 'g-beto';
    const marca = mockPushes.length;
    const visto = await entra(screen, BETO, respuesta);
    const res = {
      vistoCarla,
      enDisco,
      ...(sinSesion ? {cola, retenidos: retenidos()} : {}),
      visto,
      ...(await disco()),
      suben: subidasA(BETO, marca),
    };
    screen.unmount();
    return res;
  }

  it.each([
    ['c8 (N2): Beto no reconocido', false],
    ['P3 (revisor de N6): Beto reconocido', true],
  ] as const)(
    'R9-740, %s: el disco rechaza los reclamos de Carla y su borrado; en un proceso nuevo se le pregunta, y con «Solo iniciar sesión» no sube nada',
    async (_caso, reconocido) => {
      // Sin la pieza: suben las 12 y note-carla, flag '2', sin lista; el
      // reconocido además ve 'nada' (no se le pregunta).
      expect(await c8(reconocido, JUST_SIGN_IN)).toEqual({
        vistoCarla: JUST_SIGN_IN,
        enDisco: {marca: BETO, reclamo: BETO, ultima: CARLA},
        visto: JUST_SIGN_IN,
        flag: 'skip',
        reintento: '["notes"]',
        suben: [],
      });
    },
    60000,
  );

  // La variante del asesor: Carla borra su cuenta en vez de salir, con el
  // disco rechazando todavía. Las claves siguen en Beto; si el borrado quitara
  // la última cuenta, no quedaría orden y Beto no sería preguntado.
  it('R9-740, c8 con el borrado de la cuenta de Carla (no salida): en un proceso nuevo a Beto se le pregunta, y con «Solo» no sube nada', async () => {
    expect(await c8(true, JUST_SIGN_IN, 'borra')).toEqual({
      vistoCarla: JUST_SIGN_IN,
      enDisco: {marca: BETO, reclamo: BETO, ultima: '(deleted)'},
      visto: JUST_SIGN_IN,
      flag: 'skip',
      reintento: '["notes"]',
      suben: [],
    });
  }, 60000);

  it('R9-740, P3 con «Migrar»: lo que eligió sube (las 12 y la nota de Carla)', async () => {
    expect(await c8(true, MIGRATE)).toEqual({
      vistoCarla: JUST_SIGN_IN,
      enDisco: {marca: BETO, reclamo: BETO, ultima: CARLA},
      visto: MIGRATE,
      flag: '2',
      reintento: null,
      suben: [...TODAS, 'note-carla'],
    });
  }, 60000);

  // P4, el control (revisor de N6): un teléfono de dos cuentas legítimas. Carla
  // entró antes y salió; Beto tomó el almacén («Migrar») y su primer push
  // dejó lista. Beto vuelve en un proceso nuevo: el almacén es suyo y él fue
  // el último que entró; no se le pregunta y su lista sube.
  it('R9-740, P4 (control): dos cuentas legítimas, Beto fue el último que entró; vuelve sin pregunta y su lista sube', async () => {
    await AsyncStorage.removeItem(OWNER);
    mockCurrentUser = {uid: CARLA, isAnonymous: true};
    let screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-carla';
    const vistoCarla = await nueva(screen);
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    mockCurrentUser = {uid: BETO, isAnonymous: true};
    await rehydrate();
    await settle();
    mockGoogleId = 'g-beto';
    mockPullFalla = true;
    const vistoBeto = await nueva(screen, MIGRATE);
    mockPullFalla = false;
    const primerPush = await disco();
    await act(async () => {
      await app.auth!.signOut();
    });
    await settle();
    kill(screen);
    mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
    screen = launch();
    await rehydrate();
    await settle();
    const enDisco = {
      cuentas: JSON.parse((await AsyncStorage.getItem(CUENTAS)) ?? 'null'),
      ultima: await AsyncStorage.getItem(ULTIMA),
    };
    const marca = mockPushes.length;
    const visto = await entra(screen, BETO, JUST_SIGN_IN);
    const res = {
      vistoCarla,
      vistoBeto,
      primerPush,
      enDisco,
      visto,
      ...(await disco()),
      suben: subidasA(BETO, marca),
    };
    screen.unmount();
    expect(res).toEqual({
      vistoCarla: 'nada',
      vistoBeto: MIGRATE,
      primerPush: {flag: '2', reintento: '["notes"]'},
      enDisco: {cuentas: {'g-carla': CARLA, 'g-beto': BETO}, ultima: BETO},
      visto: 'nada',
      flag: '2',
      reintento: null,
      suben: TODAS,
    });
  }, 60000);

  // La misma cuenta que vuelve a su almacén: no se le pregunta. También en un
  // teléfono de antes de la clave (sin última cuenta escrita): sin dato, no
  // hay regla.
  it.each([
    ['con la última cuenta escrita (ella)', false],
    ['en un teléfono de antes de la clave (sin última cuenta)', true],
  ] as const)(
    'R9-740 (control): Beto vuelve a su almacén en un proceso nuevo, %s: sin pregunta, su lista sube',
    async (_caso, sinUltima) => {
      mockGoogleId = 'g-beto';
      await AsyncStorage.removeItem(OWNER);
      let screen = launch();
      await rehydrate();
      await settle();
      mockPullFalla = true;
      await act(async () => {
        await app.auth!.signInWithGoogle();
      });
      await settle();
      mockPullFalla = false;
      const ultima = await AsyncStorage.getItem(ULTIMA);
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      kill(screen);
      if (sinUltima) await AsyncStorage.removeItem(ULTIMA);
      mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      const marca = mockPushes.length;
      const visto = await entra(screen, BETO, JUST_SIGN_IN);
      const res = {
        ultima,
        visto,
        ...(await disco()),
        suben: subidasA(BETO, marca),
      };
      screen.unmount();
      expect(res).toEqual({
        ultima: BETO,
        visto: 'nada',
        flag: '2',
        reintento: null,
        suben: TODAS,
      });
    },
    60000,
  );

  // Una instalación nueva (almacén de nadie, sin registro ni última cuenta):
  // el primer inicio no pregunta, y deja escrita la última cuenta.
  it('R9-740 (control): instalación nueva: el primer inicio de Beto no pregunta, sube lo local y queda como la última cuenta', async () => {
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-beto';
    const visto = await nueva(screen);
    const res = {
      visto,
      suben: subidasA(BETO),
      ultima: await AsyncStorage.getItem(ULTIMA),
    };
    screen.unmount();
    expect(res).toEqual({visto: 'nada', suben: TODAS, ultima: BETO});
  }, 60000);

  // Borrar la cuenta borra su rastro: nadie vuelve a entrar con ese uid, y la
  // marca queda en `(deleted)`, que la regla no mira.
  it('R9-740: borrar la cuenta quita su uid de la última cuenta (queda «(deleted)»)', async () => {
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    mockGoogleId = 'g-beto';
    await nueva(screen);
    const antes = await AsyncStorage.getItem(ULTIMA);
    await act(async () => {
      await app.auth!.deleteAccount();
    });
    await settle();
    const res = {
      antes,
      despues: await AsyncStorage.getItem(ULTIMA),
      marca: await AsyncStorage.getItem(OWNER),
    };
    screen.unmount();
    expect(res).toEqual({
      antes: BETO,
      despues: '(deleted)',
      marca: '(deleted)',
    });
  }, 60000);

  // S198, carril P740b — el residuo de R9-740 en el motor: en el estado c8,
  // tras salir Carla y antes de que Beto vuelva, una nota editada sin sesión
  // se encolaba a nombre de Beto (el motor leía solo las dos claves, que
  // dicen «Beto») y subía a Beto con «Solo iniciar sesión», reconocido o no.
  // Con la regla de la última cuenta (la misma de AuthContext), el dueño es
  // desconocido: se retiene (R9-664) y lo decide la respuesta de Beto.
  it.each([
    ['c8 (N2): Beto no reconocido', false, 'signOut'],
    ['P3 (revisor de N6): Beto reconocido', true, 'signOut'],
    ['c8 con el borrado de la cuenta de Carla', true, 'borra'],
  ] as const)(
    'R9-740 en el motor, %s: lo editado sin sesión tras Carla se retiene, y con «Solo iniciar sesión» no sube a Beto',
    async (_caso, reconocido, sale) => {
      // Sin la pieza: cola ['anon-beto'] y suben ['note-sinsesion'].
      expect(await c8(reconocido, JUST_SIGN_IN, sale, true)).toEqual({
        vistoCarla: JUST_SIGN_IN,
        enDisco: {
          marca: BETO,
          reclamo: BETO,
          ultima: sale === 'borra' ? '(deleted)' : CARLA,
        },
        cola: [RETENIDO],
        retenidos: 0,
        visto: JUST_SIGN_IN,
        flag: 'skip',
        reintento: '["notes"]',
        suben: [],
      });
    },
    60000,
  );

  it('R9-740 en el motor, P3 con «Migrar»: lo editado sin sesión tras Carla sube a Beto con el resto del almacén', async () => {
    const res = await c8(true, MIGRATE, 'signOut', true);
    // Sin la pieza: cola ['anon-beto'] (sube igual).
    expect({...res, suben: [...res.suben].sort()}).toEqual({
      vistoCarla: JUST_SIGN_IN,
      enDisco: {marca: BETO, reclamo: BETO, ultima: CARLA},
      cola: [RETENIDO],
      retenidos: 0,
      visto: MIGRATE,
      flag: '2',
      reintento: null,
      suben: [...TODAS, 'note-carla', 'note-sinsesion'].sort(),
    });
  }, 60000);

  // Los controles: el almacén es de Beto y nada dice lo contrario. Lo editado
  // sin sesión espera a Beto, y sube cuando vuelve, sin pregunta. Su primer
  // push ya se hizo: lo que sube es solo lo de la cola.
  it.each([
    [
      'dos cuentas legítimas (P4): Carla entró y salió; Beto tomó el almacén',
      'p4',
    ],
    [
      'la misma cuenta que vuelve, con la última cuenta escrita (ella)',
      'misma',
    ],
    [
      'la misma cuenta, en un teléfono de antes de la clave (sin última cuenta)',
      'viejo',
    ],
  ] as const)(
    'R9-740 en el motor (control), %s: lo editado sin sesión espera a Beto y sube sin pregunta',
    async (_caso, modo) => {
      await AsyncStorage.removeItem(OWNER);
      if (modo === 'p4') mockCurrentUser = {uid: CARLA, isAnonymous: true};
      let screen = launch();
      await rehydrate();
      await settle();
      if (modo === 'p4') {
        mockGoogleId = 'g-carla';
        await nueva(screen);
        await act(async () => {
          await app.auth!.signOut();
        });
        await settle();
        mockCurrentUser = {uid: BETO, isAnonymous: true};
        await rehydrate();
        await settle();
      }
      mockGoogleId = 'g-beto';
      const vistoBeto = await nueva(screen, MIGRATE);
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      kill(screen);
      if (modo === 'viejo') await AsyncStorage.removeItem(ULTIMA);
      mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      const ultima = await AsyncStorage.getItem(ULTIMA);
      const cola = await editaSinSesion();
      const marca = mockPushes.length;
      const visto = await entra(screen, BETO, JUST_SIGN_IN);
      const res = {
        vistoBeto,
        ultima,
        cola,
        visto,
        suben: subidasA(BETO, marca),
        retenidos: retenidos(),
      };
      screen.unmount();
      expect(res).toEqual({
        vistoBeto: modo === 'p4' ? MIGRATE : 'nada',
        ultima: modo === 'viejo' ? null : BETO,
        cola: [BETO],
        visto: 'nada',
        suben: ['note-sinsesion'],
        retenidos: 0,
      });
    },
    60000,
  );

  it('R9-740 en el motor (control): instalación nueva: lo editado sin sesión no espera a nadie, y el primer inicio de Beto lo sube con lo local', async () => {
    await AsyncStorage.removeItem(OWNER);
    const screen = launch();
    await rehydrate();
    await settle();
    const cola = await editaSinSesion();
    mockGoogleId = 'g-beto';
    const visto = await nueva(screen);
    const res = {
      cola,
      visto,
      suben: [...subidasA(BETO)].sort(),
      retenidos: retenidos(),
    };
    screen.unmount();
    expect(res).toEqual({
      cola: [],
      visto: 'nada',
      suben: [...TODAS, 'note-sinsesion'].sort(),
      retenidos: 0,
    });
  }, 60000);

  // S198, revisor de P740, hallazgo #1 (P3) — la ventana: Carla reclama el
  // almacén (claves en Carla) y el proceso muere antes de escribir la última
  // cuenta y el registro (aquí: el disco rechaza esas dos escrituras). El
  // proceso siguiente restaura la sesión de Carla, que reclama otra vez; Carla
  // sale. Con la sesión restaurada sin escribir la última cuenta (Beto), las
  // claves en Carla no se creían: Beto, reconocido, recibía la pregunta de
  // dueño desconocido en vez del aviso «no se suman», y con «Migrar» su lista
  // subía las 12 del almacén de Carla; Carla era preguntada como desconocida y
  // con «Solo» su propia lista no subía. Lo mismo que `main`, con la última
  // cuenta escrita también tras el reclamo de la sesión restaurada.
  it.each([
    ['Beto (otra cuenta, reconocido) responde «Migrar»', 'beto', MIGRATE],
    ['Beto (otra cuenta, reconocido) responde «Solo»', 'beto', JUST_SIGN_IN],
    ['Carla (la dueña) responde «Solo»', 'carla', JUST_SIGN_IN],
  ] as const)(
    'R9-740, la ventana con la sesión restaurada: %s; como main',
    async (_caso, quien, respuesta) => {
      const DESCONOCIDO = /No pudimos comprobar/;
      const flagDe = async (uid: string) => ({
        flag: await AsyncStorage.getItem(`@sync_first_push_done:${uid}`),
        lista: await AsyncStorage.getItem(`@sync_first_push_retry:${uid}`),
      });
      mockGoogleId = 'g-beto';
      await AsyncStorage.removeItem(OWNER);
      let screen = launch();
      await rehydrate();
      await settle();
      mockPullFalla = quien === 'beto';
      await act(async () => {
        await app.auth!.signInWithGoogle();
      });
      await settle();
      mockPullFalla = false;
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      mockCurrentUser = {uid: 'anon-2', isAnonymous: true};
      await rehydrate();
      await settle();
      const mSet = AsyncStorage.setItem as unknown as jest.Mock;
      const impl = mSet.getMockImplementation()!;
      mSet.mockImplementation(async (k: string, v: string) => {
        if (k === ULTIMA || k === CUENTAS) throw new Error('disco');
        return impl(k, v);
      });
      mockGoogleId = 'g-carla';
      mockPullFalla = true;
      const vistoCarla = await entra(screen, CARLA, MIGRATE);
      mSet.mockImplementation(impl);
      kill(screen);
      // El proceso siguiente: la sesión de Carla se restaura, y Carla sale.
      mockCurrentUser = {uid: CARLA, isAnonymous: false};
      screen = launch();
      await rehydrate();
      await settle();
      await act(async () => {
        await app.auth!.signOut();
      });
      await settle();
      mockPullFalla = false;
      kill(screen);
      mockCurrentUser = {uid: 'anon-3', isAnonymous: true};
      screen = launch();
      await rehydrate();
      await settle();
      const uid = quien === 'carla' ? CARLA : BETO;
      mockGoogleId = quien === 'carla' ? 'g-carla' : 'g-beto';
      const enDisco = {
        marca: await AsyncStorage.getItem(OWNER),
        ultima: await AsyncStorage.getItem(ULTIMA),
      };
      const antes = await flagDe(uid);
      const marca = mockPushes.length;
      // `entra`, mirando además si la pregunta es la del dueño desconocido.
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
      signIn.catch(() => {});
      await settle();
      const pregunta = screen.queryByText(JUST_SIGN_IN) !== null;
      const desconocido = screen.queryByText(DESCONOCIDO) !== null;
      const aviso = screen.queryByText(NO_SE_SUMAN) !== null;
      if (pregunta) await answer(screen, respuesta);
      if (aviso) await answer(screen, 'OK');
      await act(async () => {
        await signIn;
      });
      await settle();
      const res = {
        vistoCarla,
        enDisco,
        antes,
        visto: pregunta ? respuesta : aviso ? 'aviso' : 'nada',
        desconocido,
        despues: await flagDe(uid),
        suben: subidasA(uid, marca),
      };
      screen.unmount();
      // Sin la pieza: ultima BETO; los tres ven la pregunta del dueño
      // desconocido; Beto con «Migrar» sube las 12 (flag '2', sin lista);
      // Beto con «Solo» queda igual (skip); Carla con «Solo» no sube su lista
      // (skip, la lista se queda).
      expect(res).toEqual({
        vistoCarla: MIGRATE,
        enDisco: {marca: CARLA, ultima: CARLA},
        antes: {flag: '2', lista: '["notes"]'},
        ...(quien === 'beto'
          ? {
              visto: 'aviso',
              desconocido: false,
              despues: {flag: 'skip', lista: '["notes"]'},
              suben: [],
            }
          : {
              visto: JUST_SIGN_IN,
              desconocido: false,
              despues: {flag: '2', lista: null},
              suben: TODAS,
            }),
      });
    },
    60000,
  );
});

// S199, carril dI — R9-752 (revisor 17 y sondeador N2, caso a2): la pregunta
// de «Migrar» cuenta también filas aplicadas desde la nube de otra cuenta que
// usó el teléfono, y con «Migrar» suben a la cuenta que entra. El texto no lo
// decía. Arreglo de texto (decide el usuario): la pregunta lo dice, en los dos
// idiomas, con el número y sin él (R9-265). Se lee el diálogo REAL en
// pantalla, con el LanguageProvider real; el conteo no cambia.
// S199, carril dI2: «pueden subirse», no «se suben»: en el borde de R9-268
// (primer push ya hecho y sin lista de reintento) «Migrar» no sube nada.
describe('R9-752 — la pregunta de «Migrar» dice que las filas pueden ser de otra cuenta', () => {
  const FRASES = {
    es: {
      inicio: 'Encontramos una cuenta de Google ya registrada.',
      otra: 'Pueden incluir datos de otra cuenta que usó este dispositivo.',
      sube: 'Con «Migrar», también esos pueden subirse a la cuenta con la que inicias sesión.',
      conNumero: 'Tienes 12 cambios locales en este dispositivo.',
      sinNumero: 'No pudimos contar los cambios locales de este dispositivo.',
      solo: JUST_SIGN_IN,
    },
    en: {
      inicio: 'We found an existing Google account.',
      otra: 'They may include data from another account that used this device.',
      sube: 'With “Migrate”, that data may be uploaded too, to the account you are signing in with.',
      conNumero: 'You have 12 local changes on this device.',
      sinNumero: 'We could not count the local changes on this device.',
      solo: 'Just sign in',
    },
  } as const;

  beforeEach(() => {
    mockPullFalla = false;
  });

  it.each([
    ['es', 'con el número', false],
    ['es', 'sin el número (R9-265)', true],
    ['en', 'con el número', false],
    ['en', 'sin el número (R9-265)', true],
  ] as const)(
    '%s, %s: el almacén de Ana, Beto entra (cuenta nueva) y la pregunta dice que pueden ser datos de otra cuenta y que «Migrar» puede subirlos',
    async (lang, _caso, sinNumero) => {
      // Escrito en los dos: sin él, el provider toma el idioma del aparato.
      await AsyncStorage.setItem('@app_language', lang);
      const f = FRASES[lang];
      const screen = render(
        <LanguageProvider>
          <AuthProvider>
            <SyncEngineProvider>
              <Probe />
            </SyncEngineProvider>
          </AuthProvider>
        </LanguageProvider>,
      );
      await rehydrate();
      await settle();
      mockPullFalla = sinNumero;
      const signIn = tapSignIn();
      signIn.catch(() => {});
      await settle();
      const nodo = await waitFor(() =>
        screen.getByText(f.inicio, {exact: false}),
      );
      const mensaje = String(nodo.props.children);
      await answer(screen, f.solo);
      await act(async () => {
        await signIn;
      });
      await settle();
      mockPullFalla = false;
      screen.unmount();
      // Sin la pieza: `otra` y `sube` en false.
      expect({
        otra: mensaje.includes(f.otra),
        sube: mensaje.includes(f.sube),
        cuenta: mensaje.includes(sinNumero ? f.sinNumero : f.conNumero),
        plantilla: mensaje.includes('{{count}}'),
      }).toEqual({otra: true, sube: true, cuenta: true, plantilla: false});
    },
    60000,
  );
});
