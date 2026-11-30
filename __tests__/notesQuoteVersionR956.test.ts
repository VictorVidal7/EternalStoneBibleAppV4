/**
 * R9-56 — a note keeps the version of its quote, and the quote's range.
 *
 * The Notes tab painted the reference in the language of the version that
 * is active NOW over a quote frozen in the language of the version that was
 * active THEN («John 3:16» over «Porque de tal manera amó Dios…»). The row
 * did not say which version the quote was read in, nor where a quote of
 * several verses ends: `notes` gains `version` and `verse_end`.
 *
 * This file is the storage half: the schema on a table made before the
 * columns, the fill of the notes written before them (`fillNoteVersions`),
 * and every write that replaces a row (`addNote`, the fold, the note that
 * comes from the cloud). All of it runs on REAL SQLite (`node:sqlite`, in
 * memory) under the real `BibleDatabase` and its real schema.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {DatabaseSync} from 'node:sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SQLite from 'expo-sqlite';
import {BibleDatabase} from '../src/lib/database';

// Only «the start» block opens a database (`initialize`); it hands this one.
jest.mock('expo-sqlite', () => ({openDatabaseAsync: jest.fn()}));

/** expo-sqlite's async surface over a synchronous node:sqlite database. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  /** A test can make one statement fail: (sql) => true throws. */
  failWhen: ((sql: string) => boolean) | null = null;
  readonly seen: string[] = [];

  private check(sql: string) {
    this.seen.push(sql);
    if (this.failWhen?.(sql)) throw new Error('database or disk is full');
  }
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.check(sql);
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    this.check(sql);
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    this.check(sql);
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.check(sql);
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

type Internals = {
  db: NodeSqlite;
  initialized: boolean;
  notesFoldedHere: boolean;
  createSchema(): Promise<void>;
};

/** The `notes` table as every release before R9-56 created it. */
const OLD_NOTES_TABLE = `
  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    book_name TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    verse INTEGER NOT NULL,
    verse_text TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;

/** A device: `old` starts from a `notes` table without the two columns. */
async function device(
  opts: {old?: boolean; folded?: boolean} = {},
): Promise<{db: BibleDatabase; sqlite: NodeSqlite}> {
  const db = new BibleDatabase();
  const sqlite = new NodeSqlite();
  const internals = db as unknown as Internals;
  internals.db = sqlite;
  if (opts.old) sqlite.raw.exec(OLD_NOTES_TABLE);
  else await internals.createSchema();
  internals.initialized = true;
  internals.notesFoldedHere = opts.folded ?? false;
  return {db, sqlite};
}

const schemaOf = (db: BibleDatabase) =>
  (db as unknown as Internals).createSchema();

function columnsOf(sqlite: NodeSqlite): string[] {
  return (
    sqlite.raw.prepare('PRAGMA table_info(notes)').all() as Array<{
      name: string;
    }>
  ).map(c => c.name);
}

interface RawNote {
  id: string;
  book_name: string;
  chapter: number;
  verse: number;
  verse_text: string;
  note: string;
  created_at: string;
  updated_at: string;
  version?: string | null;
  verse_end?: number | null;
}

/** Every row, whole: what a migration must not change. */
function rawNotes(sqlite: NodeSqlite): RawNote[] {
  return sqlite.raw
    .prepare('SELECT * FROM notes ORDER BY id')
    .all()
    .map(r => ({...(r as object)})) as RawNote[];
}

/** The eight columns a note had before R9-56. */
function userData(sqlite: NodeSqlite) {
  return sqlite.raw
    .prepare(
      `SELECT id, book_name, chapter, verse, verse_text, note, created_at, updated_at
       FROM notes ORDER BY id`,
    )
    .all()
    .map(r => ({...(r as object)}));
}

/** A row as the app before R9-56 wrote it (no version, no range). */
function oldNote(
  sqlite: NodeSqlite,
  id: string,
  ref: {book: string; chapter: number; verse: number},
  quote: string,
  note: string,
  updatedAt = '2026-05-02T09:30:00.000Z',
  createdAt = '2026-05-01T08:00:00.000Z',
) {
  sqlite.raw
    .prepare(
      `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      ref.book,
      ref.chapter,
      ref.verse,
      quote,
      note,
      createdAt,
      updatedAt,
    );
}

