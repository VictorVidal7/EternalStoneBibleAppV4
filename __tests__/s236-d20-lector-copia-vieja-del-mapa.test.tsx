/**
 * D20 (sonda) — basado en s236-lector-pinta-lo-guardado-antes-del-fallo.
 * S236 (VISTOS de la sesión 221) — several verses coloured (or cleared) at
 * once, and one of them rejects: the reader's `handleApplyHighlight` stops at
 * that verse, and its `catch` did not paint. The verses before it ARE saved
 * (the store holds them), but the screen kept the old paint until the
 * chapter was opened again. Now the `catch` paints what was saved before the
 * failure; the verse that failed keeps its paint (nothing of it was saved).
 *
 * Lo REAL: the whole reader screen and the real `HighlightService` (over an
 * in-memory `highlights` table behind `executeSql`). Lo sustituido: the bible
 * SQLite layer, the sync engine (a spy), the reader's other sheets, and the
 * contexts this does not read. Forced: the write of the verses in
 * `mockFailOn` rejects.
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
        return out(mockRows.filter(r => r.verse_id === params[0]));
      }
      if (s.startsWith('SELECT * FROM highlights WHERE book_id = ? AND')) {
        return out(
          mockRows.filter(
            r => r.book_id === params[0] && r.chapter === params[1],
          ),
        );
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

function row(verse: number, color: HighlightColor, chapter = 3): Row {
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
/** The highlight colours the reader paints (the picker is closed). */
function painted(r: ReturnType<typeof render>): string[] {
  const json = JSON.stringify(r.toJSON());
  return Object.keys(NAME)
    .filter(c => json.includes(c))
    .map(c => NAME[c]);
}
/** What the store holds, by verse. */
const store = () =>
  Object.fromEntries(mockRows.map(r => [r.verse, NAME[r.color] ?? r.color]));

/** What the reader paints after being opened again (from the store). */
async function paintedOnReopen(): Promise<string[]> {
  const r = render(<ChapterReader />);
  await settle();
  const out = painted(r);
  r.unmount();
  return out;
}

beforeEach(() => {
  mockRows = [];
  mockFailOn = new Set();
  mockHoldOn = new Map();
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

describe('D20 — el catch de S236 pinta una copia vieja del mapa', () => {
  it('cambio de capítulo mientras un versículo espera y luego falla: Juan 4 sigue pintando lo suyo, no lo de Juan 3', async () => {
    // Juan 4 tiene 4:3 en amarillo; Juan 3 nada.
    mockRows = [row(3, HighlightColor.YELLOW, 4)];
    mockFailOn = new Set(['John:3:2']);
    const gate = deferred();
    mockHoldOn = new Map([['John:3:2', gate.promise]]);
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 guardado verde; 3:2 esperando su escritura

    // «Siguiente»: router.replace, la misma pantalla con otros params.
    mockParams = {book: 'Juan', chapter: '4'};
    r.rerender(<ChapterReader />);
    await settle();
    expect(painted(r)).toEqual(['amarillo']); // Juan 4, de la tienda

    gate.resolve(); // 3:2 rechaza
    await settle();
    // La tienda de Juan 4 no cambió: 4:3 amarillo y nada más.
    expect(mockRows.filter(x => x.chapter === 4).map(x => x.verse)).toEqual([
      3,
    ]);
    // Hoy: el catch pone el mapa de Juan 3 ({1: verde}) sobre Juan 4.
    expect([1, 2, 3].map(n => paintOf(r, 4, n))).toEqual([
      'nada',
      'nada',
      'amarillo',
    ]);
    r.unmount();
  });

  it('un segundo color, en otro versículo, guardado mientras el primero espera y luego falla: su pintura queda', async () => {
    mockFailOn = new Set(['John:3:2']);
    const gate = deferred();
    mockHoldOn = new Map([['John:3:2', gate.promise]]);
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle(); // 3:1 verde guardado; 3:2 esperando

    // Otra selección: solo 3:3, en amarillo (el selector sigue abierto).
    for (const n of [1, 2, 3]) {
      fireEvent.press(r.getByLabelText(verseLabel(3, n)));
      await settle(5);
    }
    if (
      !r.queryByLabelText(
        t.verse.highlightInColor.replace(
          '{{color}}',
          t.verse.highlightColorNames.yellow,
        ),
      )
    ) {
      fireEvent.press(r.getByText(t.verse.highlight));
      await settle(5);
    }
    tapColor(r, 'yellow');
    await settle();
    expect(store()).toEqual({1: 'verde', 3: 'amarillo'});

    gate.resolve(); // 3:2 rechaza
    await settle();
    expect(store()).toEqual({1: 'verde', 3: 'amarillo'});
    // Hoy: el catch repone el mapa de antes del amarillo y 3:3 se despinta.
    expect([1, 2, 3].map(n => paintOf(r, 3, n))).toEqual([
      'verde',
      'nada',
      'amarillo',
    ]);
    r.unmount();
    expect(await paintedOnReopen()).toEqual(['amarillo', 'verde']);
  });

  it('(preexistente, mismo origen) cambio de capítulo y el versículo que esperaba SE guarda: tampoco pinta Juan 3 sobre Juan 4', async () => {
    mockRows = [row(3, HighlightColor.YELLOW, 4)];
    const gate = deferred();
    mockHoldOn = new Map([['John:3:2', gate.promise]]);
    const r = await openPicker([1, 2]);
    tapColor(r, 'green');
    await settle();
    mockParams = {book: 'Juan', chapter: '4'};
    r.rerender(<ChapterReader />);
    await settle();
    expect(painted(r)).toEqual(['amarillo']);
    gate.resolve(); // 3:2 se guarda
    await settle();
    expect([1, 2, 3].map(n => paintOf(r, 4, n))).toEqual([
      'nada',
      'nada',
      'amarillo',
    ]);
    r.unmount();
  });
});
