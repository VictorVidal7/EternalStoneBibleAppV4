/**
 * R9-690 — el relleno de versiones de las notas (`fillNoteVersions`), que
 * corre en CADA arranque antes de `initialized = true`.
 *
 * Con 2000 notas sin versión y sin coincidencia hacía 2000 consultas que
 * traían el resto del capítulo en todas las versiones (~608 000 filas), y si
 * coincidían, 2000 UPDATE sueltos, uno por commit (la sonda `revN-arranque`
 * de la S193). Ahora cada nota lee solo los versículos que su cita puede
 * nombrar, y los UPDATE van en UNA transacción. El resultado es el mismo.
 *
 * Lo REAL: `BibleDatabase` y su esquema sobre un SQLite real (`node:sqlite`).
 * La referencia: el relleno de `882576ae`, copiado abajo tal cual
 * (`rellenoViejo`), corrido sobre una copia de los mismos datos.
 */

import {DatabaseSync} from 'node:sqlite';
import {BibleDatabase} from '../src/lib/database';
import {BIBLE_VERSIONS, getBookByName} from '../src/constants/bible';

jest.mock('expo-sqlite', () => ({openDatabaseAsync: jest.fn()}));
jest.spyOn(console, 'log').mockImplementation(() => {});

/** expo-sqlite sobre `node:sqlite`, contando sentencias y filas leídas. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  readonly seen: string[] = [];
  rowsRead = 0;
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.seen.push(sql);
    const rows = this.raw.prepare(sql).all(...(params as never[])) as T[];
    this.rowsRead += rows.length;
    return rows;
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    this.seen.push(sql);
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    this.seen.push(sql);
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.seen.push(sql);
    this.raw.exec(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.seen.push('BEGIN');
    this.raw.exec('BEGIN');
    try {
      await fn();
      this.raw.exec('COMMIT');
      this.seen.push('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

type Internos = {db: NodeSqlite; createSchema(): Promise<void>};

// ---------------------------------------------------------------------------
// La referencia: el relleno de `882576ae` (src/lib/database/index.ts), sin
// tocar más que `this.getDb()` → `db` y el candado (aquí no hay concurrencia).
type Nota = {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
};
function matchQuoteViejo(
  quote: string,
  verse: number,
  byVerse: ReadonlyMap<number, string>,
): {verseEnd: number | null} | null {
  const first = byVerse.get(verse);
  if (first === undefined) return null;
  if (quote === first) return {verseEnd: null};
  const head = `${verse}. ${first}`;
  if (!quote.startsWith(head)) return null;
  let rest = quote.slice(head.length);
  let last = verse;
  let run = true;
  while (rest.length > 0) {
    const next = /^\n(\d+)\. /.exec(rest);
    if (!next) return null;
    const num = Number(next[1]);
    const text = byVerse.get(num);
    if (num <= last || text === undefined) return null;
    const line = `\n${num}. ${text}`;
    if (!rest.startsWith(line)) return null;
    if (num !== last + 1) run = false;
    last = num;
    rest = rest.slice(line.length);
  }
  return {verseEnd: run && last > verse ? last : null};
}
async function rellenoViejo(db: NodeSqlite) {
  const result = {filled: 0, tied: 0, unmatched: 0};
  const pending = await db.getAllAsync<Nota>(
    `SELECT id, book_name as book, chapter, verse, verse_text as text
     FROM notes WHERE version IS NULL ORDER BY rowid`,
  );
  for (const note of pending ?? []) {
    const bookId = getBookByName(note.book)?.id;
    const rows =
      bookId === undefined
        ? []
        : await db.getAllAsync<{version: string; verse: number; text: string}>(
            `SELECT version, verse, text FROM verses
             WHERE book_id = ? AND chapter = ? AND verse >= ?`,
            [bookId, note.chapter, note.verse],
          );
    const byVersion = new Map<string, Map<number, string>>();
    for (const r of rows ?? []) {
      const key = String(r.version).toLowerCase();
      let verses = byVersion.get(key);
      if (!verses) byVersion.set(key, (verses = new Map()));
      verses.set(r.verse, r.text);
    }
    const matches = BIBLE_VERSIONS.flatMap(v => {
      const verses = byVersion.get(v.id.toLowerCase());
      const match = verses && matchQuoteViejo(note.text, note.verse, verses);
      return match ? [{version: v, verseEnd: match.verseEnd}] : [];
    });
    const sure =
      matches.length > 0 &&
      matches.every(
        m =>
          m.version.language === matches[0].version.language &&
          m.verseEnd === matches[0].verseEnd,
      );
    if (!sure) {
      result.unmatched += 1;
      continue;
    }
    const res = await db.runAsync(
      `UPDATE notes SET version = ?, verse_end = ?
       WHERE id = ? AND version IS NULL AND verse_text = ?`,
      [matches[0].version.id, matches[0].verseEnd, note.id, note.text],
    );
    if (res?.changes === 0) continue;
    result.filled += 1;
    if (matches.length > 1) result.tied += 1;
  }
  return result;
}
// ---------------------------------------------------------------------------

const VERSIONES = ['RVR1960', 'WEB', 'KJV', 'BSB', 'RV1909', 'SSE1569'];
const CAPITULOS = 20;
const POR_CAPITULO = 100;

/** El texto de un versículo. WEB y BSB dicen lo mismo en los salmos pares
 *  (empate en un idioma); RVR1960 y KJV, en el capítulo 7 (empate entre
 *  idiomas: queda NULL). */
