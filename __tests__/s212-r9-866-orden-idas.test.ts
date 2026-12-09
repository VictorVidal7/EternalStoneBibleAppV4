/**
 * R9-866 (round 2) — two taps of one verse, from 0 microtasks to 10
 * macrotasks apart: what the reader queues (the queue keeps the LAST call of
 * a doc) must follow the order of the taps, whatever the trips to native of
 * each step. The colour read its row right behind the upsert, with no await:
 * a delete tapped up to four macrotasks later made fewer trips and was
 * queued first, and the highlight removed came back. And native may run that
 * read before the upsert (a pool of threads): the row read was the one
 * before the tap.
 *
 * Lo REAL: `HighlightService` (`setHighlightColor`, `clearHighlight`); the
 * callbacks stand for the reader's `queueWrite` / `queueDelete`. No engine:
 * `intend` is skipped, so nothing but the service orders the taps.
 *
 * R9-866 (round 3) — a step that fails (its statement rejects, its callback
 * throws) does not stop the verse: the next tap runs and nothing stays in
 * the map of steps. And a turn that rejects at once, with an earlier step of
 * the verse still running, is not left as an unhandled rejection (there an
 * engine with a fake `intend`, through `setSyncEngine`).
 * Lo sustituido: SQLite. Each statement is sent in the trips expo-sqlite 57
 * makes (a write three: prepare, run, finalize; a read five with a row and
 * three with none), one trip per macrotask, oldest first, or a pending read
 * first (`readsFirst`). The fake also checks that no two statements of one
 * verse are in flight at once: that holds for any count of trips.
 *
 * Not measurable here: how long a trip takes on the phone (the count is read
 * from expo-sqlite's code), and SQLite's upsert itself.
 */
import {HighlightColor} from '../src/lib/highlights';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';

type Row = Record<string, unknown>;
const VID = 'John:3:1';
const GREEN = HighlightColor.GREEN;
const BLUE = HighlightColor.BLUE;

const table = new Map<string, Row>();
type Trip = (() => void) & {read?: boolean};
const trips: Trip[] = [];
let draining = false;
let readsFirst = false;
/** Statements of each verse sent and not answered yet; the most seen. */
const inFlight = new Map<string, number>();
let mostInFlight = 0;

/** The next statement that starts with this text fails (once). */
let failNext: string | null = null;

function runSql(sql: string, p: unknown[]): {rows?: {length: number}} {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (failNext !== null && s.startsWith(failNext)) {
    failNext = null;
    throw new Error('disco lleno');
  }
  if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
    const r = table.get(p[0] as string);
    return {rows: {_array: r ? [{...r}] : [], length: r ? 1 : 0}} as never;
  }
  if (s.startsWith('INSERT INTO highlights') && s.includes('ON CONFLICT')) {
    const r = table.get(p[1] as string);
    if (r) {
      r.color = p[5];
      r.updated_at = p[7];
    } else {
      table.set(p[1] as string, {
        id: p[0],
        verse_id: p[1],
        book_id: p[2],
        chapter: p[3],
        verse: p[4],
        color: p[5],
        category: null,
        note: null,
        created_at: p[6],
        updated_at: p[7],
      });
    }
    return {};
  }
  if (s.startsWith('DELETE FROM highlights WHERE verse_id')) {
    table.delete(p[0] as string);
    return {};
  }
  throw new Error('sentencia no prevista en la prueba: ' + s);
}

function pushTrip(trip: Trip) {
  trips.push(trip);
  if (!draining) {
    draining = true;
    setImmediate(drain);
  }
}

function drain() {
  draining = false;
  let at = 0;
  if (readsFirst) {
    const read = trips.findIndex(j => j.read);
    if (read >= 0) at = read;
  }
  const [trip] = trips.splice(at, 1);
  trip?.();
  if (trips.length > 0 && !draining) {
    draining = true;
    setImmediate(drain);
  }
}

