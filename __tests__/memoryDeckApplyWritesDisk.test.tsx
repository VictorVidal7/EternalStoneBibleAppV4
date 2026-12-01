/**
 * R9-596 — el `applyRemoteUpsert` de `memoryCards` resolvía antes de escribir
 * en el disco. Hacía `edit()` en memoria y volvía; `@memory_deck` lo escribía
 * un efecto después, con `setItem(...).catch(() => undefined)`. Si esa
 * escritura fallaba, el motor ya había contado el doc como aplicado y movido
 * el cursor por encima: al reiniciar, la tarjeta remota no estaba en el disco
 * y el listener no la volvía a pedir. El contrato de `types.ts` (R9-128) dice
 * que un `apply*` rechaza si no escribió.
 *
 * Lo REAL: el MemoryDeckProvider (con su adaptador), el SyncEngine, React y
 * AsyncStorage (su mock de jest; solo la escritura de `@memory_deck` puede
 * fallar). Lo sustituido: Firestore (la escucha de una colección, lo mínimo
 * que usa el motor), NetInfo, el log de repasos (SQLite), y de
 * SyncEngineContext solo `useSyncEngineOptional`.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';

jest.mock('../src/lib/memory/reviewEventStore', () => ({
  __esModule: true,
  getAllReviewEvents: jest.fn().mockResolvedValue([]),
  addReviewEvent: jest.fn().mockResolvedValue(undefined),
  getReviewEventById: jest.fn().mockResolvedValue(null),
  removeReviewEvent: jest.fn().mockResolvedValue(undefined),
}));

// ---- Firestore: lo minimo que usa el motor ----
type MockData = Record<string, unknown>;
/** La escucha viva de cada coleccion. */
const mockListeners = new Map<string, (snapshot: unknown) => void>();

function mockSnapshot(changes: Array<{id: string; data: MockData}>) {
  const docs = changes.map(c => ({id: c.id, exists: true, data: () => c.data}));
  return {
    docChanges: () => docs.map(doc => ({type: 'modified', doc})),
    docs,
    size: docs.length,
  };
}

function mockCollection(path: string) {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    onSnapshot: (...args: unknown[]) => {
      const next = (typeof args[0] === 'function' ? args[0] : args[1]) as (
        snapshot: unknown,
      ) => void;
      mockListeners.set(path, next);
      return () => {
        if (mockListeners.get(path) === next) mockListeners.delete(path);
      };
    },
    get: async () => mockSnapshot([]),
    doc: (id: string) => ({
      set: async () => {},
      get: async () => ({id, exists: false, data: () => undefined}),
      delete: async () => {},
    }),
  };
  return query;
}

const mockFirestoreFn = Object.assign(
  () => ({collection: (path: string) => mockCollection(path)}),
  {FieldValue: {serverTimestamp: () => 'SERVER_TS'}},
);

