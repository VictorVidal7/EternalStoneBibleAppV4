/**
 * R9-145 — el libro de una nota que llega de la nube o de un respaldo.
 *
 * El lector busca la nota de un versículo por el nombre CANÓNICO del libro
 * (`getNoteForVerse` canonicaliza su argumento). Una nota guardada con
 * «Juan» no la veía: el lector mostraba el versículo sin nota y la pestaña de
 * Notas sí la listaba. Los dos caminos por los que un «Juan» entra sin pasar
 * por las pantallas son la nube (`notesSyncAdapter.applyRemoteUpsert`) y un
 * respaldo (`importBackup`). `29c956ac` (`R9-51`) los cerró: `applyRemoteNote`
 * canonicaliza lo que llega, y el import pliega las notas del archivo con
 * `mergeVerseNotes`, que escribe el libro canónico. Faltaba la prueba.
 *
 * Lo REAL: el adapter de notas, `parseBackupPayload` e `importBackup`, y
 * `bibleDB` (el `BibleDatabase` real y su esquema sobre un SQLite real,
 * `node:sqlite`), con el lector real (`getNoteForVerse`). Lo sustituido: el
 * motor de sync (se mira lo que el import le encola) y los logros.
 */

import {DatabaseSync} from 'node:sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Encolado = {
  collection: string;
  id: string;
  data: Record<string, unknown>;
  deleted?: boolean;
};
const mockRestaurado: Encolado[] = [];
/** Lo que el plegado del ARRANQUE encola (`pushNotesFold`). */
const mockEncoladoAlArrancar: Encolado[] = [];
/** La cuenta a la que va la restauración (`null`: ninguna en este teléfono). */
let mockCuenta: string | null = 'ana';
jest.mock('../src/lib/sync/instance', () => ({
  getSyncEngine: () => ({
    queueAccount: async () => mockCuenta,
    holdRemoteChanges: async () => () => {},
    // R9-949 (S234) — la nube ya contesto, y el motor no sabe nada mas nuevo.
    awaitServerCaughtUp: async () => true,
    newestKnownClock: () => 0,
    queueRestored: async (_account: string, writes: Encolado[]) => {
      mockRestaurado.push(...writes);
      return {withdraw: async () => {}, release: () => {}};
    },
    queueWrites: (writes: Encolado[]) => {
      mockEncoladoAlArrancar.push(...writes);
    },
  }),
  setSyncEngine: jest.fn(),
}));

jest.mock('@lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});

jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});

import bibleDB from '@lib/database';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  notesSyncAdapter,
  NOTES_VERSE_KEY_FLAG,
  migrateNotesToVerseKeys,
  __resetNotesFoldedForTests,
} from '../src/lib/sync/adapters/notes';
import {
  importBackup,
  parseBackupPayload,
  BACKUP_FORMAT_VERSION,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});
jest.spyOn(console, 'log').mockImplementation(() => {});

/** La superficie asíncrona de expo-sqlite sobre un `node:sqlite` síncrono
 *  (como en `notesVerseKeyR951.test.ts`). */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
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

type Internos = {
  db: NodeSqlite;
  initialized: boolean;
  notesFoldedHere: boolean;
  createSchema(): Promise<void>;
};
const internos = bibleDB as unknown as Internos;

/** Un teléfono recién instalado: el esquema real, sin notas y sin plegar. */
async function telefonoNuevo(): Promise<NodeSqlite> {
  const sqlite = new NodeSqlite();
  internos.db = sqlite;
  await internos.createSchema();
  // Esta tabla es de `HighlightService`; el respaldo la lee y la escribe.
  sqlite.raw.exec(
    `CREATE TABLE IF NOT EXISTS highlights (
       id TEXT PRIMARY KEY, verse_id TEXT UNIQUE, book_id TEXT, chapter INTEGER,
       verse INTEGER, color TEXT, category TEXT, note TEXT,
       created_at INTEGER, updated_at INTEGER)`,
  );
  internos.initialized = true;
  internos.notesFoldedHere = false;
  return sqlite;
}

