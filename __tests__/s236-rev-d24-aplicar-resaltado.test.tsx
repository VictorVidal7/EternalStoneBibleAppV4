/**
 * Revisor independiente de S236 D24 (handleApplyHighlight, 28105c19) —
 * el arnés de s236-d24-lector-pinta-y-selecciona-tras-espera (copiado), con
 * tres ganchos más en la tabla falsa: una lectura por versículo que espera
 * (la del ✕ antes de quitar), una lectura de capítulo que devuelve tarde lo
 * que leyó al llamarla, y un borrado remoto entre el upsert y su lectura.
 *
 * R1–R6: lo que el arreglo debe cumplir (pasan). R7: la selección nueva hecha
 * mientras el ✕ lee (fallaba sobre 28105c19: `tapSelection` se tomaba del ref,
 * no de la misma foto que `nums`). R8: previo a D24 (el efecto de carga
 * reemplaza el mapa con lo que leyó); `it.failing`, documentado.
 */
import {act, fireEvent, render} from '@testing-library/react-native';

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

const selectedIn = (r: ReturnType<typeof render>, ch: number) =>
  [1, 2, 3].filter(
    n => r.getByLabelText(verseLabel(ch, n)).props.accessibilityState?.selected,
  );
const pickerOpen = (r: ReturnType<typeof render>) =>
  !!r.queryByLabelText(
    t.verse.highlightInColor.replace(
      '{{color}}',
      t.verse.highlightColorNames.yellow,
    ),
  );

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
async function reopenPicker(r: ReturnType<typeof render>) {
  if (!pickerOpen(r)) {
    fireEvent.press(r.getByText(t.verse.highlight));
    await settle(5);
  }
}
const paints = (r: ReturnType<typeof render>, ch = 3) =>
  [1, 2, 3].map(n => paintOf(r, ch, n));

