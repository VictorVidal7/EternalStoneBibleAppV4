/**
 * R9-926 — a highlight doc written before Sprint 58 under the
 * Spanish book name («Génesis:1:1») reaches a device whose row is (or is
 * being made) canonical («Genesis:1:1»).
 *
 * - R9-926: arriving between the SELECT and the UPDATE of
 *   `migrateCanonicalBookKeys`, its REPLACE gave the row a new id, the UPDATE
 *   by id touched nothing, and the row stayed «Génesis»: the reader (which
 *   asks for `book_id = 'Genesis'`) never showed it, flag set for good.
 *
 * Now such a copy updates its «Génesis» row in place, by its id
 * (`updateNonCanonicalInPlace`): the migration's UPDATE by id still finds it,
 * whichever runs first. With no row under its id it is written as before:
 * arriving after the migration it still makes a second row of the same verse
 * (R9-927, open). `getLocal` is untouched: the engine keeps deciding by the
 * doc's own id. The guards below pin, as in the base, what variants that took
 * the canonical row over made worse (S221 d1, round 1).
 *
 * REAL: SyncEngine, highlightsSyncAdapter, HighlightService (the reader's and
 * the gallery's reads), BibleDatabase (`migrateCanonicalBookKeys`,
 * `executeSql`). SQLite is sql.js (each statement runs when sent); Firestore
 * and NetInfo are fakes (latency as in `s216-r9-906-lapida-ajena-sin-fila`;
 * the listener's first snapshot brings the server's docs at or above the
 * query floor, by `updatedAt`).
 *
 * Not measurable here: the real order of the engine's start and the
 * migration in a cold start, and the order in which expo-sqlite runs
 * statements of different callers (the cells below place the migration at
 * each point by hand).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Platform} from 'react-native';
import initSqlJs from 'sql.js/dist/sql-asm.js';

(Platform as {OS: string}).OS = 'web';

/** Runs after the migration's SELECT of highlights, before its UPDATEs. */
// eslint-disable-next-line no-var
var mockMigrationGap: (() => Promise<void>) | null = null;
/** Runs after the n-th read of a highlight row by verse (`WHERE verse_id` /
 *  `WHERE chapter`), before it is returned. */
// eslint-disable-next-line no-var
var mockAfterRead: {n: number; run: () => Promise<void>} | null = null;
// eslint-disable-next-line no-var
var mockNow = 1_800_000_000_000;

type SqlDb = {
  prepare: (sql: string) => {
    bind: (p: unknown[]) => void;
    step: () => boolean;
    getAsObject: () => Record<string, unknown>;
    free: () => void;
  };
  getRowsModified: () => number;
  run: (sql: string, p?: unknown[]) => void;
  exec: (sql: string) => Array<{values: unknown[][]}>;
};

class SqlJsWrap {
  constructor(private raw: SqlDb) {}
  async runAsync(sql: string, params: unknown[] = []) {
    const st = this.raw.prepare(sql);
    try {
      if (params.length) st.bind(params);
      st.step();
    } finally {
      st.free();
    }
    return {changes: this.raw.getRowsModified(), lastInsertRowId: 0};
  }
  async getAllAsync(sql: string, params: unknown[] = []) {
    const st = this.raw.prepare(sql);
    const rows: Array<Record<string, unknown>> = [];
    try {
      if (params.length) st.bind(params);
      while (st.step()) rows.push(st.getAsObject());
    } finally {
      st.free();
    }
    const flat = sql.replace(/\s+/g, ' ').trim();
    if (
      mockAfterRead &&
      /^SELECT .* FROM highlights WHERE (verse_id|chapter)/.test(flat)
    ) {
      mockAfterRead.n -= 1;
      if (mockAfterRead.n === 0) {
        const run = mockAfterRead.run;
        mockAfterRead = null;
        await run();
      }
    }
    if (
      flat.startsWith('SELECT id, book_id, chapter, verse FROM highlights') &&
      mockMigrationGap
    ) {
      const run = mockMigrationGap;
      mockMigrationGap = null;
      await run();
    }
    return rows;
  }
  async getFirstAsync(sql: string, params: unknown[] = []) {
    return (await this.getAllAsync(sql, params))[0] ?? null;
  }
  async execAsync(sql: string) {
    this.raw.run(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.run('BEGIN');
    try {
      await fn();
      this.raw.run('COMMIT');
    } catch (e) {
      this.raw.run('ROLLBACK');
      throw e;
    }
  }
}

jest.mock('../src/lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const inst = new actual.BibleDatabase();
  inst.initialized = true;
  inst.initialize = async () => {};
  return {__esModule: true, ...actual, default: inst, bibleDB: inst};
});

