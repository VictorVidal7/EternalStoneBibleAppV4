/**
 * R9-436 — from Datos bíblicos (`/features/word-study?strongs=…`, no
 * `version`), the word study showed every snippet in RVR1960, even with an
 * English interface and an English reading version.
 *
 * Lo REAL: the word-study screen. Lo sustituido: the contexts (the reading
 * version is a mutable stand-in, so it can change with the screen mounted,
 * as it does in the app: the screen is a tab and stays mounted), the router
 * params, and the word-study queries (`getOccurrenceSnippet` records the
 * version it is asked for).
 */
import {render, screen, act} from '@testing-library/react-native';
import WordStudyScreen from '../app/(tabs)/features/word-study';

let mockParams: Record<string, string> = {strongs: 'G2962'};
// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// would hide a `useCallback` that is missing a dependency.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('../src/lib/haptics', () => ({haptics: {tap: jest.fn()}}));
const mockTheme = {
  colors: new Proxy({}, {get: () => '#123456'}),
  gradient: null,
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'en',
  t: require('../src/i18n/translations').translations.en,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
let mockSelected = {id: 'WEB', language: 'en'};
jest.mock('../src/hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockSelected}),
}));
const mockSheet = {open: jest.fn()};
jest.mock('../src/context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
const mockPremium = {isPremium: true};
jest.mock('../src/context/PremiumContext', () => ({
  usePremium: () => mockPremium,
}));
jest.mock('../src/features/study/originals', () => {
  const actual = jest.requireActual('../src/features/study/originals');
  return {...actual, isOriginalsInstalled: jest.fn().mockResolvedValue(true)};
});

const mockStudy = {
  lexicon: {
    strongs: 'G2962',
    lang: 'G',
    lemma: 'κύριος',
    translit: 'kyrios',
    definition: 'lord, master',
    definition_es: null,
    kjv_def: null,
  },
  count: 2,
  occurrences: [
    {book_id: 40, chapter: 1, verse: 20, word: 'κύριος'},
    {book_id: 40, chapter: 4, verse: 7, word: 'κύριον'},
  ],
  distribution: [{book_id: 40, count: 2}],
  first: null,
  last: null,
};
const mockAsked: string[] = [];
jest.mock('../src/features/study/wordStudy', () => {
  const actual = jest.requireActual('../src/features/study/wordStudy');
  return {
    ...actual,
    getWordStudy: jest.fn(async () => mockStudy),
    getWordStudyBookOccurrences: jest.fn(async () => []),
    getOccurrenceSnippet: jest.fn(
      async (
        occ: {book_id: number; chapter: number; verse: number},
        version: string,
      ) => {
        const k = `${occ.book_id}-${occ.chapter}-${occ.verse}`;
        mockAsked.push(version);
        return `TEXTO ${k} ${version}`;
      },
    ),
  };
});

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}
const rowText = () =>
  screen
    .queryAllByText(/^TEXTO 40-1-20 /)
    .map(n => ([] as unknown[]).concat(n.props.children).join(''));

describe('R9-436 — the word study follows the reading version', () => {
  beforeEach(() => {
    mockAsked.length = 0;
    mockParams = {strongs: 'G2962'};
    mockSelected = {id: 'WEB', language: 'en'};
  });

  it('without a version param, the snippets come in the reading version (WEB), not RVR1960', async () => {
    render(<WordStudyScreen />);
    await screen.findByText('Matthew 1:20');
    await flush();
    expect(Array.from(new Set(mockAsked))).toEqual(['WEB']);
    expect(rowText()).toEqual(['TEXTO 40-1-20 WEB']);
  });

  it('the reading version changes with the screen mounted: the snippets are asked again in it', async () => {
    const view = render(<WordStudyScreen />);
    await screen.findByText('Matthew 1:20');
    await flush();
    mockSelected = {id: 'KJV', language: 'en'};
    view.rerender(<WordStudyScreen />);
    await flush();
    expect(mockAsked).toContain('KJV');
    expect(rowText()).toEqual(['TEXTO 40-1-20 KJV']);
  });

  it('CONTROL: an explicit version param still wins', async () => {
    mockParams = {strongs: 'G2962', version: 'RVR1960'};
    render(<WordStudyScreen />);
    await screen.findByText('Mateo 1:20');
    await flush();
    expect(Array.from(new Set(mockAsked))).toEqual(['RVR1960']);
  });
});
