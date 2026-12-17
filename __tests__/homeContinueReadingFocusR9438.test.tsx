/**
 * R9-438 — al volver a Inicio, «Continuar leyendo» mostraba el % del capítulo
 * de cuando se montó la pantalla. El `useFocusEffect` de Home corre, en cada
 * foco, el `loadHomeData` del último render en que cambiaron sus dependencias
 * (versión, servicios), con el `getChapterProgress` de ESE render, que cierra
 * sobre el `progress` de entonces: la referencia (de la base) se refrescaba y
 * el % no.
 *
 * Lo REAL: la pantalla de Inicio y el `ReadingProgressProvider` (con el
 * AsyncStorage simulado de `jest.setup.js`). Un consumidor del mismo provider
 * hace de lector (escribe el % con `updateChapterProgress`, como el lector).
 * El foco: el modelo 'lastEffect' del arnés (`helpers/homeHarness`) llama al
 * callback del último efecto, como react-navigation (la forma de la sonda
 * S119-homeFoco). Lo demás de Home, de relleno (el arnés).
 */
import {home, flush, refocusAll} from './helpers/homeHarness';
import {render, screen, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// La forma de @react-navigation/native: un efecto por identidad del
// callback; el foco (`refocusAll`) llama, en cada useFocusEffect, al
// callback guardado por su último efecto.
jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('lastEffect'),
);
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial(),
);
jest.mock('@hooks/useTheme', () =>
  require('./helpers/homeHarness').fakeTheme(),
);
jest.mock('@context/CustomPlansContext', () =>
  require('./helpers/homeHarness').fakeCustomPlans(),
);
jest.mock('@context/FavoritesContext', () =>
  require('./helpers/homeHarness').fakeFavorites(),
);

import HomeScreen from '../app/(tabs)/index';
import {
  ReadingProgressProvider,
  useReadingProgress,
  type ReadingProgressContextType,
} from '../src/context/ReadingProgressContext';

/** El lector, empujado sobre Inicio: escribe en el MISMO provider. */
const reader: {api: ReadingProgressContextType | null} = {api: null};
function ReaderStandIn() {
  reader.api = useReadingProgress();
  return null;
}

const textOf = (n: {props: {children?: unknown}}) =>
  ([] as unknown[]).concat(n.props.children).join('');
function card() {
  return {
    ref: screen.queryAllByText(/^Juan \d+:\d+$/).map(textOf),
    pct: screen.queryAllByText(/^\d+%$/).map(textOf),
  };
}
function mountHome() {
  return render(
    <ReadingProgressProvider>
      <HomeScreen />
      <ReaderStandIn />
    </ReadingProgressProvider>,
  );
}

beforeEach(async () => {
  await AsyncStorage.clear();
  reader.api = null;
  // Lo último leído según la base (lo que «Continuar leyendo» referencia).
  home.data.lastRead = {book: 'Juan', chapter: 2, verse: 1};
});

describe('R9-438 — «Continuar leyendo» al volver a Inicio', () => {
  it('leer Juan 3 al 40 % y volver: dice «Juan 3:1» y «40%»', async () => {
    const r = mountHome();
    await flush();
    expect(card()).toEqual({ref: ['Juan 2:1'], pct: ['0%']});

    // The user opens John 3 and reads to 40 %: the reader writes the provider
    // (and the disk), and the database records John 3 as the last read.
    await act(async () => {
      reader.api!.updateChapterProgress('Juan', '3', 40);
      home.data.lastRead = {book: 'Juan', chapter: 3, verse: 1};
    });
    await flush();
    // Control: the provider holds the new value (what the reader wrote).
    expect(reader.api!.getChapterProgress('Juan', '3')).toBe(40);

    // Back to Home: the focus.
    await act(async () => {
      refocusAll();
    });
    await flush();
    expect(card()).toEqual({ref: ['Juan 3:1'], pct: ['40%']});
    r.unmount();
  });

  // The same closure at cold start: the provider reads the disk AFTER Home's
  // first loadHomeData took its getChapterProgress (over the empty map).
  it('arranque en frío con el 40 % guardado: dice «40%»', async () => {
    await AsyncStorage.setItem(
      'readingProgress',
      JSON.stringify({John: {'3': 40}}),
    );
    home.data.lastRead = {book: 'Juan', chapter: 3, verse: 1};
    const r = mountHome();
    await flush();
    expect(card()).toEqual({ref: ['Juan 3:1'], pct: ['40%']});
    r.unmount();
  });
});
