/**
 * R9-284 — los providers que recargan con la señal del respaldo y escriben
 * el mapa entero desde memoria retienen sus escrituras desde el aviso de
 * inicio (`subscribeBackupRestoring`) hasta que su recarga LEE lo restaurado,
 * y ponen encima lo editado mientras tanto, como el mazo (R9-278).
 *
 * `importBackup` real y providers reales; `bibleDB`, `AchievementService` y
 * el motor de sync mockeados como en `backupRestoreSignal.test.ts`.
 *
 * AsyncStorage pasa por un modelo del ejecutor serie de Android (como en
 * `memoryDeckDisk.test.tsx`): cada operacion corre cuando termino la anterior,
 * en el orden en que se pidio, y su respuesta llega en ese orden. Dos casos
 * por provider:
 *  - `multiSet en vuelo`: el `multiSet` del respaldo ya se pidio y no corre
 *    hasta abrir una puerta; lo escrito entonces corria detras y la recarga
 *    lo leia: lo restaurado se perdia (lo midio la sonda de la 63).
 *  - `turno` (R9-287): una escritura de la Mesa tiene el turno y el
 *    `multiSet` del respaldo todavia no se pidio; lo escrito entonces corria
 *    antes y el respaldo lo borraba: se perdia lo editado.
 */
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn().mockResolvedValue({
      withTransactionAsync: async (fn: () => Promise<void>) => fn(),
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
jest.mock('../src/lib/sync', () => ({
  ...jest.requireActual('../src/lib/sync'),
  getSyncEngine: () => null,
}));

import {Text} from 'react-native';
import {act, cleanup, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import * as prepAccount from '../src/features/study/prepAccount';
import {
  ReadingProgressProvider,
  useReadingProgress,
  type ReadingProgressContextType,
} from '../src/context/ReadingProgressContext';
import {
  ReadingPlanProgressProvider,
  useReadingPlanProgress,
} from '../src/context/ReadingPlanProgressContext';
import {
  DEFAULT_READER_PREFERENCES,
  ReaderPreferencesProvider,
  useReaderPreferences,
} from '../src/context/ReaderPreferencesContext';
import {READING_PLANS} from '../src/constants/reading-plans';
import {carryCompletedDays} from '../src/lib/reading/planCompletion';
import {effectivePlanDays} from '../src/lib/reading/planReflow';

type Mk = jest.Mock;
const AS = AsyncStorage as unknown as {
  multiGet: Mk;
  multiSet: Mk;
  __INTERNAL_MOCK_STORAGE__: Record<string, string>;
};
const realMG = AS.multiGet.getMockImplementation()!;
const realMS = AS.multiSet.getMockImplementation()!;

let cola: Promise<unknown> = Promise.resolve();
/** Corre en el orden de pedido; la respuesta llega en ese orden. */
const encolar = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = cola.then(fn);
  cola = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};
let retenerRespaldo: Promise<void> | null = null;
let respaldoPedido = false;

beforeAll(() => {
  AS.multiGet.mockImplementation((keys: string[], cb?: unknown) =>
    encolar(() => realMG(keys, cb)),
  );
  AS.multiSet.mockImplementation(
    (pairs: Array<[string, string]>, cb?: unknown) => {
      // Los providers escriben una clave; el respaldo, varias.
      const esRespaldo = pairs.length > 1;
      if (esRespaldo) respaldoPedido = true;
      const retener = esRespaldo ? retenerRespaldo : null;
      return encolar(async () => {
        if (retener) await retener;
        return realMS(pairs, cb);
      });
    },
  );
});
afterAll(() => {
  AS.multiGet.mockImplementation(realMG);
  AS.multiSet.mockImplementation(realMS);
});

function respaldo(
  user: Record<string, unknown>,
  bible: Record<string, unknown>,
) {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: [],
      highlights: [],
      lastReadPosition: null,
      ...bible,
    },
    user: {
      searchHistory: undefined,
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
      ...user,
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
    memory: {memoryDeck: {}, reviewEvents: []},
    prep: {notes: null, series: null},
  } as unknown as BackupPayload;
}

const tick = () =>
  act(async () => {
    await new Promise(r => setTimeout(r, 0));
  });
const vueltas = async (n = 4) => {
  for (let i = 0; i < n; i++) await tick();
};
const puerta = () => {
  let abrir!: () => void;
  const p = new Promise<void>(r => (abrir = r));
  return {p, abrir};
};
const disco = (k: string) => AS.__INTERNAL_MOCK_STORAGE__[k] ?? null;

beforeEach(async () => {
  cleanup();
  cola = Promise.resolve();
  retenerRespaldo = null;
  respaldoPedido = false;
  prepAccount.__resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  await AsyncStorage.clear();
});
afterEach(() => cleanup());

type Caso = 'multiSet en vuelo' | 'turno';

/**
 * Corre el respaldo con `editar` en la ventana del caso, y devuelve los
 * controles: si el `multiSet` del respaldo estaba pedido al editar.
 */
async function respaldoConEdicion(
  caso: Caso,
  payload: BackupPayload,
  editar: () => void | Promise<unknown>,
) {
  const g = puerta();
  let store: Promise<void> | null = null;
  const turno = jest.spyOn(prepAccount, 'prepMultiSet');
  if (caso === 'multiSet en vuelo') {
    retenerRespaldo = g.p;
  } else {
    // Una escritura de la Mesa tiene el turno: `prepMultiSet` espera.
    store = prepAccount.prepWrite(Promise.resolve('@prep_notes'), () => g.p);
    await vueltas(1);
  }
  const imp = importBackup(payload);
  if (caso === 'multiSet en vuelo') {
    for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
  } else {
    for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++) await tick();
  }
  turno.mockRestore();
  const pedidoAlEditar = respaldoPedido;
  // Sin esperarla: sin retener, su escritura espera detras del `multiSet`.
  let edicion: unknown;
  await act(async () => {
    edicion = editar();
  });
  await vueltas(2);
  g.abrir();
  await act(async () => {
    await store;
    await imp;
    await edicion;
  });
  await vueltas();
  return {pedidoAlEditar};
}

