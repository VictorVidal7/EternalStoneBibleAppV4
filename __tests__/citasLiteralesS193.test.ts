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
import {CHRIST_CONNECTIONS} from '../src/features/study/christConnections';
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

/**
 * S199, carril dC765 — `R9-765`: cuatro textos más de la misma familia. Lo
 * que va entre comillas tiene que estar, palabra por palabra (con sus
 * mayúsculas y acentos), en el versículo que la nota cita: «atar» no es
 * «atarás», aunque sea un trozo de la palabra.
 *
 * S199, carril dC2: además es la subcadena exacta, con su puntuación (un
 * punto quitado entre dos palabras literales no pasa), y ‘…’ y ‹…› también
 * cuentan como comillas.
 */
describe('R9-765 — lo entrecomillado es el literal de la versión que la app trae (RVR1960 / WEB)', () => {
  const VERSION = {es: 'RVR1960', en: 'WEB'} as const;
  const words = (text: string) =>
    text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
  /** Every word of the fragment, in order and contiguous, is in the verse. */
  const inVerse = (fragment: string, verseText: string) =>
    ` ${words(verseText).join(' ')} `.includes(
      ` ${words(fragment).join(' ')} `,
    );
  /**
   * Every fragment between "…", “…”, «…», ‘…’ or ‹…›, each pair matched on
   * its own: a ’ used as an apostrophe does not cut a «…» fragment.
   */
  const quotedIn = (text: string) =>
    [
      ...text.matchAll(/"([^"]+)"|“([^”]+)”|«([^»]+)»|‘([^’]+)’|‹([^›]+)›/g),
    ].map(m => m.slice(1).find(g => g !== undefined) ?? '');
  /**
   * Literal = the exact substring (its punctuation too, as the header
   * promises) AND made of whole words of the verse.
   */
  const isLiteral = (fragment: string, verseText: string) =>
    verseText.includes(fragment) && inVerse(fragment, verseText);

  const cases = [
    // [what, text, verses it cites (book, chapter, verse…), reference it keeps]
    [
      '1 Reyes, `christ` (Mt 12:42)',
      (lang: 'es' | 'en') => getBookIntro(11, lang)?.christ ?? '',
      [[40, 12, 42]],
      {es: '(Mt 12:42', en: '(Matt 12:42'},
    ],
    [
      'Lamentaciones, `christ` (3:22-23)',
      (lang: 'es' | 'en') => getBookIntro(25, lang)?.christ ?? '',
      [
        [25, 3, 22],
        [25, 3, 23],
      ],
      {es: '(3:22-23)', en: '(3:22-23)'},
    ],
    [
      'Lucas, `christ` (19:10)',
      (lang: 'es' | 'en') => getBookIntro(42, lang)?.christ ?? '',
      [[42, 19, 10]],
      {es: '(19:10)', en: '(19:10)'},
    ],
    [
      'Datos, `bind-as-sign` (Dt 6:8)',
      (lang: 'es' | 'en') =>
        translations[lang].bibleFacts.items['bind-as-sign'].detail,
      [[5, 6, 8]],
      {es: 'Deuteronomio 6:8', en: 'Deuteronomy 6:8'},
    ],
  ] as const;

  describe.each(cases)('%s', (_what, text, refs, reference) => {
    it.each(['es', 'en'] as const)(
      '%s: cada fragmento entre comillas está en su versículo, y la referencia sigue',
      lang => {
        const note = text(lang);
        const cited = refs
          .map(([b, c, v]) => verse(VERSION[lang], b, c, v))
          .join(' ');
        expect(note).toContain(reference[lang]);
        const notLiteral = quotedIn(note).filter(f => !isLiteral(f, cited));
        expect(notLiteral).toEqual([]);
      },
    );
  });

  it('control: la ficha de las filacterias cita Dt 6:8, y «atar» no es una palabra de ese versículo', () => {
    const fact = BIBLE_FACTS.find(f => f.id === 'bind-as-sign');
    expect(fact?.ref).toBe('Deuteronomy/6/8');
    expect(verse('RVR1960', 5, 6, 8)).toContain('atarás');
    expect(inVerse('atar', verse('RVR1960', 5, 6, 8))).toBe(false);
    expect(inVerse('atarás', verse('RVR1960', 5, 6, 8))).toBe(true);
  });

  it('control: la puntuación cuenta (un punto quitado entre palabras literales no pasa), y ‘…’ y ‹…› también son comillas', () => {
    const lam = verse('WEB', 25, 3, 23);
    expect(lam).toContain('every morning. Great is your faithfulness');
    expect(isLiteral('every morning. Great is your faithfulness', lam)).toBe(
      true,
    );
    expect(isLiteral('every morning Great is your faithfulness', lam)).toBe(
      false,
    );
    expect(
      quotedIn('dice ‘como señal’ y ‹mayor que Salomón›, sin «»’s'),
    ).toEqual(['como señal', 'mayor que Salomón']);
    expect(quotedIn('the LORD’s «new every morning» mercy')).toEqual([
      'new every morning',
    ]);
  });

  describe('Cristo en este pasaje, `lamentations-3-23`: la nota cita su propio versículo, Lm 3:23', () => {
    it('control: la tarjeta es la de Lamentaciones 3:23', () => {
      const entry = CHRIST_CONNECTIONS.find(c => c.id === 'lamentations-3-23');
      expect(entry?.ref).toBe('Lamentations/3/23');
    });

    it.each(['es', 'en'] as const)(
      '%s: lo entrecomillado es el literal de Lm 3:23, con su puntuación',
      lang => {
        const note =
          translations[lang].christConnections.notes['lamentations-3-23'];
        const cited = verse(VERSION[lang], 25, 3, 23);
        expect(quotedIn(note)).toHaveLength(1);
        const notLiteral = quotedIn(note).filter(f => !isLiteral(f, cited));
        expect(notLiteral).toEqual([]);
      },
    );
  });
});
