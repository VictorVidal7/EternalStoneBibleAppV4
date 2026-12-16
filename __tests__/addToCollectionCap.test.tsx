/**
 * R9-945 (S232) — «Añadir a una colección» and the cap of the Firestore
 * rules on a favorite's collections (`COLLECTIONS_PER_FAVORITE_MAX`, 200
 * tags). A list over it would be refused by the rules, retried and dropped
 * by the sync queue. The sheet (the only place that adds) says so with a
 * toast that names the cap and writes nothing; «Crear» keeps the typed
 * name. Removing a collection is never held, even over the cap.
 *
 * Lo REAL: the sheet and the pure collection helpers. Lo sustituido:
 * `useFavorites` (a fixed list and a spy `updateFavorite`), the toast, the
 * theme, the language, haptics and the icons.
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {translations} from '../src/i18n/translations';
import {
  COLLECTIONS_PER_FAVORITE_MAX,
  capNotice,
} from '../src/lib/limits/syncedFieldCaps';
import {AddToCollectionSheet} from '../src/features/collections/AddToCollectionSheet';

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

const MAX = COLLECTIONS_PER_FAVORITE_MAX;
const names = (n: number) =>
  Array.from({length: n}, (_, i) => `Col ${String(i).padStart(3, '0')}`);
const fav = (id: string, verse: number, tags: string[]): Fav => ({
  id,
  book: 'John',
  chapter: 3,
  verse,
  text: `Juan 3:${verse}`,
  tags,
  updatedAt: 1,
});
const full = (lang: 'es' | 'en' = 'es') =>
  capNotice(translations[lang].collections.full, {max: MAX}, lang);
const tc = translations.es.collections;

/** f0 carries `n` collections; «Otra» exists only on another verse. */
function openWith(n: number) {
  mockFavorites = [fav('f0', 16, names(n)), fav('f1', 17, ['Otra'])];
  return render(<AddToCollectionSheet favoriteId="f0" onClose={jest.fn()} />);
}
const sentTags = () =>
  (
    mockUpdateFavorite.mock.calls as unknown as [string, {tags: string[]}][]
  ).map(([id, u]) => [id, u.tags.length]);

/** A press, with the write's answer (and its render) inside `act`. */
async function press(el: Parameters<typeof fireEvent.press>[0]) {
  await act(async () => {
    fireEvent.press(el);
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockLanguage = 'es';
});

it('control: with 199 collections, a chip adds the 200th', async () => {
  const r = openWith(MAX - 1);
  await press(r.getByLabelText('Otra'));
  expect(sentTags()).toEqual([['f0', MAX]]);
  expect(mockToast.error).not.toHaveBeenCalled();
});

it('at 200: a chip of another collection says the cap and writes nothing', async () => {
  const r = openWith(MAX);
  await press(r.getByLabelText('Otra'));
  expect(mockUpdateFavorite).not.toHaveBeenCalled();
  expect(mockToast.error).toHaveBeenCalledWith(full());
  expect(mockToast.error.mock.calls[0][0]).toContain('200');
});

it('at 200: «Crear» says the cap, writes nothing and keeps the typed name', async () => {
  const r = openWith(MAX);
  const input = r.getByPlaceholderText(tc.newPlaceholder);
  fireEvent.changeText(input, 'Esperanza');
  await press(r.getByLabelText(tc.create));
  expect(mockUpdateFavorite).not.toHaveBeenCalled();
  expect(mockToast.error).toHaveBeenCalledWith(full());
  expect(r.getByDisplayValue('Esperanza')).toBeTruthy();
});

it('at 200: removing a collection still works', async () => {
  const r = openWith(MAX);
  await press(r.getByLabelText('Col 007'));
  expect(sentTags()).toEqual([['f0', MAX - 1]]);
  expect(mockToast.error).not.toHaveBeenCalled();
});

it('over the cap (from before the rules): removing works, adding does not', async () => {
  const r = openWith(MAX + 3);
  await press(r.getByLabelText('Otra'));
  expect(mockUpdateFavorite).not.toHaveBeenCalled();
  await press(r.getByLabelText('Col 000'));
  expect(sentTags()).toEqual([['f0', MAX + 2]]);
});

it('in English the notice names the cap too', async () => {
  mockLanguage = 'en';
  const r = openWith(MAX);
  await press(r.getByLabelText('Otra'));
  expect(mockToast.error).toHaveBeenCalledWith(full('en'));
});

// S233 (Duet D9-5) — at 200, «Crear» with a name the favorite already has
// (with other capitals) adds nothing: it is not the cap's business. No
// notice, the same list of 200, and the field empties as after any create.
it('at 200: «Crear» with a name it already has (other capitals) does not say the cap', async () => {
  mockFavorites = [
    fav('f0', 16, [...names(MAX - 1), 'Fe']),
    fav('f1', 17, ['Otra']),
  ];
  const r = render(
    <AddToCollectionSheet favoriteId="f0" onClose={jest.fn()} />,
  );
  fireEvent.changeText(r.getByPlaceholderText(tc.newPlaceholder), 'fe');
  await press(r.getByLabelText(tc.create));
  expect(mockToast.error).not.toHaveBeenCalled();
  expect(sentTags().every(([, n]) => n === MAX)).toBe(true);
  expect(r.queryByDisplayValue('fe')).toBeNull();
});
