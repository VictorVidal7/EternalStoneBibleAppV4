/**
 * R9-659 — un versículo ya guardado como dos cartas del mazo («Génesis/3/15»,
 * de una app vieja, y «Genesis/3/15», la canónica) se mostraba dos veces: dos
 * filas, los conteos de `stats` contándolo dos veces, y quitarlo (desde el
 * mazo o desde Favoritos) pedía dos toques.
 *
 * Decidido (CONTINUAR §7): las dos cartas se LEEN como una; no se borra ni se
 * renombra nada de la nube por defecto, y `applyRemoteUpsert` no se toca. El
 * arreglo, en `MemoryDeckContext`: `cards` (y con ella `dueCards` y `stats`)
 * da una carta por versículo, la repasada por última vez; `removeCard` quita
 * las dos claves de un toque (dos `queueDelete`, pedidos por el usuario).
 * Repasar escribe en la clave pedida, como antes.
 *
 * Lo REAL: el `MemoryDeckProvider` sobre el AsyncStorage simulado, su adapter
 * de sync, las pantallas del mazo y de Favoritos enteras, el
 * `FavoritesProvider` sobre una tabla en memoria y el `ConfirmDialog`. Lo
 * sustituido: la cola del motor (un registro) y las hojas de las pantallas.
 */
import {Text} from 'react-native';
import {act, fireEvent, render, cleanup} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {MemoryCard} from '@lib/memory/srs';

type FavRow = Record<string, unknown> & {id: string};
// eslint-disable-next-line no-var
var mockFavRows: FavRow[] = [];
/** La cola del motor: `W <id> r<reviewCount>` y `D <id> r<reviewCount>`. */
// eslint-disable-next-line no-var
var mockCola: string[] = [];
// eslint-disable-next-line no-var, @typescript-eslint/no-explicit-any
var mockAdapters: Record<string, any> = {};

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () => [...mockFavRows]),
    removeFavorite: jest.fn(async () => undefined),
    getFavoriteById: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {
    queueWrite: (_: string, id: string, d: {reviewCount: number}) =>
      mockCola.push(`W ${id} r${d.reviewCount}`),
    queueDelete: (_: string, id: string, d: {reviewCount: number}) =>
      mockCola.push(`D ${id} r${d.reviewCount}`),
  };
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});
jest.mock('../src/context/SyncEngineContext', () => {
  const value = {
    engine: {
      register: (a: {collection: string}) => (mockAdapters[a.collection] = a),
      unregister: () => undefined,
    },
  };
  return {useSyncEngineOptional: () => value};
});
jest.mock('../src/lib/memory/reviewEventStore', () => ({
  __esModule: true,
  getAllReviewEvents: jest.fn().mockResolvedValue([]),
  addReviewEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});
jest.mock('@lib/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    gradient: undefined,
    isDark: false,
    mode: 'light',
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useReducedMotion', () => ({useReducedMotion: () => true}));
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  };
  return {useBibleVersion: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {achievementService: null};
  return {useServices: () => value};
});
jest.mock('@/features/audio', () => {
  const value = {loadChapter: jest.fn(), play: jest.fn()};
  return {buildVersePlaylist: jest.fn(), useAudioPlayer: () => value};
});
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@hooks/useMemoryGoal', () => {
  const value = {
    history: {summary: {currentStreak: 0}},
    goal: {met: false, todayCount: 0, goal: 5, fraction: 0},
    milestone: null,
    dismissMilestone: jest.fn(),
  };
  return {useMemoryGoal: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@components/WeeklyChallengeCard', () => ({
  WeeklyChallengeCard: () => null,
}));
jest.mock('@components/MemoryGuideModal', () => ({
  MemoryGuideModal: () => null,
}));
jest.mock('@/features/memory/MemoryVersePickerSheet', () => ({
  MemoryVersePickerSheet: () => null,
}));

import {translations} from '../src/i18n/translations';
import {FavoritesProvider} from '../src/context/FavoritesContext';
import {
  MemoryDeckProvider,
  useMemoryDeck,
  type MemoryDeckContextValue,
} from '../src/context/MemoryDeckContext';
import MemoryDeckScreen from '../app/features/memory/index';
import FavoritesScreen from '../app/(tabs)/favorites';