// Real text: John 3:16-18 and John 11:35.
const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const RVR_317 =
  'Porque no envió Dios a su Hijo al mundo para condenar al mundo, sino para que el mundo sea salvo por él.';
const RVR_318 =
  'El que en él cree, no es condenado; pero el que no cree, ya ha sido condenado, porque no ha creído en el nombre del unigénito Hijo de Dios.';
const KJV_316 =
  'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.';
const WEB_316 =
  'For God so loved the world, that he gave his only born Son, that whoever believes in him should not perish, but have eternal life.';
const WEPT = 'Jesus wept.'; // KJV and WEB, word for word

const JOHN = {book: 'John', chapter: 3, verse: 16};

type Seed = [version: string, book: string, c: number, v: number, t: string];
const VERSES: Seed[] = [
  ['RVR1960', 'Juan', 3, 16, RVR_316],
  ['RVR1960', 'Juan', 3, 17, RVR_317],
  ['RVR1960', 'Juan', 3, 18, RVR_318],
  ['RVR1960', 'Juan', 11, 35, 'Jesús lloró.'],
  ['WEB', 'John', 3, 16, WEB_316],
  ['WEB', 'John', 11, 35, WEPT],
  ['KJV', 'John', 3, 16, KJV_316],
  ['KJV', 'John', 11, 35, WEPT],
];

async function seedVerses(db: BibleDatabase, verses: Seed[] = VERSES) {
  await db.insertVerses(
    verses.map(([version, book, chapter, verse, text]) => ({
      bookNumber: 43,
      book,
      chapter,
      verse,
      text,
      version,
    })),
  );
}

/** The reader's quote of a selection (`handleNoteSelected`). */
const joined = (lines: Array<[number, string]>) =>
  lines.map(([n, t]) => `${n}. ${t}`).join('\n');

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-56 — the schema, on a table made before the columns', () => {
  it('adds `version` and `verse_end`, and no note changes', async () => {
    const {db, sqlite} = await device({old: true});
    oldNote(sqlite, 'note_1700000000000_aaaaaaaaa', JOHN, RVR_316, 'Mi nota.');
    oldNote(
      sqlite,
      'vnote:Psalms:23:1',
      {book: 'Psalms', chapter: 23, verse: 1},
      'Jehová es mi pastor; nada me faltará.',
      'Con saltos\n\nde línea y «comillas».',
      '2026-06-01T10:00:00.123Z',
    );
    expect(columnsOf(sqlite)).not.toContain('version');
    const before = userData(sqlite);

    await schemaOf(db);

    expect(columnsOf(sqlite)).toEqual(
      expect.arrayContaining(['version', 'verse_end']),
    );
    expect(userData(sqlite)).toEqual(before);
    expect(rawNotes(sqlite).map(r => [r.version, r.verse_end])).toEqual([
      [null, null],
      [null, null],
    ]);
    // And the app reads them: «not known».
    expect(await db.getNoteForVerse('Juan', 3, 16)).toEqual(
      expect.objectContaining({note: 'Mi nota.', version: null}),
    );
  });

  it('every later start finds them and alters nothing', async () => {
    const {db, sqlite} = await device({old: true});
    oldNote(sqlite, 'vnote:John:3:16', JOHN, RVR_316, 'Mi nota.');
    await schemaOf(db);
    const before = rawNotes(sqlite);
    sqlite.seen.length = 0;

    await schemaOf(db);

    expect(sqlite.seen.filter(s => /ALTER TABLE/i.test(s))).toEqual([]);
    expect(rawNotes(sqlite)).toEqual(before);
  });

  it('a start that dies between the two columns: the next one adds the other', async () => {
    const {db, sqlite} = await device({old: true});
    oldNote(sqlite, 'vnote:John:3:16', JOHN, RVR_316, 'Mi nota.');
    const before = userData(sqlite);

    sqlite.failWhen = sql => /ADD COLUMN verse_end/.test(sql);
    await expect(schemaOf(db)).rejects.toThrow('database or disk is full');
    expect(columnsOf(sqlite)).toContain('version');
    expect(columnsOf(sqlite)).not.toContain('verse_end');
    expect(userData(sqlite)).toEqual(before);

    sqlite.failWhen = null;
    await schemaOf(db);
    expect(columnsOf(sqlite)).toEqual(
      expect.arrayContaining(['version', 'verse_end']),
    );
    expect(userData(sqlite)).toEqual(before);
  });

  it('a new install has them from the start', async () => {
    const {sqlite} = await device();
    expect(columnsOf(sqlite)).toEqual(
      expect.arrayContaining(['version', 'verse_end']),
    );
    expect(sqlite.seen.filter(s => /ALTER TABLE/i.test(s))).toEqual([]);
  });
});

