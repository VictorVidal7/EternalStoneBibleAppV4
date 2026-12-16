/**
 * R9-56 — the version of a note's quote, and its range, travel: to the cloud
 * and back (the notes sync adapter), and to a backup file and back.
 *
 * Two facts about the way out shape this:
 *  - `SyncEngine.pushOne` writes with `{merge: true}`: a key a device does
 *    not send keeps the value the cloud had. A device from before the fields
 *    never sends them, so its rewrite of a note does not erase them, and a
 *    rewrite with ANOTHER quote (same doc id: the id is the verse) leaves the
 *    old ones beside the new text. `quoteSig` is what tells: the trio is
 *    taken only when it is signed for the doc's `text`.
 *  - a backup file from before has no such keys, and an app from before
 *    reads a file that has them (the format number did not move).
 *
 * Lo REAL: the notes adapter, `buildBackup` / `parseBackupPayload` /
 * `importBackup`, and `bibleDB` (the real `BibleDatabase` and its schema over
 * a real SQLite, `node:sqlite`). Lo sustituido: the engine (its queue is
 * watched), the achievements, and Firestore's merge, which is modelled by
 * `cloudMerge` below (top-level keys: the newer write's win, the rest stay).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {DatabaseSync} from 'node:sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';

type Queued = {
  collection: string;
  id: string;
  data: Record<string, unknown>;
  deleted?: boolean;
};
const mockRestored: Queued[] = [];
jest.mock('../src/lib/sync/instance', () => ({
  getSyncEngine: () => ({
    queueAccount: async () => 'ana',
    holdRemoteChanges: async () => () => {},
    // R9-949 (S234) — la nube ya contesto, y el motor no sabe nada mas nuevo.
    awaitServerCaughtUp: async () => true,
    newestKnownClock: () => 0,
    queueRestored: async (_account: string, writes: Queued[]) => {
      mockRestored.push(...writes);
      return {withdraw: async () => {}, release: () => {}};
    },
    queueWrites: jest.fn(),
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
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});
jest.mock('../src/lib/memory/reviewEventStore', () => ({
  getAllReviewEvents: jest.fn().mockResolvedValue([]),
}));

import bibleDB from '@lib/database';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  buildNoteRemotePayload,
  notesSyncAdapter,
  quoteSignature,
  NOTES_VERSE_KEY_FLAG,
  __resetNotesFoldedForTests,
  type RemoteNote,
} from '../src/lib/sync/adapters/notes';
import type {SyncEntity} from '../src/lib/sync/types';
import {
  buildBackup,
  importBackup,
  parseBackupPayload,
  BACKUP_FORMAT_VERSION,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});
jest.spyOn(console, 'log').mockImplementation(() => {});

/** expo-sqlite's async surface over a synchronous node:sqlite database. */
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

type Internals = {
  db: NodeSqlite;
  initialized: boolean;
  notesFoldedHere: boolean;
  createSchema(): Promise<void>;
};
const internals = bibleDB as unknown as Internals;

/** A device's store. `use` puts it under the app's one `bibleDB`. */
async function newDevice(): Promise<NodeSqlite> {
  const sqlite = new NodeSqlite();
  internals.db = sqlite;
  await internals.createSchema();
  // `HighlightService` owns this table; the backup reads and writes it.
  sqlite.raw.exec(
    `CREATE TABLE IF NOT EXISTS highlights (
       id TEXT PRIMARY KEY, verse_id TEXT UNIQUE, book_id TEXT, chapter INTEGER,
       verse INTEGER, color TEXT, category TEXT, note TEXT,
       created_at INTEGER, updated_at INTEGER)`,
  );
  internals.initialized = true;
  return sqlite;
}
function use(sqlite: NodeSqlite) {
  internals.db = sqlite;
  internals.initialized = true;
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
  version: string | null;
  verse_end: number | null;
}
const rowsOf = (sqlite: NodeSqlite) =>
  sqlite.raw
    .prepare('SELECT * FROM notes ORDER BY id')
    .all()
    .map(r => ({...(r as object)})) as RawNote[];

