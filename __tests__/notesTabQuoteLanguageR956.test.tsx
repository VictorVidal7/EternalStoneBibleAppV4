/**
 * R9-56 — the Notes tab names the book in the language of the note's quote.
 *
 * The reference followed the version that is active NOW, over a quote frozen
 * in the version that was active THEN: write notes in RVR1960, switch to KJV,
 * and the tab showed «John 3:16» over «Porque de tal manera amó Dios…», in
 * the list, in the search, and in the image for sharing (public content).
 * The note now says its version and where its quote ends; the tab uses them.
 * A note that does not say it is painted exactly as before.
 *
 * Lo REAL: the Notes screen, and `bibleDB` (the real `BibleDatabase` and its
 * schema over a real SQLite, `node:sqlite`): the notes are rows. Lo
 * sustituido: the reading version (set by each test), the image modal (it
 * shows what the screen hands it), and the hooks the path does not read.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */
import {act, fireEvent, render} from '@testing-library/react-native';
import {DatabaseSync} from 'node:sqlite';

// eslint-disable-next-line no-var
var mockVersion = {id: 'KJV', language: 'en', name: 'KJV', abbreviation: 'KJV'};

jest.mock('../src/lib/database', () => {
  const actual = jest.requireActual('../src/lib/database');
  const instance = new actual.BibleDatabase();
  return {...actual, __esModule: true, default: instance, bibleDB: instance};
});
jest.mock('../src/lib/sync', () => ({
  getSyncEngine: () => ({queueDelete: jest.fn(), queueWrite: jest.fn()}),
}));
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useRouter: () => router,
    // Once per mount, as a focus is: called on every render it would loop
    // (the callback loads the notes and sets state).
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, []),
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), selection: jest.fn()},
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {...actual, colors: actual.lightColors, isDark: false};
  return {...actual, useTheme: () => value};
});
jest.mock('@hooks/useBibleVersion', () => ({
  // No version is installed besides what the catalog bundles: the book's
  // language must come from the catalog, not from what this device has.
  useBibleVersion: () => ({
    selectedVersion: mockVersion,
    availableVersions: [],
  }),
}));
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@components/IllustratedEmptyState', () => ({
  IllustratedEmptyState: () => null,
}));
// The share image: a stand-in that shows what the screen hands it.
jest.mock('@components/reading/NoteImageModal', () => {
  const {Text} = require('react-native');
  return {
    NoteImageModal: (props: {reference: string; verseText: string}) => (
      <Text testID="share-image">{`${props.reference}|${props.verseText}`}</Text>
    ),
  };
});

import bibleDB from '../src/lib/database';
import {translations} from '../src/i18n/translations';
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

const RVR_316 =
  'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito, para que todo aquel que en él cree, no se pierda, mas tenga vida eterna.';
const RVR_317 =
  'Porque no envió Dios a su Hijo al mundo para condenar al mundo, sino para que el mundo sea salvo por él.';
const RVR_318 =
  'El que en él cree, no es condenado; pero el que no cree, ya ha sido condenado, porque no ha creído en el nombre del unigénito Hijo de Dios.';
const KJV_11 = 'In the beginning God created the heaven and the earth.';
const RANGE = `16. ${RVR_316}\n17. ${RVR_317}\n18. ${RVR_318}`;

const KJV = {id: 'KJV', language: 'en', name: 'KJV', abbreviation: 'KJV'};
const RVR = {
  id: 'RVR1960',
  language: 'es',
  name: 'RVR1960',
  abbreviation: 'RVR1960',
};

let clock = Date.parse('2026-11-01T00:00:00.000Z');
/** A note as the reader stores it (book in its canonical, English name). */
async function note(n: {
  book: string;
  chapter: number;
  verse: number;
  text: string;
  note: string;
  version?: string | null;
  verseEnd?: number | null;
}) {
  clock += 60_000;
  const at = new Date(clock).toISOString();
  await bibleDB.addNote({...n, createdAt: at, updatedAt: at});
}

async function settle(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}
async function open() {
  const r = render(<NotesScreen />);
  await settle();
  return r;
}

beforeEach(async () => {
  mockVersion = KJV;
  const internals = bibleDB as unknown as {
    db: NodeSqlite;
    initialized: boolean;
    createSchema(): Promise<void>;
  };
  internals.db = new NodeSqlite();
  await internals.createSchema();
  internals.initialized = true;
});

