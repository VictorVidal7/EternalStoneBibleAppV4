/**
 * Tests for the one-time "Marcadores" (Bookmarks) → Favoritos migration
 * that runs after the Bookmarks feature was removed (see
 * src/lib/migrations/retiredBookmarksMigration.ts for the full rationale).
 *
 * Covers:
 *  - `selectBookmarksToMigrate` (pure): dedupes against pre-existing
 *    favorites AND within the batch itself.
 *  - `migrateRetiredBookmarksToFavorites` (impure): local-only migration,
 *    the Firestore safety-net for a signed-in uid, the flag state machine
 *    ('local-only' vs 'done:<uid>', per-uid so a second account on a shared
 *    device still gets its own Firestore pass), idempotency (never
 *    re-migrates once done for that uid), and that it clears the legacy
 *    AsyncStorage store.
 *
 * Firestore is mocked at the module boundary (`@lib/sync/firestore`), same
 * idiom the codebase already uses in memoryStatsSync's own tests.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

// ---- firestore mock (same idiom as memoryStatsSync.test.ts) ----
let mockDocs: Array<{id: string; data: Record<string, unknown> | undefined}> =
  [];
const mockDelete = jest.fn(async () => {});
// R9-639 — where the bookmarks snapshot came from: offline, a one-shot
// `get()` answers from the local cache instead of throwing.
let mockBookmarksFromCache = false;
const mockGet = jest.fn(async () => ({
  metadata: {fromCache: mockBookmarksFromCache},
  docs: mockDocs.map(d => ({id: d.id, data: () => d.data})),
}));
const mockDoc = jest.fn(() => ({delete: mockDelete}));
// R9-518 — the account's favorites (`users/{uid}/favorites`), queried with
// `where('verseId', 'in', keys)`. The fake applies the filter for real: a
// query on another field, or another operator, finds nothing.
let mockFavoriteDocs: Array<{id: string; data: Record<string, unknown>}> = [];
let mockFavoritesFromCache = false;
const mockFavoritesWhere = jest.fn(
  (field: string, op: string, values: unknown[]) => ({
    get: async () => ({
      metadata: {fromCache: mockFavoritesFromCache},
      docs: mockFavoriteDocs
        .filter(
          d =>
            field === 'verseId' &&
            op === 'in' &&
            values.includes(d.data[field]),
        )
        .map(d => ({id: d.id, data: () => d.data})),
    }),
  }),
);
const mockCollection = jest.fn((path: string) =>
  path.endsWith('/favorites')
    ? {where: mockFavoritesWhere}
    : {get: mockGet, doc: mockDoc},
);
const mockFirestoreFn = jest.fn(() => ({collection: mockCollection}));
jest.mock('../src/lib/sync/firestore', () => ({
  __esModule: true,
  getFirestore: () => mockFirestoreFn,
  serverTimestamp: () => Date.now(),
  __resetFirestoreCacheForTests: () => {},
}));

// Imports AFTER the mock so the lazy firestore require captures it.
import {
  migrateRetiredBookmarksToFavorites,
  selectBookmarksToMigrate,
  bookmarkVerseKey,
  LEGACY_BOOKMARKS_STORAGE_KEY,
  BOOKMARKS_MIGRATION_FLAG_KEY,
  __resetRetiredBookmarksMigrationForTests,
  type LegacyBookmarkLike,
} from '../src/lib/migrations/retiredBookmarksMigration';
import {__resetFirestoreCacheForTests} from '../src/lib/sync/firestore';

function bookmark(over: Partial<LegacyBookmarkLike> = {}): LegacyBookmarkLike {
  return {
    id: 'bm-1',
    book: 'Genesis',
    chapter: 1,
    verse: 1,
    text: 'In the beginning',
    ...over,
  };
}

describe('selectBookmarksToMigrate (pure)', () => {
  it('returns every bookmark when nothing is already favorited', () => {
    const out = selectBookmarksToMigrate(
      [
        bookmark({id: 'a'}),
        bookmark({id: 'b', book: 'John', chapter: 3, verse: 16}),
      ],
      [],
    );
    expect(out.map(b => b.id)).toEqual(['a', 'b']);
  });

  it('skips a bookmark whose verse already has a favorite', () => {
    const existing = [bookmarkVerseKey('Genesis', 1, 1)];
    const out = selectBookmarksToMigrate([bookmark({id: 'a'})], existing);
    expect(out).toEqual([]);
  });

  it('de-dupes two bookmarks at the same verse within the same batch (keeps the first)', () => {
    const out = selectBookmarksToMigrate(
      [
        bookmark({id: 'a', text: 'first'}),
        bookmark({id: 'b', text: 'second'}), // same book/chapter/verse as 'a'
      ],
      [],
    );
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('a');
  });

  it('recognizes the same verse across version-language book names via canonicalBookName', () => {
    // "Juan" (Spanish) and "John" (English) canonicalize to the same book.
    const existing = [bookmarkVerseKey('John', 3, 16)];
    const out = selectBookmarksToMigrate(
      [bookmark({id: 'a', book: 'Juan', chapter: 3, verse: 16})],
      existing,
    );
    expect(out).toEqual([]);
  });
});

describe('migrateRetiredBookmarksToFavorites', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetRetiredBookmarksMigrationForTests();
    __resetFirestoreCacheForTests();
    mockDocs = [];
    mockDelete.mockClear();
    mockGet.mockClear();
    mockDoc.mockClear();
    mockCollection.mockClear();
    mockFavoriteDocs = [];
    mockFavoritesFromCache = false;
    mockBookmarksFromCache = false;
    mockFavoritesWhere.mockClear();
  });

  it('does nothing when there are no local bookmarks and no uid', async () => {
    const addFavorite = jest.fn().mockResolvedValue(undefined);
    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: null,
    });
    expect(addFavorite).not.toHaveBeenCalled();
    // Anonymous/no-uid run never reaches "fully done".
    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'local-only',
    );
  });

  it('migrates every local bookmark into a favorite and clears the legacy store', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([
        bookmark({id: 'bm-1', book: 'Genesis', chapter: 1, verse: 1}),
        bookmark({
          id: 'bm-2',
          book: 'John',
          chapter: 3,
          verse: 16,
          text: 'For God so loved the world',
          label: 'Sunday sermon',
        }),
      ]),
    );
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: null,
    });

    expect(addFavorite).toHaveBeenCalledTimes(2);
    expect(addFavorite).toHaveBeenCalledWith(
      {book: 'Genesis', chapter: 1, verse: 1, text: 'In the beginning'},
      'other',
      5,
      [],
      undefined,
    );
    expect(addFavorite).toHaveBeenCalledWith(
      {
        book: 'John',
        chapter: 3,
        verse: 16,
        text: 'For God so loved the world',
      },
      'other',
      5,
      [],
      'Sunday sermon',
    );
    // Legacy store cleared so it's never re-read.
    expect(await AsyncStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY)).toBeNull();
  });

  it('skips a bookmark whose verse is already favorited (no duplicate)', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([
        bookmark({id: 'bm-1', book: 'Genesis', chapter: 1, verse: 1}),
      ]),
    );
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [bookmarkVerseKey('Genesis', 1, 1)],
      addFavorite,
      uid: null,
    });

    expect(addFavorite).not.toHaveBeenCalled();
    // Still clears the legacy store — there's nothing left worth keeping it for.
    expect(await AsyncStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY)).toBeNull();
  });

  it('only runs once: a second call for the SAME uid is a no-op once the flag is "done:<uid>"', async () => {
    await AsyncStorage.setItem(BOOKMARKS_MIGRATION_FLAG_KEY, 'done:some-uid');
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([bookmark()]),
    );
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'some-uid',
    });

    expect(addFavorite).not.toHaveBeenCalled();
    // A pre-existing legacy blob is left alone once the flag says done —
    // this function should not even have looked at it.
    expect(
      await AsyncStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY),
    ).not.toBeNull();
  });

  it('shared-device fix: a DIFFERENT uid still runs its own Firestore pass even though a prior uid already reached "done"', async () => {
    // uidA already completed its migration on this device.
    await AsyncStorage.setItem(BOOKMARKS_MIGRATION_FLAG_KEY, 'done:uid-a');
    mockDocs = [
      {
        id: 'bm-remote-b',
        data: {book: 'John', chapter: 3, verse: 16, text: 'uidB verse'},
      },
    ];
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'uid-b',
    });

    // Without the fix, this would short-circuit on the stale device-global
    // 'done' flag and never look at uid-b's own Firestore bookmarks.
    expect(mockCollection).toHaveBeenCalledWith('users/uid-b/bookmarks');
    expect(addFavorite).toHaveBeenCalledWith(
      {book: 'John', chapter: 3, verse: 16, text: 'uidB verse'},
      'other',
      5,
      [],
      undefined,
    );
    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'done:uid-b',
    );
  });

  it('never re-runs for the SAME already-migrated bookmark across two calls (idempotent)', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([bookmark({id: 'bm-1'})]),
    );
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: null,
    });
    expect(addFavorite).toHaveBeenCalledTimes(1);

    // Second call: the legacy store is already empty (cleared above), so
    // even though the flag is only 'local-only' (no uid was ever seen),
    // there is nothing left to migrate.
    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [bookmarkVerseKey('Genesis', 1, 1)],
      addFavorite,
      uid: null,
    });
    expect(addFavorite).toHaveBeenCalledTimes(1);
  });

  it('leaves the flag as "local-only" (not "done") when no uid is available, so a later sign-in can retry', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([bookmark()]),
    );
    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite: jest.fn().mockResolvedValue(undefined),
      uid: null,
    });
    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'local-only',
    );
  });

  it('addFavorite failures for one bookmark do not block the others or the flag/clear steps', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([
        bookmark({id: 'bm-1', book: 'Genesis', chapter: 1, verse: 1}),
        bookmark({id: 'bm-2', book: 'John', chapter: 3, verse: 16}),
      ]),
    );
    const addFavorite = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: null,
    });

    expect(addFavorite).toHaveBeenCalledTimes(2);
    expect(await AsyncStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'local-only',
    );
  });
});

describe('migrateRetiredBookmarksToFavorites — Firestore safety-net (signed-in uid)', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetRetiredBookmarksMigrationForTests();
    __resetFirestoreCacheForTests();
    mockDocs = [];
    mockDelete.mockClear();
    mockGet.mockClear();
    mockDoc.mockClear();
    mockCollection.mockClear();
    mockFavoriteDocs = [];
    mockFavoritesFromCache = false;
    mockBookmarksFromCache = false;
    mockFavoritesWhere.mockClear();
  });

  it('pulls a bookmark that only exists in Firestore (never synced to this device), migrates it, deletes the cloud doc, and marks the flag "done"', async () => {
    mockDocs = [
      {
        id: 'bm-remote',
        data: {
          book: 'John',
          chapter: 3,
          verse: 16,
          text: 'For God so loved the world',
        },
      },
    ];
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'user-1',
    });

    expect(mockCollection).toHaveBeenCalledWith('users/user-1/bookmarks');
    expect(addFavorite).toHaveBeenCalledWith(
      {book: 'John', chapter: 3, verse: 16, text: 'For God so loved the world'},
      'other',
      5,
      [],
      undefined,
    );
    // The retired collection is cleaned up so nothing lingers in the cloud.
    expect(mockDoc).toHaveBeenCalledWith('bm-remote');
    expect(mockDelete).toHaveBeenCalledTimes(1);
    // A successful Firestore attempt with a real uid is the only way to
    // reach the PERMANENT 'done:<uid>' state, keyed to that specific uid.
    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'done:user-1',
    );
  });

  it('ignores a tombstoned (deleted: true) Firestore doc but still cleans it up', async () => {
    mockDocs = [
      {
        id: 'bm-deleted',
        data: {
          book: 'John',
          chapter: 3,
          verse: 16,
          text: 'stale',
          deleted: true,
        },
      },
    ];
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'user-1',
    });

    expect(addFavorite).not.toHaveBeenCalled();
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it('merges local + Firestore sources by id and still only migrates each verse once', async () => {
    await AsyncStorage.setItem(
      LEGACY_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([
        bookmark({id: 'bm-local', book: 'Genesis', chapter: 1, verse: 1}),
      ]),
    );
    mockDocs = [
      // Same verse as the local one, different id (e.g. re-bookmarked on
      // another device before that device's old doc got tombstoned).
      {
        id: 'bm-remote-dup',
        data: {book: 'Genesis', chapter: 1, verse: 1, text: 'dup'},
      },
      {
        id: 'bm-remote-new',
        data: {book: 'John', chapter: 3, verse: 16, text: 'new'},
      },
    ];
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'user-1',
    });

    // Genesis 1:1 only produces ONE favorite despite appearing twice.
    expect(addFavorite).toHaveBeenCalledTimes(2);
    expect(mockDelete).toHaveBeenCalledTimes(2);
  });

  it('does not reach "done" (retries next time) when the Firestore read itself fails', async () => {
    mockGet.mockRejectedValueOnce(new Error('network error'));
    const addFavorite = jest.fn().mockResolvedValue(undefined);

    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite,
      uid: 'user-1',
    });

    expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
      'local-only',
    );
  });

  // R9-639 — first launch with a session and no network, on a fresh
  // install: the one-shot `get()` does not throw, it answers from the local
  // cache, which is empty. That used to be taken as the account's answer.
  describe('R9-639 — the bookmarks snapshot comes from the cache', () => {
    const remote = {
      id: 'bm-remote',
      data: {book: 'John', chapter: 3, verse: 16, text: 'For God so loved'},
    };

    it('an empty cache is not "the account has no bookmarks": no "done", and the next launch reads and migrates them', async () => {
      const addFavorite = jest.fn().mockResolvedValue(undefined);

      // Launch 1, offline: the cache has nothing.
      mockBookmarksFromCache = true;
      mockDocs = [];
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'local-only',
      );
      expect(addFavorite).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();

      // Launch 2, online: the server has the bookmark the account kept.
      mockBookmarksFromCache = false;
      mockDocs = [remote];
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(addFavorite).toHaveBeenCalledTimes(1);
      expect(addFavorite).toHaveBeenCalledWith(
        {book: 'John', chapter: 3, verse: 16, text: 'For God so loved'},
        'other',
        5,
        [],
        undefined,
      );
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'done:user-1',
      );
    });

    it('nothing is migrated or deleted in the cloud from a cached copy, even one the device already favorited', async () => {
      // The cached doc duplicates a favorite of this device, so the favorites
      // check (R9-518) is never asked: nothing else stops the cloud delete.
      mockBookmarksFromCache = true;
      mockDocs = [remote];
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [bookmarkVerseKey('John', 3, 16)],
        addFavorite,
        uid: 'user-1',
      });
      expect(addFavorite).not.toHaveBeenCalled();
      expect(mockDoc).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'local-only',
      );
    });

    // R9-671 (639-C) — the case above never reaches the collection: the
    // device already favorited the verse, so it is filtered out either way.
    // Here the cached doc is NEW to the device and the account's favorites
    // answer from the server: only "nothing is collected from a cached copy"
    // stops it from becoming a favorite (a stale cache can hold a bookmark
    // the account already migrated and the user then removed).
    it('a cached bookmark the device does not have is not collected: no favorite, no check, no cloud delete', async () => {
      mockBookmarksFromCache = true;
      mockDocs = [remote];
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(addFavorite).not.toHaveBeenCalled();
      expect(mockFavoritesWhere).not.toHaveBeenCalled();
      expect(mockDoc).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'local-only',
      );
    });

    it('control: the same empty answer FROM THE SERVER does reach "done"', async () => {
      mockDocs = [];
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite: jest.fn().mockResolvedValue(undefined),
        uid: 'user-1',
      });
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'done:user-1',
      );
    });
  });

  it('does not touch Firestore at all for an anonymous/signed-out caller (uid omitted)', async () => {
    await migrateRetiredBookmarksToFavorites({
      existingFavoriteVerseKeys: [],
      addFavorite: jest.fn().mockResolvedValue(undefined),
      uid: null,
    });
    expect(mockCollection).not.toHaveBeenCalled();
  });

  // R9-518 — a fresh install signing in: the caller's favorites are still
  // empty (the engine pulls them later), but the account already has a
  // favorite at the bookmark's verse.
  describe('R9-518 — the account already favorited the verse', () => {
    beforeEach(() => {
      mockDocs = [
        {
          id: 'bm-remote',
          data: {book: 'John', chapter: 3, verse: 16, text: 'For God so loved'},
        },
        {
          id: 'bm-remote-2',
          data: {
            book: 'Genesis',
            chapter: 1,
            verse: 1,
            text: 'In the beginning',
          },
        },
      ];
      mockFavoriteDocs = [
        {id: 'fav_original', data: {verseId: 'John_3_16', book: 'John'}},
      ];
    });

    it('does not create a second favorite for it; migrates the rest and finishes', async () => {
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(mockCollection).toHaveBeenCalledWith('users/user-1/favorites');
      expect(addFavorite).toHaveBeenCalledTimes(1);
      expect(addFavorite.mock.calls[0][0]).toMatchObject({
        book: 'Genesis',
        chapter: 1,
        verse: 1,
      });
      expect(mockDelete).toHaveBeenCalledTimes(2);
      expect(await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY)).toBe(
        'done:user-1',
      );
    });

    it('a tombstoned account favorite does not count', async () => {
      mockFavoriteDocs = [
        {id: 'fav_original', data: {verseId: 'John_3_16', deleted: true}},
      ];
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(addFavorite).toHaveBeenCalledTimes(2);
    });

    it('a check served from the cache writes, clears and flags nothing (retries next launch)', async () => {
      mockFavoritesFromCache = true;
      await AsyncStorage.setItem(
        LEGACY_BOOKMARKS_STORAGE_KEY,
        JSON.stringify([bookmark({id: 'local-1'})]),
      );
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(addFavorite).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(
        await AsyncStorage.getItem(LEGACY_BOOKMARKS_STORAGE_KEY),
      ).not.toBeNull();
      expect(
        await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY),
      ).toBeNull();
    });

    it('a failed check does the same', async () => {
      mockFavoritesWhere.mockImplementationOnce(() => {
        throw new Error('unavailable');
      });
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(addFavorite).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(
        await AsyncStorage.getItem(BOOKMARKS_MIGRATION_FLAG_KEY),
      ).toBeNull();
    });

    it('asks in batches of at most 10 verses', async () => {
      mockDocs = Array.from({length: 23}, (_, i) => ({
        id: 'bm-' + i,
        data: {book: 'Psalms', chapter: 119, verse: i + 1, text: 'v'},
      }));
      mockFavoriteDocs = [{id: 'fav_x', data: {verseId: 'Psalms_119_23'}}];
      const addFavorite = jest.fn().mockResolvedValue(undefined);
      await migrateRetiredBookmarksToFavorites({
        existingFavoriteVerseKeys: [],
        addFavorite,
        uid: 'user-1',
      });
      expect(mockFavoritesWhere).toHaveBeenCalledTimes(3);
      for (const call of mockFavoritesWhere.mock.calls) {
        expect((call[2] as unknown[]).length).toBeLessThanOrEqual(10);
      }
      expect(addFavorite).toHaveBeenCalledTimes(22);
    });
  });
});
