/**
 * R9-500 — the header arrow of «Orar la Escritura» left the walk with no
 * question and dropped what was written (the system back steps a verse).
 * R9-501 — after saving, `saved` never went back to false: a prayer written
 * afterwards had no save button. The real screen, the real usePrayerJournal and
 * prayerStore over the AsyncStorage mock, verses from the real seed database.
 */
import {
  render,
  fireEvent,
  waitFor,
  cleanup,
  screen,
  act,
  renderHook,
} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {usePrayerJournal} from '../src/hooks/usePrayerJournal';

const path = require('path');
const {DatabaseSync} = require('node:sqlite');
const mockSeed = new DatabaseSync(
  path.join(__dirname, '..', 'assets', 'bible-seed.db'),
  {readOnly: true},
);

const mockRouter = {
  back: jest.fn(),
  push: jest.fn(),
  replace: jest.fn(),
  canGoBack: () => true,
};
const mockParams: {passageId?: string} = {passageId: 'psalm-142'};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void | (() => void)) => {
    const React = require('react');
    React.useEffect(() => cb(), []);
  },
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View: RNView} = require('react-native');
  return {LinearGradient: RNView};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('@context/ToastLayer', () => ({ToastHost: () => null}));
const mockTheme = {
  colors: {
    background: '#000000',
    card: '#111111',
    cardSolid: '#111111',
    overlay: '#00000099',
    error: '#ff5555',
    border: '#222222',
    primary: '#6366f1',
    primaryDark: '#4338ca',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
    onPrimary: '#ffffff',
  },
  gradient: {headerColors: ['#000', '#000', '#000']},
  highContrast: false,
  isDark: true,
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
const mockBack: {current: null | (() => boolean)} = {current: null};
jest.mock('@hooks/useBackHandlerStep', () => ({
  useBackHandlerStep: (h: () => boolean) => {
    mockBack.current = h;
  },
}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(
      async (
        bookId: number,
        chapter: number,
        verse: number,
        version: string,
      ) => {
        const row = mockSeed
          .prepare(
            'SELECT text FROM verses WHERE version=? AND book_id=? AND chapter=? AND verse=?',
          )
          .get(version, bookId, chapter, verse);
        return row ? {text: row.text} : null;
      },
    ),
  },
}));

import ScripturePrayerWalkScreen from '../app/features/prayer/scripture/[passageId]';

const es = require('../src/i18n/translations').translations.es;
const ts = es.scripturePrayer;
const KEY = '@prayer_requests_v1';

async function stored() {
  const raw = await AsyncStorage.getItem(KEY);
  return raw ? JSON.parse(raw) : null;
}

async function begin(firstRef: string) {
  fireEvent.press(screen.getByText(ts.begin));
  await screen.findByText(firstRef);
}

async function writeAndNext(text: string | null, nextRef: string | null) {
  const input = await screen.findByPlaceholderText(ts.yourPrayerPlaceholder);
  if (text !== null) fireEvent.changeText(input, text);
  const btn = screen.queryByText(ts.next) ?? screen.getByText(ts.finish);
  fireEvent.press(btn);
  if (nextRef) await screen.findByText(nextRef);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockToast.success.mockClear();
  mockRouter.back.mockClear();
  mockRouter.replace.mockClear();
  mockBack.current = null;
  mockParams.passageId = 'psalm-142';
});
afterEach(() => cleanup());

