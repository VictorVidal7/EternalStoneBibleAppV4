/**
 * R9-467 — a collection whose name carries «%» must open.
 *
 * `app/features/collections/[name].tsx` decoded the `name` param a second
 * time (`decodeURIComponent`, no `try`), but expo-router already hands it over
 * decoded. «Promesas 100%» threw `URIError: URI malformed` in render (the
 * ErrorBoundary took the whole app). The list navigates exactly like `collections/index.tsx`:
 * `encodeURIComponent(name)`.
 */
import {Text} from 'react-native';
import {Stack, router} from 'expo-router';
import {renderRouter, screen, act} from 'expo-router/testing-library';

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
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
  },
}));
jest.mock('@lib/database', () => {
  const db: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_t, k) =>
        k === '__esModule' ? undefined : jest.fn(async () => null),
    },
  );
  return {__esModule: true, default: db, bibleDB: db};
});
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockVersion = {
  selectedVersion: {
    id: 'RVR1960',
    language: 'es',
    abbreviation: 'RVR1960',
    name: 'RVR1960',
  },
  availableVersions: [],
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockLang = {
  language: 'es',
  t: require('@/i18n/translations').translations.es,
  setLanguage: jest.fn(),
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockFavs = {
  favorites: [
    {
      id: 'f1',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera',
      tags: ['Promesas'],
      updatedAt: 3,
    },
    {
      id: 'f2',
      book: 'John',
      chapter: 3,
      verse: 17,
      text: 'Porque no envió Dios',
      tags: ['Promesas 100%'],
      updatedAt: 2,
    },
  ],
  updateFavorite: jest.fn(),
};
jest.mock('@context/FavoritesContext', () => ({useFavorites: () => mockFavs}));
const mockToast = {show: jest.fn(), error: jest.fn(), success: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockAudio = {loadChapter: jest.fn(), play: jest.fn()};
jest.mock('@/features/audio', () => ({
  buildVersePlaylist: jest.fn(() => []),
  useAudioPlayer: () => mockAudio,
}));
jest.mock('@/features/collections/CollectionImageModal', () => ({
  CollectionImageModal: () => null,
}));

const CollectionDetail = require('../app/features/collections/[name]').default;

function routes() {
  return {
    _layout: () => <Stack screenOptions={{headerShown: false}} />,
    'features/collections/index': () => <Text>lista</Text>,
    'features/collections/[name]': CollectionDetail,
  };
}

// Same as collections/index.tsx: encodeURIComponent(name).
const open = (name: string) =>
  router.push(`/features/collections/${encodeURIComponent(name)}` as never);

describe('R9-467 — collection names with «%»', () => {
  let errSpy: jest.SpyInstance;
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errSpy.mockRestore());

  it('control: «Promesas» opens with its verse', async () => {
    renderRouter(routes(), {initialUrl: '/features/collections'});
    await act(async () => {
      open('Promesas');
    });
    expect(screen.getByText('Promesas')).toBeTruthy();
    expect(screen.getByText('Porque de tal manera')).toBeTruthy();
  });

  it('«Promesas 100%» opens with its verse instead of throwing URIError', async () => {
    renderRouter(routes(), {initialUrl: '/features/collections'});
    await act(async () => {
      open('Promesas 100%');
    });
    expect(screen.getByText('Promesas 100%')).toBeTruthy();
    expect(screen.getByText('Porque no envió Dios')).toBeTruthy();
  });

  // Not covered here: a name with a VALID %XX («Promesas %41») still opens as
  // «Promesas A». That second decode lives inside expo-router itself
  // (getStateFromPath decodes, then useLocalSearchParams decodes again with a
  // try), so the screen never sees the original; the fix belongs to the
  // navigating side (collections/index.tsx).
});