function textoDe(ver: string, c: number, v: number): string {
  let quien = ver;
  if (ver === 'BSB' && c % 2 === 0) quien = 'WEB';
  if (ver === 'KJV' && c === 7) quien = 'RVR1960';
  return `Texto ${quien} del salmo ${c} versículo ${v}, con algo de largo.`;
}
const lineas = (ver: string, c: number, vs: number[]) =>
  vs.map(v => `${v}. ${textoDe(ver, c, v)}`).join('\n');

type NotaVieja = {id: string; book: string; c: number; v: number; text: string};

/** Notas de todas las formas que el relleno distingue. */
const VARIADAS: NotaVieja[] = [
  {id: 'n01', book: 'Psalms', c: 1, v: 1, text: textoDe('RVR1960', 1, 1)},
  {id: 'n02', book: 'Psalms', c: 1, v: 5, text: lineas('KJV', 1, [5])},
  {
    id: 'n03',
    book: 'Psalms',
    c: 3,
    v: 16,
    text: lineas('RV1909', 3, [16, 17, 18]),
  },
  {id: 'n04', book: 'Psalms', c: 3, v: 16, text: lineas('WEB', 3, [16, 18])},
  {id: 'n05', book: 'Psalms', c: 2, v: 4, text: textoDe('WEB', 2, 4)}, // empate en
  {id: 'n06', book: 'Psalms', c: 2, v: 4, text: lineas('BSB', 2, [4, 5, 6])}, // inglés
  {id: 'n07', book: 'Psalms', c: 7, v: 9, text: textoDe('KJV', 7, 9)}, // es/en
  {id: 'n08', book: 'Salmos', c: 4, v: 2, text: textoDe('SSE1569', 4, 2)},
  {id: 'n09', book: 'Psalms', c: 5, v: 3, text: 'Una cita que no es de nadie.'},
  {
    id: 'n10',
    book: 'Psalms',
    c: 5,
    v: 3,
    text: lineas('WEB', 5, [3]) + '\n4. otra',
  },
  {id: 'n11', book: 'Psalms', c: 5, v: 3, text: lineas('WEB', 5, [3, 2])},
  {
    id: 'n12',
    book: 'Psalms',
    c: 5,
    v: 99,
    text: lineas('WEB', 5, [99, 100]) + '\n101. no existe',
  },
  {
    id: 'n13',
    book: 'Psalms',
    c: 5,
    v: 98,
    text: lineas('KJV', 5, [98, 99, 100]),
  },
  {id: 'n14', book: 'Psalms', c: 6, v: 150, text: 'Fuera del capítulo.'},
  {
    id: 'n15',
    book: 'Libro que no existe',
    c: 1,
    v: 1,
    text: textoDe('WEB', 1, 1),
  },
  {
    id: 'n16',
    book: 'Psalms',
    c: 8,
    v: 10,
    text: lineas('RVR1960', 8, [10]) + '\n9999. basura',
  },
  {id: 'n17', book: 'Psalms', c: 8, v: 10, text: ''},
  {
    id: 'n18',
    book: 'Psalms',
    c: 9,
    v: 1,
    text: textoDe('RVR1960', 9, 1).slice(0, 20),
  },
];

