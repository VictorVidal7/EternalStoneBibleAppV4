/**
 * R9-715 — `ThemedStatusBar`, the status bar of a light screen.
 *
 * Lo REAL: el componente y el `ThemeProvider` (el tema guardado en el
 * AsyncStorage simulado de `jest.setup.js`), y una pantalla real que lo monta
 * (Widgets). El foco: el mock corre el efecto al montar y guarda sus
 * limpiezas (un blur las corre todas), como en homeStatusBarThemeR9621.
 * No medible acá: que Android pinte los íconos (emulador).
 */
import {render, act} from '@testing-library/react-native';
import {StatusBar} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// eslint-disable-next-line no-var
var mockBlurs: (() => void)[] = [];
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    // Focused on mount; `mockBlurs` holds the cleanups, as a blur runs them.
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        if (cleanup) mockBlurs.push(cleanup);
        return cleanup;
      }, [cb]);
    },
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({haptics: {tap: jest.fn()}}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));
// The widget preview reads the verse from SQLite: not what is under test.
jest.mock('../src/widgets/VerseWidget', () => ({VerseWidget: () => null}));

import {ThemedStatusBar} from '../src/components/ThemedStatusBar';
import {WidgetsDemoScreen} from '../src/screens/WidgetsDemoScreen';
import {ThemeProvider} from '../src/hooks/useTheme';

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

async function mount(appMode: 'light' | 'dark', el: React.ReactElement) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@app_theme_mode', appMode);
  const r = render(<ThemeProvider>{el}</ThemeProvider>);
  await flush();
  return r;
}

const barStyles = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(StatusBar).map(b => b.props.barStyle);

beforeEach(() => {
  mockBlurs = [];
});

describe('R9-715 — ThemedStatusBar', () => {
  it('tema claro: íconos oscuros', async () => {
    const r = await mount('light', <ThemedStatusBar />);
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('tema oscuro: íconos claros', async () => {
    const r = await mount('dark', <ThemedStatusBar />);
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('fondo oscuro propio (el escenario del púlpito), tema claro: íconos claros', async () => {
    const r = await mount('light', <ThemedStatusBar darkBackground />);
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('sin foco (otra pantalla encima): no manda en la barra', async () => {
    const r = await mount('light', <ThemedStatusBar />);
    expect(barStyles(r)).toEqual(['dark-content']);
    await act(async () => {
      mockBlurs.splice(0).forEach(blur => blur());
    });
    await flush();
    expect(barStyles(r)).toEqual([]);
    r.unmount();
  });

  it('una pantalla real (Widgets, fondo colors.background), tema claro: íconos oscuros', async () => {
    const r = await mount('light', <WidgetsDemoScreen />);
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });
});