// ---- Firestore, with latency compensation ----
type MockData = Record<string, unknown>;
// eslint-disable-next-line no-var
var mockServer = new Map<string, MockData>();
// eslint-disable-next-line no-var
var mockView = new Map<string, MockData>();
// eslint-disable-next-line no-var
var mockPendingN = new Map<string, number>();
// eslint-disable-next-line no-var
var mockListeners = new Map<string, (snapshot: unknown) => void>();
/** Ids delivered first in a snapshot of everything (an order forced by the
 *  test); the rest by `updatedAt`, as Firestore orders this query. */
// eslint-disable-next-line no-var
var mockFirst: string[] = [];

function mockSnapshot(
  changes: Array<{id: string; data: MockData}>,
  hasPendingWrites = false,
  type = 'modified',
) {
  const docs = changes.map(c => ({id: c.id, exists: true, data: () => c.data}));
  return {
    docChanges: () => docs.map(doc => ({type, doc})),
    docs,
    size: docs.length,
    metadata: {fromCache: false, hasPendingWrites},
  };
}
function mockOrdered(path: string, floor: number) {
  const all: Array<{id: string; data: MockData}> = [];
  for (const [key, data] of mockServer) {
    if (!key.startsWith(path + '/')) continue;
    if (((data.updatedAt as number) ?? 0) < floor) continue;
    all.push({id: key.slice(path.length + 1), data: {...data}});
  }
  const rank = (id: string) => {
    const i = mockFirst.indexOf(id);
    return i < 0 ? 999 : i;
  };
  return all.sort(
    (a, b) =>
      rank(a.id) - rank(b.id) ||
      (a.data.updatedAt as number) - (b.data.updatedAt as number),
  );
}
const mockMacro = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

function mockCollection(path: string) {
  let floor = -Infinity;
  const query: Record<string, unknown> = {
    where: (_f: string, _op: string, v: number) => {
      floor = v;
      return query;
    },
    orderBy: () => query,
    limit: () => query,
    onSnapshot: (...args: unknown[]) => {
      const next = (typeof args[0] === 'function' ? args[0] : args[1]) as (
        snapshot: unknown,
      ) => void;
      mockListeners.set(path, next);
      setImmediate(() => {
        if (mockListeners.get(path) !== next) return;
        next(mockSnapshot(mockOrdered(path, floor), false, 'added'));
      });
      return () => {
        if (mockListeners.get(path) === next) mockListeners.delete(path);
      };
    },
    get: async () => mockSnapshot([]),
    doc: (id: string) => ({
      set: async (data: MockData, options?: {merge?: boolean}) => {
        const key = `${path}/${id}`;
        const base = mockView.get(key) ?? mockServer.get(key);
        const nextData = {...(options?.merge ? base : undefined), ...data};
        mockView.set(key, nextData);
        mockPendingN.set(key, (mockPendingN.get(key) ?? 0) + 1);
        void mockMacro(1).then(() =>
          mockListeners.get(path)?.(mockSnapshot([{id, data: nextData}], true)),
        );
        await mockMacro(4);
        mockServer.set(key, {
          ...(options?.merge ? mockServer.get(key) : undefined),
          ...data,
        });
        const left = (mockPendingN.get(key) ?? 1) - 1;
        mockPendingN.set(key, left);
        if (left === 0) {
          mockView.delete(key);
          mockListeners.get(path)?.({
            docChanges: () => [],
            docs: [],
            size: 0,
            metadata: {fromCache: false, hasPendingWrites: false},
          });
        }
      },
      get: async () => {
        const key = `${path}/${id}`;
        const data = mockView.get(key) ?? mockServer.get(key);
        return {id, exists: data !== undefined, data: () => data};
      },
      delete: async () => {
        mockServer.delete(`${path}/${id}`);
      },
    }),
  };
  return query;
}

jest.mock('../src/lib/sync/firestore', () => {
  const fs = Object.assign(
    () => ({collection: (path: string) => mockCollection(path)}),
    {FieldValue: {serverTimestamp: () => 'SERVER_TS'}},
  );
  return {
    ...jest.requireActual('../src/lib/sync/firestore'),
    getFirestore: () => fs,
  };
});
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

import bibleDB from '../src/lib/database';
import {HighlightColor} from '../src/lib/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {
  buildHighlightRemotePayload,
  highlightsSyncAdapter,
} from '../src/lib/sync/adapters/highlights';
import {setSyncEngine} from '../src/lib/sync/instance';
import {SyncEngine, cursorStorageKey} from '../src/lib/sync/SyncEngine';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});
jest.spyOn(Date, 'now').mockImplementation(() => (mockNow += 1));

