/**
 * R9-533 — opening a saved comparison of ANOTHER passage must show that
 * passage, not the verse with the same number in the open chapter.
 *
 * `handleLoadComparison` restored the saved versions and verse but not the
 * saved book/chapter (they were route props), so «Rom 8:28» opened from the
 * Home card (John 3:16) showed John 3:28 under the saved name.
 *
 * The real screen and the real comparison service run over a `node:sqlite`
 * in-memory copy of the seed (RVR1960 + WEB) for John and Romans.
 */
import path from 'path';
import {render, fireEvent, screen, act} from '@testing-library/react-native';

const {DatabaseSync} = require('node:sqlite');
const SEED = path.join(__dirname, '..', 'assets', 'bible-seed.db');

const mem = new DatabaseSync(':memory:');
mem.exec(
  'CREATE TABLE verses (id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER, book_name TEXT, chapter INTEGER, verse INTEGER, text TEXT, version TEXT, UNIQUE(book_id, chapter, verse, version))',
);
mem.exec(`ATTACH DATABASE '${SEED.split(path.sep).join('/')}' AS s`);
mem.exec(
  'INSERT INTO verses (book_id, book_name, chapter, verse, text, version) SELECT book_id, book_name, chapter, verse, text, version FROM s.verses WHERE book_id IN (43, 45)',
);
mem.exec('DETACH DATABASE s');

const asArray = (p: unknown) =>
  p === undefined ? [] : Array.isArray(p) ? p : [p];
const mockAdapter = {
  getFirstAsync: async (sql: string, p?: unknown) =>
    mem.prepare(sql).get(...asArray(p)) ?? null,
  getAllAsync: async (sql: string, p?: unknown) =>
    mem.prepare(sql).all(...asArray(p)),
  runAsync: async (sql: string, p?: unknown) =>
    mem.prepare(sql).run(...asArray(p)),
  execAsync: async (sql: string) => mem.exec(sql),
};
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => {},
    getDatabase: async () => mockAdapter,
    getChapterVerseCount: async (
      bookId: number,
      chapter: number,
      version: string,
    ) =>
      Number(
        (
          (await mockAdapter.getFirstAsync(
            'SELECT COUNT(*) AS count FROM verses WHERE book_id = ? AND chapter = ? AND LOWER(version) = LOWER(?)',
            [bookId, chapter, version],
          )) as {count: number}
        ).count,
      ),
  },
}));
jest.mock('expo-sqlite', () => ({openDatabaseAsync: jest.fn()}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
const mockRouter = {back: jest.fn(), push: jest.fn(), replace: jest.fn()};
jest.mock('expo-router', () => ({
  // R9-715 — ThemedStatusBar's focus hook; the bar is not under test here.
  useFocusEffect: () => undefined,
  useRouter: () => mockRouter,
}));
const mockColors = new Proxy({}, {get: () => '#336699'});
const mockTheme = {colors: mockColors};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  warning: jest.fn(),
};
jest.mock('../src/context/ToastContext', () => ({useToast: () => mockToast}));
const mockAudio = {setSuppressed: jest.fn()};
jest.mock('../src/features/audio', () => ({useAudioPlayer: () => mockAudio}));
jest.mock('../src/components/comparison/CompareImageModal', () => ({
  CompareImageModal: () => null,
}));
jest.mock('../src/components/comparison/SaveComparisonDialog', () => ({
  SaveComparisonDialog: () => null,
}));
jest.mock('../src/components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
jest.mock('../src/components/ui/ConfirmDialog', () => ({
  ConfirmDialog: () => null,
}));

import {VersionComparisonScreen} from '../src/screens/VersionComparisonScreen';
import {versionComparisonService} from '../src/lib/comparison/VersionComparison';

const T = mockLang.t;
const allText = () => {
  const out: string[] = [];
  const walk = (n: unknown) => {
    if (n == null) return;
    if (typeof n === 'string') out.push(n);
    else if (Array.isArray(n)) n.forEach(walk);
    else if ((n as {children?: unknown}).children)
      walk((n as {children?: unknown}).children);
  };
  walk(screen.toJSON());
  return out.join('');
};
const waitUntil = async (pred: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 25));
    });
    if (pred()) return true;
  }
  return false;
};
const openSaved = async (name: string) => {
  fireEvent.press(screen.getByLabelText(T.versionComparison.savedComparisons));
  await waitUntil(() => !!screen.queryByText(name));
  fireEvent.press(screen.getByText(name));
};

const JN_3_16 = 'de tal manera amó Dios';
const ROM_8_1 = 'Ahora, pues, ninguna condenación';
const ROM_8_28 = 'Y sabemos que a los que aman a Dios';
const JN_3_28 = 'Vosotros mismos me sois testigos';
const JN_3_36 = 'El que cree en el Hijo tiene vida eterna';
const JN_6_71 = 'Hablaba de Judas Iscariote';

describe('R9-533 — saved comparison of another passage', () => {
  beforeAll(async () => {
    await versionComparisonService.saveComparison(
      'u1',
      'Rom 8:28',
      'Romanos',
      8,
      '28',
      ['rvr1960', 'web'],
    );
    await versionComparisonService.saveComparison(
      'u1',
      'Jn 6:71',
      'Juan',
      6,
      '71',
      ['rvr1960', 'web'],
    );
  });
  let errSpy: jest.SpyInstance;
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errSpy.mockRestore());

  it('opened from John 3 (the Home card default) shows Romans 8:28, not John 3:28', async () => {
    render(
      <VersionComparisonScreen
        book="Juan"
        chapter={3}
        initialVerse={16}
        userId="u1"
      />,
    );
    expect(await waitUntil(() => allText().includes(JN_3_16))).toBe(true);
    await openSaved('Rom 8:28');
    await waitUntil(
      () => allText().includes(ROM_8_28) || allText().includes(JN_3_28),
    );
    const txt = allText();
    // Before the fix: John 3:28 under the saved «Rom 8:28».
    expect(txt.includes(JN_3_28)).toBe(false);
    expect(txt.includes(ROM_8_28)).toBe(true);
    // The header reference follows the saved passage too.
    expect(txt).toMatch(/Romanos\s*8:/);
    expect(txt).not.toMatch(/Juan\s*3:/);
  });

  it('a saved verse past the open chapter’s end is not clipped to its last verse', async () => {
    // John 3 has 36 verses: before the fix the saved John 6:71 was clamped
    // to John 3:36.
    render(
      <VersionComparisonScreen
        book="Juan"
        chapter={3}
        initialVerse={16}
        userId="u1"
      />,
    );
    expect(await waitUntil(() => allText().includes(JN_3_16))).toBe(true);
    await openSaved('Jn 6:71');
    await waitUntil(
      () => allText().includes(JN_6_71) || allText().includes(JN_3_36),
    );
    await waitUntil(() => false, 200);
    const txt = allText();
    expect(txt.includes(JN_3_36)).toBe(false);
    expect(txt.includes(JN_6_71)).toBe(true);
    expect(txt).toMatch(/Juan\s*6:/);
  });

  it('control: opened from Romans 8 it shows Romans 8:28', async () => {
    render(
      <VersionComparisonScreen
        book="Romanos"
        chapter={8}
        initialVerse={1}
        userId="u1"
      />,
    );
    expect(await waitUntil(() => allText().includes(ROM_8_1))).toBe(true);
    await openSaved('Rom 8:28');
    expect(await waitUntil(() => allText().includes(ROM_8_28))).toBe(true);
  });
});
