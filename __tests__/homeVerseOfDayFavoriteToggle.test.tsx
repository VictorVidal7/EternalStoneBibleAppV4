/**
 * R9-437 — el corazón del versículo del día en Home no decía si el versículo
 * ya era favorito (estado local de la tarjeta, `false` en cada montaje), y
 * «Quitar de favoritos» no quitaba nada (el `onFavorite` de Home solo
 * agregaba).
 *
 * Home real, la `VerseOfDayCard` real y el `FavoritesProvider` real sobre una
 * tabla de favoritos en memoria (lo que guarda la base: `home.data.favorites`
 * en el arnés `helpers/homeHarness`). Lo demás de Home, de relleno (el arnés). El versículo del día viene de
 * RVR1960 («Juan»); el favorito se guarda con el canónico («John»).
 */
import {home, flush, toast} from './helpers/homeHarness';
import {render, screen, fireEvent} from '@testing-library/react-native';

jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('onMount'),
);
// La tarjeta real: lo que se prueba.
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial({VerseOfDayCard: 'real'}),
);
jest.mock('@hooks/useTheme', () =>
  require('./helpers/homeHarness').fakeTheme(),
);
jest.mock('@context/ReadingProgressContext', () =>
  require('./helpers/homeHarness').fakeReadingProgress(),
);
jest.mock('@context/CustomPlansContext', () =>
  require('./helpers/homeHarness').fakeCustomPlans(),
);
jest.mock('@lib/sync', () => ({
  ...jest.requireActual('@lib/sync'),
  getSyncEngine: () => null,
}));

import HomeScreen from '../app/(tabs)/index';
import {FavoritesProvider} from '../src/context/FavoritesContext';

const t = home.t;
const homeToast = toast();

function heart(): 'añadir' | 'quitar' | null {
  if (screen.queryByLabelText(t.verse.addFavorite)) return 'añadir';
  if (screen.queryByLabelText(t.verse.removeFavorite)) return 'quitar';
  return null;
}
const john316 = () =>
  home.data.favorites.filter(
    f => f.book === 'John' && f.chapter === 3 && f.verse === 16,
  ).length;

beforeEach(() => {
  homeToast.info.mockClear();
});

/** John 3:16 already a favorite, with what the user wrote on it. */
function seedJohn316(extra: Record<string, unknown> = {}) {
  home.data.favorites = [
    {
      id: 'fav_1',
      verseId: 'John_3_16',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera',
      category: 'worship',
      rating: 5,
      tags: [],
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    },
  ];
}

describe('R9-658 — quitar desde el corazón de Home', () => {
  it('con nota (la etiqueta de un marcador) y colección: pregunta, y solo «Eliminar» quita', async () => {
    seedJohn316({note: 'mi etiqueta del marcador', tags: ['Promesas']});
    render(
      <FavoritesProvider>
        <HomeScreen />
      </FavoritesProvider>,
    );
    await flush();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await flush();
    // Todavía no se quitó nada.
    expect(john316()).toBe(1);
    const message = screen.getByText(new RegExp(t.favorites.deleteMessage));
    expect(message.props.children).toContain('mi etiqueta del marcador');
    expect(message.props.children).toContain('Promesas');

    fireEvent.press(screen.getByText(t.delete));
    await flush();
    expect({corazon: heart(), favoritos: john316()}).toEqual({
      corazon: 'añadir',
      favoritos: 0,
    });
    expect(homeToast.info).toHaveBeenCalledWith(t.verse.removedFromFavorites);
  });

  it('«Cancelar» lo deja, y el corazón sigue respondiendo después', async () => {
    seedJohn316({note: 'mi etiqueta del marcador'});
    render(
      <FavoritesProvider>
        <HomeScreen />
      </FavoritesProvider>,
    );
    await flush();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await flush();
    fireEvent.press(screen.getByText(t.cancel));
    await flush();
    expect({corazon: heart(), favoritos: john316()}).toEqual({
      corazon: 'quitar',
      favoritos: 1,
    });

    // The guard was not left held: the heart asks again.
    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await flush();
    expect(
      screen.getByText(new RegExp(t.favorites.deleteMessage)),
    ).toBeTruthy();
  });

  it('sin nota ni colecciones: un toque quita y avisa con el toast', async () => {
    seedJohn316();
    render(
      <FavoritesProvider>
        <HomeScreen />
      </FavoritesProvider>,
    );
    await flush();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await flush();
    expect(john316()).toBe(0);
    expect(homeToast.info).toHaveBeenCalledWith(t.verse.removedFromFavorites);
    expect(screen.queryByText(t.delete)).toBeNull();
  });
});

it('un versículo del día que ya es favorito: el corazón lo dice («Quitar de favoritos»)', async () => {
  home.data.favorites = [
    {
      id: 'fav_1',
      verseId: 'John_3_16',
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera',
      category: 'worship',
      rating: 5,
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  render(
    <FavoritesProvider>
      <HomeScreen />
    </FavoritesProvider>,
  );
  await flush();
  expect(heart()).toBe('quitar');
});

it('dos toques: agrega y después quita de verdad (el corazón y Favoritos dicen lo mismo)', async () => {
  render(
    <FavoritesProvider>
      <HomeScreen />
    </FavoritesProvider>,
  );
  await flush();
  expect(heart()).toBe('añadir');

  fireEvent.press(screen.getByLabelText(t.verse.addFavorite));
  await flush();
  expect({corazon: heart(), favoritos: john316()}).toEqual({
    corazon: 'quitar',
    favoritos: 1,
  });

  fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
  await flush();
  expect({corazon: heart(), favoritos: john316()}).toEqual({
    corazon: 'añadir',
    favoritos: 0,
  });
});