/** Las filas de notas tal como están en SQLite. */
const filas = (sqlite: NodeSqlite) =>
  sqlite.raw
    .prepare('SELECT id, book_name, note FROM notes ORDER BY id')
    .all()
    .map(r => ({...(r as object)})) as Array<{
    id: string;
    book_name: string;
    note: string;
  }>;

/** Lo que el LECTOR ve en Juan 3:16, leyendo en español y en inglés. */
async function lectorVe(): Promise<{es: string | null; en: string | null}> {
  return {
    es: (await bibleDB.getNoteForVerse('Juan', 3, 16))?.note ?? null,
    en: (await bibleDB.getNoteForVerse('John', 3, 16))?.note ?? null,
  };
}

// Datos reales: Juan 3:16 (RVR1960 y KJV) y lo que un usuario escribió.
const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const KJV_316 =
  'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.';
const NOTA_JUAN = 'El amor de Dios no espera a que yo lo merezca.';
const NOTA_JOHN = 'Leído en el grupo del martes: «todo aquel» me incluye.';
const ID_VERSICULO = 'vnote:John:3:16';
const ID_VIEJO = 'note_1700000000000_aaaaaaaaa';
const ID_VIEJO_2 = 'note_1700000000001_bbbbbbbbb';
const T1 = '2026-03-01T08:00:00.000Z';
const T2 = '2026-03-05T08:00:00.000Z';

let sqlite: NodeSqlite;

beforeEach(async () => {
  await AsyncStorage.clear();
  __resetNotesFoldedForTests();
  setAchievementServiceInstance(null);
  mockRestaurado.length = 0;
  mockEncoladoAlArrancar.length = 0;
  mockCuenta = 'ana';
  sqlite = await telefonoNuevo();
});

describe('R9-145 — una nota «Juan» que llega de la NUBE queda con el libro canónico', () => {
  /** El doc como lo escribió un teléfono de antes del Sprint 58. */
  const docJuan = {
    book: 'Juan',
    chapter: 3,
    verse: 16,
    text: RVR_316,
    note: NOTA_JUAN,
    createdAt: Date.parse(T1),
    updatedAt: Date.parse(T1),
  };

  it.each([
    ['un id viejo, en un teléfono que todavía no plegó', ID_VIEJO, false],
    ['un id viejo, en un teléfono que ya plegó', ID_VIEJO, true],
    ['el id del versículo, en un teléfono que ya plegó', ID_VERSICULO, true],
  ])(
    '%s: el lector la ve, en español y en inglés',
    async (_caso, id, plegado) => {
      if (plegado) await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');

      await notesSyncAdapter.applyRemoteUpsert(id, docJuan);

      // Sin canonicalizar lo que llega (`applyRemoteNote`): `book_name: 'Juan'`
      // y el lector sin nota, con la fila en la tabla.
      expect({filas: filas(sqlite), lectorVe: await lectorVe()}).toEqual({
        filas: [
          {
            id: plegado ? ID_VERSICULO : id,
            book_name: 'John',
            note: NOTA_JUAN,
          },
        ],
        lectorVe: {es: NOTA_JUAN, en: NOTA_JUAN},
      });
    },
  );

  it('un id viejo con «Juan», sobre la nota que este teléfono ya tiene del versículo: se pliegan en UNA fila, sin perder ninguna de las dos', async () => {
    await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
    await bibleDB.addNote({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: KJV_316,
      note: NOTA_JOHN,
      createdAt: T2,
      updatedAt: T2,
    });

    await notesSyncAdapter.applyRemoteUpsert(ID_VIEJO, docJuan);

    // Sin canonicalizar lo que llega: la búsqueda de la fila del versículo
    // (por «Juan») no encuentra la de este teléfono, y la que llega la pisa.
    const junta = `${NOTA_JUAN}\n\n${NOTA_JOHN}`;
    expect({filas: filas(sqlite), lectorVe: await lectorVe()}).toEqual({
      filas: [{id: ID_VERSICULO, book_name: 'John', note: junta}],
      lectorVe: {es: junta, en: junta},
    });
  });
});

