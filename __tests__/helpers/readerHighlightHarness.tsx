/**
 * El arnés de las suites que montan el lector (`app/(tabs)/verse/[book]/
 * [chapter].tsx`) con `render` de RNTL para probar el resaltado: los dobles
 * que cada suite copiaba (~28 `jest.mock` y ~300 líneas), la tabla falsa de
 * resaltados con TODOS sus ganchos de espera, el montaje y los ayudantes.
 * La forma es la de `homeHarness.tsx` (Inicio).
 *
 * USO. Importarlo PRIMERO (antes de la pantalla y de cualquier módulo de
 * `src/`): sus `jest.mock` se registran cuando este archivo corre, y un
 * módulo cargado antes se queda con el real. Después, importar la pantalla
 * (solo para que cargue con la suite, como antes, y no dentro de la primera
 * prueba). Una suite nueva sobre la tabla falsa:
 *
 *   import {holdWrite, openPicker, paints, settle, store, tapColor} from
 *     './helpers/readerHighlightHarness';
 *   jest.mock('../src/lib/database', () =>
 *     require('./helpers/readerHighlightHarness').readerDb(),
 *   );
 *   jest.mock('../src/lib/sync', () =>
 *     require('./helpers/readerHighlightHarness').syncSpy(),
 *   );
 *   jest.mock('@context/ServicesContext', () =>
 *     require('./helpers/readerHighlightHarness').readerServices('table'),
 *   );
 *   import '../app/(tabs)/verse/[book]/[chapter]';
 *
 *   it('…', async () => {
 *     const gate = holdWrite('John:3:2');
 *     const r = await openPicker([1, 2]);
 *     tapColor(r, 'green');
 *     await settle();
 *     gate.resolve();
 *     await settle();
 *     expect(store()).toEqual({1: 'verde', 2: 'verde'});
 *     expect(paints(r)).toEqual(['verde', 'verde', 'nada']);
 *     r.unmount();
 *   });
 *
 * Dos clases de módulo (como en Inicio):
 *
 * 1. SIEMPRE de relleno (este archivo los simula): lo que ninguna suite del
 *    resaltado prueba: íconos, safe-area, portapapeles, háptica, tema,
 *    versión, idioma, toast, favoritos, planes, progreso, premium, pistas,
 *    preferencias del lector, audio, las otras hojas del lector, y
 *    `expo-router` (un solo `mockRouter`, R9-159; los params en `route`,
 *    que vuelven a Juan 3 antes de cada prueba: un cambio de capítulo es
 *    `goToChapter`, params nuevos sobre la misma pantalla, como
 *    `router.replace`).
 * 2. Lo que CAMBIA de suite a suite: la suite lo elige con una línea
 *    `jest.mock(…, () => require(…).x())`. Si no la escribe, el módulo es el
 *    real.
 *    - `readerDb(extra?)`: la capa SQLite de la Biblia (capítulos de tres
 *      versículos «texto ch:v»); `extra` le agrega o pisa métodos (R9-885
 *      le da su `executeSql` de idas a native).
 *    - `syncSpy()`: `getSyncEngine()` con `queueWrite`/`queueDelete` espías.
 *      Sin esta línea, el motor de sync es el real (R9-885).
 *    - `readerServices('table' | 'database')`: el `HighlightService` REAL,
 *      sobre la tabla falsa de abajo ('table') o sobre `bibleDB` ('database':
 *      la suite trae su propia tabla en `readerDb({executeSql})`).
 *
 * Por qué así: los `jest.mock` de la suite suben al principio del archivo y
 * corren ANTES de importar este; los de acá corren después y ganan. Una
 * suite no puede pisar un doble de la clase 1; por eso la base de datos, el
 * sync y los servicios están en la 2 (R9-885 los quiere distintos).
 *
 * La tabla falsa (`table`, con 'table'): `highlights` en memoria, las
 * sentencias que corren los caminos del lector, y cinco ganchos, todos
 * apagados por defecto y de vuelta a apagados antes de cada prueba:
 * - `failOn`: los `verse_id` cuya escritura (upsert o borrado) rechaza.
 * - `holdOn` (`holdWrite`): el upsert del versículo espera la promesa (y
 *   después sigue: rechaza si está en `failOn`, si no escribe).
 * - `verseReadGate` (`holdVerseRead`, una vez): la próxima lectura de ese
 *   versículo espera (la del ✕ antes de quitar).
 * - `chapterReadGate` (`holdChapterRead`, una vez): la próxima lectura del
 *   capítulo lee las filas AL LLAMARLA y las devuelve cuando la promesa se
 *   resuelve (una lectura mandada antes de una escritura cuya respuesta
 *   llega a JS después).
 * - `vanishAfterInsert`: un borrado remoto se lleva la fila justo después
 *   del upsert (la lectura que sigue no la encuentra).
 * Apagados, la tabla hace exactamente lo que hacían las copias de cada
 * suite: ningún `await` de más.
 */
