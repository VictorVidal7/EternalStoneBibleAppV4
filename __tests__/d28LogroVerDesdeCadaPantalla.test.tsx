/**
 * D28 (revisor de la S237c) — «Ver» del aviso de logro lleva a la pestaña
 * Logros desde TODAS las pantallas que avisan.
 *
 * `router.dismissTo('/(tabs)/achievements')` (R9-848) sirve desde una
 * pantalla de la pila raíz (Lectio, rutas, niños, profecías: `app/features/*`):
 * cierra esa pantalla y cae en Logros del `(tabs)` de abajo. Pero el lector y
 * la búsqueda SON pestañas (ocultas, `href: null`, dentro del mismo `Tabs`):
 * ahí la acción `POP_TO` va al navegador de pestañas, que no la conoce, y
 * react-navigation la da por atendida sin cambiar nada. «Ver» no hacía nada.
 *
 * Lo REAL: el router (renderRouter con las pestañas y la pila raíz como en
 * la app), el ToastProvider, el Toast y AchievementNotifications. Lo
 * sustituido: tema, idioma, iconos, hápticos y la cola de ServicesContext.
 */
import {Text} from 'react-native';
import {Stack, Tabs, router} from 'expo-router';
import {
  renderRouter,
  act,
  fireEvent,
  screen,
} from 'expo-router/testing-library';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-blur', () => {
  const {View: RNView} = require('react-native');
  return {BlurView: RNView};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
const mockTheme = {
  colors: new Proxy({}, {get: () => '#123456'}),
  isDark: true,
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
// La cola de ServicesContext en su forma mínima (agregar / vaciar).
jest.mock('../src/context/ServicesContext', () => {
  const R = require('react');
  const Ctx = R.createContext(null);
  const mockServices: {notify: null | ((a: unknown[]) => void)} = {
    notify: null,
  };
  function MockServicesProvider({children}: {children: React.ReactNode}) {
    const [list, setList] = R.useState([]);
    const notify = R.useCallback(
      (a: unknown[]) => setList((p: unknown[]) => [...p, ...a]),
      [],
    );
    mockServices.notify = notify;
    const clear = R.useCallback(() => setList([]), []);
    const value = R.useMemo(
      () => ({
        newAchievements: list,
        notifyAchievements: notify,
        clearNewAchievements: clear,
      }),
      [list, notify, clear],
    );
    return R.createElement(Ctx.Provider, {value}, children);
  }
  return {
    useServices: () => R.useContext(Ctx),
    MockServicesProvider,
    mockServices,
  };
});

import {ToastProvider} from '../src/context/ToastContext';
import {AchievementNotifications} from '../src/components/AchievementNotifications';
import {ACHIEVEMENT_DEFINITIONS} from '../src/lib/achievements/definitions';

const {MockServicesProvider, mockServices} = jest.requireMock(
  '../src/context/ServicesContext',
);
const S = (name: string) =>
  function Stub() {
    return <Text>{name}</Text>;
  };
// Como app/_layout.tsx: el ToastProvider envuelve la pila raíz y, como
// hermano después de ella, <AchievementNotifications />.
function routes() {
  return {
    _layout: () => (
      <MockServicesProvider>
        <ToastProvider>
          <Stack screenOptions={{headerShown: false}}>
            <Stack.Screen name="(tabs)" />
          </Stack>
          <AchievementNotifications />
        </ToastProvider>
      </MockServicesProvider>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="achievements" />
        <Tabs.Screen name="search" />
        <Tabs.Screen name="verse/[book]/[chapter]" options={{href: null}} />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/achievements': S('achievements'),
    '(tabs)/search': S('search'),
    '(tabs)/verse/[book]/[chapter]': S('reader'),
    'features/lectio': S('lectio'),
  };
}
type R = ReturnType<typeof renderRouter>;
type Nav = {index: number; routes: {name: string; state?: Nav}[]};
const rootNav = (r: R) =>
  (r.getRouterState()?.routes?.[0] as {state?: Nav})?.state;
const rootStack = (r: R) => (rootNav(r)?.routes ?? []).map(x => x.name);
const focusedTab = (r: R) => {
  const root = rootNav(r)!;
  const t = root.routes[root.index].state;
  return t ? t.routes[t.index].name : null;
};
async function drain() {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
const unlocked = (id: string) => {
  const def = ACHIEVEMENT_DEFINITIONS.find(a => a.id === id)!;
  return {...def, currentProgress: def.requirement, isUnlocked: true};
};

async function noticeThenView(r: R) {
  await act(async () => mockServices.notify([unlocked('verses_10')]));
  await drain();
  await act(async () => fireEvent.press(screen.getByText('Ver')));
  await drain();
}

describe('D28 — «Ver» del aviso de logro', () => {
  test('desde el lector (una pestaña oculta): va a Logros; atrás vuelve al lector', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await act(async () => router.navigate('/verse/Juan/3'));
    await drain();
    expect(focusedTab(r)).toBe('verse/[book]/[chapter]');
    await noticeThenView(r);
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('achievements');
    await act(async () => router.back());
    await drain();
    expect(focusedTab(r)).toBe('verse/[book]/[chapter]');
  });

  test('desde la búsqueda (una pestaña): va a Logros', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await act(async () => router.navigate('/search'));
    await drain();
    await noticeThenView(r);
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('achievements');
  });

  test('desde Lectio (pila raíz, abierto desde el lector): cierra Lectio, un solo (tabs), en Logros; atrás, el lector', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await act(async () => router.navigate('/verse/Juan/3'));
    await drain();
    await act(async () => router.push('/features/lectio'));
    await drain();
    expect(rootStack(r)).toEqual(['(tabs)', 'features/lectio']);
    await noticeThenView(r);
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('achievements');
    await act(async () => router.back());
    await drain();
    expect(focusedTab(r)).toBe('verse/[book]/[chapter]');
  });
});
