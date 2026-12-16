/**
 * R9-126 (S230, carril S) — el sello de una edición de un resaltado hecha
 * sobre una copia con el reloj adelantado.
 *
 * La copia local la escribió otro aparato con su reloj 10 minutos adelante
 * (o el reloj de este retrocedió). Con `Date.now()` a secas, el toque del
 * lector y la edición de la galería salían con un reloj MENOR que el de la
 * copia que reemplazan: el otro aparato los ignoraba por viejos, y la regla
 * LWW del servidor los va a negar. El sello es `nextUpdatedAt(reloj de la
 * fila)`: uno más que la copia.
 *
 * Nada simulado por cadenas: el `HighlightService` real sobre el
 * `BibleDatabase.executeSql` real, sobre un SQLite real (sql.js, el mismo
 * adaptador que achievementLongestStreakRecordSql.test.ts). El payload es el
 * que arman el lector y la galería (`buildHighlightRemotePayload`) con lo que
 * el servicio les entrega para encolar. «Reiniciar» es un servicio y una
 * `BibleDatabase` nuevos sobre el mismo archivo.
 */
import initSqlJs, {SqlJsDatabase, SqlJsStaticApi} from 'sql.js/dist/sql-asm.js';
import {BibleDatabase} from '../src/lib/database';
import {HighlightService} from '../src/lib/highlights/HighlightService';
import {HighlightColor, type Highlight} from '../src/lib/highlights';
import {buildHighlightRemotePayload} from '../src/lib/sync/adapters/highlights';
import {setSyncEngine} from '../src/lib/sync/instance';
import type {SyncEngine} from '../src/lib/sync/SyncEngine';

type Param = string | number | null;

/** Lo que `BibleDatabase.executeSql` y el servicio llaman de expo-sqlite. */
class RealSqlJsAdapter {
  /** Corre una vez, justo después de la próxima sentencia que la cumple. */
  after: {match: (sql: string) => boolean; run: () => void} | null = null;

  constructor(private readonly raw: SqlJsDatabase) {}

  private fire(sql: string): void {
    const hook = this.after;
    if (hook && hook.match(sql)) {
      this.after = null;
      hook.run();
    }
  }

  async runAsync(
    sql: string,
    params: Param[] = [],
  ): Promise<{changes: number; lastInsertRowId: number}> {
    const stmt = this.raw.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      stmt.step();
    } finally {
      stmt.free();
    }
    const changes = this.raw.getRowsModified();
    this.fire(sql);
    return {changes, lastInsertRowId: 0};
  }

  async getAllAsync<T>(sql: string, params: Param[] = []): Promise<T[]> {
    const stmt = this.raw.prepare(sql);
    const rows: T[] = [];
    try {
      if (params.length > 0) stmt.bind(params);
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
    } finally {
      stmt.free();
    }
    this.fire(sql);
    return rows;
  }

  async execAsync(sql: string): Promise<void> {
    this.raw.run(sql);
  }
}

let SQL: SqlJsStaticApi;
beforeAll(async () => {
  SQL = await initSqlJs();
});

const AHORA = Date.parse('2026-12-15T12:00:00.000Z');
const DIEZ_MIN = 10 * 60 * 1000;
/** El reloj de la copia del otro aparato. */
const ADELANTADO = AHORA + DIEZ_MIN;
const VIEJO = AHORA - 24 * 60 * 60 * 1000;
const VERSO = 'John:3:16';

