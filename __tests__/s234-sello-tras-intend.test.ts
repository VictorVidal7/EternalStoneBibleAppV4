/**
 * S234 — the stamp of a NEW note (`vnote:`, the verse's id) is taken AFTER
 * the `await intend(...)`, in the write's turn, as the services do
 * (`updateNote`, `updateFavorite`, `updateInTurn`, `setHighlightColor`).
 *
 * VISTO of the sync reviewer of S233 (by reading): in the reader's
 * `saveNote` (`[chapter].tsx`) and the lectio's `handleFinish`
 * (`lectio.tsx`) the stamp (`nextUserStamp`) was taken BEFORE the
 * `await getSyncEngine()?.intend(...)`: a tombstone ahead delivered during
 * that wait (`tombstonesAhead`) was not in the stamp, and the note went up
 * with the clock of now, under it. The same VISTO named `addCard`: it has
 * no `intend` and no `await` (the stamp and `queueWrite` are one
 * synchronous turn), so this window does not exist there (see the report,
 * `DOCS/REVIEW_2026-09/_scratch/S234-informes/sello-tras-intend.md`).
 *
 * Each row: the engine knows nothing of the doc when the user taps «Save»;
 * the tombstone of the other device (clock +10 min + 1) arrives while
 * `intend` waits. What the engine knows of the doc goes through
 * `setSyncEngine` (the one `nextUserStamp` asks); `intend` and `queueWrite`
 * through the mocked `@lib/sync`, as in
 * `s230-r9-126-sello-notas-lector.test.tsx` and
 * `s230-r9-126-sello-notas-lectio.test.tsx`, whose harnesses these are
 * (merged: the mocks below serve both screens).
 *
 * The consequence of a stamp under the tombstone, with the LWW rule
 * emulated on the real engine: `s234-sello-tras-intend-lww.test.ts`.
 *
 * REAL: the two screens, `NoteEditorModal`, `bibleDB` (the real
 * `BibleDatabase` and its schema, over `node:sqlite`),
 * `buildNoteRemotePayload`, `nextUserStamp`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';
import {createElement} from 'react';

// ---- the engine as both screens see it ----
// eslint-disable-next-line no-var
var mockQueueWrite: jest.Mock;
// eslint-disable-next-line no-var
var mockIntend: jest.Mock;
jest.mock('../src/lib/sync', () => {
  mockQueueWrite = jest.fn();
  mockIntend = jest.fn(async (..._args: unknown[]) => undefined);
  const engine = {
    queueWrite: (...a: unknown[]) => mockQueueWrite(...a),
    queueDelete: jest.fn(),
    intend: (...a: unknown[]) => mockIntend(...a),
  };
  return {getSyncEngine: () => engine};
});

// eslint-disable-next-line no-var
var mockParams: Record<string, string> = {book: 'Juan', chapter: '3'};
// eslint-disable-next-line no-var
var mockFocusRuns = false;
const mockRouter = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => {
    if (mockFocusRuns) cb();
  },
  Stack: {Screen: () => null},
}));

// Same Pressable swap as `s230-r9-126-sello-notas-lectio.test.tsx`.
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

// Every hook below hands back the SAME object, as the real providers do: a
// fresh object per render would loop the reader's effects.
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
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
    gradient: {colors: ['#000', '#000'], headerColors: ['#000', '#000']},
    highContrast: false,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
// eslint-disable-next-line no-var
var mockVersion = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};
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
    warning: jest.fn(),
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
jest.mock('@context/MemoryDeckContext', () => {
  const value = {addCard: jest.fn(), hasCard: () => false};
  return {useMemoryDeck: () => value};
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
jest.mock('@/features/study/devotionLogStore', () => ({
  recordTodayDevotion: jest.fn(async () => undefined),
}));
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
jest.mock('../src/lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import bibleDB from '../src/lib/database';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';
import {translations} from '../src/i18n/translations';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';
import LectioScreen from '../app/features/lectio';

const t = translations.es;
const tl = t.lectio;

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

// Real text: John 3:1 and 3:16.
const RVR_31 =
  'Había un hombre de los fariseos que se llamaba Nicodemo, un principal entre los judíos.';
const KJV_31 =
  'There was a man of the Pharisees, named Nicodemus, a ruler of the Jews:';
const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const KJV_316 =
  'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.';
const PRAYER = 'Señor, gracias porque tu amor me alcanzó primero.';

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const ADELANTADO = AHORA + 10 * 60 * 1000;
const LAPIDA = ADELANTADO + 1;
const iso = (ms: number) => new Date(ms).toISOString();
const ID_LECTOR = 'vnote:John:3:1';
const ID_LECTIO = 'vnote:John:3:16';

let sqlite: NodeSqlite;

beforeEach(async () => {
  mockQueueWrite.mockClear();
  mockIntend.mockReset();
  mockIntend.mockImplementation(async () => undefined);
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
    (
      [
        ['RVR1960', 'Juan', 1, RVR_31],
        ['KJV', 'John', 1, KJV_31],
        ['RVR1960', 'Juan', 16, RVR_316],
        ['KJV', 'John', 16, KJV_316],
      ] as const
    ).map(([version, book, verse, text]) => ({
      bookNumber: 43,
      book,
      chapter: 3,
      verse,
      text,
      version,
    })),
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

/** What the engine knows of each doc (`newestKnownClock`), per id. */
let conocido = new Map<string, number>();