describe('R9-56 — the notes from before: `fillNoteVersions`', () => {
  async function oldDevice() {
    const d = await device({old: true});
    await schemaOf(d.db);
    await seedVerses(d.db);
    return d;
  }
  const quoteOf = (sqlite: NodeSqlite, id: string) => {
    const r = rawNotes(sqlite).find(n => n.id === id);
    return [r?.version ?? null, r?.verse_end ?? null];
  };

  it('the verse alone (lectio): the version whose text it is, word for word', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'vnote:John:3:16', JOHN, RVR_316, 'Mi nota.');
    const before = userData(sqlite);

    const fill = await db.fillNoteVersions();

    expect(fill).toEqual({filled: 1, tied: 0, unmatched: 0});
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual(['RVR1960', null]);
    // `updated_at` did not move: it would win by LWW over another device.
    expect(userData(sqlite)).toEqual(before);
  });

  it('the reader’s quote of ONE verse («16. …»): the version, no range', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'vnote:John:3:16', JOHN, joined([[16, KJV_316]]), 'n');
    await db.fillNoteVersions();
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual(['KJV', null]);
  });

  it('the reader’s quote of 16-18: the version and where it ends', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(
      sqlite,
      'vnote:John:3:16',
      JOHN,
      joined([
        [16, RVR_316],
        [17, RVR_317],
        [18, RVR_318],
      ]),
      'Tres versículos.',
    );
    const before = userData(sqlite);
    await db.fillNoteVersions();
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual(['RVR1960', 18]);
    expect(userData(sqlite)).toEqual(before);
  });

  it('a selection with a gap (16 and 18): the version, and NO range', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(
      sqlite,
      'vnote:John:3:16',
      JOHN,
      joined([
        [16, RVR_316],
        [18, RVR_318],
      ]),
      'n',
    );
    await db.fillNoteVersions();
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual(['RVR1960', null]);
  });

  it('a row still keyed «Juan» (before the canonical names) is found too', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'note_1', {...JOHN, book: 'Juan'}, RVR_316, 'n');
    await db.fillNoteVersions();
    expect(quoteOf(sqlite, 'note_1')).toEqual(['RVR1960', null]);
  });

  it.each([
    ['one letter away from the installed text', RVR_316.replace('amó', 'amo')],
    ['a version this device does not have', 'Porque de tal manera amó Dios…'],
    ['only the start of the verse', RVR_316.slice(0, 40)],
    ['two verses of two versions', joined([[16, RVR_316]]) + '\n17. otra'],
    ['an empty quote', ''],
  ])('%s: stays NULL, untouched', async (_why, quote) => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'vnote:John:3:16', JOHN, quote, 'Mi nota.');
    const before = rawNotes(sqlite);

    const fill = await db.fillNoteVersions();

    expect(fill).toEqual({filled: 0, tied: 0, unmatched: 1});
    expect(rawNotes(sqlite)).toEqual(before);
  });

  it('a book the catalog does not know stays NULL', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'n', {book: 'Tobit', chapter: 3, verse: 16}, RVR_316, 'x');
    expect(await db.fillNoteVersions()).toEqual({
      filled: 0,
      tied: 0,
      unmatched: 1,
    });
    expect(quoteOf(sqlite, 'n')).toEqual([null, null]);
  });

  it('the same words in two versions of ONE language: the first of the catalog', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(
      sqlite,
      'vnote:John:11:35',
      {book: 'John', chapter: 11, verse: 35},
      WEPT,
      'El versículo más corto.',
    );
    expect(await db.fillNoteVersions()).toEqual({
      filled: 1,
      tied: 1,
      unmatched: 0,
    });
    // WEB comes before KJV in `BIBLE_VERSIONS`; both are English.
    expect(quoteOf(sqlite, 'vnote:John:11:35')).toEqual(['WEB', null]);
  });

  it('the same words in two LANGUAGES: nobody guesses, NULL', async () => {
    // No real verse known to do this: a name alone would. The rule is here
    // for the day one does.
    const {db, sqlite} = await device();
    await seedVerses(db, [
      ['RVR1960', 'Juan', 3, 16, 'Amén.'],
      ['WEB', 'John', 3, 16, 'Amén.'],
    ]);
    oldNote(sqlite, 'vnote:John:3:16', JOHN, 'Amén.', 'n');
    expect(await db.fillNoteVersions()).toEqual({
      filled: 0,
      tied: 0,
      unmatched: 1,
    });
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual([null, null]);
  });

  it('run twice: the second finds nothing to do', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'vnote:John:3:16', JOHN, RVR_316, 'Mi nota.');
    oldNote(sqlite, 'note_old', {...JOHN, verse: 17}, RVR_317, 'Otra.');
    await db.fillNoteVersions();
    const after = rawNotes(sqlite);
    sqlite.seen.length = 0;

    expect(await db.fillNoteVersions()).toEqual({
      filled: 0,
      tied: 0,
      unmatched: 0,
    });
    expect(sqlite.seen.filter(s => /^\s*UPDATE/i.test(s))).toEqual([]);
    expect(rawNotes(sqlite)).toEqual(after);
  });

  // R9-690 — the UPDATEs go in ONE transaction: a run cut short writes none
  // (it used to keep the first, one commit per note), and the next run does
  // them all. Same end either way.
  it('cut short at the second note: nothing is written, the next run does them all', async () => {
    const {db, sqlite} = await oldDevice();
    oldNote(sqlite, 'a', JOHN, RVR_316, 'Primera.');
    oldNote(sqlite, 'b', {...JOHN, verse: 17}, RVR_317, 'Segunda.');
    oldNote(sqlite, 'c', {...JOHN, verse: 18}, RVR_318, 'Tercera.');
    const before = userData(sqlite);

    let updates = 0;
    sqlite.failWhen = sql => /^\s*UPDATE notes/.test(sql) && ++updates === 2;
    await expect(db.fillNoteVersions()).rejects.toThrow('disk is full');
    expect(rawNotes(sqlite).map(r => r.version)).toEqual([null, null, null]);
    expect(userData(sqlite)).toEqual(before);

    sqlite.failWhen = null;
    expect(await db.fillNoteVersions()).toEqual({
      filled: 3,
      tied: 0,
      unmatched: 0,
    });
    expect(rawNotes(sqlite).map(r => r.version)).toEqual([
      'RVR1960',
      'RVR1960',
      'RVR1960',
    ]);
    expect(userData(sqlite)).toEqual(before);
  });

  it('never touches a note that already says its version', async () => {
    const {db, sqlite} = await oldDevice();
    // The quote is RVR1960's, but the row says KJV: it is not the fill's.
    await db.addNote({
      ...JOHN,
      text: RVR_316,
      note: 'n',
      createdAt: '2026-05-01T08:00:00.000Z',
      updatedAt: '2026-05-01T08:00:00.000Z',
      version: 'KJV',
    });
    expect(await db.fillNoteVersions()).toEqual({
      filled: 0,
      tied: 0,
      unmatched: 0,
    });
    expect(quoteOf(sqlite, 'vnote:John:3:16')).toEqual(['KJV', null]);
  });
});