describe('R9-500 — the header arrow asks before dropping what is written', () => {
  it('with an unsaved prayer: asks; Stay keeps the walk, Leave goes back', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    fireEvent.changeText(
      await screen.findByPlaceholderText(ts.yourPrayerPlaceholder),
      'Señor, escucha mi voz',
    );
    fireEvent.press(screen.getByLabelText(es.bible.back));
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(await screen.findByText(ts.leaveConfirmTitle)).toBeTruthy();

    fireEvent.press(screen.getByLabelText(ts.leaveConfirmStay));
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(
      screen.getByPlaceholderText(ts.yourPrayerPlaceholder).props.value,
    ).toBe('Señor, escucha mi voz');

    fireEvent.press(screen.getByLabelText(es.bible.back));
    fireEvent.press(screen.getByLabelText(ts.leaveConfirmLeave));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it('control: nothing written, the arrow leaves at once', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    fireEvent.press(screen.getByLabelText(es.bible.back));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(ts.leaveConfirmTitle)).toBeNull();
  });

  it('B3: the system back on the intro, with a prayer unsaved, asks too', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    fireEvent.changeText(
      await screen.findByPlaceholderText(ts.yourPrayerPlaceholder),
      'algo escrito',
    );
    // On a verse the system back steps back to the intro...
    let handled: boolean | undefined;
    act(() => {
      handled = mockBack.current?.();
    });
    expect(handled).toBe(true);
    await screen.findByText(ts.begin);
    // ...and on the intro it asks instead of letting the route close.
    act(() => {
      handled = mockBack.current?.();
    });
    expect(handled).toBe(true);
    expect(await screen.findByText(ts.leaveConfirmTitle)).toBeTruthy();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('B3 control: the system back on the intro with nothing written lets go', async () => {
    render(<ScripturePrayerWalkScreen />);
    let handled: boolean | undefined;
    act(() => {
      handled = mockBack.current?.();
    });
    expect(handled).toBe(false);
    expect(screen.queryByText(ts.leaveConfirmTitle)).toBeNull();
  });
});

describe('R9-501 — a prayer written after saving can be saved', () => {
  it('shows the save button again and adds the new verse to the same entry', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    await writeAndNext('Primera oración', 'Salmos 142:2');
    for (let i = 2; i <= 7; i++)
      await writeAndNext(null, i < 7 ? 'Salmos 142:' + (i + 1) : null);
    fireEvent.press(await screen.findByText(ts.saveJournalButton));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(ts.saveJournalButton)).toBeNull();

    // Back to verse 7 (system back), write, finish again.
    act(() => {
      mockBack.current?.();
    });
    await screen.findByText('Salmos 142:7');
    await writeAndNext('Segunda oración', null);

    fireEvent.press(await screen.findByText(ts.saveJournalButton));
    await waitFor(() => expect(mockToast.success).toHaveBeenCalledTimes(2));
    const list: Array<{detail: string}> = await stored();
    expect(list.map(r => r.detail)).toEqual([
      'Salmos 142:1: Primera oración\n\nSalmos 142:7: Segunda oración',
    ]);
    expect(screen.queryByText(ts.saveJournalButton)).toBeNull();
  });
});

/** System back to verse `from` (through verse 7), writes `text`, finishes. */
async function rewriteVerse(from: number, text: string) {
  act(() => {
    mockBack.current?.();
  });
  await screen.findByText('Salmos 142:7');
  for (let v = 6; v >= from; v--) {
    fireEvent.press(screen.getByText(ts.prev));
    await screen.findByText('Salmos 142:' + v);
  }
  for (let v = from; v <= 7; v++)
    await writeAndNext(
      v === from ? text : null,
      v < 7 ? `Salmos 142:${v + 1}` : null,
    );
}

async function saveAndWait(times: number) {
  fireEvent.press(await screen.findByText(ts.saveJournalButton));
  await waitFor(() => expect(mockToast.success).toHaveBeenCalledTimes(times));
}

type Row = {id: string; title: string; detail: string};