import React from 'react';
import {act, fireEvent, render} from '@testing-library/react-native';
import type {AchievementService} from '../../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../../src/lib/achievements/instance';
import {translations} from '../../src/i18n/translations';
import {HighlightColor} from '../../src/lib/highlights';
import {logger} from '../../src/lib/utils/logger';

export type Row = {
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

const freshTable = () => ({
  /** The `highlights` table. */
  rows: [] as Row[],
  /** The `verse_id`s whose write (upsert or delete) rejects. */
  failOn: new Set<string>(),
  /** The `verse_id`s whose upsert waits for this promise (then goes on: it
   *  rejects if the verse is in `failOn`, else it writes). */
  holdOn: new Map<string, Promise<void>>(),
  /** One-shot: the next `SELECT … WHERE verse_id = ?` of this verse waits
   *  for the promise (the ✕'s read before it removes). */
  verseReadGate: null as {verseId: string; promise: Promise<void>} | null,
  /** One-shot: the next chapter SELECT reads the rows AT ITS CALL and hands
   *  them back once the promise resolves (a read sent before a write, whose
   *  answer reaches JS after the write's). */
  chapterReadGate: null as Promise<void> | null,
  /** The `verse_id`s whose row a remote delete takes right after the upsert
   *  (the read that follows finds none: `setHighlightColor` → null). */
  vanishAfterInsert: new Set<string>(),
});

// eslint-disable-next-line no-var
var mockTable = freshTable();
// R9-159: un solo router simulado, fijo fuera de la fábrica.
const mockRouter = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
/** The route's params: the screen stays mounted across `router.replace`
 *  (see «S220» in the reader), so a chapter change is new params. */
// eslint-disable-next-line no-var
var mockRoute = {params: {book: 'Juan', chapter: '3'}};

beforeEach(() => {
  Object.assign(mockTable, freshTable());
  mockRoute.params = {book: 'Juan', chapter: '3'};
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

jest.spyOn(logger, 'error').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});

/** The fake `highlights` table and its hooks (with 'table'). Change it in
 *  the test or the suite's `beforeEach`; it is back to empty, every hook off,
 *  before the next test. */
export const table = mockTable;
/** The route's params and the one router (R9-159). */
export const route = mockRoute;
export const router = mockRouter;
export const t = translations.es;

// ---------------------------------------------------------------------------
// 1. Always stand-ins: nothing a highlight suite tests.
// ---------------------------------------------------------------------------

jest.mock('expo-router', () => {
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockRoute.params,
    useFocusEffect: () => undefined,
    Stack: {Screen: () => null},
  };
});

// Every hook below hands back the SAME object, as the real providers do: a
// fresh object per render would loop the reader's effects.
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
  const actual = jest.requireActual('../../src/hooks/useTheme');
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
jest.mock('../../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../../src/i18n/translations').translations.es,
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
  const actual = jest.requireActual(
    '../../src/context/ReaderPreferencesContext',
  );
  const value = {
    preferences: actual.DEFAULT_READER_PREFERENCES,
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../../src/features/audio');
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
  ...jest.requireActual('../../src/components/reading/ReaderPreferencesSheet'),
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

// ---------------------------------------------------------------------------
// 2. What changes from suite to suite: the suite picks it, one line each.
// ---------------------------------------------------------------------------

/** `../src/lib/database`: the bible SQLite layer (chapters of three verses,
 *  «texto ch:v»). `extra` adds or replaces methods. */
export function readerDb(extra: Record<string, unknown> = {}) {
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
    ...extra,
  };
  return {__esModule: true, default: db, bibleDB: db};
}

