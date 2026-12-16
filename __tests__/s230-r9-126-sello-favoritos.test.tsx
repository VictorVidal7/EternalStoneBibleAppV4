/**
 * R9-126 (S230, carril S) — el sello de una edición de un favorito hecha
 * sobre una copia con el reloj adelantado.
 *
 * La copia local la escribió otro aparato con su reloj 10 minutos adelante.
 * `updateFavorite` sellaba con `Date.now()`: la edición salía con un reloj
 * MENOR que el de la copia que reemplaza (el otro aparato la ignoraba; la
 * regla LWW del servidor la va a negar). El sello es `nextUpdatedAt(reloj de
 * la fila)`, y es el mismo en la fila, en el estado y en lo encolado.
 *
 * El `FavoritesProvider` real sobre el `bibleDB` real, sobre un SQLite real
 * (sql.js): ningún método de la base está simulado, solo su apertura nativa.
 * La copia del otro aparato entra por el adaptador que el provider registra
 * (`applyRemoteUpsert`), como la entrega el motor. «Reiniciar» es desmontar
 * el provider y montar otro sobre el mismo archivo.
 */
import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';
import initSqlJs, {SqlJsDatabase, SqlJsStaticApi} from 'sql.js/dist/sql-asm.js';

type Param = string | number | null;

/** Lo que los métodos de favoritos de `BibleDatabase` llaman de expo-sqlite. */
class RealSqlJsAdapter {
  constructor(private readonly raw: SqlJsDatabase) {}

  async runAsync(
    sql: string,
    params: Param[] = [],
  ): Promise<{changes: number; lastInsertRowId: number}> {
    const stmt = this.raw.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
    return {changes: this.raw.getRowsModified(), lastInsertRowId: 0};
  }

  async getAllAsync<T>(sql: string, params: Param[] = []): Promise<T[]> {
    const stmt = this.raw.prepare(sql);
    const rows: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
    } finally {
      stmt.free();
    }
    return rows;
  }

  async getFirstAsync<T>(sql: string, params: Param[] = []): Promise<T | null> {
    return (await this.getAllAsync<T>(sql, params))[0] ?? null;
  }
}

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

import bibleDB from '../src/lib/database';
import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {setSyncEngine, type SyncEngine} from '../src/lib/sync';
import {logger} from '../src/lib/utils/logger';

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const DIEZ_MIN = 10 * 60 * 1000;
const ADELANTADO = AHORA + DIEZ_MIN;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const ID = 'fav-otro-aparato';

const queueWrite = jest.fn();
const queueDelete = jest.fn();
const intend = jest.fn(async () => undefined);

let SQL: SqlJsStaticApi;
let raw: SqlJsDatabase;
beforeAll(async () => {
  SQL = await initSqlJs();
});

let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  return <Text>{captured.favorites.length}</Text>;
}

let montado: ReturnType<typeof render> | null = null;

