/**
 * The Highlights gallery (`app/(tabs)/highlights.tsx`) and what its sheets
 * can lose.
 *
 * R9-562 (the gallery half) — the trash confirmed with «¿Quieres quitar este
 * resaltado?», which did not say that the highlight's note and category go
 * with it (they live in the same row).
 *
 * Lo REAL: the screen, the real `HighlightService` over an in-memory table,
 * the real `ConfirmDialog`. Lo sustituido: the bible text lookup, the sync
 * engine (a spy), the share modal.
 */
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import HighlightsScreen from '../app/(tabs)/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {translations} from '../src/i18n/translations';

type Row = Record<string, unknown>;
const table: Row[] = [];
const fakeDb = {
  async executeSql(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, ' ').trim();
    let rows: Row[] = [];
    if (s.startsWith('SELECT * FROM highlights WHERE verse_id = ?')) {
      rows = table.filter(r => r.verse_id === params[0]).slice(0, 1);
    } else if (s.startsWith('SELECT * FROM highlights ORDER BY')) {
      rows = [...table];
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
const mockQueueDelete = jest.fn();

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    useRouter: () => ({push: jest.fn(), back: jest.fn()}),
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
  getSyncEngine: () => ({
    queueWrite: jest.fn(),
    queueDelete: (...a: unknown[]) => mockQueueDelete(...a),
  }),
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

function seed(extra: Row = {}) {
  table.length = 0;
  table.push({
    id: 'h1',
    verse_id: 'Genesis_1_1',
    book_id: 'Genesis',
    chapter: 1,
    verse: 1,
    color: 'yellow',
    category: null,
    note: null,
    created_at: 1,
    updated_at: 1,
    ...extra,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  seed();
});

describe('R9-562 — the gallery trash names what goes with the highlight', () => {
  it('with a note and a category, the confirm quotes the note and names the category', async () => {
    seed({note: 'mi nota a mano', category: 'promise'});
    const r = render(<HighlightsScreen />);
    const trash = await r.findAllByLabelText(t.delete);
    fireEvent.press(trash[0]);

    // The row itself shows the note too: the dialog's message is the one
    // that carries the question.
    const message = r.getByText(new RegExp(t.highlights.deleteMessage));
    expect(message.props.children).toContain('mi nota a mano');
    expect(message.props.children).toContain(t.highlights.categories.promise);
  });

  it('a bare highlight keeps the plain question', async () => {
    const r = render(<HighlightsScreen />);
    const trash = await r.findAllByLabelText(t.delete);
    fireEvent.press(trash[0]);
    await waitFor(() =>
      expect(r.getByText(t.highlights.deleteMessage)).toBeTruthy(),
    );
  });
});
