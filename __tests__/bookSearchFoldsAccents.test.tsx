/**
 * R9-568 — the three book finders compared `toLowerCase().includes(q)` with
 * no accent fold: «exodo», «isaias», «levitico» typed without the accent (the
 * usual on a phone keyboard) found nothing — in the Bible tab, in Memorize's
 * «Agregar versículo» and in the sermon editor's verse picker. The other
 * searches (notes, highlights, verses) fold with `foldDiacritics`; the book
 * finders now do too.
 *
 * The real Bible tab and the two real sheets, over the real `BIBLE_BOOKS`.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import BibleScreen from '../app/(tabs)/bible';
import {MemoryVersePickerSheet} from '../src/features/memory/MemoryVersePickerSheet';
import {SermonVersePickerSheet} from '../src/features/study/SermonVersePickerSheet';
import {translations} from '../src/i18n/translations';

// R9-159 — ONE object, like the real `useRouter()`: a fresh one per render
// rebuilds every callback that lists `router` and hides a missing dependency.
const mockRouter = {push: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
}));
beforeEach(() => mockRouter.push.mockClear());
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-blur', () => {
  const {View} = require('react-native');
  return {BlurView: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
const mockColors = {
  background: '#000000',
  surface: '#111111',
  surfaceVariant: '#1a1a1a',
  border: '#222222',
  primary: '#6366f1',
  primaryLight: '#4338ca33',
  primaryDark: '#4338ca',
  onPrimary: '#ffffff',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
  glassBorder: '#ffffff22',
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
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async () => []),
  },
}));

const es = translations.es;

// Typed without the accent → the book that must be offered. «exodo» and
// «isaias» are the entry's measured repro; «levitico» too (Memorize).
const CASES: [string, string][] = [
  ['exodo', 'Éxodo'],
  ['isaias', 'Isaías'],
  ['levitico', 'Levítico'],
];

async function type(screen: ReturnType<typeof render>, ph: string, q: string) {
  await act(async () => {
    fireEvent.changeText(screen.getByPlaceholderText(ph), q);
  });
}

describe('Bible tab — «Buscar libro» folds accents (R9-568)', () => {
  it.each(CASES)('«%s» finds %s', async (query, book) => {
    const screen = render(<BibleScreen />);
    await type(screen, es.home.searchBook, query);
    expect(screen.queryByText(es.bible.noResultsFound)).toBeNull();
    expect(screen.getByText(book)).toBeTruthy();
  });

  it('control: an accented query still finds the book', async () => {
    const screen = render(<BibleScreen />);
    await type(screen, es.home.searchBook, 'Éxodo');
    expect(screen.getByText('Éxodo')).toBeTruthy();
  });
});

describe('Memorize — «Agregar versículo» folds accents (R9-568)', () => {
  it.each(CASES)('«%s» finds %s', async (query, book) => {
    const screen = render(
      <MemoryVersePickerSheet
        visible
        onClose={jest.fn()}
        onAddVerses={jest.fn()}
      />,
    );
    await type(screen, es.memory.picker.bookSearchPlaceholder, query);
    expect(screen.getByLabelText(book)).toBeTruthy();
  });
});

describe('Sermon editor — the verse picker folds accents (R9-568)', () => {
  it.each(CASES)('«%s» finds %s', async (query, book) => {
    const screen = render(
      <SermonVersePickerSheet
        visible
        bookLang="es"
        onClose={jest.fn()}
        onConfirm={jest.fn()}
      />,
    );
    await type(screen, es.sermonNotes.pickerBookSearchPlaceholder, query);
    expect(screen.getByLabelText(book)).toBeTruthy();
  });
});
