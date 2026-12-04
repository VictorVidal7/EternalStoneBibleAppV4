/**
 * R9-284 — la pestana Buscar guarda la lista ENTERA de busquedas recientes
 * que tiene en memoria (`@bible_search_history`). Retiene esos guardados
 * desde el aviso de inicio del respaldo hasta que la relectura del aviso de
 * fin LEE lo restaurado, y pone encima lo buscado en la ventana.
 * `importBackup` y la pantalla reales (mocks de `searchHistoryRestoreSignal`),
 * con el modelo serie de `backupRestoringProviders.test.tsx`.
 *  - `multiSet en vuelo`: el guardado corria detras del `multiSet` con la
 *    lista de antes, y la relectura lo leia: se perdia lo restaurado.
 *  - `turno` (R9-287): corria antes y el respaldo lo borraba: se perdia la
 *    busqueda nueva.
 */
jest.mock('../src/lib/database', () => {
  const rows = (count: number, query: string) =>
    Array.from({length: count}, (_, i) => ({
      id: i + 1,
      bookNumber: 43,
      book: 'Juan',
      chapter: 1,
      verse: i + 1,
      text: `el ${query} ${i}`,
      version: 'RVR1960',
    }));
  const instance = {
    initialize: jest.fn(async () => undefined),
    searchVerses: jest.fn(async (query: string) =>
      query.trim() === 'amor' ? rows(5, 'amor') : [],
    ),
    searchByBook: jest.fn(async () => []),
    foldVerseNotesInTransaction: jest.fn(async () => ({
      written: [],
      removedIds: [],
    })),
    getDatabase: jest.fn(async () => ({
      withTransactionAsync: async (fn: () => Promise<void>) => {
        await fn();
      },
    })),
    executeSql: jest.fn(async () => ({rows: {_array: [], length: 0}})),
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
jest.mock('../src/lib/sync', () => ({
  ...jest.requireActual('../src/lib/sync'),
  getSyncEngine: () => null,
}));

jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {
      id: 'RVR1960',
      abbreviation: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
    },
  };
  return {useBibleVersion: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#123456'});
  const value = {colors, isDark: false, gradient: null};
  return {useTheme: () => value};
});
jest.mock('@context/ServicesContext', () => {
  const value = {achievementService: null, notifyAchievements: () => {}};
  return {useServices: () => value};
});
jest.mock('expo-router', () => {
  const router = {push: jest.fn(), back: jest.fn()};
  return {useRouter: () => router};
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('@components/SkeletonLoader', () => ({VerseSkeleton: () => null}));
jest.mock('@components/IllustratedEmptyState', () => ({
  IllustratedEmptyState: () => null,
}));

import {act, cleanup, fireEvent, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import SearchScreen from '../app/(tabs)/search';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {__resetBackupRestoredListenersForTests} from '../src/lib/backup/restoreSignal';
import * as prepAccount from '../src/features/study/prepAccount';
import {translations} from '../src/i18n/translations';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';

type Mk = jest.Mock;
const AS = AsyncStorage as unknown as {
  multiGet: Mk;
  multiSet: Mk;
  __INTERNAL_MOCK_STORAGE__: Record<string, string>;
};
const realMG = AS.multiGet.getMockImplementation()!;
const realMS = AS.multiSet.getMockImplementation()!;

let cola: Promise<unknown> = Promise.resolve();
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
let lecturaRetenida: {key: string; p: Promise<void>} | null = null;
const traza: string[] = [];
// La proxima lectura de esta clave falla (una vez).
let falla: string | null = null;

// Fake clock: the waits below advance it instead of sleeping on the real one.
// After advancing, ONE real macrotask is yielded (`setImmediate` is not faked)
// so the promise chains drain as they did under the real timers. Only
// `setTimeout`/`setInterval` and `Date` are faked. A real `setTimeout(r, 0)`
// lasts 1 ms nominally in Node: a 0 advances 1.
const avanzaReloj = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(Math.max(1, ms));
  await new Promise<void>(res => setImmediate(res));
};
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'performance',
      'hrtime',
    ],
  });
});
afterEach(() => {
  jest.useRealTimers();
});