// Real text: John 3:16-17.
const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const RVR_317 =
  'Porque no envió Dios a su Hijo al mundo para condenar al mundo, sino para que el mundo sea salvo por él.';
const KJV_316 =
  'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.';
const RANGE = `16. ${RVR_316}\n17. ${RVR_317}`;

const ID = 'vnote:John:3:16';
const T1 = '2026-05-01T08:00:00.000Z';
const T2 = '2026-05-02T08:00:00.000Z';
const T3 = '2026-05-03T08:00:00.000Z';
const ms = (iso: string) => Date.parse(iso);

/** The note a device with this fix writes for John 3:16-17, reading RVR1960. */
const NEW_NOTE = {
  book: 'John',
  chapter: 3,
  verse: 16,
  text: RANGE,
  note: 'El amor de Dios no espera a que yo lo merezca.',
  createdAt: T1,
  updatedAt: T1,
  version: 'RVR1960',
  verseEnd: 17,
};

/**
 * The payload a device from BEFORE the fields builds for a note: the seven
 * keys `noteToRemote` had. (Measured against the code of the base commit in
 * `S193-sondas/c5-app-vieja.*`; here it is written out.)
 */
function oldDevicePayload(n: {
  text: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}): SyncEntity<RemoteNote> {
  return {
    book: 'John',
    chapter: 3,
    verse: 16,
    text: n.text,
    note: n.note,
    createdAt: ms(n.createdAt),
    updatedAt: ms(n.updatedAt),
  };
}

/** Firestore's `set(data, {merge: true})`, for a doc of top-level fields. */
const cloudMerge = (
  doc: SyncEntity<RemoteNote>,
  write: SyncEntity<RemoteNote>,
): SyncEntity<RemoteNote> => ({...doc, ...write});

async function localPayload(id = ID): Promise<SyncEntity<RemoteNote>> {
  const payload = await notesSyncAdapter.getLocal(id);
  if (!payload) throw new Error(`no local note ${id}`);
  return payload as SyncEntity<RemoteNote>;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  // Every device here has folded (R9-51): a new install has nothing to fold.
  await AsyncStorage.setItem(NOTES_VERSE_KEY_FLAG, '1');
  __resetNotesFoldedForTests();
  mockRestored.length = 0;
  setAchievementServiceInstance(null);
});

describe('R9-56 — what goes up (the adapter’s payload)', () => {
  it('a note that knows its version sends the trio: version, range, and the signature of its quote', async () => {
    await newDevice();
    await bibleDB.addNote(NEW_NOTE);

    const payload = await localPayload();

    expect(payload).toEqual({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RANGE,
      note: NEW_NOTE.note,
      createdAt: ms(T1),
      updatedAt: ms(T1),
      version: 'RVR1960',
      verseEnd: 17,
      quoteSig: quoteSignature(RANGE),
    });
    // The same from every way out: the bulk push and the screens' builder.
    expect((await notesSyncAdapter.pullAllLocal())[0].data).toEqual(payload);
    expect(buildNoteRemotePayload({id: ID, ...NEW_NOTE})).toEqual(payload);
  });

  it('one verse: the range goes as an explicit null (under merge, omitted would keep an old one)', async () => {
    await newDevice();
    await bibleDB.addNote({...NEW_NOTE, text: RVR_316, verseEnd: null});

    const payload = await localPayload();

    expect(payload).toHaveProperty('verseEnd', null);
    expect(payload.version).toBe('RVR1960');
    expect(payload.quoteSig).toBe(quoteSignature(RVR_316));
  });

  it('a note that does NOT know its version sends none of the three: the doc is the one an old device writes', async () => {
    await newDevice();
    await bibleDB.addNote({...NEW_NOTE, version: null, verseEnd: null});

    const payload = await localPayload();

    expect(payload).toEqual(oldDevicePayload(NEW_NOTE));
    expect(payload).not.toHaveProperty('version');
    expect(payload).not.toHaveProperty('verseEnd');
    expect(payload).not.toHaveProperty('quoteSig');
  });

  it('the new fields are not material: they never raise a conflict', () => {
    expect(notesSyncAdapter.getMaterialFields?.()).toEqual(['note', 'text']);
  });
});

