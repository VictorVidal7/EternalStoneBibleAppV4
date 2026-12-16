/**
 * Servicio de Gestión de Resaltados
 * Maneja todas las operaciones CRUD para highlights en la base de datos
 */

import {BibleDatabase} from '../database';
import {Highlight, HighlightColor, HighlightCategory} from './index';
import {getSyncEngine} from '../sync/instance';
import {nextUserStamp} from '../sync/userStamp';

/** R9-885 — a verse's place in its chain, taken at a tap (`holdVerseTurn`). */
export interface VerseTurnHold {
  readonly verseId: string;
  /** R9-898 — with a gallery edit of the verse ahead of the hold (`updateHighlight`,
   *  the one step that writes a note or a category): resolves once those
   *  are done, so a read made after it sees what they wrote. Absent with
   *  none. */
  readonly ready?: Promise<void>;
  /** Runs `step` in the held place (for `clearHighlight`); once the place
   *  is used or released, in a new place, as any tap. */
  run(step: () => Promise<void>): Promise<void>;
  /** Gives the place up, unused. Nothing once it is used. */
  release(): void;
}

export class HighlightService {
  private db: BibleDatabase;

  constructor(database: BibleDatabase) {
    this.db = database;
  }

  /**
   * Inicializa las tablas de highlights en la base de datos
   */
  async initialize(): Promise<void> {
    // Ejecutar cada sentencia SQL por separado
    const db = await this.db.getDatabase();

    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS highlights (
        id TEXT PRIMARY KEY,
        verse_id TEXT NOT NULL,
        book_id TEXT NOT NULL,
        chapter INTEGER NOT NULL,
        verse INTEGER NOT NULL,
        color TEXT NOT NULL,
        category TEXT,
        note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(verse_id)
      )
    `);

    await db.execAsync(
      'CREATE INDEX IF NOT EXISTS idx_highlights_verse ON highlights(verse_id)',
    );
    await db.execAsync(
      'CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id)',
    );
    await db.execAsync(
      'CREATE INDEX IF NOT EXISTS idx_highlights_category ON highlights(category)',
    );
    await db.execAsync(
      'CREATE INDEX IF NOT EXISTS idx_highlights_color ON highlights(color)',
    );
  }

  /**
   * Crea o actualiza un resaltado
   */
  async addHighlight(
    verseId: string,
    bookId: string,
    chapter: number,
    verse: number,
    color: HighlightColor,
    category?: HighlightCategory,
    note?: string,
  ): Promise<Highlight> {
    const now = Date.now();
    const id = `highlight_${verseId}_${now}`;

    const highlight: Highlight = {
      id,
      verseId,
      bookId,
      chapter,
      verse,
      color,
      category,
      note,
      createdAt: now,
      updatedAt: now,
    };

    const sql = `
      INSERT OR REPLACE INTO highlights
      (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    // R9-205 — see `SyncEngine.intend`.
    await getSyncEngine()?.intend('highlights', verseId);
    await this.db.executeSql(sql, [
      id,
      verseId,
      bookId,
      chapter,
      verse,
      color,
      category || null,
      note || null,
      now,
      now,
    ]);

    return highlight;
  }

  /**
   * Actualiza un resaltado existente.
   *
   * Tri-state per field (R9-50): `undefined` means "leave this column
   * alone", `null` (or `''` for the note) means "the user CLEARED it —
   * write NULL". R9-904 — but for the colour: one not passed is written
   * with the colour read in the step (see `updateInTurn`); the category
   * and the note not passed are left alone. R9-905 — `created_at` is
   * written too, always with the one read in the step. Before this distinction existed the caller had no way to
   * express a clear at all: the editor mapped an emptied field to
   * `undefined`, the `!== undefined` guard dropped it from the `SET`, and
   * removing a highlight's note was a complete no-op that still toasted
   * "Guardado" and reappeared intact on the next focus.
   *
   * Returns the updated highlight so the caller can hand the exact same
   * entity — with the `updated_at` this method actually wrote, not a second
   * `Date.now()` — straight to `queueWrite`.
   *
   * R9-891 — the gallery's edit runs in the verse's step (`inVerseTurn`), as
   * the reader's taps do, and hands what it wrote to `queue` inside it. It
   * read the row before `intend`, whose turn may wait for an earlier tap of
   * the verse in the reader, and queued after it was back, outside the
   * chain: what it did not set (the colour) came from the row before that
   * tap, and went up with this call's clock over the reader's newer one
   * (the store kept the reader's colour, the cloud the old one, with the
   * same clock, for good); after a ✕ tapped first, the UPDATE found no row
   * and the payload revived the highlight in the cloud only; and a reader's
   * step could queue between this one's read and its `queueWrite`. Now
   * `intend` is asked at the call and the place taken at the call; the row
   * is read in the step, once the earlier steps of the verse are done and
   * the turn is back: what the call did not set comes from that row, and
   * with none it rejects, as before. An UPDATE that changed no row (a delete
   * outside the chain, the sync adapter's, ran in between) rejects too: its
   * payload would revive the highlight in the cloud only. The row is not
   * read again after the UPDATE: that read answered after a delete outside
   * the chain had queued, and the edit queued after the tombstone (measured
   * with `s211-r9-843-orden-toques`). There is no deadline, as in every step
   * of the chain: a statement of an earlier step that never comes back
   * holds this one too.
   */
  updateHighlight(
    verseId: string,
    updates: {
      color?: HighlightColor;
      category?: HighlightCategory | null;
      note?: string | null;
    },
    queue?: (saved: Highlight) => void,
  ): Promise<Highlight> {
    // R9-205 — see `SyncEngine.intend`. R9-866 — the clock is taken once it
    // is back: taken at the call, an edit that waited for its turn (R9-843)
    // went up with a clock older than the delete before it. A turn that
    // rejects early: see `setHighlightColor`. R9-899 — an edit that
    // rejects with no row (below) takes its intention back (`withdraw`).
    const intent = getSyncEngine()?.intendOrWithdraw('highlights', verseId);
    const turn = intent?.turn;
    void turn?.catch(() => undefined);
    const run = this.inVerseTurn(verseId, async () => {
      await turn;
      return this.updateInTurn(verseId, updates, queue, intent?.withdraw);
    });
    // R9-898 — see `VerseTurnHold.ready`.
    const done = run.then(
      () => undefined,
      () => undefined,
    );
    const ahead = this.editsAhead.get(verseId) ?? new Set<Promise<void>>();
    this.editsAhead.set(verseId, ahead);
    ahead.add(done);
    void done.then(() => {
      ahead.delete(done);
      if (ahead.size === 0 && this.editsAhead.get(verseId) === ahead) {
        this.editsAhead.delete(verseId);
      }
    });
    return run;
  }

  /** R9-891 — the step of `updateHighlight`, in the verse's turn. */
  private async updateInTurn(
    verseId: string,
    updates: {
      color?: HighlightColor;
      category?: HighlightCategory | null;
      note?: string | null;
    },
    queue?: (saved: Highlight) => void,
    withdraw?: () => void,
  ): Promise<Highlight> {
    const existing = await this.getHighlightByVerse(verseId);
    if (!existing) {
      // R9-899 — nothing was written: the write its intention announced
      // will not come.
      withdraw?.();
      throw new Error(`Highlight not found for verse: ${verseId}`);
    }
    // R9-126 (S230) — the clock of an edit comes after the one of the row it
    // replaces (`nextUpdatedAt`), read in this step. With `Date.now()` alone,
    // an edit over a copy another device wrote with its clock ahead (or made
    // after this device's clock went back) carried an older clock than the
    // copy: the other device ignored it, and the server's LWW rule would
    // refuse it. The row and what is queued (`saved`) take this one value.
    // R9-943 (S233) — and after the newest clock the sync engine knows of
    // the doc (`nextUserStamp`): with the doc's conflict waiting, «theirs»
    // can be ahead of the row («mine»), and the edit went up below it.
    const stamp = nextUserStamp('highlights', verseId, existing.updatedAt);
    const fields: string[] = [];
    const values: any[] = [];

    if (updates.color !== undefined) {
      fields.push('color = ?');
      values.push(updates.color);
    }
    if (updates.category !== undefined) {
      fields.push('category = ?');
      values.push(updates.category || null);
    }
    if (updates.note !== undefined) {
      fields.push('note = ?');
      values.push(updates.note || null);
    }
    // A copy of the cloud the sync adapter applied between the read above
    // and this UPDATE (it does not wait for the verse's chain) changed the
    // colour of the row under this edit: the store kept the copy's colour
    // and the cloud got the one read here, with the same clock, for good.
    // R9-904 — the colour read goes in the row too, so the row's colour,
    // note, category and clock are what is queued (the gallery sets the note
    // and the category): the edit wins those, as when the copy lands just
    // after the UPDATE.
    if (updates.color === undefined) {
      fields.push('color = ?');
      values.push(existing.color);
    }
    // R9-905 — the same with the creation date: such a copy with another
    // `created_at` left the store with the copy's and the cloud with the one
    // read here (`saved` below carries it). The one read goes in the row too.
    fields.push('created_at = ?');
    values.push(existing.createdAt);

    fields.push('updated_at = ?');
    values.push(stamp);

    const sql = `UPDATE highlights SET ${fields.join(', ')} WHERE verse_id = ?`;
    values.push(verseId);

    const result = await this.db.executeSql(sql, values);
    if ((result as {changes?: number} | undefined)?.changes === 0) {
      withdraw?.();
      throw new Error(`Highlight not found for verse: ${verseId}`);
    }

    const saved: Highlight = {
      ...existing,
      color: updates.color ?? existing.color,
      category:
        updates.category === undefined
          ? existing.category
          : (updates.category ?? undefined),
      note:
        updates.note === undefined ? existing.note : updates.note || undefined,
      updatedAt: stamp,
    };
    queue?.(saved);
    return saved;
  }

  /**
   * R9-866 (round 2) — the step of each verse that is not done yet (see
   * `inVerseTurn`). Only the reader's taps go through it: `setHighlightColor`
   * and `clearHighlight`; and the gallery's edit, `updateHighlight` (R9-891).
   */
  private verseTurns = new Map<string, Promise<void>>();

  /** R9-898 — the gallery's edits of each verse not done yet
   *  (`updateHighlight`): see `VerseTurnHold.ready`. */
  private editsAhead = new Map<string, Set<Promise<void>>>();

  /**
   * R9-866 (round 2) — runs `step` once the earlier step of the same verse is
   * done, rejected or not. A tap's step writes its row, reads it and queues it
   * (`queueWrite`, `queueDelete`); the queue keeps the LAST call of a doc. The
   * steps of two taps used to run side by side, and which one queued last
   * depended on how many trips to native each one made (expo-sqlite sends a
   * statement in several, and a read with a row in more than a write): a
   * colour and a delete tapped right after it, with their turns back together
   * (R9-843), queued the delete first and the colour after it. The highlight
   * the user removed came back, here and in the cloud. Now the second step
   * starts once the first one queued: the queue gets them in the order of the
   * calls to this service, however long each one takes. (A caller that reads
   * before it calls, as the reader's ✕ that first checks for a note, takes
   * its place at its tap: `holdVerseTurn`.) Another verse does not wait.
   */
  private inVerseTurn<T>(verseId: string, step: () => Promise<T>): Promise<T> {
    const earlier = this.verseTurns.get(verseId);
    const run = earlier ? earlier.then(step) : step();
    const done = run.then(
      () => undefined,
      () => undefined,
    );
    this.verseTurns.set(verseId, done);
    void done.then(() => {
      if (this.verseTurns.get(verseId) === done) {
        this.verseTurns.delete(verseId);
      }
    });
    return run;
  }

  /**
   * R9-885 — the reader's ✕ reads the rows of its selection (a note or a
   * category asks first, R9-562) before it calls `clearHighlight`: a colour
   * tapped during those reads took its place in the verse's chain first, and
   * the ✕, tapped before it, removed it. So the ✕ takes its place at its
   * tap: a `clearHighlight` given this hold runs in that place, once the
   * earlier steps of the verse are done; `release` gives the place up (the
   * confirm opens, or a read failed). Until one of the two, a later tap of
   * the verse waits (there is no deadline, as in `inVerseTurn`): the caller
   * releases it in every path (after the `clearHighlight` it does nothing).
   */
  holdVerseTurn(verseId: string): VerseTurnHold {
    const ahead = this.editsAhead.get(verseId);
    const ready =
      ahead && ahead.size > 0
        ? Promise.all([...ahead]).then(() => undefined)
        : undefined;
    let choose!: (step: (() => Promise<void>) | null) => void;
    const chosen = new Promise<(() => Promise<void>) | null>(resolve => {
      choose = resolve;
    });
    const held = this.inVerseTurn(verseId, async () => {
      const step = await chosen;
      if (step) await step();
    });
    // Its caller hears of a rejection through `run`; released, nobody does.
    void held.catch(() => undefined);
    let open = true;
    return {
      verseId,
      ready,
      run: step => {
        if (!open) return this.inVerseTurn(verseId, step);
        open = false;
        choose(step);
        return held;
      },
      release: () => {
        open = false;
        choose(null);
      },
    };
  }

  /**
   * R9-866 — colours a verse: updates the colour of its highlight or, with
   * none, creates one. The reader read the row and chose `updateHighlight`
   * or `addHighlight` BEFORE `intend`, whose turn (R9-843) may wait for an
   * earlier tap of the same verse: after a delete, the UPDATE found no row
   * (no highlight in the store until the cloud's echo) and its clock, taken
   * at the tap, went up older than the tombstone. Here the clock is taken
   * once `intend` is back, and ONE statement decides on the row as it is
   * then: an upsert on the UNIQUE `verse_id` that changes only the colour
   * and the clock of a row that is there (R9-44: its category, note and
   * created_at stay).
   * R9-866 (round 2) — `intend` is asked at the call, as before, so its
   * deadline counts from this call (the reader colours its verses one by one,
   * with `await`: the second verse calls, and asks, once the first is done);
   * the rest is the verse's step (`inVerseTurn`). The row
   * is read once the upsert is back: sent together, native may run the read
   * first (a pool of threads), and the row read was the one before the tap.
   * `queue` gets that row, inside the step, so the next tap of the verse is
   * queued after it. Resolves with what it queued, or `null` if the row is
   * gone (nothing is queued then).
   * R9-866 (round 3) — the turn is awaited only in that step: one that
   * rejected while an earlier step of the verse was running counted as an
   * unhandled rejection. It is marked as handled at the call; its caller
   * still hears of it, in its step.
   */
  setHighlightColor(
    verseId: string,
    bookId: string,
    chapter: number,
    verse: number,
    color: HighlightColor,
    queue: (saved: Highlight) => void,
  ): Promise<Highlight | null> {
    const turn = getSyncEngine()?.intend('highlights', verseId);
    void turn?.catch(() => undefined);
    return this.inVerseTurn(verseId, async () => {
      await turn;
      // R9-126 (S230) — the clock of the tap comes after the one of the row
      // it recolours (`nextUpdatedAt`; see `updateInTurn`). The row is read
      // here, in the step: the upsert below still decides alone between
      // «update» and «create» (R9-866), this read only gives the clock.
      // R9-936 (S233) — with no row it is a new highlight, of natural key
      // (the verse): its clock comes after the newest the sync engine knows
      // of the doc (`nextUserStamp`), the tombstone of the highlight it
      // re-creates. With this device's clock alone, over a tombstone with
      // its clock ahead, the server's LWW rule denied it, and the highlight
      // the reader painted was gone.
      const before = await this.getHighlightByVerse(verseId);
      const now = Date.now();
      // R9-943 (S233) — over a row too: with the doc's conflict waiting,
      // «theirs» can be ahead of the row (see `updateInTurn`).
      const stamp = nextUserStamp(
        'highlights',
        verseId,
        before?.updatedAt,
        now,
      );
      const sql = `
      INSERT INTO highlights
      (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
      ON CONFLICT(verse_id) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at
    `;
      await this.db.executeSql(sql, [
        `highlight_${verseId}_${now}`,
        verseId,
        bookId,
        chapter,
        verse,
        color,
        now,
        stamp,
      ]);
      const row = await this.getHighlightByVerse(verseId);
      // R9-884 — a copy of the cloud the sync adapter applied between the
      // upsert and this read (it read the row before the tap, so LWW let
      // it in) is not this tap's row: its clock is older than the tap's.
      // Queued, it went up as this device's edit, with the other device's
      // clock, and the newer tap was lost (the reader painted it all the
      // same). The tap is queued instead, with its colour and its clock
      // over what the row holds now (a note the copy brought stays); its
      // echo, newer than the copy, brings the store to it. (Queued while
      // the apply still runs, the engine drops it, as any write of the doc
      // made inside a remote apply: as it did before R9-866.) A row as new
      // as the tap or newer is queued as it is, as before; and with the
      // row gone nothing is queued, as before: the clock of the delete
      // that took it is not known here, and over a newer one the tap would
      // revive the highlight with a clock older than the cloud's.
      // R9-126 (S230) — «the tap's clock» is the one written above (`stamp`),
      // not `Date.now()`: over a row with its clock ahead they differ.
      if (!row) return null;
      const saved: Highlight =
        row.updatedAt < stamp ? {...row, color, updatedAt: stamp} : row;
      queue(saved);
      return saved;
    });
  }

  /**
   * R9-866 (round 2) — the reader's delete of a highlight, in the verse's
   * step (see `inVerseTurn`): `intend` is asked at the call (a turn that
   * rejects early: see `setHighlightColor`); once the earlier
   * step of the verse is done and the turn is back, the row is read (the
   * tombstone carries the verse's identity to other devices), deleted, and
   * handed to `queue` (`null` if there was none). The read used to be made
   * before the wait, while an earlier colour of the verse was not written
   * yet. Not for the sync adapter: its delete applies the cloud's copy, and
   * does not wait for the reader's taps (`removeHighlight`).
   * R9-885 — with the `hold` of the verse (`holdVerseTurn`), the step runs
   * in the place the hold took at the ✕'s tap.
   */
  clearHighlight(
    verseId: string,
    queue: (removed: Highlight | null) => void,
    hold?: VerseTurnHold,
  ): Promise<void> {
    const turn = getSyncEngine()?.intend('highlights', verseId, true);
    void turn?.catch(() => undefined);
    const step = async () => {
      await turn;
      const removed = await this.getHighlightByVerse(verseId);
      await this.db.executeSql('DELETE FROM highlights WHERE verse_id = ?', [
        verseId,
      ]);
      queue(removed);
    };
    return hold?.verseId === verseId
      ? hold.run(step)
      : this.inVerseTurn(verseId, step);
  }

  /**
   * Elimina un resaltado
   */
  async removeHighlight(verseId: string): Promise<void> {
    const sql = 'DELETE FROM highlights WHERE verse_id = ?';
    // R9-205 — see `SyncEngine.intend`.
    await getSyncEngine()?.intend('highlights', verseId, true);
    await this.db.executeSql(sql, [verseId]);
  }

  /**
   * Obtiene un resaltado por ID de versículo
   */
  async getHighlightByVerse(verseId: string): Promise<Highlight | null> {
    const sql = 'SELECT * FROM highlights WHERE verse_id = ? LIMIT 1';
    const result = await this.db.executeSql(sql, [verseId]);

    if (result.rows.length === 0) {
      return null;
    }

    return this.rowToHighlight(result.rows._array[0]);
  }

  /**
   * Obtiene todos los resaltados de un libro
   */
  async getHighlightsByBook(bookId: string): Promise<Highlight[]> {
    const sql =
      'SELECT * FROM highlights WHERE book_id = ? ORDER BY chapter, verse';
    const result = await this.db.executeSql(sql, [bookId]);

    return result.rows._array.map(this.rowToHighlight);
  }

  /**
   * Obtiene todos los resaltados de un capítulo
   */
  async getHighlightsByChapter(
    bookId: string,
    chapter: number,
  ): Promise<Highlight[]> {
    const sql =
      'SELECT * FROM highlights WHERE book_id = ? AND chapter = ? ORDER BY verse';
    const result = await this.db.executeSql(sql, [bookId, chapter]);

    return result.rows._array.map(this.rowToHighlight);
  }

  /**
   * Obtiene todos los resaltados por categoría
   */
  async getHighlightsByCategory(
    category: HighlightCategory,
  ): Promise<Highlight[]> {
    const sql =
      'SELECT * FROM highlights WHERE category = ? ORDER BY created_at DESC';
    const result = await this.db.executeSql(sql, [category]);

    return result.rows._array.map(this.rowToHighlight);
  }

  /**
   * Obtiene todos los resaltados por color
   */
  async getHighlightsByColor(color: HighlightColor): Promise<Highlight[]> {
    const sql =
      'SELECT * FROM highlights WHERE color = ? ORDER BY created_at DESC';
    const result = await this.db.executeSql(sql, [color]);

    return result.rows._array.map(this.rowToHighlight);
  }

  /**
   * Obtiene todos los resaltados
   */
  async getAllHighlights(): Promise<Highlight[]> {
    const sql = 'SELECT * FROM highlights ORDER BY created_at DESC';
    const result = await this.db.executeSql(sql);

    return result.rows._array.map(this.rowToHighlight);
  }

  /**
   * Obtiene estadísticas de resaltados
   */
  async getHighlightStats(): Promise<{
    total: number;
    byColor: Record<HighlightColor, number>;
    byCategory: Record<HighlightCategory, number>;
  }> {
    const allHighlights = await this.getAllHighlights();

    const byColor: Record<string, number> = {};
    const byCategory: Record<string, number> = {};

    allHighlights.forEach(highlight => {
      byColor[highlight.color] = (byColor[highlight.color] || 0) + 1;
      if (highlight.category) {
        byCategory[highlight.category] =
          (byCategory[highlight.category] || 0) + 1;
      }
    });

    return {
      total: allHighlights.length,
      byColor: byColor as Record<HighlightColor, number>,
      byCategory: byCategory as Record<HighlightCategory, number>,
    };
  }

  /**
   * Exporta todos los resaltados a JSON
   */
  async exportHighlights(): Promise<string> {
    const highlights = await this.getAllHighlights();
    return JSON.stringify(highlights, null, 2);
  }

  /**
   * Importa resaltados desde JSON
   */
  async importHighlights(jsonData: string): Promise<number> {
    const highlights: Highlight[] = JSON.parse(jsonData);
    let imported = 0;

    for (const highlight of highlights) {
      try {
        await this.addHighlight(
          highlight.verseId,
          highlight.bookId,
          highlight.chapter,
          highlight.verse,
          highlight.color,
          highlight.category,
          highlight.note,
        );
        imported++;
      } catch (error) {
        console.error(`Error importing highlight ${highlight.id}:`, error);
      }
    }

    return imported;
  }

  /**
   * Convierte una fila de la BD a un objeto Highlight
   */
  private rowToHighlight(row: any): Highlight {
    return {
      id: row.id,
      verseId: row.verse_id,
      bookId: row.book_id,
      chapter: row.chapter,
      verse: row.verse,
      color: row.color as HighlightColor,
      category: row.category as HighlightCategory | undefined,
      note: row.note || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
