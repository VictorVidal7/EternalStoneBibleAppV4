/**
 * R9-775 — a double tap on «Crear un devocional» in Ajustes → Funcionalidades
 * opens ONE devotional.
 *
 * The modal stays tappable while it slides shut and `router.push` is a PUSH,
 * so two taps stacked two devotional builders, each with its own draft state:
 * what was typed in one was overwritten when typing in the other. The real
 * FunctionalidadesSettings inside `(tabs)/settings` on `renderRouter` (the
 * app's root Stack over `(tabs)`); the devotional is a stub — what is measured
 * is the stack, read from the router state.
 */
import {Text} from 'react-native';
import {Stack, Tabs, router} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
} from 'expo-router/testing-library';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
  MaterialCommunityIcons: () => null,
}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
  },
}));
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {isDark: false, colors: mockColors};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));

const es = require('../src/i18n/translations').translations.es;
const Funcionalidades =
  require('../src/components/settings/FunctionalidadesSettings').default;
const S = (name: string) =>
  function Stub() {
    return <Text>{name}</Text>;
  };
function routes() {
  return {
    _layout: () => (
      <Stack screenOptions={{headerShown: false}}>
        <Stack.Screen name="(tabs)" />
      </Stack>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="settings" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/settings': Funcionalidades,
    'features/devotional/index': S('devocional'),
    'features/together/index': S('together'),
    'features/widgets': S('widgets'),
  };
}
type R = ReturnType<typeof renderRouter>;
const rootStack = (r: R) =>
  (
    (r.getRouterState()?.routes?.[0] as {state?: {routes: {name: string}[]}})
      ?.state?.routes ?? []
  ).map(x => x.name);
const DEV = 'features/devotional/index';
async function drain() {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
async function openModal() {
  await act(async () =>
    fireEvent.press(screen.getByLabelText(es.settingsV51.entryTitle)),
  );
}
const devRow = () => screen.getByLabelText(es.devotionalBuilder.entryTitle);

describe('R9-775 — Funcionalidades opens one devotional', () => {
  test('control: one tap, one devotional', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('a double tap on the row stacks one devotional, not two', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await openModal();
    const row = devRow();
    await act(async () => {
      fireEvent.press(row);
      fireEvent.press(row);
    });
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('back to Ajustes and reopening the modal: the row opens it again', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    await act(async () => router.back());
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)']);
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  // A devotional already open lower in the stack: a screen above it that
  // pushes a tab (prep's «go to settings» is `router.push('/(tabs)/settings')`,
  // reachable from a study-shared link) leaves a second `(tabs)` on top, and
  // the row pushed a second devotional over it.
  test('a devotional open lower in the stack: the row pops back to it, no second one', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    await act(async () => router.push('/features/together'));
    await drain();
    await act(async () => router.push('/(tabs)/settings' as never));
    await drain();
    expect(rootStack(r)).toEqual([
      '(tabs)',
      DEV,
      'features/together/index',
      '(tabs)',
    ]);
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    expect(rootStack(r).filter(n => n === DEV)).toHaveLength(1);
    expect(rootStack(r)).toEqual(['(tabs)', DEV]);
  });

  test('the other rows still push over an open devotional', async () => {
    const r = renderRouter(routes(), {initialUrl: '/settings'});
    await openModal();
    await act(async () => fireEvent.press(devRow()));
    await drain();
    await act(async () => router.push('/(tabs)/settings' as never));
    await drain();
    await openModal();
    await act(async () =>
      fireEvent.press(screen.getByLabelText(es.together.enterCode)),
    );
    await drain();
    expect(rootStack(r)).toEqual([
      '(tabs)',
      DEV,
      '(tabs)',
      'features/together/index',
    ]);
  });
});
