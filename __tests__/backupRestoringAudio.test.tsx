/**
 * R9-284 — el reproductor retiene el guardado de sus preferencias
 * (`@audio_preferences`) desde el aviso de inicio del respaldo hasta que su
 * recarga LEE lo restaurado, y pone encima lo cambiado mientras tanto, como
 * los providers de `backupRestoringProviders.test.tsx` (mismo modelo serie de
 * AsyncStorage, `importBackup` y `AudioPlayerProvider` reales).
 *
 * El guardado lee, mezcla y escribe la clave entera. Tres ventanas:
 *  - `multiSet en vuelo`: el guardado leia detras del `multiSet` y el disco
 *    quedaba bien, pero la recarga leia antes que su escritura: la pantalla
 *    volvia a la velocidad del archivo.
 *  - `turno` (R9-287): la Mesa tiene el turno; el guardado corria antes del
 *    `multiSet` y el respaldo lo borraba: se perdia lo cambiado.
 *  - `lectura en vuelo`: la lectura del guardado ya estaba pedida cuando se
 *    pidio el `multiSet` (la Mesa suelta el turno entre la lectura y la
 *    escritura): la escritura corria detras con el objeto de antes, y la
 *    recarga lo leia: SE PERDIA LO RESTAURADO.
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
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: {Light: 'light', Medium: 'medium', Heavy: 'heavy'},
  NotificationFeedbackType: {Success: 's', Warning: 'w', Error: 'e'},
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
}));

import {Text} from 'react-native';
import {act, cleanup, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {__resetBackupRestoredListenersForTests} from '../src/lib/backup/restoreSignal';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import * as prepAccount from '../src/features/study/prepAccount';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';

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

const KEY = '@audio_preferences';
const BEFORE = {
  playbackSpeed: 1,
  selectedVoiceId: null,
  selectedLanguage: 'es',
  autoPlay: false,
  continueFromLastPosition: true,
  autoAdvanceChapter: true,
  readerFollowsAudio: true,
};
const RESTORED = {
  ...BEFORE,
  selectedLanguage: 'en',
  autoAdvanceChapter: false,
  readerFollowsAudio: false,
};

function respaldo(): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {
      favorites: [],
      notes: [],
      highlights: [],
      lastReadPosition: null,
    },
    user: {
      searchHistory: undefined,
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    memory: {memoryDeck: {}, reviewEvents: []},
    prep: {notes: null, series: null},
    local: {[KEY]: JSON.stringify(RESTORED)},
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
  lecturaRetenida = null;
  falla = null;
  traza.length = 0;
  __resetBackupRestoredListenersForTests();
  prepAccount.__resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  await AsyncStorage.clear();
});
afterEach(() => cleanup());

type Caso = 'multiSet en vuelo' | 'turno' | 'lectura en vuelo' | 'control';

let audio: ReturnType<typeof useAudioPlayer> | null = null;
function Capture() {
  audio = useAudioPlayer();
  return <Text>a</Text>;
}

async function correr(caso: Caso, fallaRelectura = false, dosCampos = false) {
  AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify(BEFORE);
  render(
    <AudioPlayerProvider>
      <Capture />
    </AudioPlayerProvider>,
  );
  await vueltas();
  const editar = () => {
    audio!.setPlaybackSpeed(1.5);
    // Un segundo guardado retenido, de otro campo (H-mA4).
    if (dosCampos) audio!.setReaderFollowsAudio(true);
  };
  if (caso === 'control') {
    await act(async () => {
      await importBackup(respaldo());
    });
    await vueltas();
    traza.push('edita');
    await act(async () => {
      editar();
    });
    await vueltas();
  } else {
    const g = puerta();
    const lect = puerta();
    let store: Promise<void> | null = null;
    const turno = jest.spyOn(prepAccount, 'prepMultiSet');
    if (caso === 'multiSet en vuelo') {
      retenerRespaldo = g.p;
    } else {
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
    if (caso === 'lectura en vuelo') lecturaRetenida = {key: KEY, p: lect.p};
    traza.push('edita');
    await act(async () => {
      editar();
    });
    await vueltas(2);
    if (fallaRelectura) falla = KEY;
    g.abrir(); // suelta el turno (o el multiSet)
    await vueltas(2);
    traza.push('abre-lectura');
    lect.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    if (fallaRelectura) {
      // Despues de la recarga que fallo, otra edicion.
      traza.push('edita');
      await act(async () => {
        audio!.setPlaybackSpeed(0.75);
      });
      await vueltas(6);
    }
  }
  return {
    traza: traza
      .filter(p =>
        /^(edita|pide-respaldo|pide-lectura-retenida|falla-lectura)$/.test(p),
      )
      .join(' > '),
    pantalla: {
      speed: audio!.state.playbackSpeed,
      lang: audio!.state.selectedLanguage,
      auto: audio!.autoAdvanceChapter,
      follow: audio!.readerFollowsAudio,
    },
    disco: (() => {
      const d = JSON.parse(disco(KEY)!);
      return {
        speed: d.playbackSpeed,
        lang: d.selectedLanguage,
        auto: d.autoAdvanceChapter,
        follow: d.readerFollowsAudio,
      };
    })(),
  };
}

// Solo los pedidos que definen la ventana, en el orden del modelo serie.
const TRAZA: Record<Caso, string> = {
  control: 'pide-respaldo > edita',
  'multiSet en vuelo': 'pide-respaldo > edita',
  turno: 'edita > pide-respaldo',
  'lectura en vuelo': 'edita > pide-lectura-retenida > pide-respaldo',
};

it.each(['control', 'multiSet en vuelo', 'turno', 'lectura en vuelo'] as const)(
  'R9-284: lo restaurado y lo cambiado durante el respaldo (%s)',
  async caso => {
    // En disco es, continuo y seguir activados, velocidad 1; el respaldo
    // trae en con los dos apagados; en la ventana, velocidad 1.5.
    const r = await correr(caso);
    const esperado = {speed: 1.5, lang: 'en', auto: false, follow: false};
    expect({pantalla: r.pantalla, disco: r.disco}).toEqual({
      pantalla: esperado,
      disco: esperado,
    });
    // CONTROL: la ventana del caso (orden de pedidos en el modelo serie).
    expect(r.traza).toBe(TRAZA[caso]);
  },
);

// R9-284 (N3 del revisor) — la recarga del aviso de fin falla: la retencion
// se suelta igual, y la edicion siguiente (0.75) llega al disco, sobre lo
// restaurado. Si no se soltara, retendria para siempre: el disco quedaba en
// 1 y se perdian 1.5 y 0.75. La pantalla queda con lo de antes (no pudo
// leer), como en la base.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: la recarga falla y la edicion siguiente se guarda (%s)',
  async caso => {
    const r = await correr(caso, true);
    expect({traza: r.traza, disco: r.disco}).toEqual({
      // CONTROL: la ventana del caso, y que la recarga fallo.
      traza: TRAZA[caso] + ' > falla-lectura > edita',
      disco: {speed: 0.75, lang: 'en', auto: false, follow: false},
    });
  },
);

// R9-284 (H-mA4 del revisor) — dos guardados retenidos de campos distintos
// en la ventana (velocidad 1.5 y seguir el audio): la recarga pone los dos
// encima de lo restaurado. Si el segundo pisara al primero, quedaba la
// velocidad del archivo (1). Con el multiSet en vuelo la pantalla no se
// mira: el segundo guardado lee despues de la recarga, escribe sin retener
// y la pantalla queda con el campo restaurado (la base perdia los dos en
// pantalla); el disco queda bien.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: dos cambios de campos distintos en la ventana (%s)',
  async caso => {
    const r = await correr(caso, false, true);
    const esperado = {speed: 1.5, lang: 'en', auto: false, follow: true};
    expect({
      traza: r.traza,
      disco: r.disco,
      ...(caso === 'turno' ? {pantalla: r.pantalla} : {}),
    }).toEqual({
      // CONTROL: la ventana del caso.
      traza: TRAZA[caso],
      disco: esperado,
      ...(caso === 'turno' ? {pantalla: esperado} : {}),
    });
  },
);
