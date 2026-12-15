/**
 * 💙 FAVORITES CONTEXT
 * Sistema de versículos favoritos con categorías y ratings
 * Creado para la gloria de Dios Todopoderoso
 *
 * Features:
 * - Favoritos con categorías
 * - Sistema de rating (1-5 estrellas)
 * - Tags personalizados
 * - Búsqueda y filtrado
 * - Persistencia en SQLite
 */

import {
  createContext,
  useState,
  useContext,
  useEffect,
  useRef,
  ReactNode,
  FC,
  type SetStateAction,
} from 'react';
import bibleDB from '../lib/database';
import {logger} from '../lib/utils/logger';
import {BibleVerse} from '../types/bible';
import {canonicalBookName} from '../constants/bible';
import {useServices} from './ServicesContext';
import {
  getSyncEngine,
  nullifyUndefined,
  type SyncAdapter,
  type SyncEntity,
} from '../lib/sync';
import {useSyncEngineOptional} from './SyncEngineContext';
import {subscribeBackupRestored} from '../lib/backup/restoreSignal';
import {normalizeCollectionName} from '../features/collections/collections';
import {truncateVerse} from '../features/collections/collectionCard';

type FavoriteSourceVerse = Pick<
  BibleVerse,
  'book' | 'chapter' | 'verse' | 'text'
> &
  Partial<Pick<BibleVerse, 'id' | 'bookNumber' | 'version'>>;

/**
 * The favorite categories, in the order the app offers them. The one list:
 * the type below is derived from it, and «Combinar» in Conflictos offers it
 * (R9-727).
 */
export const FAVORITE_CATEGORIES = [
  'promise',
  'prayer',
  'wisdom',
  'encouragement',
  'worship',
  'other',
] as const;

export type FavoriteCategory = (typeof FAVORITE_CATEGORIES)[number];

