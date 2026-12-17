/**
 * R9-959 / R9-954 — Inicio deja de animar cuando no se ve.
 *
 * Inicio es la primera pestaña y queda montada debajo de todo (el lector es
 * otra pestaña oculta del mismo navegador). El brillo de cada `ShimmerCard`
 * (`withRepeat(withTiming(0.6), -1, true)`) seguía en bucle con Inicio
 * tapada: un commit de Fabric por cuadro (~59/s, S235 AVD-E), y con una nota
 * de 100 000+ caracteres una tecla perdía 1 024 veces la carrera contra ese
 * commit (SIGABRT `attempts < 1024`). El pulso de la racha (`StatsCard`,
 * `Animated.loop` con driver nativo) no hace commit, pero también seguía.
 *
 * Lo REAL: la pantalla de Inicio, `ShimmerCard`, `StatsCard` y el
 * `ThemeProvider`. Los dobles, del arnés (`helpers/homeHarness`). El foco:
 * el modelo 'navigation' (el efecto al enfocar y su limpieza al desenfocar,
 * como react-navigation; `setFocus` mueve el foco de toda la pantalla). Una
 * animación infinita de Reanimated es el valor que deja `withRepeat(…, -1)`
 * en un valor compartido (`endlessReanimated` lo marca; `cancelAnimation` lo
 * detiene donde está); una de `Animated`, un `Animated.loop` arrancado y no
 * detenido (`watchAnimatedLoops`). Lo demás de Inicio, de relleno. No medible
 * acá: los commits por cuadro y la CPU en el aparato (Perfetto).
 */
import {
  home,
  flush,
  setFocus,
  endlessNow,
  watchAnimatedLoops,
} from './helpers/homeHarness';
import {render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Focus and blur as react-navigation; `setFocus` moves it.
jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('navigation'),
);
// One shared value per instance; `withRepeat(…, -1)` marks it (`endlessNow`).
jest.mock('react-native-reanimated', () =>
  require('./helpers/homeHarness').endlessReanimated(),
);
jest.mock('@hooks/useReducedMotion', () =>
  require('./helpers/homeHarness').fakeReducedMotion(),
);
// The real cards: their endless loops are what is checked.
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial({
    StatsCard: 'real',
    ShimmerCard: 'real',
  }),
);
jest.mock('@context/ReadingProgressContext', () =>
  require('./helpers/homeHarness').fakeReadingProgress(),
);
jest.mock('@context/CustomPlansContext', () =>
  require('./helpers/homeHarness').fakeCustomPlans(),
);
jest.mock('@context/FavoritesContext', () =>
  require('./helpers/homeHarness').fakeFavorites(),
);

import HomeScreen from '../app/(tabs)/index';
import {ThemeProvider} from '../src/hooks/useTheme';
import {ShimmerCard} from '../src/components/celestial/ShimmerEffect';

// Every `Animated.loop` made under Home: how many run now.
const runningLoops = watchAnimatedLoops();

async function mountHome() {
  await AsyncStorage.clear();
  const r = render(
    <ThemeProvider>
      <HomeScreen />
    </ThemeProvider>,
  );
  await flush();
  return r;
}

beforeEach(() => {
  // A streak: the flame of the stats row pulses (StatsCard `pulse`).
  home.data.stats.currentStreak = 3;
});

describe('R9-959 — las animaciones de Inicio se pausan cuando Inicio no se ve', () => {
  it('enfocada: el brillo de cada tarjeta y el pulso de la racha, en bucle', async () => {
    const r = await mountHome();
    const cards = r.UNSAFE_queryAllByType(ShimmerCard).length;
    expect(cards).toBeGreaterThan(0);
    // One endless glow per card, and nothing else endless under Home.
    expect(endlessNow()).toHaveLength(cards);
    expect(runningLoops()).toBe(1);
    r.unmount();
  });

  it('desenfocada (otra pestaña o el lector encima): ninguna animación infinita activa, el brillo quieto en 0,3', async () => {
    const r = await mountHome();
    const glows = endlessNow();
    expect(glows.length).toBeGreaterThan(0);
    expect(runningLoops()).toBe(1);

    await setFocus(false);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    // The reduced-motion value: the card looks as it does on mount.
    expect(glows.map(sv => sv.value)).toEqual(glows.map(() => 0.3));
    r.unmount();
  });

  it('al volver a Inicio, arrancan de nuevo (y vuelven a pararse)', async () => {
    const r = await mountHome();
    const cards = r.UNSAFE_queryAllByType(ShimmerCard).length;
    for (let round = 0; round < 2; round++) {
      await setFocus(false);
      expect(endlessNow()).toHaveLength(0);
      expect(runningLoops()).toBe(0);
      await setFocus(true);
      expect(endlessNow()).toHaveLength(cards);
      expect(runningLoops()).toBe(1);
    }
    r.unmount();
  });

  it('con reducir animaciones, igual que antes: nada en bucle, con o sin foco', async () => {
    home.data.reducedMotion = true;
    const r = await mountHome();
    expect(r.UNSAFE_queryAllByType(ShimmerCard).length).toBeGreaterThan(0);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    await setFocus(false);
    await setFocus(true);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    r.unmount();
  });
});
