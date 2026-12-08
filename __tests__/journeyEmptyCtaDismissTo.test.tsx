/**
 * R9-848 — el estado vacío de «Tu camino» (`app/features/journey/index.tsx`,
 * en la pila raíz; se abre desde Inicio con un push) hacía
 * `router.replace('/(tabs)/bible')`: cambiaba el recorrido por un SEGUNDO
 * `(tabs)` encima del de abajo, `[(tabs), (tabs)]`. Con `router.dismissTo`
 * cierra el recorrido y cae en la pestaña Biblia del `(tabs)` de abajo.
 *
 * La pantalla real dentro de `renderRouter`; las pestañas son stubs con el
 * `backBehavior="history"` del layout real. El recap, vacío
 * (`hasData: false`), para que se pinte el estado vacío.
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
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-view-shot', () => ({captureRef: jest.fn()}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  };
});
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
  },
}));
const mockTheme = {colors: new Proxy({}, {get: () => '#123456'})};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('@hooks/useReducedMotion', () => ({useReducedMotion: () => true}));
const mockToast = {success: jest.fn(), error: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockAchievementService = {
  getUserStats: jest.fn().mockResolvedValue({}),
  getReadingLog: jest.fn().mockResolvedValue([]),
  getBookReadingLog: jest.fn().mockResolvedValue([]),
};
const mockServices = {achievementService: mockAchievementService};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockDeck = {cards: [] as unknown[]};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockFavs = {favorites: [] as unknown[]};
jest.mock('@context/FavoritesContext', () => ({useFavorites: () => mockFavs}));
jest.mock('@lib/memory/reviewEventStore', () => ({
  getAllReviewEvents: jest.fn().mockResolvedValue([]),
}));
jest.mock('@/features/audio', () => ({
  getListeningStats: jest.fn().mockResolvedValue([]),
}));
jest.mock('@/features/study/feelingsLogStore', () => ({
  getFeelingsLog: jest.fn().mockResolvedValue({days: {}}),
}));
jest.mock('@components/insights/PeriodRecapModal', () => ({
  PeriodRecapModal: () => null,
}));
const mockEmptyRecap = {hasData: false};
jest.mock('@/features/journey/journeyRecap', () => ({
  buildJourneyRecap: jest.fn(() => mockEmptyRecap),
}));

import JourneyScreen from '../app/features/journey/index';

const j = require('../src/i18n/translations').translations.es.journey;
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
        <Tabs.Screen name="bible" />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/bible': S('bible'),
    'features/journey/index': JourneyScreen,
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

test('R9-848 — «Empezar a leer» del recorrido vacío: un solo (tabs), en Biblia; atrás, Inicio', async () => {
  const r = renderRouter(routes(), {initialUrl: '/'});
  await drain();
  await act(async () => router.push('/features/journey'));
  await drain();
  expect(rootStack(r)).toEqual(['(tabs)', 'features/journey/index']);
  const cta = await screen.findByLabelText(j.emptyCta);
  await act(async () => fireEvent.press(cta));
  await drain();
  expect(rootStack(r)).toEqual(['(tabs)']);
  expect(focusedTab(r)).toBe('bible');
  await act(async () => router.back());
  await drain();
  expect(rootStack(r)).toEqual(['(tabs)']);
  expect(focusedTab(r)).toBe('index');
});
