/**
 * R9-907 (favorites) — a load of the favorites in flight across a local
 * change. `loadFavorites` set the list from a read taken before the change,
 * so the change vanished from the screen: a favorite removed meanwhile came
 * back with its heart full (no row), a favorite added meanwhile lost its
 * heart (the row is there, and a second tap saved the verse twice), and an
 * edit went back to the old tags (an edit made from them then wrote the old
 * tags over the row). The DELETE echo of the own tombstone used to cure the
 * removed case in the rare window of R9-903; with that guard it no longer
 * does.
 *
 * The fix: every change to the list bumps a counter; a load whose read
 * crossed one reads again before it sets the list. Remote changes (the sync
 * adapter) bump it too. And the add no longer puts its favorite in the list
 * twice when a load ended during its `await trackBookmark()` (that load
 * already read the row): the re-read made that window easier to hit, and
 * the base hit it with any load that ended there.
 *
 * Lo REAL: the `FavoritesProvider`. Lo sustituido: SQLite (an in-memory
 * table; the held read takes its snapshot when it is called, as a SELECT
 * that ran before the change), the services (a `trackBookmark` that can be
 * held), the logger and the sync engine (spies installed with
 * `setSyncEngine`; the engine context only captures the adapter).
 */
import {Text} from 'react-native';
import {act, cleanup, render, waitFor} from '@testing-library/react-native';

type Row = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  createdAt: number;
  updatedAt: number;
};

const mockRows = new Map<string, Row>();
const mockTrack = {hold: false, release: [] as Array<() => void>};
// The next read is held (once) until `releaseRead`; `failAfterHold` makes
// the read after the held one reject.
const mockRead = {
  holdNext: false,
  failAfterHold: false,
  release: [] as Array<() => void>,
};

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(() => {
      const snap = Array.from(mockRows.values()).map(r => ({
        ...r,
        tags: [...r.tags],
      }));
      if (!mockRead.holdNext) {
        if (mockRead.failAfterHold) {
          mockRead.failAfterHold = false;
          return Promise.reject(new Error('SQLITE_BUSY'));
        }
        return Promise.resolve(snap);
      }
      mockRead.holdNext = false;
      return new Promise(resolve => {
        mockRead.release.push(() => resolve(snap));
      });
    }),
    getFavoriteById: jest.fn(async (id: string) => {
      const r = mockRows.get(id);
      return r ? {...r, tags: [...r.tags]} : null;
    }),
    addFavorite: jest.fn(async (f: Row) => {
      mockRows.set(f.id, {...f, tags: [...f.tags]});
    }),
    updateFavorite: jest.fn(async (id: string, u: Partial<Row>) => {
      const r = mockRows.get(id);
      if (r) Object.assign(r, u);
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRows.delete(id);
    }),
    // The adapter's INSERT OR REPLACE of a remote favorite.
    executeSql: jest.fn(async (_sql: string, p: unknown[]) => {
      const [id, verseId, book, chapter, verse, text, category, rating] = p as [
        string,
        string,
        string,
        number,
        number,
        string,
        string,
        number,
      ];
      mockRows.set(id, {
        id,
        verseId,
        book,
        chapter,
        verse,
        text,
        category,
        rating,
        tags: JSON.parse(p[8] as string),
        createdAt: p[10] as number,
        updatedAt: p[11] as number,
      });
    }),
  },
}));
jest.mock('../src/context/ServicesContext', () => {
  const value = {
    achievementService: {
      trackBookmark: () =>
        mockTrack.hold
          ? new Promise<void>(r => {
              mockTrack.release.push(r);
            })
          : Promise.resolve(),
    },
  };
  return {useServices: () => value};
});
let mockAdapter: {
  applyRemoteUpsert: (id: string, data: unknown) => Promise<void>;
  applyRemoteDelete: (id: string) => Promise<void>;
} | null = null;
const mockEngine = {
  register: (a: typeof mockAdapter) => {
    mockAdapter = a;
  },
  unregister: () => {
    mockAdapter = null;
  },
};
jest.mock('../src/context/SyncEngineContext', () => ({
  useSyncEngineOptional: () => ({engine: mockEngine}),
}));
jest.mock('../src/lib/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import bibleDB from '../src/lib/database';
import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {setSyncEngine, type SyncEngine} from '../src/lib/sync';

const getFavorites = bibleDB.getFavorites as jest.Mock;
const queueWrite = jest.fn();

let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  return <Text>{captured.favorites.length}</Text>;
}

