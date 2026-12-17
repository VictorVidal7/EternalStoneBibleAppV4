/**
 * R9-959 / R9-954 — Inicio deja de animar cuando no se ve.
 *
 * Inicio es la primera pestaña y queda montada debajo de todo (el lector es
 * otra pestaña oculta del mismo navegador). El brillo de cada `ShimmerCard`
 * (`withRepeat(withTiming(0.6), -1, true)`) seguía en bucle con Inicio
 * tapada: un commit de Fabric por cuadro (~59/s, S235 AVD-E), y con una nota
 * de 100 000+ caracteres una tecla perdía 1 024 veces la carrera contra ese
 * commit (SIGABRT `attempts < 1024`). El pulso de la racha (`StatsCard`,
 * `Animated.loop` con driver nativo) no hace commit, pero también seguía.
 *
 * Lo REAL: la pantalla de Inicio, `ShimmerCard`, `StatsCard` y el
 * `ThemeProvider`. El foco: el mock de `useFocusEffect` corre el efecto al
 * enfocar y su limpieza al desenfocar, como react-navigation, y `setFocus`
 * mueve el foco de toda la pantalla. Una animación infinita de Reanimated es
 * el valor que deja `withRepeat(…, -1)` en un valor compartido (el mock lo
 * marca; `cancelAnimation` lo detiene donde está); una de `Animated`, un
 * `Animated.loop` arrancado y no detenido. Lo demás de Inicio, de relleno
 * (la forma de homeStatusBarThemeR9621). No medible acá: los commits por
 * cuadro y la CPU en el aparato (Perfetto).
 */
import {render, act} from '@testing-library/react-native';
import {Animated} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The focus of the one screen under test. Each focus effect subscribes; a
// change runs the effect (focus) or its cleanup (blur), as react-navigation.
// eslint-disable-next-line no-var
var mockFocus: {focused: boolean; subs: Set<(focused: boolean) => void>} = {
  focused: true,
  subs: new Set(),
};
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (effect: () => (() => void) | void) => {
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
  };
});

// Every shared value made under Home. The stock mock makes a new one on every
// render; here it is one per component instance, as in the app, so an effect
// keyed on it runs when the app's would. `withRepeat(…, -1)` leaves a marked
// value: an endless animation running on that shared value.
// eslint-disable-next-line no-var
var mockShared: {value: unknown}[] = [];
jest.mock('react-native-reanimated', () => {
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
});

// eslint-disable-next-line no-var
var mockReducedMotion = false;
jest.mock('@hooks/useReducedMotion', () => ({
  useReducedMotion: () => mockReducedMotion,
  default: () => mockReducedMotion,
}));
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
    getVerse: jest.fn(async () => ({
      book: 'Juan',
      bookNumber: 43,
      chapter: 3,
      verse: 16,
      text: 'Porque de tal manera',
    })),
    getRandomVerse: jest.fn(async () => null),
    getReadingProgress: jest.fn(async () => null),
    getFavoritesCount: jest.fn(async () => 0),
    getNotesCount: jest.fn(async () => 0),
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

