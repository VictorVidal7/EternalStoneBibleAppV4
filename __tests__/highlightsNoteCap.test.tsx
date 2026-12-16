/**
 * R9-945 (S232) — the highlight gallery's note editor and the note cap of
 * the Firestore rules (`NOTE_MAX_CHARS`). Over the cap, the editor says so
 * under the field and Save writes nothing (a toast with the cap, the draft
 * kept). A highlight whose note is already over the cap (from before the
 * rules, or another device) opens whole, can be shortened, and its category
 * can change with the note left as it is.
 *
 * Same harness as highlightsSaveEditorRejects.test.tsx (the real service
 * over an in-memory table).
 */
import {render, fireEvent, act} from '@testing-library/react-native';
import HighlightsScreen from '../app/(tabs)/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {translations} from '../src/i18n/translations';
import {NOTE_MAX_CHARS, capNotice} from '../src/lib/limits/syncedFieldCaps';

type Row = Record<string, unknown>;
// eslint-disable-next-line no-var
var mockSeedNote = 'nota vieja';
const table: Row[] = [];
const fakeDb = {
  async executeSql(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, ' ').trim();
    let rows: Row[] = [];
    if (s.startsWith('SELECT * FROM highlights WHERE verse_id = ?')) {
      rows = table.filter(r => r.verse_id === params[0]).slice(0, 1);
    } else if (s.startsWith('SELECT * FROM highlights ORDER BY')) {
      rows = [...table];
    } else if (s.startsWith('UPDATE highlights')) {
      const row = table.find(r => r.verse_id === params[params.length - 1]);
      if (row) row.note = params[1];
    } else if (s.startsWith('DELETE FROM highlights')) {
      const i = table.findIndex(r => r.verse_id === params[0]);
      if (i >= 0) table.splice(i, 1);
    }
    return {rows: {length: rows.length, _array: rows}};
  },
};
const mockService = new HighlightService(fakeDb as never);

const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
  warning: jest.fn(),
};
const mockQueueWrite = jest.fn();

// ONE object, like the real `useRouter()` (R9-159): a fresh one per render
// rebuilds every callback that lists `router` and hides a stale handler.
const mockRouter = {push: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => mockRouter,
    useFocusEffect: (cb: () => void) => React.useEffect(cb, [cb]),
  };
});
jest.mock('../src/hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#000000'});
  const gradient = new Proxy({}, {get: () => ['#000000', '#111111']});
  return {useTheme: () => ({isDark: false, colors, gradient})};
});
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('../src/hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: {id: 'RVR1960', language: 'es'}}),
}));
jest.mock('../src/context/ServicesContext', () => ({
  useServices: () => ({highlightService: mockService}),
}));
jest.mock('../src/context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn(() => Promise.resolve({text: 'En el principio'})),
  },
}));
jest.mock('../src/lib/sync', () => ({
  getSyncEngine: () => ({queueWrite: mockQueueWrite, queueDelete: jest.fn()}),
}));
jest.mock('../src/components/insights/HighlightsImageModal', () => ({
  HighlightsImageModal: () => null,
}));
jest.mock('expo-linear-gradient', () => ({
  LinearGradient: ({children}: {children: unknown}) => children,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
  SafeAreaView: ({children}: {children: unknown}) => children,
}));

const t = translations.es;

const unhandled: unknown[] = [];
const onUnhandled = (r: unknown) => unhandled.push(r);
beforeAll(() => process.on('unhandledRejection', onUnhandled));
afterAll(() => process.off('unhandledRejection', onUnhandled));

beforeEach(() => {
  jest.clearAllMocks();
  unhandled.length = 0;
  table.length = 0;
  table.push({
    id: 'h1',
    verse_id: 'Genesis_1_1',
    book_id: 'Genesis',
    chapter: 1,
    verse: 1,
    color: 'yellow',
    category: null,
    note: mockSeedNote,
    created_at: 1,
    updated_at: 1,
  });
});

const big = (n: number) => 'a'.repeat(n);
const tooLong = (count: number) =>
  capNotice(t.notes.tooLong, {count, max: NOTE_MAX_CHARS}, 'es');
const kept = (count: number) =>
  capNotice(t.notes.overCapKept, {count, max: NOTE_MAX_CHARS}, 'es');

async function openEditor() {
  const r = render(<HighlightsScreen />);
  const edit = await r.findAllByLabelText(t.edit);
  fireEvent.press(edit[0]);
  await r.findByText(t.highlights.save);
  return r;
}
async function pressSave(r: ReturnType<typeof render>) {
  await act(async () => {
    fireEvent.press(r.getByText(t.highlights.save));
    await new Promise(res => setTimeout(res, 20));
  });
}
const noteInput = (r: ReturnType<typeof render>) =>
  r.getByPlaceholderText(t.highlights.notePlaceholder);

afterEach(() => {
  mockSeedNote = 'nota vieja';
});

