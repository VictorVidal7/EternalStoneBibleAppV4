/**
 * R9-953 (S234) — «Añadir a una colección» with more collections than fit on
 * the screen. Measured on the emulator (S233, captura c2a-abierta): with 201
 * collections the sheet grew with its chips and left its title and the
 * first collections above the top of the screen. Now the sheet has a height
 * cap, only the collections give way (they scroll in their own box), and
 * the title, the new-name field and «Listo» stay. The layout itself is not
 * measured here (see helpers/sheetHeight.ts for what is read instead).
 *
 * Same stand-ins as addToCollectionCap.test.tsx.
 */
import {render, screen} from '@testing-library/react-native';
import {translations} from '../src/i18n/translations';
import {AddToCollectionSheet} from '../src/features/collections/AddToCollectionSheet';
import {
  hugsShortContent,
  sheetReport,
  tapsWithKeyboardUp,
} from './helpers/sheetHeight';

type Fav = {
  id: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  tags: string[];
  updatedAt: number;
};

// eslint-disable-next-line no-var
var mockFavorites: Fav[] = [];
const mockUpdateFavorite = jest.fn(async () => undefined);
jest.mock('@context/FavoritesContext', () => ({
  useFavorites: () => ({
    favorites: mockFavorites,
    updateFavorite: (...a: unknown[]) => mockUpdateFavorite(...(a as [])),
  }),
}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('@context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {colors: actual.lightColors, isDark: false};
  return {...actual, useTheme: () => value};
});
// eslint-disable-next-line no-var
var mockLanguage: 'es' | 'en' = 'es';
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: mockLanguage,
    t: require('../src/i18n/translations').translations[mockLanguage],
  }),
}));

const tc = translations.es.collections;
const names = (n: number) =>
  Array.from({length: n}, (_, i) => `Col ${String(i).padStart(3, '0')}`);

function openWith(n: number) {
  mockFavorites = [
    {
      id: 'f0',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Juan 3:16',
      tags: names(n),
      updatedAt: 1,
    },
  ];
  return render(<AddToCollectionSheet favoriteId="f0" onClose={jest.fn()} />);
}

const STAYS = 'capped, does not scroll, stays in view';
const SCROLLS = 'capped, scrolls inside, can leave the view';

it('201 collections: the title, the new-name field and «Listo» stay; the collections scroll', () => {
  openWith(201);
  expect(
    sheetReport({
      title: screen.getByText(tc.addTitle),
      newName: screen.getByPlaceholderText(tc.newPlaceholder),
      create: screen.getByLabelText(tc.create),
      done: screen.getByLabelText(tc.done),
      first: screen.getByLabelText('Col 000'),
      last: screen.getByLabelText('Col 200'),
    }),
  ).toEqual({
    title: STAYS,
    newName: STAYS,
    create: STAYS,
    done: STAYS,
    first: SCROLLS,
    last: SCROLLS,
  });
  // Typing a new name keeps the keyboard up: one tap on a collection still
  // toggles it, as before the collections scrolled.
  expect(tapsWithKeyboardUp(screen.getByLabelText('Col 000'))).toBe(true);
});

it('a few collections: the sheet is not stretched to its cap', () => {
  openWith(3);
  expect(hugsShortContent(screen.getByLabelText('Col 000'))).toBe(true);
});
