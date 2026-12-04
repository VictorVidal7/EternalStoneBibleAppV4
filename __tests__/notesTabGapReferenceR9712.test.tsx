/**
 * R9-712 — the Notes tab names every verse of a note's quote, with a gap too.
 *
 * A note on a selection with a gap (John 3:16 and 18) showed «Juan 3:16» in
 * the Notes tab, over the quote of both verses, and its share image said the
 * same. R9-56 stores where a quote ends only for a run with no gap
 * (`verse_end` null here, on purpose); the «18» lives in the quote, where the
 * reader writes each verse with its number before it («16. …\n18. …»). The
 * tab now reads those numbers — only when they agree with the row — and says
 * «Juan 3:16,18», the reader's own notation. A note whose quote does not say
 * them for certain is shown as before.
 *
 * Lo REAL: the reader screen that writes the note (selection, sheet, save),
 * the Notes screen that reads it, and `bibleDB` (the real `BibleDatabase` and
 * its schema over a real SQLite, `node:sqlite`). Lo sustituido: the share
 * image (a stand-in that shows the reference it gets), the sync engine, the
 * reader's other sheets, and the contexts this path does not read (the
 * doubles of the probe `_scratch/S195-sondas/revS-1-hueco.txt`).
 *
 * Para la gloria de Dios Todopoderoso ✨
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';

// eslint-disable-next-line no-var
var mockFocus = false;
// eslint-disable-next-line no-var
var mockRouter: {push: jest.Mock; replace: jest.Mock; back: jest.Mock};
// eslint-disable-next-line no-var
var mockParams = {book: 'Juan', chapter: '3'};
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
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: jest.fn(),
    intend: jest.fn(async () => undefined),
  };
  return {getSyncEngine: () => engine};
});
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  mockRouter = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    // Once per mount, and only for the Notes tab (the reader's focus effects
    // are not this path).
    useFocusEffect: (cb: () => void) =>
      ReactActual.useEffect(() => (mockFocus ? cb() : undefined), []),
    Stack: {Screen: () => null},
  };
});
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
// The share image: a stand-in that shows what the screen hands it.
jest.mock('@components/reading/NoteImageModal', () => {
  const {Text} = require('react-native');
  return {
    NoteImageModal: (props: {reference: string}) => (
      <Text testID="share-image">{props.reference}</Text>
    ),
  };
});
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
jest.mock('@components/IllustratedEmptyState', () => ({
  IllustratedEmptyState: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import bibleDB from '../src/lib/database';
import {translations} from '../src/i18n/translations';
import ChapterReader from '../app/(tabs)/verse/[book]/[chapter]';
import NotesScreen from '../app/(tabs)/notes';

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

const RVR: Record<number, string> = {
  16: 'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.',
  17: 'Porque no envió Dios a su Hijo al mundo para condenar al mundo, sino para que el mundo sea salvo por él.',
  18: 'El que en él cree, no es condenado; pero el que no cree, ya ha sido condenado, porque no ha creído en el nombre del unigénito Hijo de Dios.',
};
const KJV: Record<number, string> = {
  16: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.',
  17: 'For God sent not his Son into the world to condemn the world; but that the world through him might be saved.',
  18: 'He that believeth on him is not condemned: but he that believeth not is condemned already, because he hath not believed in the name of the only begotten Son of God.',
};
const RVR_VERSION = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};
const KJV_VERSION = {
  id: 'KJV',
  language: 'en',
  name: 'KJV',
  abbreviation: 'KJV',
};

let sqlite: NodeSqlite;
const rows = () =>
  sqlite.raw
    .prepare('SELECT verse, verse_end, version, verse_text FROM notes')
    .all() as {
    verse: number;
    verse_end: number | null;
    version: string | null;
    verse_text: string;
  }[];

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Select `verseNumbers` in the real reader and save a note on them. */
async function writeNote(verseNumbers: number[], text: string) {
  mockFocus = false;
  const r = render(<ChapterReader />);
  await settle();
  for (const n of verseNumbers) {
    const hits = r.UNSAFE_getAllByProps({
      accessibilityHint: t.verse.verseA11yHint,
    });
    fireEvent.press(hits[(n - 16) * (hits.length / 3)]);
    await settle(5);
  }
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
  fireEvent.changeText(r.getByPlaceholderText(t.notes.placeholder), text);
  await settle(5);
  fireEvent.press(r.getByText(t.notes.saveNote));
  await settle();
  r.unmount();
}

