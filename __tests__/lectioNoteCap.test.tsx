/**
 * R9-945 (S232) — lectio and the note cap of the Firestore rules
 * (`NOTE_MAX_CHARS`). The prayer is APPENDED to the verse's note
 * (`composeNoteWithPrayer`): the cap is on the note that would be SAVED, not
 * on the prayer field. Over it, «Finish» says so (with the cap) and stays on
 * the step with the prayer kept, as R9-627 does for a failed save; nothing
 * is written or queued.
 *
 * Same harness as lectioPrayerSaveErrorR9627.test.tsx.
 */
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import LectioScreen from '../app/features/lectio';
import {translations} from '../src/i18n/translations';

// Same Pressable swap as guidedDevotionNav.test.tsx.
jest.mock(
  'react-native/Libraries/Components/Touchable/TouchableOpacity',
  () => {
    const ReactActual = require('react');
    const {Pressable} = jest.requireActual('react-native');
    const MockTouchableOpacity = ReactActual.forwardRef(
      ({children, ...props}: Record<string, unknown>, ref: unknown) =>
        ReactActual.createElement(Pressable, {...props, ref}, children),
    );
    return {__esModule: true, default: MockTouchableOpacity};
  },
);

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// rebuilds every callback that lists `router` and hides a stale handler.
const mockRouter = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({book: 'Juan', chapter: '3', verse: '16'}),
  useFocusEffect: (cb: () => void) => cb(),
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
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000000',
      card: '#111111',
      border: '#222222',
      primary: '#6366f1',
      primaryDark: '#4338ca',
      onPrimary: '#ffffff',
      text: '#ffffff',
      textSecondary: '#cccccc',
      textTertiary: '#999999',
    },
    gradient: {colors: ['#000', '#000'], headerColors: ['#000', '#000']},
    highContrast: false,
  }),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
const mockToast = {
  show: jest.fn(),
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('@context/ServicesContext', () => ({
  useServices: () => ({
    achievementService: null,
    notifyAchievements: jest.fn(),
  }),
}));
jest.mock('@context/MemoryDeckContext', () => ({
  useMemoryDeck: () => ({addCard: jest.fn(), hasCard: () => false}),
}));
jest.mock('@/features/audio', () => ({
  useAudioPlayer: () => ({loadChapter: jest.fn(), play: jest.fn()}),
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
const mockRecordDevotion = jest.fn(async () => undefined);
jest.mock('@/features/study/devotionLogStore', () => ({
  recordTodayDevotion: () => mockRecordDevotion(),
}));
const mockQueueWrite = jest.fn();
jest.mock('@lib/sync', () => ({
  getSyncEngine: () => ({
    queueWrite: mockQueueWrite,
    intend: jest.fn(async () => undefined),
  }),
}));
jest.mock('@lib/sync/adapters/notes', () => ({
  buildNoteRemotePayload: (n: unknown) => n,
}));

const VERSE =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
// eslint-disable-next-line no-var
var mockExisting: {note: string} | null = null;
const mockUpdateNote = jest.fn(async () => undefined);
const mockAddNote = jest.fn(async () => 'John_3_16');
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getVerse: jest.fn(async () => ({text: VERSE})),
    getNoteForVerse: jest.fn(async () =>
      mockExisting
        ? {
            id: 'John_3_16',
            book: 'John',
            chapter: 3,
            verse: 16,
            text: VERSE,
            note: mockExisting.note,
            createdAt: '2026-03-01T08:00:00.000Z',
            updatedAt: '2026-03-01T08:00:00.000Z',
          }
        : null,
    ),
    updateNote: (...args: unknown[]) => mockUpdateNote(...(args as [])),
    addNote: (...args: unknown[]) => mockAddNote(...(args as [])),
  },
}));
jest.mock('@lib/utils/logger', () => ({
  logger: {error: jest.fn(), info: jest.fn(), warn: jest.fn()},
}));

import {
  CAP_NOTICE_MS,
  NOTE_MAX_CHARS,
  capNotice,
} from '../src/lib/limits/syncedFieldCaps';
import {
  buildLectioPrayerBlock,
  composeNoteWithPrayer,
} from '../src/features/study/lectio';

const tl = translations.es.lectio;
const PRAYER = 'Señor, gracias porque tu amor me alcanzó primero.';

/** The note the screen would save for `existing` (same date label). */
function composedFor(existing: string | null): string {
  const dateLabel = new Date().toLocaleDateString('es-ES', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const block = buildLectioPrayerBlock(PRAYER, dateLabel, tl.title);
  return existing === null ? block : composeNoteWithPrayer(existing, block);
}

async function walkToFinish(prayer = PRAYER) {
  const screen = render(<LectioScreen />);
  const {findByLabelText, getByLabelText} = screen;
  fireEvent.press(await findByLabelText(tl.next)); // lectio → meditatio
  fireEvent.press(getByLabelText(tl.next)); // → oratio
  fireEvent.changeText(getByLabelText(tl.prayerPlaceholder), prayer);
  fireEvent.press(getByLabelText(tl.next)); // → contemplatio
  return screen;
}

const notice = (count: number) =>
  capNotice(tl.noteTooLong, {count, max: NOTE_MAX_CHARS}, 'es');
/** How long the verse's note may be for PRAYER to fit («\n\n» + block). */
const roomForPrayer = () => NOTE_MAX_CHARS - 2 - composedFor(null).length;
const noteFirst = (count: number) =>
  capNotice(
    tl.noteFullForPrayer,
    {count, max: NOTE_MAX_CHARS, room: roomForPrayer()},
    'es',
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockExisting = null;
});

