/**
 * El arnés de las suites que montan Inicio (`app/(tabs)/index.tsx`) con
 * `render` de RNTL: los dobles que cada suite copiaba (~30 `jest.mock` y
 * ~170 líneas), en un solo lugar.
 *
 * USO. Importarlo PRIMERO (antes de la pantalla y de cualquier módulo de
 * `src/`): sus `jest.mock` se registran cuando este archivo corre, y un
 * módulo cargado antes se queda con el real.
 *
 *   import {home, flush} from './helpers/homeHarness';
 *   jest.mock('expo-router', () =>
 *     require('./helpers/homeHarness').expoRouter('onMount'),
 *   );
 *   jest.mock('@components/celestial', () =>
 *     require('./helpers/homeHarness').celestial({StatsCard: 'real'}),
 *   );
 *   jest.mock('@hooks/useTheme', () => require('./helpers/homeHarness').fakeTheme());
 *   import HomeScreen from '../app/(tabs)/index';
 *
 * Dos clases de módulo:
 *
 * 1. SIEMPRE de relleno (este archivo los simula): lo que ninguna suite de
 *    Inicio prueba. Sus datos viven en `home` y vuelven a los de abajo antes
 *    de cada prueba (el `beforeEach` de este archivo corre antes que los de
 *    la suite, así que una suite cambia lo que necesita en el suyo).
 * 2. Lo que CAMBIA de suite a suite (real en unas, de relleno en otras): la
 *    suite lo elige con una línea `jest.mock(…, () => require(…).x())`. Si
 *    no la escribe, el módulo es el real. Así cada suite dice en su cabecera
 *    qué es real y qué no, y eso es lo que prueba:
 *    - `expoRouter(modelo)`: el foco (cuatro modelos, abajo). Todas.
 *    - `celestial({...})`: cada tarjeta, real o de relleno. Todas.
 *    - `fakeTheme()`, `fakeFavorites()`, `fakeReadingProgress()`,
 *      `fakeCustomPlans()`: el hook de relleno en vez del proveedor real.
 *    - `fakeReducedMotion()`: `home.reducedMotion` manda.
 *    - `endlessReanimated()`: marca las animaciones infinitas de Reanimated
 *      (`endlessNow()`).
 *
 * Por qué así y no un `jest.mock` en la suite que pise al de acá: los
 * `jest.mock` de la suite suben al principio del archivo y corren ANTES de
 * importar este; los de acá corren después y ganan. Una suite no puede
 * desactivar un doble de la clase 1; por eso en la 1 solo está lo que
 * ninguna suite quiere real.
 *
 * El router: un solo objeto fijo (`home.router`), como el `useRouter()` real
 * (R9-159, `routerMockIsStable` lee también este archivo).
 *
 * Con `renderRouter` (expo-router/testing-library) este arnés NO sirve tal
 * cual: ahí expo-router es el real (no se simula `expo-router`) y Reanimated
 * se espía en vez de simularse.
 */
import {act} from '@testing-library/react-native';
import {Animated} from 'react-native';

type Effect = () => (() => void) | void;
type FavoriteRow = Record<string, unknown>;
type LastRead = {book: string; chapter: number; verse: number};

const JOHN_3_16 = {
  book: 'Juan',
  bookNumber: 43,
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera',
};

/** What the doubles answer. Back to these values before every test. */
const defaults = () => ({
  /** `bibleDB.getVerse` (the verse of the day). `null`: none. */
  verse: JOHN_3_16 as typeof JOHN_3_16 | null,
  /** `bibleDB.getReadingProgress` (what «Continuar leyendo» points at). */
  lastRead: null as LastRead | null,
  /** The `favorites` table of the database (`bibleDB.getFavorites` & co.). */
  favorites: [] as FavoriteRow[],
  /** `achievementService.getUserStats` (the stats row of the header). */
  stats: {totalVersesRead: 0, currentStreak: 0, level: 1},
  /** `useReadingPlanProgress().getStartedAt`: a started plan, or none. */
  planStartedAt: null as string | null,
  /** With `fakeReducedMotion()`: what `useReducedMotion` answers. */
  reducedMotion: false,
});

// eslint-disable-next-line no-var
var mockHome = defaults();
const mockRouter = {push: jest.fn(), back: jest.fn()};
const mockLang = {
  language: 'es',
  t: require('../../src/i18n/translations').translations.es,
};

/**
 * The focus of the one screen under test, for the four models of
 * `expoRouter` (each suite uses one).
 */
