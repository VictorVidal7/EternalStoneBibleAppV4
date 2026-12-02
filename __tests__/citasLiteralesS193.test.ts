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

import {BIBLE_BOOKS, getBookByName} from '../src/constants/bible';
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
      // S199 dC3: WEB writes «the sun of righteousness», lower-case.
      'Malaquías, `christ` (4:2)',
      (lang: 'es' | 'en') => getBookIntro(39, lang)?.christ ?? '',
      [[39, 4, 2]],
      {es: '(4:2)', en: '(4:2)'},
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

  /**
   * S199, carril dC2 — el barrido: TODAS las citas entre comillas de Datos
   * bíblicos (etiqueta y detalle) y de «Sobre este libro» (tema, contexto y
   * Cristo), en los dos idiomas.
   *
   * El emparejamiento es mecánico, sin mano: una cita se compara con los
   * versículos que su MISMA oración escribe («Génesis 8:4 dice … "…"»,
   * «"…" (3:22-23)», «(Éxodo 12:46; cf. Salmos 34:20)»). Una referencia sin
   * libro es del último libro que la oración nombró o, si no nombró
   * ninguno, del libro de la ficha. Una cita cuya oración no escribe
   * ninguna referencia no se empareja (queda listada en el informe del
   * carril, no se adivina).
   *
   * Literal aquí: cada trozo (partido en «...» o «…») es subcadena del
   * versículo; solo la primera letra del trozo puede cambiar de mayúscula,
   * y en una sola dirección por posición: la mayúscula del versículo puede ir
   * en minúscula en cualquier lugar (la cita sigue la frase de la ficha),
   * pero la minúscula del versículo va en mayúscula SOLO si la cita abre la
   * oración (la comilla es lo primero de la oración y el trozo es el primero
   * de la cita). Se ignora la puntuación final que cierra la frase de la
   * ficha. Las palabras, los acentos y la puntuación de adentro, exactos.
   */
  describe('R9-765 (barrido) — Datos y «Sobre este libro»: toda cita con su referencia es el literal', () => {
    type Ref = readonly [number, number, number];
    const ALIAS = new Map<string, number>();
    for (const b of BIBLE_BOOKS) {
      for (const n of [b.name, b.nameEn, b.abbr, b.abbrEn]) ALIAS.set(n, b.id);
    }
    for (const [n, id] of [
      ['Matt', 40],
      ['Mark', 41],
      ['Luke', 42],
      ['Lucas', 42],
      ['John', 43],
      ['Acts', 44],
      ['Rom', 45],
      ['1 Cor', 46],
      ['2 Cor', 47],
      ['Psalm', 19],
      ['Salmo', 19],
    ] as const) {
      ALIAS.set(n, id);
    }
    const names = [...ALIAS.keys()]
      .sort((a, b) => b.length - a.length)
      .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const REF = new RegExp(
      `(?<![\\p{L}\\d])(?:(${names.join('|')})\\s+)?(\\d+):(\\d+)(?:[-–](\\d+))?|\\bv\\.\\s?(\\d+)`,
      'gu',
    );
    /** The verses a sentence names, bare "c:v" in the last named book. */
    const namedVerses = (sentence: string, defaultBook: number): Ref[] => {
      const refs: Ref[] = [];
      let book = defaultBook;
      for (const m of sentence.matchAll(REF)) {
        if (m[5]) {
          refs.push([book, 1, Number(m[5])]);
          continue;
        }
        if (m[1]) book = ALIAS.get(m[1]) ?? book;
        const to = Number(m[4] ?? m[3]);
        for (let v = Number(m[3]); v <= to; v++) {
          refs.push([book, Number(m[2]), v]);
        }
      }
      return refs;
    };
    /** Sentences end at . ! ? (a closing quote may follow) before a space. */
    const sentences = (text: string) =>
      text.split(/(?<=[.!?]["”»]?)\s+/u).filter(Boolean);
    const pieces = (fragment: string) =>
      fragment
        .split(/\.\.\.|…/)
        .map(p => p.trim().replace(/[.,;:]+$/u, ''))
        .filter(Boolean);
    /**
     * `opensSentence`: the piece is where its sentence starts, so a
     * lower-case first letter of the verse may be capitalized there.
     */
    const pieceIn = (
      piece: string,
      verseText: string,
      opensSentence: boolean,
    ) => {
      if (isLiteral(piece, verseText)) return true;
      const first = piece[0];
      const lower = first.toLowerCase();
      const upper = first.toUpperCase();
      // Verse «Love…», quote «love…»: anywhere.
      if (first === lower && first !== upper) {
        return isLiteral(upper + piece.slice(1), verseText);
      }
      // Verse «sun…», quote «Sun…»: only where the sentence starts.
      return opensSentence && isLiteral(lower + piece.slice(1), verseText);
    };
    /** The sentence starts with the opening quote mark of this fragment. */
    const opensSentence = (sentence: string, fragment: string) => {
      const s = sentence.trimStart();
      return /^["“«‘‹]/u.test(s) && s.slice(1).startsWith(fragment);
    };

    type Source = {
      where: string;
      lang: 'es' | 'en';
      text: string;
      book: number;
    };
    const sources = (): Source[] => {
      const out: Source[] = [];
      for (const lang of ['es', 'en'] as const) {
        for (const fact of BIBLE_FACTS) {
          const item = translations[lang].bibleFacts.items[
            fact.id as keyof (typeof translations)['es']['bibleFacts']['items']
          ] as {label: string; detail: string};
          const book = getBookByName(fact.ref.split('/')[0])?.id ?? 0;
          out.push({where: `${fact.id}.label`, lang, text: item.label, book});
          out.push({where: `${fact.id}.detail`, lang, text: item.detail, book});
        }
        for (const b of BIBLE_BOOKS) {
          const intro = getBookIntro(b.id, lang);
          for (const field of ['theme', 'context', 'christ'] as const) {
            out.push({
              where: `${b.nameEn}.${field}`,
              lang,
              text: intro?.[field] ?? '',
              book: b.id,
            });
          }
        }
      }
      return out;
    };
    /** Every quoted fragment whose sentence writes a reference, with those verses. */
    const citations = () =>
      sources().flatMap(({where, lang, text, book}) =>
        sentences(text).flatMap(sentence => {
          const refs = namedVerses(sentence, book);
          if (refs.length === 0) return [];
          return quotedIn(sentence).map(fragment => ({
            where,
            lang,
            fragment,
            refs,
            opens: opensSentence(sentence, fragment),
          }));
        }),
      );

    /**
     * Quoted words that are not a citation of the verse (a gloss, a name, a
     * rendering of another version): the sentence writes a reference, but
     * the quote is the word under study. Each one listed, with its reason,
     * in the lane's report.
     */
    const NOT_A_CITATION: ReadonlyMap<string, string> = new Map([
      ['armageddon-megiddo.detail|es|har Meguido', 'transliteración'],
      ['armageddon-megiddo.detail|en|har Megiddo,', 'transliteration'],
      [
        'seventh-day-blessed.detail|es|santo',
        'la palabra estudiada; RVR1960 dice «santificó» (dudoso: para Victor)',
      ],
      ['ruach.detail|es|viento', 'acepción de rúaj'],
      ['ruach.detail|es|aliento', 'acepción de rúaj'],
      ['ruach.detail|en|wind', 'a sense of ruach'],
      ['ruach.detail|en|breath', 'a sense of ruach'],
      ['parakletos.detail|es|junto a', 'parte de la palabra griega'],
      ['parakletos.detail|es|llamado', 'parte de la palabra griega'],
      ['parakletos.detail|es|Consejero', '«otras traducciones»'],
      ['parakletos.detail|es|Abogado', '«otras traducciones»'],
      ['parakletos.detail|en|alongside', 'part of the Greek word'],
      ['parakletos.detail|en|called', 'part of the Greek word'],
      ['parakletos.detail|en|Advocate', '«other translations»'],
      ['parakletos.detail|en|Helper.', '«other translations»'],
      ['Joshua.christ|es|Jesús', 'el nombre; Heb 4:8 dice «Josué»'],
      ['Joshua.christ|en|Jesus', 'the name; Heb 4:8 says «Joshua»'],
    ]);

    it('control: el barrido encuentra citas emparejadas en los dos idiomas y en las dos fuentes', () => {
      const all = citations();
      for (const lang of ['es', 'en'] as const) {
        expect(all.filter(c => c.lang === lang).length).toBeGreaterThan(30);
      }
      expect(all.some(c => c.where === 'bind-as-sign.detail')).toBe(true);
      expect(all.some(c => c.where === 'Luke.christ')).toBe(true);
      expect(namedVerses('(Éxodo 12:46; cf. Salmos 34:20)', 1)).toEqual([
        [2, 12, 46],
        [19, 34, 20],
      ]);
      expect(namedVerses('(Mt 12:42; Jn 2:19-21)', 11)).toEqual([
        [40, 12, 42],
        [43, 2, 19],
        [43, 2, 20],
        [43, 2, 21],
      ]);
      // No sentence cut splits a quote (a quote cut in two would be skipped).
      for (const {where, lang, text} of sources()) {
        const inSentences = sentences(text).flatMap(s => quotedIn(s));
        expect([where, lang, inSentences]).toEqual([
          where,
          lang,
          quotedIn(text),
        ]);
      }
      expect(namedVerses('las misericordias (3:22-23)', 25)).toEqual([
        [25, 3, 22],
        [25, 3, 23],
      ]);
    });

    const literal = (
      lang: 'es' | 'en',
      fragment: string,
      refs: readonly Ref[],
      opens: boolean,
    ) => {
      const cited = refs.map(([b, c, v]) => verse(VERSION[lang], b, c, v));
      // Only the piece the quote starts with can open the sentence.
      return pieces(fragment).every(p =>
        cited.some(t =>
          pieceIn(p, t, opens && fragment.trimStart().startsWith(p)),
        ),
      );
    };

    it('control: cada excepción sigue en su texto y sigue sin ser literal (si se arregla, sale de la lista)', () => {
      const all = citations();
      for (const key of NOT_A_CITATION.keys()) {
        const found = all.find(
          c => `${c.where}|${c.lang}|${c.fragment}` === key,
        );
        expect([key, found !== undefined]).toEqual([key, true]);
        if (found) {
          expect([
            key,
            literal(found.lang, found.fragment, found.refs, found.opens),
          ]).toEqual([key, false]);
        }
      }
    });

    it('control: la minúscula del versículo va en mayúscula solo si la cita abre la oración (2 Jn 9)', () => {
      expect(verse('WEB', 63, 1, 9)).toContain('the teaching of Christ');
      const check = (sentence: string) => {
        const [fragment] = quotedIn(sentence);
        return literal(
          'en',
          fragment,
          namedVerses(sentence, 63),
          opensSentence(sentence, fragment),
        );
      };
      expect(check('It warns against «The teaching of Christ» (v. 9).')).toBe(
        false,
      );
      expect(check('It warns against «the teaching of Christ» (v. 9).')).toBe(
        true,
      );
      expect(check('«The teaching of Christ» is the test (v. 9).')).toBe(true);
      expect(check('“…The teaching of Christ” is the test (v. 9).')).toBe(
        false,
      );
    });

    it('cada cita con referencia en su oración es el literal de RVR1960 (es) o WEB (en)', () => {
      const notLiteral = citations()
        .filter(
          ({where, lang, fragment}) =>
            !NOT_A_CITATION.has(`${where}|${lang}|${fragment}`),
        )
        .filter(
          ({lang, fragment, refs, opens}) =>
            !literal(lang, fragment, refs, opens),
        )
        .map(
          ({where, lang, fragment, refs}) =>
            `${where}|${lang}|${fragment}|${refs.map(r => r.join(':')).join('+')}`,
        );
      expect(notLiteral).toEqual([]);
    });

    /**
     * S200, carril dC2b — decisión de Victor (2026-12-01): «Comforter» se va
     * (WEB Jn 14:26 dice solo «Counselor») y «Armageddon» pasa al literal WEB
     * de Ap 16:16, «Harmagedon». El español ya era literal (RVR1960
     * «Consolador», «Armagedón»). Ya no son excepciones: el barrido los mira.
     */
    describe.each([
      ['parakletos', [43, 14, 26], {es: 'Consolador', en: 'Counselor'}],
      ['armageddon-megiddo', [66, 16, 16], {es: 'Armagedón', en: 'Harmagedon'}],
    ] as const)(
      'Datos, `%s`: la palabra entre comillas es la del versículo',
      (id, ref, word) => {
        it.each(['es', 'en'] as const)('%s', lang => {
          const detail = (
            translations[lang].bibleFacts.items as Record<
              string,
              {detail: string}
            >
          )[id].detail;
          const [b, c, v] = ref;
          expect(verse(VERSION[lang], b, c, v)).toContain(word[lang]);
          expect(quotedIn(detail)).toContain(word[lang]);
          const mine = citations().filter(
            f => f.where === `${id}.detail` && f.lang === lang,
          );
          expect(mine.map(f => f.fragment)).toContain(word[lang]);
          for (const key of NOT_A_CITATION.keys()) {
            expect(key.startsWith(`${id}.detail|${lang}|${word[lang]}`)).toBe(
              false,
            );
          }
        });
      },
    );

    it('control: inglés, sin «Comforter» ni «Armageddon» entre comillas (KJV y nombre común, no WEB)', () => {
      const en = translations.en.bibleFacts.items;
      expect(quotedIn(en.parakletos.detail)).not.toContain('Comforter');
      expect(en.parakletos.detail).not.toMatch(/Comforter/);
      expect(quotedIn(en['armageddon-megiddo'].detail)).not.toContain(
        'Armageddon',
      );
      expect(verse('WEB', 43, 14, 26)).not.toMatch(/Comforter/);
      expect(verse('WEB', 66, 16, 16)).not.toMatch(/Armageddon/);
    });
  });

  /**
   * S200, carril dC2b — Orar la Escritura, Salmos 102 y 142: el `context`
   * citaba entre comillas el título del salmo de memoria. La base no trae
   * los títulos (ni en el versículo 1 ni aparte), así que no hay literal que
   * comprobar: el título se nombra sin comillas, con las mismas palabras.
   */
  describe('Orar la Escritura, Salmos 102 y 142: el título no va entre comillas (la base no lo trae)', () => {
    const PSALMS = [
      ['psalm-102', 102, {es: /afligido/, en: /afflicted/}],
      ['psalm-142', 142, {es: /cueva/, en: /cave/}],
    ] as const;

    it('control: el versículo 1 de RVR1960 y de WEB es el cuerpo del salmo, no el título', () => {
      for (const [, chapter] of PSALMS) {
        expect(verse('RVR1960', 19, chapter, 1)).not.toMatch(
          /Oración|afligido|cueva/,
        );
        expect(verse('WEB', 19, chapter, 1)).not.toMatch(
          /A prayer|afflicted|cave/i,
        );
      }
    });

    describe.each(PSALMS)('%s', (id, chapter, words) => {
      it.each(['es', 'en'] as const)(
        '%s: nada entre comillas que no sea literal del salmo, y sigue nombrando el título',
        lang => {
          const context =
            translations[lang].scripturePrayer.passages[id].context;
          const psalm = Array.from({length: 40}, (_, i) => i + 1)
            .map(v => {
              try {
                return verse(VERSION[lang], 19, chapter, v);
              } catch {
                return '';
              }
            })
            .join(' ');
          const notLiteral = quotedIn(context).filter(
            f => !isLiteral(f, psalm),
          );
          expect(notLiteral).toEqual([]);
          expect(context).toMatch(lang === 'es' ? /título/ : /title/);
          expect(context).toMatch(words[lang]);
        },
      );
    });
  });
});
