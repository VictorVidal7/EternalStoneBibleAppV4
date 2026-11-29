/**
 * S193, carril 8 — fidelidad bíblica del contenido curado (lo que quedó del
 * carril 21 de la 192: `R9-673` y los dos «dudosos» de `R9-539`).
 *
 * La regla: lo que la app pone entre comillas como palabra de un versículo es
 * el texto LITERAL de una versión que la app trae. Aquí la comparación es
 * EXACTA (subcadena, con sus mayúsculas, acentos y puntuación), contra la
 * base real (`assets/bible-seed.db`: RVR1960 y WEB, con `node:sqlite`, como
 * `citasLiteralesS192c.test.ts`). Ninguna prueba trae pegado un versículo:
 * lo lee de la base.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {getBookIntro} from '../src/constants/book-intros';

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

describe('la sonda lee la base real (control)', () => {
  it('Juan 3:16 está en RVR1960 y en WEB', () => {
    expect(verse('RVR1960', 43, 3, 16)).toContain(
      'de tal manera amó Dios al mundo',
    );
    expect(verse('WEB', 43, 3, 16)).toContain('God so loved the world');
  });
});

/** The one fragment the text puts between «…», or a failure if not one. */
function onlyQuote(text: string): string {
  const fragments = [...text.matchAll(/«([^»]+)»/g)].map(m => m[1]);
  expect(fragments).toHaveLength(1);
  return fragments[0];
}

describe('R9-673 (K1) — «Sobre este libro», 2 Timoteo: el español y el inglés citan lo mismo de 1:10', () => {
  const es = () => getBookIntro(55, 'es')?.christ ?? '';
  const en = () => getBookIntro(55, 'en')?.christ ?? '';

  it('español: la cita es RVR1960 literal y llega hasta «la inmortalidad»', () => {
    const quote = onlyQuote(es());
    expect(verse('RVR1960', 55, 1, 10)).toContain(quote);
    expect(quote).toMatch(/^quitó la muerte .* la inmortalidad$/);
    expect(es()).toContain(`«${quote}» (1:10)`);
  });

  it('inglés: la cita es WEB literal, de la muerte a «immortality to light»', () => {
    const quote = onlyQuote(en());
    expect(verse('WEB', 55, 1, 10)).toContain(quote);
    expect(quote).toMatch(/^abolished death, .* immortality to light$/);
    expect(en()).toContain(`«${quote}» (1:10)`);
  });
});

describe('R9-673 — «Sobre este libro», Números: la concordancia de «los cuarenta años»', () => {
  it('español: «años» es masculino, en el artículo y en el participio', () => {
    const theme = getBookIntro(4, 'es')?.theme ?? '';
    expect(theme).toContain('Los cuarenta años');
    expect(theme).toContain('marcados por');
    expect(theme).not.toMatch(/Las cuarenta años|marcadas por/);
  });
});