describe('R9-945 — the lectio prayer and the note cap', () => {
  it('control: a composed note exactly at the cap is saved', async () => {
    const room = NOTE_MAX_CHARS - composedFor('x').length;
    mockExisting = {note: 'x' + 'a'.repeat(room)};
    expect(composedFor(mockExisting.note).length).toBe(NOTE_MAX_CHARS);
    const {getByLabelText} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('the prayer would push the verse note one over the cap: says so, writes nothing, stays', async () => {
    const room = NOTE_MAX_CHARS - composedFor('x').length;
    mockExisting = {note: 'x' + 'a'.repeat(room + 1)};
    const total = composedFor(mockExisting.note).length;
    expect(total).toBe(NOTE_MAX_CHARS + 1);
    // The field alone is short: only the composed note is over.
    expect(PRAYER.length).toBeLessThan(100);

    const {getByLabelText, queryByLabelText, getByDisplayValue} =
      await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        notice(total),
        CAP_NOTICE_MS,
      ),
    );
    expect(mockToast.error.mock.calls[0][0]).toContain('200\u00a0000');
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(mockRecordDevotion).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(queryByLabelText(tl.done)).toBeNull();
    // The prayer is still in its field, one step back.
    fireEvent.press(getByLabelText(tl.back));
    expect(getByDisplayValue(PRAYER)).toBeTruthy();
  });

  // S232 (the principal): the refusal returns from inside handleFinish's
  // `try`; its `finally` must free `savingRef`, or «Finish» stays dead in
  // exactly the case R9-945 creates.
  it('after the refusal, a prayer one shorter fits and «Finish» saves it', async () => {
    const room = NOTE_MAX_CHARS - composedFor('x').length;
    mockExisting = {note: 'x' + 'a'.repeat(room + 1)};
    const {getByLabelText, getByDisplayValue} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    fireEvent.press(getByLabelText(tl.back));
    fireEvent.changeText(getByDisplayValue(PRAYER), PRAYER.slice(0, -1));
    fireEvent.press(getByLabelText(tl.next));
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(String((mockUpdateNote.mock.calls[0] as unknown[])[1]).length).toBe(
      NOTE_MAX_CHARS,
    );
    expect(mockToast.error).toHaveBeenCalledTimes(1);
  });

  it('a verse note already over the cap: a prayer can only grow it, so it is refused', async () => {
    mockExisting = {note: 'n'.repeat(NOTE_MAX_CHARS + 10)};
    const {getByLabelText} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockUpdateNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
    // S233 (Duet D9-1) — and it says the truth: no prayer, however short,
    // fits; the verse's note must go down to what leaves room for this one.
    expect(mockToast.error).toHaveBeenCalledWith(
      noteFirst(composedFor(mockExisting.note).length),
      CAP_NOTICE_MS,
    );
  });

  // S233 (Duet D9-1) — under the cap, but closer to it than the header of a
  // prayer block («🙏 Momento con Dios — date»): no prayer fits either, and
  // «Acorta tu oración» would send the user to try shorter and shorter ones.
  it('a verse note just under the cap, with no room for any prayer: it says to shorten the note, to how much', async () => {
    mockExisting = {note: 'n'.repeat(NOTE_MAX_CHARS - 5)};
    const {getByLabelText} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockToast.error).toHaveBeenCalledWith(
      noteFirst(composedFor(mockExisting.note).length),
      CAP_NOTICE_MS,
    );
    expect(mockUpdateNote).not.toHaveBeenCalled();
  });

  it('the room the notice gives is exact: a verse note of that length takes this prayer', async () => {
    mockExisting = {note: 'n'.repeat(roomForPrayer())};
    expect(composedFor(mockExisting.note).length).toBe(NOTE_MAX_CHARS);
    const {getByLabelText} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  // S233 (Duet D9-3) — the stored note is over the cap but ends in spaces:
  // `composeNoteWithPrayer` trims it, so the composed note is SHORTER than
  // the stored one and the rules (`strOk`) let it through. Judged without
  // the stored note, «Finish» would refuse it: harder than the rules.
  it('a verse note over the cap with trailing spaces: the composed note is shorter, so it is saved', async () => {
    mockExisting = {note: 'n'.repeat(NOTE_MAX_CHARS + 10) + ' '.repeat(500)};
    const composed = composedFor(mockExisting.note);
    expect(composed.length).toBeGreaterThan(NOTE_MAX_CHARS);
    expect(composed.length).toBeLessThan(mockExisting.note.length);
    const {getByLabelText} = await walkToFinish();
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect((mockUpdateNote.mock.calls[0] as unknown[])[1]).toBe(composed);
  });

  it('a new note: a prayer longer than the cap by itself is refused too', async () => {
    const huge = 'p'.repeat(NOTE_MAX_CHARS);
    const {getByLabelText} = await walkToFinish(huge);
    fireEvent.press(getByLabelText(tl.finish));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockAddNote).not.toHaveBeenCalled();
    expect(mockQueueWrite).not.toHaveBeenCalled();
  });
});