let ahora = AHORA;
beforeEach(() => {
  ahora = AHORA;
  jest.spyOn(Date, 'now').mockImplementation(() => ahora);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

type Aparato = {
  raw: SqlJsDatabase;
  sqlite: RealSqlJsAdapter;
  service: HighlightService;
};

/** Un arranque de la app sobre el archivo `raw` (uno nuevo si no se pasa). */
async function arrancar(raw: SqlJsDatabase = new SQL.Database()) {
  const sqlite = new RealSqlJsAdapter(raw);
  const db = new BibleDatabase();
  (db as unknown as {db: RealSqlJsAdapter}).db = sqlite;
  const service = new HighlightService(db);
  await service.initialize();
  return {raw, sqlite, service} satisfies Aparato;
}

/** La copia que el adaptador de sync aplicó: su INSERT OR REPLACE. */
function copiaAplicada(
  raw: SqlJsDatabase,
  reloj: number,
  color: HighlightColor = HighlightColor.YELLOW,
): void {
  raw.run(
    `INSERT OR REPLACE INTO highlights
     (id, verse_id, book_id, chapter, verse, color, category, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `highlight_${VERSO}_otro`,
      VERSO,
      'John',
      3,
      16,
      color,
      'promise',
      'la nota del otro aparato',
      VIEJO,
      reloj,
    ],
  );
}

function fila(raw: SqlJsDatabase): {reloj: number; color: string} | null {
  const res = raw.exec(
    'SELECT updated_at, color FROM highlights WHERE verse_id = ?',
    [VERSO],
  );
  if (res.length === 0) return null;
  const [reloj, color] = res[0].values[0];
  return {reloj: Number(reloj), color: String(color)};
}

/** El toque de un color en el lector: lo que encola, como el lector lo arma. */
async function toque(
  a: Aparato,
  color: HighlightColor,
): Promise<{saved: Highlight | null; payloads: {updatedAt: number}[]}> {
  const payloads: {updatedAt: number}[] = [];
  const saved = await a.service.setHighlightColor(
    VERSO,
    'John',
    3,
    16,
    color,
    row => payloads.push(buildHighlightRemotePayload(row)),
  );
  return {saved, payloads};
}

/** «Guardar» en la galería: lo que encola, como la galería lo arma. */
async function galeria(
  a: Aparato,
  nota: string,
): Promise<{saved: Highlight; payloads: {updatedAt: number}[]}> {
  const payloads: {updatedAt: number}[] = [];
  const saved = await a.service.updateHighlight(VERSO, {note: nota}, written =>
    payloads.push(buildHighlightRemotePayload(written)),
  );
  return {saved, payloads};
}

describe('R9-126 (S230) — el toque del lector (`setHighlightColor`)', () => {
  it('sobre una copia con el reloj +10 min: el sello es el de la copia + 1, en la fila y en lo encolado', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);

    const {saved, payloads} = await toque(a, HighlightColor.GREEN);

    expect(fila(a.raw)).toEqual({
      reloj: ADELANTADO + 1,
      color: HighlightColor.GREEN,
    });
    expect(payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 1]);
    expect(saved?.updatedAt).toBe(ADELANTADO + 1);
  });

  it('el segundo toque queda en +2, y el tercero, tras reiniciar, en +3', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);
    await toque(a, HighlightColor.GREEN);

    const segundo = await toque(a, HighlightColor.BLUE);
    expect(fila(a.raw)).toEqual({
      reloj: ADELANTADO + 2,
      color: HighlightColor.BLUE,
    });
    expect(segundo.payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 2]);

    // La app se cierra: el servicio y su memoria se pierden; el archivo no.
    const b = await arrancar(a.raw);
    const tercero = await toque(b, HighlightColor.PINK);
    expect(fila(b.raw)).toEqual({
      reloj: ADELANTADO + 3,
      color: HighlightColor.PINK,
    });
    expect(tercero.payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 3]);
  });

  it('control — sobre una copia con el reloj viejo, y sin copia: el sello es «ahora»', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, VIEJO);
    const sobreVieja = await toque(a, HighlightColor.GREEN);
    expect(fila(a.raw)).toEqual({reloj: AHORA, color: HighlightColor.GREEN});
    expect(sobreVieja.payloads.map(p => p.updatedAt)).toEqual([AHORA]);

    const b = await arrancar();
    const alta = await toque(b, HighlightColor.GREEN);
    expect(fila(b.raw)).toEqual({reloj: AHORA, color: HighlightColor.GREEN});
    expect(alta.payloads.map(p => p.updatedAt)).toEqual([AHORA]);
    expect(alta.saved?.createdAt).toBe(AHORA);
  });

  it('una copia aplicada entre el upsert y la lectura, con el reloj menor que el sello: se encola el toque, con el sello', async () => {
    // R9-884 con relojes adelantados. La fila tiene ADELANTADO; el toque
    // escribe ADELANTADO + 1. El adaptador de sync, que había leído la fila
    // antes, aplica encima una copia con un reloj entre «ahora» y ese sello.
    // Comparada con `Date.now()`, esa copia pasaba por «más nueva que el
    // toque»: se encolaba ella, y el toque se perdía.
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);
    const entreMedio = AHORA + DIEZ_MIN / 2;
    a.sqlite.after = {
      match: sql => sql.includes('ON CONFLICT(verse_id)'),
      run: () => copiaAplicada(a.raw, entreMedio, HighlightColor.ORANGE),
    };

    const {saved, payloads} = await toque(a, HighlightColor.GREEN);

    expect(fila(a.raw)).toEqual({
      reloj: entreMedio,
      color: HighlightColor.ORANGE,
    });
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      color: HighlightColor.GREEN,
      updatedAt: ADELANTADO + 1,
      note: 'la nota del otro aparato',
    });
    expect(saved?.color).toBe(HighlightColor.GREEN);
  });
});

describe('R9-126 (S230) — la edición de la galería (`updateHighlight`)', () => {
  it('sobre una copia con el reloj +10 min: el sello es el de la copia + 1, en la fila y en lo encolado', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);

    const {saved, payloads} = await galeria(a, 'mi nota');

    expect(fila(a.raw)?.reloj).toBe(ADELANTADO + 1);
    expect(payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 1]);
    expect(saved.updatedAt).toBe(ADELANTADO + 1);
  });

  it('la segunda edición queda en +2, y la tercera, tras reiniciar, en +3', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);
    await galeria(a, 'uno');

    const segunda = await galeria(a, 'dos');
    expect(fila(a.raw)?.reloj).toBe(ADELANTADO + 2);
    expect(segunda.payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 2]);

    const b = await arrancar(a.raw);
    const tercera = await galeria(b, 'tres');
    expect(fila(b.raw)?.reloj).toBe(ADELANTADO + 3);
    expect(tercera.payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 3]);
  });

  it('control — sobre una copia con el reloj viejo: el sello es «ahora»', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, VIEJO);

    const {payloads} = await galeria(a, 'mi nota');

    expect(fila(a.raw)?.reloj).toBe(AHORA);
    expect(payloads.map(p => p.updatedAt)).toEqual([AHORA]);
  });

  it('el lector y la galería, uno tras otro: cada edición, uno más que la anterior', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);

    const uno = await toque(a, HighlightColor.GREEN);
    const dos = await galeria(a, 'mi nota');
    const tres = await toque(a, HighlightColor.BLUE);

    expect([
      uno.payloads[0].updatedAt,
      dos.payloads[0].updatedAt,
      tres.payloads[0].updatedAt,
    ]).toEqual([ADELANTADO + 1, ADELANTADO + 2, ADELANTADO + 3]);
    expect(fila(a.raw)).toEqual({
      reloj: ADELANTADO + 3,
      color: HighlightColor.BLUE,
    });
  });
});

describe('R9-126 (S230) — el borrado del lector (`clearHighlight`)', () => {
  // El servicio no sella nada al borrar: la lápida la arma el motor
  // (`tombstoneEntity`, carril E). Lo que el servicio le entrega es la fila
  // leída en el paso, con el reloj que tiene en ese momento: el de la última
  // edición, no el de «ahora».
  it('entrega la fila con el reloj de la última edición, y la borra', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, ADELANTADO);
    await toque(a, HighlightColor.GREEN);

    const entregado: (Highlight | null)[] = [];
    await a.service.clearHighlight(VERSO, removed => entregado.push(removed));

    expect(entregado).toHaveLength(1);
    expect(entregado[0]?.updatedAt).toBe(ADELANTADO + 1);
    expect(fila(a.raw)).toBeNull();
  });
});

/** R9-943 (S233) — un motor que conoce del versiculo el reloj `reloj`: «lo
 *  suyo» de su conflicto a la vista, +10 min. */
function motorQueConoce(reloj: number): void {
  setSyncEngine({
    intend: async () => undefined,
    intendOrWithdraw: () => ({turn: Promise.resolve(), withdraw: () => {}}),
    newestKnownClock: (collection: string, id: string) =>
      collection === 'highlights' && id === VERSO ? reloj : 0,
  } as unknown as SyncEngine);
}

describe('R9-943 (S233) — editar un resaltado con su conflicto a la vista («lo suyo» +10 min, la fila «lo mio» en el reloj viejo)', () => {
  afterEach(() => setSyncEngine(null));

  it('el toque del lector (`setHighlightColor`): el sello va un paso por delante de «lo suyo», en la fila y en lo encolado', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, VIEJO);
    motorQueConoce(ADELANTADO);

    const {saved, payloads} = await toque(a, HighlightColor.GREEN);

    expect(fila(a.raw)).toEqual({
      reloj: ADELANTADO + 1,
      color: HighlightColor.GREEN,
    });
    expect(payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 1]);
    expect(saved?.updatedAt).toBe(ADELANTADO + 1);
  });

  it('la edicion de la galeria (`updateHighlight`): el sello va un paso por delante de «lo suyo», en la fila y en lo encolado', async () => {
    const a = await arrancar();
    copiaAplicada(a.raw, VIEJO);
    motorQueConoce(ADELANTADO);

    const {saved, payloads} = await galeria(a, 'mi nota');

    expect(fila(a.raw)?.reloj).toBe(ADELANTADO + 1);
    expect(payloads.map(p => p.updatedAt)).toEqual([ADELANTADO + 1]);
    expect(saved.updatedAt).toBe(ADELANTADO + 1);
  });
});
