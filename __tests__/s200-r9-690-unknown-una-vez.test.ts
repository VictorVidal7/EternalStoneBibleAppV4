/**
 * R9-690 — las notas que quedan «unknown» no se vuelven a mirar en cada
 * arranque.
 *
 * Medido en la 194g (AVD): con 2000 notas sin versión y sin coincidencia,
 * CADA arranque en frío volvía a consultar las 2000 (6,05 s antes de
 * «Database initialized»). La 197 quitó filas leídas, no el reintento.
 *
 * Lo REAL: `BibleDatabase`, su esquema y su `initialize` sobre un SQLite real
 * (`node:sqlite`). La referencia para «el resultado no cambia»: el relleno SIN
 * memoria (`rellenoSinMemo`: el de antes de la 197, que lee `verse >= ?`, sin
 * candado ni transacción; la 197 probó que da lo mismo que el de
 * `6dd972d4`), corrido sobre una copia con los mismos eventos.
 */

import {DatabaseSync} from 'node:sqlite';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SQLite from 'expo-sqlite';
import {BibleDatabase} from '../src/lib/database';
import {BIBLE_VERSIONS, getBookByName} from '../src/constants/bible';

jest.mock('expo-sqlite', () => ({openDatabaseAsync: jest.fn()}));
jest.spyOn(console, 'log').mockImplementation(() => {});

/** expo-sqlite sobre `node:sqlite`, contando las sentencias. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  readonly seen: string[] = [];
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.seen.push(sql);
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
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
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

type Internos = {
  db: NodeSqlite;
  initialized: boolean;
  createSchema(): Promise<void>;
};

const texto = (ver: string, c: number, v: number) =>
  `Texto ${ver} del salmo ${c} versículo ${v}.`;

function sembrarVersiculos(
  sqlite: NodeSqlite,
  versiones: string[],
  capitulos = 20,
  porCapitulo = 100,
  textoDe = texto,
) {
  sqlite.raw.exec('BEGIN');
  const st = sqlite.raw.prepare(
    `INSERT OR REPLACE INTO verses (book_id, book_name, chapter, verse, text, version)
     VALUES (19, 'Psalms', ?, ?, ?, ?)`,
  );
  for (const ver of versiones) {
    for (let c = 1; c <= capitulos; c++) {
      for (let v = 1; v <= porCapitulo; v++)
        st.run(c, v, textoDe(ver, c, v), ver);
    }
  }
  sqlite.raw.exec('COMMIT');
}

function notaVieja(
  sqlite: NodeSqlite,
  id: string,
  c: number,
  v: number,
  cita: string,
  libro = 'Psalms',
) {
  sqlite.raw
    .prepare(
      `INSERT INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'Mi nota.', '2026-05-01T08:00:00.000Z', '2026-05-02T09:30:00.000Z')`,
    )
    .run(id, libro, c, v, cita);
}

/** Lo que el usuario ve de cada nota (la marca, si la hay, no va aquí). */
const estado = (sqlite: NodeSqlite) =>
  sqlite.raw
    .prepare(
      `SELECT id, book_name, chapter, verse, verse_text, note, created_at,
              updated_at, version, verse_end FROM notes ORDER BY id`,
    )
    .all()
    .map(r => ({...(r as object)}));

/** Las consultas de versículos POR NOTA (la huella de los datos no cuenta). */
const porNota = (sqlite: NodeSqlite) =>
  sqlite.seen.filter(s => /FROM verses\s+WHERE book_id/.test(s)).length;

