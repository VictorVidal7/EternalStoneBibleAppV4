/**
 * S202, carril dW — `R9-800`: el versículo de respaldo del widget
 * (`FALLBACK_VERSE` de `src/widgets/WidgetTaskHandler.ts`, Juan 3:16 entero)
 * es el LITERAL de RVR1960 (es) o WEB (en), como los versículos fijos de
 * `R9-789`. Como `citasLiteralesS193.test.ts`, ninguna prueba trae pegado un
 * versículo: lo lee de la base real (`assets/bible-seed.db`, con
 * `node:sqlite`) por la referencia que el widget pinta. Aquí la comparación
 * es la igualdad con el versículo ENTERO (el comentario de la constante dice
 * «whole»): más estricta que la subcadena de `R9-789`.
 *
 * El productor es el real: `widgetTaskHandler.getVerseOfTheDay()` con la base
 * de la app caída (`getVerse` → null), que es cuando devuelve el respaldo.
 * Solo el idioma del teléfono (expo-localization) y esa caída son falsos.
 */
import {DatabaseSync} from 'node:sqlite';
import * as path from 'path';

import {getBookByName} from '../src/constants/bible';

let mockLanguageCode = 'es';
jest.mock('expo-localization', () => ({
  getLocales: () => [{languageCode: mockLanguageCode}],
}));
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => {},
    getVerse: async () => null,
  },
}));

import {widgetTaskHandler} from '../src/widgets/WidgetTaskHandler';

const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => seed.close());

type SeedVersion = 'RVR1960' | 'WEB';
const VERSION: Record<'es' | 'en', SeedVersion> = {es: 'RVR1960', en: 'WEB'};

/** The verse row the app ships, read from the real seed database. */
function seedVerse(
  version: SeedVersion,
  bookId: number,
  chapter: number,
  verseNumber: number,
): {bookName: string; text: string} {
  const row = seed
    .prepare(
      'SELECT book_name AS bookName, text FROM verses WHERE version = ? AND book_id = ? AND chapter = ? AND verse = ?',
    )
    .get(version, bookId, chapter, verseNumber) as
    {bookName: string; text: string} | undefined;
  if (!row) {
    throw new Error(
      `no verse ${version} ${bookId}:${chapter}:${verseNumber} in the seed`,
    );
  }
  return row;
}

/** "Juan 3:16" / "John 3:16" → [43, 3, 16] (the rule of `R9-789`). */
function parseRef(ref: string): readonly [number, number, number] {
  const m = ref.trim().match(/^(.+?)\s+(\d+):(\d+)$/u);
  if (!m) throw new Error(`referencia ilegible: ${ref}`);
  const book = getBookByName(m[1]) ?? getBookByName(`${m[1]}s`);
  if (!book) throw new Error(`libro desconocido: ${m[1]}`);
  return [book.id, Number(m[2]), Number(m[3])];
}

async function fallbackFor(lang: 'es' | 'en') {
  mockLanguageCode = lang;
  return widgetTaskHandler.getVerseOfTheDay();
}

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('R9-800 — el versículo de respaldo del widget es el literal de RVR1960 (es) o WEB (en)', () => {
  it.each(['es', 'en'] as const)(
    '%s: el texto es el versículo entero de su referencia, en su versión',
    async lang => {
      const data = await fallbackFor(lang);
      expect(data.translation).toBe(VERSION[lang]);
      const [b, c, v] = parseRef(data.reference);
      expect(data.verse).toBe(seedVerse(VERSION[lang], b, c, v).text);
    },
  );

  it.each(['es', 'en'] as const)(
    '%s: referencia, libro, capítulo y versículo salen de la base y concuerdan',
    async lang => {
      const data = await fallbackFor(lang);
      const [b, c, v] = parseRef(data.reference);
      const row = seedVerse(VERSION[lang], b, c, v);
      expect(data.chapter).toBe(c);
      expect(data.verseNumber).toBe(v);
      expect(data.book).toBe(row.bookName);
      expect(data.reference).toBe(
        `${row.bookName} ${data.chapter}:${data.verseNumber}`,
      );
    },
  );

  it('control: el respaldo de cada idioma sale de su propia versión (no la misma cadena)', async () => {
    const es = await fallbackFor('es');
    const en = await fallbackFor('en');
    expect(es.translation).toBe('RVR1960');
    expect(en.translation).toBe('WEB');
    expect(es.verse).not.toBe(en.verse);
    expect(es.reference).not.toBe(en.reference);
  });
});