const UID = 'uid-r9-926';
const PATH = `users/${UID}/highlights`;
const T = mockNow - 3_600_000;
const ES = 'Génesis:1:1';
const EN = 'Genesis:1:1';
const YELLOW = HighlightColor.YELLOW;
const BLUE = HighlightColor.BLUE;
const LOCAL_AT = T + 300_000;
const NEWER = T + 900_000;
const OLDER = T + 60_000;
const FLAG = '@migration_canonical_book_keys_v1';

type SqlJsStatic = {Database: new () => SqlDb};
let SQL: SqlJsStatic;
let raw: SqlDb;
let engine: SyncEngine;
let service: HighlightService;

const tick = () => new Promise(resolve => setImmediate(resolve));
async function settle() {
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < 60; i++) await tick();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function boot() {
  engine = new SyncEngine();
  setSyncEngine(engine);
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle();
}
/** The app runs the migration on every start (a no-op once flagged). */
async function restart() {
  engine.stop();
  setSyncEngine(null);
  await settle();
  await boot();
  await bibleDB.migrateCanonicalBookKeys();
  await settle();
}
/** Same phone, app reinstalled: empty table, no cursor; the migration runs
 *  on the empty table and sets its flag. */
async function reinstall() {
  engine.stop();
  setSyncEngine(null);
  await settle();
  raw.run('DELETE FROM highlights');
  await AsyncStorage.removeItem(cursorStorageKey('highlights', UID));
  await bibleDB.migrateCanonicalBookKeys();
  await boot();
}

function insertRow(verseId: string, color: HighlightColor, at: number) {
  raw.run(
    'INSERT INTO highlights (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [
      `highlight_old_${verseId}`,
      verseId,
      verseId.split(':')[0],
      1,
      1,
      color,
      null,
      null,
      T + 1000,
      at,
    ],
  );
}

async function setup(o: {
  rows: Array<[string, HighlightColor, number]>;
  migrated: boolean;
  cursor: number;
  cloud?: Array<{id: string; data: MockData}>;
}) {
  await AsyncStorage.clear();
  mockMigrationGap = null;
  mockAfterRead = null;
  mockFirst = [];
  mockServer.clear();
  mockView.clear();
  mockPendingN.clear();
  mockListeners.clear();
  raw = new SQL.Database();
  raw.run(
    'CREATE TABLE favorites (id TEXT PRIMARY KEY, book_name TEXT, chapter INTEGER, verse INTEGER, verse_id TEXT)',
  );
  raw.run('CREATE TABLE notes (id TEXT PRIMARY KEY, book_name TEXT)');
  (bibleDB as unknown as {db: SqlJsWrap}).db = new SqlJsWrap(raw);
  service = new HighlightService(bibleDB as never);
  await service.initialize();
  for (const [vid, color, at] of o.rows) insertRow(vid, color, at);
  if (o.migrated) await AsyncStorage.setItem(FLAG, '1');
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(
    cursorStorageKey('highlights', UID),
    String(o.cursor),
  );
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  for (const d of o.cloud ?? []) mockServer.set(`${PATH}/${d.id}`, d.data);
  await boot();
}

function remote(
  id: string,
  color: HighlightColor,
  at: number,
  deleted = false,
): {id: string; data: MockData} {
  return {
    id,
    data: {
      verseId: id,
      bookId: id.split(':')[0],
      chapter: 1,
      verse: 1,
      color,
      category: null,
      note: null,
      createdAt: T + 1000,
      updatedAt: at,
      deleted,
      deletedAt: deleted ? at : null,
    },
  };
}

/** The listener delivers it (the server has it). */
async function arrive(d: {id: string; data: MockData}) {
  mockServer.set(`${PATH}/${d.id}`, d.data);
  mockListeners.get(PATH)?.(mockSnapshot([{id: d.id, data: {...d.data}}]));
  await settle();
}
/** Everything the server has, again (a re-attach). */
async function redeliver() {
  mockListeners.get(PATH)?.(mockSnapshot(mockOrdered(PATH, -Infinity)));
  await settle();
}

const colorName = (c: unknown) =>
  c === YELLOW ? 'amarillo' : c === BLUE ? 'azul' : String(c);
/** What the user sees: the reader's chapter (Genesis 1) and the gallery,
 *  plus the stored rows, the queue and the intents. */