beforeAll(() => {
  AS.multiGet.mockImplementation((keys: string[], cb?: unknown) => {
    if (falla && keys.includes(falla)) {
      falla = null;
      traza.push('falla-lectura');
      return encolar(async () => {
        throw new Error('lectura rota');
      });
    }
    let retener: Promise<void> | null = null;
    if (lecturaRetenida && keys.includes(lecturaRetenida.key)) {
      retener = lecturaRetenida.p;
      lecturaRetenida = null;
      traza.push('pide-lectura-retenida');
    }
    return encolar(async () => {
      if (retener) await retener;
      return realMG(keys, cb);
    });
  });
  AS.multiSet.mockImplementation(
    (pairs: Array<[string, string]>, cb?: unknown) => {
      const esRespaldo = pairs.length > 1;
      if (esRespaldo) {
        respaldoPedido = true;
        traza.push('pide-respaldo');
      } else traza.push('pide-' + pairs[0][0]);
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

const KEY = '@bible_search_history';
function respaldo(): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {favorites: [], notes: [], highlights: [], lastReadPosition: null},
    user: {
      searchHistory: ['gracia', 'pacto'],
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    memory: {memoryDeck: {}, reviewEvents: []},
    prep: {notes: null, series: null},
  } as unknown as BackupPayload;
}
const tick = () =>
  act(async () => {
    await avanzaReloj(0);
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
  lecturaRetenida = null;
  falla = null;
  traza.length = 0;
  __resetBackupRestoredListenersForTests();
  prepAccount.__resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  await AsyncStorage.clear();
});
afterEach(() => cleanup());

const espera = (ms: number) =>
  act(async () => {
    await avanzaReloj(ms);
  });
it.each(['control', 'multiSet en vuelo', 'turno'] as const)(
  'R9-284: lo restaurado y lo buscado durante el respaldo (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify([
      'viejo uno',
      'viejo dos',
    ]);
    const screen = render(<SearchScreen />);
    await vueltas();
    await espera(50);
    const editar = () =>
      fireEvent.changeText(
        screen.getByPlaceholderText(translations.es.search.placeholder),
        'amor',
      );
    if (caso === 'control') {
      await act(async () => {
        await importBackup(respaldo());
      });
      await vueltas();
      traza.push('edita');
      await act(async () => {
        editar();
      });
      await espera(900);
    } else {
      const g = puerta();
      let store: Promise<void> | null = null;
      const turno = jest.spyOn(prepAccount, 'prepMultiSet');
      if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
      else {
        store = prepAccount.prepWrite(
          Promise.resolve('@prep_notes'),
          () => g.p,
        );
        await vueltas(1);
      }
      const imp = importBackup(respaldo());
      if (caso === 'multiSet en vuelo') {
        for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
      } else {
        for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
          await tick();
      }
      turno.mockRestore();
      traza.push('edita');
      await act(async () => {
        editar();
      });
      await espera(900);
      g.abrir();
      await act(async () => {
        await store;
        await imp;
      });
      await vueltas(6);
    }
    // Sin texto en la caja, la pantalla muestra las recientes que tiene.
    fireEvent.changeText(
      screen.getByPlaceholderText(translations.es.search.placeholder),
      '',
    );
    await espera(900);
    const pantalla = [
      'amor',
      'gracia',
      'pacto',
      'viejo uno',
      'viejo dos',
      // «amor» es tambien una de las sugerencias fijas.
    ].filter(
      l =>
        screen.queryAllByText(l).length >
        (translations.es.search.suggestions.includes(l) ? 1 : 0),
    );
    screen.unmount();
    // En disco, «viejo uno» y «viejo dos»; el respaldo trae «gracia» y
    // «pacto»; en la ventana se busca «amor».
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      disco: JSON.parse(disco(KEY)!),
      pantalla,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      disco: ['amor', 'gracia', 'pacto'],
      pantalla: ['amor', 'gracia', 'pacto'],
    });
  },
);

// R9-284 — dos bordes de la ventana, en los dos ordenes:
//  - `borra todas` (N4, decidido por el orquestador): «Borrar todas» es una
//    accion explicita del usuario y gana el borrado, tambien sobre el
//    historial que trae el respaldo: queda []. Antes, con el turno, el
//    respaldo escribia despues y quedaba [gracia, pacto].
//  - `la relectura falla` (N3b): lo restaurado no se pisa con lo buscado
//    puesto sobre una lista vacia; lo buscado se pierde.
type Borde = 'borra todas' | 'la relectura falla';
const BORDES: Array<[Borde, 'multiSet en vuelo' | 'turno']> = [];
for (const b of ['borra todas', 'la relectura falla'] as const)
  for (const c of ['multiSet en vuelo', 'turno'] as const) BORDES.push([b, c]);
it.each(BORDES)(
  'R9-284: busquedas recientes, %s (%s)',
  async (borde, caso) => {
    AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify([
      'viejo uno',
      'viejo dos',
    ]);
    const screen = render(<SearchScreen />);
    await vueltas();
    await espera(50);
    const g = puerta();
    let store: Promise<void> | null = null;
    const turno = jest.spyOn(prepAccount, 'prepMultiSet');
    if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
    else {
      store = prepAccount.prepWrite(Promise.resolve('@prep_notes'), () => g.p);
      await vueltas(1);
    }
    const imp = importBackup(respaldo());
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      if (borde === 'borra todas')
        fireEvent.press(
          screen.getByLabelText(translations.es.search.clearHistory),
        );
      else
        fireEvent.changeText(
          screen.getByPlaceholderText(translations.es.search.placeholder),
          'amor',
        );
    });
    await espera(900);
    if (borde === 'la relectura falla') falla = KEY;
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    screen.unmount();
    expect({
      ventana: traza
        .filter(p => /^(edita|pide-respaldo|falla-lectura)$/.test(p))
        .join(' > '),
      disco: JSON.parse(disco(KEY)!),
    }).toEqual({
      // CONTROL: la ventana del caso (y que la relectura fallo).
      ventana:
        (caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita') +
        (borde === 'la relectura falla' ? ' > falla-lectura' : ''),
      disco: borde === 'borra todas' ? [] : ['gracia', 'pacto'],
    });
  },
  30000,
);
