/**
 * D28 (S237c, pedido de Victor) — «Ver» del aviso de UN logro abre ESE logro.
 *
 * Con un solo logro en el aviso, «Ver» lleva a la pestaña Logros con
 * `?logro=<id>`; `AchievementsScreen` lo lee, abre el detalle cuando su lista
 * ya lo tiene (la carga es async) y limpia el parámetro para que volver a la
 * pestaña no lo reabra. Con varios logros, solo la pestaña (como antes).
 *
 * Lo REAL: el router (renderRouter con las pestañas y la pila raíz como en
 * la app), el ToastProvider, el Toast, AchievementNotifications y
 * AchievementsScreen. Lo sustituido: tema, idioma, iconos, hápticos, la cola
 * de ServicesContext, `useAchievements` (una lista que la prueba carga
 * cuando quiere) y el cuadro del detalle (un texto «detalle: <nombre>»).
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
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
  },
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    press: jest.fn(),
  },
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
// La lista de la pestaña: vacía hasta que la prueba la «carga».
jest.mock('../src/hooks/useAchievements', () => {
  const R = require('react');
  const mockAch: {
    list: unknown[];
    load: null | ((l: unknown[]) => void);
    newUnlocks: unknown[];
  } = {
    list: [],
    load: null,
    newUnlocks: [],
  };
  const noop = () => {};
  return {
    mockAch,
    useAchievements: () => {
      const [list, setList] = R.useState(mockAch.list);
      mockAch.load = setList;
      return {
        achievements: list,
        stats: null,
        loading: false,
        newUnlocks: mockAch.newUnlocks,
        clearNewUnlocks: noop,
        reload: noop,
      };
    },
  };
});
jest.mock('../src/components/achievements/AchievementUnlockedModal', () => {
  const {Text: RNText, Pressable: RNPressable} = require('react-native');
  const {
    getLocalizedAchievement,
  } = require('../src/lib/achievements/definitions');
  const {translations} = require('../src/i18n/translations');
  // D30-5: el `celebrate` con el que se abrió el detalle visible.
  const mockModal: {celebrate: boolean | undefined} = {celebrate: undefined};
  return {
    mockModal,
    AchievementUnlockedModal: ({
      visible,
      achievement,
      onClose,
      celebrate,
    }: {
      visible: boolean;
      achievement: {id: string} | null;
      onClose: () => void;
      celebrate?: boolean;
    }) => {
      if (visible && achievement) mockModal.celebrate = celebrate;
      return visible && achievement ? (
        <RNPressable onPress={onClose}>
          <RNText>
            {`detalle: ${getLocalizedAchievement(achievement, translations.es).name}`}
          </RNText>
        </RNPressable>
      ) : null;
    },
  };
});

import {ToastProvider} from '../src/context/ToastContext';
import {AchievementNotifications} from '../src/components/AchievementNotifications';
import {AchievementsScreen} from '../src/screens/AchievementsScreen';
import {
  ACHIEVEMENT_DEFINITIONS,
  getLocalizedAchievement,
} from '../src/lib/achievements/definitions';

const {MockServicesProvider, mockServices} = jest.requireMock(
  '../src/context/ServicesContext',
);
const {mockAch} = jest.requireMock('../src/hooks/useAchievements');
const {mockModal} = jest.requireMock(
  '../src/components/achievements/AchievementUnlockedModal',
);

const S = (name: string) =>
  function Stub() {
    return <Text>{name}</Text>;
  };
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
        <Tabs.Screen name="verse/[book]/[chapter]" options={{href: null}} />
      </Tabs>
    ),
    '(tabs)/index': S('home'),
    '(tabs)/achievements': AchievementsScreen,
    '(tabs)/verse/[book]/[chapter]': S('reader'),
    'features/lectio': S('lectio'),
  };
}
type R = ReturnType<typeof renderRouter>;
type Route = {name: string; params?: Record<string, unknown>; state?: Nav};
type Nav = {index: number; routes: Route[]};
const rootNav = (r: R) =>
  (r.getRouterState()?.routes?.[0] as {state?: Nav})?.state;
const tabsNav = (r: R) => {
  const root = rootNav(r)!;
  return root.routes[root.index].state!;
};
const focusedTab = (r: R) => {
  const t = tabsNav(r);
  return t.routes[t.index].name;
};
const achievementsParams = (r: R) =>
  tabsNav(r).routes.find(x => x.name === 'achievements')?.params ?? {};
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
const ALL = ACHIEVEMENT_DEFINITIONS.map(d => ({
  ...d,
  currentProgress: 0,
  isUnlocked: false,
}));
const nameOf = (id: string) =>
  getLocalizedAchievement(unlocked(id), mockLang.t).name;
const queryDetail = () => screen.queryByText(/^detalle: /);

async function noticeThenView(ids: string[]) {
  await act(async () => mockServices.notify(ids.map(unlocked)));
  await drain();
  await act(async () => fireEvent.press(screen.getByText('Ver')));
  await drain();
}
async function openReader() {
  await act(async () => router.navigate('/verse/Juan/3'));
  await drain();
}

beforeEach(() => {
  mockAch.list = ALL;
  mockAch.newUnlocks = [];
  mockModal.celebrate = undefined;
});

describe('D28 — «Ver» de un solo logro abre ese logro', () => {
  test('un logro, desde el lector: la pestaña Logros con el detalle de ESE logro; el parámetro se limpia', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await openReader();
    await noticeThenView(['verses_10']);
    expect(focusedTab(r)).toBe('achievements');
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    expect(achievementsParams(r).logro).toBeUndefined();
  });

  test('varios logros: solo la pestaña, sin detalle', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await openReader();
    await noticeThenView(['verses_10', 'verses_100']);
    expect(focusedTab(r)).toBe('achievements');
    expect(queryDetail()).toBeNull();
  });

  test('la pestaña ya montada: abre el detalle; cerrarlo y volver a la pestaña no lo reabre', async () => {
    const r = renderRouter(routes(), {initialUrl: '/achievements'});
    await drain();
    await openReader();
    await noticeThenView(['verses_10']);
    expect(focusedTab(r)).toBe('achievements');
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    await act(async () => fireEvent.press(queryDetail()!));
    await drain();
    expect(queryDetail()).toBeNull();
    await openReader();
    await act(async () => router.navigate('/achievements'));
    await drain();
    expect(focusedTab(r)).toBe('achievements');
    expect(queryDetail()).toBeNull();
  });

  test('la lista todavía cargando: el detalle se abre cuando llega', async () => {
    mockAch.list = [];
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await openReader();
    await noticeThenView(['verses_10']);
    expect(focusedTab(r)).toBe('achievements');
    expect(queryDetail()).toBeNull();
    await act(async () => mockAch.load(ALL));
    await drain();
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    expect(achievementsParams(r).logro).toBeUndefined();
  });

  test('desde Lectio (pila raíz): cierra Lectio y abre el detalle', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await openReader();
    await act(async () => router.push('/features/lectio'));
    await drain();
    await noticeThenView(['verses_10']);
    expect(focusedTab(r)).toBe('achievements');
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
  });

  test('D30-5 (S237d) y S237e: ni el detalle que abre «Ver» (el aviso ya vibró) ni el de una tarjeta vibran', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await openReader();
    await noticeThenView(['verses_10']);
    expect(focusedTab(r)).toBe('achievements');
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    expect(mockModal.celebrate).toBe(false);
    await act(async () => fireEvent.press(queryDetail()!));
    await drain();
    // S237e (Victor, con el asesor): una tarjeta de la lista abre el mismo
    // detalle SIN vibrar; vibra solo el logro nuevo.
    mockModal.celebrate = undefined;
    await act(async () =>
      fireEvent.press(screen.getAllByText(nameOf('verses_10'))[0]),
    );
    await drain();
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    expect(mockModal.celebrate).toBe(false);
  });

  test('S237e: la tarjeta de un logro BLOQUEADO tampoco vibra', async () => {
    renderRouter(routes(), {initialUrl: '/achievements'});
    await drain();
    await act(async () =>
      fireEvent.press(screen.getAllByText(nameOf('verses_100'))[0]),
    );
    await drain();
    expect(screen.getByText(`detalle: ${nameOf('verses_100')}`)).toBeTruthy();
    expect(mockModal.celebrate).toBe(false);
  });

  test('S237e: la celebración de un logro nuevo (`newUnlocks`) SÍ vibra (sin `celebrate={false}`)', async () => {
    mockAch.newUnlocks = [unlocked('verses_10')];
    renderRouter(routes(), {initialUrl: '/achievements'});
    await drain();
    expect(screen.getByText(`detalle: ${nameOf('verses_10')}`)).toBeTruthy();
    expect(mockModal.celebrate).not.toBe(false);
  });

  test('un id que no existe: sin detalle, sin error, y el parámetro se limpia', async () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    await drain();
    await act(async () => router.navigate('/achievements?logro=no-existe'));
    await drain();
    expect(focusedTab(r)).toBe('achievements');
    expect(queryDetail()).toBeNull();
    expect(achievementsParams(r).logro).toBeUndefined();
  });
});
