/**
 * R9-751 — on the web, «Juan 3:16» must open the chapter AT verse 16.
 *
 * The quick jump on the books list (app/(tabs)/bible.tsx, shared by both
 * platforms) pushes `/verse/<book>/<chapter>?verse=<n>`. The native reader
 * reads `verse` and scrolls the verse into view; the web reader
 * (app/(tabs)/verse/[book]/[chapter].web.tsx) only read `book` and `chapter`,
 * so it opened the chapter at the top.
 *
 * The real web screen is mounted through expo-router (`renderRouter`) at the
 * URL the quick jump builds, so the param arrives the way it does in a
 * browser. The scroll is read off the ScrollView mock's `scrollTo`.
 */
import {Stack} from 'expo-router';
import {
  renderRouter,
  screen,
  act,
  fireEvent,
} from 'expo-router/testing-library';
import {ScrollView} from 'react-native';

jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'eternalbible://' + p,
  resolveScheme: () => 'eternalbible',
  addEventListener: () => ({remove() {}}),
}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@context/PremiumContext', () =>
  require('../src/context/PremiumContext.web'),
);
jest.mock('@context/OfferingSheetContext', () =>
  require('../src/context/OfferingSheetContext.web'),
);
// Metro resolves the bare specifier to the .web file for a web bundle.
jest.mock('@lib/reading/redLetterText', () =>
  require('@lib/reading/redLetterText.web'),
);

jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async () =>
      Array.from({length: 20}, (_, i) => ({
        book: 'Juan',
        chapter: 3,
        verse: i + 1,
        text: `Texto del versículo ${i + 1}.`,
      })),
    ),
  },
}));

const mockColors = new Proxy({}, {get: () => '#123456'});
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: mockColors,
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
// The version can change under a mounted screen (a switch, or the stored pick
// hydrating after a cold open): `switchVersion` re-renders every reader.
// eslint-disable-next-line no-var
var mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
// eslint-disable-next-line no-var
var mockVersionListeners = new Set<() => void>();
jest.mock('@hooks/useBibleVersion', () => {
  const React = require('react');
  const useBibleVersion = () => {
    const [, force] = React.useReducer((n: number) => n + 1, 0);
    React.useEffect(() => {
      mockVersionListeners.add(force);
      return () => {
        mockVersionListeners.delete(force);
      };
    }, []);
    return {selectedVersion: mockVersion};
  };
  return {useBibleVersion, useBibleVersionOptional: useBibleVersion};
});
function switchVersion(id: string) {
  mockVersion = {id, language: 'en', abbreviation: id};
  mockVersionListeners.forEach(listener => listener());
}
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  return {
    ...actual,
    useReaderPreferences: () => ({
      preferences: {
        ...actual.DEFAULT_READER_PREFERENCES,
        redLetterWords: false,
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

const ChapterReaderWeb =
  require('../app/(tabs)/verse/[book]/[chapter].web').default;
const {PremiumProvider} = require('@context/PremiumContext');
const {OfferingSheetProvider} = require('@context/OfferingSheetContext');

function routes() {
  return {
    _layout: () => (
      <PremiumProvider>
        <OfferingSheetProvider>
          <Stack screenOptions={{headerShown: false}} />
        </OfferingSheetProvider>
      </PremiumProvider>
    ),
    'verse/[book]/[chapter]': ChapterReaderWeb,
  };
}

const scrollTo = (ScrollView as unknown as {prototype: {scrollTo: jest.Mock}})
  .prototype.scrollTo;

function layout(verse: number, y: number) {
  fireEvent(screen.getByTestId(`web-verse-text-${verse}`), 'layout', {
    nativeEvent: {layout: {x: 0, y, width: 600, height: 40}},
  });
}

beforeEach(() => {
  scrollTo.mockClear();
  mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
});

describe('R9-751 — the web reader arrives at ?verse', () => {
  it('scrolls verse 16 into view once it reports its position, 120 px below the top', async () => {
    renderRouter(routes(), {initialUrl: '/verse/Juan/3?verse=16'});
    expect(await screen.findByTestId('web-verse-text-16')).toBeTruthy();

    // Another verse laying out does not move anything.
    await act(async () => layout(15, 840));
    expect(scrollTo).not.toHaveBeenCalled();

    await act(async () => layout(16, 900));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({y: 780, animated: true});

    // Once per chapter load: a later layout (A+/A-, a font swap) never pulls
    // the reader back to the verse.
    await act(async () => layout(16, 1200));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('a reload (the version changes under the screen) scrolls to the verse again', async () => {
    // A cold open of a shared link: the stored pick hydrates after the first
    // load, the verses are swapped for the loading text and the scroll falls
    // to the top. Native scrolls after every chapter load; so does web now.
    renderRouter(routes(), {initialUrl: '/verse/Juan/3?verse=16'});
    expect(await screen.findByTestId('web-verse-text-16')).toBeTruthy();
    await act(async () => layout(16, 900));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    await act(async () => switchVersion('WEB'));
    expect(await screen.findByTestId('web-verse-text-16')).toBeTruthy();
    await act(async () => layout(16, 900));
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith({y: 780, animated: true});
  });

  it('control: without ?verse the chapter stays at the top', async () => {
    renderRouter(routes(), {initialUrl: '/verse/Juan/3'});
    expect(await screen.findByTestId('web-verse-text-16')).toBeTruthy();

    await act(async () => layout(16, 900));
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