/** Un arranque de la app sobre el archivo `raw`. */
async function arrancar(): Promise<void> {
  captured = null;
  (bibleDB as unknown as {db: RealSqlJsAdapter}).db = new RealSqlJsAdapter(raw);
  montado = render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
  await waitFor(() => expect(captured?.loading).toBe(false));
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

/** El motor entrega la copia del otro aparato, con su reloj. */
async function llegaLaCopia(reloj: number): Promise<void> {
  await act(async () => {
    await mockAdapter.current!.applyRemoteUpsert(ID, {
      verseId: 'Psalms_23_1',
      book: 'Psalms',
      chapter: 23,
      verse: 1,
      text: 'Jehová es mi pastor; nada me faltará.',
      category: 'promise',
      rating: 3,
      tags: [],
      note: 'la nota del otro aparato',
      createdAt: VIEJO,
      updatedAt: reloj,
    });
  });
}

function relojDeLaFila(id: string = ID): number | null {
  const res = raw.exec('SELECT updated_at FROM favorites WHERE id = ?', [id]);
  return res.length === 0 ? null : Number(res[0].values[0][0]);
}

function relojDelEstado(id: string = ID): number | undefined {
  return captured!.favorites.find(f => f.id === id)?.updatedAt;
}

/** Los relojes de lo encolado para `id`, en orden. */
function relojesEncolados(id: string = ID): unknown[] {
  return queueWrite.mock.calls
    .filter(([collection, docId]) => collection === 'favorites' && docId === id)
    .map(([, , payload]) => (payload as {updatedAt: unknown}).updatedAt);
}

async function editar(
  updates: Parameters<FavoritesContextType['updateFavorite']>[1],
  id: string = ID,
): Promise<void> {
  await act(async () => {
    await captured!.updateFavorite(id, updates);
  });
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(bibleDB, 'initialize').mockResolvedValue(undefined);
  queueWrite.mockReset();
  queueDelete.mockReset();
  raw = new SQL.Database();
  // La tabla, como la crea `createSchema`.
  raw.run(`
    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY,
      verse_id TEXT NOT NULL,
      book_name TEXT NOT NULL,
      chapter INTEGER NOT NULL,
      verse INTEGER NOT NULL,
      text TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'other',
      rating INTEGER NOT NULL DEFAULT 5 CHECK (rating >= 1 AND rating <= 5),
      tags TEXT,
      note TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  setSyncEngine({queueWrite, queueDelete, intend} as unknown as SyncEngine);
});

afterEach(() => {
  cleanup();
  setSyncEngine(null);
  jest.restoreAllMocks();
});

describe('R9-126 (S230) — editar un favorito (`updateFavorite`)', () => {
  it('sobre una copia con el reloj +10 min: el sello es el de la copia + 1, en la fila, en el estado y en lo encolado', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    expect(relojDeLaFila()).toBe(ADELANTADO);

    await editar({note: 'mi nota'});

    expect(relojDeLaFila()).toBe(ADELANTADO + 1);
    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
    expect(relojDelEstado()).toBe(ADELANTADO + 1);
    expect(queueWrite.mock.calls[0][2]).toMatchObject({note: 'mi nota'});
  });

  it('la segunda edición queda en +2, y la tercera, tras reiniciar, en +3', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    await editar({note: 'uno'});

    await editar({tags: ['Esperanza']});
    expect(relojDeLaFila()).toBe(ADELANTADO + 2);
    expect(relojesEncolados()).toEqual([ADELANTADO + 1, ADELANTADO + 2]);
    expect(relojDelEstado()).toBe(ADELANTADO + 2);

    // La app se cierra: el provider y su estado se pierden; el archivo no.
    montado!.unmount();
    queueWrite.mockReset();
    await arrancar();
    expect(relojDelEstado()).toBe(ADELANTADO + 2);

    await editar({rating: 5});
    expect(relojDeLaFila()).toBe(ADELANTADO + 3);
    expect(relojesEncolados()).toEqual([ADELANTADO + 3]);
    expect(relojDelEstado()).toBe(ADELANTADO + 3);
  });

  it('dos ediciones seguidas, sin render entre ellas: +1 y +2', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);

    await act(async () => {
      await captured!.updateFavorite(ID, {note: 'uno'});
      await captured!.updateFavorite(ID, {note: 'dos'});
    });

    expect(relojesEncolados()).toEqual([ADELANTADO + 1, ADELANTADO + 2]);
    expect(relojDeLaFila()).toBe(ADELANTADO + 2);
    expect(relojDelEstado()).toBe(ADELANTADO + 2);
  });

  it('control — sobre una copia con el reloj viejo: el sello es «ahora»', async () => {
    await arrancar();
    await llegaLaCopia(VIEJO);

    await editar({note: 'mi nota'});

    expect(relojDeLaFila()).toBe(AHORA);
    expect(relojesEncolados()).toEqual([AHORA]);
    expect(relojDelEstado()).toBe(AHORA);
  });

  it('control — un alta (sin copia previa): el sello es «ahora»', async () => {
    await arrancar();

    await act(async () => {
      await captured!.addFavorite(
        {book: 'John', chapter: 3, verse: 16, text: 'Porque de tal manera…'},
        'promise',
      );
    });

    const id = queueWrite.mock.calls[0][1] as string;
    expect(relojDeLaFila(id)).toBe(AHORA);
    expect(relojesEncolados(id)).toEqual([AHORA]);
    expect(relojDelEstado(id)).toBe(AHORA);
  });
});

describe('R9-126 (S230) — quitar un favorito (`removeFavorite`)', () => {
  // El provider no sella nada al borrar: la lápida la arma el motor
  // (`tombstoneEntity`, carril E) sobre la última copia conocida que el
  // provider le pasa. Esa copia lleva el reloj de la última edición.
  it('le pasa al motor la copia con el reloj de la última edición', async () => {
    await arrancar();
    await llegaLaCopia(ADELANTADO);
    await editar({note: 'mi nota'});

    await act(async () => {
      await captured!.removeFavorite(ID);
    });

    expect(queueDelete).toHaveBeenCalledTimes(1);
    expect(queueDelete.mock.calls[0][2]).toMatchObject({
      updatedAt: ADELANTADO + 1,
      note: 'mi nota',
    });
    expect(relojDeLaFila()).toBeNull();
  });
});

describe('R9-943 (S233) — editar un favorito con su conflicto a la vista («lo suyo» +10 min, la fila «lo mio» en el reloj viejo)', () => {
  it('el sello va un paso por delante de «lo suyo», en la fila, en el estado y en lo encolado', async () => {
    await arrancar();
    await llegaLaCopia(VIEJO);
    setSyncEngine({
      queueWrite,
      queueDelete,
      intend,
      newestKnownClock: (collection: string, id: string) =>
        collection === 'favorites' && id === ID ? ADELANTADO : 0,
    } as unknown as SyncEngine);

    await editar({note: 'mi nota'});

    expect(relojDeLaFila()).toBe(ADELANTADO + 1);
    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
    expect(relojDelEstado()).toBe(ADELANTADO + 1);
  });
});
