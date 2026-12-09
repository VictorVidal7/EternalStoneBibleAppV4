/**
 * R9-102 — editar un favorito tiene que encolar su subida SIEMPRE.
 *
 * `updateFavorite` solo llamaba a `queueWrite` si una variable de afuera
 * (`mergedForSync`) quedaba asignada DENTRO del actualizador de
 * `setFavorites`. React ejecuta ese actualizador en el acto solo cuando la
 * fibra no tiene trabajo pendiente (el atajo de «eager state»); si lo tiene, lo
 * corre en el siguiente render, y en la linea de abajo la variable vale
 * `undefined`. La edicion se veia en pantalla y nunca llegaba a la cola:
 * `pendingWrites` en 0, la nube sin el cambio, y la siguiente edicion del mismo
 * favorito desde otro dispositivo lo pisaba por LWW. Afecta tambien a las
 * colecciones, que son etiquetas de favoritos.
 *
 * El provider y el reconciliador son los REALES. Lo que se sustituye es SQLite
 * (una tabla en memoria con la misma semantica de UPDATE parcial) y el motor
 * de sync, instalado con `setSyncEngine` para ver exactamente que se encola.
 *
 * La trampa que cazo la sesion 19: sin trabajo pendiente en la fibra, el
 * actualizador corre en el acto y la prueba pasa con el bug puesto. Por eso
 * cada prueba edita DENTRO de un `act` en el que ya hay un `setFavorites` sin
 * renderizar, y lleva un control que lo comprueba.
 */

import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';

type Row = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  note?: string | null;
  createdAt: number;
  updatedAt: number;
};

/** La tabla `favorites`, en memoria. `mock`-prefijada para la factoria. */
const mockRows = new Map<string, Row>();
const mockCopy = (r: Row): Row => ({...r, tags: [...r.tags]});
/** How many of the next `getFavoriteById` calls reject (R9-717). */
const mockGetFail = {current: 0};

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () =>
      Array.from(mockRows.values()).map(mockCopy),
    ),
    getFavoriteById: jest.fn(async (id: string) => {
      if (mockGetFail.current > 0) {
        mockGetFail.current -= 1;
        throw new Error('read after write failed');
      }
      const row = mockRows.get(id);
      return row ? mockCopy(row) : null;
    }),
    addFavorite: jest.fn(async (f: Row) => {
      mockRows.set(f.id, mockCopy(f));
    }),
    // Misma semantica que el UPDATE real: solo toca los campos DEFINIDOS.
    updateFavorite: jest.fn(async (id: string, updates: Partial<Row>) => {
      const row = mockRows.get(id);
      if (!row) return;
      for (const k of [
        'category',
        'rating',
        'tags',
        'note',
        'updatedAt',
      ] as const) {
        if (updates[k] !== undefined) {
          (row as Record<string, unknown>)[k] = updates[k];
        }
      }
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRows.delete(id);
    }),
    // The INSERT OR REPLACE of `applyRemoteUpsert`, with its 12 parameters.
    executeSql: jest.fn(async (_sql: string, p: unknown[]) => {
      mockRows.set(p[0] as string, {
        id: p[0] as string,
        verseId: p[1] as string,
        book: p[2] as string,
        chapter: p[3] as number,
        verse: p[4] as number,
        text: p[5] as string,
        category: p[6] as string,
        rating: p[7] as number,
        tags: JSON.parse(p[8] as string) as string[],
        note: p[9] as string | null,
        createdAt: p[10] as number,
        updatedAt: p[11] as number,
      });
    }),
  },
}));

/**
 * The adapter the provider registers, caught by an engine stub given through
 * `useSyncEngineOptional` (R9-717: a remote change has to reach the list the
 * failed-read path queues from). The queue itself is still `setSyncEngine`.
 */
