/**
 * R9-661 (the memory half) — the heart on a deck row (`memory/index.tsx`)
 * and on the practice card (`memory/practice.tsx`) removed the favorite with
 * its note (the label the user typed on a bookmark, shown by no screen) and
 * its collections (its tags) in one tap. Now, with a note or collections,
 * both ask with the same dialog as the reader's heart (R9-658) and name
 * them; without, one tap and the toast, as before.
 *
 * Lo REAL: both screens whole, the real `FavoritesProvider` (over an
 * in-memory `favorites` table) and the real `ConfirmDialog`. Lo sustituido:
 * the bible SQLite layer, the sync engine (a spy), the memory deck (a fixed
 * card), the goal hook, and the screens' other sheets.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {Modal} from 'react-native';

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
  note?: string;
  createdAt: number;
  updatedAt: number;
};

// eslint-disable-next-line no-var
var mockFavRows: FavRow[] = [];
// eslint-disable-next-line no-var
var mockQueueDelete: jest.Mock;
// eslint-disable-next-line no-var
var mockToastInfo: jest.Mock;
// eslint-disable-next-line no-var
var mockDeck: {cards: unknown[]};

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () => [...mockFavRows]),
    removeFavorite: jest.fn(async (id: string) => {
      mockFavRows = mockFavRows.filter(f => f.id !== id);
    }),
    getFavoriteById: jest.fn(
      async (id: string) => mockFavRows.find(f => f.id === id) ?? null,
    ),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  mockQueueDelete = jest.fn();
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: (...a: unknown[]) => mockQueueDelete(...a),
    intend: jest.fn(async () => undefined),
  };
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    gradient: undefined,
    isDark: false,
    mode: 'light',
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useReducedMotion', () => ({useReducedMotion: () => true}));
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  };
  return {useBibleVersion: () => value};
});
jest.mock('@context/ToastContext', () => {
  mockToastInfo = jest.fn();
  const value = {
    info: (...a: unknown[]) => mockToastInfo(...a),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/MemoryDeckContext', () => {
  mockDeck = {cards: []};
  return {
    useMemoryDeck: () => ({
      cards: mockDeck.cards,
      dueCards: mockDeck.cards,
      stats: {total: 1, due: 1, mastered: 0},
      removeCard: jest.fn(),
      addCard: jest.fn(),
      hasCard: () => true,
      reviewCard: jest.fn(),
    }),
  };
});
jest.mock('@hooks/useMemoryGoal', () => {
  const value = {
    history: {summary: {currentStreak: 0}},
    goal: {met: false, todayCount: 0, goal: 5, fraction: 0},
    milestone: null,
    dismissMilestone: jest.fn(),
  };
  return {useMemoryGoal: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@components/WeeklyChallengeCard', () => ({
  WeeklyChallengeCard: () => null,
}));
jest.mock('@components/MemoryGuideModal', () => ({
  MemoryGuideModal: () => null,
}));
jest.mock('@/features/memory/MemoryVersePickerSheet', () => ({
  MemoryVersePickerSheet: () => null,
}));

import {translations} from '../src/i18n/translations';
import {FavoritesProvider} from '../src/context/FavoritesContext';
import {createCard} from '../src/lib/memory/srs';
import MemoryDeckScreen from '../app/features/memory/index';
import MemoryPracticeScreen from '../app/features/memory/practice';

const t = translations.es;

function fav(extra: Partial<FavRow> = {}): FavRow {
  return {
    id: 'fav_1',
    verseId: 'John_3_16',
    book: 'John',
    chapter: 3,
    verse: 16,
    text: 'Porque de tal manera amó Dios al mundo',
    category: 'other',
    rating: 5,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const SCREENS = [
  ['the deck row (memory/index.tsx)', MemoryDeckScreen],
  ['the practice card (memory/practice.tsx)', MemoryPracticeScreen],
] as const;

async function mount(Screen: React.ComponentType) {
  const r = render(
    <FavoritesProvider>
      <Screen />
    </FavoritesProvider>,
  );
  await settle();
  return r;
}

const hasFav = () => mockFavRows.some(f => f.id === 'fav_1');

beforeEach(() => {
  mockFavRows = [];
  mockQueueDelete.mockClear();
  mockToastInfo.mockClear();
  mockDeck.cards = [
    createCard({
      verseKey: 'Juan/3/16',
      bookName: 'Juan',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera amó Dios al mundo',
      version: 'RVR1960',
      now: new Date().toISOString(),
    }),
  ];
});

describe.each(SCREENS)(
  'R9-661 — the heart on %s does not take a note or collections without asking',
  (_name, Screen) => {
    it('with a note and a collection: it asks, names both, and only «Eliminar» removes', async () => {
      mockFavRows = [
        fav({note: 'mi etiqueta del marcador', tags: ['Promesas']}),
      ];
      const r = await mount(Screen);

      fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
      await settle();
      expect(hasFav()).toBe(true);
      expect(mockQueueDelete).not.toHaveBeenCalled();
      const message = r.getByText(new RegExp(t.favorites.deleteMessage));
      expect(message.props.children).toContain('mi etiqueta del marcador');
      expect(message.props.children).toContain('Promesas');

      fireEvent.press(r.getByText(t.delete));
      await settle();
      expect(hasFav()).toBe(false);
      expect(mockQueueDelete).toHaveBeenCalledTimes(1);
      expect(mockQueueDelete).toHaveBeenCalledWith(
        'favorites',
        'fav_1',
        expect.objectContaining({note: 'mi etiqueta del marcador'}),
      );
      expect(mockToastInfo).toHaveBeenCalledWith(t.verse.removedFromFavorites);
      r.unmount();
    });

    it('«Cancelar» keeps it, and so does the back button (the Modal)', async () => {
      mockFavRows = [fav({tags: ['Promesas']})];
      const r = await mount(Screen);

      fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
      await settle();
      fireEvent.press(r.getByText(t.cancel));
      await settle();
      expect(hasFav()).toBe(true);
      expect(r.queryByText(t.delete)).toBeNull();

      fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
      await settle();
      const open = r
        .UNSAFE_getAllByType(Modal)
        .filter(m => m.props.visible && m.props.onRequestClose);
      expect(open).toHaveLength(1);
      await act(async () => {
        open[0].props.onRequestClose();
      });
      await settle();
      expect(hasFav()).toBe(true);
      expect(mockQueueDelete).not.toHaveBeenCalled();
      expect(r.queryByText(t.delete)).toBeNull();
      expect(r.getByLabelText(t.verse.removeFavorite)).toBeTruthy();
      r.unmount();
    });

    it('with neither (only its category): one tap and the toast, as before', async () => {
      mockFavRows = [fav({category: 'promise'})];
      const r = await mount(Screen);

      fireEvent.press(r.getByLabelText(t.verse.removeFavorite));
      await settle();
      expect(hasFav()).toBe(false);
      expect(mockQueueDelete).toHaveBeenCalledTimes(1);
      expect(mockToastInfo).toHaveBeenCalledWith(t.verse.removedFromFavorites);
      expect(r.queryByText(t.delete)).toBeNull();
      r.unmount();
    });
  },
);
