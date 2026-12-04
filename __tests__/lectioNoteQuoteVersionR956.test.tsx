/**
 * R9-56 — a lectio prayer that creates the verse's note writes the version
 * the verse was read in: the Notes tab names the book in that language.
 *
 * Lo REAL: the lectio screen and `bibleDB` (the real `BibleDatabase` and its
 * schema, over a real SQLite: `node:sqlite`); the assertions read the `notes`
 * ROW. Lo sustituido: the sync engine (a spy) and the contexts this path does
 * not read (the same doubles as `lectioPrayerSaveErrorR9627.test.tsx`).
 *
 * Para la gloria de Dios Todopoderoso ✨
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
import {quoteSignature} from '../src/lib/sync/adapters/notes';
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

describe('R9-56 — the note a lectio prayer creates says its version', () => {
  it('reading RVR1960: the quote and `version` RVR1960', async () => {
    const screen = await prayAndFinish();

    expect(notes()).toEqual([
      expect.objectContaining({
        id: 'vnote:John:3:16',
        verse_text: RVR_316,
        version: 'RVR1960',
        verse_end: null,
      }),
    ]);
    expect(notes()[0].note).toContain(PRAYER);
    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    // What it queues (the real `buildNoteRemotePayload`) carries the version
    // and the signature of the quote; one verse, so the range is null.
    expect(mockQueueWrite.mock.calls[0]).toEqual([
      'notes',
      'vnote:John:3:16',
      expect.objectContaining({
        text: RVR_316,
        version: 'RVR1960',
        verseEnd: null,
        quoteSig: quoteSignature(RVR_316),
      }),
    ]);
    screen.unmount();
  });

  it('reading KJV: the quote and `version` KJV', async () => {
    mockVersion = {id: 'KJV', language: 'en', abbreviation: 'KJV'};
    const screen = await prayAndFinish();

    expect(notes()).toEqual([
      expect.objectContaining({verse_text: KJV_316, version: 'KJV'}),
    ]);
    screen.unmount();
  });

  it('a prayer added to a note written in another version keeps that note’s quote and version', async () => {
    await bibleDB.addNote({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: KJV_316,
      note: 'Written in English.',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      version: 'KJV',
    });
    const screen = await prayAndFinish();

    expect(notes()).toEqual([
      expect.objectContaining({verse_text: KJV_316, version: 'KJV'}),
    ]);
    expect(notes()[0].note).toContain('Written in English.');
    expect(notes()[0].note).toContain(PRAYER);
    screen.unmount();
  });
});

/**
 * R9-205 — the screen asks the sync engine for its intention BEFORE it writes
 * the note (see `SyncEngine.intend`), with the id the row has or will have:
 * `addNote` keys the row on the verse (R9-51), so the id of a new note is
 * known before the write. Real screen, real SQLite; the engine is this
 * suite's spy.
 */
describe('R9-205 — the intention before the write of the prayer’s note', () => {
  /** What the table held when the intention was asked. */
  const asked: Array<{args: unknown[]; rows: string[]}> = [];
  beforeEach(() => {
    asked.length = 0;
    mockIntend.mockImplementation(async (...args: unknown[]) => {
      asked.push({args, rows: notes().map(n => `${n.id}|${n.note}`)});
      return undefined;
    });
  });
  afterAll(() => {
    mockIntend.mockImplementation(async () => undefined);
  });

  it('a new note: asked with the id `addNote` then gives the row, with no row yet', async () => {
    const screen = await prayAndFinish();

    const [row] = notes();
    expect(asked).toEqual([{args: ['notes', row.id], rows: []}]);
    expect(mockQueueWrite.mock.calls[0].slice(0, 2)).toEqual(['notes', row.id]);
    screen.unmount();
  });

  it('a prayer added to a note: asked with its id, while the row still has the old text', async () => {
    await bibleDB.addNote({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: KJV_316,
      note: 'Written in English.',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      version: 'KJV',
    });
    const screen = await prayAndFinish();

    const [row] = notes();
    expect(row.note).toContain(PRAYER);
    expect(asked).toEqual([
      {args: ['notes', row.id], rows: [`${row.id}|Written in English.`]},
    ]);
    screen.unmount();
  });
});
