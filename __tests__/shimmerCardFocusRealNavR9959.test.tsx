/**
 * R9-959 / R9-954 — the glow of `ShimmerCard` and the streak pulse of
 * `StatsCard` stop when their screen loses focus, with the REAL navigation.
 *
 * `homeAnimationsPauseR9959` mounts the real Home but simulates
 * `useFocusEffect`, so `useScreenFocused` is never run against expo-router.
 * Here the focus machinery is real (`renderRouter`): a root `Stack` with the
 * `(tabs)` group and a `features/*` route pushed on top, and a `Tabs` like
 * `app/(tabs)/_layout.tsx` with Home first, another tab and the reader as a
 * hidden tab (`href: null`) of the same navigator. Three ways Home stops being
 * seen: the reader opened (the R9-954 case), a `features/*` screen pushed on
 * the root stack (the parent blurs, not Home's own navigator), and another
 * tab. Home is a stand-in with real cards.
 *
 * Reanimated: one shared value per card instance (the stock mock makes a new
 * one on every render, which re-runs an effect keyed on it and would hide a
 * missing dependency); `withRepeat(…, -1)` leaves a marked value (an endless
 * animation on it), and each start records the value it starts from (the
 * glow goes back and forth between that value and 0.6). Spied on the module
 * object, not `jest.mock`: `expo-router/testing-library` mocks Reanimated
 * again when imported, and that one wins over a `jest.mock` in this file.
 */
import React from 'react';
import {Animated, Text, View} from 'react-native';
import {act} from '@testing-library/react-native';
import {renderRouter, screen} from 'expo-router/testing-library';
import {Stack, Tabs, router} from 'expo-router';
import * as Reanimated from 'react-native-reanimated';

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
// eslint-disable-next-line no-var
var mockReducedMotion = false;
jest.mock('@hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockReducedMotion,
  default: () => mockReducedMotion,
}));

import {ShimmerCard} from '../src/components/celestial/ShimmerEffect';
import StatsCard from '../src/components/celestial/StatsCard';
import {ThemeProvider} from '../src/hooks/useTheme';

const CARDS = 3;

function RootLayout() {
  return (
    <ThemeProvider>
      <Stack screenOptions={{headerShown: false}} />
    </ThemeProvider>
  );
}
function TabsLayout() {
  return (
    <Tabs screenOptions={{headerShown: false}}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="bible" />
      <Tabs.Screen name="verse/[book]/[chapter]" options={{href: null}} />
    </Tabs>
  );
}
// A card that shows up later (as «Continuar leyendo» when its data arrives),
// possibly while Home is covered.
let extraOn = false;
const extraSubs = new Set<() => void>();
function setExtra(on: boolean) {
  extraOn = on;
  extraSubs.forEach(notify => notify());
}
function useExtra() {
  return React.useSyncExternalStore(
    notify => {
      extraSubs.add(notify);
      return () => extraSubs.delete(notify);
    },
    () => extraOn,
  );
}
function Home() {
  const extra = useExtra();
  return (
    <View>
      <Text>inicio</Text>
      {extra && (
        <ShimmerCard shimmerEnabled={false}>
          <Text>tarjeta tardía</Text>
        </ShimmerCard>
      )}
      <StatsCard icon="flame" value={3} label="racha" pulse />
      {Array.from({length: CARDS}, (_, i) => (
        <ShimmerCard key={i} shimmerEnabled={false}>
          <Text>{`tarjeta ${i}`}</Text>
        </ShimmerCard>
      ))}
    </View>
  );
}
const routes = () =>
  ({
    _layout: RootLayout,
    '(tabs)/_layout': TabsLayout,
    '(tabs)/index': Home,
    '(tabs)/bible': () => <Text>biblia</Text>,
    '(tabs)/verse/[book]/[chapter]': () => <Text>lector</Text>,
    'features/x': () => <Text>otra pantalla</Text>,
  }) as never;

type SV = {value: unknown; init: unknown; starts: unknown[]};
let mockShared: SV[] = [];
const isEndless = (v: unknown) =>
  typeof v === 'object' && v !== null && 'mockEndless' in v;
// The glow of each card starts at 0.3; the sweep of its inner `ShimmerEffect`
// (off on Home, `shimmerEnabled={false}`) has a shared value of its own.
const glows = () => mockShared.filter(sv => sv.init === 0.3);

function spyReanimated() {
  const R = Reanimated as unknown as Record<string, unknown>;
  return [
    jest.spyOn(Reanimated, 'useSharedValue').mockImplementation(((
      init: unknown,
    ) => {
      const ref = React.useRef<SV | null>(null);
      if (ref.current === null) {
        let current = init;
        const sv: SV = {
          init,
          starts: [],
          get value() {
            return current;
          },
          set value(next: unknown) {
            if (isEndless(next)) sv.starts.push(current);
            current = next;
          },
        };
        ref.current = sv;
        mockShared.push(sv);
      }
      return ref.current;
    }) as never),
    jest
      .spyOn(
        R as {withRepeat: (a: unknown, n?: number) => unknown},
        'withRepeat',
      )
      .mockImplementation((animation: unknown, reps = 2) =>
        reps <= 0 ? {mockEndless: true, animation} : animation,
      ),
    // Stops where it is (somewhere in the loop), as the real one.
    jest
      .spyOn(R as {cancelAnimation: (sv: SV) => void}, 'cancelAnimation')
      .mockImplementation((sv: SV) => {
        if (isEndless(sv.value)) sv.value = 0.45;
      }),
  ];
}
const endlessNow = () => mockShared.filter(sv => isEndless(sv.value)).length;