const mockAdapter: {current: Record<string, unknown> | null} = {current: null};
const mockContextEngine = {
  register: (a: Record<string, unknown>) => {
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
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {setSyncEngine, type SyncEngine} from '../src/lib/sync';

const queueWrite = jest.fn();
// R9-205 — the provider awaits it before each write of a row.
const intend = jest.fn(async () => undefined);
const queueDelete = jest.fn();

let captured: FavoritesContextType | null = null;
let renders = 0;
function Capture() {
  captured = useFavorites();
  renders += 1;
  return <Text>{captured.favorites.length}</Text>;
}

async function mountAndSettle(): Promise<void> {
  render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
  await waitFor(() => expect(captured?.loading).toBe(false));
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

/** Lo que se encolo para `id`, en orden. */
function queuedFor(id: string): Array<Record<string, unknown>> {
  return queueWrite.mock.calls
    .filter(([collection, docId]) => collection === 'favorites' && docId === id)
    .map(([, , payload]) => payload as Record<string, unknown>);
}

beforeEach(() => {
  captured = null;
  renders = 0;
  queueWrite.mockReset();
  queueDelete.mockReset();
  mockGetFail.current = 0;
  mockRows.clear();
  mockRows.set('fav-1', {
    id: 'fav-1',
    verseId: 'Salmos_23_1',
    book: 'Salmos',
    chapter: 23,
    verse: 1,
    text: 'Jehová es mi pastor; nada me faltará.',
    category: 'promise',
    rating: 3,
    tags: [],
    note: 'nota vieja',
    createdAt: 1000,
    updatedAt: 1000,
  });
  setSyncEngine({queueWrite, queueDelete, intend} as unknown as SyncEngine);
});

// El render de una prueba no puede pisar el `captured` de la siguiente.
afterEach(() => {
  cleanup();
  setSyncEngine(null);
});

describe('R9-102 — editar un favorito encola su subida', () => {
  it('con trabajo pendiente en la fibra, la edicion se encola igual', async () => {
    await mountAndSettle();

    await act(async () => {
      const before = renders;
      // El flujo ordinario: la pestaña Favoritos llama a `refreshFavorites` al
      // ganar el foco, y eso deja un `setFavorites` por renderizar.
      await captured!.refreshFavorites();
      // Control del mecanismo: dentro de este `act` no se renderizo nada, asi
      // que la fibra del provider TIENE trabajo pendiente cuando llega la
      // edicion. Si algun dia `act` renderizara en cada `await`, es esto lo
      // que falla, y no la asercion de abajo pasando en falso.
      expect(renders).toBe(before);
      await captured!.updateFavorite('fav-1', {tags: ['Esperanza']});
      expect(renders).toBe(before);
    });

    // Pre-fix: `[]`. La edicion estaba en SQLite y en pantalla, y en ningun
    // otro sitio.
    const queued = queuedFor('fav-1');
    expect(queued).toHaveLength(1);
    // Y lo encolado es la fila ENTERA con la edicion, no solo el campo tocado:
    // `pushOne` escribe con `{merge: true}`, asi que una clave que falte
    // significa «conserva lo del servidor».
    expect(queued[0]).toMatchObject({
      tags: ['Esperanza'],
      note: 'nota vieja',
      rating: 3,
      category: 'promise',
      verseId: 'Salmos_23_1',
    });
    expect(queued[0].updatedAt).toBeGreaterThan(1000);
    // La otra mitad de la afirmacion: la pantalla muestra la edicion.
    expect(captured!.favorites.find(f => f.id === 'fav-1')?.tags).toEqual([
      'Esperanza',
    ]);
  });

  it('añadir y editar antes de que React renderice: la cola lleva la edicion', async () => {
    // El vecino, y es el que desarma un arreglo a medias: calcular la fila a
    // partir del estado de React (o de un ref que lo copia tras cada render)
    // no ve un favorito que se añadio hace un instante, ni la edicion anterior
    // del mismo favorito si todavia no se renderizo.
    await mountAndSettle();

    await act(async () => {
      const before = renders;
      await captured!.addFavorite(
        {
          book: 'Juan',
          chapter: 3,
          verse: 16,
          text: 'Porque de tal manera amó Dios al mundo…',
        },
        'promise',
      );
      const newId = queueWrite.mock.calls[0][1] as string;
      await captured!.updateFavorite(newId, {note: 'para el domingo'});
      await captured!.updateFavorite(newId, {tags: ['Evangelio']});
      // Control: nada se renderizo entre el alta y las dos ediciones.
      expect(renders).toBe(before);
    });

    const newId = queueWrite.mock.calls[0][1] as string;
    const queued = queuedFor(newId);
    // El alta, y una entrada por cada edicion. La cola del motor se queda con
    // la ULTIMA por id, asi que es esa la que tiene que llevar las dos.
    expect(queued).toHaveLength(3);
    expect(queued[2]).toMatchObject({
      note: 'para el domingo',
      tags: ['Evangelio'],
      category: 'promise',
    });
  });

  it('R9-155 — dos ediciones seguidas de un favorito que YA existia: la segunda lleva tambien la primera', async () => {
    // La prueba de arriba cubre «la edicion anterior del mismo favorito» solo
    // con un favorito NUEVO, que no esta en el estado de React. Un arreglo a
    // medias (la fila sale del ref que copia el estado, y de SQLite solo si
    // el favorito no esta en el ref) la pasaba, y perdia la primera edicion
    // de un favorito que ya existia: el ref todavia no la tiene.
    await mountAndSettle();

    await act(async () => {
      const before = renders;
      await captured!.updateFavorite('fav-1', {note: 'para el domingo'});
      await captured!.updateFavorite('fav-1', {tags: ['Evangelio']});
      // Control: nada se renderizo entre las dos ediciones.
      expect(renders).toBe(before);
    });

    const queued = queuedFor('fav-1');
    expect(queued).toHaveLength(2);
    // La cola del motor se queda con la ULTIMA por id. Con el arreglo a
    // medias: {note: 'nota vieja', tags: ['Evangelio']}.
    expect({note: queued[1].note, tags: queued[1].tags}).toEqual({
      note: 'para el domingo',
      tags: ['Evangelio'],
    });
  });

  it('editar un favorito que ya no existe no encola nada', async () => {
    // Control, y no discrimina contra R9-102 a proposito: el arreglo no puede
    // subir un favorito fantasma (borrado en otro dispositivo, o en otra
    // pestaña) que la nube ya tiene como lapida.
    // R9-867 (S213, decidido por Victor: «Bloquear + avisar») — y rechaza,
    // para que la pantalla diga que el cambio no se guardo.
    await mountAndSettle();
    let outcome = 'pending';
    await act(async () => {
      await captured!.updateFavorite('no-existe', {tags: ['x']}).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    expect(outcome).toBe('rejected');
    expect(queueWrite).not.toHaveBeenCalled();
  });
});

/**
 * R9-717 (revisor 3, S197) — since `updateFavorite` resolves once the UPDATE
 * landed, a read for sync (`getFavoriteById`) that failed left the edit in
 * SQLite and out of the queue for good: the user saw it saved and did not
 * retry, and nothing else sends it. It is queued now from the list the next
 * render will have, never from the ref that lags it.
 */
describe('R9-717 — the read for sync fails: the edit is queued all the same', () => {
  it('the read fails once: the queue gets the whole row with the edit', async () => {
    await mountAndSettle();
    mockGetFail.current = 1;
    let outcome = 'pending';
    await act(async () => {
      await captured!.updateFavorite('fav-1', {tags: ['Esperanza']}).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    expect(outcome).toBe('resolved');
    const queued = queuedFor('fav-1');
    // Pre-fix: `[]`.
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      tags: ['Esperanza'],
      note: 'nota vieja',
      rating: 3,
      category: 'promise',
      verseId: 'Salmos_23_1',
      createdAt: 1000,
      // The same clock the UPDATE wrote, as the happy path would send.
      updatedAt: mockRows.get('fav-1')!.updatedAt,
    });
    expect(queued[0].updatedAt).toBeGreaterThan(1000);
  });

  it('two edits before a render, the second read fails: it carries the first', async () => {
    // The field the ref would get wrong: it still has the old note, and sent
    // with the new `updatedAt` it would undo the first edit everywhere.
    await mountAndSettle();
    await act(async () => {
      const before = renders;
      await captured!.updateFavorite('fav-1', {note: 'para el domingo'});
      mockGetFail.current = 1;
      await captured!.updateFavorite('fav-1', {tags: ['Evangelio']});
      expect(renders).toBe(before);
    });
    const queued = queuedFor('fav-1');
    expect(queued).toHaveLength(2);
    expect({note: queued[1].note, tags: queued[1].tags}).toEqual({
      note: 'para el domingo',
      tags: ['Evangelio'],
    });
  });

  it('added and edited before a render, the read fails: the edit is queued', async () => {
    await mountAndSettle();
    await act(async () => {
      const before = renders;
      await captured!.addFavorite(
        {book: 'Juan', chapter: 3, verse: 16, text: 'Porque de tal manera…'},
        'promise',
      );
      const newId = queueWrite.mock.calls[0][1] as string;
      mockGetFail.current = 1;
      await captured!.updateFavorite(newId, {tags: ['Evangelio']});
      expect(renders).toBe(before);
    });
    const newId = queueWrite.mock.calls[0][1] as string;
    const queued = queuedFor(newId);
    expect(queued).toHaveLength(2);
    expect(queued[1]).toMatchObject({
      tags: ['Evangelio'],
      category: 'promise',
      verseId: expect.stringContaining('3_16'),
    });
  });

  it('removed and then edited before a render: nothing brings it back', async () => {
    // Control: the ref still has it until the render, and a write queued
    // after the tombstone would raise it again on every device.
    await mountAndSettle();
    await act(async () => {
      const before = renders;
      await captured!.removeFavorite('fav-1');
      mockGetFail.current = 1;
      await captured!.updateFavorite('fav-1', {tags: ['x']});
      expect(renders).toBe(before);
    });
    expect(queueDelete).toHaveBeenCalledTimes(1);
    expect(queuedFor('fav-1')).toEqual([]);
  });

  it('a queue that throws is logged, and the edit still resolves', async () => {
    await mountAndSettle();
    mockGetFail.current = 1;
    queueWrite.mockImplementationOnce(() => {
      throw new Error('queue down');
    });
    let outcome = 'pending';
    await act(async () => {
      await captured!.updateFavorite('fav-1', {tags: ['Esperanza']}).then(
        () => (outcome = 'resolved'),
        () => (outcome = 'rejected'),
      );
    });
    expect(outcome).toBe('resolved');
    expect(queueWrite).toHaveBeenCalledTimes(1);
  });
});

/**
 * R9-717 (revisor 10, S197) — a REMOTE change reaches `latestFavorites` too.
 * The engine applies it through `applyRemoteUpsert`/`applyRemoteDelete`, and
 * an edit made before the next render, whose read for sync fails, is queued
 * from that list. Through `setFavoritesState` (React only), the list would
 * keep the copy from before the remote change.
 */
describe('R9-717 — a remote change, then an edit whose read fails', () => {
  type RemoteAdapter = {
    applyRemoteUpsert: (id: string, data: unknown) => Promise<void>;
    applyRemoteDelete: (id: string) => Promise<void>;
  };
  const adapter = () => mockAdapter.current as unknown as RemoteAdapter;

  it('deleted remotely, then edited: nothing is queued (it does not come back)', async () => {
    await mountAndSettle();
    await act(async () => {
      const before = renders;
      await adapter().applyRemoteDelete('fav-1');
      mockGetFail.current = 1;
      await captured!.updateFavorite('fav-1', {tags: ['x']});
      // Control: nothing rendered between the remote delete and the edit.
      expect(renders).toBe(before);
    });
    // With the mutant: the old row, raised again over the tombstone.
    expect(queuedFor('fav-1')).toEqual([]);
  });

  it('edited remotely, then edited here: the queue has the remote row with the edit', async () => {
    await mountAndSettle();
    await act(async () => {
      const before = renders;
      await adapter().applyRemoteUpsert('fav-1', {
        ...mockRows.get('fav-1')!,
        note: 'nota remota',
        rating: 5,
        updatedAt: 2000,
      });
      mockGetFail.current = 1;
      await captured!.updateFavorite('fav-1', {tags: ['Esperanza']});
      expect(renders).toBe(before);
    });
    const queued = queuedFor('fav-1');
    expect(queued).toHaveLength(1);
    // With the mutant: `note: 'nota vieja', rating: 3`, which would undo the
    // remote edit everywhere with the newer `updatedAt`.
    expect({
      note: queued[0].note,
      rating: queued[0].rating,
      tags: queued[0].tags,
    }).toEqual({note: 'nota remota', rating: 5, tags: ['Esperanza']});
  });
});