describe('Revisor D24 — handleApplyHighlight (28105c19)', () => {
  it('R1: dos aplicaciones sobre el MISMO versículo (la 1.ª espera): pinta la última guardada, y es la de la base', async () => {
    const gate = deferred();
    mockHoldOn = new Map([['John:3:2', gate.promise]]);
    const r = await openPicker([2]);
    tapColor(r, 'green');
    await settle();
    await reopenPicker(r);
    tapColor(r, 'yellow'); // en la cadena de 3:2, detrás del verde
    await settle();
    expect(store()).toEqual({});
    gate.resolve();
    await settle();
    expect(store()).toEqual({2: 'amarillo'});
    expect(paints(r)).toEqual(['nada', 'amarillo', 'nada']);
    expect(selectedIn(r, 3)).toEqual([]);
    expect(pickerOpen(r)).toBe(false);
    r.unmount();
  });

  it('R2: orden de resolución invertido respecto del toque (la 1.ª llega a 3:2 DESPUÉS que la 2.ª): pinta lo último resuelto, que es lo de la base', async () => {
    const gate = deferred();
    mockHoldOn = new Map([['John:3:1', gate.promise]]);
    const r = await openPicker([1, 2]);
    tapColor(r, 'green'); // 3:1 espera; 3:2 aún no pedido
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 1))); // queda [2]
    await settle(5);
    await reopenPicker(r);
    tapColor(r, 'yellow'); // 3:2 amarillo YA
    await settle();
    expect(store()).toEqual({2: 'amarillo'});
    expect(paintOf(r, 3, 2)).toBe('amarillo');
    gate.resolve(); // 3:1 verde, luego 3:2 verde (encima del amarillo)
    await settle();
    expect(store()).toEqual({1: 'verde', 2: 'verde'});
    expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
    r.unmount();
  });

  it('R3: ✕ con su retenido y un color tocado mientras el ✕ lee: el ✕ va primero, el color después; pintura = base', async () => {
    seed(1, HighlightColor.YELLOW);
    const r = await openPicker([1]);
    expect(paintOf(r, 3, 1)).toBe('amarillo');
    const read = deferred();
    mockSelectGate = {verseId: 'John:3:1', promise: read.promise};
    tapRemove(r);
    await settle();
    tapColor(r, 'green'); // espera detrás del retenido del ✕
    await settle();
    expect(store()).toEqual({1: 'amarillo'});
    read.resolve();
    await settle();
    expect(store()).toEqual({1: 'verde'});
    expect(paints(r)).toEqual(['verde', 'nada', 'nada']);
    r.unmount();
  });

  it('R4: color sobre una fila que un borrado remoto se lleva tras el upsert (stored null): pinta «nada», como la base', async () => {
    seed(2, HighlightColor.YELLOW);
    mockVanishAfterInsert = new Set(['John:3:2']);
    const r = await openPicker([2]);
    expect(paintOf(r, 3, 2)).toBe('amarillo');
    tapColor(r, 'green');
    await settle();
    expect(store()).toEqual({});
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('R5: ✕ sobre una fila que un borrado remoto ya se llevó (pintada aún): pinta «nada»', async () => {
    seed(1, HighlightColor.YELLOW);
    seed(2, HighlightColor.GREEN);
    const r = await openPicker([1, 2]);
    expect(paints(r)).toEqual(['amarillo', 'verde', 'nada']);
    mockRows = mockRows.filter(x => x.verse !== 2); // el remoto se la llevó
    tapRemove(r);
    await settle();
    expect(store()).toEqual({});
    expect(paints(r)).toEqual(['nada', 'nada', 'nada']);
    r.unmount();
  });

  it('R6: Juan 3 → 4 → 3 con una escritura en vuelo; la carga lee antes de la escritura y la escritura pinta después: final = base', async () => {
    const gate = deferred();
    mockHoldOn = new Map([['John:3:2', gate.promise]]);
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    mockParams = {book: 'Juan', chapter: '4'};
    r.rerender(<ChapterReader />);
    await settle();
    mockParams = {book: 'Juan', chapter: '3'};
    r.rerender(<ChapterReader />);
    await settle();
    expect(paints(r)).toEqual(['verde', 'nada', 'nada']);
    // Selección nueva en el Juan 3 de vuelta (misma clave): no se borra.
    fireEvent.press(r.getByLabelText(verseLabel(3, 3)));
    await settle(5);
    gate.resolve();
    await settle();
    expect(store()).toEqual({1: 'verde', 2: 'verde'});
    expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
    expect(selectedIn(r, 3)).toEqual([3]);
    r.unmount();
  });

  it('R7: una selección nueva hecha mientras el ✕ lee (antes de quitar) no la borra el final del ✕', async () => {
    seed(1, HighlightColor.YELLOW);
    const r = await openPicker([1]);
    const read = deferred();
    mockSelectGate = {verseId: 'John:3:1', promise: read.promise};
    tapRemove(r);
    await settle();
    fireEvent.press(r.getByLabelText(verseLabel(3, 3))); // ahora [1, 3]
    await settle(5);
    expect(selectedIn(r, 3)).toEqual([1, 3]);
    read.resolve();
    await settle();
    expect(store()).toEqual({}); // el ✕ quitó 3:1 (lo de su toque)
    expect(paintOf(r, 3, 1)).toBe('nada');
    expect(selectedIn(r, 3)).toEqual([1, 3]);
    r.unmount();
  });

  // Previo a D24 (el efecto de carga no cambió): la carga reemplaza el mapa
  // entero con lo que leyó. Si su respuesta llega a JS después del pintado
  // de una escritura que la base aplicó después de leer, despinta lo
  // guardado. Ventana: lectura y escritura del mismo capítulo en vuelo a la
  // vez (volver al capítulo justo cuando termina). Quitar `.failing` = rojo.
  it.failing(
    'R8: Juan 3 → 4 → 3; la carga (leída antes) responde DESPUÉS del pintado de 3:2: hoy despinta 3:2 aunque la base lo tiene',
    async () => {
      const gate = deferred();
      mockHoldOn = new Map([['John:3:2', gate.promise]]);
      const r = await openPicker([1, 2]);
      tapColor(r, 'green');
      await settle();
      mockParams = {book: 'Juan', chapter: '4'};
      r.rerender(<ChapterReader />);
      await settle();
      const load = deferred();
      mockChapterGate = load.promise;
      mockParams = {book: 'Juan', chapter: '3'};
      r.rerender(<ChapterReader />);
      await settle(); // la carga leyó {1: verde} y espera
      gate.resolve(); // 3:2 verde guardado y pintado
      await settle();
      load.resolve(); // llega la lectura vieja
      await settle();
      expect(store()).toEqual({1: 'verde', 2: 'verde'});
      expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
      r.unmount();
    },
  );
});