/** Las 2000 notas de la sonda, una por versículo; `coincide` decide la cita. */
function dosMil(coincide: (c: number, v: number) => boolean): NotaVieja[] {
  const out: NotaVieja[] = [];
  for (let c = 1; c <= CAPITULOS; c++) {
    for (let v = 1; v <= POR_CAPITULO; v++) {
      out.push({
        id: `vnote:Psalms:${c}:${v}`,
        book: 'Psalms',
        c,
        v,
        text: coincide(c, v)
          ? textoDe('RVR1960', c, v)
          : `Una cita que no es de nadie ${c}:${v}`,
      });
    }
  }
  return out;
}

/** Un teléfono con el esquema real, la Biblia sembrada y esas notas. */
async function telefono(notas: NotaVieja[]) {
  const sqlite = new NodeSqlite();
  const db = new BibleDatabase();
  (db as unknown as Internos).db = sqlite;
  await (db as unknown as Internos).createSchema();
  sqlite.raw.exec('BEGIN');
  const verso = sqlite.raw.prepare(
    `INSERT INTO verses (book_id, book_name, chapter, verse, text, version)
     VALUES (19, 'Psalms', ?, ?, ?, ?)`,
  );
  for (const ver of VERSIONES) {
    for (let c = 1; c <= CAPITULOS; c++) {
      for (let v = 1; v <= POR_CAPITULO; v++) {
        verso.run(c, v, textoDe(ver, c, v), ver);
      }
    }
  }
  const nota = sqlite.raw.prepare(
    `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'Mi nota.', '2026-05-01T08:00:00.000Z', '2026-05-02T09:30:00.000Z')`,
  );
  for (const n of notas) nota.run(n.id, n.book, n.c, n.v, n.text);
  sqlite.raw.exec('COMMIT');
  sqlite.seen.length = 0;
  sqlite.rowsRead = 0;
  return {db, sqlite};
}

const estado = (sqlite: NodeSqlite) =>
  sqlite.raw
    .prepare(
      `SELECT id, book_name, chapter, verse, verse_text, note, created_at,
              updated_at, version, verse_end FROM notes ORDER BY id`,
    )
    .all()
    .map(r => ({...(r as object)}));

/** Lo que cuesta un relleno: lo que lee de `verses` por nota y cómo escribe.
 *  (La S200 suma UNA lectura de `MAX(id)` por relleno: no es por nota.) */
const costo = (sqlite: NodeSqlite) => ({
  consultasDeVersiculos: sqlite.seen.filter(s =>
    /FROM verses\s+WHERE book_id/.test(s),
  ).length,
  updates: sqlite.seen.filter(s => /^\s*UPDATE notes SET version/.test(s))
    .length,
  transacciones: sqlite.seen.filter(s => s === 'BEGIN').length,
});

/** El relleno de hoy y el viejo sobre los mismos datos. */
async function losDos(notas: NotaVieja[]) {
  const nuevo = await telefono(notas);
  const viejo = await telefono(notas);
  const resNuevo = await nuevo.db.fillNoteVersions();
  const resViejo = await rellenoViejo(viejo.sqlite);
  return {nuevo, viejo, resNuevo, resViejo};
}

