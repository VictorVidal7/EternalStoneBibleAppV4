/**
 * R9-711 (S197, carril S2x) — la app se monta otra vez en el mismo proceso JS
 * (la Activity se recrea: un segundo `Running "main"` con rootTag 11 en el
 * logcat de la 194e). El árbol viejo se desmonta, pero su SyncEngineProvider
 * no paraba su motor: quedaban abiertos los listeners de notes y highlights
 * de la cuenta, y al cerrar sesión daban permission-denied por la rama VIVA
 * (logger.error 'SyncEngine: snapshot error', `lastError` puesto). Y ese motor
 * huérfano, con un push en vuelo, escribía su cola sobre la del motor nuevo
 * (la clave '@sync_queue_v1' es una sola).
 *
 * AuthProvider, SyncEngineProvider y SyncEngine reales; Firestore, auth y
 * Google Sign-In falsos (de la sonda del carril S2, caso G).
 */

import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, render} from '@testing-library/react-native';

type L = {
  path: string;
  error: ((e: Error) => void) | null;
  off: boolean;
};
const mockListeners: L[] = [];
// Cada push del motor (doc.set, con el id del doc); una prueba puede retenerlo.
let mockSet: (id: string) => Promise<void> = async () => {};
jest.mock('../src/lib/sync/firestore', () => {
  const query = (path: string): Record<string, unknown> => {
    const q: Record<string, unknown> = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      onSnapshot: (...args: unknown[]) => {
        const fns = args.filter(a => typeof a === 'function') as Array<
          (x: unknown) => void
        >;
        const rec: L = {path, error: fns[1] ?? null, off: false};
        mockListeners.push(rec);
        setImmediate(() => fns[0]?.({docChanges: () => [], size: 0}));
        return () => {
          rec.off = true;
        };
      },
      get: async () => ({docs: [], docChanges: () => [], size: 0}),
      doc: (id: string) => ({
        set: () => mockSet(id),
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

jest.mock('@lib/sync/registerOfflineAdapters', () => ({
  __esModule: true,
  registerOfflineAdapters: (engine: {register: (adapter: unknown) => void}) => {
    for (const collection of ['notes', 'highlights']) {
      engine.register({
        collection,
        getLocal: async () => null,
        applyRemoteUpsert: async () => {},
        applyRemoteDelete: async () => {},
        pullAllLocal: async () => [],
      });
    }
  },
}));

import {logger} from '../src/lib/utils/logger';
import {AuthProvider, useAuth} from '../src/context/AuthContext';
import {
  SyncEngineProvider,
  useSyncEngine,
} from '../src/context/SyncEngineContext';
import {getSyncEngine, SyncEngine} from '../src/lib/sync';

const errSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const ANA = 'ana-uid';
const QUEUE_KEY = '@sync_queue_v1';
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

/** Un contexto hijo que registra su adaptador y lo desregistra al
 *  desmontarse, como FavoritesContext y MemoryDeckContext. */
function FavLike() {
  const {engine} = useSyncEngine();
  React.useEffect(() => {
    engine.register({
      collection: 'favorites',
      getLocal: async () => null,
      applyRemoteUpsert: async () => {},
      applyRemoteDelete: async () => {},
      pullAllLocal: async () => [],
    } as never);
    return () => engine.unregister('favorites');
  }, [engine]);
  return null;
}
const fullTree = () => (
  <AuthProvider>
    <SyncEngineProvider>
      <FavLike />
      <Probe />
    </SyncEngineProvider>
  </AuthProvider>
);

async function authEvent(user: MockFbUser | null) {
  mockCurrentUser = user;
  await act(async () => {
    mockAuthListeners.forEach(l => l(mockCurrentUser));
  });
}
async function settle(n = 25) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}
async function queuedIds(): Promise<string[]> {
  const raw = (await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]';
  return (JSON.parse(raw) as Array<{id: string}>).map(q => q.id);
}

const engines: SyncEngine[] = [];

beforeEach(async () => {
  await AsyncStorage.clear();
  mockListeners.length = 0;
  mockAuthListeners.length = 0;
  mockSet = async () => {};
  errSpy.mockClear();
  await AsyncStorage.setItem(`@sync_first_push_done:${ANA}`, '2');
  mockCurrentUser = {uid: ANA, isAnonymous: false};
});

const getItemMock = AsyncStorage.getItem as jest.Mock;
const realGetItem = getItemMock.getMockImplementation()!;

afterEach(() => {
  getItemMock.mockImplementation(realGetItem);
  for (const e of engines.splice(0)) e.stop();
});

/** Retiene la próxima lectura de `key` hasta `release()`. Lee el disco al
 *  pedirla, como AsyncStorage (corre sus llamadas en orden): una escritura
 *  posterior no entra en lo que devuelve. */
function holdNextRead(key: string) {
  let release!: () => void;
  const gate = new Promise<void>(r => {
    release = r;
  });
  const state = {issued: false, release: () => release()};
  getItemMock.mockImplementation((k: string, ...rest: unknown[]) => {
    const read = realGetItem(k, ...rest) as Promise<string | null>;
    if (k !== key || state.issued) return read;
    state.issued = true;
    return gate.then(() => read);
  });
  return state;
}

/** El primer push queda en vuelo hasta `release()`; los demás no vuelven
 *  nunca (así la cola del motor nuevo se queda en disco). */
function holdFirstPush() {
  let release!: () => void;
  const held = new Promise<void>(r => {
    release = r;
  });
  const state = {pushes: 0, release: () => release()};
  mockSet = () => {
    state.pushes += 1;
    return state.pushes === 1 ? held : new Promise<void>(() => {});
  };
  return state;
}

/** Monta la app con Ana y deja un push del motor viejo en vuelo. */
async function firstTreeWithPushInFlight() {
  const push = holdFirstPush();
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-vieja', {
      id: 'fav-vieja',
      updatedAt: 1000,
    });
  });
  await settle();
  expect(push.pushes).toBe(1);
  return {first, oldEngine, push};
}