const t = translations.es;

/** Una carta con `reviewCount` repasos, el último en `lastReviewedAt`. */
const card = (
  key: string,
  reviewCount: number,
  lastReviewedAt: string | null,
  updatedAt: number,
): MemoryCard => {
  const [bookName, chapter, verse] = key.split('/');
  return {
    verseKey: key,
    bookName,
    chapter: Number(chapter),
    verse: Number(verse),
    text: 'texto ' + key,
    version: 'RVR1960',
    box: Math.min(5, reviewCount) as MemoryCard['box'],
    dueAt: '2020-01-01T00:00:00.000Z',
    addedAt: '2019-01-01T00:00:00.000Z',
    lastReviewedAt,
    reviewCount,
    lapseCount: 0,
    ease: 2.4,
    updatedAt,
  };
};
// El par: la vieja en español, más avanzada y repasada después; la canónica.
const ES = card(
  'Génesis/3/15',
  5,
  '2020-06-01T00:00:00.000Z',
  1_591_000_000_000,
);
const EN = card(
  'Genesis/3/15',
  2,
  '2020-03-01T00:00:00.000Z',
  1_583_000_000_000,
);
const JN = card('John/3/16', 1, '2020-02-01T00:00:00.000Z', 1_580_000_000_000);

async function seed(cards: MemoryCard[]) {
  await AsyncStorage.setItem(
    '@memory_deck',
    JSON.stringify(Object.fromEntries(cards.map(c => [c.verseKey, c]))),
  );
}

async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

let deck: MemoryDeckContextValue | null = null;
function Capture() {
  deck = useMemoryDeck();
  return <Text>{deck.cards.length}</Text>;
}
async function mountDeck(screen: React.ReactNode = null) {
  const r = render(
    <FavoritesProvider>
      <MemoryDeckProvider>
        <Capture />
        {screen}
      </MemoryDeckProvider>
    </FavoritesProvider>,
  );
  await settle();
  expect(deck?.hydrated).toBe(true);
  return r;
}
const shown = () => deck!.cards.map(c => [c.verseKey, c.reviewCount]);

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCola = [];
  mockAdapters = {};
  mockFavRows = [];
  deck = null;
});
afterEach(cleanup);

