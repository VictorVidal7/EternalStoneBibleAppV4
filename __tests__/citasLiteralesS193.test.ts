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

import {getBookByName} from '../src/constants/bible';
import {getBookIntro} from '../src/constants/book-intros';
import {BIBLE_FACTS} from '../src/features/study/bibleFacts';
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

describe('R9-539 (los dos dudosos) — «Sobre este libro», Judas y Malaquías: solo lo que dicen sus versículos', () => {
  const VERSION = {es: 'RVR1960', en: 'WEB'} as const;

  describe.each(['es', 'en'] as const)('Judas, `christ` (%s)', lang => {
    const note = () => getBookIntro(65, lang)?.christ ?? '';
    /** «cita» (v.N) → [cita, N], every one the note carries. */
    const quotes = () =>
      [...note().matchAll(/«([^»]+)»(?: \(v\.(\d+)\))?/g)].map(
        m => [m[1], m[2]] as const,
      );

    it('cada cita lleva su versículo y es literal de ese versículo de Judas', () => {
      expect(quotes().map(([, v]) => v)).toEqual(['24', '25', '1']);
      for (const [fragment, v] of quotes()) {
        expect(verse(VERSION[lang], 65, 1, Number(v))).toContain(fragment);
      }
    });

    it('no identifica a «Aquel» del v.24: a Cristo solo lo nombra una cita del versículo', () => {
      const prose = note().replace(/«[^»]+»/g, '«»');
      expect(prose).not.toMatch(/crist|christ|jes[uú]s/i);
      // …and the card still names him, in the words of verse 1.
      expect(note()).toMatch(/crist|christ/i);
      expect(quotes().some(([q]) => /Jesucristo|Jesus Christ/.test(q))).toBe(
        true,
      );
    });
  });

  it('control: Judas 25 nombra a Dios Salvador, no a Cristo, en RVR1960 y en WEB', () => {
    expect(verse('RVR1960', 65, 1, 25)).toContain('Dios, nuestro Salvador');
    expect(verse('RVR1960', 65, 1, 25)).not.toMatch(/Cristo/);
    expect(verse('WEB', 65, 1, 25)).toContain('God our Savior');
    expect(verse('WEB', 65, 1, 25)).not.toMatch(/Christ/);
  });

  it('Malaquías, `context` (es): de 4:5 dice lo que 4:5 dice — el profeta Elías, no Juan el Bautista', () => {
    const context = getBookIntro(39, 'es')?.context ?? '';
    const v = verse('RVR1960', 39, 4, 5);
    expect(v).not.toMatch(/Juan/);
    expect(context).not.toMatch(/Juan|Bautista|precursor/);
    expect(context).toContain('(4:5)');
    for (const words of ['el profeta Elías', 'día de Jehová']) {
      expect(context).toContain(words);
      expect(v).toContain(words);
    }
  });

  it('Malachi, `context` (en): of 4:5 it says what 4:5 says — Elijah the prophet, not John the Baptist', () => {
    const context = getBookIntro(39, 'en')?.context ?? '';
    const v = verse('WEB', 39, 4, 5);
    expect(v).not.toMatch(/John/);
    expect(context).not.toMatch(/John|Baptist|forerunner/);
    expect(context).toContain('(4:5)');
    for (const words of ['Elijah the prophet', 'day of the LORD']) {
      expect(context).toContain(words);
      expect(v).toContain(words);
    }
  });
});

describe('R9-673 — Datos bíblicos, `dan-to-beersheba`: la etiqueta no pone entre comillas lo que su versículo no dice', () => {
  const fact = BIBLE_FACTS.find(f => f.id === 'dan-to-beersheba');
  const [bookName, chapter, verseNumber] = (fact?.ref ?? '').split('/');
  const bookId = getBookByName(bookName)?.id ?? 0;
  const label = (lang: 'es' | 'en') =>
    translations[lang].bibleFacts.items['dan-to-beersheba'].label;
  /** A title may open with a capital the verse does not have. */
  const lower = (text: string) => text.toLowerCase();
  const quoted = (text: string) =>
    [...text.matchAll(/["“«]([^"”»]+)["”»]/g)].map(m => m[1]);

  it.each([
    ['es', 'RVR1960'],
    ['en', 'WEB'],
  ] as const)(
    '%s: lo que la etiqueta lleva entre comillas está en el versículo de la ficha (%s)',
    (lang, version) => {
      const text = lower(
        verse(version, bookId, Number(chapter), Number(verseNumber)),
      );
      for (const fragment of quoted(label(lang))) {
        expect(text).toContain(lower(fragment));
      }
      expect(label(lang)).toMatch(/Dan .*Beers/);
    },
  );

  it('control: el versículo de la ficha dice la frase con otras palabras que la etiqueta vieja', () => {
    expect(fact?.ref).toBe('Judges/20/1');
    expect(verse('RVR1960', 7, 20, 1)).toContain('desde Dan hasta Beerseba');
    expect(verse('RVR1960', 7, 20, 1)).not.toMatch(/de Dan a Beerseba/i);
    expect(verse('WEB', 7, 20, 1)).toContain('from Dan even to Beersheba');
    expect(verse('WEB', 7, 20, 1)).not.toMatch(/from Dan to Beersheba/i);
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
