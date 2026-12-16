/**
 * R9-949 (S234) — «que el respaldo gane igual» (Victor, S233), pieza por
 * pieza, con `importBackup` real y el motor, SQLite y los logros simulados
 * (el arnes de `s192-r9-126-relojes.test.ts`). El recorrido entero, con el
 * motor real, Firestore emulado y la LWW, esta en las sondas de la 233 y la
 * 234 (`s233-sondas-pliegue-restore`, `s234-sonda-m2/m3/m4`).
 *
 * Diseño (`_scratch/S234/DISENO-R9-949.md`): (1) el import con cuenta espera,
 * con plazo, a que la nube haya contestado; (2) el freno de la nube se toma
 * antes de leer el piso y sellar; (3) el piso de cada doc es lo que el motor
 * sabe de el (`newestKnownClock`) o la fila que el import reemplaza, lo mas
 * nuevo; el de una nota, tambien el de su `vnote:`; un piso no sano no se
 * usa; (4) cada doc se sella un paso por encima de su piso si hace falta, y
 * la fila y la cola llevan el mismo reloj; (5) las lapidas del pliegue, sobre
 * el piso del id viejo; (6) sin confirmacion de la nube, el resultado lo dice.
 * Cada fila de abajo cae si se quita su pieza (ver el informe de la 234).
 */
type Escritura = {
  collection: string;
  id: string;
  data: Record<string, unknown>;
  deleted?: boolean;
};
let mockCuenta: string | null = 'ana';
let mockNubeConfirma = true;
const mockSabe = new Map<string, number>();
const mockOrden: string[] = [];
const mockEncolado: Escritura[] = [];
const mockEspera = jest.fn();
jest.mock('../src/lib/sync/instance', () => ({
  getSyncEngine: () => ({
    queueAccount: async () => mockCuenta,
    awaitServerCaughtUp: async (cols: string[], ms: number) => {
      mockOrden.push('espera');
      mockEspera(cols, ms);
      return mockNubeConfirma;
    },
    holdRemoteChanges: async () => {
      mockOrden.push('freno');
      return () => {
        mockOrden.push('suelta');
      };
    },
    newestKnownClock: (c: string, id: string) => {
      mockOrden.push('motor');
      return mockSabe.get(`${c}|${id}`) ?? 0;
    },
    queueRestored: async (_cuenta: string, w: Escritura[]) => {
      mockOrden.push('encola');
      mockEncolado.push(...w);
      return {withdraw: async () => {}, release: () => {}};
    },
  }),
  setSyncEngine: jest.fn(),
}));
const mockSql: Array<{sql: string; params: unknown[]}> = [];
/** Las filas que el aparato tiene antes del import, por tabla, con sus
 *  columnas (`SELECT <col> [AS id], updated_at FROM <tabla>`). */
const mockFilas: Record<string, Array<Record<string, unknown>>> = {};
let mockPliegue: {written: unknown[]; removedIds: string[]} = {
  written: [],
  removedIds: [],
};
let mockGetDbFalla = false;
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => mockPliegue),
    getDatabase: jest.fn(async () => {
      mockOrden.push('getDatabase');
      if (mockGetDbFalla) throw new Error('getDatabase fallo');
      return {
        withTransactionAsync: async (fn: () => Promise<void>) => {
          mockOrden.push('transaccion');
          await fn();
        },
      };
    }),
    executeSql: jest.fn(async (sql: string, params: unknown[] = []) => {
      mockSql.push({sql, params});
      const m = /^SELECT (\w+)(?: AS id)?, updated_at FROM (\w+)$/.exec(
        sql.trim(),
      );
      if (m) {
        mockOrden.push(`lee:${m[2]}`);
        const rows = (mockFilas[m[2]] ?? []).map(r => ({
          id: r[m[1]],
          updated_at: r.updated_at,
        }));
        return {rows: {_array: rows, length: rows.length}};
      }
      return {rows: {_array: [], length: 0}};
    }),
  };
  return {
    __esModule: true,
    default: instance,
    bibleDB: instance,
    BibleDatabase: jest.fn(),
  };
});
jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {AchievementService: jest.fn().mockImplementation(() => instance)};
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** El reloj del telefono: cada fila lo mueve hacia adelante (el modulo
 *  recuerda el reloj del import anterior). */
let ahora = Date.parse('2026-12-16T12:00:00.000Z');
jest.spyOn(Date, 'now').mockImplementation(() => ahora);

