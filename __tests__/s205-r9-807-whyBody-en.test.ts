/**
 * S205, carril dC — `R9-807`: «¿Por qué importa?» del Hilo profético
 * (`prophecies.whyBody`) en inglés.
 *
 * Decía «…(Luke 24:27, 44) and invites us to search them, for "these are
 * they…" (John 5:39)»: esa invitación supone la lectura imperativa de RVR1960
 * («Escudriñad»), pero WEB, la versión que la app trae en inglés, es
 * indicativa («You search the Scriptures, because you think…»). Victor
 * aprobó (por delegación, 2026-12-03) la opción A: solo se quita lo que WEB
 * no dice. Las dos citas siguen siendo el literal de WEB, leído de la base
 * real (`assets/bible-seed.db`, con `node:sqlite`, como
 * `citasLiteralesS193.test.ts`). El español no cambia.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {translations} from '../src/i18n/translations';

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

const EN_SENTENCE =
  'The Lord Himself "explained to them in all the Scriptures the things concerning himself" (Luke 24:27, 44), and He said of those same Scriptures, "these are they which testify about me" (John 5:39).';

describe('R9-807 — `prophecies.whyBody` en inglés no le atribuye a Juan 5:39 una invitación que WEB no trae', () => {
  const en = () => translations.en.prophecies.whyBody;
  const es = () => translations.es.prophecies.whyBody;

  it('inglés: la frase de Lucas y Juan es la aprobada (opción A), sin «invites us to search»', () => {
    expect(en()).toContain(EN_SENTENCE);
    expect(en()).not.toMatch(/invites us to search/);
  });

  it('inglés: las dos citas entre comillas son subcadenas exactas de WEB (Lucas 24:27 y Juan 5:39)', () => {
    const quotes = [...en().matchAll(/"([^"]+)"/g)].map(m => m[1]);
    expect(quotes).toHaveLength(2);
    expect(verse('WEB', 42, 24, 27)).toContain(quotes[0]);
    expect(verse('WEB', 43, 5, 39)).toContain(quotes[1]);
  });

  it('control: WEB Juan 5:39 es indicativo («You search the Scriptures, because…»)', () => {
    expect(verse('WEB', 43, 5, 39)).toMatch(
      /You search the Scriptures, because you think/,
    );
  });

  it('español: igual que en la base (sigue RVR1960, «Escudriñad»)', () => {
    expect(es()).toContain(
      'El Señor mismo «les declaraba en todas las Escrituras lo que de él decían» (Lucas 24:27, 44) y nos invita a escudriñarlas, porque «ellas son las que dan testimonio de mí» (Juan 5:39).',
    );
    expect(es()).toHaveLength(BASE_ES_LENGTH);
  });
});

/** Length of the Spanish `prophecies.whyBody` at base `54f158ed` (measured). */
const BASE_ES_LENGTH = 453;