describe('R9-56 — the reference is in the language of the quote', () => {
  it('a note written in RVR1960, reading KJV now: «Juan 3:16», not «John 3:16»', async () => {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RVR_316,
      note: 'El amor de Dios.',
      version: 'RVR1960',
    });
    const r = await open();

    expect(r.getByText('Juan 3:16')).toBeTruthy();
    expect(r.queryByText('John 3:16')).toBeNull();
    expect(r.getByText(`"${RVR_316}"`)).toBeTruthy();
    r.unmount();
  });

  it('a note written in KJV, reading RVR1960 now: «Genesis 1:1», not «Génesis 1:1»', async () => {
    mockVersion = RVR;
    await note({
      book: 'Genesis',
      chapter: 1,
      verse: 1,
      text: KJV_11,
      note: 'The first verse.',
      version: 'KJV',
    });
    const r = await open();

    expect(r.getByText('Genesis 1:1')).toBeTruthy();
    expect(r.queryByText('Génesis 1:1')).toBeNull();
    r.unmount();
  });

  it('a quote of several verses says where it ends: «Juan 3:16-18»', async () => {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RANGE,
      note: 'Tres versículos.',
      version: 'RVR1960',
      verseEnd: 18,
    });
    const r = await open();

    expect(r.getByText('Juan 3:16-18')).toBeTruthy();
    r.unmount();
  });

  it('the version id in another case («rvr1960») is the same version', async () => {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RVR_316,
      note: 'n',
      version: 'rvr1960',
    });
    const r = await open();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    r.unmount();
  });
});

describe('R9-56 — a note that does not say its version is painted as before', () => {
  it.each([
    ['reading KJV', KJV, 'John 3:16'],
    ['reading RVR1960', RVR, 'Juan 3:16'],
  ])('%s: the reading version’s language, and no range', async (_w, v, ref) => {
    mockVersion = v;
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RANGE,
      note: 'Una nota de antes.',
    });
    const r = await open();

    expect(r.getByText(ref)).toBeTruthy();
    expect(r.queryByText(/16-18/)).toBeNull();
    r.unmount();
  });

  it('a version the catalog does not know: the reading version’s language', async () => {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: 'Un texto de una versión que esta app no conoce.',
      note: 'n',
      version: 'XYZ2099',
    });
    const r = await open();
    expect(r.getByText('John 3:16')).toBeTruthy();
    r.unmount();
  });

  it('a range that is not one (it ends where it starts) is not shown', async () => {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RVR_316,
      note: 'n',
      version: 'RVR1960',
      verseEnd: 16,
    });
    const r = await open();
    expect(r.getByText('Juan 3:16')).toBeTruthy();
    r.unmount();
  });
});

describe('R9-56 — the search and the share image use that same reference', () => {
  async function twoNotes() {
    await note({
      book: 'John',
      chapter: 3,
      verse: 16,
      text: RANGE,
      note: 'Escrita en español.',
      version: 'RVR1960',
      verseEnd: 18,
    });
    await note({
      book: 'Genesis',
      chapter: 1,
      verse: 1,
      text: KJV_11,
      note: 'Written in English.',
      version: 'KJV',
    });
    return open();
  }
  const search = async (r: ReturnType<typeof render>, q: string) => {
    fireEvent.changeText(r.getByPlaceholderText(t.notes.searchPlaceholder), q);
    await settle(3);
  };

  it('«Juan» (what the row shows) finds the Spanish note, reading KJV', async () => {
    const r = await twoNotes();
    await search(r, 'juan 3:16-18');

    expect(r.getByText('Juan 3:16-18')).toBeTruthy();
    expect(r.queryByText('Genesis 1:1')).toBeNull();
    r.unmount();
  });

  it('«John» (the reading version’s name) still finds it, as it did before', async () => {
    const r = await twoNotes();
    await search(r, 'john');

    expect(r.getByText('Juan 3:16-18')).toBeTruthy();
    expect(r.queryByText('Genesis 1:1')).toBeNull();
    r.unmount();
  });

  it('a book neither note is of finds nothing', async () => {
    const r = await twoNotes();
    await search(r, 'mateo');

    expect(r.queryByText('Juan 3:16-18')).toBeNull();
    expect(r.getByText(t.notes.noResults)).toBeTruthy();
    r.unmount();
  });

  it('the share image gets «Juan 3:16-18» with the Spanish quote, reading KJV', async () => {
    const r = await twoNotes();
    await search(r, 'juan');
    fireEvent.press(r.getByLabelText(t.notes.shareImage));
    await settle(3);

    expect(r.getByTestId('share-image').props.children).toBe(
      `Juan 3:16-18|${RANGE}`,
    );
    r.unmount();
  });
});
