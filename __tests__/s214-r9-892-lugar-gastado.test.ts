/**
 * R9-892 — the branch of `HighlightService.holdVerseTurn`'s `run` for a
 * place that is already used or released (`if (!open)`): the step runs in a
 * NEW place of the verse's chain, after what was tapped before it. Nothing
 * covered it: a `run` that skipped the step there kept every suite green,
 * and the delete would have been lost. Today the reader never hands a spent
 * place to `clearHighlight`; the service still promises it (`VerseTurnHold`).
 *
 * The real service over an in-memory table whose statements each answer one
 * macrotask later, as expo-sqlite does (a trip to native): an order that
 * depends on the chain shows up in the table and in the queue.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {HighlightService} from '../src/lib/highlights/HighlightService';
import {HighlightColor} from '../src/lib/highlights';

const VID = 'John:3:16';

interface Row {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
}

function makeService() {
  const table = new Map<string, Row>();
  table.set(VID, {
    id: `highlight_${VID}_1`,
    verse_id: VID,
    book_id: 'John',
    chapter: 3,
    verse: 16,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    created_at: 1,
    updated_at: 1,
  });
  const run = (sql: string, p: unknown[]) => {
    const s = sql.trim();
    if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
      const row = table.get(p[0] as string);
      return {rows: {length: row ? 1 : 0, _array: row ? [{...row}] : []}};
    }
    if (s.startsWith('INSERT INTO highlights')) {
      const vid = p[1] as string;
      const row = table.get(vid);
      if (row) {
        table.set(vid, {
          ...row,
          color: p[5] as string,
          updated_at: p[7] as number,
        });
      } else {
        table.set(vid, {
          id: p[0] as string,
          verse_id: vid,
          book_id: p[2] as string,
          chapter: p[3] as number,
          verse: p[4] as number,
          color: p[5] as string,
          category: null,
          note: null,
          created_at: p[6] as number,
          updated_at: p[7] as number,
        });
      }
      return {rows: {length: 0, _array: []}};
    }
    if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
      table.delete(p[0] as string);
      return {rows: {length: 0, _array: []}};
    }
    throw new Error(`unexpected SQL: ${s}`);
  };
  const fakeDb = {
    executeSql: (sql: string, p: unknown[] = []) =>
      new Promise(resolve => setImmediate(() => resolve(run(sql, p)))),
  };
  const service = new HighlightService(
    fakeDb as unknown as ConstructorParameters<typeof HighlightService>[0],
  );
  const turns = () =>
    (service as unknown as {verseTurns: Map<string, unknown>}).verseTurns.size;
  return {service, table, turns};
}

/** Lets macrotasks run until `p` settles (or gives up: a lost step). */
async function settled(p: Promise<unknown>): Promise<boolean> {
  let done = false;
  void p.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 200 && !done; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  // The chain's own cleanup (`verseTurns.delete`) runs a tick later.
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  return done;
}

describe('R9-892 — a spent place of the verse chain runs the step in a new one', () => {
  it('released, then a delete handed that hold: the row is deleted and queued', async () => {
    const {service, table, turns} = makeService();
    const queued: string[] = [];
    const hold = service.holdVerseTurn(VID);
    hold.release();
    const ok = await settled(
      service.clearHighlight(
        VID,
        removed => queued.push(removed ? removed.color : 'null'),
        hold,
      ),
    );
    expect({ok, queued, row: table.has(VID), turns: turns()}).toEqual({
      ok: true,
      queued: [HighlightColor.YELLOW],
      row: false,
      turns: 0,
    });
  });

  it('used, then a second delete with the same hold: it runs too, after the first', async () => {
    const {service, table, turns} = makeService();
    const queued: string[] = [];
    const hold = service.holdVerseTurn(VID);
    const first = service.clearHighlight(
      VID,
      removed => queued.push(`first ${removed ? removed.color : 'null'}`),
      hold,
    );
    const second = service.clearHighlight(
      VID,
      removed => queued.push(`second ${removed ? removed.color : 'null'}`),
      hold,
    );
    const ok = await settled(Promise.all([first, second]));
    expect({ok, queued, row: table.has(VID), turns: turns()}).toEqual({
      ok: true,
      queued: [`first ${HighlightColor.YELLOW}`, 'second null'],
      row: false,
      turns: 0,
    });
  });

  it('a colour tapped after the hold, the hold released, then a delete with it: the delete goes after the colour', async () => {
    const {service, table, turns} = makeService();
    const queued: string[] = [];
    const hold = service.holdVerseTurn(VID);
    const colour = service.setHighlightColor(
      VID,
      'John',
      3,
      16,
      HighlightColor.GREEN,
      saved => queued.push(`colour ${saved.color}`),
    );
    hold.release();
    const removal = service.clearHighlight(
      VID,
      removed => queued.push(`delete ${removed ? removed.color : 'null'}`),
      hold,
    );
    const ok = await settled(Promise.all([colour, removal]));
    expect({ok, queued, row: table.has(VID), turns: turns()}).toEqual({
      ok: true,
      queued: [
        `colour ${HighlightColor.GREEN}`,
        `delete ${HighlightColor.GREEN}`,
      ],
      row: false,
      turns: 0,
    });
  });

  it('a delete in a new place (the hold released), then a colour tapped after it: the colour waits for the delete', async () => {
    // The new place is the step's own: a place given up before the step
    // runs lets a colour tapped after the delete in first.
    const {service, table, turns} = makeService();
    const queued: string[] = [];
    const hold = service.holdVerseTurn(VID);
    hold.release();
    const removal = service.clearHighlight(
      VID,
      removed => queued.push(`delete ${removed ? removed.color : 'null'}`),
      hold,
    );
    const colour = service.setHighlightColor(
      VID,
      'John',
      3,
      16,
      HighlightColor.GREEN,
      saved => queued.push(`colour ${saved.color}`),
    );
    const ok = await settled(Promise.all([removal, colour]));
    expect({ok, queued, row: table.get(VID)?.color, turns: turns()}).toEqual({
      ok: true,
      queued: [
        `delete ${HighlightColor.YELLOW}`,
        `colour ${HighlightColor.GREEN}`,
      ],
      row: HighlightColor.GREEN,
      turns: 0,
    });
  });
});
