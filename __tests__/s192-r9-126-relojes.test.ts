/**
 * R9-126 opción B (S192) — los relojes que el import le da a lo que restaura.
 *
 * `importBackup` real, con el reloj del teléfono (`Date.now`) en la mano. Se
 * mira lo que el import ESCRIBE (los parámetros de cada INSERT y el par del
 * mazo en AsyncStorage) contra lo que ENCOLA (`queueRestored`): tienen que ser
 * el mismo reloj. El motor, SQLite y los logros están simulados; el recorrido
 * entero, con el motor real y SQLite real, está en
 * `s192-r9-126-restaurar-a-la-cuenta.test.ts`.
 */
type Escritura = {collection: string; id: string; data: {updatedAt: number}};
let mockCuenta: string | null = 'ana';
const mockEncolado: Escritura[] = [];
jest.mock('../src/lib/sync/instance', () => ({
  getSyncEngine: () => ({
    queueAccount: async () => mockCuenta,
    // R9-669 — el import le pide al motor que no aplique nada mientras escribe.
    holdRemoteChanges: async () => () => {},
    // R9-949 (S234) — la nube ya contesto, y el motor no sabe nada mas nuevo.
    awaitServerCaughtUp: async () => true,
    newestKnownClock: () => 0,
    // R9-668 — el import encola antes del commit, y espera a la cola.
    queueRestored: async (_cuenta: string, w: Escritura[]) => {
      mockEncolado.push(...w);
      return {withdraw: async () => {}, release: () => {}};
    },
  }),
  setSyncEngine: jest.fn(),
}));
const mockSql: Array<{sql: string; params: unknown[]}> = [];
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => {
        await fn();
      },
    }),
    executeSql: jest.fn(async (sql: string, params: unknown[] = []) => {
      mockSql.push({sql, params});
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

const DAY = 24 * 60 * 60 * 1000;
/** El reloj del teléfono: cada prueba lo pone donde quiere. */
const AHORA = Date.parse('2026-11-28T12:00:00.000Z');
let ahora = AHORA;
jest.spyOn(Date, 'now').mockImplementation(() => ahora);

type Fila = {id: string; reloj: number};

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
        verse: i + 1,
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

/** Lo que el import escribió en el almacén local: `colección/id` → reloj. */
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
/** Lo que el import encoló: `colección/id` → reloj. */
const encolado = (): Record<string, number> =>
  Object.fromEntries(
    mockEncolado.map(w => [`${w.collection}/${w.id}`, w.data.updatedAt]),
  );

beforeEach(async () => {
  await AsyncStorage.clear();
  setAchievementServiceInstance(null);
  mockSql.length = 0;
  mockEncolado.length = 0;
  mockCuenta = 'ana';
});

// El orden de las pruebas importa: cada import deja su reloj en el módulo, y
// cada prueba mueve el del teléfono a partir de ahí, como pasa en el teléfono.
describe('R9-126 opción B — los relojes de la restauración', () => {
  it('lo escrito y lo encolado llevan el mismo reloj; la más nueva de cada sección, el de AHORA, y cada reloj más viejo un ms menos (los iguales, iguales)', async () => {
    ahora = AHORA;
    await importBackup(
      respaldo({
        favoritos: [
          {id: 'fav-medio', reloj: AHORA - 20 * DAY},
          {id: 'fav-nuevo', reloj: AHORA - 2 * DAY},
          {id: 'fav-viejo', reloj: AHORA - 300 * DAY},
          {id: 'fav-gemelo', reloj: AHORA - 20 * DAY},
        ],
        notas: [
          {id: 'vnote:John:3:1', reloj: AHORA - 9 * DAY},
          {id: 'vnote:John:3:2', reloj: AHORA - 8 * DAY},
        ],
        subrayados: [{id: 'John:3:16', reloj: AHORA - 50 * DAY}],
        tarjetas: [
          {id: 'John/3/16', reloj: AHORA - 5 * DAY},
          {id: 'John/3/17', reloj: AHORA - 6 * DAY},
        ],
      }),
    );

    const local = await escrito();
    // Con el reloj del archivo: cada fila con el suyo, de hace días.
    expect(local).toEqual({
      'favorites/fav-nuevo': AHORA,
      'favorites/fav-medio': AHORA - 1,
      'favorites/fav-gemelo': AHORA - 1,
      'favorites/fav-viejo': AHORA - 2,
      'notes/vnote:John:3:2': AHORA,
      'notes/vnote:John:3:1': AHORA - 1,
      'highlights/John:3:16': AHORA,
      'memoryCards/John/3/16': AHORA,
      'memoryCards/John/3/17': AHORA - 1,
    });
    expect(encolado()).toEqual(local);
  });

  it('otro import 2 ms después: sus relojes no llegan al del anterior ni pasan del reloj del teléfono (los más viejos comparten el piso)', async () => {
    ahora = AHORA + 2;
    await importBackup(
      respaldo({
        notas: [
          {id: 'vnote:John:3:1', reloj: AHORA - 9 * DAY},
          {id: 'vnote:John:3:2', reloj: AHORA - 8 * DAY},
          {id: 'vnote:John:3:3', reloj: AHORA - 7 * DAY},
        ],
      }),
    );

    // El anterior llegó a AHORA: solo queda AHORA + 1 por debajo del tope.
    const local = await escrito();
    expect(local).toEqual({
      'notes/vnote:John:3:3': AHORA + 2,
      'notes/vnote:John:3:2': AHORA + 1,
      'notes/vnote:John:3:1': AHORA + 1,
    });
    expect(encolado()).toEqual(local);
  });

  it('otro import con el reloj del teléfono parado, o atrasado una hora: un milisegundo más que el anterior, todas', async () => {
    const notas = [
      {id: 'vnote:John:3:1', reloj: AHORA - 9 * DAY},
      {id: 'vnote:John:3:2', reloj: AHORA - 8 * DAY},
    ];
    ahora = AHORA + 2;
    await importBackup(respaldo({notas}));
    const parado = await escrito();
    mockSql.length = 0;
    ahora = AHORA - 60 * 60 * 1000;
    await importBackup(respaldo({notas}));

    // Con el reloj del teléfono a secas, el segundo quedaba una hora ANTES
    // que el primero: lo restaurado después perdía en los otros aparatos.
    expect({parado, atrasado: await escrito()}).toEqual({
      parado: {
        'notes/vnote:John:3:1': AHORA + 3,
        'notes/vnote:John:3:2': AHORA + 3,
      },
      atrasado: {
        'notes/vnote:John:3:1': AHORA + 4,
        'notes/vnote:John:3:2': AHORA + 4,
      },
    });
  });

  it('nunca más de 10 s hacia atrás: con más de 10 000 relojes distintos, los más viejos comparten el piso', async () => {
    ahora = AHORA + DAY;
    await importBackup(
      respaldo({
        favoritos: Array.from({length: 10_003}, (_, i) => ({
          id: `fav-${i}`,
          reloj: AHORA - 300 * DAY + i,
        })),
      }),
    );

    const relojes = Object.values(await escrito());
    // Dentro de la ventana de conflicto del motor (30 s).
    expect({
      filas: relojes.length,
      tope: Math.max(...relojes),
      piso: Math.min(...relojes),
      distintos: new Set(relojes).size,
    }).toEqual({
      filas: 10_003,
      tope: AHORA + DAY,
      piso: AHORA + DAY - 10_000,
      distintos: 10_001,
    });
  });

  it('sin cuenta para la que encolar: las filas conservan el reloj del archivo y nada se encola', async () => {
    ahora = AHORA + 2 * DAY;
    mockCuenta = null;
    await importBackup(
      respaldo({
        favoritos: [{id: 'fav-1', reloj: AHORA - 20 * DAY}],
        notas: [{id: 'vnote:John:3:1', reloj: AHORA - 9 * DAY}],
        subrayados: [{id: 'John:3:16', reloj: AHORA - 50 * DAY}],
        tarjetas: [{id: 'John/3/16', reloj: AHORA - 5 * DAY}],
      }),
    );

    expect({local: await escrito(), encolado: encolado()}).toEqual({
      local: {
        'favorites/fav-1': AHORA - 20 * DAY,
        'notes/vnote:John:3:1': AHORA - 9 * DAY,
        'highlights/John:3:16': AHORA - 50 * DAY,
        'memoryCards/John/3/16': AHORA - 5 * DAY,
      },
      encolado: {},
    });
  });
});
