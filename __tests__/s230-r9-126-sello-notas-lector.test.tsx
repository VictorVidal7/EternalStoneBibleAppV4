/**
 * R9-126 (S230, carril S) — el lector, al editar una nota, encola el reloj
 * que la fila recibió.
 *
 * «Guardar» sellaba dos veces: `bibleDB.updateNote` ponía un «ahora» en la
 * fila y el lector otro `new Date()` en el payload. Sobre una nota que otro
 * aparato escribió con el reloj 10 minutos adelante, los dos salían MENORES
 * que el de la copia que reemplazan. Ahora `updateNote` escribe el reloj
 * que sigue al de la fila y lo devuelve, y el lector encola ese.
 *
 * Lo REAL: el lector entero, `NoteEditorModal` y `bibleDB` (la
 * `BibleDatabase` real y su esquema, sobre `node:sqlite`); el payload lo
 * arma `buildNoteRemotePayload`. Lo sustituido: el motor de sync (un espía)
 * y los dobles de `readerNoteQuoteVersionR956.test.tsx`, de donde sale este
 * arnés.
 */ import {act, fireEvent, render} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';

// eslint-disable-next-line no-var
var mockQueueWrite: jest.Mock;
// eslint-disable-next-line no-var
var mockVersion = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};

jest.mock('../src/lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});
jest.mock('../src/lib/sync', () => {
  mockQueueWrite = jest.fn();
  const engine = {
    queueWrite: (...a: unknown[]) => mockQueueWrite(...a),
    queueDelete: jest.fn(),
    intend: jest.fn(async () => undefined),
  };
  return {getSyncEngine: () => engine};
});

jest.mock('expo-router', () => {
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  const params = {book: 'Juan', chapter: '3'};
  return {
    useRouter: () => router,
    useLocalSearchParams: () => params,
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
  haptics: {tap: jest.fn(), success: jest.fn(), selection: jest.fn()},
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
    get selectedVersion() {
      return mockVersion;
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
  const value = {
    achievementService: null,
    highlightService: null,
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
import bibleDB from '../src/lib/database';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';
import {translations} from '../src/i18n/translations';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;

/** expo-sqlite's async surface over a synchronous node:sqlite database. */
class NodeSqlite {
  readonly raw = new DatabaseSync(':memory:');
  async getAllAsync<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...(params as never[])) as T[];
  }
  async getFirstAsync<T>(sql: string, params: unknown[] = []) {
    return (this.raw.prepare(sql).get(...(params as never[])) ?? null) as T;
  }
  async runAsync(sql: string, params: unknown[] = []) {
    const r = this.raw.prepare(sql).run(...(params as never[]));
    return {
      changes: Number(r.changes),
      lastInsertRowId: Number(r.lastInsertRowid),
    };
  }
  async execAsync(sql: string) {
    this.raw.exec(sql);
  }
  async withTransactionAsync(fn: () => Promise<void>) {
    this.raw.exec('BEGIN');
    try {
      await fn();
      this.raw.exec('COMMIT');
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }
}

// Real text: John 3:1-3.
const RVR = [
  'Había un hombre de los fariseos que se llamaba Nicodemo, un principal entre los judíos.',
  'Este vino a Jesús de noche, y le dijo: Rabí, sabemos que has venido de Dios como maestro; porque nadie puede hacer estas señales que tú haces, si no está Dios con él.',
  'Respondió Jesús y le dijo: De cierto, de cierto te digo, que el que no naciere de nuevo, no puede ver el reino de Dios.',
];
const KJV = [
  'There was a man of the Pharisees, named Nicodemus, a ruler of the Jews:',
  'The same came to Jesus by night, and said unto him, Rabbi, we know that thou art a teacher come from God: for no man can do these miracles that thou doest, except God be with him.',
  'Jesus answered and said unto him, Verily, verily, I say unto thee, Except a man be born again, he cannot see the kingdom of God.',
];

let sqlite: NodeSqlite;

interface RawNote {
  id: string;
  book_name: string;
  verse: number;
  verse_text: string;
  note: string;
  version: string | null;
  verse_end: number | null;
}
const notes = () =>
  sqlite.raw
    .prepare('SELECT * FROM notes ORDER BY id')
    .all() as unknown as RawNote[];

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(async () => {
  mockQueueWrite.mockClear();
  mockVersion = {
    id: 'RVR1960',
    language: 'es',
    name: 'RVR1960',
    abbreviation: 'RVR1960',
  };
  sqlite = new NodeSqlite();
  const internals = bibleDB as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = sqlite;
  await internals.createSchema();
  internals.initialized = true;
  await bibleDB.insertVerses(
    [['RVR1960', 'Juan', RVR] as const, ['KJV', 'John', KJV] as const].flatMap(
      ([version, book, texts]) =>
        texts.map((text, i) => ({
          bookNumber: 43,
          book,
          chapter: 3,
          verse: i + 1,
          text,
          version,
        })),
    ),
  );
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
const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const ADELANTADO = AHORA + 10 * 60 * 1000;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const ID = 'vnote:John:3:1';

/** La copia del otro aparato, como la escribe el adaptador de sync. */
async function llegaLaCopia(reloj: number): Promise<void> {
  await bibleDB.applyRemoteNote(
    {
      id: ID,
      book: 'John',
      chapter: 3,
      verse: 1,
      text: `1. ${RVR[0]}`,
      note: 'la nota del otro aparato',
      createdAt: iso(VIEJO),
      updatedAt: iso(reloj),
      version: 'RVR1960',
    },
    true,
  );
}

const relojDeLaFila = () =>
  (
    sqlite.raw.prepare('SELECT updated_at FROM notes WHERE id = ?').get(ID) as {
      updated_at: string;
    }
  ).updated_at;

/** Los relojes de lo encolado para la nota, en orden. */
const relojesEncolados = () =>
  mockQueueWrite.mock.calls
    .filter(([collection, id]) => collection === 'notes' && id === ID)
    .map(([, , payload]) => (payload as {updatedAt: unknown}).updatedAt);

/** Abre el lector en Juan 3, la hoja de la nota del verso 1, la edita y guarda. */
async function editarEnElLector(desde: string, hasta: string): Promise<void> {
  const r = render(<ChapterReader />);
  await settle();
  fireEvent.press(
    r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
  );
  await settle(5);
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
  fireEvent.changeText(r.getByDisplayValue(desde), hasta);
  await settle(5);
  fireEvent.press(r.getByText(t.notes.saveNote));
  await settle();
  r.unmount();
}

describe('R9-126 (S230) — «Guardar» en la hoja de la nota del lector', () => {
  let reloj: jest.SpyInstance;
  beforeEach(() => {
    reloj = jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
  });
  afterEach(() => reloj.mockRestore());

  it('sobre una copia con el reloj +10 min: la fila y lo encolado llevan el reloj de la copia + 1', async () => {
    await llegaLaCopia(ADELANTADO);

    await editarEnElLector('la nota del otro aparato', 'mi nota');

    expect(notes()).toEqual([expect.objectContaining({note: 'mi nota'})]);
    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 1));
    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
  });

  it('la segunda edición, con el lector abierto de nuevo: +2 en la fila y en lo encolado', async () => {
    await llegaLaCopia(ADELANTADO);
    await editarEnElLector('la nota del otro aparato', 'uno');

    await editarEnElLector('uno', 'dos');

    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 2));
    expect(relojesEncolados()).toEqual([ADELANTADO + 1, ADELANTADO + 2]);
  });

  it('control — sobre una copia con el reloj viejo: «ahora» en la fila y en lo encolado', async () => {
    await llegaLaCopia(VIEJO);

    await editarEnElLector('la nota del otro aparato', 'mi nota');

    expect(relojDeLaFila()).toBe(iso(AHORA));
    expect(relojesEncolados()).toEqual([AHORA]);
  });
});

/** R9-936 (S233) — un motor que conoce del doc `ID` el reloj `reloj` (la
 *  lapida de la nota que la persona borro, con el reloj adelantado). */
function motorQueConoce(reloj: number): void {
  setSyncEngine({
    newestKnownClock: (collection: string, id: string) =>
      collection === 'notes' && id === ID ? reloj : 0,
  } as unknown as SyncEngine);
}

/** Abre el lector en Juan 3, la hoja de la nota del verso 1 (SIN nota),
 *  escribe y guarda. */
async function escribirEnElLector(texto: string): Promise<void> {
  const r = render(<ChapterReader />);
  await settle();
  fireEvent.press(
    r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
  );
  await settle(5);
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
  fireEvent.changeText(r.getByPlaceholderText(t.notes.placeholder), texto);
  await settle(5);
  fireEvent.press(r.getByText(t.notes.saveNote));
  await settle();
  r.unmount();
}

describe('R9-936 (S233) — una nota NUEVA (`vnote:`) en el lector, sobre una lapida que el motor conoce', () => {
  let reloj: jest.SpyInstance;
  beforeEach(() => {
    reloj = jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
  });
  afterEach(() => {
    reloj.mockRestore();
    setSyncEngine(null);
  });

  it('la lapida lleva el reloj +10 min + 1: la fila y lo encolado van un paso por delante de ella; `createdAt` queda en «ahora»', async () => {
    motorQueConoce(ADELANTADO + 1);

    await escribirEnElLector('otra vez');

    expect(notes()).toEqual([expect.objectContaining({note: 'otra vez'})]);
    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 2));
    expect(relojesEncolados()).toEqual([ADELANTADO + 2]);
    const creada = sqlite.raw
      .prepare('SELECT created_at FROM notes WHERE id = ?')
      .get(ID) as {created_at: string};
    expect(creada.created_at).toBe(iso(AHORA));
  });

  it('control — sin motor: «ahora», como antes', async () => {
    await escribirEnElLector('otra vez');

    expect(relojDeLaFila()).toBe(iso(AHORA));
    expect(relojesEncolados()).toEqual([AHORA]);
  });
});