/** A row as stored (an old note, or one the reader did not write). */
async function storeNote(n: {
  text: string;
  verseEnd?: number | null;
  version?: string | null;
}) {
  const at = '2026-11-01T00:00:00.000Z';
  await bibleDB.addNote({
    book: 'John',
    chapter: 3,
    verse: 16,
    note: 'Una nota.',
    createdAt: at,
    updatedAt: at,
    ...n,
  });
}

async function openTab() {
  mockFocus = true;
  mockRouter.push.mockClear();
  const r = render(<NotesScreen />);
  await settle(15);
  return r;
}

beforeEach(async () => {
  mockVersion = RVR_VERSION;
  mockParams = {book: 'Juan', chapter: '3'};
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
    ...[16, 17, 18].map(v => ({
      bookNumber: 43,
      book: 'Juan',
      chapter: 3,
      verse: v,
      text: RVR[v],
      version: 'RVR1960',
    })),
    ...[16, 17, 18].map(v => ({
      bookNumber: 43,
      book: 'John',
      chapter: 3,
      verse: v,
      text: KJV[v],
      version: 'KJV',
    })),
  ]);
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

describe('R9-712 — written by the reader, named whole by the Notes tab', () => {
  it('a gap (16 and 18): «Juan 3:16,18»; stored as R9-56 says; the tap opens 16', async () => {
    await writeNote([16, 18], 'Hueco.');
    // What is stored does not change: no verse_end for a gap (R9-56).
    expect(rows()).toEqual([
      {
        verse: 16,
        verse_end: null,
        version: 'RVR1960',
        verse_text: `16. ${RVR[16]}\n18. ${RVR[18]}`,
      },
    ]);

    const r = await openTab();
    expect(r.getByText('Juan 3:16,18')).toBeTruthy();
    expect(r.queryByText('Juan 3:16')).toBeNull();

    fireEvent.press(r.getByText('Juan 3:16,18'));
    expect(mockRouter.push.mock.calls).toEqual([['/verse/John/3?verse=16']]);
    r.unmount();
  });

  it('a run (16-18): «Juan 3:16-18», as before', async () => {
    await writeNote([16, 17, 18], 'Rango.');
    expect(rows()[0].verse_end).toBe(18);

    const r = await openTab();
    expect(r.getByText('Juan 3:16-18')).toBeTruthy();
    fireEvent.press(r.getByText('Juan 3:16-18'));
    expect(mockRouter.push.mock.calls).toEqual([['/verse/John/3?verse=16']]);
    r.unmount();
  });

  it('one verse: «Juan 3:16»', async () => {
    await writeNote([16], 'Uno.');
    expect(rows()[0].verse_text).toBe(`16. ${RVR[16]}`);

    const r = await openTab();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    r.unmount();
  });

  it('in English (KJV): the book in English, «John 3:16,18»', async () => {
    mockVersion = KJV_VERSION;
    mockParams = {book: 'John', chapter: '3'};
    await writeNote([16, 18], 'A gap.');
    expect(rows()[0]).toMatchObject({verse_end: null, version: 'KJV'});

    const r = await openTab();
    expect(r.getByText('John 3:16,18')).toBeTruthy();
    expect(r.queryByText('John 3:16')).toBeNull();
    r.unmount();
  });

  it('the share image of the tab gets the same «Juan 3:16,18»', async () => {
    await writeNote([16, 18], 'Hueco.');

    const r = await openTab();
    fireEvent.press(r.getByLabelText(t.notes.shareImage));
    await settle(3);
    expect(r.getByTestId('share-image').props.children).toBe('Juan 3:16,18');
    r.unmount();
  });

  it('the search finds it by what the row shows («3:16,18»)', async () => {
    await writeNote([16, 18], 'Hueco.');

    const r = await openTab();
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.searchPlaceholder),
      'juan 3:16,18',
    );
    await settle(3);
    expect(r.getByText('Juan 3:16,18')).toBeTruthy();
    r.unmount();
  });
});