let loops: {running: boolean}[] = [];
let loopSpy: jest.SpyInstance;
let reanimatedSpies: jest.SpyInstance[] = [];
const runningLoops = () => loops.filter(l => l.running).length;

async function turns(n: number) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      jest.advanceTimersByTime(50);
      await Promise.resolve();
    });
  }
}
async function go(to: () => void) {
  act(to);
  await turns(10);
}

/** On Home and seen: every glow and the pulse loop. */
function expectRunning() {
  expect(screen.getByText('inicio')).toBeTruthy();
  expect(glows()).toHaveLength(CARDS);
  expect(endlessNow()).toBe(CARDS);
  expect(runningLoops()).toBe(1);
}
/** Home not seen: nothing endless, each glow still at 0.3. */
function expectStill() {
  expect(endlessNow()).toBe(0);
  expect(runningLoops()).toBe(0);
  expect(glows().map(sv => sv.value)).toEqual(glows().map(() => 0.3));
}

beforeEach(() => {
  mockShared = [];
  extraOn = false;
  extraSubs.clear();
  mockReducedMotion = false;
  loops = [];
  reanimatedSpies = spyReanimated();
  loopSpy = jest.spyOn(Animated, 'loop').mockImplementation(() => {
    const loop = {
      running: false,
      start: () => {
        loop.running = true;
      },
      stop: () => {
        loop.running = false;
      },
      reset: () => {
        loop.running = false;
      },
    };
    loops.push(loop);
    return loop as unknown as Animated.CompositeAnimation;
  });
});
afterEach(() => {
  loopSpy.mockRestore();
  reanimatedSpies.forEach(spy => spy.mockRestore());
});

describe('R9-959 — con la navegación real, Inicio sin foco no anima', () => {
  it('el lector abierto (pestaña oculta del mismo Tabs): quieto; al volver, en bucle desde 0,3', async () => {
    renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expectRunning();

    await go(() => router.push('/verse/Salmos/23' as never));
    expect(screen.getByText('lector')).toBeTruthy();
    expectStill();

    await go(() => router.back());
    expectRunning();
    // Each glow starts from 0.3 both times: the same 0.3 ↔ 0.6 as before.
    expect(glows().map(sv => sv.starts)).toEqual(glows().map(() => [0.3, 0.3]));
  }, 120000);

  it('una pantalla de features empujada en el Stack raíz (blur del padre): quieto; al volver, en bucle', async () => {
    renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expectRunning();

    await go(() => router.push('/features/x' as never));
    expect(screen.getByText('otra pantalla')).toBeTruthy();
    expectStill();

    await go(() => router.back());
    expectRunning();
  }, 120000);

  it('otra pestaña: quieto; al volver a Inicio, en bucle (dos vueltas)', async () => {
    renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expectRunning();
    for (let round = 0; round < 2; round++) {
      await go(() => router.navigate('/bible' as never));
      expect(screen.getByText('biblia')).toBeTruthy();
      expectStill();
      await go(() => router.navigate('/' as never));
      expectRunning();
    }
  }, 120000);

  it('sin foco el brillo sigue dibujado (se pausa, no se oculta)', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    const glowViews = () =>
      r
        .UNSAFE_queryAllByType(ShimmerCard)
        .filter(
          card =>
            card.findAll(
              n =>
                typeof n.type !== 'string' &&
                JSON.stringify(n.props.style ?? null).includes('"bottom":-5'),
            ).length,
        ).length;
    expect(glowViews()).toBe(CARDS);
    await go(() => router.push('/verse/Salmos/23' as never));
    expect(glowViews()).toBe(CARDS);
  }, 120000);

  it('con reducir animaciones, nada en bucle con o sin foco', async () => {
    mockReducedMotion = true;
    renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expect(glows()).toHaveLength(CARDS);
    expect(endlessNow()).toBe(0);
    expect(runningLoops()).toBe(0);
    await go(() => router.push('/verse/Salmos/23' as never));
    await go(() => router.back());
    expect(endlessNow()).toBe(0);
    expect(runningLoops()).toBe(0);
    expect(glows().map(sv => sv.value)).toEqual(glows().map(() => 0.3));
  }, 120000);

  it('una tarjeta que se monta con Inicio tapada no arranca su brillo hasta volver', async () => {
    renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expectRunning();
    await go(() => router.push('/verse/Salmos/23' as never));
    await go(() => setExtra(true));
    expect(glows()).toHaveLength(CARDS + 1);
    expect(endlessNow()).toBe(0);
    await go(() => router.back());
    expect(endlessNow()).toBe(CARDS + 1);
  }, 120000);

  it('al desmontar con Inicio a la vista, ningún brillo queda en bucle', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await turns(10);
    expectRunning();
    r.unmount();
    expect(endlessNow()).toBe(0);
    expect(runningLoops()).toBe(0);
  }, 120000);
});