describe('R9-56 — the start (`initialize`) of an install from before', () => {
  /**
   * The store of a phone that already had the app: every table as the schema
   * makes it, the verses in place, and `notes` as the release before made it,
   * with the user's notes in it.
   */
  async function installedBefore(): Promise<NodeSqlite> {
    const {db, sqlite} = await device();
    await seedVerses(db);
    sqlite.raw.exec('DROP TABLE notes');
    sqlite.raw.exec(OLD_NOTES_TABLE);
    oldNote(sqlite, 'vnote:John:3:16', JOHN, RVR_316, 'Mi nota.');
    oldNote(
      sqlite,
      'vnote:John:3:17',
      {...JOHN, verse: 17},
      'Un texto que no es de ninguna versión instalada.',
      'Otra nota.',
    );
    sqlite.seen.length = 0;
    return sqlite;
  }

  /** The app starting on that store. The seeds of the Bible's own data (the
   *  cross-references, the lexicon, the dictionary, the WEB text) are not
   *  this path's: they load assets jest does not have. */
  async function start(sqlite: NodeSqlite): Promise<BibleDatabase> {
    (SQLite.openDatabaseAsync as jest.Mock).mockResolvedValue(sqlite);
    const db = new BibleDatabase();
    for (const seed of [
      'seedCrossReferencesIfMissing',
      'seedStrongsDefsIfNeeded',
      'seedHebrewGlossEsIfNeeded',
      'seedHebrewLemmaGlossEsIfNeeded',
      'seedDictionaryV1IfNeeded',
      'seedDictionaryV2IfNeeded',
      'seedWebTextIfNeeded',
    ]) {
      jest
        .spyOn(db as never, seed as never)
        .mockResolvedValue(undefined as never);
    }
    await db.initialize();
    return db;
  }

  it('the first start adds the columns and fills what it can; no note changes', async () => {
    const sqlite = await installedBefore();
    const before = userData(sqlite);

    const db = await start(sqlite);

    expect(userData(sqlite)).toEqual(before);
    expect(rawNotes(sqlite).map(r => [r.id, r.version, r.verse_end])).toEqual([
      ['vnote:John:3:16', 'RVR1960', null],
      ['vnote:John:3:17', null, null],
    ]);
    expect((await db.getNotes()).map(n => n.version).sort()).toEqual([
      'RVR1960',
      null,
    ]);
  });

  it('the start says how many it filled and how many it left unknown (the count only a device can give)', async () => {
    const sqlite = await installedBefore();
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});

    await start(sqlite);
    const said = () => log.mock.calls.map(c => String(c[0]));
    expect(said()).toContain(
      '📝 Notes: version filled for 1 (0 shared by several versions), 1 left unknown',
    );

    // With nothing left to fill and nothing unknown, it says nothing.
    sqlite.raw.prepare('DELETE FROM notes WHERE version IS NULL').run();
    log.mockClear();
    await start(sqlite);
    expect(said().filter(l => l.includes('Notes: version'))).toEqual([]);
    log.mockRestore();
  });

  it('the second start alters nothing and writes nothing', async () => {
    const sqlite = await installedBefore();
    await start(sqlite);
    const after = rawNotes(sqlite);
    sqlite.seen.length = 0;

    await start(sqlite);

    expect(
      sqlite.seen.filter(s => /ALTER TABLE|^\s*UPDATE notes/i.test(s)),
    ).toEqual([]);
    expect(rawNotes(sqlite)).toEqual(after);
  });

  it('a fill that fails does not stop the start: the notes read as they always did', async () => {
    const sqlite = await installedBefore();
    const before = userData(sqlite);
    sqlite.failWhen = sql => /FROM notes WHERE version IS NULL/.test(sql);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const db = await start(sqlite);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('fillNoteVersions failed'),
      expect.any(Error),
    );
    warn.mockRestore();
    sqlite.failWhen = null;
    expect(userData(sqlite)).toEqual(before);
    expect((await db.getNotes()).map(n => [n.note, n.version])).toEqual(
      expect.arrayContaining([
        ['Mi nota.', null],
        ['Otra nota.', null],
      ]),
    );
  });
});

