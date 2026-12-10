/**
 * R9-915 (favorites) — a load whose read again fails after a good read.
 * Since R9-907, `loadFavorites` reads again when a change to the list
 * crossed its read. If that read again failed, the catch left the list as
 * it was: on the first load, only the changes that crossed it (a remote
 * favorite), so every favorite of the good read had its row and no heart
 * until the next load. Before R9-907 the load set the good read and lost
 * the change instead.
 *
 * The fix: while a load is in flight, each change is kept with its count;
 * when the read again fails, the good read plus the changes that crossed it
 * is set. Not when another load set the list meanwhile (its read may be
 * newer): then the list stays as before.
 *
 * Lo REAL: the `FavoritesProvider`. Lo sustituido: SQLite (an in-memory
 * table; a held read takes its snapshot when it is called, as a SELECT that
 * ran before the change, and can be made to fail when released), the
 * services (a `trackBookmark` that can be held), the logger and the sync
 * engine (spies installed with `setSyncEngine`; the engine context only
 * captures the adapter).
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
// `holdNext`: the next read is held (once) until `releaseRead`, and
// `rejectHeld` makes that held read fail when released. `failNext`: the next
// read that is not held fails at once.
const mockRead = {
  holdNext: false,
  rejectHeld: false,
  failNext: false,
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
        if (mockRead.failNext) {
          mockRead.failNext = false;
          return Promise.reject(new Error('SQLITE_BUSY'));
        }
        return Promise.resolve(snap);
      }
      mockRead.holdNext = false;
      const reject = mockRead.rejectHeld;
      mockRead.rejectHeld = false;
      return new Promise<typeof snap>((resolve, fail) => {
        mockRead.release.push(() =>
          reject ? fail(new Error('SQLITE_BUSY')) : resolve(snap),
        );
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
const john317: Row = {
  ...john316,
  id: 'fav_b',
  verseId: 'John_3_17',
  verse: 17,
  createdAt: 2,
};
const rom828 = {book: 'Romanos', chapter: 8, verse: 28, text: 'Y sabemos'};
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
/** The verses on screen and in SQLite, sorted (the order is not the bug). */
const onScreen = () => captured!.favorites.map(f => f.verseId).sort();
const inSqlite = () =>
  Array.from(mockRows.values())
    .map(r => r.verseId)
    .sort();

function mount(): {unmount: () => void} {
  return render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
}
async function heldReadCalled(): Promise<void> {
  await waitFor(() => expect(mockRead.release).toHaveLength(1));
}
/** Mounts with `rows` in SQLite and the first read held. */
async function mountWithHeldRead(rows: Row[]): Promise<{unmount: () => void}> {
  rows.forEach(r => mockRows.set(r.id, {...r}));
  mockRead.holdNext = true;
  const r = mount();
  await heldReadCalled();
  return r;
}
async function releaseRead(load?: Promise<void>): Promise<void> {
  await act(async () => {
    mockRead.release.splice(0).forEach(f => f());
    await load;
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  });
}
/** Releases the held read; the read again it triggers fails at once. */
async function releaseAndFailReadAgain(load?: Promise<void>): Promise<void> {
  mockRead.failNext = true;
  await releaseRead(load);
  await waitFor(() => expect(captured!.loading).toBe(false));
}
async function remoteUpsert(id: string): Promise<void> {
  await act(async () => {
    await mockAdapter!.applyRemoteUpsert(id, remote(id));
  });
}
async function startHeldRefresh(): Promise<{load: Promise<void>}> {
  mockRead.holdNext = true;
  let p!: Promise<void>;
  act(() => {
    p = captured!.refreshFavorites();
  });
  await heldReadCalled();
  return {load: p};
}

