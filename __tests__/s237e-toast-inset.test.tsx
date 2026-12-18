/**
 * S237e (decisión de Victor en la 237d, CONTINUAR §7.3) — los toasts de
 * arriba bajo la barra de estado, con el inset REAL.
 *
 * Antes, en Android, `top: 20` fijo: con `edgeToEdgeEnabled` la ventana
 * empieza en el borde de la pantalla, y un toast a 20 dp quedaba encima de la
 * barra de estado (24-48 dp según el teléfono). Ahora, el inset de arriba del
 * `SafeAreaProvider` (el de expo-router) más un respiro. Sin provider (no
 * pasa en la app; sí en pruebas que montan el `ToastProvider` solo), el 20 de
 * antes. iOS no cambia (60; no se puede medir aquí).
 *
 * Jest no mide la pantalla: esto fija el `top` que llega al estilo. Que quede
 * bajo la barra, en claro y oscuro y a letra 2,0, se mira en el AVD.
 */
import {Platform, StyleSheet, View} from 'react-native';
import {render} from '@testing-library/react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import {Toast} from '../src/components/Toast';

jest.mock('expo-blur', () => {
  const {View: RNView} = require('react-native');
  return {BlurView: RNView};
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

const realOS = Platform.OS;
function setOS(os: 'ios' | 'android' | 'web') {
  Object.defineProperty(Platform, 'OS', {value: os, configurable: true});
}
afterEach(() => setOS(realOS as 'ios' | 'android'));

const metrics = (top: number) => ({
  frame: {x: 0, y: 0, width: 360, height: 800},
  insets: {top, left: 0, right: 0, bottom: 0},
});

function toastTop(r: ReturnType<typeof render>) {
  const tops = r
    .UNSAFE_getAllByType(View)
    .map(n => StyleSheet.flatten(n.props.style)?.top)
    .filter((v): v is number => typeof v === 'number');
  if (tops.length === 0) throw new Error('el toast no tiene top');
  return tops[0];
}

const toast = (
  <Toast visible message="hola" position="top" onDismiss={() => {}} />
);

describe('S237e — el toast de arriba bajo la barra de estado', () => {
  test.each([48, 24, 0])(
    'Android con inset %i: el toast empieza bajo la barra (inset + 8)',
    top => {
      setOS('android');
      const r = render(
        <SafeAreaProvider initialMetrics={metrics(top)}>
          {toast}
        </SafeAreaProvider>,
      );
      expect(toastTop(r)).toBe(top + 8);
    },
  );

  test('Android sin provider: el 20 de antes', () => {
    setOS('android');
    const r = render(toast);
    expect(toastTop(r)).toBe(20);
  });

  test('web: 20, como antes (el inset es solo de Android)', () => {
    setOS('web');
    const r = render(
      <SafeAreaProvider initialMetrics={metrics(0)}>{toast}</SafeAreaProvider>,
    );
    expect(toastTop(r)).toBe(20);
  });

  test('iOS: 60, como antes', () => {
    setOS('ios');
    const r = render(
      <SafeAreaProvider initialMetrics={metrics(47)}>{toast}</SafeAreaProvider>,
    );
    expect(toastTop(r)).toBe(60);
  });
});