describe('R9-659 — el par ya duplicado se lee como una carta (el provider)', () => {
  it('la lista, los vencidos y los conteos de `stats` cuentan el versículo una vez: la carta repasada por última vez', async () => {
    await seed([ES, EN, JN]);
    await mountDeck();
    expect(shown()).toEqual([
      ['Génesis/3/15', 5],
      ['John/3/16', 1],
    ]);
    expect(deck!.dueCards.map(c => c.verseKey)).toEqual([
      'Génesis/3/15',
      'John/3/16',
    ]);
    expect(deck!.stats).toEqual({total: 2, due: 2, mastered: 1});
    expect(deck!.hasCard('Genesis/3/15')).toBe(true);
    expect(deck!.hasCard('Génesis/3/15')).toBe(true);
    expect(mockCola).toEqual([]);
  });

  it('una carta nunca repasada no tapa a la que tiene repasos, aunque se haya escrito después', async () => {
    await seed([ES, card('Genesis/3/15', 0, null, 1_700_000_000_000)]);
    await mountDeck();
    expect(shown()).toEqual([['Génesis/3/15', 5]]);
  });

  it.each([
    ['Genesis/3/15', 'W Genesis/3/15 r3', [['Genesis/3/15', 3]]],
    ['Génesis/3/15', 'W Génesis/3/15 r6', [['Génesis/3/15', 6]]],
  ])(
    'repasar con «%s» escribe en esa clave, como antes, y es la carta que se ve después',
    async (key, write, after) => {
      await seed([ES, EN]);
      await mountDeck();
      act(() => deck!.reviewCard(key, 'good'));
      // Lo que recibe el motor no cambia: la clave pedida, ella sola.
      expect(mockCola).toEqual([write]);
      expect(shown()).toEqual(after);
      expect(deck!.stats.total).toBe(1);
    },
  );

  it.each([
    ['Genesis/3/15', ['D Genesis/3/15 r2', 'D Génesis/3/15 r5']],
    ['Génesis/3/15', ['D Génesis/3/15 r5', 'D Genesis/3/15 r2']],
  ])(
    'quitar con «%s» quita las dos claves de un toque',
    async (key, deletes) => {
      await seed([ES, EN, JN]);
      await mountDeck();
      act(() => deck!.removeCard(key));
      expect(mockCola).toEqual(deletes);
      expect(deck!.hasCard('Genesis/3/15')).toBe(false);
      expect(shown()).toEqual([['John/3/16', 1]]);
      // Un segundo toque ya no tiene qué quitar.
      act(() => deck!.removeCard(key));
      expect(mockCola).toEqual(deletes);
      // El adapter ya no tiene ninguna de las dos.
      const ad = mockAdapters.memoryCards;
      expect(await ad.getLocal('Genesis/3/15')).toBeNull();
      expect(await ad.getLocal('Génesis/3/15')).toBeNull();
    },
  );

  it.each([
    ['Génesis/3/15', EN, ES],
    ['Genesis/3/15', ES, EN],
  ])(
    'llega de la nube «%s» sobre la otra: una carta en la lista; el adapter sigue respondiendo por cada clave',
    async (id, local, remote) => {
      await seed([local]);
      await mountDeck();
      const ad = mockAdapters.memoryCards;
      await act(async () => {
        await ad.applyRemoteUpsert(id, {
          ...remote,
          reviewCount: 9,
          lastReviewedAt: '2020-09-01T00:00:00.000Z',
          updatedAt: 1_599_000_000_000,
        });
      });
      expect(shown()).toEqual([[id, 9]]);
      expect(deck!.stats.total).toBe(1);
      // El motor sigue viendo las dos (ni se fusionan ni se borran).
      expect((await ad.getLocal(local.verseKey)).reviewCount).toBe(
        local.reviewCount,
      );
      expect((await ad.getLocal(id)).reviewCount).toBe(9);
      expect(
        (await ad.pullAllLocal()).map((e: {id: string}) => e.id).sort(),
      ).toEqual(['Genesis/3/15', 'Génesis/3/15']);
      expect(mockCola).toEqual([]);
    },
  );
});

describe('R9-659 — las pantallas reales', () => {
  it('el mazo muestra una fila y su papelera quita las dos claves', async () => {
    await seed([ES, EN]);
    const r = await mountDeck(<MemoryDeckScreen />);
    const trash = r.getAllByLabelText(t.memory.removeFromDeck);
    expect(trash).toHaveLength(1);
    fireEvent.press(trash[0]);
    await settle();
    fireEvent.press(r.getByText(t.memory.remove.confirm));
    await settle();
    expect(mockCola).toEqual(['D Génesis/3/15 r5', 'D Genesis/3/15 r2']);
    expect(deck!.cards).toEqual([]);
  });

  it.each(['Génesis', 'Genesis'])(
    'Favoritos (libro «%s»): un toque quita la carta y el botón vuelve a «agregar»',
    async book => {
      mockFavRows = [
        {
          id: 'fav_1',
          verseId: 'Genesis_3_15',
          book,
          chapter: 3,
          verse: 15,
          text: 'pondré enemistad',
          category: 'other',
          rating: 5,
          tags: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ];
      await seed([ES, EN]);
      const r = await mountDeck(<FavoritesScreen />);
      fireEvent.press(r.getByLabelText(t.memory.removeFromDeck));
      await settle();
      expect(mockCola.sort()).toEqual([
        'D Genesis/3/15 r2',
        'D Génesis/3/15 r5',
      ]);
      expect(r.queryByLabelText(t.memory.removeFromDeck)).toBeNull();
      expect(r.getByLabelText(t.memory.addToDeck)).toBeTruthy();
    },
  );
});
