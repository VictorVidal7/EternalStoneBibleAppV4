/**
 * R9-150 — R9-69 reopened by the ROUND TRIP: back from version B to version
 * A while B's red-letter pack is still in flight, the first render paired A's
 * offsets with B's text still in state.
 *
 * `redLetterReady` compared the version whose PACK had loaded with the version
 * on screen, but not the version the `verses` in state came from. Going A → B
 * with B's pack never landing leaves `redLetterLoadedFor === A`; coming back
 * to A, the first render (before the effects reload A's verses) saw A loaded,
 * A selected — and B's text.
 *
 * Its own file on purpose: the real redLetterText.web module keeps its packs
 * per version in module state, and this scenario needs WEB's pack NOT loaded
 * (chapterReaderWebRedLetterVersions.test.tsx loads it). Same harness as
 * that file: the real module, `fetch` faked, `getRedLetterSpans` wrapped to
 * pair "offsets asked for" with "text in state".
 */
import {render, waitFor} from '@testing-library/react-native';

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

// RVR1960 John 3:16 — the span is the whole verse (Jesus speaking), and its
// end offset is 145 here vs 130 in WEB. Those numbers are not
// interchangeable: they are character offsets into different translations,
// which is why a per-version map is not a nicety.
const RVR_JOHN_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, ' +
  'para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const RVR_SPAN_END = RVR_JOHN_316.length;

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
import {LEGACY_RED_LETTER_LIGHT} from '../src/styles/readerThemes';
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

const tree = () => (
  <PremiumProvider>
    <OfferingSheetProvider>
      <ChapterReaderWeb />
    </OfferingSheetProvider>
  </PremiumProvider>
);

const rvrPack = [
  {book_id: 43, chapter: 3, verse: 16, spans: [[0, RVR_SPAN_END]]},
];

beforeEach(() => {
  mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
  mockVersesFrom = null;
  mockSpanPairs = [];
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
});

/**
 * A (RVR1960) → B (WEB) → A, with B's pack fetch `webFetch`. Returns the span
 * lookups made from the moment the reader switches back to A.
 */
async function roundTrip(webFetch: () => Promise<unknown>) {
  // R9-750 — red letters are painted only over the text they were built for:
  // the stored text versions are the ones the manifest pins, and the manifest
  // pins the exact bytes of A's pack.
  const textPin = 'a'.repeat(64);
  await AsyncStorage.multiSet([
    [packVersionKey('RVR1960'), textPin],
    [packVersionKey('WEB'), textPin],
  ]);
  const rvrBytes = new TextEncoder().encode(JSON.stringify(rvrPack));
  global.fetch = jest.fn(async (url: string) => {
    if (url.endsWith('web-bootstrap.json')) {
      return {
        ok: true,
        json: async () => ({
          packs: [
            {id: 'RVR1960', sha256: textPin},
            {id: 'WEB', sha256: textPin},
          ],
          redLetter: [
            {versionId: 'RVR1960', sha256: sha256Hex(rvrBytes)},
            {versionId: 'WEB', sha256: 'f'.repeat(64)},
          ],
        }),
      };
    }
    return url.includes('rvr1960')
      ? {
          ok: true,
          json: async () => rvrPack,
          arrayBuffer: async () => rvrBytes.buffer,
        }
      : webFetch();
  }) as unknown as typeof fetch;

  const screen = renderScreen();
  const verse = await screen.findByTestId('web-verse-text-16');
  // A painted red: its pack and its verses are both A's.
  await waitFor(() =>
    expect(verseRuns(verse as never)).toEqual([
      [RVR_JOHN_316, LEGACY_RED_LETTER_LIGHT],
    ]),
  );

  mockVersion = {id: 'WEB', language: 'en', abbreviation: 'WEB'};
  screen.rerender(tree());
  // B's verses land in state (B's pack does not).
  await waitFor(() =>
    expect(verseRuns(screen.getByTestId('web-verse-text-16') as never)).toEqual(
      [[WEB_JOHN_316, null]],
    ),
  );

  mockSpanPairs = [];
  mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
  screen.rerender(tree());
  const back = await screen.findByTestId('web-verse-text-16');
  await waitFor(() =>
    expect(verseRuns(back as never)).toEqual([
      [RVR_JOHN_316, LEGACY_RED_LETTER_LIGHT],
    ]),
  );
  return mockSpanPairs;
}

describe('R9-150 — back from B to A never pairs A offsets with B text', () => {
  // Order matters: the real module keeps WEB's pack state across tests. The
  // failed fetch leaves it unsettled (R9-71), so the in-flight test below
  // still starts with WEB not loaded.
  //
  // Measured in S192: this one was already green before the fix. A failed
  // load still RESOLVES, so the screen marks B as loaded and the first render
  // back on A is not ready. Kept as the guard for that path; the in-flight
  // case below is the one that reproduced.
  it('B’s pack fetch FAILED', async () => {
    const pairs = await roundTrip(async () => {
      throw new Error('offline');
    });
    expect(pairs.filter(p => p.offsetsFor !== p.textFrom)).toEqual([]);
    // Control: A's offsets are asked for again once A's text is back.
    expect(
      pairs.some(p => p.offsetsFor === 'RVR1960' && p.textFrom === 'RVR1960'),
    ).toBe(true);
  });

  it('B’s pack still IN FLIGHT', async () => {
    let settle: (v: unknown) => void = () => {};
    const pairs = await roundTrip(
      () =>
        new Promise(resolve => {
          settle = resolve;
        }),
    );
    expect(pairs.filter(p => p.offsetsFor !== p.textFrom)).toEqual([]);
    expect(
      pairs.some(p => p.offsetsFor === 'RVR1960' && p.textFrom === 'RVR1960'),
    ).toBe(true);
    // Let WEB's fetch land (as a failure) so the module's 30 s pack timeout
    // does not outlive the test.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    settle({ok: false, status: 503, json: async () => []});
    await waitFor(() => expect(console.warn).toHaveBeenCalled());
  });
});
