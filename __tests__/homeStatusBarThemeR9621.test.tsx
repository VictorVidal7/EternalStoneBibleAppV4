/**
 * R9-621 — en Inicio, la barra de estado sigue al tema de la APP.
 *
 * Nadie fijaba el estilo de la barra de estado: la hora y los íconos salían
 * siempre blancos, y con el sistema claro el fondo de Inicio (el degradado
 * del tema de la app, blanco en claro) los tapaba (S172: blanco sobre
 * blanco). El lector ya tiene el suyo (según el tema de LECTURA, 6205499f);
 * Inicio monta el suyo solo mientras está enfocada, para que la pantalla de
 * encima mande en la suya.
 *
 * Lo REAL: la pantalla de Inicio y el `ThemeProvider` (el tema guardado en el
 * AsyncStorage simulado de `jest.setup.js`). El foco: el mock corre el efecto
 * al montar y guarda sus limpiezas (un blur las corre todas). Lo demás de
 * Inicio, de relleno (la forma de la sonda S119-homeFoco). No medible acá:
 * que Android pinte los íconos oscuros (emulador).
 */
import {render, act} from '@testing-library/react-native';
import {StatusBar} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The cleanups of every focus effect on the screen: a blur runs them all.
// eslint-disable-next-line no-var
var mockBlurs: (() => void)[] = [];
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    // Focused on mount; `mockBlurs` holds the cleanups, as a blur runs them.
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        if (cleanup) mockBlurs.push(cleanup);
        return cleanup;
      }, [cb]);
    },
  };
});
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
      currentStreak: 0,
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
jest.mock('@components/celestial', () => {
  const R = require('react');
  const {View} = require('react-native');
  return {
    StatsCard: () => null,
    VerseOfDayCard: () => null,
    ReadingPlanCard: () => null,
    ShimmerCard: ({children}: {children: unknown}) =>
      R.createElement(View, null, children),
  };
});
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
import bibleDB from '@lib/database';
import {Skeleton} from '@components/SkeletonLoader';

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

/** Mounts Home under the real theme provider, the app theme saved. */
async function mountHome(appMode: 'light' | 'dark') {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@app_theme_mode', appMode);
  const r = render(
    <ThemeProvider>
      <HomeScreen />
    </ThemeProvider>,
  );
  await flush();
  return r;
}

const barStyles = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(StatusBar).map(b => b.props.barStyle);
/** The loading skeleton is on screen (the mocked Skeleton placeholders). */
const skeletons = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(Skeleton).length;

beforeEach(() => {
  mockBlurs = [];
});

describe('R9-621 — la barra de estado de Inicio sigue al tema de la app', () => {
  it('tema claro (fondo blanco): íconos oscuros', async () => {
    const r = await mountHome('light');
    expect(skeletons(r)).toBe(0); // the main render, loaded
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('cargando (el esqueleto, R9-715), tema claro: íconos oscuros', async () => {
    // The data never arrives: Home stays on its loading skeleton, which is
    // its own render with its own `{statusBar}` (dropping it fails here).
    jest
      .mocked(bibleDB.initialize)
      .mockImplementationOnce(() => new Promise<void>(() => {}));
    const r = await mountHome('light');
    expect(skeletons(r)).toBeGreaterThan(0);
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('tema oscuro (fondo casi negro): íconos claros', async () => {
    const r = await mountHome('dark');
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });

  it('sin foco (una pantalla encima): Inicio no manda en la barra', async () => {
    const r = await mountHome('light');
    expect(barStyles(r)).toEqual(['dark-content']);
    expect(mockBlurs.length).toBeGreaterThan(0);
    await act(async () => {
      mockBlurs.splice(0).forEach(blur => blur());
    });
    await flush();
    expect(barStyles(r)).toEqual([]);
    r.unmount();
  });
});