// ---------------------------------------------------------------------------
// La referencia: el relleno sin memoria (el de antes de la 197), sin candado.
function matchQuote(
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
async function rellenoSinMemo(db: NodeSqlite) {
  const result = {filled: 0, tied: 0, unmatched: 0};
  const pending = await db.getAllAsync<{
    id: string;
    book: string;
    chapter: number;
    verse: number;
    text: string;
  }>(
    `SELECT id, book_name as book, chapter, verse, verse_text as text
     FROM notes WHERE version IS NULL ORDER BY rowid`,
  );
  for (const note of pending) {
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
    for (const r of rows) {
      const key = String(r.version).toLowerCase();
      let verses = byVersion.get(key);
      if (!verses) byVersion.set(key, (verses = new Map()));
      verses.set(r.verse, r.text);
    }
    const matches = BIBLE_VERSIONS.flatMap(v => {
      const verses = byVersion.get(v.id.toLowerCase());
      const match = verses && matchQuote(note.text, note.verse, verses);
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
    if (res.changes === 0) continue;
    result.filled += 1;
    if (matches.length > 1) result.tied += 1;
  }
  return result;
}
// ---------------------------------------------------------------------------

/** Un teléfono con el esquema real (sin abrirlo: `initialize` lo abre). */
async function telefono(): Promise<NodeSqlite> {
  const sqlite = new NodeSqlite();
  const db = new BibleDatabase();
  (db as unknown as Internos).db = sqlite;
  await (db as unknown as Internos).createSchema();
  return sqlite;
}

/** La app arrancando sobre ese almacén (las semillas de assets, fuera). */
async function arrancar(sqlite: NodeSqlite): Promise<BibleDatabase> {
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

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('R9-690 — una nota «unknown» no se vuelve a consultar en cada arranque', () => {
  it('2000 notas sin coincidencia: el segundo arranque no consulta ninguna, y dice lo mismo', async () => {
    const sqlite = await telefono();
    sembrarVersiculos(sqlite, ['RVR1960', 'WEB', 'KJV']);
    for (let c = 1; c <= 20; c++) {
      for (let v = 1; v <= 100; v++) {
        notaVieja(
          sqlite,
          `vnote:Psalms:${c}:${v}`,
          c,
          v,
          `Nadie dice ${c}:${v}`,
        );
      }
    }
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const dijo = () =>
      log.mock.calls
        .map(c => String(c[0]))
        .filter(l => l.includes('Notes: version'));

    sqlite.seen.length = 0;
    await arrancar(sqlite);
    expect(porNota(sqlite)).toBe(2000);
    const marcas = sqlite.seen.filter(s => /INTO note_version_misses/.test(s));
    const despuesDelPrimero = estado(sqlite);

    log.mockClear();
    sqlite.seen.length = 0;
    await arrancar(sqlite);

    // Lo medido en la 194g: 2000 consultas en CADA arranque.
    expect(porNota(sqlite)).toBe(0);
    // Sigue diciendo cuántas quedan sin versión (la cuenta del aparato).
    expect(dijo()).toEqual([
      '📝 Notes: version filled for 0 (0 shared by several versions), 2000 left unknown',
    ]);
    // Nada del usuario cambió, y el relleno del segundo arranque no escribe.
    expect(estado(sqlite)).toEqual(despuesDelPrimero);
    expect(
      sqlite.seen.filter(
        s =>
          s === 'BEGIN' ||
          /^\s*(UPDATE|INSERT|DELETE)[\s\S]*\bnote(s|_version_misses)\b/.test(
            s,
          ),
      ),
    ).toEqual([]);
    // El primero escribió las 2000 marcas en lotes (de a 166, como los
    // versículos), no una sentencia por nota.
    expect(marcas).toHaveLength(Math.ceil(2000 / 166));
    log.mockRestore();
  });

  it('el resultado es el del relleno sin memoria, evento por evento', async () => {
    const nuevo = await telefono();
    const viejo = await telefono();
    const db = new BibleDatabase();
    (db as unknown as Internos).db = nuevo;
    (db as unknown as Internos).initialized = true;

    const ambos = (f: (s: NodeSqlite) => void) => {
      f(nuevo);
      f(viejo);
    };
    const pasos: string[] = [];
    const comparar = async (paso: string) => {
      pasos.push(paso);
      const n = await db.fillNoteVersions();
      const v = await rellenoSinMemo(viejo);
      expect({paso, r: n, filas: estado(nuevo)}).toEqual({
        paso,
        r: v,
        filas: estado(viejo),
      });
      return n;
    };

    ambos(s => sembrarVersiculos(s, ['RVR1960', 'WEB'], 3, 10));
    // Una cita que hoy no es de nadie y mañana sí (la de BSB, aún sin instalar).
    ambos(s => notaVieja(s, 'a', 1, 1, texto('BSB', 1, 1)));
    // Otra que nunca será de nadie.
    ambos(s => notaVieja(s, 'b', 1, 2, 'De nadie.'));
    // Una que se editará: hoy de nadie.
    ambos(s => notaVieja(s, 'c', 1, 3, 'Todavía de nadie.'));
    // Una que llegará por respaldo con la misma id y otra cita.
    ambos(s => notaVieja(s, 'd', 1, 4, 'Antes del respaldo.'));
    // Una que se reemplazará por fila entera (el pull de la nube).
    ambos(s => notaVieja(s, 'vnote:Psalms:1:5', 1, 5, 'Antes del pull.'));
    // Una que coincide hoy (el resultado de las que SÍ coinciden).
    ambos(s => notaVieja(s, 'e', 2, 1, texto('RVR1960', 2, 1)));
    // Empate entre idiomas (RVR1960 y WEB dicen lo mismo en 3:1).
    ambos(s =>
      s.raw
        .prepare(
          `UPDATE verses SET text = 'Amén.' WHERE chapter = 3 AND verse = 1`,
        )
        .run(),
    );
    ambos(s => notaVieja(s, 'f', 3, 1, 'Amén.'));
    // Tres que se moverán de lugar (otro versículo, otro capítulo, otro libro)
    // con su cita.
    ambos(s => notaVieja(s, 'j', 1, 8, texto('RVR1960', 1, 9)));
    ambos(s => notaVieja(s, 'h', 1, 7, texto('RVR1960', 2, 7)));
    ambos(s =>
      s.raw
        .prepare(
          `INSERT INTO verses (book_id, book_name, chapter, verse, text, version)
           VALUES (43, 'Juan', 1, 1, 'En el principio era el Verbo.', 'RVR1960')`,
        )
        .run(),
    );
    ambos(s => notaVieja(s, 'i', 1, 1, 'En el principio era el Verbo.'));

    expect(await comparar('primer arranque')).toEqual({
      filled: 1,
      tied: 0,
      unmatched: 9,
    });
    nuevo.seen.length = 0;
    await comparar('segundo arranque');
    // Solo «f» (el empate entre idiomas, que un borrado puede resolver).
    expect(porNota(nuevo)).toBe(1);

    // (datos) Se instala BSB: «a» ahora tiene su versión.
    ambos(s => sembrarVersiculos(s, ['BSB'], 3, 10));
    expect((await comparar('se instala BSB')).filled).toBe(1);

    // (a) La cita cambia en su lugar (cualquier escritor, SQL a pelo).
    ambos(s =>
      s.raw
        .prepare(`UPDATE notes SET verse_text = ? WHERE id = 'c'`)
        .run(texto('WEB', 1, 3)),
    );
    expect((await comparar('cita editada en su lugar')).filled).toBe(1);

    // (a) La referencia se mueve con la misma cita: otro versículo del mismo
    // capítulo, otro capítulo, otro libro.
    ambos(s =>
      s.raw.prepare(`UPDATE notes SET verse = 9 WHERE id = 'j'`).run(),
    );
    expect((await comparar('otro versículo')).filled).toBe(1);
    ambos(s =>
      s.raw.prepare(`UPDATE notes SET chapter = 2 WHERE id = 'h'`).run(),
    );
    expect((await comparar('otro capítulo')).filled).toBe(1);
    ambos(s =>
      s.raw.prepare(`UPDATE notes SET book_name = 'John' WHERE id = 'i'`).run(),
    );
    expect((await comparar('otro libro')).filled).toBe(1);

    // (b) El respaldo: DELETE + INSERT, la misma id, otra cita, sin versión.
    ambos(s => {
      s.raw.prepare(`DELETE FROM notes WHERE id = 'd'`).run();
      notaVieja(s, 'd', 1, 4, texto('RVR1960', 1, 4));
    });
    expect((await comparar('respaldo, misma id')).filled).toBe(1);

    // (b) El pull de la nube (el escritor real), sin versión y otra cita.
    const remota = {
      id: 'vnote:Psalms:1:5',
      book: 'Psalms',
      chapter: 1,
      verse: 5,
      text: texto('WEB', 1, 5),
      note: 'De otro aparato.',
      createdAt: '2026-05-01T08:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
    };
    await db.applyRemoteNote(remota, false);
    viejo.raw
      .prepare(
        `INSERT OR REPLACE INTO notes (id, book_name, chapter, verse, verse_text, note, created_at, updated_at, version, verse_end)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        remota.id,
        remota.book,
        remota.chapter,
        remota.verse,
        remota.text,
        remota.note,
        remota.createdAt,
        remota.updatedAt,
      );
    expect((await comparar('pull de la nube')).filled).toBe(1);

    // (b) Una nota nueva que llega sin versión (un aparato viejo).
    ambos(s => notaVieja(s, 'g', 2, 2, texto('WEB', 2, 2)));
    expect((await comparar('nota nueva sin versión')).filled).toBe(1);

    // Se borra una de las dos versiones del empate: «f» queda segura.
    ambos(s => s.raw.prepare(`DELETE FROM verses WHERE version = 'WEB'`).run());
    expect((await comparar('se borra WEB')).filled).toBe(1);

    expect(await comparar('último arranque')).toEqual({
      filled: 0,
      tied: 0,
      unmatched: 1,
    });
    expect(pasos).toHaveLength(12);
  });

  it('borrar una nota (removeNote) no deja su marca: el arranque siguiente la quita', async () => {
    const sqlite = await telefono();
    sembrarVersiculos(sqlite, ['RVR1960'], 2, 10);
    notaVieja(sqlite, 'x', 1, 3, 'Mi cita de nadie.');
    notaVieja(sqlite, 'y', 1, 4, 'Otra de nadie.');
    const marcas = () =>
      sqlite.raw
        .prepare('SELECT id FROM note_version_misses ORDER BY id')
        .all()
        .map(r => (r as {id: string}).id);

    let db = await arrancar(sqlite);
    expect(marcas()).toEqual(['x', 'y']);

    // Se borra una: el arranque siguiente no tiene nada que escribir.
    await db.removeNote('x');
    db = await arrancar(sqlite);
    expect(marcas()).toEqual(['y']);

    // Se borran todas: no queda ninguna marca (ni la cita, ni la referencia).
    await db.removeNote('y');
    sqlite.seen.length = 0;
    await arrancar(sqlite);
    expect(marcas()).toEqual([]);

    // Y un arranque sin nada que quitar no escribe.
    sqlite.seen.length = 0;
    await arrancar(sqlite);
    expect(
      sqlite.seen.filter(s => /^\s*DELETE FROM note_version_misses/.test(s)),
    ).toEqual([]);
  });
});