describe('R9-145 — una nota «Juan» que llega de un RESPALDO queda con el libro canónico', () => {
  type NotaDelArchivo = {
    id: string;
    book: string;
    text: string;
    note: string;
    createdAt: string;
    updatedAt: string;
  };
  const nota = (
    id: string,
    book: string,
    note: string,
    cuando: string,
  ): NotaDelArchivo => ({
    id,
    book,
    text: book === 'Juan' ? RVR_316 : KJV_316,
    note,
    createdAt: cuando,
    updatedAt: cuando,
  });
  /** El archivo, pasado por el lector real de respaldos. */
  const respaldo = (notes: NotaDelArchivo[]) =>
    parseBackupPayload(
      JSON.stringify({
        formatVersion: BACKUP_FORMAT_VERSION,
        generatedAt: '2026-11-30T10:00:00.000Z',
        app: {
          name: 'Eternal Stone Bible',
          package: 'com.eternalstonebible.app',
        },
        bible: {
          favorites: [],
          notes: notes.map(n => ({...n, chapter: 3, verse: 16})),
          highlights: [],
          lastReadPosition: null,
        },
        user: {
          readerPreferences: {sideBySide: false},
          readerPreferencesFull: null,
          appTheme: {mode: null, colorTheme: null},
        },
        achievements: null,
        memory: {memoryDeck: {}},
        prep: {},
      }),
    );
  /** Lo que el import le encoló al motor de las notas: `id=libro` o lápida. */
  const encolado = () =>
    mockRestaurado
      .filter(w => w.collection === 'notes')
      .map(w => (w.deleted ? `${w.id}=LAPIDA` : `${w.id}=${w.data.book}`))
      .sort();

  it('una sola nota «Juan» con un id viejo (un archivo de antes del Sprint 58): el lector la ve, y a la nube sube canónica', async () => {
    const res = await importBackup(
      respaldo([nota(ID_VIEJO, 'Juan', NOTA_JUAN, T1)]),
    );

    // Sin el libro canónico en la fila que el plegado escribe
    // (`mergeVerseNotes`): `book_name: 'Juan'` y el lector sin nota.
    expect({
      restauradas: res.restoredSections.includes('notes'),
      filas: filas(sqlite),
      lectorVe: await lectorVe(),
      encolado: encolado(),
    }).toEqual({
      restauradas: true,
      filas: [{id: ID_VERSICULO, book_name: 'John', note: NOTA_JUAN}],
      lectorVe: {es: NOTA_JUAN, en: NOTA_JUAN},
      encolado: [`${ID_VIEJO}=LAPIDA`, `${ID_VERSICULO}=John`],
    });
  });

  it('una «Juan» y una «John» del mismo versículo: UNA fila canónica con las dos, no dos notas', async () => {
    await importBackup(
      respaldo([
        nota(ID_VIEJO, 'Juan', NOTA_JUAN, T1),
        nota(ID_VIEJO_2, 'John', NOTA_JOHN, T2),
      ]),
    );

    const junta = `${NOTA_JUAN}\n\n${NOTA_JOHN}`;
    expect({
      filas: filas(sqlite),
      lectorVe: await lectorVe(),
      encolado: encolado(),
    }).toEqual({
      filas: [{id: ID_VERSICULO, book_name: 'John', note: junta}],
      lectorVe: {es: junta, en: junta},
      encolado: [
        `${ID_VIEJO}=LAPIDA`,
        `${ID_VIEJO_2}=LAPIDA`,
        `${ID_VERSICULO}=John`,
      ],
    });
  });

  // R9-714 (era el RESIDUO de R9-145, medido en la S195, carril C9): una fila
  // del archivo con el id del versículo YA canónico y el libro sin
  // canonicalizar. `mergeVerseNotes` da `null` con una sola fila de ese id, y
  // el plegado no la reescribía: quedaba «Juan», el lector no la veía, y
  // guardar desde el lector hacía `addNote` (INSERT) sobre ese mismo id:
  // `UNIQUE constraint failed: notes.id`. Solo la produce un archivo editado
  // a mano (ningún escritor de la app deja esa pareja).
  it('R9-714 — el id del versículo ya canónico con el libro «Juan»: la fila queda canónica, el lector la ve, y guardar desde el lector no truena', async () => {
    await importBackup(respaldo([nota(ID_VERSICULO, 'Juan', NOTA_JUAN, T1)]));

    const antes = {
      filas: filas(sqlite),
      lectorVe: await lectorVe(),
      // La pestaña de Notas la lista (lee la tabla entera).
      enLaLista: (await bibleDB.getNotes()).map(n => n.note),
      encolado: encolado(),
    };

    // Lo que hace el lector al guardar (`[chapter].tsx`, `saveNote`):
    // busca la nota del versículo; si está, la edita; si no, la agrega.
    const OTRA = 'Otra nota, escrita desde el lector.';
    const guardar = await (async () => {
      const existente = await bibleDB.getNoteForVerse('Juan', 3, 16);
      if (existente) {
        await bibleDB.updateNote(existente.id, OTRA);
      } else {
        await bibleDB.addNote({
          book: 'John',
          chapter: 3,
          verse: 16,
          text: RVR_316,
          note: OTRA,
          createdAt: T2,
          updatedAt: T2,
        });
      }
    })().then(
      () => 'guardada',
      (e: Error) => e.message,
    );

    expect({
      antes,
      guardar,
      despues: {filas: filas(sqlite), lectorVe: await lectorVe()},
    }).toEqual({
      antes: {
        filas: [{id: ID_VERSICULO, book_name: 'John', note: NOTA_JUAN}],
        lectorVe: {es: NOTA_JUAN, en: NOTA_JUAN},
        enLaLista: [NOTA_JUAN],
        encolado: [`${ID_VERSICULO}=John`],
      },
      guardar: 'guardada',
      despues: {
        filas: [{id: ID_VERSICULO, book_name: 'John', note: OTRA}],
        lectorVe: {es: OTRA, en: OTRA},
      },
    });
  });

  // R9-714 — la reescritura cambia SOLO el libro: las fechas quedan. Con una
  // cuenta, la restauración ya selló la fila con el reloj de esta
  // restauración (R9-126), así que «sellar de nuevo» no se ve; se ve sin
  // cuenta (la fila conserva el reloj del archivo, opción E) y en el plegado
  // del arranque. Con el sello de ahora, la nota «se editó» hoy, y esa fecha
  // subía a la nube.
  it.each([
    ['una restauración sin cuenta en este teléfono', 'sin-cuenta'],
    ['el plegado del arranque', 'arranque'],
  ])(
    'R9-714 — %s: el id del versículo con «Juan» queda canónico, con las fechas que tenía',
    async (_caso, camino) => {
      if (camino === 'sin-cuenta') {
        mockCuenta = null;
        await importBackup(
          respaldo([nota(ID_VERSICULO, 'Juan', NOTA_JUAN, T1)]),
        );
      } else {
        sqlite.raw
          .prepare(
            `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at)
             VALUES (?, 'Juan', 3, 16, ?, ?, ?, ?)`,
          )
          .run(ID_VERSICULO, RVR_316, NOTA_JUAN, T1, T1);
        await migrateNotesToVerseKeys();
      }

      expect({
        filas: filas(sqlite),
        fechas: sqlite.raw
          .prepare('SELECT created_at, updated_at FROM notes')
          .all()
          .map(r => ({...(r as object)})),
        sube: mockEncoladoAlArrancar.map(w => [
          w.id,
          w.data.book,
          w.data.updatedAt,
        ]),
      }).toEqual({
        filas: [{id: ID_VERSICULO, book_name: 'John', note: NOTA_JUAN}],
        fechas: [{created_at: T1, updated_at: T1}],
        // Sin cuenta no se encola nada: la sube el primer inicio de sesión.
        sube:
          camino === 'arranque' ? [[ID_VERSICULO, 'John', Date.parse(T1)]] : [],
      });
    },
  );
});
