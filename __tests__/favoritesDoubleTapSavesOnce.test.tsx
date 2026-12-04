/**
 * R9-466 — a double tap on a heart saved the same verse twice, and removing
 * it once left the heart full. `addFavorite` deduplicated against the
 * `favorites` of its closure, which only changes after the SQLite write and
 * `trackBookmark` resolve and the provider re-renders; the table has no
 * UNIQUE on `verse_id`. Two taps from the same render both passed the check:
 * two rows, two `queueWrite`, two `trackBookmark`.
 *
 * The fix (decided in session 194): an in-memory `Set` of the verses being
 * saved, keyed by `verseId`, in the provider, so every heart (reader, Home,
 * player, memory) inherits it. Not the UNIQUE index of the entry: that is a
 * migration that would silently drop a remote favorite with the same verse.
 * The `Set` lets go when the save fails, and on success once the new
 * favorite has rendered (until then a tap from an older render still has a
 * stale `favorites`).
 *
 * Lo REAL: the `FavoritesProvider`. Lo sustituido: SQLite (an in-memory
 * `favorites` table, no UNIQUE, a write that takes a few ms), the services
 * (a `trackBookmark` spy) and the sync engine (installed with
 * `setSyncEngine`, to see what is queued).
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
  tags: string[];
};

const mockRows = new Map<string, Row>();
const mockFailNextAdd = {current: false};

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () =>
      Array.from(mockRows.values()).map(r => ({...r})),
    ),
    getFavoriteById: jest.fn(async (id: string) => mockRows.get(id) ?? null),
    addFavorite: jest.fn(async (f: Row) => {
      await new Promise(r => setTimeout(r, 5));
      if (mockFailNextAdd.current) {
        mockFailNextAdd.current = false;
        throw new Error('SQLITE_BUSY');
      }
      mockRows.set(f.id, {...f});
    }),
    removeFavorite: jest.fn(async (id: string) => {
      mockRows.delete(id);
    }),
  },
}));
const mockTrackBookmark = jest.fn(async () => {
  await new Promise(r => setTimeout(r, 10));
});
jest.mock('../src/context/ServicesContext', () => {
  // Read at call time: the factory runs before this file's consts exist.
  const value = {
    achievementService: {trackBookmark: () => mockTrackBookmark()},
  };
  return {useServices: () => value};
});
jest.mock('../src/lib/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {setSyncEngine, type SyncEngine} from '../src/lib/sync';

const queueWrite = jest.fn();
// R9-205 — the provider awaits it before each write of a row.
const intend = jest.fn(async () => undefined);
const queueDelete = jest.fn();

let captured: FavoritesContextType | null = null;
function Capture() {
  captured = useFavorites();
  return <Text>{captured.favorites.length}</Text>;
}

const john316 = {
  book: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera',
};
const rowsOf316 = () =>
  Array.from(mockRows.values()).filter(r => r.verseId === 'John_3_16');

async function mountAndSettle(): Promise<void> {
  render(
    <FavoritesProvider>
      <Capture />
    </FavoritesProvider>,
  );
  await waitFor(() => expect(captured?.loading).toBe(false));
}

beforeEach(() => {
  captured = null;
  mockRows.clear();
  mockFailNextAdd.current = false;
  mockTrackBookmark.mockClear();
  queueWrite.mockReset();
  queueDelete.mockReset();
  setSyncEngine({queueWrite, queueDelete, intend} as unknown as SyncEngine);
});

afterEach(() => {
  cleanup();
  setSyncEngine(null);
});

describe('R9-466 — a double tap on a heart saves the verse once', () => {
  it('two taps from the same render, the second before the first resolves', async () => {
    await mountAndSettle();
    const add = captured!.addFavorite; // the closure of the tapped render
    await act(async () => {
      await Promise.all([add(john316, 'other', 5), add(john316, 'other', 5)]);
    });
    // Pre-fix: 2 rows, 2 queueWrite, 2 trackBookmark.
    expect(rowsOf316()).toHaveLength(1);
    expect(queueWrite).toHaveBeenCalledTimes(1);
    expect(mockTrackBookmark).toHaveBeenCalledTimes(1);
    expect(captured!.favorites).toHaveLength(1);

    // Removing it once empties the heart.
    await act(async () => {
      await captured!.removeFavorite(captured!.favorites[0].id);
    });
    expect(captured!.isFavorite('Juan', 3, 16)).toBe(false);
    expect(rowsOf316()).toHaveLength(0);
  });

  it('the second tap after the first resolved but before it rendered', async () => {
    await mountAndSettle();
    const add = captured!.addFavorite;
    // Inside one act nothing renders: the second call still has the stale
    // `favorites` of the tapped render.
    await act(async () => {
      await add(john316, 'other', 5);
      await add(john316, 'other', 5);
    });
    expect(rowsOf316()).toHaveLength(1);
    expect(queueWrite).toHaveBeenCalledTimes(1);
  });

  it('a failed save lets go of the verse: the next tap saves it', async () => {
    await mountAndSettle();
    mockFailNextAdd.current = true;
    await act(async () => {
      await expect(captured!.addFavorite(john316, 'other', 5)).rejects.toThrow(
        'SQLITE_BUSY',
      );
    });
    expect(rowsOf316()).toHaveLength(0);
    await act(async () => {
      await captured!.addFavorite(john316, 'other', 5);
    });
    expect(rowsOf316()).toHaveLength(1);
    expect(queueWrite).toHaveBeenCalledTimes(1);
  });

  it('control: save, remove, save again (the verse is not held after it rendered)', async () => {
    await mountAndSettle();
    await act(async () => {
      await captured!.addFavorite(john316, 'other', 5);
    });
    await act(async () => {
      await captured!.removeFavorite(captured!.favorites[0].id);
    });
    await act(async () => {
      await captured!.addFavorite(john316, 'other', 5);
    });
    expect(rowsOf316()).toHaveLength(1);
    expect(captured!.isFavorite('Juan', 3, 16)).toBe(true);
    // What reaches the sync engine is unchanged: one full row per save.
    expect(queueWrite).toHaveBeenCalledTimes(2);
    expect(queueWrite.mock.calls[1][0]).toBe('favorites');
    expect(queueWrite.mock.calls[1][2]).toMatchObject({
      verseId: 'John_3_16',
      book: 'John',
      chapter: 3,
      verse: 16,
    });
  });
});