describe('R9-56 — every write of a row keeps the version of its quote', () => {
  const T1 = '2026-05-01T08:00:00.000Z';
  const T2 = '2026-05-02T08:00:00.000Z';
  const T3 = '2026-05-03T08:00:00.000Z';
  const RANGE = joined([
    [16, RVR_316],
    [17, RVR_317],
  ]);

  it('`addNote` stores them, the reads return them, an edit keeps them', async () => {
    const {db} = await device();
    const id = await db.addNote({
      ...JOHN,
      text: RANGE,
      note: 'Mi nota.',
      createdAt: T1,
      updatedAt: T1,
      version: 'RVR1960',
      verseEnd: 17,
    });
    const quote = {version: 'RVR1960', verseEnd: 17};
    expect(await db.getNoteForVerse('John', 3, 16)).toEqual(
      expect.objectContaining(quote),
    );
    expect((await db.getNotes())[0]).toEqual(expect.objectContaining(quote));

    await db.updateNote(id, 'Mi nota, corregida.');
    expect(await db.getNoteForVerse('John', 3, 16)).toEqual(
      expect.objectContaining({...quote, note: 'Mi nota, corregida.'}),
    );
  });

  it('`addNote` without them (a caller from before) stores NULL', async () => {
    const {db, sqlite} = await device();
    await db.addNote({
      ...JOHN,
      text: RVR_316,
      note: 'n',
      createdAt: T1,
      updatedAt: T1,
    });
    expect(rawNotes(sqlite)[0]).toEqual(
      expect.objectContaining({version: null, verse_end: null}),
    );
  });

  it('the fold: the quote it keeps brings its version, in the row and in what it pushes', async () => {
    const {db, sqlite} = await device();
    // Two rows of one verse under old ids; the newest quote is RVR1960's.
    oldNote(sqlite, 'note_1', JOHN, KJV_316, 'En inglés.', T1, T1);
    oldNote(sqlite, 'note_2', JOHN, RANGE, 'En español.', T2, T2);
    sqlite.raw
      .prepare('UPDATE notes SET version = ?, verse_end = ? WHERE id = ?')
      .run('RVR1960', 17, 'note_2');
    sqlite.raw
      .prepare('UPDATE notes SET version = ? WHERE id = ?')
      .run('KJV', 'note_1');

    const fold = await db.foldVerseNotes(T3);

    expect(rawNotes(sqlite)).toEqual([
      expect.objectContaining({
        id: 'vnote:John:3:16',
        verse_text: RANGE,
        version: 'RVR1960',
        verse_end: 17,
        note: 'En inglés.\n\nEn español.',
      }),
    ]);
    expect(fold.written).toEqual([
      expect.objectContaining({version: 'RVR1960', verseEnd: 17}),
    ]);
  });

  it('the fold: a quote nobody knew the version of stays NULL (no row lends it)', async () => {
    const {db, sqlite} = await device();
    oldNote(sqlite, 'note_1', JOHN, KJV_316, 'En inglés.', T1, T1);
    sqlite.raw
      .prepare('UPDATE notes SET version = ? WHERE id = ?')
      .run('KJV', 'note_1');
    oldNote(sqlite, 'note_2', JOHN, 'Otro texto.', 'La más nueva.', T2, T2);

    await db.foldVerseNotes(T3);

    expect(rawNotes(sqlite)).toEqual([
      expect.objectContaining({
        verse_text: 'Otro texto.',
        version: null,
        verse_end: null,
      }),
    ]);
  });

  describe('a note that comes from the cloud (`applyRemoteNote`)', () => {
    const local = {
      ...JOHN,
      text: RANGE,
      note: 'La de este teléfono.',
      createdAt: T1,
      updatedAt: T1,
      version: 'RVR1960',
      verseEnd: 17,
    };
    const incoming = {
      id: 'vnote:John:3:16',
      ...JOHN,
      text: RANGE,
      note: 'Editada en el otro teléfono.',
      createdAt: T1,
      updatedAt: T2,
    };

    it('without the fields, same quote: the local version and range stay', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote(local);

      await db.applyRemoteNote(incoming, true);

      expect(rawNotes(sqlite)).toEqual([
        expect.objectContaining({
          note: 'Editada en el otro teléfono.',
          updated_at: T2,
          version: 'RVR1960',
          verse_end: 17,
        }),
      ]);
    });

    it('with the fields in null, same quote: they stay too', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote(local);

      await db.applyRemoteNote(
        {...incoming, version: null, verseEnd: null},
        true,
      );

      expect(rawNotes(sqlite)[0]).toEqual(
        expect.objectContaining({version: 'RVR1960', verse_end: 17}),
      );
    });

    it('without the fields, ANOTHER quote: NULL, the old version is not lent', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote(local);

      await db.applyRemoteNote({...incoming, text: KJV_316}, true);

      expect(rawNotes(sqlite)).toEqual([
        expect.objectContaining({
          verse_text: KJV_316,
          version: null,
          verse_end: null,
        }),
      ]);
    });

    it('with the fields: they are the row’s', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote(local);

      await db.applyRemoteNote(
        {...incoming, text: KJV_316, version: 'KJV', verseEnd: null},
        true,
      );

      expect(rawNotes(sqlite)[0]).toEqual(
        expect.objectContaining({
          verse_text: KJV_316,
          version: 'KJV',
          verse_end: null,
        }),
      );
    });

    it('a note this device does not have: what the doc says, or NULL', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.applyRemoteNote(incoming, true);
      await db.applyRemoteNote(
        {
          ...incoming,
          id: 'vnote:John:3:17',
          verse: 17,
          text: RVR_317,
          version: 'RVR1960',
        },
        true,
      );
      expect(rawNotes(sqlite).map(r => [r.id, r.version])).toEqual([
        ['vnote:John:3:16', null],
        ['vnote:John:3:17', 'RVR1960'],
      ]);
    });

    it('an OLD id on a device already folded: the folded row keeps the version of its quote', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote({...local, updatedAt: T3});

      // An old version of the app pushes its own row for the verse: older,
      // same quote, another text of the user's.
      await db.applyRemoteNote(
        {...incoming, id: 'note_1700000000000_bbbbbbbbb', note: 'La vieja.'},
        true,
      );

      expect(rawNotes(sqlite)).toEqual([
        expect.objectContaining({
          id: 'vnote:John:3:16',
          verse_text: RANGE,
          version: 'RVR1960',
          verse_end: 17,
          note: 'La de este teléfono.\n\nLa vieja.',
        }),
      ]);
    });

    it('an OLD id that is the newest and brings another quote: NULL', async () => {
      const {db, sqlite} = await device({folded: true});
      await db.addNote(local);

      await db.applyRemoteNote(
        {
          ...incoming,
          id: 'note_1700000000000_bbbbbbbbb',
          text: KJV_316,
          note: 'La vieja.',
          updatedAt: T3,
        },
        true,
      );

      expect(rawNotes(sqlite)).toEqual([
        expect.objectContaining({
          id: 'vnote:John:3:16',
          verse_text: KJV_316,
          version: null,
          verse_end: null,
        }),
      ]);
    });
  });
});
