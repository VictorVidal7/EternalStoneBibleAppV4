/**
 * R9-691 — the reader's note sheet, and the image it shares, name the verses
 * whose text they show.
 *
 * With John 3:16-18 selected, the sheet's header and the «share as image»
 * card said «Juan 3:16» over the text of the three verses. The reader already
 * knew the selection (R9-56 stores the end of a run); the reference handed to
 * the sheet only had the first verse. A selection with a gap (1 and 3) is not
 * a range: the reference names both, the way the reader's own share does
 * («Juan 3:1,3»), and what is STORED keeps R9-56's rule (no `verse_end`).
 *
 * Lo REAL: the whole reader screen, `NoteEditorModal`, and `bibleDB` (the
 * real `BibleDatabase` and its schema, over a real SQLite: `node:sqlite`).
 * Lo sustituido: `NoteImageModal` (a double that keeps the props the sheet
 * hands it: the reference on the card), the sync engine (a spy), the reader's
 * other sheets, and the contexts this path does not read (the same doubles as
 * `readerNoteQuoteVersionR956.test.tsx`).
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';

// eslint-disable-next-line no-var
var mockImageProps: {reference: string; verseText: string}[];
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
  NoteImageModal: (props: {reference: string; verseText: string}) => {
    mockImageProps.push({
      reference: props.reference,
      verseText: props.verseText,
    });
    return null;
  },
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

async function settle(turns = 30) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Mounts the reader on Juan 3, selects those verses, and opens the sheet. */
async function openNoteSheet(verseNumbers: number[]) {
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
  return r;
}

/** What the sheet hands the share card on its last render. */
const card = () => mockImageProps[mockImageProps.length - 1];

beforeEach(async () => {
  mockImageProps = [];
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

describe('R9-691 — the note sheet names the verses its text shows', () => {
  it('a run (1 to 3): the header and the share card say «Juan 3:1-3»', async () => {
    const r = await openNoteSheet([1, 2, 3]);

    expect(r.getByText('Juan 3:1-3')).toBeTruthy();
    expect(r.queryByText('Juan 3:1')).toBeNull();
    expect(card()).toEqual({
      reference: 'Juan 3:1-3',
      verseText: RVR.map((text, i) => `${i + 1}. ${text}`).join('\n'),
    });
    r.unmount();
  });

  it('a selection with a gap (3 and 1): «Juan 3:1,3», not a range', async () => {
    const r = await openNoteSheet([3, 1]);

    expect(r.getByText('Juan 3:1,3')).toBeTruthy();
    expect(card()).toEqual({
      reference: 'Juan 3:1,3',
      verseText: `1. ${RVR[0]}\n3. ${RVR[2]}`,
    });
    r.unmount();
  });

  it('one verse: «Juan 3:2», as before', async () => {
    const r = await openNoteSheet([2]);

    expect(r.getByText('Juan 3:2')).toBeTruthy();
    expect(card()).toEqual({reference: 'Juan 3:2', verseText: `2. ${RVR[1]}`});
    r.unmount();
  });

  it('reading KJV, a run (1 and 2): «John 3:1-2»', async () => {
    mockVersion = {id: 'KJV', language: 'en', name: 'KJV', abbreviation: 'KJV'};
    const r = await openNoteSheet([1, 2]);

    expect(r.getByText('John 3:1-2')).toBeTruthy();
    expect(card()).toEqual({
      reference: 'John 3:1-2',
      verseText: `1. ${KJV[0]}\n2. ${KJV[1]}`,
    });
    r.unmount();
  });

  // Revisor A (S195): with the header «Juan 3:1,3» the sheet stopped leaving
  // out its own verses from the typed-reference chips.
  it('with a gap (1 and 3), typing 3:1 and 3:3 makes no chip; 3:2 does', async () => {
    const r = await openNoteSheet([1, 3]);
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      'Juan 3:1 y Juan 3:3, con Juan 3:2 en medio.',
    );
    await settle(5);

    expect(r.queryByText('Juan 3:1')).toBeNull();
    expect(r.queryByText('Juan 3:3')).toBeNull();
    expect(r.getByText('Juan 3:2')).toBeTruthy();
    r.unmount();
  });

  it('what is stored keeps R9-56: the gap has no range', async () => {
    const r = await openNoteSheet([1, 3]);
    fireEvent.changeText(
      r.getByPlaceholderText(t.notes.placeholder),
      'Dos sueltos.',
    );
    await settle(5);
    fireEvent.press(r.getByText(t.notes.saveNote));
    await settle();

    const rows = sqlite.raw
      .prepare('SELECT verse, verse_end FROM notes')
      .all() as unknown as {verse: number; verse_end: number | null}[];
    expect(rows).toEqual([{verse: 1, verse_end: null}]);
    r.unmount();
  });
});