// eslint-disable-next-line no-var
var mockFocus = {
  /** 'blurs': the cleanups of every focus effect; a blur runs them all. */
  blurs: [] as (() => void)[],
  /** 'lastEffect': one slot per `useFocusEffect`, with its last callback. */
  slots: [] as {effect: Effect}[],
  /** 'navigation': focused or not, and every effect following it. */
  focused: true,
  subs: new Set<(focused: boolean) => void>(),
};
/** With `endlessReanimated()`: every shared value made under Home. */
// eslint-disable-next-line no-var
var mockShared: {value: unknown}[] = [];

beforeEach(() => {
  mockHome = defaults();
  mockFocus.blurs = [];
  mockFocus.slots = [];
  mockFocus.focused = true;
  mockFocus.subs.clear();
  mockShared = [];
});

/**
 * The data the doubles answer with. Change it in the suite's `beforeEach`
 * (or inside a test); it is back to the defaults before the next test.
 */
export const home = {
  get data() {
    return mockHome;
  },
  router: mockRouter,
  /** The Spanish strings, as `useLanguage` hands them to Home. */
  t: mockLang.t as typeof import('../../src/i18n/translations').translations.es,
};

/** Lets every pending promise and timer-0 callback run (`n` rounds). */
export async function flush(n = 8) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

