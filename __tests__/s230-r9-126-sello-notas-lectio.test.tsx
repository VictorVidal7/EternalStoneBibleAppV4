/**
 * R9-126 (S230, carril S) — la lectio, al sumar la oración a una nota que ya
 * está, encola el reloj que la fila recibió.
 *
 * «Terminar» sellaba dos veces: `bibleDB.updateNote` ponía un «ahora» en la
 * fila y la pantalla otro `new Date()` en el payload. Sobre una nota que
 * otro aparato escribió con el reloj 10 minutos adelante, los dos salían
 * MENORES que el de la copia que reemplazan. Ahora `updateNote` escribe el
 * reloj que sigue al de la fila y lo devuelve, y la lectio encola ese.
 *
 * Lo REAL: la pantalla de la lectio y `bibleDB` (la `BibleDatabase` real y
 * su esquema, sobre `node:sqlite`); el payload lo arma
 * `buildNoteRemotePayload`. Lo sustituido: el motor de sync (un espía) y los
 * dobles de `lectioNoteQuoteVersionR956.test.tsx`, de donde sale este arnés.
 */
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';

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
jest.mock('expo-router', () => {
  const params = {book: 'Juan', chapter: '3', verse: '16'};
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => params,
    useFocusEffect: (cb: () => void) => cb(),
    Stack: {Screen: () => null},
  };
});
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
// eslint-disable-next-line no-var
var mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: mockVersion}),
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
jest.mock('@/features/study/devotionLogStore', () => ({
  recordTodayDevotion: jest.fn(async () => undefined),
}));
const mockQueueWrite = jest.fn();
// R9-205 — the screen awaits it before each write of the note.
const mockIntend = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@lib/sync', () => ({
  getSyncEngine: () => ({
    queueWrite: mockQueueWrite,
    intend: (...args: unknown[]) => mockIntend(...args),
  }),
}));
jest.mock('@lib/utils/logger', () => ({
  logger: {error: jest.fn(), info: jest.fn(), warn: jest.fn()},
}));
jest.mock('@lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});

import bibleDB from '@lib/database';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';
import LectioScreen from '../app/features/lectio';
import {translations} from '../src/i18n/translations';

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

const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const KJV_316 =
  'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.';

const tl = translations.es.lectio;
const PRAYER = 'Señor, gracias porque tu amor me alcanzó primero.';

let sqlite: NodeSqlite;
const notes = () =>
  sqlite.raw.prepare('SELECT * FROM notes').all() as Array<{
    id: string;
    verse_text: string;
    note: string;
    version: string | null;
    verse_end: number | null;
  }>;

async function prayAndFinish() {
  const screen = render(<LectioScreen />);
  const {findByLabelText, getByLabelText} = screen;
  fireEvent.press(await findByLabelText(tl.next)); // lectio → meditatio
  fireEvent.press(getByLabelText(tl.next)); // → oratio
  fireEvent.changeText(getByLabelText(tl.prayerPlaceholder), PRAYER);
  fireEvent.press(getByLabelText(tl.next)); // → contemplatio
  fireEvent.press(getByLabelText(tl.finish));
  await waitFor(() => expect(getByLabelText(tl.done)).toBeTruthy());
  return screen;
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockVersion = {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'};
  sqlite = new NodeSqlite();
  const internals = bibleDB as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = sqlite;
  await internals.createSchema();
  internals.initialized = true;
  await bibleDB.insertVerses([
    {
      bookNumber: 43,
      book: 'Juan',
      chapter: 3,
      verse: 16,
      text: RVR_316,
      version: 'RVR1960',
    },
    {
      bookNumber: 43,
      book: 'John',
      chapter: 3,
      verse: 16,
      text: KJV_316,
      version: 'KJV',
    },
  ]);
});

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const ADELANTADO = AHORA + 10 * 60 * 1000;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();
const ID = 'vnote:John:3:16';

/** La copia del otro aparato, como la escribe el adaptador de sync. */
async function llegaLaCopia(reloj: number): Promise<void> {
  await bibleDB.applyRemoteNote(
    {
      id: ID,
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RVR_316,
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

describe('R9-126 (S230) — la oración de la lectio, sumada a una nota que ya está', () => {
  let reloj: jest.SpyInstance;
  beforeEach(() => {
    reloj = jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
  });
  afterEach(() => reloj.mockRestore());

  it('sobre una copia con el reloj +10 min: la fila y lo encolado llevan el reloj de la copia + 1', async () => {
    await llegaLaCopia(ADELANTADO);

    (await prayAndFinish()).unmount();

    expect(notes()[0].note).toContain('la nota del otro aparato');
    expect(notes()[0].note).toContain(PRAYER);
    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 1));
    expect(relojesEncolados()).toEqual([ADELANTADO + 1]);
  });

  it('una segunda lectio del mismo verso: +2 en la fila y en lo encolado', async () => {
    await llegaLaCopia(ADELANTADO);
    (await prayAndFinish()).unmount();

    (await prayAndFinish()).unmount();

    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 2));
    expect(relojesEncolados()).toEqual([ADELANTADO + 1, ADELANTADO + 2]);
  });

  it('control — sobre una copia con el reloj viejo: «ahora» en la fila y en lo encolado', async () => {
    await llegaLaCopia(VIEJO);

    (await prayAndFinish()).unmount();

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

describe('R9-936 (S233) — la oración de la lectio crea una nota NUEVA (`vnote:`) sobre una lapida que el motor conoce', () => {
  let reloj: jest.SpyInstance;
  beforeEach(() => {
    reloj = jest.spyOn(Date, 'now').mockImplementation(() => AHORA);
  });
  afterEach(() => {
    reloj.mockRestore();
    setSyncEngine(null);
  });

  it('la lapida lleva el reloj +10 min + 1: la fila y lo encolado van un paso por delante de ella', async () => {
    motorQueConoce(ADELANTADO + 1);

    (await prayAndFinish()).unmount();

    expect(notes()[0].note).toContain(PRAYER);
    expect(relojDeLaFila()).toBe(iso(ADELANTADO + 2));
    expect(relojesEncolados()).toEqual([ADELANTADO + 2]);
  });

  it('control — sin motor: «ahora», como antes', async () => {
    (await prayAndFinish()).unmount();

    expect(relojDeLaFila()).toBe(iso(AHORA));
    expect(relojesEncolados()).toEqual([AHORA]);
  });
});
