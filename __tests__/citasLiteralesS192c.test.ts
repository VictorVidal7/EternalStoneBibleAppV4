/**
 * S192c, carril 21 — fidelidad bíblica del contenido curado.
 *
 * La regla: lo que la app pone como cita de un versículo (entre comillas, o
 * seguido de su referencia) es el texto LITERAL de una versión que la app ya
 * trae. Cada prueba lee el versículo de la base real (`assets/bible-seed.db`,
 * RVR1960 y WEB, con `node:sqlite`, como `scripturePrayerWalkSplit.test.tsx`)
 * y lo compara con lo que el productor real muestra. Los trozos de versículo
 * que este archivo trae pegados se afirman contra la base: si la base cambia,
 * la prueba lo ve. Lo que NO se fija contra la base: la prosa (la escena de
 * Niños), la lista de los cuatro salmos titulados «oración» y los controles.
 *
 * La comparación ignora mayúsculas y puntuación (una cita puede empezar con
 * mayúscula al abrir la frase), no las palabras, sus acentos ni su orden.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {getBookIntro} from '../src/constants/book-intros';
import {
  SCRIPTURE_PRAYERS,
  getScripturePrayersByCategory,
} from '../src/features/prayer/scripturePrayers';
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

/**
 * Lowercase and no punctuation: the words, WITH their accents, and their
 * order. Accents stay because they tell words apart («sí» is not «si»:
 * Gálatas 3:16 says «como si hablase», not «Sí»).
 */