const mockVersion = {
  selectedVersion: {
    id: 'RVR1960',
    language: 'es',
    abbreviation: 'RVR1960',
    name: 'RVR1960',
  },
  availableVersions: [],
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
const mockServices = {
  achievementService: {
    getUserStats: jest.fn(async () => ({
      totalVersesRead: 0,
      // A streak: the flame of the stats row pulses (StatsCard `pulse`).
      currentStreak: 3,
      level: 1,
    })),
  },
  highlightService: {getAllHighlights: jest.fn(async () => [])},
  initialized: true,
};
jest.mock('@context/ServicesContext', () => ({
  useServices: () => mockServices,
}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('@/services/ShareService', () => ({__esModule: true, default: {}}));
const mockProgress = {getChapterProgress: () => 0};
jest.mock('@context/ReadingProgressContext', () => ({
  useReadingProgress: () => mockProgress,
}));
const mockPlans = {
  getCompletedDays: () => [],
  getStartedAt: () => null,
  getPlanDuration: () => undefined,
};
jest.mock('@context/ReadingPlanProgressContext', () => ({
  useReadingPlanProgress: () => mockPlans,
}));
const mockTogether = {getMembership: () => null};
jest.mock('@context/TogetherContext', () => ({
  useTogether: () => mockTogether,
}));
const mockCustom = {customPlans: []};
jest.mock('@context/CustomPlansContext', () => ({
  useCustomPlans: () => mockCustom,
}));
const mockFav = {
  addFavorite: jest.fn(),
  removeFavorite: jest.fn(),
  isFavorite: () => false,
  favorites: [],
};
jest.mock('@context/FavoritesContext', () => ({
  useFavorites: () => mockFav,
  favoriteRemovalLosses: () => [],
}));
const mockDeck = {stats: new Proxy({}, {get: () => 0})};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockPremium = {isPremium: false};
jest.mock('@context/PremiumContext', () => ({usePremium: () => mockPremium}));
const mockToast = {
  show: jest.fn(),
  success: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockAudio = {
  isVisible: false,
  autoAdvanceChapter: false,
  state: {isPlaying: false, currentVerseIndex: 0},
  currentVerse: null,
  verses: [],
  play: jest.fn(),
};
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('@/features/audio');
  return {
    ...actual,
    useAudioPlayer: () => mockAudio,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@/features/study/crossReferences', () => ({
  getMergedStudyConnections: jest.fn(async () => ({totalConnections: 0})),
}));
jest.mock('@components/celestial', () => ({
  // The real cards: their endless loops are what is checked.
  StatsCard: jest.requireActual('../src/components/celestial/StatsCard')
    .default,
  ShimmerCard: jest.requireActual('../src/components/celestial/ShimmerEffect')
    .ShimmerCard,
  VerseOfDayCard: () => null,
  ReadingPlanCard: () => null,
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
const mockHint = {visible: false, dismiss: jest.fn(), show: jest.fn()};
jest.mock('@hooks/useContextualHint', () => ({
  useContextualHint: () => mockHint,
}));
import HomeScreen from '../app/(tabs)/index';
import {ThemeProvider} from '../src/hooks/useTheme';
import {ShimmerCard} from '../src/components/celestial/ShimmerEffect';

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

/** Focus or blur Home (another tab, or a screen on top). */
async function setFocus(focused: boolean) {
  await act(async () => {
    mockFocus.focused = focused;
    mockFocus.subs.forEach(follow => follow(focused));
  });
  await flush();
}

const isEndless = (v: unknown) =>
  typeof v === 'object' && v !== null && 'mockEndless' in v;
/** The shared values under Home that hold an endless animation now. */
const endlessNow = () => mockShared.filter(sv => isEndless(sv.value));

// Every `Animated.loop` made under Home, and whether it runs.
let loops: {running: boolean}[] = [];
let loopSpy: jest.SpyInstance;
const runningLoops = () => loops.filter(l => l.running).length;

async function mountHome() {
  await AsyncStorage.clear();
  const r = render(
    <ThemeProvider>
      <HomeScreen />
    </ThemeProvider>,
  );
  await flush();
  return r;
}

beforeEach(() => {
  mockFocus.focused = true;
  mockFocus.subs.clear();
  mockShared = [];
  mockReducedMotion = false;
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

describe('R9-959 — las animaciones de Inicio se pausan cuando Inicio no se ve', () => {
  it('enfocada: el brillo de cada tarjeta y el pulso de la racha, en bucle', async () => {
    const r = await mountHome();
    const cards = r.UNSAFE_queryAllByType(ShimmerCard).length;
    expect(cards).toBeGreaterThan(0);
    // One endless glow per card, and nothing else endless under Home.
    expect(endlessNow()).toHaveLength(cards);
    expect(runningLoops()).toBe(1);
    r.unmount();
  });

  it('desenfocada (otra pestaña o el lector encima): ninguna animación infinita activa, el brillo quieto en 0,3', async () => {
    const r = await mountHome();
    const glows = endlessNow();
    expect(glows.length).toBeGreaterThan(0);
    expect(runningLoops()).toBe(1);

    await setFocus(false);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    // The reduced-motion value: the card looks as it does on mount.
    expect(glows.map(sv => sv.value)).toEqual(glows.map(() => 0.3));
    r.unmount();
  });

  it('al volver a Inicio, arrancan de nuevo (y vuelven a pararse)', async () => {
    const r = await mountHome();
    const cards = r.UNSAFE_queryAllByType(ShimmerCard).length;
    for (let round = 0; round < 2; round++) {
      await setFocus(false);
      expect(endlessNow()).toHaveLength(0);
      expect(runningLoops()).toBe(0);
      await setFocus(true);
      expect(endlessNow()).toHaveLength(cards);
      expect(runningLoops()).toBe(1);
    }
    r.unmount();
  });

  it('con reducir animaciones, igual que antes: nada en bucle, con o sin foco', async () => {
    mockReducedMotion = true;
    const r = await mountHome();
    expect(r.UNSAFE_queryAllByType(ShimmerCard).length).toBeGreaterThan(0);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    await setFocus(false);
    await setFocus(true);
    expect(endlessNow()).toHaveLength(0);
    expect(runningLoops()).toBe(0);
    r.unmount();
  });
});