const db = {
  executeSql: (sql: string, p: unknown[] = []) =>
    new Promise((resolve, reject) => {
      const verse = String(sql.includes('INSERT') ? p[1] : p[0]);
      const now = (inFlight.get(verse) ?? 0) + 1;
      inFlight.set(verse, now);
      mostInFlight = Math.max(mostInFlight, now);
      const isRead = sql.trim().toUpperCase().startsWith('SELECT');
      let result: {rows?: {length: number}} | undefined;
      let error: unknown;
      let failed = false;
      const noop = () => undefined;
      const steps: Array<() => void> = [];
      const run = () => {
        try {
          result = runSql(sql, p);
        } catch (e) {
          failed = true;
          error = e;
        }
        if (isRead && !failed && (result?.rows?.length ?? 0) > 0) {
          steps.splice(2, 0, noop, noop);
        }
      };
      const answer = () => {
        inFlight.set(verse, (inFlight.get(verse) ?? 1) - 1);
        if (failed) reject(error);
        else resolve(result);
      };
      steps.push(noop, run, answer);
      let i = 0;
      const next = () => {
        const own = steps[i++];
        const trip: Trip = () => {
          own();
          if (i < steps.length) next();
        };
        trip.read = isRead && own === run;
        pushTrip(trip);
      };
      next();
    }),
};

const service = new HighlightService(db as never);
const tick = () => new Promise(resolve => setImmediate(resolve));

type Tap = 'verde' | 'azul' | '✕';
/** What the queue got, in order: `write <color> @<clock>` or `delete`. */
let queued: Array<{call: string; clock?: number}> = [];

function tap(kind: Tap): Promise<unknown> {
  if (kind === '✕') {
    return service.clearHighlight(VID, () => queued.push({call: 'delete'}));
  }
  return service.setHighlightColor(
    VID,
    'John',
    3,
    1,
    kind === 'verde' ? GREEN : BLUE,
    row =>
      queued.push({
        call: `write ${row.color === GREEN ? 'verde' : 'azul'}`,
        clock: row.updatedAt,
      }),
  );
}

async function once(
  first: Tap,
  second: Tap,
  before: boolean,
  wait: 'micro' | 'macro',
  n: number,
) {
  table.clear();
  queued = [];
  mostInFlight = 0;
  if (before) {
    table.set(VID, {
      id: 'x',
      verse_id: VID,
      book_id: 'John',
      chapter: 3,
      verse: 1,
      color: HighlightColor.YELLOW,
      category: null,
      note: null,
      created_at: 0,
      updated_at: 0,
    });
  }
  const a = tap(first);
  for (let i = 0; i < n; i++) {
    if (wait === 'micro') await undefined;
    else await tick();
  }
  const b = tap(second);
  await Promise.all([a, b]);
  for (let i = 0; i < 10; i++) await tick();
  const clocks = queued.flatMap(q => (q.clock === undefined ? [] : [q.clock]));
  const row = table.get(VID);
  return {
    cola: queued.map(q => q.call),
    tabla: row ? (row.color === GREEN ? 'verde' : 'azul') : 'vacía',
    relojNuncaVuelveAtras: clocks.every(
      (c, i) => i === 0 || c >= clocks[i - 1],
    ),
    dosDelVersoEnVuelo: mostInFlight > 1,
  };
}

const cases: Array<{
  first: Tap;
  second: Tap;
  cola: string[];
  tabla: string;
}> = [
  {
    first: 'verde',
    second: '✕',
    cola: ['write verde', 'delete'],
    tabla: 'vacía',
  },
  {
    first: '✕',
    second: 'verde',
    cola: ['delete', 'write verde'],
    tabla: 'verde',
  },
  {
    first: 'verde',
    second: 'azul',
    cola: ['write verde', 'write azul'],
    tabla: 'azul',
  },
];
const waits: Array<['micro' | 'macro', number]> = [
  ...[0, 1, 2, 3, 4, 6, 8].map(n => ['micro', n] as ['micro', number]),
  ...[1, 2, 3, 4, 5, 6, 8, 10].map(n => ['macro', n] as ['macro', number]),
];

afterEach(() => {
  readsFirst = false;
  failNext = null;
  setSyncEngine(null);
});