type Fila = {id: string; reloj: number; verso?: number};

function respaldo(partes: {
  favoritos?: Fila[];
  notas?: Fila[];
  subrayados?: Fila[];
  tarjetas?: Fila[];
}): BackupPayload {
  const memoryDeck: Record<string, unknown> = {};
  for (const [i, t] of (partes.tarjetas ?? []).entries()) {
    memoryDeck[t.id] = {
      verseKey: t.id,
      bookName: 'John',
      chapter: 3,
      verse: i + 1,
      text: 't',
      version: 'RVR1960',
      box: 2,
      dueAt: '2026-12-01T00:00:00.000Z',
      addedAt: '2026-01-01T00:00:00.000Z',
      lastReviewedAt: null,
      reviewCount: 1,
      lapseCount: 0,
      ease: 2.5,
      updatedAt: t.reloj,
    };
  }
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-11-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: (partes.favoritos ?? []).map((f, i) => ({
        id: f.id,
        verseId: `John_3_${i + 1}`,
        book: 'John',
        chapter: 3,
        verse: i + 1,
        text: 't',
        category: 'other',
        rating: 5,
        tags: [],
        createdAt: f.reloj - DAY,
        updatedAt: f.reloj,
      })),
      notes: (partes.notas ?? []).map((n, i) => ({
        id: n.id,
        book: 'John',
        chapter: 3,
        verse: n.verso ?? i + 1,
        text: 't',
        note: n.id,
        createdAt: new Date(n.reloj - DAY).toISOString(),
        updatedAt: new Date(n.reloj).toISOString(),
      })),
      highlights: (partes.subrayados ?? []).map((h, i) => ({
        id: `highlight_${h.id}`,
        verse_id: h.id,
        book_id: 'John',
        chapter: 3,
        verse: i + 1,
        color: 'yellow',
        category: null,
        note: null,
        created_at: h.reloj - DAY,
        updated_at: h.reloj,
      })),
      lastReadPosition: null,
    },
    user: {
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    achievements: null,
    memory: {memoryDeck},
    prep: {},
  } as unknown as BackupPayload;
}

/** Lo que el import escribio en el almacen local: `coleccion/id` → reloj. */
async function escrito(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const {sql, params} of mockSql) {
    if (sql.includes('INSERT INTO favorites')) {
      out[`favorites/${params[0]}`] = params[11] as number;
    } else if (sql.includes('INSERT INTO notes')) {
      out[`notes/${params[0]}`] = Date.parse(params[7] as string);
    } else if (sql.includes('INSERT INTO highlights')) {
      out[`highlights/${params[1]}`] = params[9] as number;
    }
  }
  const mazo = JSON.parse((await AsyncStorage.getItem('@memory_deck')) ?? '{}');
  for (const [id, c] of Object.entries(mazo)) {
    out[`memoryCards/${id}`] = (c as {updatedAt: number}).updatedAt;
  }
  return out;
}
/** Lo que el import encolo (las filas): `coleccion/id` → reloj. */
const encolado = (): Record<string, number> =>
  Object.fromEntries(
    mockEncolado
      .filter(w => !w.deleted)
      .map(w => [`${w.collection}/${w.id}`, w.data.updatedAt as number]),
  );
const lapidas = () =>
  mockEncolado.filter(w => w.deleted).map(w => ({id: w.id, data: w.data}));

let T = 0;
let FUT = 0;
beforeEach(async () => {
  await AsyncStorage.clear();
  setAchievementServiceInstance(null);
  mockSql.length = 0;
  mockEncolado.length = 0;
  mockOrden.length = 0;
  mockSabe.clear();
  for (const k of Object.keys(mockFilas)) delete mockFilas[k];
  mockPliegue = {written: [], removedIds: []};
  mockCuenta = 'ana';
  mockNubeConfirma = true;
  mockGetDbFalla = false;
  mockEspera.mockClear();
  ahora += 60 * MIN;
  T = ahora;
  FUT = T + 10 * MIN;
});

