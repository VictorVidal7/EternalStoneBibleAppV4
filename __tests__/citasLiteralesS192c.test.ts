/**
 * S192c, carril 21 — fidelidad bíblica del contenido curado.
 *
 * La regla: lo que la app pone como cita de un versículo (entre comillas, o
 * seguido de su referencia) es el texto LITERAL de una versión que la app ya
 * trae. Cada prueba lee el versículo de la base real (`assets/bible-seed.db`,
 * RVR1960 y WEB, con `node:sqlite`, como `scripturePrayerWalkSplit.test.tsx`)
 * y lo compara con lo que el productor real muestra. No hay cadenas bíblicas
 * copiadas a mano en este archivo: si la base cambia, la prueba lo ve.
 *
 * La comparación ignora mayúsculas, acentos y puntuación (una cita puede
 * empezar con mayúscula al abrir la frase), no las palabras ni su orden.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {translations} from '../src/i18n/translations';
import {PRAYER_REMINDER_COPY} from '../src/lib/notifications/prayerReminderCopy';

const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => seed.close());

type SeedVersion = 'RVR1960' | 'WEB';

/** The verse text the app ships, read from the real seed database. */
function verse(
  version: SeedVersion,
  bookId: number,
  chapter: number,
  verseNumber: number,
): string {
  const row = seed
    .prepare(
      'SELECT text FROM verses WHERE version = ? AND book_id = ? AND chapter = ? AND verse = ?',
    )
    .get(version, bookId, chapter, verseNumber) as {text: string} | undefined;
  if (!row) {
    throw new Error(
      `no verse ${version} ${bookId}:${chapter}:${verseNumber} in the seed`,
    );
  }
  return row.text;
}

/** Lowercase, no accents, no punctuation: words and their order only. */
function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every fragment the text puts between quotation marks ("…", “…” or «…»). */
function quotedFragments(text: string): string[] {
  return [...text.matchAll(/["“«]([^"”»]+)["”»]/g)].map(m => m[1]);
}

describe('la sonda lee la base real (control)', () => {
  it('Juan 3:16 está en RVR1960 y en WEB', () => {
    expect(norm(verse('RVR1960', 43, 3, 16))).toContain(
      'de tal manera amo dios al mundo',
    );
    expect(norm(verse('WEB', 43, 3, 16))).toContain('god so loved the world');
  });
});

describe('R9-505 — recordatorios de oración: la línea de 1 Pedro 5:7 es la cita literal', () => {
  /** «<cita> (<referencia>).» → la cita. */
  function quoted(lang: 'es' | 'en', reference: string): string {
    const line = PRAYER_REMINDER_COPY[lang].find(l =>
      l.body.endsWith(`(${reference}).`),
    );
    if (!line) throw new Error(`no reminder line cites ${reference}`);
    return line.body.slice(0, line.body.lastIndexOf(' ('));
  }

  it('español: es RVR1960, 1 Pedro 5:7', () => {
    const quote = quoted('es', '1 Pedro 5:7');
    expect(norm(verse('RVR1960', 60, 5, 7))).toContain(norm(quote));
  });

  it('inglés: es WEB, 1 Peter 5:7', () => {
    const quote = quoted('en', '1 Peter 5:7');
    expect(norm(verse('WEB', 60, 5, 7))).toContain(norm(quote));
  });

  it('control: Salmos 46:10 ya era literal en los dos idiomas', () => {
    expect(norm(verse('RVR1960', 19, 46, 10))).toContain(
      norm(quoted('es', 'Salmos 46:10')),
    );
    expect(norm(verse('WEB', 19, 46, 10))).toContain(
      norm(quoted('en', 'Psalm 46:10')),
    );
  });
});

describe('R9-527 — Teología, «Sin principio ni fin»: la cita del Salmo 90:2 es la literal', () => {
  it('español: la cita entre comillas es RVR1960, Salmos 90:2', () => {
    const [quote, ...rest] = quotedFragments(
      translations.es.theology.items.eternity.body,
    );
    expect(rest).toEqual([]);
    expect(norm(verse('RVR1960', 19, 90, 2))).toContain(norm(quote));
  });

  it('inglés: la cita entre comillas es WEB, Psalm 90:2', () => {
    const [quote, ...rest] = quotedFragments(
      translations.en.theology.items.eternity.body,
    );
    expect(rest).toEqual([]);
    expect(norm(verse('WEB', 19, 90, 2))).toContain(norm(quote));
  });
});
