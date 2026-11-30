/**
 * The Search screen's initial panel and its empty state.
 *
 * R9-429 — «Probar otra búsqueda» (the empty state's action) only emptied the
 * box: `hasSearched` stayed true, so the screen kept «No se encontraron
 * resultados ""» and the initial panel (history, suggestions) never came back.
 * It now goes through the same path as the ✕ of the box.
 *
 * R9-428 — with a Spanish version, the suggestion «fe» searched nothing: the
 * chip went through the typing path, and the 3-character minimum dropped it.
 * A suggestion is a whole word, so it searches under the minimum — and so do
 * «Cargar más», the per-book fetch and the redo on a version change while it
 * is on screen. Typing two letters still searches nothing.
 *
 * Harness from searchVersionChange.test.tsx: the real screen, the database
 * stubbed, the debounce run at once. `IllustratedEmptyState` renders its
 * message and its action (the S117 probe's stub) so the action can be pressed.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import SearchScreen from '../app/(tabs)/search';
import type {BibleVerse} from '../src/types/bible';
import {translations} from '../src/i18n/translations';

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// rebuilds every callback that lists `router` and hides a stale handler.
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@components/SkeletonLoader', () => ({VerseSkeleton: () => null}));
jest.mock('@components/IllustratedEmptyState', () => {
  const R = require('react');
  const {View, Text, TouchableOpacity} = require('react-native');
  return {
    IllustratedEmptyState: (p: {
      message: string;
      actionLabel?: string;
      onAction?: () => void;
    }) =>
      R.createElement(
        View,
        null,
        R.createElement(Text, null, p.message),
        p.actionLabel
          ? R.createElement(
              TouchableOpacity,
              {onPress: p.onAction},
              R.createElement(Text, null, p.actionLabel),
            )
          : null,
      ),
  };
});
jest.mock('use-debounce', () => ({
  useDebouncedCallback: (fn: (...args: unknown[]) => unknown) => fn,
}));
const mockColors = {
  background: '#000000',
  surface: '#111111',
  surfaceVariant: '#1a1a1a',
  border: '#222222',
  primary: '#6366f1',
  primaryLight: '#4338ca33',
  primaryDark: '#4338ca',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
  highlight: '#ffff0055',
};
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false, gradient: undefined}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
let mockSelectedVersion = {
  id: 'RVR1960',
  language: 'es',
  abbreviation: 'RVR1960',
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockSelectedVersion}),
}));
const mockServices = {
  achievementService: {trackSearch: jest.fn(async () => [])},
  notifyAchievements: jest.fn(),
};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockSetItem = jest.fn(async () => undefined);
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: (...args: unknown[]) =>
    (mockSetItem as (...a: unknown[]) => unknown)(...args),
}));

// «zzzz» finds nothing; anything else finds `count` rows of Juan (chapter 1,
// or chapter 2 for a «Cargar más» page) in RVR1960 and Romanos in RV1909 —
// the last row in Hechos, so the book chips show.
const BOOK: Record<string, string> = {RVR1960: 'Juan', RV1909: 'Romanos'};
function rows(version: string, chapter: number, count: number): BibleVerse[] {
  return Array.from({length: count}, (_, i) => ({
    id: chapter * 1000 + i + 1,
    book: i === count - 1 ? 'Hechos' : BOOK[version],
    bookNumber: i === count - 1 ? 44 : version === 'RVR1960' ? 43 : 45,
    chapter,
    verse: i + 1,
    text: `texto ${version} ${chapter}:${i + 1}`,
    version,
  }));
}
const mockSearchVerses = jest.fn(
  async (
    query: string,
    version: string,
    _limit: number,
    offset?: number,
  ): Promise<BibleVerse[]> => {
    if (query === 'zzzz') return [];
    return offset ? rows(version, 2, 30) : rows(version, 1, 200);
  },
);
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    searchVerses: (...args: unknown[]) =>
      (mockSearchVerses as (...a: unknown[]) => unknown)(...args),
    searchByBook: (...args: unknown[]) =>
      (mockSearchByBook as (...a: unknown[]) => unknown)(...args),
  },
}));
const mockSearchByBook = jest.fn(async () => [] as BibleVerse[]);

const RVR = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
const RV1909 = {id: 'RV1909', language: 'es', abbreviation: 'RV1909'};
const s = translations.es.search;

async function settle() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  mockSelectedVersion = RVR;
  mockSearchVerses.mockClear();
  mockSearchByBook.mockClear();
  mockSetItem.mockClear();
});

describe('Search — the suggestion «fe» searches (R9-428)', () => {
  // The chip is in the Spanish list; the test does not pick the word.
  const FE = (s.suggestions as readonly string[]).find(w => w.length < 3)!;

  async function tapFe() {
    const screen = render(<SearchScreen />);
    await act(async () => {
      fireEvent.press(screen.getByText(FE));
    });
    await screen.findByText('Juan 1:1');
    return screen;
  }

  it('the list holds a suggestion under 3 letters', () => {
    expect(FE).toBeDefined();
  });

  it('tapping the chip searches it and shows the results', async () => {
    await tapFe();
    expect(mockSearchVerses).toHaveBeenCalledWith(FE, 'RVR1960', 200);
  });

  it('«Cargar más» pages it', async () => {
    const screen = await tapFe();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(s.loadMore));
    });
    await screen.findAllByText(`230 ${s.results}`);
    expect(mockSearchVerses).toHaveBeenLastCalledWith(FE, 'RVR1960', 200, 200);
  });

  it('a book chip fetches its full set for it', async () => {
    const screen = await tapFe();
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Juan (199)'));
    });
    await settle();
    expect(mockSearchByBook).toHaveBeenCalledWith(43, FE, 'RVR1960');
  });

  it('a version change redoes it in the new version', async () => {
    const screen = await tapFe();
    mockSelectedVersion = RV1909;
    await act(async () => {
      screen.rerender(<SearchScreen />);
    });
    await screen.findByText('Romanos 1:1');
    expect(mockSearchVerses).toHaveBeenLastCalledWith(FE, 'RV1909', 200);
  });

  it('control: typing the same two letters still searches nothing', async () => {
    const screen = render(<SearchScreen />);
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText(s.placeholder), FE);
    });
    await settle();
    expect(mockSearchVerses).not.toHaveBeenCalled();
    expect(screen.getByText(s.initialTitle)).toBeTruthy();
  });

  it('the chip search does not enter the history (it is a chip already)', async () => {
    await tapFe();
    await settle();
    expect(mockSetItem).not.toHaveBeenCalled();
  });
});

describe('Search — «Probar otra búsqueda» (R9-429)', () => {
  it('brings the initial panel back, not «sin resultados ""»', async () => {
    const screen = render(<SearchScreen />);
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText(s.placeholder), 'zzzz');
    });
    await screen.findByText(`${s.noResults} "zzzz"`);

    await act(async () => {
      fireEvent.press(screen.getByText(s.tryDifferent));
    });

    // Pre-fix: the box emptied but the empty state stayed with `""`.
    expect(screen.queryByText(`${s.noResults} ""`)).toBeNull();
    expect(screen.getByText(s.initialTitle)).toBeTruthy();
    expect(screen.getByText(s.popularSearches)).toBeTruthy();
    expect(screen.getByPlaceholderText(s.placeholder).props.value).toBe('');
  });
});
