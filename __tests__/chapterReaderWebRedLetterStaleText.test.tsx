/**
 * R9-750 — the web reader, a browser that kept its OLD text.
 *
 * data-loader.web.ts keeps the text a browser already has when an update does
 * not arrive or does not verify (R9-109 / R9-173), and the red-letter pack on
 * the server is the NEW one: its offsets point into the new text, so painted
 * over the old one they cut words in half or mark words that are not Christ's.
 * Native never mixes them (text and spans ship in one build). The screen must
 * show the verse plain instead — never red on the wrong words.
 *
 * Its own file: the real redLetterText.web module keeps its packs per version
 * for the life of the module, and every other web reader file loads WEB.
 */
import {act, render} from '@testing-library/react-native';

// eslint-disable-next-line no-var
var mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
// Which version the verses currently in state came from, and one entry per
// span lookup pairing "offsets asked for" with "text on screen" (R9-69).
// eslint-disable-next-line no-var
var mockVersesFrom: string | null = null;
// eslint-disable-next-line no-var
var mockSpanPairs: Array<{offsetsFor: string; textFrom: string | null}> = [];

// R9-159 — ONE object, like the real `useRouter()`: a fresh one per render
// rebuilds every callback that lists `router` and hides a missing dependency.
const mockRouter = {push: jest.fn(), replace: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({book: 'Juan', chapter: '3'}),
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@context/PremiumContext', () =>
  require('../src/context/PremiumContext.web'),
);
jest.mock('@context/OfferingSheetContext', () =>
  require('../src/context/OfferingSheetContext.web'),
);
// Metro resolves the BARE specifier to the .web file when bundling for web;
// jest's native preset resolves it to the native one. Redirect it so the
// preferences sheet this screen renders sees the same module the browser
// would (see R9-15 / webNativeModuleParity.test.ts).
jest.mock('@lib/reading/redLetterText', () =>
  require('@lib/reading/redLetterText.web'),
);
// R9-69: the real module, with getRedLetterSpans wrapped so the test can see
// WHICH version's offsets each render asked for, and which version's text was
// on screen when it asked. `act()` flushes effects before anything can be
// read back off the tree, so the rendered output cannot show the one-frame
// mispairing — the lookup itself is the observable.
jest.mock('@lib/reading/redLetterText.web', () => {
  const actual = jest.requireActual('@lib/reading/redLetterText.web');
  return {
    ...actual,
    getRedLetterSpans: (versionId: string, ...rest: unknown[]) => {
      mockSpanPairs.push({offsetsFor: versionId, textFrom: mockVersesFrom});
      return (
        actual as {getRedLetterSpans: (...a: unknown[]) => unknown}
      ).getRedLetterSpans(versionId, ...rest);
    },
  };
});

const WEB_JOHN_316 =
  'For God so loved the world, that he gave his only born Son, that whoever ' +
  'believes in him should not perish, but have eternal life.';

jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(
      async (_book: number, _ch: number, versionId: string) => {
        mockVersesFrom = versionId;
        return [
          {
            book: 'Juan',
            chapter: 3,
            verse: 16,
            text:
              versionId === 'RVR1960'
                ? 'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.'
                : 'For God so loved the world, that he gave his only born Son, that whoever believes in him should not perish, but have eternal life.',
          },
        ];
      },
    ),
  },
}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#ffffff',
      surface: '#f8fafc',
      surfaceVariant: '#f1f5f9',
      text: '#0f172a',
      textSecondary: '#475569',
      textTertiary: '#94a3b8',
      primary: '#1d4ed8',
      border: '#cbd5e1',
      glassBorder: '#e2e8f0',
      error: '#dc2626',
    },
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  }),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockVersion}),
  useBibleVersionOptional: () => ({selectedVersion: mockVersion}),
}));
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  return {
    ...actual,
    useReaderPreferences: () => ({
      ...actual.DEFAULT_READER_PREFERENCES,
      preferences: {
        ...actual.DEFAULT_READER_PREFERENCES,
        redLetterWords: true,
      },
      hydrated: true,
      setFontFamily: jest.fn(),
      setFontSize: jest.fn(),
      setLineHeightMultiplier: jest.fn(),
      setTextAlign: jest.fn(),
      setMargin: jest.fn(),
      setTheme: jest.fn(),
      setAutoImmersiveOnListen: jest.fn(),
      setSwipeChapterNavigation: jest.fn(),
      setRedLetterWords: jest.fn(),
      reset: jest.fn(),
    }),
  };
});