it('control: a note exactly at the cap saves', async () => {
  const r = await openEditor();
  fireEvent.changeText(noteInput(r), big(NOTE_MAX_CHARS));
  expect(r.queryByText(tooLong(NOTE_MAX_CHARS))).toBeNull();
  await pressSave(r);
  expect(mockToast.success).toHaveBeenCalledWith(t.highlights.saved);
  expect(mockQueueWrite).toHaveBeenCalledTimes(1);
  expect(String(table[0].note).length).toBe(NOTE_MAX_CHARS);
});

it('one over: the editor says the cap, Save writes nothing and keeps the draft', async () => {
  const r = await openEditor();
  fireEvent.changeText(noteInput(r), big(NOTE_MAX_CHARS + 1));
  expect(r.getByText(tooLong(NOTE_MAX_CHARS + 1))).toBeTruthy();
  await pressSave(r);
  expect(mockToast.error).toHaveBeenCalledWith(tooLong(NOTE_MAX_CHARS + 1));
  expect(mockToast.success).not.toHaveBeenCalled();
  expect(mockQueueWrite).not.toHaveBeenCalled();
  expect(table[0].note).toBe('nota vieja');
  expect(noteInput(r).props.value.length).toBe(NOTE_MAX_CHARS + 1);
});

// S233 (Duet D9-4) — Save writes the TRIMMED draft: the notice under the
// editor and the toast count that, not the spaces at the end.
it('one over plus spaces at the end: the notice and the toast count the trimmed note', async () => {
  const r = await openEditor();
  fireEvent.changeText(noteInput(r), big(NOTE_MAX_CHARS + 1) + '   ');
  expect(r.getByText(tooLong(NOTE_MAX_CHARS + 1))).toBeTruthy();
  await pressSave(r);
  expect(mockToast.error.mock.calls).toEqual([[tooLong(NOTE_MAX_CHARS + 1)]]);
  expect(mockQueueWrite).not.toHaveBeenCalled();
  expect(table[0].note).toBe('nota vieja');
});

describe('a highlight whose note is already over the cap', () => {
  const STORED_LEN = NOTE_MAX_CHARS + 300;
  beforeEach(() => {
    mockSeedNote = big(STORED_LEN);
    table[0].note = mockSeedNote;
  });

  it('opens whole, says it is over, and shortened (still over) it saves', async () => {
    const r = await openEditor();
    expect(noteInput(r).props.value.length).toBe(STORED_LEN);
    expect(noteInput(r).props.maxLength).toBeUndefined();
    expect(r.getByText(kept(STORED_LEN))).toBeTruthy();
    fireEvent.changeText(noteInput(r), big(STORED_LEN - 1));
    await pressSave(r);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(String(table[0].note).length).toBe(STORED_LEN - 1);
  });

  it('only the category changes, the note left as it is: it saves', async () => {
    const r = await openEditor();
    fireEvent.press(r.getByText(t.highlights.categories.promise));
    await pressSave(r);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
  });

  // S233 (Duet D9-2) — the row changes while the editor is open (a pull of
  // another device shortened the note, still over the cap). Save judges
  // against the row as it is NOW, as the reader's saveNote does: a draft
  // shorter than the copy the editor opened with but longer than the row
  // would be refused by the rules and dropped by the sync queue.
  it('the row was shortened while the editor was open: a draft longer than the row now is refused', async () => {
    const r = await openEditor();
    table[0].note = big(NOTE_MAX_CHARS + 100);
    fireEvent.changeText(noteInput(r), big(NOTE_MAX_CHARS + 200));
    await pressSave(r);
    expect(mockToast.error.mock.calls).toEqual([
      [tooLong(NOTE_MAX_CHARS + 200)],
    ]);
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(String(table[0].note).length).toBe(NOTE_MAX_CHARS + 100);
    // The draft stays in the editor.
    expect(noteInput(r).props.value.length).toBe(NOTE_MAX_CHARS + 200);
  });

  it('control: the row shortened meanwhile, a draft shorter than the row now saves', async () => {
    const r = await openEditor();
    table[0].note = big(NOTE_MAX_CHARS + 100);
    fireEvent.changeText(noteInput(r), big(NOTE_MAX_CHARS + 50));
    await pressSave(r);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    expect(String(table[0].note).length).toBe(NOTE_MAX_CHARS + 50);
  });

  it('made longer: refused, nothing written', async () => {
    const r = await openEditor();
    fireEvent.changeText(noteInput(r), big(STORED_LEN + 1));
    expect(r.getByText(tooLong(STORED_LEN + 1))).toBeTruthy();
    await pressSave(r);
    expect(mockToast.error).toHaveBeenCalledWith(tooLong(STORED_LEN + 1));
    expect(mockQueueWrite).not.toHaveBeenCalled();
    expect(String(table[0].note).length).toBe(STORED_LEN);
  });
});
