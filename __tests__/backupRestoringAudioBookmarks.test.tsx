/**
 * R9-284 — la hoja de la cola guarda la lista ENTERA de marcadores que tiene
 * en memoria (`@audio_bookmarks`). Retiene esos guardados desde el aviso de
 * inicio del respaldo hasta que la relectura del aviso de fin LEE lo
 * restaurado, y pone encima los toques de la ventana. `importBackup` y la
 * hoja reales, con el modelo serie de `backupRestoringProviders.test.tsx`.
 *  - `multiSet en vuelo`: el guardado corria detras del `multiSet` con la
 *    lista de antes, y la relectura lo leia: se perdian los restaurados.
 *  - `turno` (R9-287): corria antes y el respaldo lo borraba: se perdia el
 *    marcador nuevo.
 */

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), press: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#888888'});
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: {id: 'rvr1960', language: 'es'}}),
}));
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    getChapterVerseCounts: jest.fn().mockResolvedValue(new Map()),
    getChapter: jest.fn().mockResolvedValue([]),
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
    chapterCountKey: () => 'k',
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
jest.mock('../src/features/audio/context/AudioPlayerContext', () => {
  const noop = () => {};
  const verse = {
    id: 3,
    book: 'Juan',
    chapter: 3,
    verse: 16,
    text: 'Juan 3:16',
    version: 'RVR1960',
  };
  const value = {
    state: {isPlaying: true, currentVerseIndex: 0},
    currentVerse: verse,
    verses: [verse],
    loadChapter: noop,
    play: noop,
    goToVerse: noop,
    queueInfo: {mode: 'chapter', label: null},
    queueOptions: {shuffle: false, repeat: false},
    setQueueShuffle: noop,
    setQueueRepeat: noop,
  };
  return {useAudioPlayer: () => value};
});

import {act, cleanup, fireEvent, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {__resetBackupRestoredListenersForTests} from '../src/lib/backup/restoreSignal';
import {
  importBackup,
  BACKUP_FORMAT_VERSION,
  type BackupPayload,
} from '../src/services/BackupService';
import * as prepAccount from '../src/features/study/prepAccount';
import {AudioQueueSheet} from '../src/features/audio/components/AudioQueueSheet';
import {translations} from '../src/i18n/translations';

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

const KEY = '@audio_bookmarks';
const pin = (id: string, bookId: number, book: string, verse: number) => ({
  id,
  bookId,
  book,
  chapter: 1,
  verse,
  createdAt: 1,
});
function respaldo(): BackupPayload {
  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    generatedAt: '2026-01-01T00:00:00.000Z',
    app: {name: 'Eternal Stone Bible', package: 'com.eternalstonebible.app'},
    bible: {favorites: [], notes: [], highlights: [], lastReadPosition: null},
    user: {
      searchHistory: undefined,
      readerPreferences: {sideBySide: false},
      readerPreferencesFull: null,
      appTheme: {mode: null, colorTheme: null},
    },
    memory: {memoryDeck: {}, reviewEvents: []},
    prep: {notes: null, series: null},
    local: {
      [KEY]: JSON.stringify([
        pin('rest1', 1, 'Génesis', 1),
        pin('rest2', 43, 'Juan', 1),
      ]),
    },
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

it.each(['control', 'multiSet en vuelo', 'turno'] as const)(
  'R9-284: los marcadores restaurados y el marcado durante el respaldo (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify([
      pin('pre', 19, 'Salmos', 1),
    ]);
    const screen = render(<AudioQueueSheet visible onClose={() => {}} />);
    await vueltas();
    const editar = () =>
      fireEvent.press(
        screen.getByLabelText(translations.es.audio.queue.bookmarkAdd),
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
      await vueltas();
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
      await vueltas(2);
      g.abrir();
      await act(async () => {
        await store;
        await imp;
      });
      await vueltas(6);
    }
    const ids = (JSON.parse(disco(KEY)!) as Array<{id: string}>).map(b =>
      b.id.replace(/^abm_\d+_43_3_16$/, 'NUEVO'),
    );
    const pantalla = [
      'Salmos 1:1',
      'Génesis 1:1',
      'Juan 1:1',
      'Juan 3:16',
    ].filter(l => screen.queryByText(l));
    screen.unmount();
    // En disco, Salmos 1:1; el respaldo trae Genesis 1:1 y Juan 1:1; en la
    // ventana se marca Juan 3:16 (el versiculo que suena).
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      ids,
      pantalla,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      ids: ['NUEVO', 'rest1', 'rest2'],
      pantalla: ['Génesis 1:1', 'Juan 1:1', 'Juan 3:16'],
    });
  },
);

// R9-284 — dos bordes de la ventana, en los dos ordenes:
//  - `cierra la hoja` (N2 del revisor): el respaldo NO trae
//    `@audio_bookmarks` y la hoja se desmonta antes del aviso de fin (en la
//    app, el reproductor se oculta). El marcador retenido no se va con ella:
//    queda [NUEVO, pre]. Antes quedaba [pre].
//  - `la relectura falla` (N3b): lo restaurado no se pisa con los toques
//    puestos sobre una lista vacia; los toques se pierden.
type Borde = 'cierra la hoja' | 'la relectura falla';
const BORDES: Array<[Borde, 'multiSet en vuelo' | 'turno']> = [];
for (const b of ['cierra la hoja', 'la relectura falla'] as const)
  for (const c of ['multiSet en vuelo', 'turno'] as const) BORDES.push([b, c]);
it.each(BORDES)('R9-284: marcadores, %s (%s)', async (borde, caso) => {
  AS.__INTERNAL_MOCK_STORAGE__[KEY] = JSON.stringify([
    pin('pre', 19, 'Salmos', 1),
  ]);
  const screen = render(<AudioQueueSheet visible onClose={() => {}} />);
  await vueltas();
  const r = respaldo() as unknown as {local: Record<string, string>};
  if (borde === 'cierra la hoja')
    r.local = {
      '@audio_preferences': JSON.stringify({playbackSpeed: 1}),
      '@devotional_saved': '[]',
    };
  const g = puerta();
  let store: Promise<void> | null = null;
  const turno = jest.spyOn(prepAccount, 'prepMultiSet');
  if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
  else {
    store = prepAccount.prepWrite(Promise.resolve('@prep_notes'), () => g.p);
    await vueltas(1);
  }
  const imp = importBackup(r as unknown as BackupPayload);
  if (caso === 'multiSet en vuelo') {
    for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
  } else {
    for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++) await tick();
  }
  turno.mockRestore();
  traza.push('edita');
  await act(async () => {
    fireEvent.press(
      screen.getByLabelText(translations.es.audio.queue.bookmarkAdd),
    );
  });
  await vueltas(2);
  if (borde === 'cierra la hoja') screen.unmount();
  else falla = KEY;
  g.abrir();
  await act(async () => {
    await store;
    await imp;
  });
  await vueltas(6);
  if (borde === 'la relectura falla') screen.unmount();
  const ids = (JSON.parse(disco(KEY)!) as Array<{id: string}>).map(b =>
    b.id.replace(/^abm_\d+_43_3_16$/, 'NUEVO'),
  );
  expect({
    ventana: traza
      .filter(p => /^(edita|pide-respaldo|falla-lectura)$/.test(p))
      .join(' > '),
    ids,
  }).toEqual({
    // CONTROL: la ventana del caso (y que la relectura fallo).
    ventana:
      (caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita') +
      (borde === 'la relectura falla' ? ' > falla-lectura' : ''),
    ids: borde === 'cierra la hoja' ? ['NUEVO', 'pre'] : ['rest1', 'rest2'],
  });
});
