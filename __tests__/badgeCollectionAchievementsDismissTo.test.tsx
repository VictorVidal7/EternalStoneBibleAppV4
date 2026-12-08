/**
 * R9-848 — «Ver todos los logros» de la colección de insignias hacía
 * `router.push('/(tabs)/achievements')`. La colección vive en la pila raíz
 * (`app/features/badges.tsx`), así que el push apilaba un SEGUNDO `(tabs)`
 * encima: `[(tabs), features/badges, (tabs)]`. Con `router.dismissTo` cierra
 * la colección y cae en la pestaña Logros del `(tabs)` de abajo.
 *
 * La pantalla real (`BadgeCollectionScreen`) dentro de `renderRouter`; las
 * pestañas son stubs con el `backBehavior="history"` del layout real. Se mide
 * la pila raíz, la pestaña enfocada y lo que deja el atrás.
 *
 * El único productor de `/features/badges` en la app es el enlace «Mis
 * títulos» de la pestaña Logros (`AchievementsScreen`): Funcionalidades NO
 * lista las insignias (`FunctionalidadesSettings`, decisión de Victor). El
 * caso «desde Ajustes» cubre cualquier otra pestaña de origen.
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
jest.mock('expo-linear-gradient', () => {
  const {View: RNView} = require('react-native');
  return {LinearGradient: RNView};
});
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('../src/components/insights/AchievementImageModal', () => ({
  AchievementImageModal: () => null,
}));
jest.mock('../src/context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('../src/context/ToastContext', () => ({
  useToast: () => ({success: jest.fn(), error: jest.fn(), info: jest.fn()}),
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
jest.mock('../src/lib/badges/BadgeSystem', () => ({
  badgeSystemService: {
    persistNewlyUnlockedBadges: jest.fn(async () => []),
    getAllBadgesProgress: jest.fn(async () => []),
    getUserTitles: jest.fn(async () => []),
    getEquippedTitle: jest.fn(async () => null),
  },
}));
jest.mock('../src/lib/badges/BadgeTranslationHelper', () => ({
  translateBadge: async (b: unknown) => b,
  translateBadgeProgress: async (b: unknown) => b,
  translateTitles: async (t: unknown) => t,
  translateTitle: async (t: unknown) => t,
}));

import {BadgeCollectionScreen} from '../src/screens/BadgeCollectionScreen';

const es = require('../src/i18n/translations').translations.es;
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
        <Tabs.Screen name="achievements" />
        <Tabs.Screen name="settings" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/achievements': S('achievements'),
    '(tabs)/settings': S('settings'),
    'features/badges': () => <BadgeCollectionScreen userId="u1" />,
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
// Inicio, después la pestaña de origen, después la colección (como el
// enlace «Mis títulos» de Logros: un push a la pila raíz).
async function openBadgesFrom(tab: '/achievements' | '/settings') {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await drain();
  await act(async () => router.navigate(tab));
  await drain();
  await act(async () => router.push('/features/badges'));
  await drain();
  expect(rootStack(r)).toEqual(['(tabs)', 'features/badges']);
  return r;
}
async function pressViewAll() {
  const link = await screen.findByLabelText(
    es.badgeSystem.viewAllAchievementsA11y,
  );
  await act(async () => fireEvent.press(link));
  await drain();
}
async function back() {
  await act(async () => router.back());
  await drain();
}

describe('R9-848 — «Ver todos los logros» vuelve al (tabs) de abajo', () => {
  test('desde la pestaña Logros: un solo (tabs), en Logros; atrás, Inicio', async () => {
    const r = await openBadgesFrom('/achievements');
    await pressViewAll();
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('achievements');
    // Atrás ya no reabre la colección: sigue el historial de pestañas.
    await back();
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('index');
  });

  test('desde Ajustes: un solo (tabs), en Logros; atrás vuelve a Ajustes', async () => {
    const r = await openBadgesFrom('/settings');
    await pressViewAll();
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('achievements');
    await back();
    expect(rootStack(r)).toEqual(['(tabs)']);
    expect(focusedTab(r)).toBe('settings');
  });
});