/** `../src/lib/sync`: an engine whose `queueWrite`/`queueDelete` are spies. */
export function syncSpy() {
  const engine = {queueWrite: jest.fn(), queueDelete: jest.fn()};
  return {getSyncEngine: () => engine};
}

/** The fake table's `executeSql`: the statements the reader's paths run. */
async function tableSql(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ').trim();
  const out = (rows: Row[]) => ({
    rows: {length: rows.length, _array: rows.map(r => ({...r}))},
  });
  if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
    const g = mockTable.verseReadGate;
    if (g && g.verseId === params[0]) {
      mockTable.verseReadGate = null;
      await g.promise;
    }
    return out(mockTable.rows.filter(r => r.verse_id === params[0]));
  }
  if (s.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
    const snapshot = out(
      mockTable.rows.filter(
        r => r.book_id === params[0] && r.chapter === params[1],
      ),
    );
    const g = mockTable.chapterReadGate;
    if (g) {
      mockTable.chapterReadGate = null;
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
    const hold = mockTable.holdOn.get(verseId);
    if (hold) await hold;
    if (mockTable.failOn.has(verseId)) throw new Error('disk I/O error');
    const old = mockTable.rows.find(r => r.verse_id === verseId);
    if (old) {
      old.color = color;
      old.updated_at = updated;
    } else {
      mockTable.rows.push({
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
    if (mockTable.vanishAfterInsert.has(verseId)) {
      mockTable.rows = mockTable.rows.filter(r => r.verse_id !== verseId);
    }
    return out([]);
  }
  if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
    if (mockTable.failOn.has(params[0] as string)) {
      throw new Error('disk I/O error');
    }
    mockTable.rows = mockTable.rows.filter(r => r.verse_id !== params[0]);
    return out([]);
  }
  return out([]);
}

/**
 * `@context/ServicesContext` with the REAL `HighlightService`, over the fake
 * table ('table') or over `bibleDB` ('database': the suite's own table, in
 * `readerDb({executeSql})`).
 */
export function readerServices(over: 'table' | 'database' = 'table') {
  const {HighlightService} = jest.requireActual(
    '../../src/lib/highlights/HighlightService',
  );
  const value = {
    achievementService: null,
    highlightService: new HighlightService(
      over === 'table'
        ? {executeSql: tableSql}
        : require('../../src/lib/database').default,
    ),
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
}

// ---------------------------------------------------------------------------
// 3. Helpers.
// ---------------------------------------------------------------------------

export type Screen = ReturnType<typeof render>;
type Settle = (turns?: number) => Promise<void>;

/** The reader's screen (the suite imports it once, after this file). */
const reader = (): React.ComponentType =>
  require('../../app/(tabs)/verse/[book]/[chapter]').default;

/** Lets pending microtasks run (`turns` rounds), inside `act`. */
export async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => {
    resolve = r;
  });
  return {promise, resolve};
}

/** The write (upsert) of `verseId` waits until `.resolve()`. */
export function holdWrite(verseId: string) {
  const gate = deferred();
  mockTable.holdOn.set(verseId, gate.promise);
  return gate;
}
/** The next read of `verseId` waits until `.resolve()` (once). */
export function holdVerseRead(verseId: string) {
  const gate = deferred();
  mockTable.verseReadGate = {verseId, promise: gate.promise};
  return gate;
}
/** The next chapter read reads now and answers at `.resolve()` (once). */
export function holdChapterRead() {
  const gate = deferred();
  mockTable.chapterReadGate = gate.promise;
  return gate;
}

export const COLOR_NAMES: Record<string, string> = {
  [HighlightColor.YELLOW]: 'amarillo',
  [HighlightColor.GREEN]: 'verde',
};

/** What the fake table holds, by verse. */
export const store = () =>
  Object.fromEntries(
    mockTable.rows.map(r => [r.verse, COLOR_NAMES[r.color] ?? r.color]),
  );

/** A row of the fake table (as S236 and D20 seeded it). */
export function row(verse: number, color: HighlightColor, chapter = 3): Row {
  return {
    id: `highlight_John:${chapter}:${verse}_1`,
    verse_id: `John:${chapter}:${verse}`,
    book_id: 'John',
    chapter,
    verse,
    color,
    category: null,
    note: null,
    created_at: 1000,
    updated_at: 2000,
  };
}
/** Pushes a row of Juan 3 into the fake table (as the reviewer of D24 did);
 *  `note` gives it one (D25: the ✕ asks before it removes a note). */
export const seed = (
  verse: number,
  color: string,
  note: string | null = null,
) =>
  mockTable.rows.push({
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

export const verseLabel = (ch: number, n: number) =>
  t.verse.verseA11yLabel
    .replace('{{n}}', String(n))
    .replace('{{text}}', `texto ${ch}:${n}`);

/** Mounts the reader where `route` points (Juan 3 by default). */
export function renderReader(): Screen {
  return render(React.createElement(reader()));
}

/** «Siguiente» / «Anterior»: `router.replace`, the same screen with other
 *  params. The suite settles after it. */
export function goToChapter(r: Screen, chapter: number, book = 'Juan') {
  mockRoute.params = {book, chapter: String(chapter)};
  r.rerender(React.createElement(reader()));
}

/** Mounts the reader on Juan 3, selects the verses IN ORDER, opens the
 *  picker. `wait`: the suite's own settle (R9-885: macrotasks). */
export async function openPicker(selected: number[], wait: Settle = settle) {
  const r = renderReader();
  await wait();
  for (const n of selected) {
    fireEvent.press(r.getByLabelText(verseLabel(3, n)));
    await wait(5);
  }
  fireEvent.press(r.getByText(t.verse.highlight));
  await wait(5);
  return r;
}

export const pickerOpen = (r: Screen) =>
  !!r.queryByLabelText(
    t.verse.highlightInColor.replace(
      '{{color}}',
      t.verse.highlightColorNames.yellow,
    ),
  );
/** Opens the picker again if the last apply closed it. */
export async function reopenPicker(r: Screen) {
  if (!pickerOpen(r)) {
    fireEvent.press(r.getByText(t.verse.highlight));
    await settle(5);
  }
}

export const tapColor = (r: Screen, name: 'green' | 'yellow') =>
  fireEvent.press(
    r.getByLabelText(
      t.verse.highlightInColor.replace(
        '{{color}}',
        t.verse.highlightColorNames[name],
      ),
    ),
  );
/** The picker's ✕. */
export const tapRemove = (r: Screen) =>
  fireEvent.press(r.getByLabelText(t.verse.removeHighlight));

/** The highlight colour painted on verse `n` of chapter `ch`, looked for in
 *  the styles of that verse's subtree (a colour anywhere on screen let a
 *  catch that swapped 3:1 and 3:2 pass, D20). */
export function paintOf(r: Screen, ch: number, n: number) {
  const node = r.getByLabelText(verseLabel(ch, n));
  const seen = new Set<string>();
  const all = [node, ...node.findAll(() => true)];
  for (const x of all) {
    const json = JSON.stringify(x.props.style ?? null);
    for (const c of Object.keys(COLOR_NAMES)) {
      if (json.includes(c)) seen.add(COLOR_NAMES[c]);
    }
  }
  return [...seen].sort().join('+') || 'nada';
}
/** The paint of verses 1, 2 and 3 of chapter `ch`, in that order. */
export const paints = (r: Screen, ch = 3) =>
  [1, 2, 3].map(n => paintOf(r, ch, n));
/** The highlight colours anywhere on screen (not by verse), in the order of
 *  `names`. */
export function colorsOnScreen(r: Screen, names = COLOR_NAMES): string[] {
  const json = JSON.stringify(r.toJSON());
  return Object.keys(names)
    .filter(c => json.includes(c))
    .map(c => names[c]);
}
/** Mounts the reader again (it loads from the store) and reads it. */
export async function readOnReopen<T>(read: (r: Screen) => T): Promise<T> {
  const r = renderReader();
  await settle();
  const out = read(r);
  r.unmount();
  return out;
}

/** The verses of chapter `ch` marked selected (for TalkBack). */
export const selectedIn = (r: Screen, ch: number) =>
  [1, 2, 3].filter(
    n => r.getByLabelText(verseLabel(ch, n)).props.accessibilityState?.selected,
  );