describe('R9-56 — what comes down (`applyRemoteUpsert`)', () => {
  it('device A → cloud → device B: B has the version and the range', async () => {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    const doc = await localPayload();

    const b = await newDevice();
    await notesSyncAdapter.applyRemoteUpsert(ID, doc);

    expect(rowsOf(b)).toEqual(rowsOf(a));
    expect(rowsOf(b)[0]).toEqual(
      expect.objectContaining({version: 'RVR1960', verse_end: 17}),
    );
  });

  it('a doc WITHOUT the fields (an old device wrote it) does not erase the local ones', async () => {
    const phone = await newDevice();
    await bibleDB.addNote(NEW_NOTE);

    await notesSyncAdapter.applyRemoteUpsert(
      ID,
      oldDevicePayload({
        ...NEW_NOTE,
        note: 'Editada en el teléfono viejo.',
        updatedAt: T2,
      }),
    );

    expect(rowsOf(phone)).toEqual([
      expect.objectContaining({
        note: 'Editada en el teléfono viejo.',
        updated_at: T2,
        verse_text: RANGE,
        version: 'RVR1960',
        verse_end: 17,
      }),
    ]);
  });

  it.each([
    ['version is not a string', {version: 7}],
    ['version is empty', {version: ''}],
    ['the signature is missing', {quoteSig: undefined}],
    ['the signature is of another text', {quoteSig: quoteSignature(KJV_316)}],
    ['the range ends before it starts', {verseEnd: 16}],
    ['the range is not a whole number', {verseEnd: 17.5}],
    ['the range is not a number', {verseEnd: '17'}],
  ])(
    'a trio that is not whole (%s) is not taken: NULL on a device that had nothing',
    async (_why, bad) => {
      await newDevice();
      await bibleDB.addNote(NEW_NOTE);
      const doc = {...(await localPayload()), ...bad} as SyncEntity<RemoteNote>;

      const fresh = await newDevice();
      await notesSyncAdapter.applyRemoteUpsert(ID, doc);

      expect(rowsOf(fresh)).toEqual([
        expect.objectContaining({
          verse_text: RANGE,
          version: null,
          verse_end: null,
        }),
      ]);
    },
  );
});

