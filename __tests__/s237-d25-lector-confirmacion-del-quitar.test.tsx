/**
 * D25 (sesión 237, tercer lector) — la confirmación del ✕ del selector de
 * colores (R9-562) quita lo que hay seleccionado AL PULSAR «Eliminar», no lo
 * que el ✕ leyó y nombró. `requestRemoveHighlight` lee las filas de SU toque
 * (cierre de ese render) y, con nota o categoría, abre el diálogo; el
 * `onConfirm` llama a `handleApplyHighlight(null)` con el cierre del render en
 * que se pulsa. El camino sin diálogo (sin nota) usa la selección del toque
 * (R7 del revisor de D24); este no.
 *
 * C1: un color en espera sobre 3:1 termina mientras el ✕ lee y limpia la
 *     selección (es la misma); el diálogo se abre igual y «Eliminar» no quita
 *     nada (selección vacía).
 * C2: mientras el ✕ lee 3:1 (con nota), el lector suma 3:3 (con otra nota):
 *     el diálogo nombra solo la nota de 3:1 y «Eliminar» se lleva también la
 *     de 3:3, sin haberla nombrado.
 * C3: mientras el ✕ lee 3:1, el lector cambia la selección a [3]: el diálogo
 *     pregunta por la nota de 3:1 y «Eliminar» quita 3:3 y deja 3:1.
 *
 * Las tres fallan hoy (s236-duet-base) y también en el estado anterior a la
 * tanda (c5d1ed1b): son previas. Arnés copiado de
 * s236-rev-d24-aplicar-resaltado (mockRouter fijo fuera de la fábrica).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {Modal} from 'react-native';

type Row = {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};

// eslint-disable-next-line no-var
var mockRows: Row[] = [];
/** The `verse_id`s whose write (upsert or delete) rejects. */
// eslint-disable-next-line no-var
var mockFailOn = new Set<string>();
/** The `verse_id`s whose upsert waits for this promise (then goes on: it
 *  rejects if the verse is in `mockFailOn`, else it writes). */
// eslint-disable-next-line no-var
var mockHoldOn = new Map<string, Promise<void>>();
/** One-shot: the next `SELECT … WHERE verse_id = ?` of this verse waits
 *  for the promise (the ✕'s read before it removes). */
// eslint-disable-next-line no-var
var mockSelectGate: {verseId: string; promise: Promise<void>} | null = null;
/** One-shot: the next chapter SELECT reads the rows AT ITS CALL and hands
 *  them back once the promise resolves (a read sent before a write, whose
 *  answer reaches JS after the write's). */
// eslint-disable-next-line no-var
var mockChapterGate: Promise<void> | null = null;
/** The `verse_id`s whose row a remote delete takes right after the upsert
 *  (the read that follows finds none: `setHighlightColor` → null). */