const john316: Row = {
  id: 'fav_a',
  verseId: 'John_3_16',
  book: 'John',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera',
  category: 'other',
  rating: 5,
  tags: [],
  createdAt: 1,
  updatedAt: 1,
};
const rom828 = {book: 'Romanos', chapter: 8, verse: 28, text: 'Y sabemos'};
const gen11 = {book: 'Génesis', chapter: 1, verse: 1, text: 'En el principio'};
const remote = (id: string) => ({
  verseId: `Psalms_23_${id}`,
  book: 'Psalms',
  chapter: 23,
  verse: 1,
  text: 'Jehová es mi pastor',
  category: 'other',
  rating: 5,
  tags: [],
  createdAt: 100,
  updatedAt: 100,
});
const verseIds = () => captured!.favorites.map(f => f.verseId);

function mount(): void {
  render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
}
async function mountAndSettle(): Promise<void> {
  mount();
  await waitFor(() => expect(captured?.loading).toBe(false));
}
/** Waits until the held read has been called (its snapshot is taken). */
async function heldReadCalled(): Promise<void> {
  await waitFor(() => expect(mockRead.release).toHaveLength(1));
}
/** Starts a `refreshFavorites` and waits until its read is held. Wrapped:
 *  an async function returning the load itself would wait for it. */
async function startHeldRefresh(): Promise<{load: Promise<void>}> {
  mockRead.holdNext = true;
  let p!: Promise<void>;
  act(() => {
    p = captured!.refreshFavorites();
  });
  await heldReadCalled();
  return {load: p};
}
async function releaseRead(load?: Promise<void>): Promise<void> {
  await act(async () => {
    mockRead.release.splice(0).forEach(f => f());
    await load;
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  });
}
/** Starts an add whose `trackBookmark` is held (its row is written). */
async function startHeldAdd(
  verse: typeof rom828,
): Promise<{release: () => Promise<void>}> {
  mockTrack.hold = true;
  let p!: Promise<void>;
  act(() => {
    p = captured!.addFavorite(verse, 'other', 5);
  });
  await waitFor(() => expect(mockTrack.release).toHaveLength(1));
  mockTrack.hold = false;
  return {
    release: async () => {
      await act(async () => {
        mockTrack.release.splice(0).forEach(f => f());
        await p;
      });
    },
  };
}

beforeEach(() => {
  captured = null;
  mockRows.clear();
  mockRead.holdNext = false;
  mockRead.failAfterHold = false;
  mockRead.release = [];
  mockTrack.hold = false;
  mockTrack.release = [];
  getFavorites.mockClear();
  queueWrite.mockReset();
  setSyncEngine({
    queueWrite,
    queueDelete: jest.fn(),
    intend: jest.fn(async () => undefined),
  } as unknown as SyncEngine);
});

afterEach(() => {
  cleanup();
  setSyncEngine(null);
});

describe('R9-907 — a load in flight does not undo a change made meanwhile', () => {
  it('a favorite removed during a refresh does not come back', async () => {
    mockRows.set(john316.id, {...john316});
    await mountAndSettle();
    const {load} = await startHeldRefresh();
    await act(async () => {
      await captured!.removeFavorite('fav_a');
    });
    await releaseRead(load);
    expect(mockRows.has('fav_a')).toBe(false);
    // Pre-fix: the held read's snapshot put it back, heart full.
    expect(captured!.favorites.map(f => f.id)).toEqual([]);
    expect(captured!.isFavorite('Juan', 3, 16)).toBe(false);
    // Mount, the held read, and the read again after the change crossed it.
    expect(getFavorites).toHaveBeenCalledTimes(3);
  });

  it('a favorite removed during the first load does not come back', async () => {
    mockRows.set(john316.id, {...john316});
    mockRead.holdNext = true;
    mount();
    await heldReadCalled();
    await act(async () => {
      await captured!.removeFavorite('fav_a');
    });
    await releaseRead();
    expect(captured!.loading).toBe(false);
    expect(captured!.favorites.map(f => f.id)).toEqual([]);
  });

  it('a favorite added during a refresh keeps its heart and is saved once', async () => {
    await mountAndSettle();
    const {load} = await startHeldRefresh();
    await act(async () => {
      await captured!.addFavorite(rom828, 'other', 5);
    });
    await releaseRead(load);
    // Pre-fix: the row is there and the heart is empty.
    expect(captured!.isFavorite('Romanos', 8, 28)).toBe(true);
    // A second tap: pre-fix it saved the verse a second time.
    await act(async () => {
      await captured!.addFavorite(rom828, 'other', 5);
    });
    const rows = Array.from(mockRows.values()).filter(
      r => r.verseId === 'Romans_8_28',
    );
    expect(rows).toHaveLength(1);
    expect(queueWrite).toHaveBeenCalledTimes(1);
  });

  it('an edit during a refresh stays, and the next edit builds on it', async () => {
    mockRows.set(john316.id, {...john316});
    await mountAndSettle();
    const {load} = await startHeldRefresh();
    await act(async () => {
      await captured!.updateFavorite('fav_a', {tags: ['Paz']});
    });
    await releaseRead(load);
    expect(captured!.favorites[0].tags).toEqual(['Paz']);
    // As the collection sheet does: the new tags come from the list.
    const tags = captured!.favorites[0].tags;
    await act(async () => {
      await captured!.updateFavorite('fav_a', {tags: [...tags, 'Fe']});
    });
    // Pre-fix: ["Fe"], the first edit lost from the row.
    expect(mockRows.get('fav_a')!.tags).toEqual(['Paz', 'Fe']);
  });
});

