/**
 * The Search screen's initial panel and its empty state.
 *
 * R9-429 — «Probar otra búsqueda» (the empty state's action) only emptied the
 * box: `hasSearched` stayed true, so the screen kept «No se encontraron
 * resultados ""» and the initial panel (history, suggestions) never came back.
 * It now goes through the same path as the ✕ of the box.
 *
 * Harness from searchVersionChange.test.tsx: the real screen, the database
 * stubbed, the debounce run at once. `IllustratedEmptyState` renders its
 * message and its action (the S117 probe's stub) so the action can be pressed.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import SearchScreen from '../app/(tabs)/search';
import type {BibleVerse} from '../src/types/bible';
import {translations} from '../src/i18n/translations';

jest.mock('expo-router', () => ({
  useRouter: () => ({push: jest.fn()}),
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
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

// «zzzz» finds nothing; anything else finds `count` rows of Juan (chapter 1,
// or chapter 2 for a «Cargar más» page) in RVR1960 and Romanos in RV1909.
const BOOK: Record<string, string> = {RVR1960: 'Juan', RV1909: 'Romanos'};
function rows(version: string, chapter: number, count: number): BibleVerse[] {
  return Array.from({length: count}, (_, i) => ({
    id: chapter * 1000 + i + 1,
    book: BOOK[version],
    bookNumber: version === 'RVR1960' ? 43 : 45,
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
    searchByBook: jest.fn(async () => []),
  },
}));

const RVR = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
const s = translations.es.search;

beforeEach(() => {
  mockSelectedVersion = RVR;
  mockSearchVerses.mockClear();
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
