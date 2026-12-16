/**
 * R9-126 (S230, carril S) — el sello de un repaso hecho sobre una tarjeta
 * con el reloj adelantado.
 *
 * La tarjeta local la escribió otro aparato con su reloj 10 minutos adelante.
 * `applyReview` sellaba con el «ahora» de este aparato: el repaso salía con
 * un reloj MENOR que el de la copia que reemplaza (el otro aparato lo
 * ignoraba; la regla LWW del servidor lo va a negar). El sello es
 * `nextUpdatedAt(reloj de la tarjeta, ahora)`. La agenda (`dueAt`,
 * `lastReviewedAt`) sigue en el «ahora» real.
 *
 * El `MemoryDeckProvider` real, con `applyReview` real y AsyncStorage (su
 * mock de jest) como disco. La copia del otro aparato entra por el adaptador
 * que el provider registra (`applyRemoteUpsert`). «Reiniciar» es desmontar el
 * provider y montar otro sobre el mismo disco.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Text} from 'react-native';
import {act, render, waitFor} from '@testing-library/react-native';

jest.mock('../src/lib/memory/reviewEventStore', () => ({
  __esModule: true,
  getAllReviewEvents: jest.fn().mockResolvedValue([]),
  addReviewEvent: jest.fn().mockResolvedValue(undefined),
  getReviewEventById: jest.fn().mockResolvedValue(null),
  removeReviewEvent: jest.fn().mockResolvedValue(undefined),
}));

/** El adaptador que el provider registra, para entregarle la copia remota. */
type Adapter = {
  applyRemoteUpsert: (
    id: string,
    data: Record<string, unknown>,
  ) => Promise<void>;
};
const mockAdapter: {current: Adapter | null} = {current: null};
const mockContextEngine = {
  register: (a: Adapter) => {
    mockAdapter.current = a;
  },
  unregister: () => {
    mockAdapter.current = null;
  },
};
jest.mock('../src/context/SyncEngineContext', () => ({
  ...jest.requireActual('../src/context/SyncEngineContext'),
  useSyncEngineOptional: () => ({engine: mockContextEngine}),
}));

import {
  MemoryDeckProvider,
  useMemoryDeck,
  type MemoryDeckContextValue,
} from '../src/context/MemoryDeckContext';
import {setSyncEngine, type SyncEngine} from '../src/lib/sync';

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const DIEZ_MIN = 10 * 60 * 1000;
const ADELANTADO = AHORA + DIEZ_MIN;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const CLAVE = 'John/3/16';
const DISCO = '@memory_deck';

const queueWrite = jest.fn();
const queueDelete = jest.fn();

let deck: MemoryDeckContextValue | null = null;
function Capture() {
  deck = useMemoryDeck();
  return <Text>{deck.cards.length}</Text>;
}

let montado: ReturnType<typeof render> | null = null;

