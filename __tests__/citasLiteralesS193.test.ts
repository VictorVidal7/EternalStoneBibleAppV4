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
import {READING_PLANS} from '../src/constants/reading-plans';
import {SCRIPTURE_PRAYERS} from '../src/features/prayer/scripturePrayers';
import {QUIZ_BANK} from '../src/features/quiz/quizBank';
import {BIBLE_FACTS} from '../src/features/study/bibleFacts';
import {CHRIST_CONNECTIONS} from '../src/features/study/christConnections';
import {JOURNEY_STOPS} from '../src/features/study/journeyMaps';
import {MESSIANIC_PROPHECIES} from '../src/features/study/messianicProphecies';
import {THEOLOGY_ENTRIES} from '../src/features/study/theology';
import {translations} from '../src/i18n/translations';
import {DEVOTION_REMINDER_COPY} from '../src/lib/notifications/devotionReminderCopy';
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
     * S200, carril dC1 — `R9-774`: las notas de «Cristo en este pasaje»
     * (`christConnections`), en los dos idiomas. Cada nota se empareja con
     * los versículos de SU tarjeta: el de la tarjeta (`ref`), el que la
     * tarjeta nombra (`fulfillment`) y los que la nota escribe. La regla de
     * literal es la del barrido. Aquí la nota NO se parte en oraciones: un
     * «...» dentro de una cita la partiría. La cita abre la oración si su
     * comilla es lo primero de la nota o sigue a un fin de oración.
     */
    describe('R9-774 — Cristo en este pasaje: toda cita es el literal de un versículo de su tarjeta', () => {
      const keyRef = (key: string): Ref => {
        const [name, chapter, verseNumber] = key.split('/');
        return [
          getBookByName(name)?.id ?? 0,
          Number(chapter),
          Number(verseNumber),
        ];
      };
      const citationsOf = (text: string) =>
        [
          ...text.matchAll(
            /"([^"]+)"|“([^”]+)”|«([^»]+)»|‘([^’]+)’|‹([^›]+)›/g,
          ),
        ].map(m => ({
          fragment: m.slice(1).find(g => g !== undefined) ?? '',
          opens: /(?:^|[.!?]["”»]?\s+)$/u.test(text.slice(0, m.index)),
        }));
      const notes = () =>
        CHRIST_CONNECTIONS.flatMap(card =>
          (['es', 'en'] as const).map(lang => {
            const text = (
              translations[lang].christConnections.notes as Record<
                string,
                string
              >
            )[card.id];
            const anchor = keyRef(card.ref);
            const refs: Ref[] = [
              anchor,
              ...(card.fulfillment ? [keyRef(card.fulfillment)] : []),
              ...namedVerses(text, anchor[0]),
            ];
            return {id: card.id, lang, text, refs};
          }),
        );
      /**
       * S200, carril dC4: quotes that are the literal of a verse next to the
       * card's, one the card does not name. Accepted with that verse, each
       * with its reason; the note does not add the reference. The control
       * below checks that the card's own verses do not carry the quote and
       * that the added verse does.
       */
      const VECINOS: ReadonlyMap<string, {refs: readonly Ref[]; why: string}> =
        new Map([
          [
            '2timothy-1-7|en|Abba, Father,',
            {
              refs: [[48, 4, 6]],
              why: 'Gal 4:6, the Spirit cries "Abba, Father!" (the old text, already literal); Rom 8:15 says "Abba! Father!"',
            },
          ],
          [
            'matthew-28-19|es|yo estoy con vosotros todos los días',
            {
              refs: [[40, 28, 20]],
              why: 'la promesa es Mt 28:20, el versículo que sigue a la tarjeta (28:19)',
            },
          ],
          [
            'matthew-28-19|en|I am with you always.',
            {
              refs: [[40, 28, 20]],
              why: 'the promise is Matt 28:20, the verse after the card (28:19)',
            },
          ],
          [
            'deuteronomy-31-8|es|yo estoy con vosotros todos los días',
            {
              refs: [[40, 28, 20]],
              why: 'lo dijo Jesús en Mt 28:20; la tarjeta nombra He 13:5',
            },
          ],
          [
            'deuteronomy-31-8|en|I am with you always.',
            {
              refs: [[40, 28, 20]],
              why: 'Jesus said it in Matt 28:20; the card names Heb 13:5',
            },
          ],
          [
            'psalms-103-2|en|Praise the LORD, my soul... who forgives all your sins.',
            {
              refs: [[19, 103, 3]],
              why: 'the second piece is Ps 103:3, the verse after the card (103:2)',
            },
          ],
          [
            // S201 dC5 (Victor, 2026-12-02): by subtraction, like the English.
            'psalms-103-2|es|Bendice, alma mía, a Jehová... quien perdona todas tus iniquidades.',
            {
              refs: [[19, 103, 3]],
              why: 'el segundo trozo es Sal 103:3, el versículo que sigue a la tarjeta (103:2)',
            },
          ],
          [
            'romans-8-38|es|Ni lo presente, ni lo por venir... nos podrá separar del amor de Dios, que es en Cristo Jesús.',
            {
              refs: [[45, 8, 39]],
              why: 'el segundo trozo es Ro 8:39, el versículo que sigue a la tarjeta (8:38)',
            },
          ],
          [
            'romans-8-38|en|Nor things present, nor things to come... will be able to separate us from God’s love which is in Christ Jesus.',
            {
              refs: [[45, 8, 39]],
              why: 'the second piece is Rom 8:39, the verse after the card (8:38)',
            },
          ],
          [
            '1peter-5-6|es|se humilló a sí mismo... por lo cual Dios también le exaltó hasta lo sumo',
            {
              refs: [[50, 2, 9]],
              why: 'el segundo trozo es Fil 2:9, el versículo que sigue al cumplimiento (Fil 2:8)',
            },
          ],
          [
            '1peter-5-6|en|he humbled himself... Therefore God also highly exalted him.',
            {
              refs: [[50, 2, 9]],
              why: 'the second piece is Phil 2:9, the verse after the fulfillment (Phil 2:8)',
            },
          ],
        ]);
      const cited = () =>
        notes().flatMap(note =>
          citationsOf(note.text).map(c => {
            const extra =
              VECINOS.get(`${note.id}|${note.lang}|${c.fragment}`)?.refs ?? [];
            return {
              ...note,
              ...c,
              own: note.refs,
              refs: [...note.refs, ...extra],
            };
          }),
        );

      /**
       * S201, carril dC5 — decisión de Victor (2026-12-02): la base escribe
       * sin tilde el pronombre «Él» cuando abre el verso («El sana», RVR1960
       * Sal 147:3). Es un defecto de la base: la cita lleva la tilde.
       *
       * La tolerancia es SOLO esa, y estrecha: la palabra entera «Él» de la
       * cita vale por «El» de la base; en español; en esa dirección (una
       * cita «El» contra una base «Él» no pasa, ni «él» contra «El»). Ninguna
       * otra tilde, letra o palabra se normaliza: el resto sigue exacto. Las
       * citas que pasan solo por ella están fijadas abajo, una por una.
       *
       * (La lista `PARA_VICTOR` de la 200 quedó vacía y se fue: su único
       * caso, `psalms-103-2` en español, se arregló por resta y está en
       * `VECINOS`.)
       */
      const elSinTilde = (fragment: string) =>
        fragment.replace(/(?<![\p{L}\p{N}])Él(?![\p{L}\p{N}])/gu, 'El');
      const literalEl = (
        lang: 'es' | 'en',
        fragment: string,
        refs: readonly Ref[],
        opens: boolean,
      ) =>
        literal(lang, fragment, refs, opens) ||
        (lang === 'es' && literal(lang, elSinTilde(fragment), refs, opens));

      it('control: lee las notas enteras de las dos lenguas, con la cita cortada por «...» entera', () => {
        const all = cited();
        for (const lang of ['es', 'en'] as const) {
          expect(all.filter(c => c.lang === lang).length).toBeGreaterThan(150);
        }
        const lam = all.find(
          c => c.id === 'lamentations-3-23' && c.lang === 'en',
        );
        expect(lam?.refs[0]).toEqual([25, 3, 23]);
        // A sentence cut would split this quote at «... »; read whole, it is one.
        const note = '"He was here... and he is risen." Then more.';
        expect(sentences(note).length).toBeGreaterThan(2);
        expect(citationsOf(note)).toEqual([
          {fragment: 'He was here... and he is risen.', opens: true},
        ]);
        expect(citationsOf('Jesus said: «he aquí»')).toEqual([
          {fragment: 'he aquí', opens: false},
        ]);
      });

      it('control: la tolerancia de «Él» es solo esa palabra, en español y en una dirección; lo demás sigue exacto', () => {
        const heals: readonly Ref[] = [[19, 147, 3]];
        const forgives: readonly Ref[] = [[19, 103, 3]];
        // The seed's defect, measured: if the seed is fixed, this says so.
        expect(verse('RVR1960', 19, 147, 3)).toMatch(/^El sana /u);
        expect(verse('RVR1960', 19, 103, 3)).toMatch(/^El es quien /u);
        const quote = 'Él sana a los quebrantados de corazón.';
        expect(literal('es', quote, heals, true)).toBe(false);
        expect(literalEl('es', quote, heals, true)).toBe(true);
        // Nothing else is folded: another accent, another word, lower case.
        expect(
          literalEl(
            'es',
            'Él sana a los quebrantados de corazon.',
            heals,
            true,
          ),
        ).toBe(false);
        expect(
          literalEl(
            'es',
            'Él sána a los quebrantados de corazón.',
            heals,
            true,
          ),
        ).toBe(false);
        expect(
          literalEl(
            'es',
            'él es quien perdona todas tus iniquidades',
            forgives,
            false,
          ),
        ).toBe(false);
        // One direction: the seed writes «Él es la Roca» (Dt 32:4) with it.
        const rock: readonly Ref[] = [[5, 32, 4]];
        expect(verse('RVR1960', 5, 32, 4)).toMatch(/^Él es la Roca/u);
        expect(literalEl('es', 'Él es la Roca', rock, true)).toBe(true);
        expect(literalEl('es', 'El es la Roca', rock, true)).toBe(false);
        // Spanish only.
        expect(elSinTilde('Él sana y él venda; Élite')).toBe(
          'El sana y él venda; Élite',
        );
        expect(literalEl('en', quote, heals, true)).toBe(false);
      });

      it('las citas que pasan solo por la tilde de «Él» son estas, y ninguna más', () => {
        const onlyByEl = cited()
          .filter(
            ({lang, fragment, refs, opens}) =>
              literalEl(lang, fragment, refs, opens) &&
              !literal(lang, fragment, refs, opens),
          )
          .map(({id, lang, fragment}) => `${id}|${lang}|${fragment}`);
        expect(onlyByEl).toEqual([
          // Sal 147:3, base «El sana».
          'psalms-147-3|es|Él sana a los quebrantados de corazón.',
        ]);
      });

      /**
       * S201 dC5 (Victor, 2026-12-02): `psalms-103-2` in Spanish, by
       * subtraction — the pronoun the seed writes without its accent («El es
       * quien») leaves the quote; what stays is the literal of Ps 103:2-3.
       */
      it('psalms-103-2 (es): la cita va por resta, sin el pronombre, y es el literal de Sal 103:2-3 sin tolerancia', () => {
        const quotes = cited().filter(
          c => c.id === 'psalms-103-2' && c.lang === 'es',
        );
        expect(quotes).toHaveLength(1);
        const [q] = quotes;
        expect(q.fragment).toMatch(/^Bendice, .*\.\.\. quien perdona /u);
        expect(q.fragment).not.toMatch(/(?<!\p{L})[ÉEé]l(?!\p{L})/u);
        expect(literal(q.lang, q.fragment, q.refs, q.opens)).toBe(true);
      });

      /**
       * S200 dC4 (revC #7, #8, #15, #16): literal is not enough; the cut has
       * to keep what the sentence needs. Each case: the quote, and what it
       * must (or must not) carry.
       */
      it.each([
        // Ef 1:7 abre con un relativo: «En quien», sin antecedente en la nota.
        ['ephesians-1-7', 'es', /^Tenemos redención/u, /^en quien/iu],
        // Jn 16:24: «en mi nombre» va con «nada habéis pedido», no con «pedid».
        ['matthew-7-7', 'es', /^pedid, y recibiréis$/u, /en mi nombre/u],
        ['matthew-7-7', 'en', /^Ask, and you will receive\.$/u, /in my name/u],
        // Sal 143:8: el camino se hace «saber», no «oír».
        [
          'psalms-143-8',
          'es',
          /\.\.\. Hazme saber el camino/u,
          /\.\.\. el camino/u,
        ],
        [
          'psalms-143-8',
          'en',
          /\.\.\. Cause me to know the way/u,
          /\.\.\. the way/u,
        ],
        // Ef 2:18: la cláusula lleva su sujeto, «we both».
        [
          'psalms-100-4',
          'en',
          /^through him we both have our access/u,
          /^through him\.\.\./u,
        ],
      ] as const)(
        '%s (%s): el recorte guarda lo que la oración necesita',
        (id, lang, must, mustNot) => {
          const quotes = cited().filter(c => c.id === id && c.lang === lang);
          expect(quotes.some(c => must.test(c.fragment))).toBe(true);
          expect(quotes.filter(c => mustNot.test(c.fragment))).toEqual([]);
        },
      );

      it('control: cada versículo vecino hace falta (los de la tarjeta no traen la cita) y la trae', () => {
        const all = cited();
        for (const [key, {refs}] of VECINOS) {
          const found = all.find(
            c => `${c.id}|${c.lang}|${c.fragment}` === key,
          );
          expect([key, found !== undefined]).toEqual([key, true]);
          if (found) {
            expect([
              key,
              literal(found.lang, found.fragment, found.own, found.opens),
            ]).toEqual([key, false]);
            expect([
              key,
              literal(
                found.lang,
                found.fragment,
                [...found.own, ...refs],
                found.opens,
              ),
            ]).toEqual([key, true]);
          }
        }
      });

      it('cada cita es el literal de RVR1960 (es) o WEB (en) de un versículo de su tarjeta', () => {
        const notLiteral = cited()
          .filter(
            ({lang, fragment, refs, opens}) =>
              !literalEl(lang, fragment, refs, opens),
          )
          .map(
            ({id, lang, fragment, refs}) =>
              `${id}|${lang}|${fragment}|${refs.map(r => r.join(':')).join('+')}`,
          );
        expect(notLiteral).toEqual([]);
      });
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

    /**
     * S201, carril dC5 — decisión de Victor (2026-12-02): `gods-costly-gift`
     * (en) decía «Calling Jesus the "only born"», dos palabras sueltas del
     * versículo, que se leen raro; la cita lleva su nombre, como WEB Juan
     * 3:16. El español («unigénito») no cambia.
     */
    it('Datos, `gods-costly-gift` (en): «only born» va con su nombre, el literal WEB de Juan 3:16', () => {
      const fact = BIBLE_FACTS.find(f => f.id === 'gods-costly-gift');
      expect(fact?.ref).toBe('John/3/16');
      const v = verse('WEB', 43, 3, 16);
      const quoted = quotedIn(
        translations.en.bibleFacts.items['gods-costly-gift'].detail,
      );
      const born = quoted.filter(f => /only born/u.test(f));
      expect(born).toHaveLength(1);
      // The two words and the noun they qualify, capitalized as in the verse.
      expect(born[0]).toMatch(/^only born \p{Lu}\p{L}+$/u);
      expect(isLiteral(born[0], v)).toBe(true);
      expect(quoted).not.toContain('only born');

      expect(
        quotedIn(translations.es.bibleFacts.items['gods-costly-gift'].detail),
      ).toContain('unigénito');
      expect(verse('RVR1960', 43, 3, 16)).toContain('unigénito');
    });

    /**
     * S200, carril dC2b — `R9-777`: los bloques que el barrido no miraba.
     * Teología, el Hilo profético (y su plan de lectura, que copia sus
     * notas), Orar la Escritura, Luz diaria y Rutas bíblicas; y las citas de
     * Datos y «Sobre este libro» cuya oración no escribe referencia.
     *
     * Cada cita se compara con los versículos de su tarjeta (el ancla, el
     * cumplimiento, el pasaje que la tarjeta muestra) y con los que el texto
     * escribe. Una cita sin referencia en «Sobre este libro» se busca en su
     * libro entero. Lo que viene de otro versículo va en `EXTRA`, con su
     * motivo y un control.
     *
     * Literal aquí, lo del barrido más una regla de la prueba de Niños: el
     * apóstrofo y las comillas curvas de WEB valen rectos. La mayúscula con
     * que el versículo abre una palabra puede ir en minúscula solo en la
     * primera letra de un trozo (la cita sigue la frase de la ficha). Una
     * palabra que el versículo escribe toda en mayúsculas (LORD, JESÚS) no
     * se toca. La minúscula del versículo va en mayúscula solo si la cita
     * abre su oración.
     *
     * S201, carril dC5 — decisión de Victor (2026-12-02): las mayúsculas del
     * verso poético de RVR1960 DENTRO de una cita se copian («Y formases»,
     * «Desde el siglo», «Yo te engendré hoy»): es la regla del literal. La
     * 200 las aceptaba en minúscula (`midLower`) y fijaba cinco citas; hoy
     * ninguna cita pasa por bajar una mayúscula interior.
     */
    describe('R9-777 — Teología, Hilo profético, Orar la Escritura, Luz diaria, Rutas, y las citas sin referencia de Datos y «Sobre este libro»', () => {
      const fold = (text: string) =>
        text.normalize('NFC').replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
      const isLetter = (ch: string | undefined) =>
        ch !== undefined && /\p{L}/u.test(ch);
      /** The verse word starting at `k` is ALL CAPS (LORD, JESÚS). */
      const allCapsWordAt = (text: string, k: number) => {
        let end = k;
        while (end < text.length && isLetter(text[end])) end++;
        const word = text.slice(k, end);
        return word.length > 1 && word === word.toUpperCase();
      };
      /** `piece` is made of whole words of `verseText`, by the rules above. */
      const softPieceIn = (
        piece: string,
        verseText: string,
        opens: boolean,
        midLower = true,
      ) => {
        const q = fold(piece);
        const v = fold(verseText);
        for (let i = 0; i + q.length <= v.length; i++) {
          if (isLetter(q[0]) && isLetter(v[i - 1])) continue;
          if (isLetter(q[q.length - 1]) && isLetter(v[i + q.length])) {
            continue;
          }
          let ok = true;
          for (let j = 0; j < q.length && ok; j++) {
            const a = q[j];
            const b = v[i + j];
            if (a === b) continue;
            const wordStart = !isLetter(v[i + j - 1]);
            // Verse «Y formases», quote «y formases».
            if (
              (j === 0 || midLower) &&
              wordStart &&
              b !== b.toLowerCase() &&
              a === b.toLowerCase() &&
              !allCapsWordAt(v, i + j)
            ) {
              continue;
            }
            // Verse «behold», quote «Behold» at the start of the sentence.
            if (j === 0 && opens && a !== b && a.toLowerCase() === b) {
              continue;
            }
            ok = false;
          }
          if (ok) return true;
        }
        return false;
      };
      const softLiteral = (
        lang: 'es' | 'en',
        fragment: string,
        refs: readonly Ref[],
        opens: boolean,
        midLower = true,
      ) => {
        const cited = refs.map(([b, c, v]) => verse(VERSION[lang], b, c, v));
        return pieces(fragment).every((p, i) =>
          cited.some(t => softPieceIn(p, t, opens && i === 0, midLower)),
        );
      };
      /** The quote's opening mark starts its sentence. */
      const opensAt = (text: string, index: number) => {
        const before = text.slice(0, index);
        return before.trim() === '' || /[.!?]["”»]?\s+$/u.test(before);
      };
      /**
       * Like `quotedIn`, and also '…' in straight single quotes when the
       * opening one does not follow a letter and the closing one is not
       * followed by one (English strings in "…" quote that way; «don't»
       * and «God's» are not quotes).
       */
      const quotedAt = (text: string) =>
        [
          ...text.matchAll(
            /"([^"]+)"|“([^”]+)”|«([^»]+)»|‘([^’]+)’|‹([^›]+)›|(?<![\p{L}\p{N}])'([^']+?)'(?![\p{L}\p{N}])/gu,
          ),
        ].map(m => ({
          fragment: m.slice(1).find(g => g !== undefined) ?? '',
          index: m.index ?? 0,
        }));
      const refKey = (k: string): Ref => {
        const [b, c, v] = k.split('/');
        return [getBookByName(b)?.id ?? 0, Number(c), Number(v)];
      };
      const wholeBook = (lang: 'es' | 'en', bookId: number): Ref[] =>
        (
          seed
            .prepare(
              'SELECT chapter, verse FROM verses WHERE version = ? AND book_id = ?',
            )
            .all(VERSION[lang], bookId) as {chapter: number; verse: number}[]
        ).map(r => [bookId, r.chapter, r.verse] as const);

      /** Verses a text cites that are neither its card's nor written in it. */
      const EXTRA: ReadonlyMap<string, readonly Ref[]> = new Map([
        // «Jesús lo leyó y dijo»: lo que dijo es Lucas 4:21.
        ['prophecies.isa-61-1.note', [[42, 4, 21]]],
        // La frase de la parábola es del dueño en Mateo 20:4 (ancla, 20:2).
        ['a-denarius-a-days-wage.detail', [[40, 20, 4]]],
        // S200 dC4: «¡Hosanna!» / "Hosanna!", sin más, es el clamor de la
        // entrada en Mr 11:9 (y Jn 12:13); la tarjeta (Mt 21:9) dice
        // «¡Hosanna al Hijo de David!». Se volvió al texto viejo, ya literal.
        ['prophecies.ps-118-26.note', [[41, 11, 9]]],
      ]);

      type Src = {
        where: string;
        lang: 'es' | 'en';
        text: string;
        refs: Ref[];
      };
      const sources = (): Src[] => {
        const out: Src[] = [];
        for (const lang of ['es', 'en'] as const) {
          const t = translations[lang];
          for (const e of THEOLOGY_ENTRIES) {
            const item = (
              t.theology.items as Record<
                string,
                {body: string; passage: string}
              >
            )[e.id];
            const book = refKey(e.refs[0])[0];
            out.push({
              where: `theology.${e.id}.body`,
              lang,
              text: item.body,
              refs: [
                ...e.refs.map(refKey),
                ...namedVerses(item.passage, book),
                ...namedVerses(item.body, book),
              ],
            });
          }
          const items = t.prophecies.items as Record<
            string,
            Record<string, string>
          >;
          for (const p of MESSIANIC_PROPHECIES) {
            const book = refKey(p.prophecy)[0];
            for (const [field, text] of Object.entries(items[p.id])) {
              out.push({
                where: `prophecies.${p.id}.${field}`,
                lang,
                text,
                refs: [
                  refKey(p.prophecy),
                  refKey(p.fulfillment),
                  ...namedVerses(text, book),
                ],
              });
            }
          }
          for (const field of [
            'whyBody',
            'finishedBody',
            'sourcesBody',
          ] as const) {
            const text = t.prophecies[field];
            out.push({
              where: `prophecies.${field}`,
              lang,
              text,
              refs: namedVerses(text, 0),
            });
          }
          const passages = t.scripturePrayer.passages as Record<
            string,
            {context: string}
          >;
          for (const sp of SCRIPTURE_PRAYERS) {
            const text = passages[sp.id].context;
            const book = refKey(sp.refs[0])[0];
            out.push({
              where: `scripturePrayer.${sp.id}.context`,
              lang,
              text,
              refs: [...sp.refs.map(refKey), ...namedVerses(text, book)],
            });
          }
          for (const [theme, list] of Object.entries(
            t.dailyLight.applyByTheme as Record<string, readonly string[]>,
          )) {
            list.forEach((text, i) =>
              out.push({
                where: `dailyLight.applyByTheme.${theme}[${i}]`,
                lang,
                text,
                refs: namedVerses(text, 0),
              }),
            );
          }
          const stops = t.journeys.items as Record<
            string,
            Record<string, string>
          >;
          for (const st of JOURNEY_STOPS) {
            for (const [field, text] of Object.entries(stops[st.id] ?? {})) {
              out.push({
                where: `journeys.${st.id}.${field}`,
                lang,
                text,
                refs: [refKey(st.ref), ...namedVerses(text, refKey(st.ref)[0])],
              });
            }
          }
          // Datos y «Sobre este libro»: only the sentences with no reference
          // (the barrido above checks the others).
          for (const fact of BIBLE_FACTS) {
            const item = (
              t.bibleFacts.items as Record<
                string,
                {label: string; detail: string}
              >
            )[fact.id];
            for (const field of ['label', 'detail'] as const) {
              const text = sentences(item[field])
                .filter(s => namedVerses(s, 0).length === 0)
                .join(' ');
              out.push({
                where: `${fact.id}.${field}`,
                lang,
                text,
                refs: [refKey(fact.ref)],
              });
            }
          }
          for (const b of BIBLE_BOOKS) {
            const intro = getBookIntro(b.id, lang);
            for (const field of ['theme', 'context', 'christ'] as const) {
              const text = sentences(intro?.[field] ?? '')
                .filter(s => namedVerses(s, b.id).length === 0)
                .join(' ');
              if (quotedAt(text).length === 0) continue;
              out.push({
                where: `${b.nameEn}.${field}`,
                lang,
                text,
                refs: wholeBook(lang, b.id),
              });
            }
          }
        }
        return out.map(s => ({
          ...s,
          refs: [...s.refs, ...(EXTRA.get(s.where) ?? [])],
        }));
      };
      const quotes = () =>
        sources().flatMap(({where, lang, text, refs}) =>
          quotedAt(text).map(({fragment, index}) => ({
            where,
            lang,
            fragment,
            refs,
            opens: opensAt(text, index),
          })),
        );

      /**
       * Quoted words that are not a citation: a gloss, a name, a label of
       * the screen, a suggested prayer with no reference. Each one with its
       * reason; listed for Victor in the lane's report.
       */
      const NOT_CITED: ReadonlyMap<string, string> = new Map([
        ['theology.trinity.body|es|máscaras', 'comillas de distancia'],
        ['theology.trinity.body|en|masks', 'scare quotes'],
        ['theology.omnipresence.body|es|un poco', 'comillas de distancia'],
        ['theology.omnipresence.body|en|a little', 'scare quotes'],
        ['prophecies.sourcesBody|es|Cumplido en', 'rótulo de la pantalla'],
        ['prophecies.sourcesBody|es|Citado en el NT', 'rótulo de la pantalla'],
        ['prophecies.sourcesBody|en|Fulfilled in', 'label of the screen'],
        ['prophecies.sourcesBody|en|Cited in the NT', 'label of the screen'],
        [
          'dailyLight.applyByTheme.grace[6]|es|se la haya ganado',
          'comillas de distancia',
        ],
        ['dailyLight.applyByTheme.grace[6]|en|earned', 'scare quotes'],
        ['journeys.exodus-jordan.echoNote|es|Josué', 'el nombre'],
        ['journeys.exodus-jordan.echoNote|en|Joshua,', 'the name'],
        [
          'journeys.jesus-jordan.echoNote|en|the LORD saves,',
          'meaning of the name',
        ],
        [
          'journeys.jesus-golgotha.note|en|the Skull,',
          'meaning of «Golgotha»; WEB Mt 27:33 says «The place of a skull» (for Victor)',
        ],
        ['parakletos.label|en|called alongside', 'meaning of the Greek word'],
        ['Jeremiah.theme|en|weeping prophet', 'epithet'],
        [
          'journeys.jesus-jordan.echoNote|es|el Señor salva',
          'significado del nombre',
        ],
        [
          'dan-to-beersheba.detail|es|de un extremo al otro del país',
          'sentido del modismo',
        ],
        [
          'dan-to-beersheba.detail|en|from one end of the land to the other',
          'meaning of the idiom',
        ],
        [
          'seventh-day-blessed.label|es|santo',
          'la palabra estudiada; RVR1960 dice «santificó» (dudoso: para Victor)',
        ],
        ['amen.detail|es|en verdad', 'sentido de la palabra'],
        ['amen.detail|es|que así sea', 'sentido de la palabra'],
        ['amen.detail|en|truly', 'meaning of the word'],
        ['amen.detail|en|so be it,', 'meaning of the word'],
        ['shalom.label|es|ausencia de guerra', 'sentido que se descarta'],
        ['shalom.label|en|no conflict', 'meaning set aside'],
        ['parakletos.label|es|llamado al lado', 'sentido de la palabra griega'],
        ['joshua-jesus-name.detail|es|Josué', 'el nombre'],
        ['joshua-jesus-name.detail|es|Jesús', 'el nombre (RVR1960: «JESÚS»)'],
        [
          'joshua-jesus-name.detail|es|el Señor salva',
          'significado del nombre',
        ],
        ['joshua-jesus-name.detail|en|Joshua', 'the name'],
        ['joshua-jesus-name.detail|en|the Lord saves', 'meaning of the name'],
        ['Job.context|es|justificarse', 'la palabra, no una cita'],
        ['Job.context|en|justifying', 'the word, not a citation'],
        ['Jeremiah.theme|es|profeta llorón', 'epíteto'],
      ]);

      it('control: el barrido nuevo encuentra citas en cada bloque y en los dos idiomas', () => {
        const all = quotes();
        for (const lang of ['es', 'en'] as const) {
          for (const block of [
            'theology.',
            'prophecies.',
            'scripturePrayer.',
            'dailyLight.',
          ]) {
            expect([
              lang,
              block,
              all.some(q => q.lang === lang && q.where.startsWith(block)),
            ]).toEqual([lang, block, true]);
          }
        }
        expect(all.some(q => q.where.startsWith('journeys.'))).toBe(true);
        expect(all.some(q => q.where === 'Obadiah.christ')).toBe(true);
        expect(all.some(q => q.where === 'gods-costly-gift.detail')).toBe(true);
      });

      it('control: las reglas — LORD no es Lord; el apóstrofo curvo, sí; la mayúscula interior del verso poético se copia; la de apertura, solo al abrir', () => {
        const isa = verse('WEB', 23, 40, 3);
        expect(softPieceIn('Prepare the way of the LORD', isa, false)).toBe(
          true,
        );
        expect(softPieceIn('Prepare the way of the Lord', isa, false)).toBe(
          false,
        );
        const ps = verse('RVR1960', 19, 90, 2);
        expect(ps).toContain('montes Y formases');
        // S201 dC5: the interior capital is copied; lowered, it is not literal.
        expect(
          softPieceIn('los montes Y formases la tierra', ps, false, false),
        ).toBe(true);
        expect(
          softPieceIn('los montes y formases la tierra', ps, false, false),
        ).toBe(false);
        expect(isLiteral('los montes y formases la tierra', ps)).toBe(false);
        const mal = verse('WEB', 39, 3, 6);
        expect(mal).toContain('don’t change');
        expect(softPieceIn("I, the LORD, don't change", mal, false)).toBe(true);
        const isa65 = verse('WEB', 23, 65, 17);
        expect(isa65).toContain('behold, I create');
        expect(softPieceIn('Behold, I create', isa65, true)).toBe(true);
        expect(softPieceIn('Behold, I create', isa65, false)).toBe(false);
        expect(softPieceIn('atar', verse('RVR1960', 5, 6, 8), false)).toBe(
          false,
        );
      });

      it('control: cada fuente de EXTRA hace falta (la tarjeta no trae la cita) y la trae', () => {
        const all = quotes();
        for (const [where, extra] of EXTRA) {
          const mine = all.filter(q => q.where === where);
          expect([where, mine.length > 0]).toEqual([where, true]);
          for (const q of mine) {
            const own = q.refs.slice(0, q.refs.length - extra.length);
            expect([
              where,
              q.lang,
              softLiteral(q.lang, q.fragment, own, q.opens),
            ]).toEqual([where, q.lang, false]);
            expect([
              where,
              q.lang,
              softLiteral(q.lang, q.fragment, extra, q.opens),
            ]).toEqual([where, q.lang, true]);
          }
        }
      });

      it('control: cada excepción sigue en su texto y sigue sin ser literal (si se arregla, sale de la lista)', () => {
        const all = quotes();
        for (const key of NOT_CITED.keys()) {
          const found = all.filter(
            q => `${q.where}|${q.lang}|${q.fragment}` === key,
          );
          expect([key, found.length > 0]).toEqual([key, true]);
          for (const q of found) {
            expect([
              key,
              softLiteral(q.lang, q.fragment, q.refs, q.opens),
            ]).toEqual([key, false]);
          }
        }
      });

      it('cada cita es el literal de RVR1960 (es) o WEB (en)', () => {
        const notLiteral = quotes()
          .filter(q => !NOT_CITED.has(`${q.where}|${q.lang}|${q.fragment}`))
          .filter(q => !softLiteral(q.lang, q.fragment, q.refs, q.opens))
          .map(q => `${q.where}|${q.lang}|${q.fragment}`);
        expect(notLiteral).toEqual([]);
      });

      /**
       * S201, carril dC5 — decisión de Victor (2026-12-02): la mayúscula
       * interior del verso poético de RVR1960 se copia. Ninguna cita pasa
       * solo por bajar una mayúscula de adentro (la 200 fijaba aquí cinco:
       * Sal 90:2, Sal 147:5, Dt 32:4, Sal 2:7 y Sal 102:25). Una nueva sale
       * en esta lista.
       */
      it('ninguna cita pasa solo por bajar una mayúscula interior: las del verso poético de RVR se copian', () => {
        const onlyByLowering = quotes()
          .filter(q => !NOT_CITED.has(`${q.where}|${q.lang}|${q.fragment}`))
          .filter(
            q =>
              softLiteral(q.lang, q.fragment, q.refs, q.opens) &&
              !softLiteral(q.lang, q.fragment, q.refs, q.opens, false),
          )
          .map(q => `${q.where}|${q.lang}|${q.fragment}`);
        expect(onlyByLowering).toEqual([]);
      });

      /**
       * The five quotes the 200 had pinned: each one still in its text, now
       * with the capital the verse carries (the word pair is read from the
       * seed, not pasted: the verse must hold it and the quote must too).
       */
      it.each([
        ['theology.eternity.body', [19, 90, 2], /montes Y formases/u],
        ['theology.eternity.body', [19, 90, 2], /mundo, Desde el siglo/u],
        ['theology.omniscience.body', [19, 147, 5], /poder; Y su entend/u],
        ['theology.justice.body', [5, 32, 4], /en él; Es justo y recto/u],
        ['prophecies.ps-2-7.note', [19, 2, 7], /eres tú; Yo te engendré/u],
        ['prophecies.ps-102-25.note', [19, 102, 25], /tierra, Y los cielos/u],
      ] as const)(
        '%s (es): la cita lleva la mayúscula interior de RVR1960 %j',
        (where, [b, c, v], capital) => {
          expect(verse('RVR1960', b, c, v)).toMatch(capital);
          const mine = quotes().filter(
            q => q.where === where && q.lang === 'es',
          );
          expect(mine.filter(q => capital.test(q.fragment))).toHaveLength(1);
          for (const q of mine) {
            expect([
              q.fragment,
              softLiteral(q.lang, q.fragment, q.refs, q.opens, false),
            ]).toEqual([q.fragment, true]);
          }
        },
      );

      /**
       * S201, carril dC5 — decisiones de Victor (2026-12-02) sobre Luz diaria.
       * `courage[4]` (en): lo que se repite va entre comillas y es el literal
       * WEB de Josué 1:9, recortado; el español sigue sin comillas (RVR1960
       * 1:9 no trae esa frase para repetir). `wisdom[4]`: la oración sugerida
       * no es una cita con referencia: va sin comillas, con sus mismas
       * palabras (ya no es una excepción de `NOT_CITED`).
       */
      describe('Luz diaria — Josué 1:9 (en) entre comillas y literal; la oración sugerida de `wisdom[4]`, sin comillas', () => {
        const line = (lang: 'es' | 'en', theme: string, i: number) =>
          (
            translations[lang].dailyLight.applyByTheme as Record<
              string,
              readonly string[]
            >
          )[theme][i];
        const JOSHUA_1_9: readonly Ref[] = [[6, 1, 9]];

        it('courage[4] (en): una sola cita, el literal WEB de Jos 1:9 recortado con «...»; el español, sin comillas', () => {
          const en = line('en', 'courage', 4);
          expect(en).toContain('(Joshua 1:9)');
          const fragments = quotedAt(en).map(q => q.fragment);
          expect(fragments).toHaveLength(1);
          const [fragment] = fragments;
          expect(fragment).toMatch(/^Be strong and courageous\.\.\. .* you$/u);
          expect(pieces(fragment)).toHaveLength(2);
          // Exact: no capital lowered or raised (LORD stays LORD).
          expect(softLiteral('en', fragment, JOSHUA_1_9, false, false)).toBe(
            true,
          );
          const v = verse('WEB', 6, 1, 9);
          const [first, second] = pieces(fragment).map(p => v.indexOf(p));
          expect(first).toBeGreaterThanOrEqual(0);
          expect(second).toBeGreaterThan(first);

          const es = line('es', 'courage', 4);
          // S204 `R9-808`: own words that point to the verse, so «cf.».
          expect(es).toContain('(cf. Josué 1:9)');
          expect(quotedAt(es)).toEqual([]);
        });

        it.each([
          ['es', 'Señor, ¿qué quieres tú?'],
          ['en', 'Lord, what do You want?'],
        ] as const)(
          'wisdom[4] (%s): la oración sugerida va sin comillas y con sus palabras',
          (lang, prayer) => {
            const text = line(lang, 'wisdom', 4);
            expect(quotedAt(text)).toEqual([]);
            expect(text).not.toMatch(/["“”«»]/u);
            // The line ends with the question; no stray «.» after «?».
            expect(text.endsWith(`: ${prayer}`)).toBe(true);
            for (const key of NOT_CITED.keys()) {
              expect(key.startsWith('dailyLight.applyByTheme.wisdom[4]')).toBe(
                false,
              );
            }
          },
        );
      });

      it('el plan de lectura «El hilo profético» copia «rótulo: nota» de cada profecía (lo arreglado allí llega al plan)', () => {
        const chapterOf = (k: string) => k.split('/').slice(0, 2).join('/');
        for (const lang of ['es', 'en'] as const) {
          const items = translations[lang].prophecies.items as Record<
            string,
            {label: string; note: string}
          >;
          const days: string[][] = [];
          let previous = '';
          for (const p of MESSIANIC_PROPHECIES) {
            const pair = `${chapterOf(p.prophecy)}|${chapterOf(p.fulfillment)}`;
            const line = `${items[p.id].label}: ${items[p.id].note}`;
            if (pair === previous) days[days.length - 1].push(line);
            else days.push([line]);
            previous = pair;
          }
          expect(
            translations[lang].readingPlans.propheticThread.context,
          ).toEqual(days.map(d => d.join(' · ')));
        }
      });

      /**
       * S200, carril dC3 — la cola de `R9-777`: los seis planes de lectura
       * temáticos (`readingPlans.<plan>.name` y `.context`; «El hilo
       * profético» queda fuera: lo ata la prueba de arriba) y el quiz
       * (`quiz.bank`: la cita de «¿Quién lo dijo?», el versículo de
       * «Completa» con su respuesta puesta, y la respuesta correcta de
       * «Referencia → contenido»).
       *
       * Cada línea de un plan se compara con los versículos que lee su día;
       * los «Por la fe…» de los héroes son de Hebreos 11 y 12:1 (`PLAN_EXTRA`,
       * con control). Más estricta que la de arriba: todas las piezas de una
       * cita salen de UN versículo y en su orden (una elipsis no cose dos
       * versículos), y ninguna mayúscula interior se baja. La mayúscula de
       * apertura vale también tras el rótulo de la línea («Paciencia: «Tened
       * paciencia…»»).
       *
       * El quiz ya era literal en la base: su mitad es una guarda.
       */
      describe('R9-777 (cola) — planes de lectura temáticos y quiz: toda cita es el literal de RVR1960 (es) o WEB (en)', () => {
        const PLANS = [
          'iam',
          'parables',
          'miracles',
          'namesOfGod',
          'fruitOfSpirit',
          'heroesOfFaith',
        ] as const;
        /** Verses of Hebrews the heroes plan quotes, outside its day's reading. */
        const PLAN_EXTRA: ReadonlyMap<string, readonly Ref[]> = new Map([
          ['readingPlans.heroesOfFaith.context[0]', [[58, 11, 4]]],
          ['readingPlans.heroesOfFaith.context[1]', [[58, 11, 7]]],
          ['readingPlans.heroesOfFaith.context[2]', [[58, 11, 8]]],
          ['readingPlans.heroesOfFaith.context[3]', [[58, 11, 17]]],
          ['readingPlans.heroesOfFaith.context[4]', [[58, 11, 29]]],
          ['readingPlans.heroesOfFaith.context[5]', [[58, 11, 30]]],
          ['readingPlans.heroesOfFaith.context[6]', [[58, 12, 1]]],
        ]);
        const dayRefs = (
          lang: 'es' | 'en',
          readings: readonly {book: string; chapter: number; verses?: string}[],
        ): Ref[] =>
          readings.flatMap(r => {
            const book = getBookByName(r.book)?.id ?? 0;
            const [from, to] = r.verses
              ? r.verses.split('-').map(Number)
              : [1, Number.MAX_SAFE_INTEGER];
            return wholeBook(lang, book).filter(
              ([, c, v]) => c === r.chapter && v >= from && v <= (to ?? from),
            );
          });
        /** «Rótulo: » that heads a plan line. */
        const LABEL = /^[^«»"“”:]+:\s+$/u;
        const opensLine = (text: string, index: number) =>
          opensAt(text, index) || LABEL.test(text.slice(0, index));

        type Q = {
          where: string;
          lang: 'es' | 'en';
          fragment: string;
          refs: readonly Ref[];
          opens: boolean;
        };
        const planQuotes = (): Q[] =>
          (['es', 'en'] as const).flatMap(lang =>
            PLANS.flatMap(key => {
              const plan = READING_PLANS.find(p => p.i18nKey === key);
              const entry = translations[lang].readingPlans[key] as {
                name: string;
                context: readonly string[];
              };
              const days = plan?.days ?? [];
              const lines: [string, string, readonly Ref[]][] = [
                [
                  `readingPlans.${key}.name`,
                  entry.name,
                  days.flatMap(d => dayRefs(lang, d.readings)),
                ],
                ...entry.context.map((text, i): [string, string, Ref[]] => {
                  const where = `readingPlans.${key}.context[${i}]`;
                  return [
                    where,
                    text,
                    [
                      ...dayRefs(lang, days[i]?.readings ?? []),
                      ...(PLAN_EXTRA.get(where) ?? []),
                    ],
                  ];
                }),
              ];
              return lines.flatMap(([where, text, refs]) =>
                quotedAt(text).map(({fragment, index}) => ({
                  where,
                  lang,
                  fragment,
                  refs,
                  opens: opensLine(text, index),
                })),
              );
            }),
          );
        const quizQuotes = (): Q[] =>
          (['es', 'en'] as const).flatMap(lang =>
            QUIZ_BANK.flatMap(q => {
              const e = (
                translations[lang].quiz.bank as Record<
                  string,
                  {question: string; options: readonly string[]}
                >
              )[q.id];
              const refs = [refKey(q.refKey)];
              const answer = e.options[q.correctIndex];
              if (q.type === 'ref-to-content') {
                return [
                  {
                    where: `quiz.${q.id}.answer`,
                    lang,
                    fragment: answer,
                    refs,
                    opens: true,
                  },
                ];
              }
              if (q.type === 'event-order') return [];
              return quotedAt(e.question).map(({fragment, index}) => ({
                where: `quiz.${q.id}.question`,
                lang,
                fragment: fragment.replace('___', answer),
                refs,
                opens: opensAt(e.question, index),
              }));
            }),
          );
        const all = () => [...planQuotes(), ...quizQuotes()];

        /** Every piece in ONE verse, in order; no interior capital lowered. */
        const oneVerseLiteral = (
          lang: 'es' | 'en',
          fragment: string,
          refs: readonly Ref[],
          opens: boolean,
        ) =>
          refs.some(([b, c, v]) => {
            const t = verse(VERSION[lang], b, c, v);
            const low = fold(t).toLowerCase();
            let at = -1;
            return pieces(fragment).every((p, i) => {
              const first =
                opens && i === 0 && fragment.trimStart().startsWith(p);
              if (!softPieceIn(p, t, first, false)) return false;
              const k = low.indexOf(fold(p).toLowerCase(), at + 1);
              if (k <= at) return false;
              at = k;
              return true;
            });
          });

        /**
         * The title of the parable or of the sign each day reads: the plan's
         * own heading, not a citation.
         *
         * S201, carril dC5 — decisión de Victor (2026-12-02): los 40 títulos
         * van SIN comillas (entre comillas va solo el literal; pegado a una
         * cita real, «Camina sobre el mar.» «Yo soy, no temáis.», el título no
         * se distinguía), y también «I Am» en el nombre inglés del plan. Las
         * citas reales vecinas quedan. Ya no hay excepciones: cada cosa entre
         * comillas de los seis planes es un literal.
         */
        const TITLES = [
          ['parables', 0, 'El hijo pródigo.', 'The prodigal son.'],
          ['parables', 1, 'El buen samaritano.', 'The good Samaritan.'],
          ['parables', 2, 'El sembrador.', 'The sower.'],
          ['parables', 3, 'El trigo y la cizaña.', 'The wheat and the tares.'],
          [
            'parables',
            4,
            'La oveja y la moneda perdidas.',
            'The lost sheep and coin.',
          ],
          [
            'parables',
            5,
            'El siervo que no perdonó.',
            'The unforgiving servant.',
          ],
          ['parables', 6, 'Las diez vírgenes.', 'The ten virgins.'],
          ['parables', 7, 'Los talentos.', 'The talents.'],
          [
            'parables',
            8,
            'El fariseo y el publicano.',
            'The Pharisee and the tax collector.',
          ],
          ['parables', 9, 'La gran cena.', 'The great banquet.'],
          ['miracles', 0, 'Agua en vino.', 'Water into wine.'],
          ['miracles', 1, 'Calma la tempestad.', 'Calming the storm.'],
          [
            'miracles',
            2,
            'Alimenta a los cinco mil.',
            'Feeding the five thousand.',
          ],
          ['miracles', 3, 'Camina sobre el mar.', 'Walking on the water.'],
          ['miracles', 4, 'La hija de Jairo.', 'Jairus’ daughter.'],
          [
            'miracles',
            5,
            'Sana al ciego de nacimiento.',
            'Healing the man born blind.',
          ],
          [
            'miracles',
            6,
            'El hijo de la viuda de Naín.',
            'The widow’s son at Nain.',
          ],
          ['miracles', 7, 'Sana al paralítico.', 'Healing the paralytic.'],
          ['miracles', 8, 'Los diez leprosos.', 'The ten lepers.'],
          ['miracles', 9, 'Resucita a Lázaro.', 'Raising Lazarus.'],
        ] as const;
        /** Every line of the six plans: the name and each day's context. */
        const planLines = () =>
          (['es', 'en'] as const).flatMap(lang =>
            PLANS.flatMap(key => {
              const entry = translations[lang].readingPlans[key] as {
                name: string;
                context: readonly string[];
              };
              return [
                {where: `readingPlans.${key}.name`, lang, text: entry.name},
                ...entry.context.map((text, i) => ({
                  where: `readingPlans.${key}.context[${i}]`,
                  lang,
                  text,
                })),
              ];
            }),
          );

        it('los 40 títulos de parábolas y milagros abren su línea SIN comillas; las citas reales vecinas quedan', () => {
          expect(TITLES.length * 2).toBe(40);
          const lines = planLines();
          for (const [plan, i, es, en] of TITLES) {
            for (const [lang, title] of [
              ['es', es],
              ['en', en],
            ] as const) {
              const where = `readingPlans.${plan}.context[${i}]`;
              const line = lines.find(
                l => l.where === where && l.lang === lang,
              );
              // The title, with its words, heads the line; no mark before it.
              expect([where, lang, line?.text.startsWith(`${title} `)]).toEqual(
                [where, lang, true],
              );
              const quoted = quotedAt(line?.text ?? '').map(q => q.fragment);
              expect([where, lang, quoted.includes(title)]).toEqual([
                where,
                lang,
                false,
              ]);
            }
          }
          // The two lines that carry a real quote after the title keep it.
          const kept = planQuotes()
            .filter(q => q.where.startsWith('readingPlans.miracles.'))
            .map(q => `${q.where}|${q.lang}`);
          expect(kept).toEqual([
            'readingPlans.miracles.context[3]|es',
            'readingPlans.miracles.context[9]|es',
            'readingPlans.miracles.context[3]|en',
            'readingPlans.miracles.context[9]|en',
          ]);
        });

        it('el nombre inglés del plan lleva «I Am» sin comillas (no es el literal WEB «I am»); el español cita «Yo soy», literal', () => {
          const en = translations.en.readingPlans.iam.name;
          expect(en).toContain('I Am');
          expect(quotedAt(en)).toEqual([]);
          expect(en).not.toMatch(/["“”«»]/u);
          expect(
            quotedAt(translations.es.readingPlans.iam.name).map(
              q => q.fragment,
            ),
          ).toEqual(['Yo soy']);
        });

        /**
         * S201, carril dC5 — decisión de Victor (2026-12-02): He 12:2 repetía
         * su rótulo («Puestos los ojos en Jesús: «Puestos los ojos en Jesús,
         * …»»). La cita es lo que el versículo dice a continuación.
         */
        it.each([
          ['es', 'RVR1960'],
          ['en', 'WEB'],
        ] as const)(
          'heroesOfFaith.context[7] (%s): la cita de He 12:2 no repite el rótulo de la línea (%s)',
          (lang, version) => {
            const where = 'readingPlans.heroesOfFaith.context[7]';
            const text =
              translations[lang].readingPlans.heroesOfFaith.context[7];
            const mine = planQuotes().filter(
              q => q.where === where && q.lang === lang,
            );
            expect(mine).toHaveLength(1);
            const [q] = mine;
            const label = text.slice(0, text.indexOf(':')).toLowerCase();
            const quote = q.fragment.replace(/[.,;:]+$/u, '');
            // The verse opens with the words of the label, and goes on with
            // the quote: nothing of the label is said twice.
            const v = verse(version, 58, 12, 2);
            expect(v.toLowerCase().startsWith(`${label}, `)).toBe(true);
            expect(v.slice(label.length + 2).startsWith(`${quote},`)).toBe(
              true,
            );
            expect(q.fragment.toLowerCase()).not.toContain(label);
            expect(
              oneVerseLiteral(lang, q.fragment, [[58, 12, 2]], false),
            ).toBe(true);
          },
        );

        /**
         * S201, carril dC5 — decisión de Victor (2026-12-02): el recorte se
         * escribe «...» pegado a la palabra y con un espacio después, como en
         * «Cristo en este pasaje» y el Hilo profético («Bendice, alma mía, a
         * Jehová... quien perdona»). La 200 (C3) escribía « … », con espacios
         * y con la coma de antes.
         */
        it('los recortes de los planes se escriben «...», pegados a la palabra: ni «…» ni espacio o puntuación antes', () => {
          const GOOD = /(?<=[\p{L}\p{N}])\.\.\. (?=\S)/gu;
          const lines = planLines();
          for (const {where, lang, text} of lines) {
            expect([where, lang, text.includes('…')]).toEqual([
              where,
              lang,
              false,
            ]);
            expect([where, lang, (text.match(GOOD) ?? []).length]).toEqual([
              where,
              lang,
              (text.match(/\.{3,}/gu) ?? []).length,
            ]);
          }
          // Not vacuous: the cut quotes are there, in both languages.
          const cut = planQuotes()
            .filter(q => q.fragment.includes('...'))
            .map(q => `${q.where}|${q.lang}`);
          expect(cut).toEqual([
            'readingPlans.fruitOfSpirit.context[4]|es',
            'readingPlans.heroesOfFaith.context[1]|es',
            'readingPlans.heroesOfFaith.context[2]|es',
            'readingPlans.heroesOfFaith.context[3]|es',
            'readingPlans.fruitOfSpirit.context[3]|en',
            'readingPlans.heroesOfFaith.context[1]|en',
            'readingPlans.heroesOfFaith.context[2]|en',
            'readingPlans.heroesOfFaith.context[3]|en',
          ]);
        });

        it('control: cuenta las citas de cada plan y del quiz, en los dos idiomas; «El hilo profético» no entra', () => {
          const quotes = all();
          const count = (lang: string, prefix: string) =>
            quotes.filter(q => q.lang === lang && q.where.startsWith(prefix))
              .length;
          // Nombres de Dios: los que la versión no trae van sin comillas
          // (es: nisi, salom, Elyón; en: Elyon); en: «Kindness», también.
          // S201 dC5: los títulos de parábolas y milagros ya no van entre
          // comillas (parábolas: 0; milagros: las 2 citas reales), ni «I Am»
          // en el nombre inglés (es: «Yo soy» + 7; en: 7).
          for (const [lang, iam, names, fruit] of [
            ['es', 8, 4, 9],
            ['en', 7, 6, 8],
          ] as const) {
            expect([
              lang,
              count(lang, 'readingPlans.iam.'),
              count(lang, 'readingPlans.parables.'),
              count(lang, 'readingPlans.miracles.'),
              count(lang, 'readingPlans.namesOfGod.'),
              count(lang, 'readingPlans.fruitOfSpirit.'),
              count(lang, 'readingPlans.heroesOfFaith.'),
              count(lang, 'quiz.'),
            ]).toEqual([lang, iam, 0, 2, names, fruit, 8, 18]);
          }
          expect(quotes.some(q => q.where.includes('propheticThread'))).toBe(
            false,
          );
        });

        it('control: la regla — un versículo y en orden, sin bajar mayúsculas interiores; la apertura, al abrir o tras el rótulo', () => {
          const noah = verse('RVR1960', 58, 11, 7);
          const abel = verse('RVR1960', 58, 11, 4);
          expect(noah).toContain('preparó el arca');
          expect(abel).toContain('Por la fe Abel');
          const both: Ref[] = [
            [58, 11, 4],
            [58, 11, 7],
          ];
          expect(
            oneVerseLiteral(
              'es',
              'Por la fe Noé... preparó el arca',
              both,
              true,
            ),
          ).toBe(true);
          expect(
            oneVerseLiteral(
              'es',
              'Por la fe Abel... preparó el arca',
              both,
              true,
            ),
          ).toBe(false);
          expect(
            oneVerseLiteral(
              'es',
              'preparó el arca... Por la fe Noé',
              both,
              false,
            ),
          ).toBe(false);
          const provide: Ref[] = [[1, 22, 14]];
          expect(verse('WEB', 1, 22, 14)).toContain('The LORD Will Provide');
          expect(
            oneVerseLiteral('en', 'The LORD will provide', provide, true),
          ).toBe(false);
          expect(
            oneVerseLiteral('en', 'The LORD Will Provide', provide, true),
          ).toBe(true);
          const opens = (text: string) => opensLine(text, text.indexOf('«'));
          expect(opens('Paciencia: «Tened paciencia»')).toBe(true);
          expect(opens('«Tened paciencia»')).toBe(true);
          expect(opens('Paciencia: hay que «Tened paciencia»')).toBe(false);
          expect(opens('Hay que «Tened paciencia»')).toBe(false);
          expect(verse('RVR1960', 59, 5, 7)).toContain('tened paciencia');
          expect(
            oneVerseLiteral('es', 'Tened paciencia', [[59, 5, 7]], false),
          ).toBe(false);
        });

        it('control: cada versículo de PLAN_EXTRA hace falta (el día no trae la cita) y la trae', () => {
          const quotes = planQuotes();
          for (const [where, extra] of PLAN_EXTRA) {
            const mine = quotes.filter(q => q.where === where);
            expect([where, mine.length]).toEqual([where, 2]);
            for (const q of mine) {
              const own = q.refs.slice(0, q.refs.length - extra.length);
              expect([
                where,
                q.lang,
                oneVerseLiteral(q.lang, q.fragment, own, q.opens),
              ]).toEqual([where, q.lang, false]);
              expect([
                where,
                q.lang,
                oneVerseLiteral(q.lang, q.fragment, extra, q.opens),
              ]).toEqual([where, q.lang, true]);
            }
          }
        });

        it('cada cita de los seis planes y del quiz es el literal de RVR1960 (es) o WEB (en), sin excepciones', () => {
          const notLiteral = all()
            .filter(q => !oneVerseLiteral(q.lang, q.fragment, q.refs, q.opens))
            .map(q => `${q.where}|${q.lang}|${q.fragment}`);
          expect(notLiteral).toEqual([]);
        });
      });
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

/**
 * S200 (revisor revC #1, orquestador) — Fil 4:13 lo escribió Pablo: la nota
 * de `psalms-28-7` lo presentaba como dicho por Cristo («que dijo» / "who
 * said"). Arreglo por resta (con los dos puntos que la resta exige); la cita
 * sigue siendo el literal.
 */
describe('psalms-28-7 — Fil 4:13 no se atribuye a Cristo', () => {
  it.each(['es', 'en'] as const)('%s', lang => {
    const note = (
      translations[lang].christConnections.notes as Record<string, string>
    )['psalms-28-7'];
    expect(note).not.toMatch(/que dijo|who said/);
    expect(note).toMatch(lang === 'es' ? /todo lo puedo/ : /I can do all/);
  });
});

/**
 * S201, carril dC6 — `R9-789`: los versículos fijos de la interfaz (carga,
 * pie de Inicio, cierre de «Tu camino», pie de Ajustes, gracias de la
 * donación, recordatorios) se presentan como cita con su referencia, así que
 * llevan el literal de RVR1960 (es) o WEB (en). Sal 119:105 decía «y
 * lumbrera» (RVR: «Y lumbrera») y, en inglés, el KJV. Aquí la comparación es
 * ESTRICTA: subcadena exacta, sin bajar mayúsculas interiores. Las únicas
 * tolerancias: el salto de línea de una cita partida en dos renglones cuenta
 * como espacio, y la primera letra puede ir en mayúscula (abre la frase). El
 * versículo sale de la referencia que la pantalla pinta, no de la prueba.
 */
describe('R9-789 — versículos fijos de la interfaz: el literal de RVR1960 (es) o WEB (en), con su referencia', () => {
  const VERSION = {es: 'RVR1960', en: 'WEB'} as const;
  type Entry = {where: string; lang: 'es' | 'en'; quote: string; ref: string};

  /** "Salmos 119:105" / "Psalm 119:105" → [19, 119, 105]. */
  const parseRef = (ref: string): readonly [number, number, number] => {
    const m = ref.trim().match(/^(.+?)\s+(\d+):(\d+)$/u);
    if (!m) throw new Error(`referencia ilegible: ${ref}`);
    const book = getBookByName(m[1]) ?? getBookByName(`${m[1]}s`);
    if (!book) throw new Error(`libro desconocido: ${m[1]}`);
    return [book.id, Number(m[2]), Number(m[3])];
  };
  /** «"cita"\n- Referencia» (carga, pie de Ajustes). */
  const splitFooter = (where: string, lang: 'es' | 'en', text: string) => {
    const m = text.match(/^"([^"]+)"\n- (.+)$/u);
    if (!m) throw new Error(`${where} (${lang}) sin la forma "cita"\\n- ref`);
    return {where, lang, quote: m[1].replace(/\n/g, ' '), ref: m[2]};
  };
  /** «cita (Referencia).» (recordatorios); las líneas sin referencia no. */
  const REMINDER_CITE = /^(.+) \(([^()]+ \d+:\d+)\)\.$/u;
  /**
   * S202 dC7 (A12 de revC5): una frase propia de recordatorio no trae ningún
   * rastro de referencia ni de cita: ni dígitos, ni paréntesis, ni comillas
   * (« » “ ” " ‘ ’ ' ‹ ›; el apóstrofo entre letras, «God’s» o «God's», no
   * es comilla).
   */
  const isOwnPhrase = (body: string) =>
    !/[\d()«»“”"‘’'‹›]/u.test(body.replace(/(?<=\p{L})[’'](?=\p{L})/gu, ''));
  const REMINDERS = [
    ['DEVOTION_REMINDER_COPY', DEVOTION_REMINDER_COPY],
    ['PRAYER_REMINDER_COPY', PRAYER_REMINDER_COPY],
  ] as const;
  const reminderEntries = (
    file: string,
    lang: 'es' | 'en',
    lines: readonly {body: string}[],
  ): Entry[] =>
    lines.flatMap((line, i) => {
      const m = line.body.match(REMINDER_CITE);
      return m ? [{where: `${file}[${i}]`, lang, quote: m[1], ref: m[2]}] : [];
    });

  const entries = (): Entry[] =>
    (['es', 'en'] as const).flatMap(lang => {
      const t = translations[lang];
      const footerQuote = t.home.footerQuote.match(/^"([^"]+)"$/u);
      return [
        splitFooter('app.loadingVerse', lang, t.app.loadingVerse),
        {
          where: 'home.footerQuote',
          lang,
          quote: footerQuote ? footerQuote[1] : t.home.footerQuote,
          ref: t.home.footerReference.replace(/^—\s*/u, ''),
        },
        {
          where: 'journey.closingVerse',
          lang,
          quote: t.journey.closingVerse,
          ref: t.journey.closingReference,
        },
        splitFooter('settings.footerVerse', lang, t.settings.footerVerse),
        {
          where: 'donation.thankYouVerse',
          lang,
          quote: t.donation.thankYouVerse,
          ref: t.donation.thankYouVerseRef,
        },
        ...reminderEntries(
          'DEVOTION_REMINDER_COPY',
          lang,
          DEVOTION_REMINDER_COPY[lang],
        ),
        ...reminderEntries(
          'PRAYER_REMINDER_COPY',
          lang,
          PRAYER_REMINDER_COPY[lang],
        ),
      ];
    });

  const strictLiteral = (quote: string, verseText: string) => {
    if (verseText.includes(quote)) return true;
    // Only the first letter may be raised: the line opens with the quote.
    const at = verseText.indexOf(quote.slice(1));
    return (
      at > 0 &&
      verseText[at - 1] !== quote[0] &&
      verseText[at - 1].toUpperCase() === quote[0] &&
      !/\p{L}/u.test(verseText[at - 2] ?? '')
    );
  };
  const literal = (e: Entry) => {
    const [b, c, v] = parseRef(e.ref);
    return strictLiteral(e.quote, verse(VERSION[e.lang], b, c, v));
  };

  it('control: encuentra las once citas de cada idioma, todas con un versículo de la base', () => {
    const all = entries();
    for (const lang of ['es', 'en'] as const) {
      expect(all.filter(e => e.lang === lang)).toHaveLength(11);
    }
    for (const e of all) {
      const [b, c, v] = parseRef(e.ref);
      expect(verse(VERSION[e.lang], b, c, v).length).toBeGreaterThan(0);
    }
  });

  it('control: la regla es estricta — «y lumbrera» y el KJV no pasan; la mayúscula de apertura, sí', () => {
    const es = verse('RVR1960', 19, 119, 105);
    expect(es).toContain('palabra, Y lumbrera');
    expect(
      strictLiteral('Lámpara es a mis pies tu palabra, Y lumbrera', es),
    ).toBe(true);
    expect(
      strictLiteral('Lámpara es a mis pies tu palabra, y lumbrera', es),
    ).toBe(false);
    const en = verse('WEB', 19, 119, 105);
    expect(strictLiteral('Thy word is a lamp unto my feet', en)).toBe(false);
    const pe = verse('RVR1960', 60, 5, 7);
    expect(pe.startsWith('echando')).toBe(true);
    expect(strictLiteral('Echando toda vuestra ansiedad', pe)).toBe(true);
    expect(strictLiteral('echando Toda vuestra ansiedad', pe)).toBe(false);
  });

  /** Sin excepciones: He 4:16 (recordatorio de oración) entró en la ronda 2. */
  it('cada versículo fijo de la interfaz es el literal de su referencia', () => {
    const notLiteral = entries()
      .filter(e => !literal(e))
      .map(e => `${e.where}|${e.lang}|${e.quote}`);
    expect(notLiteral).toEqual([]);
  });

  /**
   * S202, carril dC7 (A12 de revC5): ninguna línea de recordatorio se escapa
   * en silencio. Cada una es una cita con la forma «cita (Libro c:v).» (y
   * entra en la prueba de arriba) o una frase propia sin rastro de
   * referencia; una línea escrita de otra forma cae aquí.
   */
  it('cada línea de recordatorio es «cita (Libro c:v).» o una frase propia: ninguna queda fuera de la guarda', () => {
    const other = REMINDERS.flatMap(([file, copy]) =>
      (['es', 'en'] as const).flatMap(lang =>
        copy[lang].flatMap(({body}, i) =>
          REMINDER_CITE.test(body) || isOwnPhrase(body)
            ? []
            : [`${file}[${i}]|${lang}|${body}`],
        ),
      ),
    );
    expect(other).toEqual([]);
  });

  it('control: tres citas y tres frases propias por archivo e idioma; una referencia escrita de otra forma no es ninguna de las dos', () => {
    for (const [file, copy] of REMINDERS) {
      for (const lang of ['es', 'en'] as const) {
        const bodies = copy[lang].map(line => line.body);
        expect([
          file,
          lang,
          bodies.filter(b => REMINDER_CITE.test(b)).length,
          bodies.filter(isOwnPhrase).length,
          bodies.length,
        ]).toEqual([file, lang, 3, 3, 6]);
      }
    }
    for (const body of [
      'Venid a mí todos los que estáis trabajados — Mateo 11:28',
      'Venid a mí todos los que estáis trabajados (Mateo 11:28)',
      '«Venid a mí todos los que estáis trabajados», dice el Señor.',
      'Venid a mí todos los que estáis trabajados (Mateo 11).',
      "'Come to me, all you who are tired', says the Lord.",
      '‹Ask and you will receive› — Jesus.',
    ]) {
      expect([body, REMINDER_CITE.test(body) || isOwnPhrase(body)]).toEqual([
        body,
        false,
      ]);
    }
    expect(
      isOwnPhrase('God’s word is near you. Spend a moment with Him.'),
    ).toBe(true);
    expect(isOwnPhrase("God's word is near you.")).toBe(true);
  });

  /**
   * S202, carril dC7 — decisión de Victor (2026-12-02): la regla extendida
   * queda. En las claves de abajo, cada «(Libro c:v)» pegado a un texto hace
   * de ese texto una cita: el literal de RVR1960 (es) o WEB (en). El texto
   * pegado es lo que está entre comillas justo antes de la referencia o, sin
   * comillas, la frase que la precede. Un recorte se marca con «...» o «…»:
   * cada trozo, estricto como arriba y en el orden del versículo. Entran las
   * referencias con «c:v» entre paréntesis, «(… c:v …)», y tras una raya,
   * «— Libro c:v» (libro de una palabra, con o sin número delante); una de
   * esas que no se deja leer hace caer la prueba. Una referencia escrita de
   * otra forma (en letras, sin «c:v») no se ve. La única salida es la FORMA «(cf. Libro c:v)»: marca una frase
   * propia que remite al versículo, no una cita (Victor: «Toda la Escritura
   * habla de Él» es frase propia); su referencia se lee igual y tiene que
   * existir en la base. Sin el «cf.», la frase cae como cita no literal. Lo
   * entrecomillado es cita siempre: con «cf.» también se mide (revC, S202).
   */
  describe('S202 — las referencias pegadas a un texto en el Hilo profético y en «Cristo en este pasaje»', () => {
    const KEYS = (
      lang: 'es' | 'en',
    ): readonly (readonly [string, string])[] => {
      const t = translations[lang];
      return [
        ['prophecies.finishedBody', t.prophecies.finishedBody],
        ['christConnections.cardSubtitle', t.christConnections.cardSubtitle],
        ['prophecies.intro', t.prophecies.intro],
        ['prophecies.guide.intro', t.prophecies.guide.intro],
      ];
    };
    const CF = /^cf\. (.+)$/u;
    const OPENER: Readonly<Record<string, string>> = {
      '»': '«',
      '”': '“',
      '"': '"',
    };
    /** Each «(… c:v …)» or «— Libro c:v» of a text, with its pegged text. */
    const pegged = (text: string) =>
      [
        ...text.matchAll(
          / \(([^()]*\d+:\d+[^()]*)\)| [—–] ?((?:[1-3] )?\p{L}+\.? \d+:\d+)/gu,
        ),
      ].map(m => {
        const ref = m[1] ?? m[2];
        const before = text.slice(0, m.index);
        const close = before[before.length - 1];
        if (OPENER[close]) {
          const open = before.lastIndexOf(OPENER[close], before.length - 2);
          return {ref, quote: before.slice(open + 1, -1), quoted: true};
        }
        // A sentence ends at . ! ? before a space; «...» does not end one.
        const ends = [...before.matchAll(/(?<!\.)[.!?]["”»]?\s+/gu)];
        const last = ends[ends.length - 1];
        const from = last ? (last.index ?? 0) + last[0].length : 0;
        return {ref, quote: before.slice(from), quoted: false};
      });
    /** Every piece of the cut quote, strict and in the verse's order. */
    const literalByPieces = (quote: string, verseText: string) => {
      let from = 0;
      return quote
        .split(/\.\.\.|…/u)
        .map(p => p.trim().replace(/[.,;:]+$/u, ''))
        .filter(Boolean)
        .every(p => {
          if (!strictLiteral(p, verseText)) return false;
          const at = verseText.includes(p, from)
            ? verseText.indexOf(p, from)
            : verseText.indexOf(p.slice(1), from);
          if (at < from) return false;
          from = at + 1;
          return true;
        });
    };
    const notLiteral = (lang: 'es' | 'en', text: string) =>
      pegged(text).filter(({ref, quote, quoted}) => {
        const cf = ref.match(CF);
        const [b, c, v] = parseRef(cf ? cf[1] : ref);
        const verseText = verse(VERSION[lang], b, c, v);
        // «cf.» exime solo la frase propia: lo entrecomillado es cita siempre.
        return (quoted || !cf) && !literalByPieces(quote, verseText);
      });

    it('control: encuentra Juan 5:39 pegado a su texto en `finishedBody`, en los dos idiomas', () => {
      for (const lang of ['es', 'en'] as const) {
        const found = pegged(translations[lang].prophecies.finishedBody);
        expect(found.map(p => parseRef(p.ref))).toEqual([[43, 5, 39]]);
        expect(found[0].quote.length).toBeGreaterThan(20);
      }
    });

    it('control: las tres frases propias llevan «cf.» ante Lucas 24:27, y sin el «cf.» caen', () => {
      for (const lang of ['es', 'en'] as const) {
        const cfKeys = KEYS(lang).filter(([, text]) =>
          pegged(text).some(p => CF.test(p.ref)),
        );
        expect(cfKeys.map(([where]) => where)).toEqual([
          'christConnections.cardSubtitle',
          'prophecies.intro',
          'prophecies.guide.intro',
        ]);
        for (const [where, text] of cfKeys) {
          const refs = pegged(text).map(p => p.ref.match(CF)?.[1] ?? '');
          expect([where, refs.map(parseRef)]).toEqual([where, [[42, 24, 27]]]);
          expect([where, notLiteral(lang, text)]).toEqual([where, []]);
          expect([
            where,
            notLiteral(lang, text.replace('(cf. ', '(')).length,
          ]).toEqual([where, 1]);
        }
      }
    });

    it('control: el texto viejo en inglés y una palabra cambiada no pasan; el recorte de RVR1960, sí', () => {
      const en = translations.en.prophecies.finishedBody;
      expect(notLiteral('en', en)).toEqual([]);
      expect(
        notLiteral(
          'en',
          'In Him. Search the Scriptures… they are the ones that testify of Me (John 5:39).',
        ),
      ).toHaveLength(1);
      expect(
        notLiteral('en', en.replace('You search', 'You study')),
      ).toHaveLength(1);
      const es = translations.es.prophecies.finishedBody;
      expect(es).toMatch(/…/u);
      expect(notLiteral('es', es)).toEqual([]);
      expect(
        notLiteral('es', es.replace('dan testimonio', 'dan fe')),
      ).toHaveLength(1);
    });

    it('cada referencia pegada a un texto en esas claves: el texto es el literal', () => {
      const bad = (['es', 'en'] as const).flatMap(lang =>
        KEYS(lang).flatMap(([where, text]) =>
          notLiteral(lang, text).map(p => `${where}|${lang}|${p.quote}`),
        ),
      );
      expect(bad).toEqual([]);
    });

    /**
     * S204, carril dC — `R9-808` (Victor, 2026-12-02: «cf.» en las 7): la
     * misma regla sobre TODO `dailyLight.applyByTheme` (126 aplicaciones por
     * idioma, el único texto de «Para aplicar» en Luz diaria). Trece en voz
     * propia remitían a un versículo con «(Libro c:v)» sin ser su literal: 7
     * en español y 6 en inglés (`courage[4]` en inglés ya era el literal WEB
     * entre comillas). Ahora llevan «(cf. Libro c:v)», la misma forma de
     * arriba; la frase no cambió. Una aplicación nueva con la referencia
     * pegada, sin «cf.» y sin ser el literal, cae aquí.
     */
    describe('R9-808 — Luz diaria, «Para aplicar»: la frase propia remite con «(cf. Libro c:v)»; la cita, el literal', () => {
      const APPLY = (
        lang: 'es' | 'en',
      ): readonly (readonly [string, string])[] =>
        Object.entries(
          translations[lang].dailyLight.applyByTheme as Record<
            string,
            readonly string[]
          >,
        ).flatMap(([theme, list]) =>
          list.map((text, i) => [`${theme}[${i}]`, text] as const),
        );
      /** Every pegged reference of `applyByTheme`, in the file's order. */
      const PEGGED_APPLY = {
        es: [
          ['love[8]', 'cf. 1 Juan 3:18'],
          ['peace[2]', 'Salmos 4:8'],
          ['strength[4]', 'cf. 2 Corintios 12:9'],
          ['wisdom[0]', 'cf. Santiago 1:5'],
          ['courage[4]', 'cf. Josué 1:9'],
          ['comfort[5]', 'cf. Salmos 56:8'],
          ['guidance[2]', 'cf. Salmos 119:105'],
          ['guidance[4]', 'cf. Proverbios 16:9'],
        ],
        en: [
          ['love[8]', 'cf. 1 John 3:18'],
          ['peace[2]', 'Psalm 4:8'],
          ['strength[4]', 'cf. 2 Corinthians 12:9'],
          ['wisdom[0]', 'cf. James 1:5'],
          ['courage[4]', 'Joshua 1:9'],
          ['comfort[5]', 'cf. Psalm 56:8'],
          ['guidance[2]', 'cf. Psalm 119:105'],
          ['guidance[4]', 'cf. Proverbs 16:9'],
        ],
      } as const;

      it('control: ocho referencias pegadas por idioma — 7 (es) y 6 (en) con «cf.» y sin comillas, las otras entre comillas; ninguna escrita de otra forma', () => {
        for (const lang of ['es', 'en'] as const) {
          const found = APPLY(lang).flatMap(([where, text]) =>
            pegged(text).map(p => [where, p.ref, p.quoted] as const),
          );
          expect(found.map(([where, ref]) => [where, ref])).toEqual(
            PEGGED_APPLY[lang],
          );
          for (const [where, ref, quoted] of found) {
            // «cf.» marks the own phrase; a quotation carries no «cf.».
            expect([where, quoted]).toEqual([where, !CF.test(ref)]);
            const [b, c, v] = parseRef(ref.match(CF)?.[1] ?? ref);
            expect(verse(VERSION[lang], b, c, v).length).toBeGreaterThan(0);
          }
          expect(found.filter(([, ref]) => CF.test(ref))).toHaveLength(
            lang === 'es' ? 7 : 6,
          );
          // A reference written another way would leave a digit behind.
          expect(
            APPLY(lang).filter(
              ([, text]) => /\d/u.test(text) && pegged(text).length === 0,
            ),
          ).toEqual([]);
        }
      });

      it('control: sin el «cf.» cada una de las trece cae; lo entrecomillado se mide aunque lleve «cf.»', () => {
        for (const lang of ['es', 'en'] as const) {
          const cfLines = APPLY(lang).filter(([, text]) =>
            text.includes('(cf. '),
          );
          expect(cfLines).toHaveLength(lang === 'es' ? 7 : 6);
          for (const [where, text] of cfLines) {
            expect([where, notLiteral(lang, text)]).toEqual([where, []]);
            expect([
              where,
              notLiteral(lang, text.replace('(cf. ', '(')).length,
            ]).toEqual([where, 1]);
          }
        }
        const joshua = translations.en.dailyLight.applyByTheme.courage[4];
        expect(notLiteral('en', joshua)).toEqual([]);
        const withCf = joshua.replace('(Joshua', '(cf. Joshua');
        expect(withCf).toContain('" (cf. Joshua 1:9)');
        expect(notLiteral('en', withCf)).toEqual([]);
        expect(
          notLiteral('en', withCf.replace('courageous', 'brave')),
        ).toHaveLength(1);
      });

      it('cada referencia pegada a una aplicación: el texto es el literal, o la frase propia lleva «cf.»', () => {
        const bad = (['es', 'en'] as const).flatMap(lang =>
          APPLY(lang).flatMap(([where, text]) =>
            notLiteral(lang, text).map(
              p => `${where}|${lang}|(${p.ref})|${p.quote}`,
            ),
          ),
        );
        expect(bad).toEqual([]);
      });
    });
  });
});
