/**
 * R9-451 — the in-app preview of the «Verse of the Day» widget must look like
 * the real home-screen widget: that one (plugins/widget-files/
 * VerseWidgetProvider.kt) follows the PHONE's language on purpose — "es" →
 * RVR1960, anything else → WEB. The preview showed RVR1960 in Spanish to
 * everyone.
 *
 * The real WidgetTaskHandler over a `node:sqlite` copy of the seed (RVR1960 +
 * WEB rows for today's verse and John 3:16); only the phone locale
 * (expo-localization) is faked.
 */
import path from 'path';

const {DatabaseSync} = require('node:sqlite');
const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
);
const row = (b: number, c: number, v: number, version: string) =>
  seed
    .prepare(
      'SELECT book_name AS book, chapter, verse, text FROM verses WHERE book_id = ? AND chapter = ? AND verse = ? AND version = ?',
    )
    .get(b, c, v, version) as
    {book: string; chapter: number; verse: number; text: string} | undefined;

let mockLanguageCode = 'es';
jest.mock('expo-localization', () => ({
  getLocales: () => [{languageCode: mockLanguageCode}],
}));
let mockDbDown = false;
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => {},
    getVerse: async (b: number, c: number, v: number, version: string) =>
      mockDbDown ? null : (row(b, c, v, version) ?? null),
  },
}));

import {widgetTaskHandler} from '../src/widgets/WidgetTaskHandler';
import {getDailyVerseRef} from '../src/constants/daily-verses';

beforeEach(() => {
  mockDbDown = false;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('R9-451 — widget preview follows the phone language, like the native widget', () => {
  it('phone in English: WEB text, English reference, «WEB»', async () => {
    mockLanguageCode = 'en';
    const ref = getDailyVerseRef();
    const web = row(ref.book, ref.chapter, ref.verse, 'WEB')!;
    const data = await widgetTaskHandler.getVerseOfTheDay();
    expect(data.translation).toBe('WEB');
    expect(data.verse).toBe(web.text);
    expect(data.reference).toBe(`${web.book} ${ref.chapter}:${ref.verse}`);
  });

  it('control: phone in Spanish: RVR1960 text, Spanish reference', async () => {
    mockLanguageCode = 'es';
    const ref = getDailyVerseRef();
    const rvr = row(ref.book, ref.chapter, ref.verse, 'RVR1960')!;
    const data = await widgetTaskHandler.getVerseOfTheDay();
    expect(data.translation).toBe('RVR1960');
    expect(data.verse).toBe(rvr.text);
    expect(data.reference).toBe(`${rvr.book} ${ref.chapter}:${ref.verse}`);
  });

  it('the fallback (database not ready) is in the phone language too, and whole', async () => {
    mockDbDown = true;
    mockLanguageCode = 'en';
    const en = await widgetTaskHandler.getVerseOfTheDay();
    expect(en).toMatchObject({
      reference: 'John 3:16',
      translation: 'WEB',
      verse: row(43, 3, 16, 'WEB')!.text,
    });
    mockLanguageCode = 'es';
    const es = await widgetTaskHandler.getVerseOfTheDay();
    expect(es).toMatchObject({
      reference: 'Juan 3:16',
      translation: 'RVR1960',
      verse: row(43, 3, 16, 'RVR1960')!.text,
    });
  });
});