async function secondTreeQueuesWrite() {
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  act(() => {
    newEngine.queueWrite('favorites', 'fav-nueva', {
      id: 'fav-nueva',
      updatedAt: 2000,
    });
  });
  await settle();
  expect(await queuedIds()).toContain('fav-nueva');
  return {second, newEngine};
}

it('R9-711: tras montarse otra vez, cerrar sesión no deja listeners vivos ni permission-denied por la rama viva', async () => {
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  expect(mockListeners.filter(l => !l.off).map(l => l.path)).toEqual(
    expect.arrayContaining(['users/ana-uid/notes', 'users/ana-uid/highlights']),
  );
  // La Activity se recrea: el árbol viejo se desmonta y monta uno nuevo.
  first.unmount();
  mockAuthListeners.length = 0;
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  expect(newEngine).not.toBe(oldEngine);
  expect(newEngine.getActiveUid()).toBe(ANA);

  await act(async () => {
    await app.auth!.signOut();
  });
  await authEvent(null);
  await authEvent({uid: 'anon-1', isAnonymous: true});
  await settle();
  errSpy.mockClear();
  // El servidor rechaza lo que siga abierto con el token nuevo.
  const open = mockListeners.filter(l => !l.off).map(l => l.path);
  await act(async () => {
    for (const l of mockListeners) {
      if (!l.off) l.error?.(new Error('[firestore/permission-denied]'));
    }
  });
  const viva = errSpy.mock.calls
    .filter(c => c[0] === 'SyncEngine: snapshot error')
    .map(c => (c[2] as {collection: string}).collection);
  expect({open, viva}).toEqual({open: [], viva: []});
  expect(oldEngine.getState().lastError).toBeNull();
  expect(newEngine.getState().lastError).toBeNull();
  // El motor del árbol desmontado quedó parado.
  expect(oldEngine.getActiveUid()).toBeNull();
  second.unmount();
});

it('R9-711: el motor del árbol desmontado no pisa la cola del motor nuevo (el viejo se desmonta primero)', async () => {
  const {first, push} = await firstTreeWithPushInFlight();
  first.unmount();
  mockAuthListeners.length = 0;
  const {second} = await secondTreeQueuesWrite();
  // El servidor toma, tarde, el push del motor viejo.
  await act(async () => {
    push.release();
  });
  await settle();
  expect(await queuedIds()).toContain('fav-nueva');
  second.unmount();
});

it('R9-711: si el árbol nuevo se monta antes de que el viejo se desmonte, el viejo no pisa la cola ni la instancia', async () => {
  const {first, push} = await firstTreeWithPushInFlight();
  const {second, newEngine} = await secondTreeQueuesWrite();
  first.unmount();
  await settle();
  expect(getSyncEngine()).toBe(newEngine);
  expect(newEngine.getActiveUid()).toBe(ANA);
  expect(await queuedIds()).toContain('fav-nueva');
  await act(async () => {
    push.release();
  });
  await settle();
  expect(await queuedIds()).toContain('fav-nueva');
  second.unmount();
});

