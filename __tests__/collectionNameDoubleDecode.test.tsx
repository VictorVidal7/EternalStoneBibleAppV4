/**
 * R9-662 — a collection called «Promesas %41» opened «Promesas A» (the rest
 * of R9-467). expo-router decodes a route segment TWICE: the path parser
 * (getStateFromPath) and then useLocalSearchParams. The list encoded the name
 * once, so any «%» followed by two hex digits survived the first decode and
 * was eaten by the second: «%25» opened «%», «%E2%9C%A8» opened «✨».
 *
 * The list now encodes twice; [name].tsx keeps using the param as it comes
 * (R9-467: decoding there again threw on «100%»).
 *
 * R9-696 — a collection called «.» or «..» still did not open: the dot
 * survives encodeURIComponent, and those segments are «here» and «up» to the
 * router («.» stayed on the list, «..» fell on +not-found). The list encodes
 * the dot as «%2E» too.
 *
 * Lo REAL: both screens (collections/index.tsx and collections/[name].tsx)
 * on expo-router's `renderRouter`, the real `FavoritesProvider` over an
 * in-memory `favorites` table, and the user's tap on the list's card. Lo
 * sustituido: the bible SQLite layer, theme, language, toast, audio, the
 * share-as-image modal.
 */
import {Stack} from 'expo-router';
import {
  renderRouter,
  screen,
  act,
  fireEvent,
} from 'expo-router/testing-library';

type FavRow = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  createdAt: number;
  updatedAt: number;
};

// eslint-disable-next-line no-var
var mockFavRows: FavRow[] = [];

jest.mock('../src/lib/database', () => {
  const known: Record<string, unknown> = {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () => [...mockFavRows]),
  };
  const db: Record<string, unknown> = new Proxy(known, {
    get: (target, k) => {
      if (k === '__esModule') return undefined;
      if (typeof k === 'string' && k in target) return target[k];
      return jest.fn(async () => null);
    },
  });
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});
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
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    isDark: false,
    colors: actual.lightColors,
    gradient: {headerColors: ['#000', '#111']},
    highContrast: false,
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      abbreviation: 'RVR1960',
      name: 'RVR1960',
    },
    availableVersions: [],
  };
  return {useBibleVersion: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
    setLanguage: jest.fn(),
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {show: jest.fn(), error: jest.fn(), success: jest.fn()};
  return {useToast: () => value};
});
jest.mock('@/features/audio', () => {
  const value = {loadChapter: jest.fn(), play: jest.fn()};
  return {
    buildVersePlaylist: jest.fn(() => []),
    useAudioPlayer: () => value,
  };
});
jest.mock('@/features/collections/CollectionImageModal', () => ({
  CollectionImageModal: () => null,
}));

import {translations} from '../src/i18n/translations';
import {FavoritesProvider} from '../src/context/FavoritesContext';

const CollectionList = require('../app/features/collections/index').default;
const CollectionDetail = require('../app/features/collections/[name]').default;

const tc = translations.es.collections;

// Each name is its own collection with one verse whose text is unique. «%»
// and «Promesas A» sit next to the names they used to be confused with.
const NAMES = [
  'Promesas',
  'Promesas A',
  'Promesas %41',
  '%',
  '%25',
  'Promesas 100%',
  'a/b',
  '¿qué? #1',
  'Fé y Ánimo',
  '🙏 Oración',
  '%E2%9C%A8',
  // R9-696 — a path segment «.» or «..» is not a name to the router (it is
  // «here» and «up»), and encodeURIComponent leaves the dot alone.
  '.',
  '..',
  '...',
  'Juan 3.16',
];
const textOf = (name: string) => `texto de [${name}]`;

function routes() {
  return {
    _layout: () => (
      <FavoritesProvider>
        <Stack screenOptions={{headerShown: false}} />
      </FavoritesProvider>
    ),
    'features/collections/index': CollectionList,
    'features/collections/[name]': CollectionDetail,
  };
}

async function settle(turns = 10) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** The detail screen on top: what it shows for the collection it opened. */
async function openFromList(name: string) {
  const r = renderRouter(routes(), {initialUrl: '/features/collections'});
  await settle();
  await act(async () => {
    fireEvent.press(screen.getByLabelText(name));
  });
  await settle();
  return r;
}

beforeEach(() => {
  mockFavRows = NAMES.map((name, i) => ({
    id: `f${i}`,
    verseId: `John_3_${i + 1}`,
    book: 'John',
    chapter: 3,
    verse: i + 1,
    text: textOf(name),
    category: 'other',
    rating: 5,
    tags: [name],
    createdAt: i,
    updatedAt: i,
  }));
});

describe('R9-662 — the list opens the collection the user tapped, whatever its name', () => {
  it.each(NAMES)('«%s» opens with its own verse', async name => {
    const r = await openFromList(name);
    expect(r.getSegments()).toEqual(['features', 'collections', '[name]']);
    expect(screen.getByText(textOf(name))).toBeTruthy();
    // Not the neighbor it used to be confused with, and not empty.
    const shown = NAMES.filter(n => screen.queryByText(textOf(n)) !== null);
    expect(shown).toEqual([name]);
    expect(screen.queryByText(tc.emptyCollection)).toBeNull();
  });
});

describe('R9-662 — the deep links eternalbible://features/collections/<name> still open', () => {
  // The decoding side did not change: a link encoded once opens as before
  // (a name without «%XX»), and one encoded twice opens any name exactly.
  it.each(['Promesas', 'Fé y Ánimo', '🙏 Oración', 'Promesas 100%', 'a/b'])(
    'encoded once: «%s»',
    async name => {
      renderRouter(routes(), {
        initialUrl: `/features/collections/${encodeURIComponent(name)}`,
      });
      await settle();
      expect(screen.getByText(textOf(name))).toBeTruthy();
    },
  );

  it.each(['Promesas %41', '%25', '%E2%9C%A8'])(
    'encoded twice: «%s»',
    async name => {
      renderRouter(routes(), {
        initialUrl: `/features/collections/${encodeURIComponent(
          encodeURIComponent(name),
        )}`,
      });
      await settle();
      expect(screen.getByText(textOf(name))).toBeTruthy();
    },
  );
});