describe('R9-712 — a quote that does not say its verses for certain: as before', () => {
  it('an old note with no prefixes (lectio, the reader of old): «Juan 3:16»', async () => {
    await storeNote({text: RVR[16], version: 'RVR1960'});
    const r = await openTab();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    r.unmount();
  });

  it('an empty quote: «Juan 3:16»', async () => {
    await storeNote({text: '', version: 'RVR1960'});
    const r = await openTab();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    r.unmount();
  });

  it('numbers that do not start on the row’s verse: «Juan 3:16», not «3:17,18»', async () => {
    await storeNote({
      text: `17. ${RVR[17]}\n18. ${RVR[18]}`,
      version: 'RVR1960',
    });
    const r = await openTab();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    expect(r.queryByText(/3:17/)).toBeNull();
    r.unmount();
  });

  it('a verseEnd the quote does not end on: the row’s «Juan 3:16-18»', async () => {
    await storeNote({text: `16. ${RVR[16]}`, version: 'RVR1960', verseEnd: 18});
    const r = await openTab();
    expect(r.getByText('Juan 3:16-18')).toBeTruthy();
    r.unmount();
  });
});

/**
 * R9-205 — the reader and the Notes tab ask the sync engine for its intention
 * BEFORE each write of a note (see `SyncEngine.intend`), with the id the row
 * has, or will have: `addNote` keys the row on the verse (R9-51), so the id of
 * a new note is known before the write. Real reader, real tab, real SQLite;
 * the engine is this suite's spy.
 */
describe('R9-205 — the intention before each write of a note', () => {
  const engine = () =>
    (
      jest.requireMock('../src/lib/sync') as {
        getSyncEngine: () => {
          intend: jest.Mock;
          queueWrite: jest.Mock;
          queueDelete: jest.Mock;
        };
      }
    ).getSyncEngine();
  const noteRows = () =>
    sqlite.raw.prepare('SELECT id, note FROM notes').all() as {
      id: string;
      note: string;
    }[];
  /** What the table held when each intention was asked. */
  const asked: Array<{args: unknown[]; rows: string[]}> = [];
  beforeEach(() => {
    asked.length = 0;
    engine().queueWrite.mockClear();
    engine().queueDelete.mockClear();
    engine().intend.mockImplementation(async (...args: unknown[]) => {
      asked.push({args, rows: noteRows().map(n => `${n.id}|${n.note}`)});
    });
  });
  afterAll(() => {
    engine().intend.mockImplementation(async () => undefined);
  });

  it('the reader, a new note: asked with the id the row then gets, with no row yet', async () => {
    await writeNote([16], 'Una nota nueva.');

    const [row] = noteRows();
    expect(asked).toEqual([{args: ['notes', row.id], rows: []}]);
    expect(engine().queueWrite.mock.calls[0].slice(0, 2)).toEqual([
      'notes',
      row.id,
    ]);
  });

  it('the reader, an edited note: asked with its id, while the row still has the old text', async () => {
    await writeNote([16], 'Primera.');
    asked.length = 0;
    await writeNote([16], 'Segunda.');

    const [row] = noteRows();
    expect(row.note).toBe('Segunda.');
    expect(asked).toEqual([
      {args: ['notes', row.id], rows: [`${row.id}|Primera.`]},
    ]);
  });

  it('the Notes tab deletes: asked with the id and the delete, while the row is still there', async () => {
    await storeNote({text: RVR[16]});
    const [row] = noteRows();
    const r = await openTab();
    fireEvent.press(r.getByLabelText(t.delete));
    await settle(5);
    expect(asked).toEqual([]);
    fireEvent.press(r.getByText(t.delete));
    await settle();

    expect(noteRows()).toEqual([]);
    expect(asked).toEqual([
      {args: ['notes', row.id, true], rows: [`${row.id}|Una nota.`]},
    ]);
    expect(engine().queueDelete.mock.calls[0].slice(0, 2)).toEqual([
      'notes',
      row.id,
    ]);
    r.unmount();
  });
});