it('R9-711: start() sobre el motor del árbol desmontado (deleteAccount lo capturó) no abre sus listeners otra vez', async () => {
  mockSet = () => new Promise<void>(() => {});
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  // deleteAccount: `const engine = getSyncEngine()` antes de sus awaits.
  const captured = getSyncEngine()!;
  engines.push(captured);
  first.unmount();
  mockAuthListeners.length = 0;
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  const before = mockListeners.filter(l => !l.off).map(l => l.path);
  // El borrado falla: `restoreSync` arranca el motor capturado.
  await act(async () => {
    await captured.start(ANA);
  });
  await settle();
  expect({
    open: mockListeners.filter(l => !l.off).map(l => l.path),
    capturedUid: captured.getActiveUid(),
    capturedActive: captured.getState().isActive,
  }).toEqual({open: before, capturedUid: null, capturedActive: false});
  expect(getSyncEngine()).toBe(newEngine);
  second.unmount();
});

it('R9-711: una edición que llega al motor del árbol desmontado antes de que exista otro llega al disco, y el motor nuevo la sube', async () => {
  const sets = {n: 0};
  mockSet = () => {
    sets.n += 1;
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  // La pantalla del capítulo: `const engine = getSyncEngine()`, un await de
  // SQLite, y después `engine.queueWrite`.
  const captured = getSyncEngine()!;
  engines.push(captured);
  first.unmount();
  mockAuthListeners.length = 0;
  act(() => {
    captured.queueWrite('favorites', 'fav-tarde', {
      id: 'fav-tarde',
      updatedAt: 3000,
    });
  });
  await settle();
  const diskAfterEdit = await queuedIds();
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  expect({
    diskAfterEdit,
    pushes: sets.n,
    pending: newEngine.getState().pendingWrites,
  }).toEqual({diskAfterEdit: ['fav-tarde'], pushes: 1, pending: 1});
  second.unmount();
});

it('R9-711: una edición sin sesión en el mismo turno que el desmontaje (su escritura se aplaza) llega al disco', async () => {
  mockSet = () => new Promise<void>(() => {});
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  await authEvent({uid: 'anon-1', isAnonymous: true});
  await settle();
  expect(oldEngine.getActiveUid()).toBeNull();
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-anon', {
      id: 'fav-anon',
      updatedAt: 6000,
    });
    first.unmount();
  });
  await settle();
  expect(await queuedIds()).toEqual(['fav-anon']);
});

/** StrictMode monta, desmonta y vuelve a montar el MISMO provider (como Fast
 *  Refresh): el efecto limpia con `dispose()` y vuelve con `revive()`. */
function StrictTree({on}: {on: boolean}) {
  return (
    <AuthProvider>
      {on ? (
        <React.StrictMode>
          <SyncEngineProvider>
            <FavLike />
            <Probe />
          </SyncEngineProvider>
        </React.StrictMode>
      ) : null}
    </AuthProvider>
  );
}

it('R9-711: el mismo provider montado otra vez (StrictMode) vuelve a arrancar su motor, y una escritura llega al disco', async () => {
  mockSet = () => new Promise<void>(() => {});
  const r = render(<StrictTree on={false} />);
  await authEvent(mockCurrentUser);
  await settle();
  r.rerender(<StrictTree on />);
  await settle();
  const engine = app.engine!;
  engines.push(engine);
  act(() => {
    engine.queueWrite('favorites', 'fav-strict', {
      id: 'fav-strict',
      updatedAt: 7000,
    });
  });
  await settle();
  expect({
    uid: engine.getActiveUid(),
    active: engine.getState().isActive,
    instance: getSyncEngine() === engine,
    open: mockListeners
      .filter(l => !l.off)
      .map(l => l.path)
      .sort(),
    disk: await queuedIds(),
  }).toEqual({
    uid: ANA,
    active: true,
    instance: true,
    open: [
      'users/ana-uid/favorites',
      'users/ana-uid/highlights',
      'users/ana-uid/notes',
    ],
    disk: ['fav-strict'],
  });
  r.unmount();
});