describe('R9-56 — a device from before the fields rewrites the note (the cloud merges)', () => {
  /** Device A (new) wrote the note; the cloud has its doc. */
  async function cloudAfterNewDevice() {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    return {a, doc: await localPayload()};
  }

  it('it edits the note’s text: the cloud keeps the trio, and it is still true (same quote)', async () => {
    const {a, doc} = await cloudAfterNewDevice();
    const cloud = cloudMerge(
      doc,
      oldDevicePayload({
        ...NEW_NOTE,
        note: 'Editada en el teléfono viejo.',
        updatedAt: T2,
      }),
    );
    expect(cloud).toEqual(
      expect.objectContaining({
        version: 'RVR1960',
        verseEnd: 17,
        quoteSig: quoteSignature(RANGE),
      }),
    );

    // Device A takes the edit and keeps its fields; a device that attaches
    // later reads them from the cloud.
    use(a);
    await notesSyncAdapter.applyRemoteUpsert(ID, cloud);
    const fresh = await newDevice();
    await notesSyncAdapter.applyRemoteUpsert(ID, cloud);

    for (const device of [a, fresh]) {
      expect(rowsOf(device)).toEqual([
        expect.objectContaining({
          note: 'Editada en el teléfono viejo.',
          version: 'RVR1960',
          verse_end: 17,
        }),
      ]);
    }
  });

  it('it deletes the note and writes ANOTHER for the verse, in KJV: the old trio is left in the cloud, and nobody believes it', async () => {
    const {a, doc} = await cloudAfterNewDevice();
    // Same doc id (the id is the verse). The tombstone, then the new note.
    const cloud = cloudMerge(
      doc,
      oldDevicePayload({
        text: KJV_316,
        note: 'Written on the old phone.',
        createdAt: T2,
        updatedAt: T2,
      }),
    );
    // The stale trio IS there: this is what merge does.
    expect(cloud).toEqual(
      expect.objectContaining({
        text: KJV_316,
        version: 'RVR1960',
        verseEnd: 17,
      }),
    );

    use(a);
    await notesSyncAdapter.applyRemoteUpsert(ID, cloud);
    const fresh = await newDevice();
    await notesSyncAdapter.applyRemoteUpsert(ID, cloud);

    // Not «RVR1960, 16-17» over an English verse: «not known», as before.
    for (const device of [a, fresh]) {
      expect(rowsOf(device)).toEqual([
        expect.objectContaining({
          verse_text: KJV_316,
          note: 'Written on the old phone.',
          version: null,
          verse_end: null,
        }),
      ]);
    }
  });

  it('a NEW device that does not know the version edits the note: it does not erase what another device knew', async () => {
    const {doc} = await cloudAfterNewDevice();
    // Device B has the same note without its version (it came from an old
    // backup, and B does not have that version installed).
    const b = await newDevice();
    await bibleDB.addNote({...NEW_NOTE, version: null, verseEnd: null});
    await bibleDB.updateNote(ID, 'Editada en B.');
    const cloud = cloudMerge(doc, await localPayload());

    const fresh = await newDevice();
    await notesSyncAdapter.applyRemoteUpsert(ID, cloud);

    expect(rowsOf(fresh)).toEqual([
      expect.objectContaining({
        note: 'Editada en B.',
        version: 'RVR1960',
        verse_end: 17,
      }),
    ]);
    expect(rowsOf(b)[0].version).toBeNull();
  });
});