describe('R9-949 (S234) — (1) la espera a la nube y (6) el aviso', () => {
  it('con cuenta: espera solo a las colecciones a las que el restore encola filas (S234, tras el revisor), con el plazo de 15 s, ANTES del freno; la nube contesto: el resultado no trae `cloudUnconfirmed`', async () => {
    const fases: string[] = [];
    const res = await importBackup(
      respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}),
      {onPhase: f => fases.push(f)},
    );
    expect(mockEspera).toHaveBeenCalledWith(['favorites'], 15_000);
    expect(mockOrden.indexOf('espera')).toBeLessThan(
      mockOrden.indexOf('freno'),
    );
    expect(fases).toEqual(['awaitingCloud', 'restoring']);
    expect(res).not.toHaveProperty('cloudUnconfirmed');
  });

  it('con cuenta y la nube sin contestar (plazo vencido o sin sesion): el restore sigue igual y el resultado lo dice (`cloudUnconfirmed: true`)', async () => {
    mockNubeConfirma = false;
    const res = await importBackup(
      respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}),
    );
    expect(res.restoredSections).toContain('favorites');
    expect(res.cloudUnconfirmed).toBe(true);
    expect(encolado()).toEqual({'favorites/f1': T});
  });

  it('sin cuenta: ni espera, ni aviso, ni fases (nada cambia)', async () => {
    mockCuenta = null;
    const fases: string[] = [];
    const res = await importBackup(
      respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}),
      {onPhase: f => fases.push(f)},
    );
    expect(mockEspera).not.toHaveBeenCalled();
    expect(fases).toEqual([]);
    expect(res).not.toHaveProperty('cloudUnconfirmed');
  });
});

describe('R9-949 (S234) — (2) el freno, antes de leer el piso y sellar', () => {
  it('el freno va antes de la primera lectura del piso (motor y filas) y de `getDatabase`; se suelta al final', async () => {
    mockFilas.favorites = [{id: 'f1', updated_at: FUT}];
    await importBackup(respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}));
    const freno = mockOrden.indexOf('freno');
    expect(freno).toBeGreaterThanOrEqual(0);
    expect(freno).toBeLessThan(mockOrden.indexOf('lee:favorites'));
    expect(freno).toBeLessThan(mockOrden.indexOf('motor'));
    expect(freno).toBeLessThan(mockOrden.indexOf('getDatabase'));
    expect(mockOrden.indexOf('motor')).toBeLessThan(
      mockOrden.indexOf('encola'),
    );
    expect(mockOrden[mockOrden.length - 1]).toBe('suelta');
  });

  it('si algo lanza entre el freno y la transaccion, el freno se suelta y el import falla sin escribir', async () => {
    mockGetDbFalla = true;
    await expect(
      importBackup(respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]})),
    ).rejects.toThrow('getDatabase fallo');
    expect(mockOrden).toContain('freno');
    expect(mockOrden).toContain('suelta');
    expect(mockOrden).not.toContain('transaccion');
    expect(mockEncolado).toEqual([]);
  });
});