// R9-761 (S198, revisores S2x y S2xc) — la guarda de R9-711 miraba solo el
// motor desmontado (`disposed`) y que hubiera otro CREADO.

it('R9-761 Q2: con el árbol nuevo montado y el viejo sin desmontar, el push del viejo que vuelve no saca de la cola la edición del motor nuevo', async () => {
  const {first, push} = await firstTreeWithPushInFlight();
  const {second} = await secondTreeQueuesWrite();
  // El servidor toma, tarde, el push del motor viejo, todavía montado.
  await act(async () => {
    push.release();
  });
  await settle();
  const disk = await queuedIds();
  first.unmount();
  await settle();
  // Pre-fix: el viejo no estaba `disposed`, escribía su cola (sin
  // fav-nueva) sobre la del nuevo: el disco quedaba en [].
  expect({disk, trasDesmontar: await queuedIds()}).toEqual({
    disk: expect.arrayContaining(['fav-nueva']),
    trasDesmontar: expect.arrayContaining(['fav-nueva']),
  });
  second.unmount();
});

it('R9-761 P1b: una edición que llega al motor del árbol desmontado con el nuevo ya montado, antes de que lea el disco, llega al disco y el motor nuevo la sube', async () => {
  const sets = {n: 0};
  mockSet = () => {
    sets.n += 1;
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  // La pantalla del capítulo: `const engine = getSyncEngine()` y un await.
  const captured = getSyncEngine()!;
  engines.push(captured);
  // El árbol nuevo se monta (su motor es la instancia) sin sesión todavía:
  // no leyó la cola.
  mockAuthListeners.length = 0;
  const ana = mockCurrentUser;
  mockCurrentUser = null;
  const second = render(fullTree());
  await settle();
  const instanciaNueva = getSyncEngine() !== captured; // CONTROL
  first.unmount();
  await settle();
  act(() => {
    captured.queueWrite('favorites', 'fav-tarde', {
      id: 'fav-tarde',
      updatedAt: 3000,
    });
  });
  await settle();
  const diskTrasEdicion = await queuedIds();
  await authEvent(ana);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  // Pre-fix: con otro motor creado, el viejo `disposed` no escribía nada: la
  // edición quedaba en su memoria, y el nuevo no la tenía.
  expect({
    instanciaNueva,
    diskTrasEdicion,
    pending: newEngine.getState().pendingWrites,
    pushes: sets.n,
  }).toEqual({
    instanciaNueva: true,
    diskTrasEdicion: ['fav-tarde'],
    pending: 1,
    pushes: 1,
  });
  second.unmount();
});

it('R9-761 control: un motor creado y nunca montado (un render que React tiró) no calla al motor vivo, ni aunque lea el disco', async () => {
  const pushed: string[] = [];
  mockSet = id => {
    pushed.push(id);
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const live = app.engine!;
  engines.push(live);
  const thrownAway = new SyncEngine();
  engines.push(thrownAway);
  // Sin provider, como cada motor de SyncEngine.test.ts: su `start()` lee la
  // cola del disco.
  await act(async () => {
    await thrownAway.start(ANA);
  });
  await settle();
  thrownAway.stop();
  act(() => {
    live.queueWrite('favorites', 'fav-viva', {id: 'fav-viva', updatedAt: 8000});
  });
  await settle();
  // R9-761 (S200) — y la sube él: no la reenvía al motor tirado (parado).
  expect({
    instance: getSyncEngine() === live,
    disk: await queuedIds(),
    pushed: pushed.includes('fav-viva'),
  }).toEqual({instance: true, disk: ['fav-viva'], pushed: true});
  first.unmount();
});

it('R9-761 control: el árbol nuevo montado sin sesión (no leyó la cola) no calla al viejo montado: su edición llega al disco y él la sube ya', async () => {
  const pushed: string[] = [];
  mockSet = id => {
    pushed.push(id);
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  mockAuthListeners.length = 0;
  mockCurrentUser = null;
  const second = render(fullTree());
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-antes', {
      id: 'fav-antes',
      updatedAt: 7500,
    });
  });
  await settle();
  expect({
    distintos: newEngine !== oldEngine,
    disk: await queuedIds(),
    pushed: pushed.includes('fav-antes'),
  }).toEqual({distintos: true, disk: ['fav-antes'], pushed: true});
  first.unmount();
  second.unmount();
});

// R9-761, el resto (S200, carril Q) — con un motor más nuevo que ya leyó la
// cola, el viejo no la escribe; lo que le llegaba quedaba en su memoria.