describe('R9-284: ReadingProgressContext', () => {
  let prog: ReadingProgressContextType | null = null;
  function Capture() {
    prog = useReadingProgress();
    return <Text>p</Text>;
  }

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'lo restaurado y lo leido durante el respaldo (%s)',
    async caso => {
      // En disco, Luke 2 al 50; el respaldo trae John 3 al 100; durante el
      // respaldo se lee Mark 1 al 30 y Luke 2 al 80.
      AS.__INTERNAL_MOCK_STORAGE__.readingProgress = JSON.stringify({
        Luke: {'2': 50},
      });
      render(
        <ReadingProgressProvider>
          <Capture />
        </ReadingProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo({}, {chapterProgressMap: {John: {'3': 100}}}),
        () => {
          prog!.updateChapterProgress('Mark', '1', 30);
        },
      );
      await act(async () => {
        prog!.updateChapterProgress('Luke', '2', 80);
      });
      await vueltas();

      // Sin retener, con el `multiSet` en vuelo, la escritura de Mark corria
      // detras y llevaba Luke+Mark: la recarga lo leia, y John se perdia. Con
      // el turno tomado, corria antes y el respaldo la borraba: Mark se perdia.
      expect({
        pedidoAlEditar,
        pantalla: prog!.progress,
        disco: JSON.parse(disco('readingProgress')!),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        pantalla: {John: {'3': 100}, Mark: {'1': 30}, Luke: {'2': 80}},
        disco: {John: {'3': 100}, Mark: {'1': 30}, Luke: {'2': 80}},
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'lo leido durante el respaldo no baja un capitulo restaurado (%s)',
    async caso => {
      // En disco, Luke 2 al 10; el respaldo lo trae al 90; durante el
      // respaldo se lee al 50 (mas que el 10 de la memoria de antes).
      AS.__INTERNAL_MOCK_STORAGE__.readingProgress = JSON.stringify({
        Luke: {'2': 10},
      });
      render(
        <ReadingProgressProvider>
          <Capture />
        </ReadingProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo({}, {chapterProgressMap: {Luke: {'2': 90}}}),
        () => {
          prog!.updateChapterProgress('Luke', '2', 50);
        },
      );

      // Sin la guarda del maximo al poner lo leido sobre lo restaurado, el
      // 50 de la ventana pisaba el 90 del respaldo.
      expect({
        pedidoAlEditar,
        pantalla: prog!.progress,
        disco: JSON.parse(disco('readingProgress')!),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        pantalla: {Luke: {'2': 90}},
        disco: {Luke: {'2': 90}},
      });
    },
  );
});

describe('R9-284: ReadingPlanProgressContext', () => {
  let plan: ReturnType<typeof useReadingPlanProgress> | null = null;
  function Capture() {
    plan = useReadingPlanProgress();
    return <Text>r</Text>;
  }
  const R = '2026-01-02T00:00:00.000Z';

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'lo restaurado y lo marcado durante el respaldo (%s)',
    async caso => {
      // En disco, nt-30 con el dia 1 y Salmos 45:1 leido; el respaldo trae
      // nt-30 con los dias 1 y 2, y Mateo 1 leido. Durante el respaldo se
      // marca el dia 1 de proverbs-month y se lee Genesis 50; despues, el
      // dia 3 de nt-30.
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1], startedAt: R},
      });
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_read_chapters'] =
        JSON.stringify({'19:45': true});
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'nt-30': {completedDays: [1, 2], startedAt: R},
            },
            readingPlanReadChapters: {'40:1': true},
          },
          {},
        ),
        () =>
          Promise.all([
            plan!.toggleDay('proverbs-month', 1),
            plan!.markChapterRead(1, 50),
          ]),
      );
      await act(async () => {
        await plan!.toggleDay('nt-30', 3);
      });
      await vueltas();

      // Sin retener, con el `multiSet` en vuelo, las escrituras corrian
      // detras con los mapas de antes: la recarga los leia, y nt-30 volvia al
      // dia 1 y Mateo 1 se perdia. Con el turno tomado, corrian antes y el
      // respaldo las borraba: proverbs-month y Genesis 50 se perdian.
      const progreso = {
        'nt-30': {completedDays: [1, 2, 3], startedAt: R},
        'proverbs-month': {completedDays: [1], startedAt: expect.any(String)},
      };
      const leidos = {'40:1': true, '1:50': true};
      expect({
        pedidoAlEditar,
        pantalla: {
          nt30: plan!.getCompletedDays('nt-30'),
          proverbs: plan!.getCompletedDays('proverbs-month'),
          mateo1: plan!.isChapterRead(40, 1),
          genesis50: plan!.isChapterRead(1, 50),
          salmo45: plan!.isChapterRead(19, 45),
        },
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        leidos: JSON.parse(disco('@reading_plan_read_chapters')!),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        pantalla: {
          nt30: [1, 2, 3],
          proverbs: [1],
          mateo1: true,
          genesis50: true,
          salmo45: false,
        },
        progreso,
        leidos,
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'un plan que el respaldo trae, editado durante el respaldo (%s)',
    async caso => {
      // En disco, nt-30 y proverbs-month con el dia 1; el respaldo trae los
      // dos con los dias 1 a 10 (nt-30 con otro inicio). Durante el respaldo
      // se marca el dia 11 de nt-30, se desmarca su dia 1, se marca y se
      // desmarca su dia 12 (cuenta lo ultimo), y se lee Proverbios 12 (el
      // lector completa solo el dia 12 de proverbs-month).
      const R2 = '2025-12-01T00:00:00.000Z';
      const diez = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1], startedAt: R},
        'proverbs-month': {completedDays: [1], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'nt-30': {completedDays: diez, startedAt: R2},
              'proverbs-month': {completedDays: diez, startedAt: R},
            },
          },
          {},
        ),
        async () => {
          await plan!.toggleDay('nt-30', 11);
          await plan!.toggleDay('nt-30', 1);
          await plan!.toggleDay('nt-30', 12);
          await plan!.toggleDay('nt-30', 12);
          await plan!.markChapterRead(20, 12);
        },
      );
      await vueltas();

      // Con la entrada editada puesta entera, los dias restaurados del plan
      // se perdian: nt-30 quedaba [11] y proverbs-month [1, 12].
      const progreso = {
        'nt-30': {
          completedDays: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
          startedAt: R2,
        },
        'proverbs-month': {completedDays: [...diez, 12], startedAt: R},
      };
      expect({
        pedidoAlEditar,
        pantalla: {
          nt30: plan!.getCompletedDays('nt-30'),
          proverbs: plan!.getCompletedDays('proverbs-month'),
        },
        progreso: JSON.parse(disco('@reading_plan_progress')!),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        pantalla: {
          nt30: progreso['nt-30'].completedDays,
          proverbs: progreso['proverbs-month'].completedDays,
        },
        progreso,
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'las marcas de la ventana cuentan netas (%s)',
    async caso => {
      // En disco, nt-30 y psalms-30 con 1 a 5; el respaldo los trae con 1 a
      // 8. Durante el respaldo se marca y se desmarca el dia 6 de nt-30; en
      // psalms-30 se desmarca y se vuelve a marcar el 2, y se desmarca el 3.
      const ocho = [1, 2, 3, 4, 5, 6, 7, 8];
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        'psalms-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'nt-30': {completedDays: ocho, startedAt: R},
              'psalms-30': {completedDays: ocho, startedAt: R},
            },
          },
          {},
        ),
        async () => {
          await plan!.toggleDay('nt-30', 6);
          await plan!.toggleDay('nt-30', 6);
          await plan!.toggleDay('psalms-30', 2);
          await plan!.toggleDay('psalms-30', 2);
          await plan!.toggleDay('psalms-30', 3);
        },
      );
      await vueltas();

      // Con la ultima marca de cada dia, el 6 desmarcado salia de lo
      // restaurado: nt-30 quedaba sin el 6, que el respaldo traia y la
      // ventana dejo como estaba. El 3 de psalms-30, desmarcado, si sale.
      expect(JSON.parse(disco('@reading_plan_progress')!)).toEqual({
        'nt-30': {completedDays: ocho, startedAt: R},
        'psalms-30': {completedDays: [1, 2, 4, 5, 6, 7, 8], startedAt: R},
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'lo que no es marcar dias deja la entrada restaurada (%s)',
    async caso => {
      // En disco, nt-30 y proverbs-month con el dia 1, iam-7 con el 1,
      // psalms-30 con el 1 y el 2, y gospels-40 con solo la duracion elegida
      // (sin inicio). El respaldo trae nt-30, proverbs-month y psalms-30 con
      // los dias 1 a 10, iam-7 con 1 a 6, y gospels-40 igual que en disco.
      // Durante el respaldo se borra el
      // progreso de nt-30, se reinicia proverbs-month, se marca el dia 7 de
      // iam-7 (con lo restaurado, el plan entero) y el 1 de gospels-40, y
      // psalms-30 pasa a 15 dias (sus numeros de dia son otros capitulos).
      const R2 = '2025-12-01T00:00:00.000Z';
      const diez = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const soloDuracion = {
        completedDays: [],
        startedAt: '',
        customDuration: 20,
      };
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1], startedAt: R},
        'proverbs-month': {completedDays: [1], startedAt: R},
        'iam-7': {completedDays: [1], startedAt: R},
        'gospels-40': soloDuracion,
        'psalms-30': {completedDays: [1, 2], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'nt-30': {completedDays: diez, startedAt: R2},
              'proverbs-month': {completedDays: diez, startedAt: R2},
              'iam-7': {completedDays: [1, 2, 3, 4, 5, 6], startedAt: R2},
              'gospels-40': soloDuracion,
              'psalms-30': {completedDays: diez, startedAt: R2},
            },
          },
          {},
        ),
        async () => {
          await plan!.clearPlanProgress('nt-30');
          await plan!.restartPlan('proverbs-month');
          await plan!.toggleDay('iam-7', 7);
          await plan!.toggleDay('gospels-40', 1);
          await plan!.changePlanDuration('psalms-30', 15);
        },
      );
      await vueltas();

      // Con la entrada editada puesta entera, nt-30 desaparecia y
      // proverbs-month quedaba sin dias y con otro inicio. Sin el sello al
      // juntar, iam-7 quedaba entero sin `completedAt`; sin el inicio de la
      // primera marca, gospels-40 quedaba con un dia y sin empezar. Puesta
      // como dias, la duracion nueva de psalms-30 mezclaba dos numeraciones.
      expect(JSON.parse(disco('@reading_plan_progress')!)).toEqual({
        'nt-30': {completedDays: diez, startedAt: R2},
        'proverbs-month': {completedDays: diez, startedAt: R2},
        'iam-7': {
          completedDays: [1, 2, 3, 4, 5, 6, 7],
          startedAt: R2,
          completedAt: expect.any(String),
        },
        'gospels-40': {
          completedDays: [1],
          startedAt: expect.stringMatching(/^\d{4}-/),
          customDuration: 20,
        },
        'psalms-30': {completedDays: diez, startedAt: R2},
      });
      expect(plan!.getCompletedDays('nt-30')).toEqual(diez);
      expect(plan!.getStartedAt('proverbs-month')).toBe(R2);
    },
  );

  it.each([
    ['sin planes', 'multiSet en vuelo'],
    ['sin planes', 'turno'],
    ['planes []', 'multiSet en vuelo'],
    ['planes []', 'turno'],
    ['multiSet rechaza', 'multiSet en vuelo'],
    ['multiSet rechaza', 'turno'],
  ] as const)(
    'si la recarga lee la entrada de antes, queda la editada (respaldo %s, %s)',
    async (respaldoTrae, caso) => {
      // En disco, nt-30 con 1 a 5, psalms-30 con 1 y 2, e iam-7 con el 1.
      // El respaldo no deja nada en la clave de los planes: no la trae, la
      // trae `[]` (no es un mapa), o su `multiSet` rechaza (y trae otro
      // nt-30). Durante el respaldo se borra nt-30, se reinicia psalms-30,
      // y en iam-7 se marca el dia 2 y despues se reinicia.
      const R2 = '2025-12-01T00:00:00.000Z';
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        'psalms-30': {completedDays: [1, 2], startedAt: R},
        'iam-7': {completedDays: [1], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const user =
        respaldoTrae === 'sin planes'
          ? {}
          : respaldoTrae === 'planes []'
            ? {readingPlanProgress: []}
            : {
                readingPlanProgress: {
                  'nt-30': {completedDays: [1, 2, 3, 4, 5, 6], startedAt: R2},
                },
              };
      const ms = AS.multiSet.getMockImplementation()!;
      if (respaldoTrae === 'multiSet rechaza') {
        AS.multiSet.mockImplementation(
          (pairs: Array<[string, string]>, cb?: unknown) => {
            if (pairs.length < 2) return ms(pairs, cb);
            respaldoPedido = true;
            const retener = retenerRespaldo;
            return encolar(async () => {
              if (retener) await retener;
              throw new Error('lleno');
            });
          },
        );
      }
      try {
        await respaldoConEdicion(
          caso,
          respaldo(user, {chapterProgressMap: {John: {'3': 100}}}),
          async () => {
            await plan!.clearPlanProgress('nt-30');
            await plan!.restartPlan('psalms-30');
            await plan!.toggleDay('iam-7', 2);
            await plan!.restartPlan('iam-7');
          },
        );
      } finally {
        AS.multiSet.mockImplementation(ms);
      }
      await vueltas();

      // Con `restoredWins` para cualquier entrada leida, la recarga traia
      // la entrada de antes: nt-30 volvia con 1 a 5, psalms-30 con 1 y 2 e
      // iam-7 con el 1, como si el usuario no hubiera borrado ni reiniciado.
      const reiniciado = {
        completedDays: [],
        startedAt: expect.not.stringMatching(R),
      };
      expect({
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        nt30: plan!.getCompletedDays('nt-30'),
      }).toEqual({
        progreso: {'psalms-30': reiniciado, 'iam-7': reiniciado},
        nt30: [],
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'si fallo una escritura de antes, la recarga compara con el disco y no con la memoria (%s)',
    async caso => {
      // En disco, nt-30 con 1 a 5. Antes del respaldo se marca el dia 6 y
      // su escritura falla (memoria 1 a 6, disco 1 a 5). El respaldo no trae
      // planes; durante el respaldo se borra nt-30.
      const PK = '@reading_plan_progress';
      AS.__INTERNAL_MOCK_STORAGE__[PK] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const ms = AS.multiSet.getMockImplementation()!;
      let fallarUna = true;
      AS.multiSet.mockImplementation(
        (pairs: Array<[string, string]>, cb?: unknown) => {
          if (fallarUna && pairs.length === 1 && pairs[0][0] === PK) {
            fallarUna = false;
            return encolar(() => Promise.reject(new Error('lleno')));
          }
          return ms(pairs, cb);
        },
      );
      try {
        await act(async () => {
          await plan!.toggleDay('nt-30', 6);
        });
        await vueltas();
      } finally {
        AS.multiSet.mockImplementation(ms);
      }
      const antes = {
        memoria: plan!.getCompletedDays('nt-30'),
        disco: JSON.parse(disco(PK)!)['nt-30'].completedDays,
      };
      await respaldoConEdicion(
        caso,
        respaldo({}, {chapterProgressMap: {John: {'3': 100}}}),
        () => plan!.clearPlanProgress('nt-30'),
      );
      await vueltas();

      // Con la entrada de antes tomada de la memoria (1 a 6), la que leia la
      // recarga (1 a 5, la del disco) parecia restaurada y ganaba: nt-30
      // volvia con 1 a 5 aunque se borro y el respaldo no lo traia.
      expect({
        antes,
        progreso: JSON.parse(disco(PK)!),
        nt30: plan!.getCompletedDays('nt-30'),
      }).toEqual({
        antes: {memoria: [1, 2, 3, 4, 5, 6], disco: [1, 2, 3, 4, 5]}, // CONTROL
        progreso: {},
        nt30: [],
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'una escritura que salio bien antes del respaldo es la entrada de antes (%s)',
    async caso => {
      // En disco, nt-30 con 1 a 5. Antes del respaldo se marca el dia 6 y
      // su escritura sale bien (disco 1 a 6). El respaldo no trae planes;
      // durante el respaldo se borra nt-30.
      const PK = '@reading_plan_progress';
      AS.__INTERNAL_MOCK_STORAGE__[PK] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await act(async () => {
        await plan!.toggleDay('nt-30', 6);
      });
      await vueltas();
      const antes = JSON.parse(disco(PK)!)['nt-30'].completedDays;
      await respaldoConEdicion(
        caso,
        respaldo({}, {chapterProgressMap: {John: {'3': 100}}}),
        () => plan!.clearPlanProgress('nt-30'),
      );
      await vueltas();

      // Sin poner al dia el disco tras escribir, la entrada de antes seguia
      // siendo la leida al montar (1 a 5): la de la recarga (1 a 6) parecia
      // restaurada y ganaba, y nt-30 volvia con 1 a 6 aunque se borro.
      expect({
        antes,
        progreso: JSON.parse(disco(PK)!),
        nt30: plan!.getCompletedDays('nt-30'),
      }).toEqual({
        antes: [1, 2, 3, 4, 5, 6], // CONTROL: la escritura salio bien
        progreso: {},
        nt30: [],
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'si fallo una escritura de antes, las marcas netas se cuentan contra la memoria (%s)',
    async caso => {
      // En disco, nt-30 con 1 a 5. Antes del respaldo se marca el dia 6 y
      // su escritura falla (memoria 1 a 6, disco 1 a 5). El respaldo trae
      // nt-30 con 1 a 8; durante el respaldo se desmarca el dia 6.
      const PK = '@reading_plan_progress';
      const ocho = [1, 2, 3, 4, 5, 6, 7, 8];
      AS.__INTERNAL_MOCK_STORAGE__[PK] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const ms = AS.multiSet.getMockImplementation()!;
      let fallarUna = true;
      AS.multiSet.mockImplementation(
        (pairs: Array<[string, string]>, cb?: unknown) => {
          if (fallarUna && pairs.length === 1 && pairs[0][0] === PK) {
            fallarUna = false;
            return encolar(() => Promise.reject(new Error('lleno')));
          }
          return ms(pairs, cb);
        },
      );
      try {
        await act(async () => {
          await plan!.toggleDay('nt-30', 6);
        });
        await vueltas();
      } finally {
        AS.multiSet.mockImplementation(ms);
      }
      const antes = {
        memoria: plan!.getCompletedDays('nt-30'),
        disco: JSON.parse(disco(PK)!)['nt-30'].completedDays,
      };
      await respaldoConEdicion(
        caso,
        respaldo(
          {readingPlanProgress: {'nt-30': {completedDays: ocho, startedAt: R}}},
          {},
        ),
        () => plan!.toggleDay('nt-30', 6),
      );
      await vueltas();

      // Contadas contra el disco (1 a 5, sin el 6), desmarcar el 6 no era
      // una baja: nt-30 quedaba con 1 a 8 aunque en pantalla se desmarco.
      const quedan = [1, 2, 3, 4, 5, 7, 8];
      expect({
        antes,
        progreso: JSON.parse(disco(PK)!),
        nt30: plan!.getCompletedDays('nt-30'),
      }).toEqual({
        antes: {memoria: [1, 2, 3, 4, 5, 6], disco: [1, 2, 3, 4, 5]}, // CONTROL
        progreso: {'nt-30': {completedDays: quedan, startedAt: R}},
        nt30: quedan,
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'una entrada restaurada que difiere de la de antes en un solo campo gana (%s)',
    async caso => {
      // En disco, nt-30 con 1 a 5, psalms-30 con 1 a 5, iam-7 con 1 y 2, y
      // gospels-40 con 1 y 2. El respaldo los trae casi iguales: nt-30 con 2
      // a 6 (la misma cantidad de dias), psalms-30 con otro inicio, iam-7 con
      // `completedAt`, y gospels-40 con 20 dias. Durante el respaldo se borra
      // el progreso de los cuatro.
      const R2 = '2025-12-01T00:00:00.000Z';
      const S = '2025-11-01T00:00:00.000Z';
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        'psalms-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        'iam-7': {completedDays: [1, 2], startedAt: R},
        'gospels-40': {completedDays: [1, 2], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const restaurado = {
        'nt-30': {completedDays: [2, 3, 4, 5, 6], startedAt: R},
        'psalms-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R2},
        'iam-7': {completedDays: [1, 2], startedAt: R, completedAt: S},
        'gospels-40': {completedDays: [1, 2], startedAt: R, customDuration: 20},
      };
      await respaldoConEdicion(
        caso,
        respaldo({readingPlanProgress: restaurado}, {}),
        async () => {
          for (const id of Object.keys(restaurado)) {
            await plan!.clearPlanProgress(id);
          }
        },
      );
      await vueltas();

      // Si la comparacion con la entrada de antes no mirara uno de esos
      // campos (los dias, el inicio, el sello o la duracion), la entrada
      // restaurada pareceria la de antes y el borrado de la ventana la
      // quitaba: el plan desaparecia aunque el respaldo lo traia.
      expect(JSON.parse(disco('@reading_plan_progress')!)).toEqual(restaurado);
    },
  );

  const prov = (n: number) =>
    Object.fromEntries(
      Array.from({length: n}, (_, i) => [`20:${i + 1}`, true as const]),
    );

  it.each([
    ['la memoria tenia menos leidos', 'multiSet en vuelo'],
    ['la memoria tenia menos leidos', 'turno'],
    ['la memoria tenia mas leidos', 'multiSet en vuelo'],
    ['la memoria tenia mas leidos', 'turno'],
  ] as const)(
    'un reinicio en la ventana no quita los leidos restaurados si gana la entrada restaurada (%s, %s)',
    async (memoria, caso) => {
      // El respaldo trae proverbs-month con 1 a 5 y Proverbios 1 a 5 y
      // Mateo 1 leidos. En disco, proverbs-month con el dia 1 y Proverbios 1
      // leido, o con 1 a 6 y Proverbios 1 a 6. Durante el respaldo se
      // reinicia proverbs-month y despues se lee Proverbios 7 (el lector
      // completa su dia 7).
      const menos = memoria === 'la memoria tenia menos leidos';
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'proverbs-month': {
          completedDays: menos ? [1] : [1, 2, 3, 4, 5, 6],
          startedAt: R,
        },
      });
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_read_chapters'] =
        JSON.stringify(prov(menos ? 1 : 6));
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'proverbs-month': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
            },
            readingPlanReadChapters: {...prov(5), '40:1': true},
          },
          {},
        ),
        async () => {
          await plan!.restartPlan('proverbs-month');
          await plan!.markChapterRead(20, 7);
        },
      );
      await vueltas();

      // Las bajas del reinicio se ponian aunque ganara la entrada
      // restaurada: quedaba proverbs-month con 1 a 5 y, de lo leido, Mateo 1
      // y Proverbios 7 (y Proverbios 2 a 5 si la memoria no los tenia).
      const leidos = {...prov(5), '40:1': true, '20:7': true};
      expect({
        pedidoAlEditar,
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        leidos: JSON.parse(disco('@reading_plan_read_chapters')!),
        pantalla: [1, 5, 6, 7].map(c => plan!.isChapterRead(20, c)),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        progreso: {
          'proverbs-month': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        },
        leidos,
        pantalla: [true, true, false, true],
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'un reinicio en la ventana quita los leidos si queda la entrada editada (%s)',
    async caso => {
      // En disco, proverbs-month con 1 y 2, y Proverbios 1 y 2 y Mateo 1
      // leidos; el respaldo no trae planes ni leidos. Durante el respaldo se
      // lee Proverbios 3, se reinicia proverbs-month y se lee Proverbios 1
      // (el lector completa su dia 1).
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'proverbs-month': {completedDays: [1, 2], startedAt: R},
      });
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_read_chapters'] =
        JSON.stringify({...prov(2), '40:1': true});
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo({}, {chapterProgressMap: {John: {'3': 100}}}),
        async () => {
          await plan!.markChapterRead(20, 3);
          await plan!.restartPlan('proverbs-month');
          await plan!.markChapterRead(20, 1);
        },
      );
      await vueltas();

      // Sin recordar las bajas de la ventana, la recarga traia Proverbios 2
      // leido y Proverbios 3 quedaba leido.
      expect({
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        leidos: JSON.parse(disco('@reading_plan_read_chapters')!),
        pantalla: [1, 2, 3].map(c => plan!.isChapterRead(20, c)),
      }).toEqual({
        progreso: {
          'proverbs-month': {
            completedDays: [1],
            startedAt: expect.not.stringMatching(R),
          },
        },
        leidos: {'20:1': true, '40:1': true},
        pantalla: [true, false, false],
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'dos planes reinician el mismo capitulo: manda el que queda editado (%s)',
    async caso => {
      // proverbs-month y wisdom-31 leen los dos Proverbios 1 y 2. En disco,
      // proverbs-month con 1 y 2, wisdom-31 con el 1, y Proverbios 1 y 2 y
      // Mateo 1 leidos. El respaldo trae proverbs-month con 1 a 5 (gana la
      // restaurada), wisdom-31 igual que en disco (queda la editada) y los
      // mismos leidos. Durante el respaldo se reinicia proverbs-month y
      // despues wisdom-31 (ya no hay Proverbios leidos que quitar).
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'proverbs-month': {completedDays: [1, 2], startedAt: R},
        'wisdom-31': {completedDays: [1], startedAt: R},
      });
      const leidos = {...prov(2), '40:1': true};
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_read_chapters'] =
        JSON.stringify(leidos);
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'proverbs-month': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
              'wisdom-31': {completedDays: [1], startedAt: R},
            },
            readingPlanReadChapters: leidos,
          },
          {},
        ),
        async () => {
          await plan!.restartPlan('proverbs-month');
          await plan!.restartPlan('wisdom-31');
        },
      );
      await vueltas();

      // Con solo las bajas que cambiaron la memoria, Proverbios 1 y 2 eran
      // del reinicio de proverbs-month (vetado): quedaban leidos, y
      // wisdom-31 reiniciado los tenia.
      expect({
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        leidos: JSON.parse(disco('@reading_plan_read_chapters')!),
      }).toEqual({
        progreso: {
          'proverbs-month': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
          'wisdom-31': {
            completedDays: [],
            startedAt: expect.not.stringMatching(R),
          },
        },
        leidos: {'40:1': true},
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'con otra duracion en el respaldo, los dias marcados no se ponen (%s)',
    async caso => {
      // En disco, psalms-30 con 30 dias y el dia 1, nt-30 con 15 dias y el
      // dia 1, y proverbs-month con 31 dias y el dia 1. El respaldo trae
      // psalms-30 con 15 dias y 1 a 14, nt-30 con 30 dias y 1 a 10, y
      // proverbs-month con 10 dias y 1 a 9. Durante el respaldo se marca el
      // dia 20 de psalms-30 y el 12 de nt-30, y se lee Proverbios 20 (el
      // lector completa solo el dia 20 de proverbs-month en 31 dias).
      const catorce = Array.from({length: 14}, (_, i) => i + 1);
      const diez = catorce.slice(0, 10);
      const restaurado = {
        'psalms-30': {completedDays: catorce, startedAt: R, customDuration: 15},
        'nt-30': {completedDays: diez, startedAt: R},
        'proverbs-month': {
          completedDays: diez.slice(0, 9),
          startedAt: R,
          customDuration: 10,
        },
      };
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'psalms-30': {completedDays: [1], startedAt: R},
        'nt-30': {completedDays: [1], startedAt: R, customDuration: 15},
        'proverbs-month': {completedDays: [1], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo({readingPlanProgress: restaurado}, {}),
        async () => {
          await plan!.toggleDay('psalms-30', 20);
          await plan!.toggleDay('nt-30', 12);
          await plan!.markChapterRead(20, 20);
        },
      );
      await vueltas();

      // Puestos como dias sobre otra numeracion, psalms-30 quedaba con
      // [1..14, 20] y `completedAt` (el dia 15 nunca se leyo), nt-30 con
      // [1..10, 12], y proverbs-month con [1..9, 20] y `completedAt`.
      expect({
        pedidoAlEditar,
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        sellos: [
          plan!.getCompletedAt('psalms-30'),
          plan!.getCompletedAt('proverbs-month'),
        ],
        proverbios20: plan!.isChapterRead(20, 20),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        progreso: restaurado,
        sellos: [null, null],
        proverbios20: true,
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'cambiar la duracion en la ventana a la del respaldo no borra sus dias (%s)',
    async caso => {
      // En disco, psalms-30 con 30 dias y 1 a 10. El respaldo lo trae con 15
      // dias y 1 a 12. Durante el respaldo se pasa a 15 dias (sus dias
      // marcados viajan por capitulo) y se marca el 13.
      const doce = Array.from({length: 12}, (_, i) => i + 1);
      const restaurado = {
        'psalms-30': {completedDays: doce, startedAt: R, customDuration: 15},
      };
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'psalms-30': {completedDays: doce.slice(0, 10), startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo({readingPlanProgress: restaurado}, {}),
        async () => {
          await plan!.changePlanDuration('psalms-30', 15);
          await plan!.toggleDay('psalms-30', 13);
        },
      );
      await vueltas();
      // Lo que el cambio deja en memoria: menos dias que los 10 de antes.
      const salmos = READING_PLANS.find(p => p.id === 'psalms-30')!;
      const viajan = carryCompletedDays(
        effectivePlanDays(salmos),
        doce.slice(0, 10),
        effectivePlanDays(salmos, 15),
      ).completedDays;

      // Puesto como marcas, el cambio de duracion quitaba los dias que no
      // viajaron (con la misma duracion en los dos lados, se ponian): de lo
      // restaurado se borraban los que la memoria no tenia en 15 dias.
      expect({
        viajanMenos: viajan.length < 10,
        progreso: JSON.parse(disco('@reading_plan_progress')!),
      }).toEqual({
        viajanMenos: true, // CONTROL: el cambio quita dias en memoria
        progreso: restaurado,
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'una duracion que da los mismos dias no impide poner lo marcado (%s)',
    async caso => {
      // En disco, nt-30 con 1 a 5 y sus 30 dias elegidos a mano, psalms-30
      // con 1 a 5 sin duracion, e iam-7 (no se reparte) con el 1. El
      // respaldo trae nt-30 con 1 a 8 sin duracion, psalms-30 con 1 a 8 y 30
      // dias, e iam-7 con 1 a 3 y 3 dias (que no cambian sus dias). Durante
      // el respaldo se marca el dia 9 de nt-30 y de psalms-30 y el 4 de iam-7.
      const ocho = [1, 2, 3, 4, 5, 6, 7, 8];
      AS.__INTERNAL_MOCK_STORAGE__['@reading_plan_progress'] = JSON.stringify({
        'nt-30': {
          completedDays: [1, 2, 3, 4, 5],
          startedAt: R,
          customDuration: 30,
        },
        'psalms-30': {completedDays: [1, 2, 3, 4, 5], startedAt: R},
        'iam-7': {completedDays: [1], startedAt: R},
      });
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'nt-30': {completedDays: ocho, startedAt: R},
              'psalms-30': {
                completedDays: ocho,
                startedAt: R,
                customDuration: 30,
              },
              'iam-7': {
                completedDays: [1, 2, 3],
                startedAt: R,
                customDuration: 3,
              },
            },
          },
          {},
        ),
        async () => {
          await plan!.toggleDay('nt-30', 9);
          await plan!.toggleDay('psalms-30', 9);
          await plan!.toggleDay('iam-7', 4);
        },
      );
      await vueltas();

      // Con las duraciones crudas, sin duracion contra los 30 dias por
      // defecto (o los 3 de un plan que no se reparte) contaban como otra
      // duracion: quedaba lo restaurado y el dia marcado se perdia.
      expect(JSON.parse(disco('@reading_plan_progress')!)).toEqual({
        'nt-30': {completedDays: [...ocho, 9], startedAt: R},
        'psalms-30': {
          completedDays: [...ocho, 9],
          startedAt: R,
          customDuration: 30,
        },
        'iam-7': {completedDays: [1, 2, 3, 4], startedAt: R, customDuration: 3},
      });
    },
  );

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'la primera marca de la ventana empieza un plan restaurado sin inicio (%s)',
    async caso => {
      // En disco, gospels-40 sin progreso. El respaldo lo trae sin empezar,
      // con sus 40 dias elegidos a mano (el selector subido y vuelto).
      // Durante el respaldo se marca su dia 1, que lo empieza.
      render(
        <ReadingPlanProgressProvider>
          <Capture />
        </ReadingPlanProgressProvider>,
      );
      await vueltas();
      await respaldoConEdicion(
        caso,
        respaldo(
          {
            readingPlanProgress: {
              'gospels-40': {
                completedDays: [],
                startedAt: '',
                customDuration: 40,
              },
            },
          },
          {},
        ),
        () => plan!.toggleDay('gospels-40', 1),
      );
      await vueltas();

      // Sin el inicio de la primera marca, gospels-40 quedaba con el dia 1 y
      // sin empezar (el ritmo lo daba por no empezado).
      expect({
        progreso: JSON.parse(disco('@reading_plan_progress')!),
        inicio: plan!.getStartedAt('gospels-40'),
      }).toEqual({
        progreso: {
          'gospels-40': {
            completedDays: [1],
            startedAt: expect.stringMatching(/^\d{4}-/),
            customDuration: 40,
          },
        },
        inicio: expect.stringMatching(/^\d{4}-/),
      });
    },
  );
});

describe('R9-284: ReaderPreferencesContext', () => {
  let prefs: ReturnType<typeof useReaderPreferences> | null = null;
  function Capture() {
    prefs = useReaderPreferences();
    return <Text>f</Text>;
  }

  it.each(['multiSet en vuelo', 'turno'] as const)(
    'lo restaurado y lo cambiado durante el respaldo (%s)',
    async caso => {
      // En disco, letra 20; el respaldo trae letra 24 y margen grande.
      // Durante el respaldo se justifica el texto; despues, pantalla
      // encendida.
      AS.__INTERNAL_MOCK_STORAGE__['@reader_preferences'] = JSON.stringify({
        ...DEFAULT_READER_PREFERENCES,
        fontSize: 20,
      });
      render(
        <ReaderPreferencesProvider>
          <Capture />
        </ReaderPreferencesProvider>,
      );
      await vueltas();
      const {pedidoAlEditar} = await respaldoConEdicion(
        caso,
        respaldo(
          {
            readerPreferencesFull: {
              ...DEFAULT_READER_PREFERENCES,
              fontSize: 24,
              margin: 'large',
            },
          },
          {},
        ),
        () => prefs!.setTextAlign('justify'),
      );
      await act(async () => {
        prefs!.setKeepScreenAwake(true);
      });
      await vueltas();

      // Sin retener, con el `multiSet` en vuelo, el efecto escribia la letra
      // 20 detras de el: la recarga la leia, y la letra 24 y el margen se
      // perdian. Con el turno tomado, escribia antes y el respaldo lo
      // borraba: el texto justificado se perdia.
      const esperado = {
        ...DEFAULT_READER_PREFERENCES,
        fontSize: 24,
        margin: 'large',
        textAlign: 'justify',
        keepScreenAwake: true,
      };
      expect({
        pedidoAlEditar,
        pantalla: prefs!.preferences,
        disco: JSON.parse(disco('@reader_preferences')!),
      }).toEqual({
        pedidoAlEditar: caso === 'multiSet en vuelo', // CONTROL: la ventana del caso
        pantalla: esperado,
        disco: esperado,
      });
    },
  );

  it.each([
    ['sin blob', 'multiSet en vuelo'],
    ['sin blob', 'turno'],
    ['con blob', 'multiSet en vuelo'],
    ['con blob', 'turno'],
  ] as const)(
    'una lectura que vuelve en la retencion no gasta lo cambiado (%s, %s)',
    async (blob, caso) => {
      // La primera lectura del provider tarda y vuelve durante el respaldo,
      // despues de justificar el texto. Sin blob: el disco no tiene
      // preferencias y el respaldo no las trae. Con blob: en disco letra
      // 20; el respaldo trae letra 24 y margen grande.
      const PK = '@reader_preferences';
      if (blob === 'con blob') {
        AS.__INTERNAL_MOCK_STORAGE__[PK] = JSON.stringify({
          ...DEFAULT_READER_PREFERENCES,
          fontSize: 20,
        });
      }
      const mg = AS.multiGet.getMockImplementation()!;
      const lectura = puerta();
      let retenerLectura = true;
      AS.multiGet.mockImplementation((keys: string[], cb?: unknown) => {
        if (retenerLectura && keys[0] === PK) {
          retenerLectura = false;
          return lectura.p.then(() => mg(keys, cb));
        }
        return mg(keys, cb);
      });
      try {
        render(
          <ReaderPreferencesProvider>
            <Capture />
          </ReaderPreferencesProvider>,
        );
        await vueltas();
        await respaldoConEdicion(
          caso,
          respaldo(
            blob === 'con blob'
              ? {
                  readerPreferencesFull: {
                    ...DEFAULT_READER_PREFERENCES,
                    fontSize: 24,
                    margin: 'large',
                  },
                }
              : {},
            {},
          ),
          () => {
            prefs!.setTextAlign('justify');
            lectura.abrir();
          },
        );
      } finally {
        AS.multiGet.mockImplementation(mg);
      }
      await vueltas();

      // Si la lectura de la retencion vaciaba el parche, la recarga no lo
      // ponia: con blob, quedaba el texto a la izquierda del respaldo; sin
      // blob, nada se escribia. Sin blob y sin la rama que escribe lo
      // cambiado al recargar, el disco tambien quedaba sin preferencias.
      const esperado = {
        ...DEFAULT_READER_PREFERENCES,
        ...(blob === 'con blob' ? {fontSize: 24, margin: 'large'} : {}),
        textAlign: 'justify',
      };
      expect({
        retenida: !retenerLectura, // CONTROL: la primera lectura espero
        pantalla: prefs!.preferences,
        disco: JSON.parse(disco(PK) ?? 'null'),
      }).toEqual({retenida: true, pantalla: esperado, disco: esperado});
    },
  );
});