describe('R9-907 — controls', () => {
  it('a load with no change during its read sets its snapshot and reads once', async () => {
    await mountAndSettle();
    expect(captured!.favorites).toEqual([]);
    // A row written behind the provider's back (as an import does).
    mockRows.set(john316.id, {...john316});
    const {load} = await startHeldRefresh();
    await releaseRead(load);
    expect(captured!.favorites.map(f => f.id)).toEqual(['fav_a']);
    expect(getFavorites).toHaveBeenCalledTimes(2);
  });

  it('two loads that overlap do not read again for each other', async () => {
    mockRows.set(john316.id, {...john316});
    await mountAndSettle();
    const {load} = await startHeldRefresh();
    // A second load ends while the first one's read is held.
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await releaseRead(load);
    expect(captured!.favorites.map(f => f.id)).toEqual(['fav_a']);
    // Mount and the two loads; a load that counted as a change: 4.
    expect(getFavorites).toHaveBeenCalledTimes(3);
  });

  it('a failed read again still ends the loading', async () => {
    mockRows.set(john316.id, {...john316});
    mockRead.holdNext = true;
    mockRead.failAfterHold = true;
    mount();
    await heldReadCalled();
    await act(async () => {
      await captured!.removeFavorite('fav_a');
    });
    await releaseRead();
    expect(captured!.loading).toBe(false);
    expect(captured!.favorites).toEqual([]);
    expect(getFavorites).toHaveBeenCalledTimes(2);
  });
});

describe('R9-907 — an add whose trackBookmark a load crossed is listed once', () => {
  it('a load ends while trackBookmark runs: the favorite is listed once', async () => {
    await mountAndSettle();
    const add = await startHeldAdd(rom828);
    // This load reads the new row before the add puts it in the list.
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await add.release();
    // Pre-fix: ["Romans_8_28","Romans_8_28"].
    expect(verseIds()).toEqual(['Romans_8_28']);
  });

  it('removed during the first load, then an add: its read again lands in trackBookmark', async () => {
    mockRows.set(john316.id, {...john316});
    mockRead.holdNext = true;
    mount();
    await heldReadCalled();
    await act(async () => {
      await captured!.removeFavorite('fav_a');
    });
    const add = await startHeldAdd(rom828);
    await releaseRead();
    await add.release();
    // Pre-fix: ["Romans_8_28","Romans_8_28"] (the base: Romans and John).
    expect(verseIds()).toEqual(['Romans_8_28']);
    expect(captured!.loading).toBe(false);
  });

  it('two adds during a refresh, the second in trackBookmark: each listed once', async () => {
    await mountAndSettle();
    const {load} = await startHeldRefresh();
    await act(async () => {
      await captured!.addFavorite(gen11, 'other', 5);
    });
    const add = await startHeldAdd(rom828);
    await releaseRead(load);
    await add.release();
    // Pre-fix: ["Romans_8_28","Genesis_1_1","Romans_8_28"].
    expect([...verseIds()].sort()).toEqual(['Genesis_1_1', 'Romans_8_28']);
  });
});

describe('R9-907 — remote changes crossing a load', () => {
  it('five remote changes during the first read: all on screen, read once more', async () => {
    mockRead.holdNext = true;
    mount();
    await heldReadCalled();
    for (const id of ['r0', 'r1', 'r2', 'r3', 'r4']) {
      await act(async () => {
        await mockAdapter!.applyRemoteUpsert(id, remote(id));
      });
    }
    await releaseRead();
    expect(captured!.loading).toBe(false);
    // Pre-fix (and with remote changes not counted): 0 on screen, 5 rows.
    expect(captured!.favorites).toHaveLength(5);
    expect(getFavorites).toHaveBeenCalledTimes(2);
  });

  it('a change crosses the read again too: it reads until none did', async () => {
    mockRead.holdNext = true;
    mount();
    await heldReadCalled();
    await act(async () => {
      await mockAdapter!.applyRemoteUpsert('r1', remote('r1'));
    });
    mockRead.holdNext = true; // the read again is held too
    await releaseRead();
    await heldReadCalled();
    await act(async () => {
      await mockAdapter!.applyRemoteDelete('r1');
    });
    await releaseRead();
    expect(captured!.loading).toBe(false);
    // With a single read again: ["r1"], a favorite deleted with no row.
    expect(captured!.favorites).toEqual([]);
    expect(mockRows.size).toBe(0);
    expect(getFavorites).toHaveBeenCalledTimes(3);
  });
});
