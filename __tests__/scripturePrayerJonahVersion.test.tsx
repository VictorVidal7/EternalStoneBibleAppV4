/**
 * R9-503 — «Orar la Escritura», «La oración de Jonás» walks Jonah 2:1-9. The
 * published RV1909 pack numbers Jonah its own way (its 1 ends at 16, its 2:1 is
 * the fish, the prayer is its 2:2-10): with RV1909 the walk started with the
 * fish and never reached «La salvación pertenece á Jehová». Now each step asks
 * the selected version for its own number. Measured on the published pack
 * (sha256 of `web/packs/versions.json`): S207 `dC-medir.out.txt`.
 *
 * The real walk screen. `getVerse` answers RVR1960 and WEB from the real seed
 * database (node:sqlite); RV1909 is SIMULATED (the pack is not in the repo) as
 * the RVR1960 text renumbered the way the pack numbers Jonah, its 2:10 joining
 * 2:9 and 2:10 as the pack does. KJV, BSB and SSE1569 (packs, same numbering as
 * RVR1960) answer RVR1960's text: only the numbers asked are checked for them.
 */
import {
  render,
  fireEvent,
  waitFor,
  cleanup,
  screen,
} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const path = require('path');
const {DatabaseSync} = require('node:sqlite');
const mockSeed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);
afterAll(() => mockSeed.close());

function mockSeedVerse(
  version: string,
  bookId: number,
  chapter: number,
  verse: number,
): string | null {
  const row = mockSeed
    .prepare(
      'SELECT text FROM verses WHERE version=? AND book_id=? AND chapter=? AND verse=?',
    )
    .get(version, bookId, chapter, verse) as {text: string} | undefined;
  return row ? row.text : null;
}

/** Jonah as the RV1909 pack numbers it (1:1-16; 2:1 the fish; 2:2-10 the prayer). */
function mockRv1909(bookId: number, chapter: number, verse: number) {
  const rvr = (c: number, v: number) => mockSeedVerse('RVR1960', bookId, c, v);
  if (bookId !== 32) return rvr(chapter, verse);
  if (chapter === 1) return verse <= 16 ? rvr(1, verse) : null;
  if (chapter === 2) {
    if (verse === 1) return rvr(1, 17);
    if (verse >= 2 && verse <= 9) return rvr(2, verse - 1);
    if (verse === 10) return `${rvr(2, 9)} ${rvr(2, 10)}`;
    return null;
  }
  return rvr(chapter, verse);
}

const mockAsked: string[] = [];
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(
      async (
        bookId: number,
        chapter: number,
        verse: number,
        version: string,
      ) => {
        mockAsked.push(`${version} ${bookId}:${chapter}:${verse}`);
        const text =
          version === 'RV1909'
            ? mockRv1909(bookId, chapter, verse)
            : mockSeedVerse(
                version === 'WEB' ? 'WEB' : 'RVR1960',
                bookId,
                chapter,
                verse,
              );
        return text === null ? null : {text};
      },
    ),
  },
}));

const mockRouter = {
  back: jest.fn(),
  push: jest.fn(),
  replace: jest.fn(),
  canGoBack: () => true,
};
const mockParams: {passageId?: string} = {passageId: 'jonah-prayer'};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React = require('react');
    React.useEffect(() => cb(), []);
  },
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View: RNView} = require('react-native');
  return {LinearGradient: RNView};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#000000'});
const mockTheme = {
  colors: mockColors,
  gradient: {headerColors: ['#000', '#000', '#000']},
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
jest.mock('@hooks/useBackHandlerStep', () => ({
  useBackHandlerStep: () => undefined,
}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));

import ScripturePrayerWalkScreen from '../app/features/prayer/scripture/[passageId]';

const KEY = '@prayer_requests_v1';

beforeEach(async () => {
  await AsyncStorage.clear();
  mockAsked.length = 0;
  mockToast.success.mockClear();
});
afterEach(() => cleanup());

/** Walks the 9 steps; returns [reference, text] for each, writing on step 1. */
async function walk(
  lang: 'es' | 'en',
  versionId: string,
  versionLang: 'es' | 'en',
) {
  mockLang.language = lang;
  mockLang.t = mockTranslations[lang];
  mockVersion.selectedVersion = {id: versionId, language: versionLang};
  const ts = mockTranslations[lang].scripturePrayer;
  const book = versionLang === 'es' ? 'Jonás' : 'Jonah';
  render(<ScripturePrayerWalkScreen />);
  fireEvent.press(screen.getByText(ts.begin));
  const seen: Array<[string, string]> = [];
  let prev = '';
  for (let i = 0; i < 9; i++) {
    let refNow = '';
    await waitFor(() => {
      const node = screen.getByText(new RegExp(`^${book} 2:\\d+$`));
      refNow = String(node.props.children);
      expect(refNow).not.toBe(prev);
    });
    prev = refNow;
    const texts = screen
      .getAllByText(/.+/)
      .map(n => n.props.children)
      .filter((c: unknown) => typeof c === 'string') as string[];
    seen.push([refNow, texts[texts.indexOf(refNow) + 1]]);
    if (i === 0) {
      fireEvent.changeText(
        screen.getByPlaceholderText(ts.yourPrayerPlaceholder),
        'Señor, escúchame [S207]',
      );
    }
    fireEvent.press(screen.queryByText(ts.next) ?? screen.getByText(ts.finish));
  }
  fireEvent.press(await screen.findByText(ts.saveJournalButton));
  await waitFor(() => expect(mockToast.success).toHaveBeenCalled());
  const raw = await AsyncStorage.getItem(KEY);
  const saved: Array<{detail: string}> = raw ? JSON.parse(raw) : [];
  return {seen, saved};
}

const rvr = (c: number, v: number) => mockSeedVerse('RVR1960', 32, c, v)!;
const FISH = rvr(1, 17);

describe('R9-503 — Jonah’s prayer in the version read', () => {
  it.each(['es', 'en'] as const)(
    'RV1909 (interface %s): from «Entonces oró Jonás» to «La salvación», no fish',
    async lang => {
      const {seen, saved} = await walk(lang, 'RV1909', 'es');
      expect(seen.map(s => s[0])).toEqual(
        Array.from({length: 9}, (_, k) => `Jonás 2:${k + 2}`),
      );
      expect(seen[0][1]).toBe(rvr(2, 1));
      expect(seen[8][1]).toContain('La salvación es de Jehová');
      expect(seen.some(s => s[1] === FISH)).toBe(false);
      expect(saved[0].detail).toBe('Jonás 2:2: Señor, escúchame [S207]');
      expect(mockAsked.filter(a => !a.startsWith('RV1909 32:2:'))).toEqual([]);
    },
  );

  it.each([
    ['es', 'RVR1960', 'es'],
    ['en', 'WEB', 'en'],
    ['en', 'KJV', 'en'],
    ['en', 'BSB', 'en'],
    ['es', 'SSE1569', 'es'],
  ] as const)(
    'control (%s, %s): Jonah 2:1-9, as before',
    async (lang, versionId, versionLang) => {
      const {seen} = await walk(lang, versionId, versionLang);
      const book = versionLang === 'es' ? 'Jonás' : 'Jonah';
      expect(seen.map(s => s[0])).toEqual(
        Array.from({length: 9}, (_, k) => `${book} 2:${k + 1}`),
      );
      expect(new Set(mockAsked)).toEqual(
        new Set(
          Array.from({length: 9}, (_, k) => `${versionId} 32:2:${k + 1}`),
        ),
      );
    },
  );
});