jest.mock('../src/lib/sync/firestore', () => ({
  ...jest.requireActual('../src/lib/sync/firestore'),
  getFirestore: () => mockFirestoreFn,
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

/** El motor de la prueba, para el provider. */
let mockEngineCtx: {engine: unknown} | undefined;
jest.mock('../src/context/SyncEngineContext', () => ({
  ...jest.requireActual('../src/context/SyncEngineContext'),
  useSyncEngineOptional: () => mockEngineCtx,
}));

import {
  MemoryDeckProvider,
  useMemoryDeck,
} from '../src/context/MemoryDeckContext';
import {
  emitBackupRestored,
  emitBackupRestoring,
} from '../src/lib/backup/restoreSignal';
import {setSyncEngine} from '../src/lib/sync';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import type {SyncAdapter} from '../src/lib/sync/types';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const UID = 'uid-r9-596';
const HOUR = 60 * 60 * 1000;
const PATH = `users/${UID}/memoryCards`;
const DECK = '@memory_deck';

const card = (
  verseKey: string,
  updatedAt: number,
): MockData & {updatedAt: number} => {
  const [bookName, chapter, verse] = verseKey.split('/');
  return {
    verseKey,
    bookName,
    chapter: Number(chapter),
    verse: Number(verse),
    text: 'Porque de tal manera amo Dios al mundo',
    version: 'RVR1960',
    box: 2,
    dueAt: '2026-10-01T00:00:00.000Z',
    addedAt: '2026-09-01T00:00:00.000Z',
    lastReviewedAt: null,
    reviewCount: 1,
    lapseCount: 0,
    ease: 2.5,
    updatedAt,
  };
};

let engine: SyncEngine;
let hydrated = false;
function Capture() {
  hydrated = useMemoryDeck().hydrated;
  return <Text>x</Text>;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

/** El adaptador que el provider registro en el motor. */
const deckAdapter = () =>
  (
    engine as unknown as {adapters: Map<string, SyncAdapter<MockData>>}
  ).adapters.get('memoryCards')!;

/** Las tarjetas que `@memory_deck` tiene en el disco. */
const diskKeys = async (): Promise<string[]> => {
  const raw = await AsyncStorage.getItem(DECK);
  return raw ? Object.keys(JSON.parse(raw)).sort() : [];
};

const setItemMock = AsyncStorage.setItem as unknown as jest.Mock;
let realSet: (k: string, v: string) => Promise<void>;
/** Mientras es true, la escritura de `@memory_deck` falla (y nada mas). */
let deckWriteFails = false;

async function mountProvider(): Promise<void> {
  render(
    <MemoryDeckProvider>
      <Capture />
    </MemoryDeckProvider>,
  );
  await waitFor(() => expect(hydrated).toBe(true));
}

beforeEach(async () => {
  await AsyncStorage.clear();
  hydrated = false;
  deckWriteFails = false;
  mockListeners.clear();
  realSet = setItemMock.getMockImplementation()!;
  setItemMock.mockImplementation((k: string, v: string) =>
    deckWriteFails && k === DECK
      ? Promise.reject(new Error('disk full'))
      : realSet(k, v),
  );
  await AsyncStorage.setItem(
    DECK,
    JSON.stringify({'Luke/2/1': card('Luke/2/1', 1000)}),
  );
  engine = new SyncEngine();
  mockEngineCtx = {engine};
  setSyncEngine(engine);
});

afterEach(() => {
  engine.stop();
  cleanup();
  setSyncEngine(null);
  mockEngineCtx = undefined;
  setItemMock.mockImplementation(realSet);
});

describe('R9-596 — memoryCards: un apply remoto rechaza si no escribio en el disco', () => {
  it('applyRemoteUpsert: si la escritura de @memory_deck falla, rechaza', async () => {
    await mountProvider();
    deckWriteFails = true;
    let outcome = 'resolvio';
    await act(async () => {
      await deckAdapter()
        .applyRemoteUpsert('John/3/16', card('John/3/16', 2000))
        .catch((e: Error) => {
          outcome = `rechazo: ${e.message}`;
        });
      await settle();
    });

    expect({outcome, disco: await diskKeys()}).toEqual({
      outcome: 'rechazo: disk full',
      disco: ['Luke/2/1'],
    });
  });

  it('applyRemoteUpsert: con la escritura sana, resuelve con la tarjeta ya en el disco', async () => {
    await mountProvider();
    let enDiscoAlResolver: string[] = [];
    await act(async () => {
      await deckAdapter().applyRemoteUpsert(
        'John/3/16',
        card('John/3/16', 2000),
      );
      enDiscoAlResolver = await diskKeys();
      await settle();
    });

    expect(enDiscoAlResolver).toEqual(['John/3/16', 'Luke/2/1']);
  });

  it('applyRemoteDelete: si la escritura de @memory_deck falla, rechaza', async () => {
    await mountProvider();
    deckWriteFails = true;
    let outcome = 'resolvio';
    await act(async () => {
      await deckAdapter()
        .applyRemoteDelete('Luke/2/1')
        .catch((e: Error) => {
          outcome = `rechazo: ${e.message}`;
        });
      await settle();
    });

    expect({outcome, disco: await diskKeys()}).toEqual({
      outcome: 'rechazo: disk full',
      disco: ['Luke/2/1'],
    });
  });

  it('mientras un respaldo escribe, el upsert no escribe: espera a la recarga y resuelve con las dos tarjetas en el disco (R9-278)', async () => {
    await mountProvider();
    emitBackupRestoring();
    const deckWrites = () =>
      setItemMock.mock.calls.filter(([k]) => k === DECK).length;
    const before = deckWrites();
    let outcome = 'pendiente';
    await act(async () => {
      void deckAdapter()
        .applyRemoteUpsert('John/3/16', card('John/3/16', 2000))
        .then(
          () => (outcome = 'resolvio'),
          (e: Error) => (outcome = `rechazo: ${e.message}`),
        );
      await settle();
    });
    const duranteElRespaldo = {outcome, escrituras: deckWrites() - before};

    // El respaldo escribe su mazo y avisa: la recarga lo lee y pone encima el
    // upsert, y esa escritura es la que lo resuelve.
    await act(async () => {
      await AsyncStorage.setItem(
        DECK,
        JSON.stringify({'Mark/9/9': card('Mark/9/9', 1500)}),
      );
      emitBackupRestored();
      await settle();
    });

    expect({duranteElRespaldo, outcome, disco: await diskKeys()}).toEqual({
      duranteElRespaldo: {outcome: 'pendiente', escrituras: 0},
      outcome: 'resolvio',
      disco: ['John/3/16', 'Mark/9/9'],
    });
  });

  it('con el motor real: la tarjeta remota que no se pudo escribir no mueve el cursor', async () => {
    const T0 = Date.now() - 2 * HOUR;
    const T = Date.now() - HOUR;
    await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
    await AsyncStorage.setItem(
      cursorStorageKey('memoryCards', UID),
      String(T0),
    );
    await mountProvider();
    await act(async () => {
      await engine.start(UID);
      await settle();
    });
    // CONTROL: el cursor arranca en T0.
    expect(engine.__getCursorForTests('memoryCards')).toBe(T0);

    // El otro telefono agrega John/3/16 (T), y la escritura del mazo falla.
    deckWriteFails = true;
    await act(async () => {
      mockListeners.get(PATH)!(
        mockSnapshot([{id: 'John/3/16', data: card('John/3/16', T)}]),
      );
      await settle();
    });
    await act(settle);

    // Sin el arreglo, el cursor pasaba a T y el disco no tenia la tarjeta: al
    // reiniciar, el listener pide `updatedAt > T` y no la entrega nunca.
    expect({
      cursor: engine.__getCursorForTests('memoryCards'),
      cursorEnDisco: await AsyncStorage.getItem(
        cursorStorageKey('memoryCards', UID),
      ),
      disco: await diskKeys(),
    }).toEqual({
      cursor: T0,
      cursorEnDisco: String(T0),
      disco: ['Luke/2/1'],
    });
  });
});