describe('B2 (R9-501) — saving again updates the entry instead of duplicating it', () => {
  it('a corrected verse replaces the old text in the same entry', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    for (let v = 1; v <= 7; v++)
      await writeAndNext(
        v === 1 ? 'Señor ayúdame' : null,
        v < 7 ? `Salmos 142:${v + 1}` : null,
      );
    await saveAndWait(1);
    const [first]: Row[] = await stored();

    await rewriteVerse(1, 'Señor, ayúdame hoy');
    await saveAndWait(2);
    const list: Row[] = await stored();
    expect(list.map(r => [r.id, r.title, r.detail])).toEqual([
      [
        first.id,
        ts.passages['psalm-142'].title,
        'Salmos 142:1: Señor, ayúdame hoy',
      ],
    ]);
  });

  it('two verses saved, one corrected: one entry keeps both, the corrected one new', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    await writeAndNext('uno', 'Salmos 142:2');
    for (let v = 2; v <= 7; v++)
      await writeAndNext(
        v === 2 ? 'dos' : null,
        v < 7 ? `Salmos 142:${v + 1}` : null,
      );
    await saveAndWait(1);

    await rewriteVerse(2, 'dos corregido');
    await saveAndWait(2);
    const list: Row[] = await stored();
    expect(list.map(r => r.detail)).toEqual([
      'Salmos 142:1: uno\n\nSalmos 142:2: dos corregido',
    ]);
  });

  it('the entry deleted from the journal between the two saves is written anew', async () => {
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    for (let v = 1; v <= 7; v++)
      await writeAndNext(
        v === 1 ? 'uno' : null,
        v < 7 ? `Salmos 142:${v + 1}` : null,
      );
    await saveAndWait(1);
    await AsyncStorage.setItem(KEY, JSON.stringify([]));

    await rewriteVerse(3, 'tres');
    await saveAndWait(2);
    const list: Row[] = await stored();
    expect(list.map(r => r.detail)).toEqual([
      'Salmos 142:1: uno\n\nSalmos 142:3: tres',
    ]);
  });

  // The screen only rewrites what it wrote itself and nobody changed since.
  it.each([
    ['text', {detail: 'Mi oración, corregida a mano'}],
    ['title', {title: 'Mi título'}],
    ['category', {category: 'thanksgiving' as const}],
  ])(
    'an entry whose %s was edited in the journal is left intact; the walk goes to a new one',
    async (_what, change) => {
      const journal = renderHook(() => usePrayerJournal());
      render(<ScripturePrayerWalkScreen />);
      await begin('Salmos 142:1');
      for (let v = 1; v <= 7; v++)
        await writeAndNext(
          v === 1 ? 'uno' : null,
          v < 7 ? `Salmos 142:${v + 1}` : null,
        );
      await saveAndWait(1);
      const [mine]: Array<Row & {category: 'supplication'}> = await stored();
      const handEdited = {
        title: mine.title,
        detail: mine.detail,
        category: mine.category,
        ...change,
      };
      await act(() => journal.result.current.edit(mine.id, handEdited));

      await rewriteVerse(3, 'tres');
      await saveAndWait(2);
      const list: Array<Row & {category: string}> = await stored();
      expect(list.length).toBe(2);
      expect(list.find(r => r.id === mine.id)).toMatchObject(handEdited);
      expect(list.find(r => r.id !== mine.id)?.detail).toBe(
        'Salmos 142:1: uno\n\nSalmos 142:3: tres',
      );
    },
  );

  it('a walk that shrinks from two parts to one leaves a single entry', async () => {
    const long = (c: string) => c.repeat(600);
    render(<ScripturePrayerWalkScreen />);
    await begin('Salmos 142:1');
    await writeAndNext(long('a'), 'Salmos 142:2');
    for (let v = 2; v <= 7; v++)
      await writeAndNext(
        v === 2 ? long('b') : null,
        v < 7 ? `Salmos 142:${v + 1}` : null,
      );
    await saveAndWait(1);
    expect(((await stored()) as Row[]).length).toBe(2);

    await rewriteVerse(2, 'corta');
    await saveAndWait(2);
    const list: Row[] = await stored();
    expect(list.map(r => [r.title, r.detail])).toEqual([
      [
        ts.passages['psalm-142'].title,
        `Salmos 142:1: ${long('a')}\n\nSalmos 142:2: corta`,
      ],
    ]);
  });
});
