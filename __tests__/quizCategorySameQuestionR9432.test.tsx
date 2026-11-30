/**
 * R9-432 — en el quiz, al cambiar de categoría con la pregunta 1 ya
 * respondida, si la ronda nueva empezaba con la MISMA pregunta el panel
 * quedaba respondido sobre el orden nuevo de opciones: `QuizPanel` iba con
 * `key={current.id}`, React no lo remontaba, y su `selected` viejo se
 * comparaba con el `correctPosition` nuevo («Incorrecto» sobre un acierto, y
 * la pregunta no contaba en la ronda).
 *
 * Lo REAL: la pantalla del quiz, el `QuizPanel`, el banco y el armado de la
 * ronda; `Math.random` sembrado (la forma de la sonda S118-quizMismaClave).
 * Lo sustituido: los contextos (objetos estables) y el tema.
 */
import {render, fireEvent, screen} from '@testing-library/react-native';
import QuizScreen from '../app/features/quiz/index';
import {QUIZ_BANK, QUIZ_CATEGORIES} from '../src/features/quiz/quizBank';

// ONE router object, like the real useRouter() (R9-159): a fresh one per
// render would hide a useCallback that is missing a dependency.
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
const mockPremium = {isPremium: false};
jest.mock('@context/PremiumContext', () => ({usePremium: () => mockPremium}));
const mockSheet = {open: jest.fn()};
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => mockSheet,
}));
const mockDeck = {
  hasCard: () => false,
  addCard: jest.fn(),
  reviewCard: jest.fn(),
};
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => mockDeck,
}));
const mockStats = {
  loaded: true,
  stats: {},
  summary: {},
  recordRoundResult: jest.fn(),
};
jest.mock('@/hooks/useQuizStats', () => ({useQuizStats: () => mockStats}));

const tq = mockLang.t.quiz;

/** The question on screen: its prompt AND its 4 options (prompts repeat). */
function currentId(): string | null {
  const ids = QUIZ_BANK.filter(
    q =>
      screen.queryAllByText(tq.bank[q.id].question).length > 0 &&
      tq.bank[q.id].options.every(
        (o: string) => screen.queryAllByLabelText(o).length > 0,
      ),
  ).map(q => q.id);
  if (ids.length > 1) throw new Error('ambiguous: ' + ids.join(','));
  return ids[0] ?? null;
}
const answered = () =>
  !!(screen.queryByLabelText(tq.next) || screen.queryByLabelText(tq.finish));
function verdict(): string | null {
  if (screen.queryByText(tq.correct)) return 'correct';
  if (screen.queryByText(tq.wrong)) return 'wrong';
  return null;
}

let seed = 118;
beforeEach(() => {
  seed = 118;
  jest.spyOn(Math, 'random').mockImplementation(() => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  });
});
afterEach(() => jest.restoreAllMocks());

describe('R9-432 — cambiar de categoría con la pregunta respondida', () => {
  it('la ronda nueva arranca sin responder, también si empieza con la MISMA pregunta', () => {
    const sizes: Record<string, number> = {};
    for (const c of QUIZ_CATEGORIES) {
      sizes[c] = QUIZ_BANK.filter(q => q.category === c).length;
    }
    const same: Record<string, unknown>[] = [];
    const other: Record<string, unknown>[] = [];
    for (let trial = 0; trial < 60 && same.length < 2; trial++) {
      const view = render(<QuizScreen />);
      const q0 = currentId()!;
      const spec = QUIZ_BANK.find(q => q.id === q0)!;
      // Answer question 1 RIGHT.
      fireEvent.press(
        screen.getByLabelText(tq.bank[q0].options[spec.correctIndex]),
      );
      expect(verdict()).toBe('correct');
      // Switch to that question's own category (free since T18b).
      fireEvent.press(screen.getByLabelText(tq.categories[spec.category]));
      const row = {
        trial,
        q0,
        category: spec.category,
        answered: answered(),
        verdict: verdict(),
        // The new round's header: question 1, no score, no mistakes.
        question1: !!screen.queryByText(
          tq.questionOf
            .replace('{{n}}', '1')
            .replace('{{total}}', String(Math.min(8, sizes[spec.category]))),
        ),
        score0: !!screen.queryByText(`${tq.score}: 0`),
        mistakes0: !!screen.queryByText(`${tq.mistakes}: 0`),
      };
      (currentId() === q0 ? same : other).push(row);
      view.unmount();
    }
    const fresh = {
      answered: false,
      verdict: null,
      question1: true,
      score0: true,
      mistakes0: true,
    };
    const shape = (r: Record<string, unknown>) => ({
      answered: r.answered,
      verdict: r.verdict,
      question1: r.question1,
      score0: r.score0,
      mistakes0: r.mistakes0,
    });
    // The seed reaches the case (the same question first in the new round).
    expect(same.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);
    // Control: a new round that starts with another question is fresh.
    expect(other.map(shape)).toEqual(other.map(() => fresh));
    // The finding: with the same question, the panel is fresh too.
    expect(same.map(shape)).toEqual(same.map(() => fresh));
  });
});