describe('R9-56 — the backup', () => {
  /** A file as `exportBackup` writes it, read back as the import reads it. */
  async function fileOf(sqlite: NodeSqlite) {
    use(sqlite);
    const {payload, degradedSections} = await buildBackup();
    expect(degradedSections).toEqual([]);
    return JSON.stringify(payload);
  }

  it('device A → file → device B: the version and the range are in the row, and in what the restore queues', async () => {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    await bibleDB.addNote({
      ...NEW_NOTE,
      verse: 17,
      text: RVR_317,
      note: 'Una de antes.',
      version: null,
      verseEnd: null,
    });
    const file = await fileOf(a);
    expect(JSON.parse(file).bible.notes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({id: ID, version: 'RVR1960', verseEnd: 17}),
        expect.objectContaining({version: null, verseEnd: null}),
      ]),
    );

    const b = await newDevice();
    const result = await importBackup(parseBackupPayload(file));

    expect(result.restoredSections).toContain('notes');
    const quote = (r: RawNote) => [r.id, r.verse_text, r.version, r.verse_end];
    expect(rowsOf(b).map(quote)).toEqual(rowsOf(a).map(quote));
    expect(rowsOf(b).map(r => [r.version, r.verse_end])).toEqual([
      ['RVR1960', 17],
      [null, null],
    ]);
    const queued = mockRestored.filter(w => w.collection === 'notes');
    expect(queued.map(w => [w.id, w.data.version, w.data.verseEnd])).toEqual([
      [ID, 'RVR1960', 17],
      ['vnote:John:3:17', undefined, undefined],
    ]);
    expect(queued[0].data.quoteSig).toBe(quoteSignature(RANGE));
  });

  it('the format number did not move: an app from before does not refuse this file', async () => {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    expect(JSON.parse(await fileOf(a)).formatVersion).toBe(2);
    expect(BACKUP_FORMAT_VERSION).toBe(2);
  });

  it('a file from BEFORE the fields: every note comes back, in NULL; the next start fills what it can', async () => {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    await bibleDB.addNote({
      ...NEW_NOTE,
      verse: 17,
      text: 'Un texto que no es de ninguna versión instalada.',
    });
    const payload = JSON.parse(await fileOf(a));
    // What an old app wrote: the eight keys of a note, no more.
    for (const n of payload.bible.notes) {
      delete n.version;
      delete n.verseEnd;
    }

    const b = await newDevice();
    const result = await importBackup(
      parseBackupPayload(JSON.stringify(payload)),
    );

    expect(result.restoredSections).toContain('notes');
    expect(result.failedSections).not.toContain('notes');
    expect(
      rowsOf(b).map(r => [r.id, r.verse_text, r.note, r.version, r.verse_end]),
    ).toEqual([
      [ID, RANGE, NEW_NOTE.note, null, null],
      [
        'vnote:John:3:17',
        'Un texto que no es de ninguna versión instalada.',
        NEW_NOTE.note,
        null,
        null,
      ],
    ]);
    expect(
      mockRestored.filter(w => w.collection === 'notes').map(w => w.data),
    ).toEqual([
      expect.not.objectContaining({version: expect.anything()}),
      expect.not.objectContaining({version: expect.anything()}),
    ]);

    // The next start (`fillNoteVersions`), with RVR1960 installed.
    await bibleDB.insertVerses(
      [RVR_316, RVR_317].map((text, i) => ({
        bookNumber: 43,
        book: 'Juan',
        chapter: 3,
        verse: 16 + i,
        text,
        version: 'RVR1960',
      })),
    );
    const before = rowsOf(b).map(r => r.updated_at);
    expect(await bibleDB.fillNoteVersions()).toEqual({
      filled: 1,
      tied: 0,
      unmatched: 1,
    });
    expect(rowsOf(b).map(r => [r.version, r.verse_end])).toEqual([
      ['RVR1960', 17],
      [null, null],
    ]);
    expect(rowsOf(b).map(r => r.updated_at)).toEqual(before);
  });

  it('a file with two rows of one verse (old ids): the folded row keeps the version of the quote it kept', async () => {
    const a = await newDevice();
    await bibleDB.addNote(NEW_NOTE);
    const payload = JSON.parse(await fileOf(a));
    payload.bible.notes = [
      {
        ...payload.bible.notes[0],
        id: 'note_1700000000000_aaaaaaaaa',
        text: KJV_316,
        note: 'In English.',
        version: 'KJV',
        verseEnd: null,
        createdAt: T1,
        updatedAt: T1,
      },
      {
        ...payload.bible.notes[0],
        id: 'note_1700000000001_bbbbbbbbb',
        createdAt: T2,
        updatedAt: T3,
      },
    ];

    const b = await newDevice();
    await importBackup(parseBackupPayload(JSON.stringify(payload)));

    expect(rowsOf(b)).toEqual([
      expect.objectContaining({
        id: ID,
        verse_text: RANGE,
        version: 'RVR1960',
        verse_end: 17,
        note: `In English.\n\n${NEW_NOTE.note}`,
      }),
    ]);
    const queued = mockRestored.filter(
      w => w.collection === 'notes' && !w.deleted,
    );
    expect(queued).toEqual([
      expect.objectContaining({
        id: ID,
        data: expect.objectContaining({
          version: 'RVR1960',
          verseEnd: 17,
          quoteSig: quoteSignature(RANGE),
        }),
      }),
    ]);
  });

  it.each([
    ['a version that is not text', {version: 1960, verseEnd: 17}, [null, null]],
    ['a range without a version', {version: null, verseEnd: 17}, [null, null]],
    ['a range that ends before', {verseEnd: 3}, ['RVR1960', null]],
    ['a range that is text', {verseEnd: '17'}, ['RVR1960', null]],
  ])(
    'a hand-edited file (%s): the note comes back, the bad field does not',
    async (_why, bad, expected) => {
      const a = await newDevice();
      await bibleDB.addNote(NEW_NOTE);
      const payload = JSON.parse(await fileOf(a));
      Object.assign(payload.bible.notes[0], bad);

      const b = await newDevice();
      await importBackup(parseBackupPayload(JSON.stringify(payload)));

      expect(rowsOf(b).map(r => [r.note, r.version, r.verse_end])).toEqual([
        [NEW_NOTE.note, ...expected],
      ]);
    },
  );
});
