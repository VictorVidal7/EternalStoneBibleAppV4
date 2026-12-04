/**
 * R9-56 — the reader writes, with a new note, the version of its quote and
 * where the quote ends.
 *
 * The Notes tab painted «John 3:16» over «Porque de tal manera amó Dios…»:
 * the row did not say which version the quote was read in. The reader knows
 * it when it creates the note (each verse row carries its `version`), and it
 * knows the selection: a run of verses has an end, a selection with a gap
 * does not.
 *
 * Lo REAL: the whole reader screen, `NoteEditorModal`, and `bibleDB` (the
 * real `BibleDatabase` and its schema, over a real SQLite: `node:sqlite`).
 * The assertions read the `notes` ROW. Lo sustituido: the sync engine (a
 * spy), the reader's other sheets, and the contexts this path does not read
 * (the same doubles as `readerNoteSheet.test.tsx`).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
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
import {quoteSignature} from '../src/lib/sync/adapters/notes';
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

/** Mounts the reader on Juan 3, selects those verses, and writes a note. */
async function writeNote(verseNumbers: number[], text: string) {
  const r = render(<ChapterReader />);
  await settle();
  for (const n of verseNumbers) {
    // The hint is on the row and on what wraps it: several nodes per verse.
    const rows = r.UNSAFE_getAllByProps({
      accessibilityHint: t.verse.verseA11yHint,
    });
    fireEvent.press(rows[(n - 1) * (rows.length / RVR.length)]);
    await settle(5);
  }
  fireEvent.press(r.getByText(t.notes.note));
  await settle();
  fireEvent.changeText(r.getByPlaceholderText(t.notes.placeholder), text);
  await settle(5);
  fireEvent.press(r.getByText(t.notes.saveNote));
  await settle();
  return r;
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

describe('R9-56 — a new note from the reader says the version of its quote', () => {
  it('one verse, reading RVR1960: version RVR1960, no range', async () => {
    const r = await writeNote([1], 'Nicodemo vino de noche.');

    expect(notes()).toEqual([
      expect.objectContaining({
        id: 'vnote:John:3:1',
        verse_text: `1. ${RVR[0]}`,
        note: 'Nicodemo vino de noche.',
        version: 'RVR1960',
        verse_end: null,
      }),
    ]);
    r.unmount();
  });

  it('reading KJV: version KJV (the verse row’s own)', async () => {
    mockVersion = {id: 'KJV', language: 'en', name: 'KJV', abbreviation: 'KJV'};
    const r = await writeNote([1], 'A ruler of the Jews.');

    expect(notes()).toEqual([
      expect.objectContaining({
        verse_text: `1. ${KJV[0]}`,
        version: 'KJV',
        verse_end: null,
      }),
    ]);
    r.unmount();
  });

  it('a run of verses (1 to 3): the range ends at 3', async () => {
    const r = await writeNote([1, 2, 3], 'El nuevo nacimiento.');

    expect(notes()).toEqual([
      expect.objectContaining({
        id: 'vnote:John:3:1',
        verse: 1,
        verse_text: RVR.map((text, i) => `${i + 1}. ${text}`).join('\n'),
        version: 'RVR1960',
        verse_end: 3,
      }),
    ]);
    r.unmount();
  });

  it('a selection with a gap (1 and 3): the version, and no range', async () => {
    const r = await writeNote([3, 1], 'Dos versículos sueltos.');

    expect(notes()).toEqual([
      expect.objectContaining({
        verse_text: `1. ${RVR[0]}\n3. ${RVR[2]}`,
        version: 'RVR1960',
        verse_end: null,
      }),
    ]);
    r.unmount();
  });

  it('what goes to the sync is that same note', async () => {
    const r = await writeNote([1, 2], 'Dos seguidos.');

    expect(mockQueueWrite).toHaveBeenCalledTimes(1);
    const [collection, id, payload] = mockQueueWrite.mock.calls[0];
    expect([collection, id]).toEqual(['notes', 'vnote:John:3:1']);
    expect(notes()[0]).toEqual(
      expect.objectContaining({version: 'RVR1960', verse_end: 2}),
    );
    // The payload (the real `buildNoteRemotePayload`) carries the version,
    // the range, and the signature of the quote they describe.
    expect(payload).toEqual(
      expect.objectContaining({
        text: notes()[0].verse_text,
        version: 'RVR1960',
        verseEnd: 2,
        quoteSig: quoteSignature(notes()[0].verse_text),
      }),
    );
    r.unmount();
  });

  it('editing a note written in another version keeps its quote and its version', async () => {
    // Written reading KJV; edited now, reading RVR1960.
    await bibleDB.addNote({
      book: 'John',
      chapter: 3,
      verse: 1,
      text: `1. ${KJV[0]}`,
      note: 'Written in English.',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      version: 'KJV',
    });
    const r = render(<ChapterReader />);
    await settle();
    fireEvent.press(
      r.UNSAFE_getAllByProps({accessibilityHint: t.verse.verseA11yHint})[0],
    );
    await settle(5);
    fireEvent.press(r.getByText(t.notes.note));
    await settle();
    fireEvent.changeText(
      r.getByDisplayValue('Written in English.'),
      'Editada en español.',
    );
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();

    expect(notes()).toEqual([
      expect.objectContaining({
        verse_text: `1. ${KJV[0]}`,
        note: 'Editada en español.',
        version: 'KJV',
        verse_end: null,
      }),
    ]);
    r.unmount();
  });
});