it('R9-761 P1b: una edición que llega al motor del árbol desmontado con el nuevo ya arrancado (leyó el disco) llega al disco y el motor nuevo la sube', async () => {
  mockSet = () => new Promise<void>(() => {});
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  // La pantalla del capítulo: `const engine = getSyncEngine()` y un await.
  const captured = getSyncEngine()!;
  engines.push(captured);
  const {second, newEngine} = await secondTreeQueuesWrite();
  first.unmount();
  await settle();
  act(() => {
    captured.queueWrite('favorites', 'fav-tarde', {
      id: 'fav-tarde',
      updatedAt: 3000,
    });
  });
  await settle();
  // Pre-fix: disco [fav-nueva], 1 pendiente en el nuevo, y fav-tarde solo en
  // la memoria del viejo (parado: no la subía nadie). En la cola del nuevo,
  // su flush la sube (aquí espera el push de fav-nueva, que no vuelve).
  expect({
    disk: await queuedIds(),
    pending: newEngine.getState().pendingWrites,
  }).toEqual({disk: ['fav-nueva', 'fav-tarde'], pending: 2});
  second.unmount();
});

async function queuedKeys(): Promise<string[]> {
  const raw = (await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]';
  return (JSON.parse(raw) as Array<{uid: string; id: string}>).map(
    q => `${q.uid}:${q.id}`,
  );
}

it('R9-761 (revQ): no se reenvía al motor del árbol nuevo ya desmontado: con el viejo pasado a Beto, su edición no queda en disco a nombre de Ana', async () => {
  const pushed: string[] = [];
  mockSet = id => {
    pushed.push(id);
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  // El árbol nuevo (Ana) lee la cola y se desmonta: es el lector más nuevo,
  // parado, con el dueño que leyó en su `start(ANA)`.
  const {second} = await secondTreeQueuesWrite();
  second.unmount();
  await settle();
  await act(async () => {
    await app.auth!.signOut();
  });
  await authEvent(null);
  await settle();
  await AsyncStorage.setItem('@sync_first_push_done:beto-uid', '2');
  await authEvent({uid: 'beto-uid', isAnonymous: false});
  await settle();
  const oldUid = oldEngine.getActiveUid(); // CONTROL
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-de-beto', {
      id: 'fav-de-beto',
      updatedAt: 9500,
    });
  });
  await settle();
  const disk = await queuedKeys();
  const pushedByBeto = pushed.filter(id => id === 'fav-de-beto').length;
  // Y sin sesión (Beto cerró): el motor desmontado daba la edición al dueño
  // que leyó en su `start(ANA)`.
  await act(async () => {
    await app.auth!.signOut();
  });
  await authEvent(null);
  await settle();
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-sin-sesion', {
      id: 'fav-sin-sesion',
      updatedAt: 9550,
    });
  });
  await settle();
  const diskSinSesion = await queuedKeys();
  first.unmount();
  await settle();
  // El arranque siguiente de Ana.
  pushed.length = 0;
  mockSet = async id => {
    pushed.push(id);
  };
  const next = new SyncEngine();
  engines.push(next);
  await act(async () => {
    await next.start(ANA);
  });
  await settle();
  // Reenviada al desmontado, quedaba `ana-uid:fav-de-beto` en disco, y el
  // arranque de Ana la subía a su nube.
  expect({oldUid, disk, pushedByBeto, diskSinSesion, anaSube: pushed}).toEqual({
    oldUid: 'beto-uid',
    disk: ['ana-uid:fav-nueva'],
    pushedByBeto: 1,
    diskSinSesion: ['ana-uid:fav-nueva'],
    anaSube: ['fav-nueva'],
  });
});