/** The engine `nextUserStamp` asks: it knows what `conocido` holds. */
function motor(): void {
  conocido = new Map();
  setSyncEngine({
    newestKnownClock: (collection: string, id: string) =>
      collection === 'notes' ? (conocido.get(id) ?? 0) : 0,
  } as unknown as SyncEngine);
}

/** The other device's tombstone of `id` (clock `LAPIDA`) is delivered while
 *  `intend` of that doc waits: the engine knows it from then on. */
function laLapidaLlegaDuranteElIntend(id: string): void {
  mockIntend.mockImplementation(async (collection: unknown, doc: unknown) => {
    if (collection !== 'notes' || doc !== id) return;
    await Promise.resolve();
    conocido.set(id, LAPIDA);
    await Promise.resolve();
  });
}

const relojDeLaFila = (id: string) =>
  (
    sqlite.raw.prepare('SELECT updated_at FROM notes WHERE id = ?').get(id) as {
      updated_at: string;
    }
  ).updated_at;

/** The clocks queued for the note, in order. */
const relojesEncolados = (id: string) =>
  mockQueueWrite.mock.calls
    .filter(([collection, doc]) => collection === 'notes' && doc === id)
    .map(([, , payload]) => (payload as {updatedAt: unknown}).updatedAt);

const notas = () =>
  sqlite.raw.prepare('SELECT id, note FROM notes').all() as Array<{
    id: string;
    note: string;
  }>;

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Opens the reader on John 3, the note sheet of verse 1 (NO note there),
 *  types and saves. */
async function escribirEnElLector(texto: string): Promise<void> {
  mockParams = {book: 'Juan', chapter: '3'};
  mockFocusRuns = false;
  const r = render(createElement(ChapterReader));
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

/** The lectio of John 3:16 (no note there): prays and finishes. */
async function orarYTerminar(): Promise<void> {
  mockParams = {book: 'Juan', chapter: '3', verse: '16'};
  mockFocusRuns = true;
  const screen = render(createElement(LectioScreen));
  const {findByLabelText, getByLabelText} = screen;
  fireEvent.press(await findByLabelText(tl.next)); // lectio → meditatio
  fireEvent.press(getByLabelText(tl.next)); // → oratio
  fireEvent.changeText(getByLabelText(tl.prayerPlaceholder), PRAYER);
  fireEvent.press(getByLabelText(tl.next)); // → contemplatio
  fireEvent.press(getByLabelText(tl.finish));
  await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
  screen.unmount();
}

describe('S234 — el sello de una nota NUEVA se toma tras el `await intend`', () => {
  let reloj: jest.SpyInstance;
  beforeEach(() => {
    reloj = jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
    motor();
  });
  afterEach(() => {
    reloj.mockRestore();
    setSyncEngine(null);
  });

  it('lector (`saveNote`): la lapida adelantada llega durante el `intend`; la fila y lo encolado van un paso por delante de ella', async () => {
    laLapidaLlegaDuranteElIntend(ID_LECTOR);

    await escribirEnElLector('otra vez');

    expect(mockIntend).toHaveBeenCalledWith('notes', ID_LECTOR);
    expect(notas()).toEqual([{id: ID_LECTOR, note: 'otra vez'}]);
    expect(relojDeLaFila(ID_LECTOR)).toBe(iso(LAPIDA + 1));
    expect(relojesEncolados(ID_LECTOR)).toEqual([LAPIDA + 1]);
  });

  it('lector, control — sin lapida: «ahora»', async () => {
    await escribirEnElLector('otra vez');

    expect(relojDeLaFila(ID_LECTOR)).toBe(iso(AHORA));
    expect(relojesEncolados(ID_LECTOR)).toEqual([AHORA]);
  });

  it('lectio (`handleFinish`): la lapida adelantada llega durante el `intend`; la fila y lo encolado van un paso por delante de ella', async () => {
    laLapidaLlegaDuranteElIntend(ID_LECTIO);

    await orarYTerminar();

    expect(mockIntend).toHaveBeenCalledWith('notes', ID_LECTIO);
    expect(notas()).toEqual([
      {id: ID_LECTIO, note: expect.stringContaining(PRAYER)},
    ]);
    expect(relojDeLaFila(ID_LECTIO)).toBe(iso(LAPIDA + 1));
    expect(relojesEncolados(ID_LECTIO)).toEqual([LAPIDA + 1]);
  });

  it('lectio, control — sin lapida: «ahora»', async () => {
    await orarYTerminar();

    expect(relojDeLaFila(ID_LECTIO)).toBe(iso(AHORA));
    expect(relojesEncolados(ID_LECTIO)).toEqual([AHORA]);
  });
});
