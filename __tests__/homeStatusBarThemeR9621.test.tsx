/**
 * R9-621 — en Inicio, la barra de estado sigue al tema de la APP.
 *
 * Nadie fijaba el estilo de la barra de estado: la hora y los íconos salían
 * siempre blancos, y con el sistema claro el fondo de Inicio (el degradado
 * del tema de la app, blanco en claro) los tapaba (S172: blanco sobre
 * blanco). El lector ya tiene el suyo (según el tema de LECTURA, 6205499f);
 * Inicio monta el suyo solo mientras está enfocada, para que la pantalla de
 * encima mande en la suya.
 *
 * Lo REAL: la pantalla de Inicio y el `ThemeProvider` (el tema guardado en el
 * AsyncStorage simulado de `jest.setup.js`). El foco: el modelo 'blurs' del
 * arnés (`helpers/homeHarness`): corre el efecto al montar y guarda sus
 * limpiezas (un blur las corre todas). Lo demás de Inicio, de relleno (el
 * arnés). No medible acá: que Android pinte los íconos oscuros (emulador).
 */
import {flush, pendingBlurs, blurAll} from './helpers/homeHarness';
import {render} from '@testing-library/react-native';
import {StatusBar} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Focused on mount; a blur runs the cleanups of every focus effect.
jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('blurs'),
);
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial(),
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
import bibleDB from '@lib/database';
import {Skeleton} from '@components/SkeletonLoader';

/** Mounts Home under the real theme provider, the app theme saved. */
async function mountHome(appMode: 'light' | 'dark') {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@app_theme_mode', appMode);
  const r = render(
    <ThemeProvider>
      <HomeScreen />
    </ThemeProvider>,
  );
  await flush();
  return r;
}

const barStyles = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(StatusBar).map(b => b.props.barStyle);
/** The loading skeleton is on screen (the mocked Skeleton placeholders). */
const skeletons = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(Skeleton).length;

describe('R9-621 — la barra de estado de Inicio sigue al tema de la app', () => {
  it('tema claro (fondo blanco): íconos oscuros', async () => {
    const r = await mountHome('light');
    expect(skeletons(r)).toBe(0); // the main render, loaded
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('cargando (el esqueleto, R9-715), tema claro: íconos oscuros', async () => {
    // The data never arrives: Home stays on its loading skeleton, which is
    // its own render with its own `{statusBar}` (dropping it fails here).
    jest
      .mocked(bibleDB.initialize)
      .mockImplementationOnce(() => new Promise<void>(() => {}));
    const r = await mountHome('light');
    expect(skeletons(r)).toBeGreaterThan(0);
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('tema oscuro (fondo casi negro): íconos claros', async () => {
    const r = await mountHome('dark');
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('sin foco (una pantalla encima): Inicio no manda en la barra', async () => {
    const r = await mountHome('light');
    expect(barStyles(r)).toEqual(['dark-content']);
    expect(pendingBlurs()).toBeGreaterThan(0);
    await blurAll();
    await flush();
    expect(barStyles(r)).toEqual([]);
    r.unmount();
  });
});
