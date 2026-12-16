/**
 * R9-953 (S234) — the highlight gallery's note editor with a note longer
 * than the screen. Measured on the emulator (S233): the edit card grew with
 * the text and left its title, the cap notice, «Cancelar» and «Guardar» off
 * the screen. Now the card has a height cap, only the note field gives way
 * (it scrolls its text), and the rest stays. The layout itself is not
 * measured here (see helpers/sheetHeight.ts for what is read instead).
 *
 * Same harness as highlightsNoteCap.test.tsx (the real service over an
 * in-memory table).
 */
import {render, fireEvent} from '@testing-library/react-native';
import HighlightsScreen from '../app/(tabs)/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {translations} from '../src/i18n/translations';
import {NOTE_MAX_CHARS, capNotice} from '../src/lib/limits/syncedFieldCaps';
import {
  hugsShortContent,
  rightAbove,
  sheetReport,
  theOneInASheet,
} from './helpers/sheetHeight';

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

async function openEditor() {
  const r = render(<HighlightsScreen />);
  const edit = await r.findAllByLabelText(t.edit);
  fireEvent.press(edit[0]);
  await r.findByText(t.highlights.save);
  return r;
}

const STAYS = 'capped, does not scroll, stays in view';
const SCROLLS = 'capped, scrolls inside, can leave the view';

it('a note over the cap: the title, the notice, «Cancelar» and «Guardar» stay; the note scrolls in its field', async () => {
  const r = await openEditor();
  const note = 'Linea de una nota de prueba del tope.\n'.repeat(
    Math.ceil((NOTE_MAX_CHARS + 10) / 38),
  );
  const input = r.getByPlaceholderText(t.highlights.notePlaceholder);
  fireEvent.changeText(input, note);
  expect(
    sheetReport({
      title: theOneInASheet(r.getAllByText('Génesis 1:1')),
      capNotice: r.getByText(
        capNotice(
          t.notes.tooLong,
          {count: note.trim().length, max: NOTE_MAX_CHARS},
          'es',
        ),
      ),
      cancel: r.getByText(t.cancel),
      save: r.getByText(t.highlights.save),
      note: r.getByPlaceholderText(t.highlights.notePlaceholder),
    }),
  ).toEqual({
    title: STAYS,
    capNotice: STAYS,
    cancel: STAYS,
    save: STAYS,
    note: SCROLLS,
  });
  // The notice says why «Guardar» is held: right above the actions, not
  // under the field with the categories between.
  const notice = r.getByText(
    capNotice(
      t.notes.tooLong,
      {count: note.trim().length, max: NOTE_MAX_CHARS},
      'es',
    ),
  );
  expect(rightAbove(notice, r.getByText(t.highlights.save))).toBe(true);
});

it('a short note: the card is not stretched to its cap', async () => {
  const r = await openEditor();
  expect(
    hugsShortContent(r.getByPlaceholderText(t.highlights.notePlaceholder)),
  ).toBe(true);
});
