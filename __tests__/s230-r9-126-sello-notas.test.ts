/**
 * R9-126 (S230, carril S) — el sello de una edición de una nota hecha sobre
 * una copia con el reloj adelantado: `bibleDB.updateNote`.
 *
 * La nota local la escribió otro aparato con su reloj 10 minutos adelante.
 * `updateNote` sellaba la fila con «ahora», y el que llamaba sellaba el
 * payload con OTRO «ahora»: los dos MENORES que el reloj de la copia que
 * reemplazan (el otro aparato ignoraba la edición; la regla LWW del servidor
 * la va a negar), y distintos entre sí. `updateNote` escribe
 * `nextUpdatedAt(reloj de la fila)` y lo devuelve, para el payload.
 *
 * Lo REAL: `BibleDatabase` y su esquema (`createSchema`), sobre un SQLite
 * real (`node:sqlite`); la copia del otro aparato la escribe
 * `applyRemoteNote`, como el adaptador de sync; el payload lo arma
 * `buildNoteRemotePayload` con lo que `updateNote` devuelve, como el lector
 * y la lectio (sus pruebas: `s230-r9-126-sello-notas-lector` y
 * `-lectio`). «Reiniciar» es una `BibleDatabase` nueva sobre el mismo archivo.
 */
import {DatabaseSync} from 'node:sqlite';
import {BibleDatabase} from '../src/lib/database';
import {buildNoteRemotePayload} from '../src/lib/sync/adapters/notes';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';
import type {Note} from '../src/types/bible';

/** expo-sqlite's async surface over a synchronous node:sqlite database. */
class NodeSqlite {
  constructor(readonly raw: DatabaseSync = new DatabaseSync(':memory:')) {}
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.raw.exec(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.exec('BEGIN');
    try {
      await fn();
      this.raw.exec('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const DIEZ_MIN = 10 * 60 * 1000;
const ADELANTADO = AHORA + DIEZ_MIN;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const ID = 'vnote:John:3:16';
const iso = (ms: number) => new Date(ms).toISOString();

/** Un arranque de la app sobre el archivo `raw` (uno nuevo si no se pasa). */
async function arrancar(raw?: DatabaseSync) {
  const sqlite = new NodeSqlite(raw);
  const db = new BibleDatabase();
  const internals = db as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = sqlite;
  await internals.createSchema();
  internals.initialized = true;
  return {db, raw: sqlite.raw};
}

/** La copia del otro aparato, como la escribe el adaptador de sync. */
async function llegaLaCopia(db: BibleDatabase, reloj: number): Promise<void> {
  await db.applyRemoteNote(
    {
      id: ID,
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera amó Dios al mundo…',
      note: 'la nota del otro aparato',
      createdAt: iso(VIEJO),
      updatedAt: iso(reloj),
    },
    true,
  );
}

function relojDeLaFila(raw: DatabaseSync): string | undefined {
  const row = raw
    .prepare('SELECT updated_at FROM notes WHERE id = ?')
    .get(ID) as {updated_at: string} | undefined;
  return row?.updated_at;
}

/** Edita como el lector y la lectio: la fila leída, `updateNote`, el payload. */
async function editar(db: BibleDatabase, texto: string) {
  const existente = (await db.getNoteForVerse('John', 3, 16)) as Note;
  const escrito = await db.updateNote(existente.id, texto);
  const payload = buildNoteRemotePayload({
    ...existente,
    note: texto,
    updatedAt: escrito,
  });
  return {escrito, payload};
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('R9-126 (S230) — editar una nota (`bibleDB.updateNote`)', () => {
  it('sobre una copia con el reloj +10 min: el sello es el de la copia + 1, en la fila y en lo que devuelve para el payload', async () => {
    const {db, raw} = await arrancar();
    await llegaLaCopia(db, ADELANTADO);
    expect(relojDeLaFila(raw)).toBe(iso(ADELANTADO));

    const {escrito, payload} = await editar(db, 'mi nota');

    expect(relojDeLaFila(raw)).toBe(iso(ADELANTADO + 1));
    expect(escrito).toBe(iso(ADELANTADO + 1));
    expect(payload.updatedAt).toBe(ADELANTADO + 1);
    expect(payload.note).toBe('mi nota');
  });

  it('la segunda edición queda en +2, y la tercera, tras reiniciar, en +3', async () => {
    const a = await arrancar();
    await llegaLaCopia(a.db, ADELANTADO);
    await editar(a.db, 'uno');

    const segunda = await editar(a.db, 'dos');
    expect(relojDeLaFila(a.raw)).toBe(iso(ADELANTADO + 2));
    expect(segunda.payload.updatedAt).toBe(ADELANTADO + 2);

    // La app se cierra: la `BibleDatabase` se pierde; el archivo no.
    const b = await arrancar(a.raw);
    const tercera = await editar(b.db, 'tres');
    expect(relojDeLaFila(b.raw)).toBe(iso(ADELANTADO + 3));
    expect(tercera.payload.updatedAt).toBe(ADELANTADO + 3);
  });

  it('control — sobre una copia con el reloj viejo: el sello es «ahora»', async () => {
    const {db, raw} = await arrancar();
    await llegaLaCopia(db, VIEJO);

    const {escrito, payload} = await editar(db, 'mi nota');

    expect(relojDeLaFila(raw)).toBe(iso(AHORA));
    expect(escrito).toBe(iso(AHORA));
    expect(payload.updatedAt).toBe(AHORA);
  });

  it('control — sin fila con ese id: rechaza, como antes, y no escribe nada', async () => {
    const {db, raw} = await arrancar();

    await expect(db.updateNote(ID, 'mi nota')).rejects.toThrow(
      `updateNote: no note with id ${ID}`,
    );
    expect(relojDeLaFila(raw)).toBeUndefined();
  });
});

describe('R9-943 (S233) — editar una nota con su conflicto a la vista («lo suyo» +10 min, la fila «lo mio» en el reloj viejo)', () => {
  afterEach(() => setSyncEngine(null));

  it('el sello va un paso por delante de «lo suyo», en la fila y en lo que devuelve para el payload', async () => {
    const {db, raw} = await arrancar();
    await llegaLaCopia(db, VIEJO);
    setSyncEngine({
      newestKnownClock: (collection: string, id: string) =>
        collection === 'notes' && id === ID ? ADELANTADO : 0,
    } as unknown as SyncEngine);

    const {escrito, payload} = await editar(db, 'mi nota');

    expect(relojDeLaFila(raw)).toBe(iso(ADELANTADO + 1));
    expect(escrito).toBe(iso(ADELANTADO + 1));
    expect(payload.updatedAt).toBe(ADELANTADO + 1);
  });
});
