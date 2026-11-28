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

// R9-299 (sonda `cola2` de la 73) — un store de Ana tiene el turno; el respaldo
// (clave de Ana) pide el suyo detras; DESPUES se borra la cuenta, y su
// devolucion queda encolada detras del respaldo. El respaldo reemplaza la Mesa
// de Ana en su turno, y su devolucion la lleva entera a la «sin cuenta». Si el
// turno del respaldo se partiera en dos con la nota en medio, el segundo turno
// usaria un `gone` viejo y dejaria lo restaurado bajo el uid borrado.
it('R9-299: la cuenta se borra con el respaldo ya encolado detras de un store: lo restaurado va a la «sin cuenta»', async () => {
  const ms = AsyncStorage.multiSet as unknown as jest.Mock;
  const real = ms.getMockImplementation()!;
  managePrepAccount();
  await setPrepAccount('ana');
  await savePrepNote(P, 'observation', 'de Ana', T);
  let abrir!: () => void;
  const puerta = new Promise<void>(r => (abrir = r));
  let retA = 0;
  ms.mockImplementation(async (pairs: Array<[string, string]>) => {
    if (
      retA === 0 &&
      pairs.some(([k, v]) => k === '@prep_notes:ana' && v.includes('durante'))
    ) {
      retA += 1;
      await puerta;
    }
    return real(pairs);
  });
  const turno = jest.spyOn(prepAccount, 'prepMultiSet');
  let restaurado: boolean | null = null;
  try {
    // Un store A de Ana toma el turno (su escritura espera en la puerta).
    const storeA = savePrepNote(P, 'application', 'durante', T + 1000);
    for (let i = 0; i < 20 && retA === 0; i++) await vuelta();
    const respaldo = importBackup(
      respaldoConMesa({
        [R]: {sections: {observation: 'del respaldo'}, updatedAt: T},
      }),
    ).then(r => {
      restaurado = r.restoredSections.includes('prepNotes');
    });
    for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++) {
      await vuelta();
    }
    const pedido = turno.mock.calls.length;
    const claveAna = escribioAna(turno);
    turno.mockRestore();
    // Con el respaldo encolado detras de A: se borra la cuenta.
    const borrado = releasePrepAccount('ana');
    for (let i = 0; i < 20; i++) await vuelta();
    const antesDeAbrir = restaurado;
    abrir();
    await storeA;
    await borrado;
    await setPrepAccount(null);
    await respaldo;
    expect({
      retA, // CONTROL: el store A tuvo el turno (su escritura espero)
      pedido, // CONTROL: el respaldo pidio su turno antes de borrar la cuenta
      claveAna, // CONTROL: con la clave de Ana
      antesDeAbrir, // CONTROL: y no termino antes de soltar al store
      restaurado,
      sinCuenta: await pasajes('@prep_notes'),
      ana: await pasajes('@prep_notes:ana'),
      nota: await AsyncStorage.getItem('@prep_release_pending'),
    }).toEqual({
      retA: 1,
      pedido: 1,
      claveAna: true,
      antesDeAbrir: null,
      restaurado: true,
      sinCuenta: [R],
      ana: null,
      nota: null,
    });
  } finally {
    turno.mockRestore();
    abrir();
    ms.mockImplementation(real);
  }
});

// R9-301 (sonda `devuelta2` de la 73) — el caso de R9-275 (la cuenta se borra
// con el respaldo en SQLite) con la escritura de un store B pedida mientras el
// respaldo espera su turno detras de un store A. La devolucion del respaldo se
// lee y se escribe en el mismo turno: si leyera en el suyo y escribiera en uno
// nuevo, B correria en medio y la escritura diferida le borraria su pasaje.
// `retB` solo cuenta la PRIMERA escritura de B (la devolucion que la lleva
// despues no cuenta): asi la sonda `devuelta` de la 72 daba rojos falsos.
it('R9-301: la devolucion del respaldo con un store pedido mientras espera su turno no pierde lo del store', async () => {
  const Q = 'Rom/8/28';
  const ms = AsyncStorage.multiSet as unknown as jest.Mock;
  const real = ms.getMockImplementation()!;
  managePrepAccount();
  await setPrepAccount('ana');
  await savePrepNote(P, 'observation', 'de Ana', T);
  let abrir0!: () => void;
  mockSqlite.retenida = 0;
  mockSqlite.puerta = new Promise<void>(r => (abrir0 = r));
  let abrir1!: () => void;
  const puerta1 = new Promise<void>(r => (abrir1 = r));
  let abrir2!: () => void;
  const puerta2 = new Promise<void>(r => (abrir2 = r));
  let retA = 0;
  let retB = 0;
  const turno = jest.spyOn(prepAccount, 'prepMultiSet');
  let restaurado: boolean | null = null;
  try {
    const respaldo = importBackup(
      respaldoConMesa({
        [R]: {sections: {observation: 'del respaldo'}, updatedAt: T},
      }),
    ).then(r => {
      restaurado = r.restoredSections.includes('prepNotes');
    });
    for (let i = 0; i < 20; i++) await vuelta();
    // Se borra la cuenta con el respaldo en SQLite (como `durante` en R9-275).
    await releasePrepAccount('ana');
    await setPrepAccount(null);
    ms.mockImplementation(async (pairs: Array<[string, string]>) => {
      const sinCuenta = (txt: string) =>
        pairs.some(([k, v]) => k === '@prep_notes' && v.includes(txt));
      if (retB === 0 && sinCuenta('despues')) {
        retB += 1;
        await puerta2;
      } else if (retA === 0 && sinCuenta('durante')) {
        retA += 1;
        await puerta1;
      }
      return real(pairs);
    });
    // Un store A tiene el turno (su escritura espera en puerta1); se suelta SQLite.
    const storeA = savePrepNote(P, 'application', 'durante', T + 1000);
    await vuelta();
    mockSqlite.puerta = null;
    abrir0();
    for (let i = 0; i < 20 && turno.mock.calls.length === 0; i++) {
      await vuelta();
    }
    const pedido = turno.mock.calls.length;
    const claveAna = escribioAna(turno);
    turno.mockRestore();
    // Con el respaldo esperando: otro pasaje en el mismo store.
    const storeB = savePrepNote(Q, 'observation', 'despues', T + 2000);
    await vuelta();
    const antesDeAbrir = restaurado;
    abrir1();
    for (let i = 0; i < 40; i++) await vuelta();
    abrir2();
    await storeA;
    await storeB;
    await respaldo;
    expect({
      retenidaSqlite: mockSqlite.retenida, // CONTROL: el respaldo espero en SQLite
      pedido, // CONTROL: y pidio su turno con el store A en el suyo
      claveAna, // CONTROL: con la clave de Ana (la cuenta ya borrada)
      retA, // CONTROL: el store A tuvo el turno (su escritura espero)
      retB, // CONTROL: la escritura de B llego (pedida con el respaldo esperando)
      antesDeAbrir,
      restaurado,
      sinCuenta: await pasajes('@prep_notes'),
      ana: await pasajes('@prep_notes:ana'),
      nota: await AsyncStorage.getItem('@prep_release_pending'),
    }).toEqual({
      retenidaSqlite: 1,
      pedido: 1,
      claveAna: true,
      retA: 1,
      retB: 1,
      antesDeAbrir: null,
      restaurado: true,
      sinCuenta: [P, R, Q],
      ana: null,
      nota: null,
    });
  } finally {
    turno.mockRestore();
    mockSqlite.puerta = null;
    abrir0?.();
    abrir1();
    abrir2();
    ms.mockImplementation(real);
  }
});