// eslint-disable-next-line no-var
var mockVanishAfterInsert = new Set<string>();

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number) =>
      [1, 2, 3].map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v}`,
      })),
    ),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    getFavorites: jest.fn(async () => []),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
  return {getSyncEngine: () => engine};
});

// R9-159: un solo router simulado, fijo fuera de la fábrica.
const mockRouter = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
/** The route's params: the screen stays mounted across `router.replace`
 *  (see «S220» in the reader), so a chapter change is new params. */
// eslint-disable-next-line no-var
var mockParams: {book: string; chapter: string} = {book: 'Juan', chapter: '3'};
jest.mock('expo-router', () => {
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
  },
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
      abbreviation: 'RVR1960',
    },
    availableVersions: [],
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const {HighlightService} = jest.requireActual(
    '../src/lib/highlights/HighlightService',
  );
  // The `highlights` table: the statements the reader's paths run.
  const fakeDb = {
    async executeSql(sql: string, params: unknown[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      const out = (rows: Row[]) => ({
        rows: {length: rows.length, _array: rows.map(r => ({...r}))},
      });
      if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
        const g = mockSelectGate;
        if (g && g.verseId === params[0]) {
          mockSelectGate = null;
          await g.promise;
        }
        return out(mockRows.filter(r => r.verse_id === params[0]));
      }
      if (s.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
        const snapshot = out(
          mockRows.filter(
            r => r.book_id === params[0] && r.chapter === params[1],
          ),
        );
        const g = mockChapterGate;
        if (g) {
          mockChapterGate = null;
          await g;
        }
        return snapshot;
      }
      if (s.startsWith('INSERT INTO highlights')) {
        const [id, verseId, bookId, chapter, verse, color, created, updated] =
          params as [
            string,
            string,
            string,
            number,
            number,
            string,
            number,
            number,
          ];
        const hold = mockHoldOn.get(verseId);
        if (hold) await hold;
        if (mockFailOn.has(verseId)) throw new Error('disk I/O error');
        const old = mockRows.find(r => r.verse_id === verseId);
        if (old) {
          old.color = color;
          old.updated_at = updated;
        } else {
          mockRows.push({
            id,
            verse_id: verseId,
            book_id: bookId,
            chapter,
            verse,
            color,
            category: null,
            note: null,
            created_at: created,
            updated_at: updated,
          });
        }
        if (mockVanishAfterInsert.has(verseId)) {
          mockRows = mockRows.filter(r => r.verse_id !== verseId);
        }
        return out([]);
      }
      if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
        if (mockFailOn.has(params[0] as string)) {
          throw new Error('disk I/O error');
        }
        mockRows = mockRows.filter(r => r.verse_id !== params[0]);
        return out([]);
      }
      return out([]);
    },
  };
  const value = {
    achievementService: null,
    highlightService: new HighlightService(fakeDb),
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {markChapterRead: jest.fn(), getPlanDuration: jest.fn()};
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: false};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const value = {
    preferences: actual.DEFAULT_READER_PREFERENCES,
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../src/features/audio');
  const value = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    state: {isPlaying: false, currentVerseIndex: 0, contentVersionId: null},
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => value,
    KaraokeText: () => null,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {HighlightColor} from '../src/lib/highlights';
import {logger} from '../src/lib/utils/logger';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';
import {ConfirmDialog} from '../src/components/ui/ConfirmDialog';

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});

const t = translations.es;

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Mounts the reader on Juan 3, selects the verses IN ORDER, opens the
 *  picker. */
async function openPicker(selected: number[]) {
  const r = render(<ChapterReader />);
  await settle();
  for (const n of selected) {
    fireEvent.press(
      r.getByLabelText(
        t.verse.verseA11yLabel
          .replace('{{n}}', String(n))
          .replace('{{text}}', `texto 3:${n}`),
      ),
    );
    await settle(5);
  }
  fireEvent.press(r.getByText(t.verse.highlight));
  await settle(5);
  return r;
}

const NAME: Record<string, string> = {
  [HighlightColor.YELLOW]: 'amarillo',
  [HighlightColor.GREEN]: 'verde',
};
/** What the store holds, by verse. */
const store = () =>
  Object.fromEntries(mockRows.map(r => [r.verse, NAME[r.color] ?? r.color]));

beforeEach(() => {
  mockRows = [];
  mockFailOn = new Set();
  mockHoldOn = new Map();
  mockSelectGate = null;
  mockChapterGate = null;
  mockVanishAfterInsert = new Set();
  mockParams = {book: 'Juan', chapter: '3'};
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
});

afterAll(() => setAchievementServiceInstance(null));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return {promise, resolve};
}
const tapColor = (r: ReturnType<typeof render>, name: 'green' | 'yellow') =>
  fireEvent.press(
    r.getByLabelText(
      t.verse.highlightInColor.replace(
        '{{color}}',
        t.verse.highlightColorNames[name],
      ),
    ),
  );
const verseLabel = (ch: number, n: number) =>
  t.verse.verseA11yLabel
    .replace('{{n}}', String(n))
    .replace('{{text}}', `texto ${ch}:${n}`);

/** The highlight colour painted on verse `n` of chapter `ch` (by verse, not
 *  just «some verse»: `painted()` of S236 only looks for the colour anywhere;
 *  checked in D20 against S236 as it is: 3:1 verde, 3:2 amarillo). */
function paintOf(r: ReturnType<typeof render>, ch: number, n: number) {
  const node = r.getByLabelText(verseLabel(ch, n));
  const seen = new Set<string>();
  const all = [node, ...node.findAll(() => true)];
  for (const x of all) {
    const json = JSON.stringify(x.props.style ?? null);
    for (const c of Object.keys(NAME)) if (json.includes(c)) seen.add(NAME[c]);
  }
  return [...seen].sort().join('+') || 'nada';
}

const seed = (verse: number, color: string) =>
  mockRows.push({
    id: `h${verse}`,
    verse_id: `John:3:${verse}`,
    book_id: 'John',
    chapter: 3,
    verse,
    color,
    category: null,
    note: null,
    created_at: 1,
    updated_at: 1,
  });
const tapRemove = (r: ReturnType<typeof render>) =>
  fireEvent.press(r.getByLabelText(t.verse.removeHighlight));
const paints = (r: ReturnType<typeof render>, ch = 3) =>
  [1, 2, 3].map(n => paintOf(r, ch, n));

const seedNote = (verse: number, color: string, note: string) =>
  mockRows.push({
    id: `h${verse}`,
    verse_id: `John:3:${verse}`,
    book_id: 'John',
    chapter: 3,
    verse,
    color,
    category: null,
    note,
    created_at: 1,
    updated_at: 1,
  });

describe('D25 — «Eliminar» del ✕ quita lo que el ✕ leyó y nombró', () => {
  it('C1: un color en espera termina mientras el ✕ lee 3:1 (con nota): «Eliminar» quita 3:1', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    const gate = deferred();
    mockHoldOn = new Map([['John:3:1', gate.promise]]);
    const r = await openPicker([1]);
    tapColor(r, 'green'); // espera
    await settle();
    tapRemove(r); // su turno va detrás del verde
    await settle();
    gate.resolve(); // el verde se guarda y su final limpia la selección
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy(); // el diálogo la nombra
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({}); // hoy: {1: 'verde'} (no quita nada)
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('C2: el lector suma 3:3 (con nota) mientras el ✕ lee 3:1: «Eliminar» no se lleva la nota que no nombró', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    seedNote(3, HighlightColor.GREEN, 'nota tres');
    const r = await openPicker([1]);
    const read = deferred();
    mockSelectGate = {verseId: 'John:3:1', promise: read.promise};
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [1, 3]
    await settle(5);
    read.resolve();
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    expect(r.queryByText(/nota tres/)).toBeNull(); // no la nombra
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({3: 'verde'}); // hoy: {} (3:3 y su nota, fuera)
    expect(mockRows.find(x => x.verse === 3)?.note).toBe('nota tres');
    r.unmount();
  });

  it('C3: el lector cambia la selección a [3] mientras el ✕ lee 3:1: «Eliminar» quita 3:1, no 3:3', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    seed(3, HighlightColor.GREEN);
    const r = await openPicker([1]);
    const read = deferred();
    mockSelectGate = {verseId: 'John:3:1', promise: read.promise};
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 1)));
    await settle(5);
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [3]
    await settle(5);
    read.resolve();
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    fireEvent.press(r.getByText(t.delete));
    await settle();
    expect(store()).toEqual({3: 'verde'}); // hoy: {1: 'amarillo'}
    expect(paints(r)).toEqual(['nada', 'nada', 'verde']);
    r.unmount();
  });
});

/** The props of the ✕'s confirm as rendered now (its handlers are the
 *  closures of this render: called later, they are a press that lands
 *  before the reader re-renders). */
function removalDialog(r: ReturnType<typeof render>) {
  const d = r
    .UNSAFE_getAllByType(ConfirmDialog)
    .find(x => x.props.title === t.highlights.deleteTitle);
  if (!d) throw new Error('no removal dialog');
  return d;
}
const goTo = (r: ReturnType<typeof render>, chapter: number) => {
  mockParams = {book: 'Juan', chapter: String(chapter)};
  r.rerender(<ChapterReader />);
};

/**
 * R9-960 (S237c) — lo que el ✕ leyó se guarda al abrir el diálogo y se
 * limpia en TODA salida: «Cancelar», atrás (`onRequestClose`) y el cambio de
 * capítulo. Un «Eliminar» que llega después (en el mismo cuadro, antes de
 * que el diálogo se cierre) no reusa lo guardado.
 */
describe('R9-960 — lo que el ✕ guardó no sobrevive a la salida del diálogo', () => {
  it('C4: «Cancelar» y «Eliminar» en el mismo cuadro: no quita nada', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    const {onCancel, onConfirm} = removalDialog(r).props;
    await act(async () => {
      onCancel();
      onConfirm();
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(mockRows[0]?.note).toBe('nota uno');
    expect(r.queryByText(/nota uno/)).toBeNull();
    r.unmount();
  });

  it('C5: atrás (`onRequestClose`) y «Eliminar» en el mismo cuadro: no quita nada', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    const dialog = removalDialog(r);
    const {onConfirm} = dialog.props;
    const {onRequestClose} = dialog.findByType(Modal).props;
    await act(async () => {
      onRequestClose();
      onConfirm();
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(r.queryByText(/nota uno/)).toBeNull();
    r.unmount();
  });

  it('C6: el capítulo cambia con el diálogo abierto: se cierra, y un «Eliminar» de antes no quita nada (ni al volver)', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    tapRemove(r);
    await settle();
    expect(r.getByText(/nota uno/)).toBeTruthy();
    const {onConfirm} = removalDialog(r).props; // cierre de Juan 3
    goTo(r, 4);
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    goTo(r, 3);
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    await act(async () => {
      onConfirm(); // la pulsación que llegó con el diálogo de Juan 3
    });
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    expect(mockRows[0]?.note).toBe('nota uno');
    expect(paints(r)).toEqual(['amarillo', 'nada', 'nada']);
    r.unmount();
  });

  it('C7: el capítulo cambia mientras el ✕ lee: el diálogo no se abre sobre Juan 4', async () => {
    seedNote(1, HighlightColor.YELLOW, 'nota uno');
    const r = await openPicker([1]);
    const read = deferred();
    mockSelectGate = {verseId: 'John:3:1', promise: read.promise};
    tapRemove(r);
    await settle();
    goTo(r, 4);
    await settle();
    read.resolve();
    await settle();
    expect(r.queryByText(/nota uno/)).toBeNull();
    expect(store()).toEqual({1: 'amarillo'});
    r.unmount();
  });
});