beforeEach(() => {
  captured = null;
  mockRows.clear();
  mockRead.holdNext = false;
  mockRead.rejectHeld = false;
  mockRead.failNext = false;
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

describe('R9-915 — the read again fails: the good read and the changes that crossed it', () => {
  it('first load, a remote favorite crosses: the loaded favorite keeps its heart', async () => {
    await mountWithHeldRead([john316]);
    await remoteUpsert('r1');
    await releaseAndFailReadAgain();
    expect(getFavorites).toHaveBeenCalledTimes(2);
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r1']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('first load, a remote delete crosses: the other favorite stays, the deleted one does not come back', async () => {
    await mountWithHeldRead([john316, john317]);
    await act(async () => {
      await mockAdapter!.applyRemoteDelete('fav_b');
    });
    await releaseAndFailReadAgain();
    expect(onScreen()).toEqual(['John_3_16']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('first load, an edit crosses: the favorite is listed with the edit', async () => {
    await mountWithHeldRead([john316]);
    await act(async () => {
      await captured!.updateFavorite('fav_a', {tags: ['Paz']});
    });
    await releaseAndFailReadAgain();
    expect(captured!.favorites.map(f => [f.id, f.tags])).toEqual([
      ['fav_a', ['Paz']],
    ]);
  });

  it('first load, an add crosses: both are listed, each once', async () => {
    await mountWithHeldRead([john316]);
    await act(async () => {
      await captured!.addFavorite(rom828, 'other', 5);
    });
    await releaseAndFailReadAgain();
    expect(onScreen()).toEqual(['John_3_16', 'Romans_8_28']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('two crossings, the third read fails: the favorite deleted meanwhile stays gone', async () => {
    await mountWithHeldRead([john316, john317]);
    await remoteUpsert('r1');
    mockRead.holdNext = true;
    await releaseRead();
    await heldReadCalled();
    await act(async () => {
      await mockAdapter!.applyRemoteDelete('fav_b');
    });
    await releaseAndFailReadAgain();
    expect(getFavorites).toHaveBeenCalledTimes(3);
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r1']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('a row written behind between the first and second read: replays from the second (last) good read', async () => {
    await mountWithHeldRead([john316]);
    mockRows.set(john317.id, {...john317});
    await remoteUpsert('r1');
    mockRead.holdNext = true;
    await releaseRead();
    await heldReadCalled();
    await remoteUpsert('r2');
    await releaseAndFailReadAgain();
    expect(getFavorites).toHaveBeenCalledTimes(3);
    expect(onScreen()).toEqual([
      'John_3_16',
      'John_3_17',
      'Psalms_23_r1',
      'Psalms_23_r2',
    ]);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('a change already in the last good read is not replayed: a row deleted behind does not come back', async () => {
    await mountWithHeldRead([john316]);
    await remoteUpsert('r1');
    // Deleted behind the provider before the second read (an import).
    mockRows.delete('r1');
    mockRead.holdNext = true;
    await releaseRead();
    await heldReadCalled();
    await remoteUpsert('r2');
    await releaseAndFailReadAgain();
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r2']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('after the fallback, an edit whose read for sync fails is still queued', async () => {
    await mountWithHeldRead([john316]);
    await remoteUpsert('r1');
    await releaseAndFailReadAgain();
    // `updateFavorite` then builds the payload from the list it keeps aside
    // (`latestFavorites`): the fallback has to set it too.
    queueWrite.mockClear();
    (bibleDB.getFavoriteById as jest.Mock).mockRejectedValueOnce(
      new Error('SQLITE_BUSY'),
    );
    await act(async () => {
      await captured!.updateFavorite('fav_a', {tags: ['Paz']});
    });
    expect(queueWrite).toHaveBeenCalledWith(
      'favorites',
      'fav_a',
      expect.objectContaining({tags: ['Paz']}),
    );
  });

  it('changes cross the read that fails too: they are replayed as well', async () => {
    await mountWithHeldRead([john316]);
    await remoteUpsert('r1');
    mockRead.holdNext = true;
    mockRead.rejectHeld = true;
    await releaseRead();
    await heldReadCalled();
    await remoteUpsert('r2');
    await act(async () => {
      await captured!.removeFavorite('r1');
    });
    await releaseRead();
    await waitFor(() => expect(captured!.loading).toBe(false));
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r2']);
    expect(onScreen()).toEqual(inSqlite());
  });

  it('a refresh sees a row written behind the provider: kept when its read again fails', async () => {
    mockRows.set(john316.id, {...john316});
    mount();
    await waitFor(() => expect(captured?.loading).toBe(false));
    mockRows.set(john317.id, {...john317});
    const {load} = await startHeldRefresh();
    await remoteUpsert('r1');
    await releaseAndFailReadAgain(load);
    expect(onScreen()).toEqual(['John_3_16', 'John_3_17', 'Psalms_23_r1']);
  });

  it('an add in trackBookmark across the failed read again is listed once', async () => {
    await mountWithHeldRead([john316]);
    mockTrack.hold = true;
    let addP!: Promise<void>;
    act(() => {
      addP = captured!.addFavorite(rom828, 'other', 5);
    });
    await waitFor(() => expect(mockTrack.release).toHaveLength(1));
    mockTrack.hold = false;
    await remoteUpsert('r1');
    await releaseAndFailReadAgain();
    await act(async () => {
      mockTrack.release.splice(0).forEach(f => f());
      await addP;
    });
    expect(captured!.favorites.map(f => f.verseId).sort()).toEqual(inSqlite());
  });
});

describe('R9-915 — controls (the same in the base)', () => {
  it('first load, a remove crosses, the read again fails: no ghost', async () => {
    await mountWithHeldRead([john316]);
    await act(async () => {
      await captured!.removeFavorite('fav_a');
    });
    await releaseAndFailReadAgain();
    expect(captured!.favorites).toEqual([]);
  });

  it('the first read fails: the list stays empty and the loading ends', async () => {
    mockRows.set(john316.id, {...john316});
    mockRead.failNext = true;
    mount();
    await waitFor(() => expect(captured!.loading).toBe(false));
    expect(captured!.favorites).toEqual([]);
    expect(getFavorites).toHaveBeenCalledTimes(1);
  });

  it('another load set the list meanwhile: the older good read is not set over it', async () => {
    mount();
    await waitFor(() => expect(captured?.loading).toBe(false));
    const {load} = await startHeldRefresh();
    // An import writes behind the provider; a second load sets it.
    mockRows.set(john316.id, {...john316});
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await remoteUpsert('r1');
    await releaseAndFailReadAgain(load);
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r1']);
  });

  it('another load fails while one is held: the change that crossed is still replayed', async () => {
    mockRows.set(john316.id, {...john316});
    mount();
    await waitFor(() => expect(captured?.loading).toBe(false));
    const {load} = await startHeldRefresh();
    await remoteUpsert('r1');
    // A second load whose only read fails ends first.
    mockRead.failNext = true;
    await act(async () => {
      await captured!.refreshFavorites();
    });
    await releaseAndFailReadAgain(load);
    expect(onScreen()).toEqual(['John_3_16', 'Psalms_23_r1']);
    expect(onScreen()).toEqual(inSqlite());
  });
});
