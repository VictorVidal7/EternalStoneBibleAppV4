/**
 * R9-503 — «La Trinidad» anchors 2 Corinthians 13:14, and «Abrir en el lector»
 * pushed `?verse=14` whatever the version. The published RV1909 pack ends
 * 2 Corinthians 13 at 13 (its 13:12 joins the holy kiss and the greeting of
 * the saints; the blessing is its 13:13): with RV1909 the reader opened the
 * chapter at the top with nothing highlighted. Now the jump asks the selected
 * version for its own number. Measured on the published pack (sha256 of
 * `web/packs/versions.json`): S207 `dC-medir.out.txt`.
 *
 * The real Teología screen. The reader opens the SELECTED version, so the
 * verse number it receives is checked against that version's text: RVR1960
 * and WEB from the real seed database (node:sqlite); RV1909 SIMULATED (the
 * pack is not in the repo) as the RVR1960 text renumbered the way the pack
 * numbers 2 Corinthians 13.
 */
import {render, fireEvent, screen} from '@testing-library/react-native';

import {getBookByName} from '../src/constants/bible';
import {
  THEOLOGY_ENTRIES,
  theologyRefForVersion,
} from '../src/features/study/theology';

const path = require('path');
const {DatabaseSync} = require('node:sqlite');
const seed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => seed.close());

function seedVerse(
  bookId: number,
  chapter: number,
  verse: number,
  version: string,
): string | null {
  const row = seed
    .prepare(
      'SELECT text FROM verses WHERE book_id = ? AND chapter = ? AND verse = ? AND version = ?',
    )
    .get(bookId, chapter, verse, version) as {text: string} | undefined;
  return row ? row.text : null;
}

/** 2 Corinthians 13 as the RV1909 pack numbers it (13 verses). */
function rv1909TwoCor13(verse: number): string | null {
  const rvr = (v: number) => seedVerse(47, 13, v, 'RVR1960');
  if (verse <= 11) return rvr(verse);
  if (verse === 12) return `${rvr(12)} ${rvr(13)}`;
  if (verse === 13) return rvr(14);
  return null;
}

/** The text the reader shows at `?verse=` for the selected version. */
function readerVerse(versionId: string, verse: number): string | null {
  if (versionId === 'RV1909') return rv1909TwoCor13(verse);
  return seedVerse(47, 13, verse, versionId);
}

const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
const mockColors = new Proxy({}, {get: () => '#000000'});
const mockTheme = {
  colors: mockColors,
  gradient: {headerColors: ['#000000', '#111111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockTranslations = require('../src/i18n/translations').translations;
const mockLang = {language: 'es', t: mockTranslations.es};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {selectedVersion: {id: 'RVR1960', language: 'es'}};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));

const TheologyScreen = require('../app/features/theology/index').default;

/** Opens «La Trinidad» and taps «Abrir en el lector»; returns the pushed URL. */
function openTrinityInReader(lang: 'es' | 'en', versionId: string): string {
  mockLang.language = lang;
  mockLang.t = mockTranslations[lang];
  mockVersion.selectedVersion = {
    id: versionId,
    language:
      versionId === 'KJV' || versionId === 'BSB' || versionId === 'WEB'
        ? 'en'
        : 'es',
  };
  mockRouter.push.mockClear();
  const t = mockTranslations[lang].theology;
  render(<TheologyScreen />);
  fireEvent.press(screen.getByLabelText(t.items.trinity.title));
  fireEvent.press(screen.getByLabelText(t.openInReader));
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  return mockRouter.push.mock.calls[0][0] as string;
}

const BLESSING = /La gracia del Señor Jesucristo/;

describe('R9-503 — «La Trinidad» opens the blessing in the version read', () => {
  it.each(['es', 'en'] as const)(
    'RV1909 (%s): the reader gets 2 Co 13:13, the Trinitarian blessing',
    lang => {
      const url = openTrinityInReader(lang, 'RV1909');
      const book = getBookByName('2 Corinthians')!;
      const display = lang === 'es' ? book.name : book.nameEn;
      expect(url).toBe(`/verse/${display}/13?verse=13`);
      const verse = Number(url.split('verse=')[1]);
      expect(readerVerse('RV1909', verse)).toMatch(BLESSING);
    },
  );

  it.each([
    ['es', 'RVR1960'],
    ['en', 'WEB'],
    ['en', 'KJV'],
    ['en', 'BSB'],
    ['es', 'SSE1569'],
  ] as const)(
    'the other versions keep 2 Co 13:14 (%s, %s)',
    (lang, versionId) => {
      const url = openTrinityInReader(lang, versionId);
      expect(url).toMatch(/\/13\?verse=14$/);
    },
  );

  it.each([
    ['es', 'RV1909', '2 Corintios 13:13'],
    ['en', 'RV1909', '2 Corinthians 13:13'],
    ['es', 'RVR1960', '2 Corintios 13:14'],
    ['en', 'KJV', '2 Corinthians 13:14'],
    ['es', 'SSE1569', '2 Corintios 13:14'],
    ['en', 'WEB', '2 Corinthians 13:14'],
  ] as const)(
    'the chip names the verse the reader opens (%s, %s): %s',
    (lang, versionId, chip) => {
      openTrinityInReader(lang, versionId);
      expect(screen.getByText(chip)).toBeTruthy();
    },
  );

  it('RV1909: every other chip stays as written', () => {
    openTrinityInReader('es', 'RV1909');
    const items = mockTranslations.es.theology.items;
    for (const entry of THEOLOGY_ENTRIES) {
      if (entry.draft || entry.id === 'trinity' || !items[entry.id]) continue;
      fireEvent.press(screen.getByLabelText(items[entry.id].title));
      expect(
        screen.getAllByText(items[entry.id].passage).length,
      ).toBeGreaterThan(0);
    }
    expect(screen.queryByText('2 Corintios 13:14')).toBeNull();
  });

  it('control: in RVR1960 and WEB 13:14 is the blessing', () => {
    expect(readerVerse('RVR1960', 14)).toMatch(BLESSING);
    expect(readerVerse('WEB', 14)).toMatch(/The grace of the Lord Jesus/);
  });

  it('only that anchor changes, and only in RV1909', () => {
    for (const versionId of ['RVR1960', 'KJV', 'BSB', 'WEB', 'SSE1569']) {
      for (const entry of THEOLOGY_ENTRIES) {
        for (const ref of entry.refs) {
          expect(theologyRefForVersion(ref, versionId)).toBe(ref);
        }
      }
    }
    const changed = THEOLOGY_ENTRIES.flatMap(e => e.refs).filter(
      ref => theologyRefForVersion(ref, 'RV1909') !== ref,
    );
    expect(changed).toEqual(['2 Corinthians/13/14']);
    expect(theologyRefForVersion('2 Corinthians/13/14', 'RV1909')).toBe(
      '2 Corinthians/13/13',
    );
  });
});
