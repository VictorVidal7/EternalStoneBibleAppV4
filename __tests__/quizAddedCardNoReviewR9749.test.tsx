/**
 * R9-749 — en el quiz premium, una tarjeta añadida al mazo en la MISMA ronda
 * recibía un repaso «again» al terminarla, que el usuario nunca hizo:
 * `finishRoundSideEffects` miraba `hasCard` al FINAL de la ronda, cuando la
 * tarjeta recién añadida ya estaba en el mazo. La cabecera de la pantalla
 * dice «ALREADY in the deck»: solo se repasa la que estaba al contestar.
 *
 * Lo REAL: la pantalla del quiz, el `QuizPanel`, el banco, el armado de la
 * ronda y el `MemoryDeckProvider` (con AsyncStorage del mock de jest);
 * `Math.random` sembrado (la forma de la sonda S197 revW2-quizAdd).
 * Lo sustituido: los demás contextos (objetos estables), el tema, el log de
 * eventos de repaso (SQLite) y la búsqueda del texto del versículo en la BD.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import QuizScreen from '../app/features/quiz/index';
import {QUIZ_BANK} from '../src/features/quiz/quizBank';
import {
  MemoryDeckProvider,
  useMemoryDeck,
} from '../src/context/MemoryDeckContext';

// ONE router object, like the real useRouter() (R9-159).
const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React = require('react');
    React.useEffect(() => cb(), []);
  },
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('@lib/a11y/focusTrap', () => ({focusTrapProps: () => ({})}));

const mockTheme = {
  colors: {
    background: '#000000',
    surface: '#111111',
    border: '#222222',
    primary: '#6366f1',
    primaryDark: '#4338ca',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
    error: '#ef4444',
    success: '#22c55e',
    onPrimary: '#ffffff',
  },
  gradient: undefined,
  isDark: false,
  highContrast: false,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
const mockVersion = {
  selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => mockVersion,
}));
jest.mock('@hooks/useContentBottomInset', () => ({
  useContentBottomInset: () => 0,
}));
const mockToast = {success: jest.fn(), error: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
const mockPremium = {isPremium: true};
jest.mock('@context/PremiumContext', () => ({usePremium: () => mockPremium}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
const mockStats = {
  loaded: true,
  stats: {},
  summary: {},
  recordRoundResult: jest.fn(),
};
jest.mock('@/hooks/useQuizStats', () => ({useQuizStats: () => mockStats}));
// The review-event log is SQLite: each `reviewCard` appends one event here.
const mockAddEvent = jest.fn().mockResolvedValue(undefined);
jest.mock('../src/lib/memory/reviewEventStore', () => ({
  __esModule: true,
  getAllReviewEvents: () => Promise.resolve([]),
  addReviewEvent: (e: unknown) => mockAddEvent(e),
  getReviewEventById: jest.fn().mockResolvedValue(null),
  removeReviewEvent: jest.fn().mockResolvedValue(undefined),
}));
// Only the DB text lookup is replaced; refKeyToVerseKey is real.
jest.mock('@/features/quiz/quizVerseLookup', () => {
  const real = jest.requireActual('../src/features/quiz/quizVerseLookup');
  return {
    ...real,
    resolveVerseForAddCard: async (refKey: string, version: string) => {
      const [b, c, v] = refKey.split('/');
      return {
        bookName: b,
        chapter: Number(c),
        verse: Number(v),
        text: 'x',
        version,
      };
    },
  };
});

const tq = mockLang.t.quiz;

/** The question on screen: its prompt AND its 4 options (prompts repeat). */
function currentId(): string {
  const ids = QUIZ_BANK.filter(
    q =>
      screen.queryAllByText(tq.bank[q.id].question).length > 0 &&
      tq.bank[q.id].options.every(
        (o: string) => screen.queryAllByLabelText(o).length > 0,
      ),
  ).map(q => q.id);
  if (ids.length !== 1) throw new Error('current question: ' + ids.join(','));
  return ids[0];
}

let deck: ReturnType<typeof useMemoryDeck> | null = null;
function Cap() {
  deck = useMemoryDeck();
  return null;
}

let seed = 7;
beforeEach(async () => {
  await AsyncStorage.clear();
  mockAddEvent.mockClear();
  deck = null;
  seed = 7;
  jest.spyOn(Math, 'random').mockImplementation(() => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  });
});
afterEach(() => jest.restoreAllMocks());

describe('R9-749 — la tarjeta añadida en la ronda no recibe repaso', () => {
  it('solo se repasa la tarjeta que ya estaba en el mazo al contestar', async () => {
    render(
      <MemoryDeckProvider>
        <Cap />
        <QuizScreen />
      </MemoryDeckProvider>,
    );
    await waitFor(() => expect(deck?.hydrated).toBe(true));

    // The seeded round: its complete-verse questions, in order.
    const verseRefs = QUIZ_BANK.filter(q => q.type === 'complete-verse').map(
      q => q.refKey,
    );
    // Control: one complete-verse verse of the round is in the deck BEFORE
    // the round starts — that one must still get its review.
    const preRef = 'Psalms/23/1';
    expect(verseRefs).toContain(preRef);
    await act(async () => {
      deck!.addCard({
        bookName: 'Psalms',
        chapter: 23,
        verse: 1,
        text: 'x',
        version: 'RVR1960',
      });
    });
    expect(deck!.hasCard(preRef)).toBe(true);

    const added: string[] = [];
    const preAnswered: string[] = [];
    for (let i = 0; i < 8; i++) {
      const id = currentId();
      const q = QUIZ_BANK.find(x => x.id === id)!;
      const wrong = tq.bank[id].options.find(
        (_: string, k: number) => k !== q.correctIndex,
      );
      fireEvent.press(screen.getByLabelText(wrong));
      if (q.type === 'complete-verse') {
        if (q.refKey === preRef) {
          preAnswered.push(q.refKey);
          // Already in the deck: no add-to-deck affordance.
          expect(screen.queryByLabelText(tq.addToDeck)).toBeNull();
        } else {
          await act(async () => {
            fireEvent.press(screen.getByLabelText(tq.addToDeck));
          });
          await waitFor(() => screen.getByLabelText(tq.addToDeckAdded));
          added.push(q.refKey);
        }
      }
      const btn =
        screen.queryByLabelText(tq.next) ?? screen.getByLabelText(tq.finish);
      await act(async () => {
        fireEvent.press(btn);
      });
    }
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });

    // The seed reaches the case: the pre-seeded verse was asked, and at least
    // one other complete-verse card was added during the round.
    expect(preAnswered).toEqual([preRef]);
    expect(added.length).toBeGreaterThan(0);
    for (const k of added) expect(deck!.hasCard(k)).toBe(true);

    const events = mockAddEvent.mock.calls.map(
      c =>
        `${(c[0] as {verseKey: string}).verseKey}:${(c[0] as {grade: string}).grade}`,
    );
    // Only the card that was in the deck when answered gets 'again'.
    expect(events).toEqual([`${preRef}:again`]);
    const reviewCounts = Object.fromEntries(
      deck!.cards.map(c => [c.verseKey, c.reviewCount]),
    );
    expect(reviewCounts[preRef]).toBe(1);
    for (const k of added) expect(reviewCounts[k]).toBe(0);
  });
});