describe('R9-690 — el relleno de versiones del arranque', () => {
  it('notas de todas las formas: el mismo resultado y las mismas filas que el código viejo', async () => {
    const {nuevo, viejo, resNuevo, resViejo} = await losDos(VARIADAS);

    expect(resNuevo).toEqual(resViejo);
    expect(estado(nuevo.sqlite)).toEqual(estado(viejo.sqlite));
    // Que la comparación mire algo: hay de todo.
    expect(resNuevo).toEqual({filled: 8, tied: 2, unmatched: 10});
    const v = Object.fromEntries(
      estado(nuevo.sqlite).map(r => {
        const f = r as {
          id: string;
          version: string | null;
          verse_end: number | null;
        };
        return [f.id, [f.version, f.verse_end]];
      }),
    );
    expect(v).toMatchObject({
      n01: ['RVR1960', null],
      n03: ['RV1909', 18],
      n04: ['WEB', null],
      n05: ['WEB', null],
      n06: ['WEB', 6],
      n07: [null, null],
      n08: ['SSE1569', null],
      n12: [null, null],
      n13: ['KJV', 100],
      n16: [null, null],
    });
  });

  it('2000 notas sin coincidencia: el mismo resultado, y cada consulta lee solo el versículo de la nota', async () => {
    const notas = dosMil(() => false);
    const {nuevo, viejo, resNuevo, resViejo} = await losDos(notas);

    expect(resNuevo).toEqual(resViejo);
    expect(resNuevo).toEqual({filled: 0, tied: 0, unmatched: 2000});
    expect(estado(nuevo.sqlite)).toEqual(estado(viejo.sqlite));
    // El viejo: el resto del capítulo en las 6 versiones (~606 000 filas).
    expect(viejo.sqlite.rowsRead).toBeGreaterThan(600_000);
    // Hoy: las 2000 notas pendientes y, por nota, su versículo en las 6.
    expect(nuevo.sqlite.rowsRead).toBe(2000 + 2000 * VERSIONES.length);
    // S200 (R9-690, la 194g): una transacción, la que recuerda las 2000 para
    // que el próximo arranque no las vuelva a consultar.
    expect(costo(nuevo.sqlite)).toEqual({
      consultasDeVersiculos: 2000,
      updates: 0,
      transacciones: 1,
    });
  });

  it('2000 notas que coinciden: el mismo resultado, y sus UPDATE en UNA transacción', async () => {
    const notas = dosMil((c, v) => (c + v) % 3 !== 0);
    const {nuevo, viejo, resNuevo, resViejo} = await losDos(notas);

    expect(resNuevo).toEqual(resViejo);
    expect(estado(nuevo.sqlite)).toEqual(estado(viejo.sqlite));
    const llenas = resNuevo.filled;
    expect(llenas).toBeGreaterThan(1200);
    expect(nuevo.sqlite.rowsRead).toBe(2000 + 2000 * VERSIONES.length);
    expect(costo(nuevo.sqlite)).toEqual({
      consultasDeVersiculos: 2000,
      updates: llenas,
      transacciones: 1,
    });
    // Los UPDATE, todos entre el BEGIN y su COMMIT.
    const seen = nuevo.sqlite.seen;
    const begin = seen.indexOf('BEGIN');
    const commit = seen.indexOf('COMMIT');
    const updates = seen
      .map((s, i) => (/^\s*UPDATE notes SET version/.test(s) ? i : -1))
      .filter(i => i >= 0);
    expect(updates.every(i => i > begin && i < commit)).toBe(true);

    // Un segundo arranque no encuentra qué escribir: lo mismo que el viejo.
    expect(await nuevo.db.fillNoteVersions()).toEqual(
      await rellenoViejo(viejo.sqlite),
    );
  });
});