/** Un arranque de la app sobre el disco como está. */
async function arrancar(): Promise<void> {
  deck = null;
  montado = render(
    <MemoryDeckProvider>
      <Capture />
    </MemoryDeckProvider>,
  );
  await waitFor(() => expect(deck?.hydrated).toBe(true));
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

/** El motor entrega la tarjeta del otro aparato, con su reloj. */
async function llegaLaCopia(reloj: number): Promise<void> {
  await act(async () => {
    await mockAdapter.current!.applyRemoteUpsert(CLAVE, {
      verseKey: CLAVE,
      bookName: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera amó Dios al mundo',
      version: 'RVR1960',
      box: 2,
      dueAt: '2026-12-01T00:00:00.000Z',
      addedAt: '2026-11-01T00:00:00.000Z',
      lastReviewedAt: '2026-11-20T00:00:00.000Z',
      reviewCount: 1,
      lapseCount: 0,
      ease: 1,
      updatedAt: reloj,
    });
  });
}

type EnDisco = {updatedAt: number; lastReviewedAt: string; dueAt: string};

async function enDisco(clave: string = CLAVE): Promise<EnDisco | undefined> {
  const raw = await AsyncStorage.getItem(DISCO);
  return raw ? (JSON.parse(raw) as Record<string, EnDisco>)[clave] : undefined;
}

function relojDelEstado(clave: string = CLAVE): number | undefined {
  return deck!.cards.find(c => c.verseKey === clave)?.updatedAt;
}

/** Los relojes de lo encolado para `clave`, en orden. */
function relojesEncolados(clave: string = CLAVE): unknown[] {
  return queueWrite.mock.calls
    .filter(([collection, id]) => collection === 'memoryCards' && id === clave)
    .map(([, , payload]) => (payload as {updatedAt: unknown}).updatedAt);
}

/** Un repaso, y la espera a que el mazo con él llegue al disco. */
async function repasar(esperado: number): Promise<void> {
  await act(async () => {
    deck!.reviewCard(CLAVE, 'good');
  });
  await waitFor(async () =>
    expect((await enDisco())?.updatedAt).toBe(esperado),
  );
}

beforeEach(async () => {
  // Solo el reloj: `reviewCard` lo lee con `new Date()`.
  jest.useFakeTimers({
    now: AHORA,
    doNotFake: [
      'nextTick',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
  queueWrite.mockReset();
  queueDelete.mockReset();
  await AsyncStorage.clear();
  setSyncEngine({queueWrite, queueDelete} as unknown as SyncEngine);
});

afterEach(() => {
  montado?.unmount();
  montado = null;
  setSyncEngine(null);
  jest.useRealTimers();
});

describe('R9-126 (S230) — repasar una tarjeta (`reviewCard`)', () => {
  it('sobre una copia con el reloj +10 min: el sello es el de la copia + 1, en el disco, en el estado y en lo encolado', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    expect((await enDisco())?.updatedAt).toBe(ADELANTADO);

    await repasar(ADELANTADO + 1);

    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
    expect(relojDelEstado()).toBe(ADELANTADO + 1);
    // La agenda no sigue al reloj adelantado: es el «ahora» de este aparato.
    const tarjeta = await enDisco();
    expect(tarjeta?.lastReviewedAt).toBe(new Date(AHORA).toISOString());
    expect(Date.parse(tarjeta!.dueAt) - AHORA).toBeLessThan(
      40 * 24 * 60 * 60 * 1000,
    );
    expect(queueWrite.mock.calls[0][2]).toMatchObject({
      lastReviewedAt: new Date(AHORA).toISOString(),
      reviewCount: 2,
    });
  });

  it('el segundo repaso queda en +2, y el tercero, tras reiniciar, en +3', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    await repasar(ADELANTADO + 1);

    await repasar(ADELANTADO + 2);
    expect(relojesEncolados()).toEqual([ADELANTADO + 1, ADELANTADO + 2]);
    expect(relojDelEstado()).toBe(ADELANTADO + 2);

    // La app se cierra: el provider y su mazo en memoria se pierden.
    montado!.unmount();
    queueWrite.mockReset();
    await arrancar();
    expect(relojDelEstado()).toBe(ADELANTADO + 2);

    await repasar(ADELANTADO + 3);
    expect(relojesEncolados()).toEqual([ADELANTADO + 3]);
    expect(relojDelEstado()).toBe(ADELANTADO + 3);
  });

  it('control — sobre una copia con el reloj viejo: el sello es «ahora»', async () => {
    await arrancar();
    await llegaLaCopia(VIEJO);

    await repasar(AHORA);

    expect(relojesEncolados()).toEqual([AHORA]);
    expect(relojDelEstado()).toBe(AHORA);
  });

  it('control — un alta (sin copia previa): el sello es «ahora»', async () => {
    await arrancar();

    await act(async () => {
      deck!.addCard({
        bookName: 'Psalms',
        chapter: 23,
        verse: 1,
        text: 'Jehová es mi pastor',
        version: 'RVR1960',
      });
    });
    await waitFor(async () =>
      expect((await enDisco('Psalms/23/1'))?.updatedAt).toBe(AHORA),
    );

    expect(relojesEncolados('Psalms/23/1')).toEqual([AHORA]);
    expect(relojDelEstado('Psalms/23/1')).toBe(AHORA);
  });
});

describe('R9-126 (S230) — quitar una tarjeta (`removeCard`)', () => {
  // El provider no sella nada al borrar: la lápida la arma el motor
  // (`tombstoneEntity`, carril E) sobre la tarjeta que el provider le pasa,
  // leída del mazo en ese momento: lleva el reloj del último repaso.
  it('le pasa al motor la tarjeta con el reloj del último repaso', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    await repasar(ADELANTADO + 1);

    await act(async () => {
      deck!.removeCard(CLAVE);
    });

    expect(queueDelete).toHaveBeenCalledTimes(1);
    expect(queueDelete.mock.calls[0][2]).toMatchObject({
      verseKey: CLAVE,
      updatedAt: ADELANTADO + 1,
    });
  });
});

describe('R9-936 (S233) — volver a agregar una tarjeta (`addCard`) sobre su lapida adelantada', () => {
  it('quitada sobre una copia +10 min (la lapida que el motor conoce lleva + 1): el alta va un paso por delante, en el disco, en el estado y en lo encolado; `addedAt` y `dueAt` en «ahora»', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    await act(async () => {
      deck!.removeCard(CLAVE);
    });
    setSyncEngine({
      queueWrite,
      queueDelete,
      newestKnownClock: (collection: string, id: string) =>
        collection === 'memoryCards' && id === CLAVE ? ADELANTADO + 1 : 0,
    } as unknown as SyncEngine);

    await act(async () => {
      deck!.addCard({
        bookName: 'John',
        chapter: 3,
        verse: 16,
        text: 'Porque de tal manera amó Dios al mundo',
        version: 'RVR1960',
      });
    });
    await waitFor(async () =>
      expect((await enDisco())?.updatedAt).toBe(ADELANTADO + 2),
    );

    expect(relojesEncolados()).toEqual([ADELANTADO + 2]);
    expect(relojDelEstado()).toBe(ADELANTADO + 2);
    const tarjeta = deck!.cards.find(c => c.verseKey === CLAVE)!;
    expect(tarjeta.addedAt).toBe(new Date(AHORA).toISOString());
    expect(tarjeta.dueAt).toBe(new Date(AHORA).toISOString());
  });
});

describe('R9-943 (S233) — repasar una tarjeta con su conflicto a la vista («lo suyo» +10 min, la tarjeta «lo mio» en el reloj viejo)', () => {
  it('el sello va un paso por delante de «lo suyo», en el disco, en el estado y en lo encolado; la agenda sigue en «ahora»', async () => {
    await arrancar();
    await llegaLaCopia(VIEJO);
    setSyncEngine({
      queueWrite,
      queueDelete,
      newestKnownClock: (collection: string, id: string) =>
        collection === 'memoryCards' && id === CLAVE ? ADELANTADO : 0,
    } as unknown as SyncEngine);

    await repasar(ADELANTADO + 1);

    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
    expect(relojDelEstado()).toBe(ADELANTADO + 1);
    expect((await enDisco())?.lastReviewedAt).toBe(
      new Date(AHORA).toISOString(),
    );
  });
});