describe.each([
  ['nativo en orden', false],
  ['nativo lee primero', true],
])('R9-866 (ronda 2) — dos toques del versículo, %s', (_name, reads) => {
  it.each(cases.flatMap(c => [true, false].map(before => ({...c, before}))))(
    '$first y después $second (subrayado antes: $before): la cola sigue el orden de los toques, de 0 microtareas a 10 macrotareas',
    async ({first, second, before, cola, tabla}) => {
      readsFirst = reads;
      const seen: Record<string, unknown> = {};
      const expected: Record<string, unknown> = {};
      for (const [wait, n] of waits) {
        seen[`${wait} ${n}`] = await once(first, second, before, wait, n);
        expected[`${wait} ${n}`] = {
          cola,
          tabla,
          relojNuncaVuelveAtras: true,
          dosDelVersoEnVuelo: false,
        };
      }
      expect(seen).toEqual(expected);
    },
  );
});

/** The steps of the verses not done yet (`HighlightService.verseTurns`). */
const stepsHeld = () =>
  (service as unknown as {verseTurns: Map<string, unknown>}).verseTurns.size;

async function settle(taps: Array<Promise<unknown>>) {
  const out = await Promise.allSettled(taps);
  for (let i = 0; i < 10; i++) await tick();
  return out.map(r =>
    r.status === 'fulfilled' ? 'ok' : `FALLÓ: ${String(r.reason)}`,
  );
}

describe('R9-866 (ronda 3) — un paso que falla no mata el versículo', () => {
  beforeEach(() => {
    table.clear();
    queued = [];
  });

  it('su sentencia rechaza (disco lleno): ese toque falla, el ✕ y el azul de después corren y se encolan, y no queda paso guardado', async () => {
    failNext = 'INSERT INTO highlights';
    const back = await settle([tap('verde'), tap('✕'), tap('azul')]);
    // With the step chained on its fulfilled side only, every later tap of
    // the verse rejected without running, and its step stayed in the map.
    expect({
      vuelven: back,
      cola: queued.map(q => q.call),
      pasos: stepsHeld(),
    }).toEqual({
      vuelven: ['FALLÓ: Error: disco lleno', 'ok', 'ok'],
      cola: ['delete', 'write azul'],
      pasos: 0,
    });
    expect(table.get(VID)?.color).toBe(BLUE);
  });

  it('su callback lanza: la fila quedó escrita y ese toque falla; el azul de después corre y se encola, y no queda paso guardado', async () => {
    const broken = service.setHighlightColor(VID, 'John', 3, 1, GREEN, () => {
      throw new Error('cola rota');
    });
    const back = await settle([broken, tap('azul')]);
    expect({
      vuelven: back,
      cola: queued.map(q => q.call),
      tabla: table.get(VID)?.color,
      pasos: stepsHeld(),
    }).toEqual({
      vuelven: ['FALLÓ: Error: cola rota', 'ok'],
      cola: ['write azul'],
      tabla: BLUE,
      pasos: 0,
    });
  });
});

describe('R9-866 (ronda 3) — un `intend` que rechaza con el paso anterior del versículo en vuelo', () => {
  it.each([
    ['el azul', 'azul' as Tap, 'write azul'],
    ['el ✕', '✕' as Tap, 'delete'],
  ])(
    'el verde está escribiendo y %s rechaza su turno al pedirlo: su llamador lo sabe en su paso, no queda un rechazo sin dueño, y el toque siguiente corre',
    async (_name, second, secondCall) => {
      table.clear();
      queued = [];
      let asked = 0;
      setSyncEngine({
        intend: () => {
          asked += 1;
          return asked === 2
            ? Promise.reject(new Error('intend roto'))
            : Promise.resolve();
        },
      } as unknown as SyncEngine);
      // Before, the rejected turn waited unowned for the step of the verde
      // (Node's «unhandled rejection»; in the app, `logger.error`). Jest
      // fails the test on it, with «intend roto» (a `process.on` listener
      // in the test does not see it: measured, it stayed empty).
      const first = tap('verde');
      const broken = tap(second);
      // The step of the verde makes its trips to native meanwhile.
      for (let i = 0; i < 4; i++) await tick();
      const back = await settle([first, broken]);
      const after = await settle([tap(second)]);
      expect({
        vuelven: [...back, ...after],
        cola: queued.map(q => q.call),
        pasos: stepsHeld(),
      }).toEqual({
        vuelven: ['ok', 'FALLÓ: Error: intend roto', 'ok'],
        cola: ['write verde', secondCall],
        pasos: 0,
      });
    },
  );
});
