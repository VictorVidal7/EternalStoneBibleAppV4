/**
 * R9-658 (the Favorites half) — the trash on the Favorites screen confirmed
 * with «¿Estás seguro de que quieres eliminar este favorito?», which did not
 * say that the favorite's note (a migrated bookmark's label, shown on no
 * screen) and its collections go with it. Now it names them, as the hearts
 * of Home and the reader do.
 *
 * Lo REAL: the screen, the real `FavoritesProvider` over an in-memory
 * `favorites` table, the real `ConfirmDialog`. Lo sustituido: the memory
 * deck, the audio player, the collections sheet, the sync engine.
 */
import {act, fireEvent, render} from '@testing-library/react-native';

const mockFavRows: {current: Record<string, unknown>[]} = {current: []};
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    getFavorites: jest.fn(async () => [...mockFavRows.current]),
    removeFavorite: jest.fn(async (id: string) => {
      mockFavRows.current = mockFavRows.current.filter(f => f.id !== id);
    }),
    getFavoriteById: jest.fn(
      async (id: string) => mockFavRows.current.find(f => f.id === id) ?? null,
    ),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@lib/sync', () => ({
  ...jest.requireActual('@lib/sync'),
  getSyncEngine: () => null,
}));
// R9-159 — ONE object, like the real `useRouter()`: a fresh one per render
// rebuilds every callback that lists `router` and hides a missing dependency.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => undefined,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), selection: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {isDark: false, colors: mockColors, gradient: undefined};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockServices = {achievementService: null};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockDeck = {
  hasCard: () => false,
  addCard: jest.fn(),
  removeCard: jest.fn(),
};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockAudio = {loadChapter: jest.fn(), play: jest.fn()};
jest.mock('@/features/audio', () => ({
  buildVersePlaylist: jest.fn(),
  useAudioPlayer: () => mockAudio,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
const mockHint = {visible: false, dismiss: jest.fn()};
jest.mock('@hooks/useContextualHint', () => ({
  useContextualHint: () => mockHint,
}));

import FavoritesScreen from '../app/(tabs)/favorites';
import {FavoritesProvider} from '../src/context/FavoritesContext';

const t = mockLang.t;

function seed(extra: Record<string, unknown> = {}) {
  mockFavRows.current = [
    {
      id: 'fav_1',
      verseId: 'John_3_16',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera',
      category: 'other',
      rating: 5,
      tags: [],
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    },
  ];
}

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

async function openTrash() {
  const r = render(
    <FavoritesProvider>
      <FavoritesScreen />
    </FavoritesProvider>,
  );
  await flush();
  fireEvent.press(r.getAllByLabelText(t.delete)[0]);
  await flush();
  return r;
}

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.back.mockClear();
});

describe('R9-658 — the Favorites trash names what goes with the favorite', () => {
  it('with a note and a collection, the confirm quotes the note and names the collection', async () => {
    seed({note: 'mi etiqueta del marcador', tags: ['Promesas']});
    const r = await openTrash();
    const message = r.getByText(new RegExp(t.favorites.deleteMessage));
    expect(message.props.children).toContain('mi etiqueta del marcador');
    expect(message.props.children).toContain('Promesas');
  });

  it('a favorite with neither keeps the plain question', async () => {
    seed();
    const r = await openTrash();
    expect(r.getByText(t.favorites.deleteMessage)).toBeTruthy();
  });
});