it('R9-761 (revQ): una edición sin sesión que espera al dueño no se reenvía tarde: no pisa una edición más nueva del mismo doc en el motor nuevo', async () => {
  mockSet = () => new Promise<void>(() => {});
  await AsyncStorage.setItem('@local_store_owner_uid', ANA);
  // Arranque en frío sin sesión: el motor viejo nunca arrancó.
  const ana = mockCurrentUser;
  mockCurrentUser = null;
  const first = render(fullTree());
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  mockAuthListeners.length = 0;
  // W1 al viejo: lee el dueño (`loadStoreOwner`) y espera.
  const owner = holdNextRead('@local_store_owner_uid:claiming');
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-x', {id: 'fav-x', updatedAt: 6000});
  });
  await settle();
  const second = render(fullTree());
  await authEvent(ana);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  // W2, más nueva, al motor nuevo.
  act(() => {
    newEngine.queueWrite('favorites', 'fav-x', {id: 'fav-x', updatedAt: 9000});
  });
  await settle();
  const issued = owner.issued; // CONTROL
  await act(async () => {
    owner.release();
  });
  await settle();
  const raw = (await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]';
  const fx = (
    JSON.parse(raw) as Array<{id: string; data: {updatedAt: number}}>
  ).filter(q => q.id === 'fav-x');
  // Reenviada al volver el dueño, W1 reemplazaba a W2 en la cola: 6000.
  expect({issued, disk: fx.map(q => q.data.updatedAt)}).toEqual({
    issued: true,
    disk: [9000],
  });
  first.unmount();
  second.unmount();
});

it('R9-761 (revQ): con los dos árboles montados y la misma cuenta, la edición al viejo sube una vez (la sube el nuevo)', async () => {
  const pushed: string[] = [];
  mockSet = async id => {
    pushed.push(id);
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-dos', {
      id: 'fav-dos',
      updatedAt: 9700,
    });
  });
  await settle();
  // Reenviada y guardada también en el viejo, subía dos veces.
  expect({
    distintos: newEngine !== oldEngine, // CONTROL
    sube: pushed.filter(id => id === 'fav-dos').length,
    disk: await queuedIds(),
  }).toEqual({distintos: true, sube: 1, disk: []});
  first.unmount();
  second.unmount();
});

it('R9-761 (revQ): no se reenvía al motor nuevo montado si el viejo tiene la sesión de otra cuenta', async () => {
  const pushed: string[] = [];
  mockSet = id => {
    pushed.push(id);
    return new Promise<void>(() => {});
  };
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  // Solo el árbol nuevo oye el arranque con Ana; el viejo, después, el de
  // Beto.
  const oldListeners = mockAuthListeners.splice(0);
  const {second, newEngine} = await secondTreeQueuesWrite();
  await AsyncStorage.setItem('@sync_first_push_done:beto-uid', '2');
  await act(async () => {
    oldListeners.forEach(l => l({uid: 'beto-uid', isAnonymous: false}));
  });
  await settle();
  const control = {
    oldUid: oldEngine.getActiveUid(),
    newUid: newEngine.getActiveUid(),
  };
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-de-beto', {
      id: 'fav-de-beto',
      updatedAt: 9600,
    });
  });
  await settle();
  // Reenviada, quedaba en la cola de Ana: `ana-uid:fav-de-beto`.
  expect({
    control,
    disk: await queuedKeys(),
    pushedByBeto: pushed.filter(id => id === 'fav-de-beto').length,
  }).toEqual({
    control: {oldUid: 'beto-uid', newUid: ANA},
    disk: ['ana-uid:fav-nueva'],
    pushedByBeto: 1,
  });
  first.unmount();
  second.unmount();
});

it('R9-761: el lector se anota cuando la lectura de la cola SALE: una edición al viejo mientras la lectura del nuevo está en camino llega al disco', async () => {
  mockSet = () => new Promise<void>(() => {});
  const first = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const oldEngine = app.engine!;
  engines.push(oldEngine);
  const read = holdNextRead(QUEUE_KEY);
  const second = render(fullTree());
  await authEvent(mockCurrentUser);
  await settle();
  const newEngine = app.engine!;
  engines.push(newEngine);
  const issued = read.issued; // CONTROL: la lectura del nuevo salió
  act(() => {
    oldEngine.queueWrite('favorites', 'fav-ventana', {
      id: 'fav-ventana',
      updatedAt: 4000,
    });
  });
  await settle();
  await act(async () => {
    read.release();
  });
  await settle();
  act(() => {
    newEngine.queueWrite('favorites', 'fav-despues', {
      id: 'fav-despues',
      updatedAt: 5000,
    });
  });
  await settle();
  // Anotado al VOLVER la lectura, el viejo escribía fav-ventana detrás de
  // ella (el nuevo no la veía), y la escritura siguiente del nuevo la sacaba.
  expect({issued, disk: await queuedIds()}).toEqual({
    issued: true,
    disk: ['fav-ventana', 'fav-despues'],
  });
  first.unmount();
  second.unmount();
});