async function seen() {
  const r = raw.exec(
    'SELECT verse_id, color, updated_at FROM highlights ORDER BY verse_id',
  );
  const filas = r.length
    ? r[0].values.map(
        v => `${String(v[0])}|${colorName(v[1])}|${Number(v[2]) - T}`,
      )
    : [];
  const lector = (await service.getHighlightsByChapter('Genesis', 1)).map(
    h => `${h.verse}:${colorName(h.color)}`,
  );
  const galeria = (await service.getAllHighlights()).map(
    h => `${h.verseId}:${colorName(h.color)}`,
  );
  const intenciones = await AsyncStorage.getItem('@sync_intents_v1');
  return {
    filas,
    lector,
    galeria,
    cola: engine.__getQueueForTests().length,
    intenciones: intenciones && intenciones !== '[]' ? intenciones : null,
  };
}

beforeAll(async () => {
  SQL = (await initSqlJs()) as unknown as SqlJsStatic;
});
afterEach(() => {
  engine?.stop();
  setSyncEngine(null);
});

describe('R9-926 — una copia «Génesis:1:1» y la migración canónica', () => {
  it('R9-926: llega MÁS NUEVA entre el SELECT y el UPDATE de la migración: el lector la muestra', async () => {
    await setup({rows: [[ES, YELLOW, LOCAL_AT]], migrated: false, cursor: T});
    mockMigrationGap = () => arrive(remote(ES, BLUE, NEWER));
    await bibleDB.migrateCanonicalBookKeys();
    expect(mockMigrationGap).toBeNull();
    expect(await seen()).toEqual({
      filas: [`${EN}|azul|900000`],
      lector: ['1:azul'],
      galeria: [`${EN}:azul`],
      cola: 0,
      intenciones: null,
    });
    // A later delivery of the same doc finds no «Génesis» row any more and
    // writes one next to the canonical row, as the base does when the copy
    // lands before the migration (R9-927, not fixed here). The reader keeps
    // showing the copy.
    await redeliver();
    expect((await seen()).lector).toEqual(['1:azul']);
    await restart();
    expect((await seen()).lector).toEqual(['1:azul']);
    expect(await AsyncStorage.getItem(FLAG)).toBe('1');
  });

  it('R9-926: la migración entera corre entre la lectura de la fila «Génesis» y su UPDATE: el UPDATE va por id', async () => {
    await setup({rows: [[ES, YELLOW, LOCAL_AT]], migrated: false, cursor: T});
    // Read 1 is the engine's `getLocal`; read 2, the adapter's own.
    mockAfterRead = {n: 2, run: () => bibleDB.migrateCanonicalBookKeys()};
    await arrive(remote(ES, BLUE, NEWER));
    expect(mockAfterRead).toBeNull();
    expect(await seen()).toEqual({
      filas: [`${EN}|azul|900000`],
      lector: ['1:azul'],
      galeria: [`${EN}:azul`],
      cola: 0,
      intenciones: null,
    });
  });

  it('control: una copia canónica más nueva entra como siempre', async () => {
    await setup({rows: [[EN, YELLOW, LOCAL_AT]], migrated: true, cursor: T});
    await arrive(remote(EN, BLUE, NEWER));
    expect(await seen()).toEqual({
      filas: [`${EN}|azul|900000`],
      lector: ['1:azul'],
      galeria: [`${EN}:azul`],
      cola: 0,
      intenciones: null,
    });
  });

  // Guard (green with and without the piece): a device already left with the
  // «Génesis» row and the flag set (R9-926 before this fix) is not cured, and
  // is not made worse: a newer copy updates that row in place, as before, with
  // no second (canonical) row next to a stale one in the gallery.
  it('guarda: el estado que dejó R9-926 (fila «Génesis», bandera puesta) sigue como antes con una copia más nueva', async () => {
    await setup({rows: [[ES, YELLOW, LOCAL_AT]], migrated: true, cursor: T});
    await arrive(remote(ES, BLUE, NEWER));
    expect(await seen()).toEqual({
      filas: [`${ES}|azul|900000`],
      lector: [],
      galeria: [`${ES}:azul`],
      cola: 0,
      intenciones: null,
    });
  });

  // Guards (green with and without the piece): with no «Génesis» row the
  // copy lands as before, next to the canonical row. A variant that took the
  // canonical row over changed «mine» under a pending conflict and hid a
  // queued edit: the engine guards that row by ITS id, and reads the copy by
  // its own.
  it('guarda: con un conflicto esperando en «Genesis:1:1», la copia «Génesis» no cambia «mía» y keepMine sube lo del usuario', async () => {
    await setup({rows: [[EN, YELLOW, LOCAL_AT]], migrated: true, cursor: T});
    await arrive(remote(EN, BLUE, LOCAL_AT + 10_000));
    const conflict = engine.getConflicts().find(c => c.docId === EN);
    expect(conflict).toBeDefined();
    await arrive(remote(ES, HighlightColor.GREEN, NEWER));
    expect((await seen()).lector).toEqual(['1:amarillo']);
    await engine.resolveConflict(conflict!.id, 'keepMine');
    await settle();
    expect(mockServer.get(`${PATH}/${EN}`)?.color).toBe(YELLOW);
    expect((await seen()).lector).toEqual(['1:amarillo']);
  });

  it('guarda: con una edición canónica en cola (sin red), la copia «Génesis» no la tapa en el lector', async () => {
    await setup({
      rows: [[EN, YELLOW, LOCAL_AT]],
      migrated: true,
      cursor: T,
      cloud: [remote(EN, YELLOW, LOCAL_AT)],
    });
    engine.__setOnlineForTests(false);
    await service.setHighlightColor(EN, 'Genesis', 1, 1, BLUE, row =>
      engine.queueWrite('highlights', EN, buildHighlightRemotePayload(row)),
    );
    await settle();
    const edited = (await service.getHighlightByVerse(EN))!.updatedAt;
    await arrive(remote(ES, HighlightColor.GREEN, edited + 60_000));
    expect((await seen()).lector).toEqual(['1:azul']);
    engine.__setOnlineForTests(true);
    await settle();
    expect(mockServer.get(`${PATH}/${EN}`)?.color).toBe(BLUE);
    expect((await seen()).lector).toEqual(['1:azul']);
  });

  // Guard (green with and without the piece): a copy newer than an edit made
  // here moments ago lands next to it, as before (the engine reads the doc by
  // its own id, finds none and runs no conflict check): the reader keeps the
  // edit.
  it('guarda: una copia «Génesis» apenas más nueva que una edición de aquí no la pisa', async () => {
    await setup({rows: [[EN, YELLOW, LOCAL_AT]], migrated: true, cursor: T});
    const green = HighlightColor.GREEN;
    await service.setHighlightColor(EN, 'Genesis', 1, 1, green, row =>
      engine.queueWrite('highlights', EN, buildHighlightRemotePayload(row)),
    );
    await settle();
    const edited = (await service.getHighlightByVerse(EN))!.updatedAt;
    await arrive(remote(ES, BLUE, edited + 1000));
    const after = await seen();
    expect(after.lector).toEqual([`1:${String(green)}`]);
    expect(after.galeria).toHaveLength(2);
    expect(mockServer.get(`${PATH}/${EN}`)?.color).toBe(green);
  });

  // Guard (green with and without the piece): a variant that wrote a copy
  // with no row for its verse as the canonical row brought back, in the
  // reader, a highlight deleted here whose old «Génesis» doc is alive in the
  // cloud (the delete only tombstones the canonical doc). As before, that copy
  // lands as a «Génesis» row: in the gallery, where deleting it tombstones
  // that doc too.
  it.each([
    ['la copia vieja primero (el orden de Firestore)', [ES, EN]],
    ['la lápida canónica primero', [EN, ES]],
  ])(
    'guarda: borro el canónico, el «Génesis» viejo sigue vivo, reinstalo (%s): no vuelve al lector',
    async (_label, order) => {
      await setup({
        rows: [[EN, YELLOW, LOCAL_AT]],
        migrated: true,
        cursor: mockNow,
        cloud: [remote(EN, YELLOW, LOCAL_AT), remote(ES, BLUE, OLDER)],
      });
      await service.clearHighlight(EN, existing =>
        engine.queueDelete(
          'highlights',
          EN,
          existing ? buildHighlightRemotePayload(existing) : undefined,
        ),
      );
      await settle();
      expect(mockServer.get(`${PATH}/${EN}`)?.deleted).toBe(true);
      mockFirst = order;
      await reinstall();
      const fin = {
        filas: [`${ES}|azul|60000`],
        lector: [],
        galeria: [`${ES}:azul`],
        cola: 0,
        intenciones: null,
      };
      expect(await seen()).toEqual(fin);
      await redeliver();
      expect(await seen()).toEqual(fin);
      // Deleting it from the gallery (its `confirmDelete`) tombstones the old
      // doc: it stays gone.
      const [item] = await service.getAllHighlights();
      await service.removeHighlight(item.verseId);
      engine.queueDelete(
        'highlights',
        item.verseId,
        buildHighlightRemotePayload(item),
      );
      await settle();
      expect(mockServer.get(`${PATH}/${ES}`)?.deleted).toBe(true);
      await reinstall();
      expect((await seen()).galeria).toEqual([]);
    },
  );
});
