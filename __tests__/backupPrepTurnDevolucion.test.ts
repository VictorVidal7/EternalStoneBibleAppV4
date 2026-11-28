/**
 * La devolucion de lo restaurado (R9-275): el respaldo escribe la Mesa de una
 * cuenta que se borro mientras restauraba, y `prepMultiSet` la devuelve a la
 * Mesa «sin cuenta» en su mismo turno. Las sondas de la sesion 73 (agente 2)
 * que la Mesa dejo sin sumar (R9-299, R9-300, R9-301), en un archivo aparte de
 * `backupPrepTurn.test.ts`, con su misma cabecera.
 *
 * `importBackup` real; `bibleDB` y `AchievementService` mockeados como en
 * `backupPrepTurn.test.ts`. La parte de SQLite del respaldo puede esperar en
 * una puerta (`mockSqlite`): la clave de la Mesa ya esta resuelta, y falta
 * escribirla. Cada prueba tiene la suya (R9-375).
 */
let mockSqlite: {puerta: Promise<void> | null; retenida: number} = {
  puerta: null,
  retenida: 0,
};
jest.mock('../src/lib/database', () => {
  const sqlite = mockSqlite;
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    // R9-51 — the import folds the notes it wrote (none here).
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => {
        if (sqlite.puerta) {
          sqlite.retenida += 1;
          await sqlite.puerta;
        }
        return fn();
      },
    }),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
  };
  return {
    __esModule: true,
    default: instance,
    bibleDB: instance,
    BibleDatabase: jest.fn(),
    __mockInstance: instance,
  };
});

jest.mock('../src/lib/achievements/AchievementService', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    restoreBackup: jest.fn().mockResolvedValue(undefined),
  };
  return {
    AchievementService: jest.fn().mockImplementation(() => instance),
    __mockInstance: instance,
  };
});

import type {BackupPayload} from '../src/services/BackupService';

/** Un respaldo v2 sin nada mas que la Mesa (las notas de `notes`). */
function respaldoConMesa(notes: unknown): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: [],
      highlights: [],
      lastReadPosition: null,
      chapterProgressMap: null,
    },
    user: {
      readingPlanProgress: undefined,
      readingPlanReadChapters: undefined,
      searchHistory: undefined,
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    achievements: {
      stats: {
        totalVersesRead: 0,
        totalChaptersRead: 0,
        totalBooksCompleted: 0,
        totalReadingTime: 0,
        currentStreak: 0,
        longestStreak: 0,
        lastReadDate: null,
        totalHighlights: 0,
        totalNotes: 0,
        totalBookmarks: 0,
        totalSearches: 0,
        totalShares: 0,
        level: 1,
        totalPoints: 0,
      },
      achievements: [],
      streakLog: [],
      completedBooks: [],
      bookReadingLog: [],
      chaptersReadLog: [],
    },
    memory: {memoryDeck: null, reviewEvents: []},
    prep: {notes, series: null},
  } as unknown as BackupPayload;
}

// Como en `backupPrepTurn.test.ts` (R9-340, R9-375): cada prueba con su propia
// instancia de los modulos de la Mesa y del respaldo, su propio almacen y su
// propia puerta de SQLite.
type PA = typeof import('../src/features/study/prepAccount');
type AS = typeof import('@react-native-async-storage/async-storage').default;
type BS = typeof import('../src/services/BackupService');
let AsyncStorage: AS;
let prepAccount: PA;
let importBackup: BS['importBackup'];
let BACKUP_FORMAT_VERSION: BS['BACKUP_FORMAT_VERSION'];
let setAchievementServiceInstance: typeof import('../src/lib/achievements/instance').setAchievementServiceInstance;
let __resetPrepAccountForTests: PA['__resetPrepAccountForTests'];
let managePrepAccount: PA['managePrepAccount'];
let releasePrepAccount: PA['releasePrepAccount'];
let setPrepAccount: PA['setPrepAccount'];
let savePrepNote: typeof import('../src/features/study/prepNotesStore').savePrepNote;

