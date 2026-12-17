/**
 * S237e (revisor) — el respaldo de `Toast.tsx` cuando una prueba mockea
 * `react-native-safe-area-context` con una fábrica que NO trae
 * `SafeAreaInsetsContext` (así lo hacen ~230 archivos de `__tests__/`).
 *
 * `s237e-toast-inset.test.tsx` usa la librería real, así que nunca pasa por
 * el `?? createContext(null)`: romper ese respaldo (quitarlo, o darle un valor
 * por defecto no nulo) no la tumba. Esta sí: con el mock, el toast de arriba
 * en Android tiene que montar sin romperse y quedar en el 20 de antes, aunque
 * el `useSafeAreaInsets` mockeado diga otra cosa (el Toast no lo usa).
 */
import {Platform, StyleSheet, View} from 'react-native';
import {render} from '@testing-library/react-native';
import {Toast} from '../src/components/Toast';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 30, bottom: 0, left: 0, right: 0}),
  SafeAreaProvider: ({children}: {children: unknown}) => children,
}));
jest.mock('expo-blur', () => {
  const {View: RNView} = require('react-native');
  return {BlurView: RNView};
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

const realOS = Platform.OS;
afterEach(() =>
  Object.defineProperty(Platform, 'OS', {value: realOS, configurable: true}),
);

test('con la librería mockeada sin el contexto: monta y queda en 20', () => {
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  const r = render(
    <Toast visible message="hola" position="top" onDismiss={() => {}} />,
  );
  const tops = r
    .UNSAFE_getAllByType(View)
    .map(n => StyleSheet.flatten(n.props.style)?.top)
    .filter((v): v is number => typeof v === 'number');
  expect(tops[0]).toBe(20);
});