export interface Favorite {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: FavoriteCategory;
  rating: 1 | 2 | 3 | 4 | 5;
  tags: string[];
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export interface FavoritesContextType {
  favorites: Favorite[];
  loading: boolean;
  addFavorite: (
    verse: FavoriteSourceVerse,
    category: FavoriteCategory,
    rating?: number,
    tags?: string[],
    note?: string,
  ) => Promise<void>;
  removeFavorite: (id: string) => Promise<void>;
  updateFavorite: (
    id: string,
    updates: Partial<Omit<Favorite, 'id' | 'verseId' | 'createdAt'>>,
  ) => Promise<void>;
  isFavorite: (book: string, chapter: number, verse: number) => boolean;
  getFavoritesByCategory: (category: FavoriteCategory) => Favorite[];
  getFavoritesByRating: (rating: number) => Favorite[];
  searchFavorites: (query: string) => Favorite[];
  refreshFavorites: () => Promise<void>;
}

const FavoritesContext = createContext<FavoritesContextType | undefined>(
  undefined,
);

/** Build the Firestore payload for a favorite. Strips React-only
 *  fields and ensures `updatedAt` is present. `nullifyUndefined` turns an
 *  absent `note` into an explicit `null`: Firestore rejects `undefined`
 *  field values, so a note-less favorite failed every push (8 retries →
 *  dropped) and NEVER synced before (live-caught S77) — and sending
 *  `null` rather than omitting the key is what lets a CLEARED note
 *  actually overwrite the server copy under `pushOne`'s `{merge: true}`
 *  (R9-50's root; see sync/sanitize.ts). */
function favoriteToRemote(
  f: Favorite,
): SyncEntity<Omit<Favorite, 'updatedAt'>> {
  return nullifyUndefined({
    id: f.id,
    verseId: f.verseId,
    book: f.book,
    chapter: f.chapter,
    verse: f.verse,
    text: f.text,
    category: f.category,
    rating: f.rating,
    tags: f.tags,
    note: f.note,
    createdAt: f.createdAt,
    updatedAt: f.updatedAt,
  });
}

/**
 * R9-658 — what removing this favorite takes with it that the user wrote:
 * its note (a migrated bookmark's label, which no screen shows) and its
 * collections (its tags). The two lines a remove confirm adds, or `null`
 * when there is neither: then the heart removes in one tap. The category is
 * not counted: every favorite has one (`other`, `worship`).
 */
export function favoriteRemovalLosses(
  fav: Pick<Favorite, 'note' | 'tags'>,
  tf: {deleteLosesNote: string; deleteLosesCollections: string},
): string | null {
  const parts: string[] = [];
  const note = fav.note?.trim();
  if (note) {
    parts.push(tf.deleteLosesNote.replace('{{note}}', truncateVerse(note, 80)));
  }
  const collections = (fav.tags ?? [])
    .map(normalizeCollectionName)
    .filter(Boolean);
  if (collections.length > 0) {
    parts.push(
      tf.deleteLosesCollections.replace(
        '{{collections}}',
        collections.join(', '),
      ),
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

export const FavoritesProvider: FC<{children: ReactNode}> = ({children}) => {
  const [favorites, setFavoritesState] = useState<Favorite[]>([]);
  // R9-717 — the list as the NEXT render will have it: every `setFavorites`
  // below applies its update here at once, and passes the same update on to
  // React. Unlike `favoritesRef`, it does not wait for a render, so it has a
  // favorite added a moment ago, the previous edit of one, a remote change,
  // and no favorite removed since. Only `updateFavorite` reads it, when the
  // read of SQLite for sync fails.
  const latestFavorites = useRef<Favorite[]>([]);
  // R9-907 — bumped by every change to the list made after its row was
  // written (add, remove, edit, a remote change), never by a load. A load
  // whose read crossed one re-reads, see `loadFavorites`.
  const changeCount = useRef(0);
  const applyFavorites = useRef((next: SetStateAction<Favorite[]>) => {
    latestFavorites.current =
      typeof next === 'function' ? next(latestFavorites.current) : next;
    setFavoritesState(next);
  }).current;
  // R9-915 — while a load is in flight, each change with its count, so a load
  // whose read again fails can replay onto its last good read the changes
  // that crossed it (see the catch of `loadFavorites`). `loadsApplied` counts
  // the loads that set the list.
  const loadsInFlight = useRef(0);
  const changesDuringLoad = useRef<[number, SetStateAction<Favorite[]>][]>([]);
  const loadsApplied = useRef(0);
  const setFavorites = useRef((next: SetStateAction<Favorite[]>) => {
    changeCount.current += 1;
    if (loadsInFlight.current > 0) {
      changesDuringLoad.current.push([changeCount.current, next]);
    }
    applyFavorites(next);
  }).current;
  const [loading, setLoading] = useState(true);
  const {achievementService} = useServices();
  const syncCtx = useSyncEngineOptional();
  // Sprint 45 — depend on the STABLE engine instance, not the context
  // value: the context value changes identity on every engine state
  // update, so a `[syncCtx]` dep made the adapter re-register on every
  // sync tick → onSnapshot churn (a tight re-subscribe loop). The engine
  // ref is created once, so registering once is correct (the adapter
  // reads SQLite and a ref, never the effect closure).
  const syncEngine = syncCtx?.engine ?? null;

  // The favorites as of the last render, for the reads that run outside
  // render (the tombstone of `removeFavorite`). It is copied after each
  // render, so it lags SQLite until then; `getLocal` and `pullAllLocal` read
  // the rows instead (R9-210, R9-214).
  const favoritesRef = useRef<Favorite[]>([]);
  // R9-466 — the verses (`verseId`) being saved right now. A double tap on a
  // heart calls `addFavorite` twice from the same render, and its duplicate
  // check reads the `favorites` of that render: both passed and the verse was
  // saved twice. A verse leaves the set when its save fails, or once the new
  // favorite has rendered (`savedAwaitingRender`): until then a tap from an
  // older render still has a `favorites` without it. Not a UNIQUE index on
  // the table (decided in session 194): that migration would silently drop a
  // remote favorite with the same verse.
  const savingVerseIds = useRef(new Set<string>());
  const savedAwaitingRender = useRef<string[]>([]);
  useEffect(() => {
    favoritesRef.current = favorites;
    for (const verseId of savedAwaitingRender.current) {
      savingVerseIds.current.delete(verseId);
    }
    savedAwaitingRender.current = [];
  }, [favorites]);

  useEffect(() => {
    loadFavorites();
  }, []);

  // R9-117 — an import rewrites the favorites table directly. Without a
  // re-read the screens keep the pre-import copy (an edited note, a rating)
  // until the app restarts, and the deletion tombstone reads that copy.
  useEffect(() => subscribeBackupRestored(() => void loadFavorites()), []);

  // Register the sync adapter once the engine is mounted. The engine
  // calls applyRemoteUpsert/Delete with the local-write suppress flag
  // on, so the setFavorites calls below do NOT bounce back as a push.
  useEffect(() => {
    if (!syncEngine) return;
    const adapter: SyncAdapter<Omit<Favorite, 'updatedAt'>> = {
      collection: 'favorites',
      // R9-210 — the row as it is in SQLite now, never `favoritesRef`. Every
      // write here lands in the row before it is queued, and the ref only
      // catches up in the effect after the next render: keepMine read the
      // copy from before an edit made in that gap, wrote it back to the row,
      // replaced the edit in the queue with it and pushed it. And until the
      // first load ends the ref is empty, so a remote copy OLDER than the row
      // was applied over it as if the favorite did not exist here (R9-133).
      // `initialize()` first, as notes do: a read during the cold start waits
      // for the database instead of throwing. Not wrapped in a catch that
      // returns `null` (R9-46): a failed read is not "absent".
      async getLocal(id) {
        await bibleDB.initialize();
        const row = await bibleDB.getFavoriteById(id);
        return row ? favoriteToRemote(row) : null;
      },
      async applyRemoteUpsert(id, data) {
        const incoming: Favorite = {
          id,
          verseId: data.verseId,
          book: data.book,
          chapter: data.chapter,
          verse: data.verse,
          text: data.text,
          category: data.category,
          rating: data.rating,
          tags: Array.isArray(data.tags) ? data.tags : [],
          note: data.note,
          createdAt:
            typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
          updatedAt:
            typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        };
        try {
          await bibleDB.initialize();
          // INSERT OR REPLACE so an inbound update for an existing id
          // overwrites rather than throwing a UNIQUE violation.
          await bibleDB.executeSql(
            `INSERT OR REPLACE INTO favorites
             (id, verse_id, book_name, chapter, verse, text, category, rating, tags, note, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              incoming.id,
              incoming.verseId,
              incoming.book,
              incoming.chapter,
              incoming.verse,
              incoming.text,
              incoming.category,
              incoming.rating,
              JSON.stringify(incoming.tags),
              incoming.note ?? null,
              incoming.createdAt,
              incoming.updatedAt,
            ],
          );
        } catch (err) {
          logger.error(
            'favorites adapter: applyRemoteUpsert DB write failed',
            err instanceof Error ? err : new Error(String(err)),
            {component: 'FavoritesContext', id},
          );
          // R9-128 — rethrown: resolved, the engine counted the change as
          // applied and moved the cursor past it, so it never came back.
          throw err;
        }
        // Mirror into React state so the screen rerenders immediately.
        setFavorites(prev => {
          const idx = prev.findIndex(f => f.id === id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = incoming;
            return next;
          }
          return [incoming, ...prev];
        });
      },
      // R9-128 — a failed delete rethrows and leaves the screen alone. It
      // used to resolve (the engine moved the cursor past it) and still drop
      // the favorite from the screen while its row stayed in SQLite, so it
      // came back on the next load and never left again. `initialize()`
      // first, as the upsert does: the engine calls this without `getLocal`
      // for a doc deleted for real.
      async applyRemoteDelete(id) {
        try {
          await bibleDB.initialize();
          await bibleDB.removeFavorite(id);
        } catch (err) {
          logger.warn('favorites adapter: applyRemoteDelete DB failed', {
            component: 'FavoritesContext',
            id,
            error: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
        setFavorites(prev => prev.filter(f => f.id !== id));
      },
      // R9-214 — the rows in SQLite too, like `getLocal`: until the first
      // load ends the ref is empty, and the first bulk push of a cold start
      // queued nothing and still marked the account as pushed. Both callers
      // log a failed read.
      async pullAllLocal() {
        await bibleDB.initialize();
        const rows = await bibleDB.getFavorites();
        return rows.map(f => ({
          id: f.id,
          data: favoriteToRemote(f),
        }));
      },
      // Sprint 43 — user-editable fields. verseId/text/book/chapter/verse
      // are immutable identity, so we ignore them for conflict detection.
      getMaterialFields() {
        return ['note', 'category', 'rating', 'tags'] as const;
      },
    };
    syncEngine.register(adapter);
    return () => {
      syncEngine.unregister('favorites');
    };
  }, [syncEngine]);

  /**
   * Carga los favoritos desde la base de datos
   */
  async function loadFavorites(): Promise<void> {
    loadsInFlight.current += 1;
    const appliedBefore = loadsApplied.current;
    let good: Favorite[] | null = null;
    let goodSeen = 0;
    try {
      await bibleDB.initialize();
      // R9-907 — a change applied while the read was in flight may be
      // missing from it (a removed favorite came back on screen, a new one
      // or an edit vanished): read again until no change crossed the read.
      let seen: number;
      let data: Favorite[];
      do {
        seen = changeCount.current;
        data = await bibleDB.getFavorites();
        good = data;
        goodSeen = seen;
      } while (seen !== changeCount.current);
      loadsApplied.current += 1;
      applyFavorites(data);
      setLoading(false);

      logger.info('Favorites loaded successfully', {
        component: 'FavoritesContext',
        count: data.length,
      });
    } catch (error) {
      logger.error('Error loading favorites', error as Error, {
        component: 'FavoritesContext',
      });
      // R9-915 — a read again failed after a good read: the list it left
      // lacked that read (a favorite with its row and no heart). The good
      // read plus the changes that crossed it is the list. Sound because
      // every `setFavorites` writes its row first and passes an updater that
      // gives the same list applied twice (the add filters its id). Not if
      // another load set the list meanwhile: its read may be newer.
      if (good && loadsApplied.current === appliedBefore) {
        let list: Favorite[] = good;
        for (const [count, next] of changesDuringLoad.current) {
          if (count > goodSeen) {
            list = typeof next === 'function' ? next(list) : next;
          }
        }
        loadsApplied.current += 1;
        applyFavorites(list);
      }
      setLoading(false);
    } finally {
      loadsInFlight.current -= 1;
      if (loadsInFlight.current === 0) changesDuringLoad.current = [];
    }
  }

  /**
   * Añade un versículo a favoritos
   */
  async function addFavorite(
    verse: FavoriteSourceVerse,
    category: FavoriteCategory = 'other',
    rating: number = 5,
    tags: string[] = [],
    note?: string,
  ): Promise<void> {
    let savingVerseId: string | null = null;
    try {
      // Canonicalize the book identity so a verse is keyed the same way no
      // matter how the user got here (RVR1960 "Génesis" vs KJV "Genesis" vs a
      // book-grid/deep-link name) — see canonicalBookName. The Firestore doc
      // id is `favorite.id` (random), so this never disturbs sync.
      const book = canonicalBookName(verse.book);
      const verseId = `${book}_${verse.chapter}_${verse.verse}`;

      // Verificar si ya existe (o si se está guardando: R9-466)
      const existing = favorites.find(f => f.verseId === verseId);
      if (existing || savingVerseIds.current.has(verseId)) {
        logger.warn('Favorite already exists', {
          component: 'FavoritesContext',
          verseId,
        });
        return;
      }
      savingVerseIds.current.add(verseId);
      savingVerseId = verseId;

      const favorite: Favorite = {
        id: `fav_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        verseId,
        book,
        chapter: verse.chapter,
        verse: verse.verse,
        text: verse.text,
        category,
        rating: Math.min(5, Math.max(1, rating)) as 1 | 2 | 3 | 4 | 5,
        tags,
        note,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      // R9-205 — see `SyncEngine.intend`.
      await getSyncEngine()?.intend('favorites', favorite.id);
      await bibleDB.addFavorite(favorite);
      if (achievementService) {
        try {
          await achievementService.trackBookmark();
        } catch (error) {
          logger.warn('Error tracking favorite', {
            component: 'FavoritesContext',
            error,
          });
        }
      }
      // R9-907 — a load that ended during `trackBookmark` already has it.
      setFavorites(prev => [
        favorite,
        ...prev.filter(f => f.id !== favorite.id),
      ]);
      savedAwaitingRender.current.push(verseId);
      savingVerseId = null;
      getSyncEngine()?.queueWrite(
        'favorites',
        favorite.id,
        favoriteToRemote(favorite),
      );

      logger.info('Favorite added successfully', {
        component: 'FavoritesContext',
        verseId,
        category,
        rating,
      });
    } catch (error) {
      if (savingVerseId) savingVerseIds.current.delete(savingVerseId);
      logger.error('Error adding favorite', error as Error, {
        component: 'FavoritesContext',
      });
      throw error;
    }
  }

  /**
   * Elimina un favorito
   */
  async function removeFavorite(id: string): Promise<void> {
    try {
      // Snapshot the doc BEFORE removing so the tombstone written to
      // Firestore carries the verse identity (useful for S43 conflict
      // UI and so the other device can show "X removed Genesis 1:1").
      const lastKnown = favoritesRef.current.find(f => f.id === id);
      // R9-205 — see `SyncEngine.intend`.
      await getSyncEngine()?.intend('favorites', id, true);
      await bibleDB.removeFavorite(id);
      setFavorites(prev => prev.filter(f => f.id !== id));
      getSyncEngine()?.queueDelete(
        'favorites',
        id,
        lastKnown ? favoriteToRemote(lastKnown) : undefined,
      );

      logger.info('Favorite removed successfully', {
        component: 'FavoritesContext',
        id,
      });
    } catch (error) {
      logger.error('Error removing favorite', error as Error, {
        component: 'FavoritesContext',
        id,
      });
      throw error;
    }
  }

  /**
   * Actualiza un favorito
   */
  async function updateFavorite(
    id: string,
    updates: Partial<Omit<Favorite, 'id' | 'verseId' | 'createdAt'>>,
  ): Promise<void> {
    try {
      const now = Date.now();

      // R9-205 — see `SyncEngine.intend`.
      await getSyncEngine()?.intend('favorites', id);
      // R9-126 (S230) — the clock of the edit is the one the row got: the one
      // after the copy it replaces (`bibleDB.updateFavorite`), which is not
      // `now` when that copy's clock is not behind it (another device's runs
      // ahead; or the edit before this one took the same `now`). The state
      // below takes it, and the payload is read from the row: one clock in
      // the three. (`?? now`: no row had that id, and nothing was written.)
      const stamp = await bibleDB.updateFavorite(id, {
        ...updates,
        updatedAt: now,
      });
      const updatedData = {
        ...updates,
        updatedAt: stamp ?? now,
      };

      setFavorites(prev =>
        prev.map(f => (f.id === id ? {...f, ...updatedData} : f)),
      );
      // R9-102 — the payload comes from the row just written, never from
      // inside the updater above. This used to assign a variable IN the
      // updater and queue only if it came back set, but React runs an updater
      // on the spot only when the fiber has no pending work; otherwise it runs
      // on the next render, and here the variable was still `undefined`. The
      // edit showed on screen and never reached the queue. React state (or a
      // ref copied from it) would also miss a favorite added a moment ago, or
      // the previous edit of this one, if neither has rendered yet; SQLite has
      // both. Payloads are complete rows, since `pushOne` merges.
      // R9-717 — the UPDATE above already landed and the state shows it: a
      // failure from here on is logged, not thrown. Rejecting made callers
      // say «No se pudo guardar el cambio» about a change that was saved.
      let written: Favorite | null;
      let readFailed = false;
      try {
        written = await bibleDB.getFavoriteById(id);
      } catch (error) {
        readFailed = true;
        logger.error(
          'Favorite saved, but the read for sync failed',
          error as Error,
          {component: 'FavoritesContext', id},
        );
        // The edit is in SQLite, so it is queued all the same: nothing else
        // would ever send it (the user sees it saved and does not retry).
        // From `latestFavorites`, not `favoritesRef`: the ref lags until the
        // next render (see R9-102 above), and a stale field sent with this
        // `updatedAt` would undo the previous edit everywhere, or bring back
        // a favorite removed a moment ago. Gone from the list: nothing queued.
        const known = latestFavorites.current.find(f => f.id === id);
        written = known ? {...known, ...updatedData} : null;
      }
      // R9-867 — no row: the favorite was deleted while this edit waited
      // (its delete went first, R9-843), so the UPDATE touched nothing and
      // the edit is lost. Resolving said it was saved; the callers now show
      // their «could not save» (decided by Victor in session 213: block and
      // tell). Not when the read failed: then the row may well be there.
      if (!written && !readFailed) {
        throw new Error('Favorite not found: it was deleted before the edit');
      }
      try {
        if (written) {
          getSyncEngine()?.queueWrite(
            'favorites',
            id,
            favoriteToRemote(written),
          );
        }
      } catch (error) {
        logger.error('Favorite saved, but not queued', error as Error, {
          component: 'FavoritesContext',
          id,
        });
        return;
      }
      if (readFailed) return;

      logger.info('Favorite updated successfully', {
        component: 'FavoritesContext',
        id,
      });
    } catch (error) {
      logger.error('Error updating favorite', error as Error, {
        component: 'FavoritesContext',
        id,
      });
      throw error;
    }
  }

  /**
   * Verifica si un versículo es favorito
   */
  function isFavorite(book: string, chapter: number, verse: number): boolean {
    // Compare on the canonical book identity so a favorite is recognized
    // regardless of the name the caller passes ("Génesis"/"Genesis"/…).
    const canonical = canonicalBookName(book);
    return favorites.some(
      f =>
        canonicalBookName(f.book) === canonical &&
        f.chapter === chapter &&
        f.verse === verse,
    );
  }

  /**
   * Obtiene favoritos por categoría
   */
  function getFavoritesByCategory(category: FavoriteCategory): Favorite[] {
    return favorites.filter(f => f.category === category);
  }

  /**
   * Obtiene favoritos por rating
   */
  function getFavoritesByRating(rating: number): Favorite[] {
    return favorites.filter(f => f.rating === rating);
  }

  /**
   * Busca en favoritos
   */
  function searchFavorites(query: string): Favorite[] {
    const lowerQuery = query.toLowerCase();
    return favorites.filter(
      f =>
        f.text.toLowerCase().includes(lowerQuery) ||
        f.book.toLowerCase().includes(lowerQuery) ||
        f.tags.some(tag => tag.toLowerCase().includes(lowerQuery)) ||
        f.note?.toLowerCase().includes(lowerQuery),
    );
  }

  /**
   * Recarga los favoritos
   */
  async function refreshFavorites(): Promise<void> {
    await loadFavorites();
  }

  const value: FavoritesContextType = {
    favorites,
    loading,
    addFavorite,
    removeFavorite,
    updateFavorite,
    isFavorite,
    getFavoritesByCategory,
    getFavoritesByRating,
    searchFavorites,
    refreshFavorites,
  };

  return (
    <FavoritesContext.Provider value={value}>
      {children}
    </FavoritesContext.Provider>
  );
};

/**
 * Hook para usar el contexto de favoritos
 */
export const useFavorites = (): FavoritesContextType => {
  const context = useContext(FavoritesContext);
  if (context === undefined) {
    throw new Error('useFavorites must be used within a FavoritesProvider');
  }
  return context;
};

export default FavoritesContext;