import ChapterReaderWeb from '../app/(tabs)/verse/[book]/[chapter].web';
import {PremiumProvider} from '@context/PremiumContext';
import {OfferingSheetProvider} from '@context/OfferingSheetContext';
import {loadRedLetterSpans} from '@lib/reading/redLetterText.web';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {sha256Hex} from '../src/lib/database/sha256';
import {packVersionKey} from '../src/lib/database/pack-import';

// The two providers the screen genuinely needs, resolved through the SAME
// mocked specifiers above — i.e. these ARE the real .web stubs Metro would
// substitute, not test doubles. ReaderPreferences needs no provider here
// because useReaderPreferences itself is mocked.
function renderScreen() {
  return render(
    <PremiumProvider>
      <OfferingSheetProvider>
        <ChapterReaderWeb />
      </OfferingSheetProvider>
    </PremiumProvider>,
  );
}

/** Flattens the rendered verse into [text, color] pairs, one per run. */
function verseRuns(node: {props: {children: unknown[]}}) {
  // children[0] is the verse-number <Text>; the rest are the red-letter runs
  // (or a bare string when the screen decided not to split at all).
  const rest = node.props.children.slice(1).flat();
  return rest.map((child: unknown) =>
    typeof child === 'string'
      ? [child, null]
      : [
          (child as {props: {children: string}}).props.children,
          (child as {props: {style: {color: string}}}).props.style.color,
        ],
  );
}

beforeEach(() => {
  mockVersion = {id: 'WEB', language: 'en', abbreviation: 'WEB'};
  mockVersesFrom = null;
  mockSpanPairs = [];
  global.fetch = jest.fn();
});

it('the stored WEB text is not the one the manifest pins: the verse stays plain', async () => {
  const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const newTextPin = 'a'.repeat(64);
  // The browser kept the text of an older publish.
  await AsyncStorage.setItem(packVersionKey('WEB'), 'c'.repeat(64));
  const pack = [
    {book_id: 43, chapter: 3, verse: 16, spans: [[0, WEB_JOHN_316.length]]},
  ];
  const bytes = new TextEncoder().encode(JSON.stringify(pack));
  (global.fetch as jest.Mock).mockImplementation(async (url: string) =>
    url.endsWith('web-bootstrap.json')
      ? {
          ok: true,
          json: async () => ({
            packs: [{id: 'WEB', sha256: newTextPin}],
            redLetter: [{versionId: 'WEB', sha256: sha256Hex(bytes)}],
          }),
        }
      : {
          ok: true,
          json: async () => pack,
          arrayBuffer: async () => bytes.buffer,
        },
  );
  // Whatever the module will do with this pack, it has done it before the
  // screen mounts: a load that settled with spans paints on the first render.
  await loadRedLetterSpans('WEB');

  const {findByTestId} = renderScreen();
  const verse = await findByTestId('web-verse-text-16');
  // Let the screen's own load (its effect) run to the end too.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
  });

  expect(verseRuns(verse as never)).toEqual([[WEB_JOHN_316, null]]);
  const urls = (global.fetch as jest.Mock).mock.calls.map(c => c[0] as string);
  expect(urls.some(u => u.includes('web-red-letter.json'))).toBe(false);
  expect(warnSpy).toHaveBeenCalled();
});