beforeEach(async () => {
  jest.resetModules();
  mockSqlite = {puerta: null, retenida: 0};
  jest.doMock('@react-native-async-storage/async-storage', () =>
    jest.requireActual(
      '@react-native-async-storage/async-storage/jest/async-storage-mock',
    ),
  );
  AsyncStorage = jest.requireMock<AS>(
    '@react-native-async-storage/async-storage',
  );
  prepAccount = jest.requireActual<PA>('../src/features/study/prepAccount');
  ({
    __resetPrepAccountForTests,
    managePrepAccount,
    releasePrepAccount,
    setPrepAccount,
  } = prepAccount);
  ({importBackup, BACKUP_FORMAT_VERSION} = jest.requireActual<BS>(
    '../src/services/BackupService',
  ));
  ({setAchievementServiceInstance} = jest.requireActual(
    '../src/lib/achievements/instance',
  ));
  ({savePrepNote} = jest.requireActual('../src/features/study/prepNotesStore'));
  __resetPrepAccountForTests();
  await AsyncStorage.clear();
  setAchievementServiceInstance(null);
});

afterEach(() => {
  __resetPrepAccountForTests();
});

const T = Date.now() - 60 * 60 * 1000;
const P = 'John/3/16-21';
const R = 'Ps/23/1-6';
const vuelta = () => new Promise(r => setImmediate(r));
async function pasajes(k: string): Promise<string[] | null> {
  const raw = await AsyncStorage.getItem(k);
  return raw == null ? null : Object.keys(JSON.parse(raw)).sort();
}
/** Si alguna llamada a `prepMultiSet` escribio la Mesa de Ana. */
const escribioAna = (turno: jest.SpyInstance) =>
  turno.mock.calls.some(([pairs]: [Array<[string, string]>]) =>
    pairs.some(([k]) => k === '@prep_notes:ana'),
  );

// R9-300 (sonda `conflicto` de la 73) — el caso `durante` de R9-275 con el
// respaldo trayendo TAMBIEN P, mas nuevo que el P de Ana. La devolucion del
// respaldo (la cuenta se borro) tiene que llevar su P a la Mesa «sin cuenta»
// como una cuenta que se va (gana el mas nuevo), no dejarlo bajo el uid borrado.
it('R9-300: la devolucion del respaldo con un pasaje que la Mesa devuelta ya tiene lo lleva a la «sin cuenta», con el del respaldo', async () => {
  managePrepAccount();
  await setPrepAccount('ana');
  await savePrepNote(P, 'observation', 'de Ana', T);
  let abrir!: () => void;
  mockSqlite.retenida = 0;
  mockSqlite.puerta = new Promise<void>(r => (abrir = r));
  const turno = jest.spyOn(prepAccount, 'prepMultiSet');
  let restaurado: boolean | null = null;
  try {
    const respaldo = importBackup(
      respaldoConMesa({
        [P]: {sections: {observation: 'del respaldo'}, updatedAt: T + 5000},
        [R]: {sections: {observation: 'del respaldo'}, updatedAt: T},
      }),
    ).then(r => {
      restaurado = r.restoredSections.includes('prepNotes');
    });
    for (let i = 0; i < 20; i++) await vuelta();
    const antesDeBorrar = restaurado;
    await releasePrepAccount('ana');
    await setPrepAccount(null);
    mockSqlite.puerta = null;
    abrir();
    await respaldo;
    const raw = await AsyncStorage.getItem('@prep_notes');
    const sinCuentaP =
      raw == null ? null : (JSON.parse(raw)[P]?.sections?.observation ?? null);
    expect({
      retenida: mockSqlite.retenida, // CONTROL: el respaldo espero en SQLite
      antesDeBorrar, // CONTROL: y la cuenta se borro con el respaldo en vuelo
      claveAna: escribioAna(turno), // CONTROL: con la clave de Ana ya resuelta
      restaurado,
      sinCuenta: await pasajes('@prep_notes'),
      sinCuentaP,
      ana: await pasajes('@prep_notes:ana'),
      nota: await AsyncStorage.getItem('@prep_release_pending'),
    }).toEqual({
      retenida: 1,
      antesDeBorrar: null,
      claveAna: true,
      restaurado: true,
      sinCuenta: [P, R],
      sinCuentaP: 'del respaldo',
      ana: null,
      nota: null,
    });
  } finally {
    turno.mockRestore();
    mockSqlite.puerta = null;
    abrir?.();
  }
});