function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Every fragment the text puts between quotation marks ("…", “…” or «…»). */
function quotedFragments(text: string): string[] {
  return [...text.matchAll(/["“«]([^"”»]+)["”»]/g)].map(m => m[1]);
}

describe('la sonda lee la base real (control)', () => {
  it('Juan 3:16 está en RVR1960 y en WEB', () => {
    expect(norm(verse('RVR1960', 43, 3, 16))).toContain(
      'de tal manera amó dios al mundo',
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

describe('R9-523 — Datos bíblicos: las citas entre comillas son literales y el conteo es el medido', () => {
  const es = translations.es.bibleFacts.items;
  const en = translations.en.bibleFacts.items;

  /** Every fragment `detail` puts between quotes is in that verse. */
  function expectQuotesInVerse(
    detail: string,
    howMany: number,
    version: SeedVersion,
    bookId: number,
    chapter: number,
    verseNumber: number,
  ) {
    const fragments = quotedFragments(detail);
    expect(fragments).toHaveLength(howMany);
    const text = norm(verse(version, bookId, chapter, verseNumber));
    for (const fragment of fragments) {
      expect(text).toContain(norm(fragment));
    }
  }

  it('passover-lamb-unbroken (es): la regla del cordero es Éxodo 12:46 literal (RVR1960)', () => {
    expectQuotesInVerse(
      es['passover-lamb-unbroken'].detail,
      1,
      'RVR1960',
      2,
      12,
      46,
    );
  });

  it('passover-lamb-unbroken (en): la regla del cordero es Exodus 12:46 literal (WEB)', () => {
    expectQuotesInVerse(
      en['passover-lamb-unbroken'].detail,
      1,
      'WEB',
      2,
      12,
      46,
    );
  });

  it('contentment-secret (es): la cita es Filipenses 4:11 literal (RVR1960)', () => {
    expectQuotesInVerse(
      es['contentment-secret'].detail,
      1,
      'RVR1960',
      50,
      4,
      11,
    );
  });

  it('first-last-adam: las dos citas son 1 Corintios 15:45 literal (RVR1960 / WEB)', () => {
    expectQuotesInVerse(es['first-last-adam'].detail, 2, 'RVR1960', 46, 15, 45);
    // Control: el inglés ya era WEB literal.
    expectQuotesInVerse(en['first-last-adam'].detail, 2, 'WEB', 46, 15, 45);
  });

  /**
   * How many verses carry the phrase «desde Dan hasta Beerseba» / «from Dan
   * even to Beersheba», and how many carry it reversed. Up to 12 characters
   * and no punctuation between the two names: Amos 8:14 names both and is
   * not the phrase.
   */
  function danToBeersheba(version: SeedVersion, beersheba: string) {
    const rows = seed
      .prepare(
        "SELECT text FROM verses WHERE version = ? AND text LIKE '%Dan%' AND text LIKE ?",
      )
      .all(version, `%${beersheba}%`) as {text: string}[];
    const gap = "[^.,;:!?'’‘“”]{1,12}?";
    const forward = new RegExp(`\\bDan\\b${gap}${beersheba}`);
    const reversed = new RegExp(`${beersheba}${gap}\\bDan\\b`);
    return {
      namesBoth: rows.length,
      forward: rows.filter(r => forward.test(r.text)).length,
      reversed: rows.filter(r => reversed.test(r.text)).length,
    };
  }

  it('dan-to-beersheba: el número que afirma es el que da la base, igual en RVR1960 y en WEB', () => {
    const rvr = danToBeersheba('RVR1960', 'Beerseba');
    const web = danToBeersheba('WEB', 'Beersheba');
    expect(rvr).toEqual(web);
    // Control: la sonda distingue la frase de un versículo que solo nombra a los dos.
    expect(rvr.namesBoth).toBeGreaterThan(rvr.forward + rvr.reversed);

    const esStated = /\((?:unas )?(\d+) veces/.exec(
      es['dan-to-beersheba'].detail,
    );
    const enStated = /\((?:about )?(\d+) times/.exec(
      en['dan-to-beersheba'].detail,
    );
    expect(Number(esStated?.[1])).toBe(rvr.forward + rvr.reversed);
    expect(Number(enStated?.[1])).toBe(web.forward + web.reversed);
    expect(es['dan-to-beersheba'].detail).toContain(
      `${rvr.reversed} de ellas al revés`,
    );
    expect(en['dan-to-beersheba'].detail).toContain(
      `${web.reversed} of them in reverse`,
    );
  });
});

describe('R9-504 — orar la Escritura: la sección «Salmos que la Escritura titula "oración"» solo trae los que su título llama así', () => {
  // Los títulos no están en la base (RVR1960 y WEB no los traen como
  // versículo): los midió la sonda `c21-conteos.cjs.txt` sobre el pack BSB,
  // que pone el título en el versículo 1. 86: «A prayer of David»; 90: «A
  // prayer of Moses the man of God»; 102: «A prayer of one who is afflicted…»;
  // 142: «A Maskil of David, when he was in the cave. A prayer». El 51 dice
  // «For the choirmaster. A Psalm of David. When Nathan the prophet came to
  // him…»: un salmo, no «oración».
  const TITLED_A_PRAYER = ['psalm-86', 'psalm-90', 'psalm-102', 'psalm-142'];

  it('la sección de los titulados «oración» son esos cuatro, sin el 51', () => {
    expect(getScripturePrayersByCategory('psalms').map(p => p.id)).toEqual(
      TITLED_A_PRAYER,
    );
  });

  it('el Salmo 51 no se pierde: sigue en el catálogo, entero, en «Otras oraciones del Antiguo Testamento»', () => {
    const psalm51 = SCRIPTURE_PRAYERS.find(p => p.id === 'psalm-51');
    expect(psalm51?.category).toBe('ot');
    expect(psalm51?.refs).toHaveLength(19);
    expect(psalm51?.refs[0]).toBe('Psalms/51/1');
    expect(getScripturePrayersByCategory('ot').map(p => p.id)).toContain(
      'psalm-51',
    );
  });

  it('los textos propios del Salmo 51 no dicen que la Escritura lo titule «oración»', () => {
    for (const lang of ['es', 'en'] as const) {
      const own = translations[lang].scripturePrayer.passages['psalm-51'];
      expect(`${own.title} ${own.context}`).not.toMatch(/oraci[oó]n|prayer/i);
    }
  });
});

describe('R9-490 — Niños, el buen samaritano, escena 1: el maestro de la ley pregunta lo que pregunta Lucas 10:25', () => {
  const scene = (lang: 'es' | 'en'): string =>
    translations[lang].kids.stories['good-samaritan'].scenes['good-samaritan-1']
      .text;

  it('español: pregunta por la vida eterna, como Lucas 10:25 (RVR1960)', () => {
    expect(norm(verse('RVR1960', 42, 10, 25))).toContain(
      'heredaré la vida eterna',
    );
    expect(norm(scene('es'))).toContain(
      'qué debía hacer para heredar la vida eterna',
    );
    // El amor al prójimo no es lo que preguntó: es lo que manda la ley (10:27).
    expect(norm(scene('es'))).not.toContain('para amar a su prójimo');
    expect(norm(verse('RVR1960', 42, 10, 27))).toContain('a tu prójimo');
  });

  it('inglés: pregunta por la vida eterna, como Luke 10:25 (WEB)', () => {
    expect(norm(verse('WEB', 42, 10, 25))).toContain('inherit eternal life');
    expect(norm(scene('en'))).toContain(
      'what he needed to do to inherit eternal life',
    );
    expect(norm(scene('en'))).not.toContain('to love his neighbor');
    expect(norm(verse('WEB', 42, 10, 27))).toContain('your neighbor');
  });

  it('control: la pregunta que la escena sí cita es la de Lucas 10:29', () => {
    const [esQuote] = quotedFragments(scene('es'));
    expect(norm(verse('RVR1960', 42, 10, 29))).toContain(norm(esQuote));
    // WEB dice «Who is my neighbor?», sin el «And» (BSB sí lo trae).
    expect(norm(verse('WEB', 42, 10, 29))).toContain('who is my neighbor');
    expect(norm(scene('en'))).toContain('who is my neighbor');
  });
});

describe('R9-539 — «Sobre este libro»: lo que la tarjeta pone entre comillas es lo que dice el versículo', () => {
  type Field = 'christ' | 'context';
  type Ref = readonly [bookId: number, chapter: number, verse: number];

  /**
   * What the card shows, and where its quotes must be found. `where` is
   * 'own' when the quote carries its own «(chapter:verse)» of the same book
   * right after it — then THAT reference is the one checked, so a quote
   * moved under the wrong reference fails — or the verse the text names
   * some other way (another book, a range, the book's refrain).
   */
  type Case = readonly [
    label: string,
    bookId: number,
    lang: 'es' | 'en',
    field: Field,
    where: 'own' | Ref,
  ];

  const VERSION = {es: 'RVR1960', en: 'WEB'} as const;

  function check([, bookId, lang, field, where]: Case): void {
    const text = getBookIntro(bookId, lang)?.[field] ?? '';
    expect(text).not.toBe('');
    // «…» or "…", each with the «(c:v)» that follows it, if one does.
    const quotes = [
      ...text.matchAll(/["«]([^"»]+)["»](?:\s*\((\d+):(\d+)\))?/g),
    ];
    for (const [, fragment, chapter, verseNumber] of quotes) {
      let ref: Ref;
      if (where === 'own') {
        expect([fragment, chapter, verseNumber]).not.toContain(undefined);
        ref = [bookId, Number(chapter), Number(verseNumber)];
      } else {
        ref = where;
      }
      expect(` ${norm(verse(VERSION[lang], ...ref))} `).toContain(
        ` ${norm(fragment)} `,
      );
    }
  }

  const FIXED: readonly Case[] = [
    ['Génesis, «sí» (Gá 3:16)', 1, 'es', 'christ', [48, 3, 16]],
    ['Proverbs (1 Cor 1:30)', 20, 'en', 'christ', [46, 1, 30]],
    ['Eclesiastés, el estribillo (1:3)', 21, 'es', 'christ', [21, 1, 3]],
    ['Amos (9:11)', 30, 'en', 'christ', 'own'],
    ['Habakkuk (2:4)', 35, 'en', 'christ', 'own'],
    ['Sofonías (3:17)', 36, 'es', 'christ', 'own'],
    ['Zacarías (9:9)', 38, 'es', 'christ', 'own'],
    ['Marcos (10:45)', 41, 'es', 'christ', 'own'],
    ['Mark (10:45)', 41, 'en', 'christ', 'own'],
    ['1 Corintios, «Cristo crucificado»', 46, 'es', 'christ', 'own'],
    ['1 Corinthians, «Christ crucified»', 46, 'en', 'christ', 'own'],
    ['2 Corintios, el aguijón (12:7)', 47, 'es', 'context', [47, 12, 7]],
    ['2 Timothy (1:10)', 55, 'en', 'christ', 'own'],
    ['Titus (2:11)', 56, 'en', 'christ', [56, 2, 11]],
  ];

  it.each(FIXED)('%s', (...testCase) => {
    check(testCase);
  });

  // Control: the other language of the same cards was already literal.
  const ALREADY_LITERAL: readonly Case[] = [
    ['Proverbios (1 Co 1:30)', 20, 'es', 'christ', [46, 1, 30]],
    ['Ecclesiastes, the refrain (1:3)', 21, 'en', 'christ', [21, 1, 3]],
    ['Amós (9:11)', 30, 'es', 'christ', 'own'],
    ['Habacuc (2:4)', 35, 'es', 'christ', 'own'],
    ['Zephaniah (3:17)', 36, 'en', 'christ', 'own'],
    ['Zechariah (9:9)', 38, 'en', 'christ', 'own'],
    ['2 Timoteo (1:10)', 55, 'es', 'christ', 'own'],
    ['Tito (2:11)', 56, 'es', 'christ', [56, 2, 11]],
  ];

  it.each(ALREADY_LITERAL)('control: %s ya era literal', (...testCase) => {
    check(testCase);
    // …and the control does carry a quote: the check is not vacuous.
    const [, bookId, lang, field] = testCase;
    expect(getBookIntro(bookId, lang)?.[field]).toMatch(/«[^»]+»/);
  });
});

describe('R9-540 — «Sobre este libro»: lo que la ficha afirma del libro es lo que el libro trae', () => {
  const VERSION = {es: 'RVR1960', en: 'WEB'} as const;

  /** The verses of a book (or of one chapter of it), from the real seed. */
  function verses(
    version: SeedVersion,
    bookId: number,
    chapter?: number,
  ): {chapter: number; verse: number; text: string}[] {
    const rows = seed
      .prepare(
        'SELECT chapter, verse, text FROM verses WHERE version = ? AND book_id = ? ORDER BY chapter, verse',
      )
      .all(version, bookId) as {chapter: number; verse: number; text: string}[];
    return chapter === undefined
      ? rows
      : rows.filter(r => r.chapter === chapter);
  }

  /** How many times a whole word appears in a book. */
  function wordCount(
    version: SeedVersion,
    bookId: number,
    word: string,
  ): number {
    return verses(version, bookId)
      .flatMap(r => norm(r.text).split(' '))
      .filter(w => w === word).length;
  }

  describe.each([
    ['es', /Babilonia|Asiria|722|586/, ['babilonia', 'asiria']],
    ['en', /Babylon|Assyria|722|586/, ['babylon', 'assyria']],
  ] as const)('1 Reyes (%s)', (lang, exile, names) => {
    it('el contexto no le atribuye la caída de Israel ni el cautiverio en Babilonia: 1 Reyes no los nombra', () => {
      // 1 Reyes (libro 11) no nombra ni una vez a Asiria ni a Babilonia…
      for (const name of names) {
        expect(wordCount(VERSION[lang], 11, name)).toBe(0);
      }
      // …y su ficha ya no dice que termina ahí.
      expect(getBookIntro(11, lang)?.context).not.toMatch(exile);
    });

    it('control: 2 Reyes sí los nombra, y su ficha puede decirlo', () => {
      expect(wordCount(VERSION[lang], 12, names[0])).toBeGreaterThan(0);
      expect(getBookIntro(12, lang)?.context).toMatch(exile);
    });
  });

  it('Filipenses: «gozo» / «joy» no lleva un número que el texto no da igual en los dos idiomas', () => {
    const gozo = wordCount('RVR1960', 50, 'gozo');
    const joy = wordCount('WEB', 50, 'joy');
    // Control: la palabra está en la carta (la ficha puede nombrarla)…
    expect(gozo).toBeGreaterThan(0);
    expect(joy).toBeGreaterThan(0);
    // …pero no las mismas veces en RVR1960 y en WEB: no hay un número limpio.
    expect(gozo).not.toBe(joy);
    // Si la ficha afirma un número, tiene que ser el de la base de su idioma.
    const stated = (text: string | undefined, measured: number): number => {
      const match = /(\d+) (?:veces|times)/.exec(text ?? '');
      return match ? Number(match[1]) : measured;
    };
    expect(stated(getBookIntro(50, 'es')?.context, gozo)).toBe(gozo);
    expect(stated(getBookIntro(50, 'en')?.context, joy)).toBe(joy);
  });

  /** The «(chapter:from-to)» range that closes a `christ` note. */
  function closingRange(text: string | undefined): {
    chapter: number;
    from: number;
    to: number;
  } {
    const match = /\((\d+):(\d+)-(\d+)\)\.$/.exec(text ?? '');
    if (!match) throw new Error(`no closing range in: ${text}`);
    return {
      chapter: Number(match[1]),
      from: Number(match[2]),
      to: Number(match[3]),
    };
  }

  it.each([
    ['Romanos', 'fe en su sangre', 45, 'es'],
    ['Romans', 'faith in his blood', 45, 'en'],
    ['Colosenses', 'tenemos redención', 51, 'es'],
    ['Colossians', 'we have our redemption', 51, 'en'],
  ] as const)(
    '%s: el rango citado incluye el versículo que dice «%s»',
    (_label, phrase, bookId, lang) => {
      const range = closingRange(getBookIntro(bookId, lang)?.christ);
      const saysIt = verses(VERSION[lang], bookId, range.chapter)
        .filter(r => ` ${norm(r.text)} `.includes(` ${phrase} `))
        .map(r => r.verse);
      // The phrase is in exactly one verse of that chapter…
      expect(saysIt).toHaveLength(1);
      // …and the range the card cites reaches it.
      expect(range.from).toBeLessThanOrEqual(saysIt[0]);
      expect(range.to).toBeGreaterThanOrEqual(saysIt[0]);
    },
  );
});
