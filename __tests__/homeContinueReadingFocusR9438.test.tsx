/**
 * R9-438 — al volver a Inicio, «Continuar leyendo» mostraba el % del capítulo
 * de cuando se montó la pantalla. El `useFocusEffect` de Home corre, en cada
 * foco, el `loadHomeData` del último render en que cambiaron sus dependencias
 * (versión, servicios), con el `getChapterProgress` de ESE render, que cierra
 * sobre el `progress` de entonces: la referencia (de la base) se refrescaba y
 * el % no.
 *
 * Lo REAL: la pantalla de Inicio y el `ReadingProgressProvider` (con el
 * AsyncStorage simulado de `jest.setup.js`). Un consumidor del mismo provider
 * hace de lector (escribe el % con `updateChapterProgress`, como el lector).
 * El foco: el mock llama al callback del último efecto, como react-navigation
 * (la forma de la sonda S119-homeFoco). Lo demás de Home, de relleno.
 */
import {render, screen, act} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/** One slot per useFocusEffect on the screen, with its last stored effect. */
const mockFocus: {slots: {effect: () => void}[]} = {slots: []};
const focusScreen = () => mockFocus.slots.forEach(s => s.effect());
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    // La forma de @react-navigation/native: un efecto por identidad del
    // callback; el foco llama, en cada useFocusEffect, al callback guardado
    // por su último efecto.
    useFocusEffect: (effect: () => void) => {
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

/** Lo último leído según la base (lo que «Continuar leyendo» referencia). */
const mockDb: {lastRead: {book: string; chapter: number; verse: number}} = {
  lastRead: {book: 'Juan', chapter: 2, verse: 1},
};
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
    getReadingProgress: jest.fn(async () => mockDb.lastRead),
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

const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: undefined,
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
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
import {
  ReadingProgressProvider,
  useReadingProgress,
  type ReadingProgressContextType,
} from '../src/context/ReadingProgressContext';

/** El lector, empujado sobre Inicio: escribe en el MISMO provider. */
const reader: {api: ReadingProgressContextType | null} = {api: null};
function ReaderStandIn() {
  reader.api = useReadingProgress();
  return null;
}

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}
const textOf = (n: {props: {children?: unknown}}) =>
  ([] as unknown[]).concat(n.props.children).join('');
function card() {
  return {
    ref: screen.queryAllByText(/^Juan \d+:\d+$/).map(textOf),
    pct: screen.queryAllByText(/^\d+%$/).map(textOf),
  };
}
function mountHome() {
  return render(
    <ReadingProgressProvider>
      <HomeScreen />
      <ReaderStandIn />
    </ReadingProgressProvider>,
  );
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockFocus.slots = [];
  reader.api = null;
  mockDb.lastRead = {book: 'Juan', chapter: 2, verse: 1};
});

describe('R9-438 — «Continuar leyendo» al volver a Inicio', () => {
  it('leer Juan 3 al 40 % y volver: dice «Juan 3:1» y «40%»', async () => {
    const r = mountHome();
    await flush();
    expect(card()).toEqual({ref: ['Juan 2:1'], pct: ['0%']});

    // The user opens John 3 and reads to 40 %: the reader writes the provider
    // (and the disk), and the database records John 3 as the last read.
    await act(async () => {
      reader.api!.updateChapterProgress('Juan', '3', 40);
      mockDb.lastRead = {book: 'Juan', chapter: 3, verse: 1};
    });
    await flush();
    // Control: the provider holds the new value (what the reader wrote).
    expect(reader.api!.getChapterProgress('Juan', '3')).toBe(40);

    // Back to Home: the focus.
    await act(async () => {
      focusScreen();
    });
    await flush();
    expect(card()).toEqual({ref: ['Juan 3:1'], pct: ['40%']});
    r.unmount();
  });

  // The same closure at cold start: the provider reads the disk AFTER Home's
  // first loadHomeData took its getChapterProgress (over the empty map).
  it('arranque en frío con el 40 % guardado: dice «40%»', async () => {
    await AsyncStorage.setItem(
      'readingProgress',
      JSON.stringify({John: {'3': 40}}),
    );
    mockDb.lastRead = {book: 'Juan', chapter: 3, verse: 1};
    const r = mountHome();
    await flush();
    expect(card()).toEqual({ref: ['Juan 3:1'], pct: ['40%']});
    r.unmount();
  });
});