// ---------------------------------------------------------------------------
// 1. Always stand-ins: nothing a Home suite tests.
// ---------------------------------------------------------------------------

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('expo-blur', () => {
  const {View} = require('react-native');
  return {BlurView: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('@lib/database', () => {
  const db = {
    initialize: jest.fn(async () => {}),
    // A new object on every call, as the database hands out.
    getVerse: jest.fn(async () =>
      mockHome.verse === null ? null : {...mockHome.verse},
    ),
    getRandomVerse: jest.fn(async () => null),
    getReadingProgress: jest.fn(async () => mockHome.lastRead),
    getFavoritesCount: jest.fn(async () => mockHome.favorites.length),
    getNotesCount: jest.fn(async () => 0),
    getFavorites: jest.fn(async () => [...mockHome.favorites]),
    addFavorite: jest.fn(async (f: Record<string, unknown>) => {
      mockHome.favorites = [f, ...mockHome.favorites];
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockHome.favorites = mockHome.favorites.filter(f => f.id !== id);
    }),
    getFavoriteById: jest.fn(
      async (id: string) => mockHome.favorites.find(f => f.id === id) ?? null,
    ),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('@lib/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    breadcrumb: jest.fn(),
  },
}));
jest.mock('@hooks/useBibleVersion', () => {
  const version = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      abbreviation: 'RVR1960',
      name: 'RVR1960',
    },
    availableVersions: [],
  };
  return {useBibleVersion: () => version};
});
jest.mock('@context/ServicesContext', () => {
  const services = {
    achievementService: {
      getUserStats: jest.fn(async () => ({...mockHome.stats})),
      trackBookmark: jest.fn(async () => undefined),
    },
    highlightService: {getAllHighlights: jest.fn(async () => [])},
    initialized: true,
  };
  return {useServices: () => services};
});
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('@/services/ShareService', () => ({__esModule: true, default: {}}));
jest.mock('@context/ReadingPlanProgressContext', () => {
  const plans = {
    getCompletedDays: () => [],
    getStartedAt: () => mockHome.planStartedAt,
    getPlanDuration: () => undefined,
  };
  return {useReadingPlanProgress: () => plans};
});
jest.mock('@context/TogetherContext', () => {
  const together = {getMembership: () => null};
  return {useTogether: () => together};
});
jest.mock('@context/MemoryDeckContext', () => {
  const deck = {stats: new Proxy({}, {get: () => 0})};
  return {useMemoryDeck: () => deck};
});
jest.mock('@context/PremiumContext', () => {
  const premium = {isPremium: false};
  return {usePremium: () => premium};
});
jest.mock('@context/ToastContext', () => {
  const toast = {
    show: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  };
  return {useToast: () => toast};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('@/features/audio');
  const audio = {
    isVisible: false,
    autoAdvanceChapter: false,
    state: {isPlaying: false, currentVerseIndex: 0},
    currentVerse: null,
    verses: [],
    play: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => audio,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@/features/study/crossReferences', () => ({
  getMergedStudyConnections: jest.fn(async () => ({totalConnections: 0})),
}));
jest.mock('@components/SkeletonLoader', () => ({Skeleton: () => null}));
jest.mock('@components/FeelingChips', () => ({FeelingChips: () => null}));
jest.mock('@components/MoodVerseCard', () => ({MoodVerseCard: () => null}));
jest.mock('@components/DevotionStreakCard', () => ({
  DevotionStreakCard: () => null,
}));
jest.mock('@components/ConstancyRingsCard', () => ({
  ConstancyRingsCard: () => null,
}));
jest.mock('@components/NextMilestoneCard', () => ({
  NextMilestoneCard: () => null,
}));
jest.mock('@components/PrayerCard', () => ({PrayerCard: () => null}));
jest.mock('@components/home/DiscoverTile', () => ({DiscoverTile: () => null}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@hooks/useContextualHint', () => {
  const hint = {visible: false, dismiss: jest.fn(), show: jest.fn()};
  return {useContextualHint: () => hint};
});

/** The toast the doubles hand Home (to read what it showed). */
export const toast = (): {info: jest.Mock} =>
  require('@context/ToastContext').useToast();
/** The services the doubles hand Home. */
export const services = (): {
  achievementService: {getUserStats: jest.Mock; trackBookmark: jest.Mock};
} => require('@context/ServicesContext').useServices();

// ---------------------------------------------------------------------------
// 2. What changes from suite to suite: the suite picks it, one line each.
// ---------------------------------------------------------------------------

/**
 * `expo-router` with one of four focus models. Home loads its data in a
 * `useFocusEffect`, so every suite needs one.
 *
 * - 'onMount': the effect runs when its callback changes, and its cleanup
 *   never runs. No blur. The simplest; enough to load Home once.
 * - 'blurs': the same, and every cleanup is kept (and returned, so it also
 *   runs on unmount or a new callback); `blurAll()` runs them all, as a
 *   screen pushed on top. No refocus.
 * - 'lastEffect': one slot per `useFocusEffect`; `refocusAll()` calls each
 *   one's LAST callback, as react-navigation does on focus (R9-438: the
 *   stale closure). Cleanups never run.
 * - 'navigation': as react-navigation: the effect runs on focus and its
 *   cleanup on blur (and on unmount); `setFocus(false/true)` moves the focus
 *   of the whole screen. The closest to the app; the one for a new suite.
 */
export function expoRouter(
  model: 'onMount' | 'blurs' | 'lastEffect' | 'navigation',
) {
  const React = require('react');
  const useFocusEffect = {
    onMount: (effect: Effect) => {
      React.useEffect(() => {
        effect();
      }, [effect]);
    },
    blurs: (cb: Effect) => {
      React.useEffect(() => {
        const cleanup = cb();
        if (cleanup) mockFocus.blurs.push(cleanup);
        return cleanup;
      }, [cb]);
    },
    lastEffect: (effect: Effect) => {
      const slot = React.useRef(null);
      if (!slot.current) {
        slot.current = {effect};
        mockFocus.slots.push(slot.current);
      }
      React.useEffect(() => {
        slot.current.effect = effect;
        effect();
      }, [effect]);
    },
    navigation: (effect: Effect) => {
      React.useEffect(() => {
        let active = false;
        let cleanup: (() => void) | void;
        const follow = (focused: boolean) => {
          if (focused === active) return;
          active = focused;
          if (focused) {
            cleanup = effect();
          } else {
            cleanup?.();
            cleanup = undefined;
          }
        };
        follow(mockFocus.focused);
        mockFocus.subs.add(follow);
        return () => {
          mockFocus.subs.delete(follow);
          follow(false);
        };
      }, [effect]);
    },
  }[model];
  return {useRouter: () => mockRouter, useFocusEffect};
}

/** 'blurs': the cleanups kept so far (a blur would run these). */
export const pendingBlurs = () => mockFocus.blurs.length;
/** 'blurs': a screen on top. Runs every kept cleanup, once. */
export async function blurAll() {
  await act(async () => {
    mockFocus.blurs.splice(0).forEach(blur => blur());
  });
}
/** 'lastEffect': back to Home. Each `useFocusEffect`'s last callback. */
export const refocusAll = () => mockFocus.slots.forEach(s => s.effect());
/** 'navigation': focus or blur Home (another tab, or a screen on top). */
export async function setFocus(focused: boolean) {
  await act(async () => {
    mockFocus.focused = focused;
    mockFocus.subs.forEach(follow => follow(focused));
  });
  await flush();
}

type CardMode = 'real' | 'stub';
/**
 * `@components/celestial`: each card real ('real') or a stand-in. The
 * stand-ins: `StatsCard`, `VerseOfDayCard` and `ReadingPlanCard` draw
 * nothing; `ShimmerCard` is a plain `View` around its children. One more:
 * `ReadingPlanCard: 'name'` draws `name|subtitle` in a `Text` with testID
 * `plan-card`.
 */
export function celestial(
  pick: {
    StatsCard?: CardMode;
    ShimmerCard?: CardMode;
    VerseOfDayCard?: CardMode;
    ReadingPlanCard?: CardMode | 'name';
  } = {},
) {
  const R = require('react');
  const {View, Text} = require('react-native');
  return {
    StatsCard:
      pick.StatsCard === 'real'
        ? jest.requireActual('@components/celestial/StatsCard').default
        : () => null,
    VerseOfDayCard:
      pick.VerseOfDayCard === 'real'
        ? jest.requireActual('@components/celestial/VerseOfDayCard').default
        : () => null,
    ReadingPlanCard:
      pick.ReadingPlanCard === 'name'
        ? ({name, subtitle}: {name: string; subtitle?: string}) =>
            R.createElement(Text, {testID: 'plan-card'}, name, '|', subtitle)
        : () => null,
    ShimmerCard:
      pick.ShimmerCard === 'real'
        ? jest.requireActual('@components/celestial/ShimmerEffect').ShimmerCard
        : ({children}: {children: unknown}) =>
            R.createElement(View, null, children),
  };
}

/** `useTheme` with one fixed light theme (every color `#123456`). */
export function fakeTheme() {
  const theme = {
    isDark: false,
    colors: new Proxy({}, {get: () => '#123456'}),
    gradient: undefined,
    highContrast: false,
  };
  return {useTheme: () => theme};
}
/** `useFavorites`: nothing is a favorite, and adding does nothing. */
export function fakeFavorites() {
  const fav = {
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
    isFavorite: () => false,
    favorites: [],
  };
  return {useFavorites: () => fav, favoriteRemovalLosses: () => []};
}
/** `useReadingProgress`: every chapter at 0 %. */
export function fakeReadingProgress() {
  const progress = {getChapterProgress: () => 0};
  return {useReadingProgress: () => progress};
}
/** `useCustomPlans`: no plans of the reader's own. */
export function fakeCustomPlans() {
  const custom = {customPlans: []};
  return {useCustomPlans: () => custom};
}
/** `useReducedMotion` answers `home.data.reducedMotion` (false by default). */
export function fakeReducedMotion() {
  return {
    useReducedMotion: () => mockHome.reducedMotion,
    default: () => mockHome.reducedMotion,
  };
}

/**
 * `react-native-reanimated` (its stock mock) with one shared value per
 * component instance, as in the app (the stock one makes a new one on every
 * render, so an effect keyed on it would run when the app's would not).
 * `withRepeat(…, -1)` leaves a marked value: an endless animation running on
 * that shared value; `cancelAnimation` stops it where it is. Read it with
 * `endlessNow()`.
 */
export function endlessReanimated() {
  const React = require('react');
  const actual = require('react-native-reanimated/mock');
  const endless = (v: unknown) =>
    typeof v === 'object' && v !== null && 'mockEndless' in v;
  return {
    ...actual,
    useSharedValue: (init: unknown) => {
      const ref = React.useRef(null);
      if (ref.current === null) {
        ref.current = actual.useSharedValue(init);
        mockShared.push(ref.current);
      }
      return ref.current;
    },
    withRepeat: (animation: unknown, reps = 2) =>
      reps <= 0 ? {mockEndless: true, animation} : animation,
    // Stops where it is (somewhere in the loop), as the real one.
    cancelAnimation: (sv: {value: unknown}) => {
      if (endless(sv.value)) sv.value = 0.45;
    },
  };
}
const isEndless = (v: unknown) =>
  typeof v === 'object' && v !== null && 'mockEndless' in v;
/** With `endlessReanimated()`: the shared values that hold an endless animation now. */
export const endlessNow = () => mockShared.filter(sv => isEndless(sv.value));

/**
 * Spies `Animated.loop` for every test of the suite (call it once, at the
 * top): each loop made under Home, and whether it runs. Returns how many run
 * now.
 */
export function watchAnimatedLoops(): () => number {
  let loops: {running: boolean}[] = [];
  let loopSpy: jest.SpyInstance;
  beforeEach(() => {
    loops = [];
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
  afterEach(() => loopSpy.mockRestore());
  return () => loops.filter(l => l.running).length;
}
