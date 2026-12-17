/**
 * El barrido de `ShimmerEffect` se cancela cuando `enabled` pasa a `false`.
 *
 * Con `enabled` verdadero, `ShimmerEffect` pone en su valor del barrido
 * (`translateX`) un `withRepeat(…, -1)`. Hasta ahora, si `enabled` pasaba a
 * `false`, el efecto no hacía nada: la franja dejaba de dibujarse, pero el
 * bucle seguía en el valor compartido (en el aparato, un bucle de Reanimated
 * vivo es un commit de Fabric por cuadro, como el brillo de R9-959). Hoy
 * nadie lo usa así (Inicio monta cada `ShimmerCard` con
 * `shimmerEnabled={false}`), así que es un defecto latente.
 *
 * Lo REAL: `ShimmerEffect` y el `ThemeProvider`. Reanimated: un valor
 * compartido por instancia (el mock de serie crea uno nuevo en cada render,
 * lo que repite un efecto que depende de él); `withRepeat(…, -1)` deja un
 * valor marcado (una animación infinita en ese valor); `cancelAnimation` lo
 * detiene donde está. Como Reanimated 4.5.1, `useSharedValue` cancela su
 * valor al desmontar (`src/hook/useSharedValue.ts`): por eso el caso de
 * desmontar pasa también sin el arreglo (ver el informe D22). No medible
 * acá: los commits por cuadro en el aparato.
 */
import {render, act} from '@testing-library/react-native';
import {Dimensions, Text} from 'react-native';

// eslint-disable-next-line no-var
var mockShared: {value: unknown}[] = [];
jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const actual = require('react-native-reanimated/mock');
  const endless = (v: unknown) =>
    typeof v === 'object' && v !== null && 'mockEndless' in v;
  // Stops where it is (somewhere in the loop), as the real one.
  const cancelAnimation = (sv: {value: unknown}) => {
    if (endless(sv.value)) sv.value = 12.5;
  };
  return {
    ...actual,
    useSharedValue: (init: unknown) => {
      const ref = React.useRef(null);
      if (ref.current === null) {
        ref.current = actual.useSharedValue(init);
        mockShared.push(ref.current);
      }
      const sv = ref.current;
      // Reanimated 4.5.1: the shared value cancels its animation on unmount.
      React.useEffect(() => () => cancelAnimation(sv), [sv]);
      return sv;
    },
    withRepeat: (animation: unknown, reps = 2) =>
      reps <= 0 ? {mockEndless: true, animation} : animation,
    cancelAnimation,
  };
});
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

import {ShimmerEffect} from '../src/components/celestial/ShimmerEffect';
import {ThemeProvider} from '../src/hooks/useTheme';

const SCREEN_WIDTH = Dimensions.get('window').width;
const isEndless = (v: unknown) =>
  typeof v === 'object' && v !== null && 'mockEndless' in v;
/** The shared values that hold an endless animation now. */
const endlessNow = () => mockShared.filter(sv => isEndless(sv.value));

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

function Sweep({enabled}: {enabled: boolean}) {
  return (
    <ThemeProvider>
      <ShimmerEffect enabled={enabled} duration={4000} delay={1000}>
        <Text>tarjeta</Text>
      </ShimmerEffect>
    </ThemeProvider>
  );
}

async function mount(enabled: boolean) {
  const r = render(<Sweep enabled={enabled} />);
  await flush();
  // The sweep is the only shared value under the tree.
  expect(mockShared).toHaveLength(1);
  return {r, sweep: mockShared[0]};
}

async function setEnabled(r: ReturnType<typeof render>, enabled: boolean) {
  r.rerender(<Sweep enabled={enabled} />);
  await flush();
}

beforeEach(() => {
  mockShared = [];
});

describe('ShimmerEffect — el barrido se cancela cuando se apaga', () => {
  it('encendido: el barrido en bucle, como hasta ahora', async () => {
    const {r, sweep} = await mount(true);
    expect(isEndless(sweep.value)).toBe(true);
    r.unmount();
  });

  it('de encendido a apagado: ninguna animación infinita y el barrido en reposo', async () => {
    const {r, sweep} = await mount(true);
    expect(endlessNow()).toHaveLength(1);

    await setEnabled(r, false);
    expect(endlessNow()).toHaveLength(0);
    // At rest, off the card to the left: where it starts on mount.
    expect(sweep.value).toBe(-SCREEN_WIDTH);
    r.unmount();
  });

  it('apagado desde el montaje: nada en bucle', async () => {
    const {r, sweep} = await mount(false);
    expect(endlessNow()).toHaveLength(0);
    expect(sweep.value).toBe(-SCREEN_WIDTH);
    r.unmount();
  });

  it('de vuelta a encendido arranca de nuevo, y se vuelve a parar', async () => {
    const {r, sweep} = await mount(true);
    for (let round = 0; round < 2; round++) {
      await setEnabled(r, false);
      expect(endlessNow()).toHaveLength(0);
      expect(sweep.value).toBe(-SCREEN_WIDTH);
      await setEnabled(r, true);
      expect(endlessNow()).toHaveLength(1);
      expect(isEndless(sweep.value)).toBe(true);
    }
    r.unmount();
  });

  it('al desmontar encendido: ninguna animación infinita queda activa', async () => {
    const {r, sweep} = await mount(true);
    expect(isEndless(sweep.value)).toBe(true);
    r.unmount();
    expect(endlessNow()).toHaveLength(0);
  });
});