describe('R9-949 (S234) — (3) el piso de cada doc y (4) el sello', () => {
  it('el piso del MOTOR: un doc del que el motor sabe un reloj adelantado se sella un paso por encima; los demas, con el reloj de la restauracion y su orden (fila y cola, el mismo reloj)', async () => {
    mockSabe.set('favorites|f-sabido', FUT);
    await importBackup(
      respaldo({
        favoritos: [
          {id: 'f-sabido', reloj: T - 2 * DAY},
          {id: 'f-nuevo', reloj: T - DAY},
          {id: 'f-viejo', reloj: T - 3 * DAY},
        ],
      }),
    );
    const local = await escrito();
    expect(local).toEqual({
      'favorites/f-sabido': FUT + 1,
      'favorites/f-nuevo': T,
      'favorites/f-viejo': T - 2,
    });
    expect(encolado()).toEqual(local);
  });

  it('el piso de la FILA que el import reemplaza (sin marca del motor): las cuatro colecciones, cada una por su clave', async () => {
    mockFilas.favorites = [{id: 'f1', updated_at: FUT}];
    mockFilas.notes = [
      {id: 'vnote:John:3:1', updated_at: new Date(FUT).toISOString()},
    ];
    // La clave de sync de un subrayado es el versiculo, no su `id`.
    mockFilas.highlights = [
      {id: 'highlight_John:3:16', verse_id: 'John:3:16', updated_at: FUT},
    ];
    await AsyncStorage.setItem(
      '@memory_deck',
      JSON.stringify({'John/3/16': {verseKey: 'John/3/16', updatedAt: FUT}}),
    );
    await importBackup(
      respaldo({
        favoritos: [{id: 'f1', reloj: T - DAY}],
        notas: [{id: 'vnote:John:3:1', reloj: T - DAY}],
        subrayados: [{id: 'John:3:16', reloj: T - DAY}],
        tarjetas: [{id: 'John/3/16', reloj: T - DAY}],
      }),
    );
    const local = await escrito();
    expect(local).toEqual({
      'favorites/f1': FUT + 1,
      'notes/vnote:John:3:1': FUT + 1,
      'highlights/John:3:16': FUT + 1,
      'memoryCards/John/3/16': FUT + 1,
    });
    expect(encolado()).toEqual(local);
  });

  it('el piso de la `vnote:`: una nota del archivo con id viejo, en un aparato ya plegado (la `vnote:` local adelantada), sube por encima de ella', async () => {
    mockFilas.notes = [
      {id: 'vnote:John:3:16', updated_at: new Date(FUT).toISOString()},
    ];
    await importBackup(
      respaldo({notas: [{id: 'nota-vieja', reloj: T - DAY, verso: 16}]}),
    );
    expect(await escrito()).toEqual({'notes/nota-vieja': FUT + 1});
  });

  it('un piso que no es un reloj sano (pasa `saneClock` + 1: 5e14, o 1e14 - 1) no se usa: el doc queda con el reloj de la restauracion; 1e14 - 2 si (R9-946)', async () => {
    mockFilas.favorites = [
      {id: 'f-insano', updated_at: 5e14},
      {id: 'f-borde', updated_at: 1e14 - 1},
      {id: 'f-sano', updated_at: 1e14 - 2},
    ];
    mockSabe.set('favorites|f-infinito', Infinity);
    await importBackup(
      respaldo({
        favoritos: [
          {id: 'f-insano', reloj: T - DAY},
          {id: 'f-borde', reloj: T - DAY},
          {id: 'f-sano', reloj: T - DAY},
          {id: 'f-infinito', reloj: T - DAY},
        ],
      }),
    );
    expect(await escrito()).toEqual({
      'favorites/f-insano': T,
      'favorites/f-borde': T,
      'favorites/f-sano': 1e14 - 1,
      'favorites/f-infinito': T,
    });
  });

  it('VERIF S234: un piso IGUAL al reloj de la restauracion tambien sube un paso (un empate con la copia no es ganarle)', async () => {
    mockFilas.favorites = [{id: 'f1', updated_at: T}];
    await importBackup(respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}));
    expect(await escrito()).toEqual({'favorites/f1': T + 1});
    expect(encolado()).toEqual({'favorites/f1': T + 1});
  });

  it('un piso por debajo del reloj de la restauracion no mueve nada', async () => {
    mockFilas.favorites = [{id: 'f1', updated_at: T - 5 * MIN}];
    mockSabe.set('favorites|f1', T - 4 * MIN);
    await importBackup(respaldo({favoritos: [{id: 'f1', reloj: T - DAY}]}));
    expect(await escrito()).toEqual({'favorites/f1': T});
  });
});

describe('R9-949 (S234) — (5) las lapidas del pliegue', () => {
  it('la lapida de un id viejo que el pliegue quito lleva su piso en `data` (la fila previa o el motor), para que `batchEntity` la selle encima; sin piso sano, `{}` como antes', async () => {
    mockFilas.notes = [
      {id: 'vieja-fila', updated_at: new Date(FUT).toISOString()},
      {id: 'vieja-insana', updated_at: new Date(5e14).toISOString()},
    ];
    mockSabe.set('notes|vieja-motor', FUT + 5);
    mockPliegue = {
      written: [],
      removedIds: ['vieja-fila', 'vieja-motor', 'vieja-insana', 'vieja-nada'],
    };
    await importBackup(
      respaldo({
        notas: [
          {id: 'vieja-fila', reloj: T - DAY, verso: 16},
          {id: 'vieja-motor', reloj: T - DAY, verso: 16},
          {id: 'vieja-insana', reloj: T - DAY, verso: 16},
          {id: 'vieja-nada', reloj: T - DAY, verso: 16},
        ],
      }),
    );
    expect(lapidas()).toEqual([
      {id: 'vieja-fila', data: {updatedAt: FUT}},
      {id: 'vieja-motor', data: {updatedAt: FUT + 5}},
      {id: 'vieja-insana', data: {}},
      {id: 'vieja-nada', data: {}},
    ]);
  });
});
