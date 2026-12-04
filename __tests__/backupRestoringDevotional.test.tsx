/**
 * R9-284 — el armador de devocionales guarda desde memoria la lista ENTERA
 * de enviados (`@devotional_saved`) y el formulario ENTERO como borrador
 * (`@devotional_draft`). Retiene esas escrituras desde el aviso de inicio
 * del respaldo hasta que cada relectura del aviso de fin LEE lo restaurado:
 * un envio de la ventana va encima de la lista leida; el borrador restaurado
 * reemplaza el formulario (como en R9-30), y si el archivo no trae
 * borrador, se guarda lo tecleado. `importBackup` y la pantalla reales
 * (mocks de `devotionalSavedRestoreSignal`), con el modelo serie de
 * `backupRestoringProviders.test.tsx`.
 *  - `multiSet en vuelo`: la escritura corria detras del `multiSet` con lo
 *    de antes, y la relectura lo leia: se perdia lo restaurado.
 *  - `turno` (R9-287): corria antes y el respaldo la borraba.
 */
import {Share} from 'react-native';
const mockRouter = {back: jest.fn(), replace: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => ({
  // R9-715 — ThemedStatusBar's focus hook; the bar is not under test here.
  useFocusEffect: () => undefined,
  useRouter: () => mockRouter,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));
const mockColors = new Proxy({}, {get: () => '#888888'});
jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({selectedVersion: {id: 'rvr1960', language: 'es'}}),
}));
jest.mock('@context/ToastContext', () => ({
  useToast: () => ({info: jest.fn(), success: jest.fn(), error: jest.fn()}),
}));
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn(async () => {}),
    getChapterVerseCount: jest.fn(async () => 30),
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
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));

import {act, cleanup, fireEvent, render} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DevotionalBuilderScreen from '../app/features/devotional/index';
import {
  DEVOTIONAL_SAVED_KEY,
  makeCalBundle,
  parseSavedDevotionals,
  serializeSavedDevotionals,
  type SavedDevotional,
} from '../src/lib/together';
import {
  DEVOTIONAL_DRAFT_KEY,
  parseDevotionalDraft,
  serializeDevotionalDraft,
} from '../src/lib/together/devotionalDraft';
import {todayDateISO} from '../src/lib/together/bundle';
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
  multiRemove: Mk;
  __INTERNAL_MOCK_STORAGE__: Record<string, string>;
};
const realMG = AS.multiGet.getMockImplementation()!;
const realMS = AS.multiSet.getMockImplementation()!;
const realMR = AS.multiRemove.getMockImplementation()!;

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

beforeAll(() => {
  AS.multiGet.mockImplementation((keys: string[], cb?: unknown) => {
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
  // `removeItem` (el borrado del borrador tras compartir) va por aqui: en la
  // cola, como el resto (N5).
  AS.multiRemove.mockImplementation((keys: string[], cb?: unknown) => {
    traza.push('pide-borrar-' + keys.join(','));
    return encolar(async () => realMR(keys, cb));
  });
});
afterAll(() => {
  AS.multiGet.mockImplementation(realMG);
  AS.multiSet.mockImplementation(realMS);
  AS.multiRemove.mockImplementation(realMR);
});

const entry = (title: string, iso: string): SavedDevotional => ({
  id: iso,
  createdAt: iso,
  bundle: makeCalBundle('2026-12-01', title, [
    {bookId: 19, chapter: 23, verse: 1},
  ])!,
});
const draft = (title: string, note: string) =>
  serializeDevotionalDraft({
    title,
    startDate: todayDateISO(),
    days: [{bookId: 19, chapter: 23, verse: 1, note}],
  });
function respaldo(conBorrador = true): BackupPayload {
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
      [DEVOTIONAL_SAVED_KEY]: serializeSavedDevotionals([
        entry('RESTAURADO-1', '2026-10-02T00:00:00Z'),
      ]),
      ...(conBorrador
        ? {
            [DEVOTIONAL_DRAFT_KEY]: draft(
              'Titulo RESTAURADO',
              'nota RESTAURADA',
            ),
          }
        : {}),
    },
  } as unknown as BackupPayload;
}
// Reloj falso (ver el `beforeEach`): las esperas avanzan el reloj en vez de
// dormir. Tras avanzar se cede UNA macrotarea real (`setImmediate` no se
// falsea) para que las cadenas de promesas largas (`cola`, `prepWrite`,
// `importBackup`) terminen de drenarse, como pasaba con el `setTimeout` real.
const macrotarea = () => new Promise<void>(r => setImmediate(r));
const avanza = async (ms: number) => {
  await jest.advanceTimersByTimeAsync(ms);
  await macrotarea();
};
// El tick avanza 1 ms, el plazo NOMINAL de un `setTimeout(r, 0)` de Node. El
// real duraba mas (hasta ~16 ms por tick en Windows): aqui el reloj es exacto.
const tick = () =>
  act(async () => {
    await avanza(1);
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
  // El archivo dormia ~90 veces 900 ms de reloj real (el autoguardado del
  // borrador es un `useDebouncedCallback` de 600 ms) y tardaba ~110 s. Se
  // falsean `setTimeout`/`setInterval` y `Date` (use-debounce mide el plazo
  // con `Date.now()`), y nada mas: microtareas, `nextTick` y `setImmediate`
  // siguen siendo los reales.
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
  cleanup();
  cola = Promise.resolve();
  retenerRespaldo = null;
  respaldoPedido = false;
  lecturaRetenida = null;
  traza.length = 0;
  __resetBackupRestoredListenersForTests();
  prepAccount.__resetPrepAccountForTests();
  setAchievementServiceInstance(null);
  await AsyncStorage.clear();
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const espera = (ms: number) =>
  act(async () => {
    await avanza(ms);
  });
beforeEach(() => {
  jest.spyOn(Share, 'share').mockResolvedValue({action: 'sharedAction'});
});
type Que = 'enviados' | 'borrador' | 'archivo sin borrador';
type Caso = 'control' | 'multiSet en vuelo' | 'turno';
const COMBOS: Array<[Que, Caso]> = [];
for (const q of ['enviados', 'borrador', 'archivo sin borrador'] as const)
  for (const c of ['control', 'multiSet en vuelo', 'turno'] as const)
    COMBOS.push([q, c]);
// En disco, el enviado PRE-import y el borrador «Titulo PRE»; el respaldo
// trae RESTAURADO-1 y el borrador «Titulo RESTAURADO». En la ventana se
// reenvia el primero que muestra la pantalla, o se teclea « y» en el titulo.
const ESPERADO: Record<Que, Record<Caso, {disco: string; pantalla: string}>> = {
  enviados: {
    control: {disco: 'RESTAURADO-1', pantalla: 'RESTAURADO-1'},
    'multiSet en vuelo': {
      disco: 'PRE-import,RESTAURADO-1',
      pantalla: 'PRE-import,RESTAURADO-1',
    },
    turno: {
      disco: 'PRE-import,RESTAURADO-1',
      pantalla: 'PRE-import,RESTAURADO-1',
    },
  },
  borrador: {
    control: {
      disco: 'Titulo RESTAURADO y|nota RESTAURADA',
      pantalla: 'Titulo RESTAURADO y',
    },
    'multiSet en vuelo': {
      disco: 'Titulo RESTAURADO|nota RESTAURADA',
      pantalla: 'Titulo RESTAURADO',
    },
    turno: {
      disco: 'Titulo RESTAURADO|nota RESTAURADA',
      pantalla: 'Titulo RESTAURADO',
    },
  },
  'archivo sin borrador': {
    control: {disco: 'Titulo PRE y|nota PRE', pantalla: 'Titulo PRE y'},
    'multiSet en vuelo': {
      disco: 'Titulo PRE y|nota PRE',
      pantalla: 'Titulo PRE y',
    },
    turno: {disco: 'Titulo PRE y|nota PRE', pantalla: 'Titulo PRE y'},
  },
};
it.each(COMBOS)(
  'R9-284: devocional, %s (%s)',
  async (que, caso) => {
    const conBorrador = que !== 'archivo sin borrador';
    {
      AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
        serializeSavedDevotionals([
          entry('PRE-import', '2026-11-01T00:00:00Z'),
        ]);
      AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
        'Titulo PRE',
        'nota PRE',
      );
      const screen = render(<DevotionalBuilderScreen />);
      await vueltas();
      await espera(50);
      const editar = () => {
        if (que === 'enviados')
          fireEvent.press(
            screen.getAllByLabelText(
              translations.es.devotionalBuilder.resend,
            )[0],
          );
        else {
          const n = screen.getByPlaceholderText(
            translations.es.devotionalBuilder.namePlaceholder,
          );
          fireEvent.changeText(n, n.props.value + ' y');
        }
      };
      if (caso === 'control') {
        await act(async () => {
          await importBackup(respaldo(conBorrador));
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
        const imp = importBackup(respaldo(conBorrador));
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
        await espera(900);
      }
      const d =
        que === 'enviados'
          ? parseSavedDevotionals(disco(DEVOTIONAL_SAVED_KEY))
              .map(e => e.bundle.ti)
              .join(',')
          : (() => {
              const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
              return x ? x.title + '|' + x.days[0].note : 'null';
            })();
      const p =
        que === 'enviados'
          ? ['PRE-import', 'RESTAURADO-1']
              .filter(l => screen.queryByText(l))
              .join(',')
          : String(
              screen.getByPlaceholderText(
                translations.es.devotionalBuilder.namePlaceholder,
              ).props.value,
            );
      expect({
        ventana: traza
          .filter(x => /^(edita|pide-respaldo)$/.test(x))
          .join(' > '),
        disco: d,
        pantalla: p,
      }).toEqual({
        // CONTROL: la ventana del caso.
        ventana:
          caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
        ...ESPERADO[que][caso],
      });
      screen.unmount();
    }
  },
  30000,
);

// R9-284 (N2 del revisor) — el respaldo NO trae las claves del devocional,
// y se sale de la pantalla en la ventana: sus oyentes se van con ella. Lo
// retenido (el reenvio, o lo tecleado: con el autoguardado ya disparado, o
// pendiente y vaciado al desmontar) lo escribe un oyente de una vez al
// terminar el respaldo. Antes volvia lo de antes: «PRE-import» viejo y
// «Titulo PRE».
function respaldoSinDevocional(): BackupPayload {
  const r = respaldo(false) as unknown as {local: Record<string, string>};
  r.local = {
    '@audio_bookmarks': '[]',
    '@audio_preferences': JSON.stringify({playbackSpeed: 1}),
  };
  return r as unknown as BackupPayload;
}
type QueSale = 'reenvia' | 'teclea' | 'teclea y sale ya';
const COMBOS_SALE: Array<[QueSale, 'multiSet en vuelo' | 'turno']> = [];
for (const q of ['reenvia', 'teclea', 'teclea y sale ya'] as const)
  for (const c of ['multiSet en vuelo', 'turno'] as const)
    COMBOS_SALE.push([q, c]);
it.each(COMBOS_SALE)(
  'R9-284: devocional, %s y sale de la pantalla, respaldo sin sus claves (%s)',
  async (que, caso) => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const screen = render(<DevotionalBuilderScreen />);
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
    const imp = importBackup(respaldoSinDevocional());
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      if (que === 'reenvia')
        fireEvent.press(
          screen.getAllByLabelText(translations.es.devotionalBuilder.resend)[0],
        );
      else {
        const n = screen.getByPlaceholderText(
          translations.es.devotionalBuilder.namePlaceholder,
        );
        fireEvent.changeText(n, n.props.value + ' y');
      }
    });
    if (que !== 'teclea y sale ya') await espera(900);
    screen.unmount();
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const d =
      que === 'reenvia'
        ? parseSavedDevotionals(disco(DEVOTIONAL_SAVED_KEY))
            .map(
              e =>
                e.bundle.ti +
                (e.createdAt === '2026-11-01T00:00:00Z' ? '' : '*nuevo'),
            )
            .join(',')
        : (() => {
            const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
            return x ? x.title + '|' + x.days[0].note : 'null';
          })();
    expect({
      ventana: traza.filter(x => /^(edita|pide-respaldo)$/.test(x)).join(' > '),
      disco: d,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      disco: que === 'reenvia' ? 'PRE-import*nuevo' : 'Titulo PRE y|nota PRE',
    });
  },
  30000,
);

// R9-284 (N5 del revisor) — se comparte en la ventana y el respaldo trae un
// borrador: compartir borra el borrador, pero el borrado se retiene, y la
// relectura encuentra el restaurado, que reemplaza el formulario (R9-30):
// queda «Titulo RESTAURADO» en disco y en pantalla. Sin retener el borrado,
// con el multiSet en vuelo, corria detras de el y borraba lo restaurado.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, compartir con un borrador restaurado (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const screen = render(<DevotionalBuilderScreen />);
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
    const imp = importBackup(respaldo(true));
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(translations.es.devotionalBuilder.share),
      );
    });
    await espera(900);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
    const pantalla = String(
      screen.getByPlaceholderText(
        translations.es.devotionalBuilder.namePlaceholder,
      ).props.value,
    );
    screen.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      disco: x ? x.title + '|' + x.days[0].note : 'null',
      pantalla,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      disco: 'Titulo RESTAURADO|nota RESTAURADA',
      pantalla: 'Titulo RESTAURADO',
    });
  },
  30000,
);

// R9-284 (V1 del revisor) — se edita en la ventana, se sale y se vuelve a
// entrar al devocional antes del fin. La retencion es de modulo: la pantalla
// nueva entra en ella y ve lo retenido (el enviado nuevo, lo tecleado), y su
// propio autoguardado o reenvio no lo pisa. Respaldo sin las claves.
//  - `comparte` (V1): en s1; despues s2 reenvia la ultima fila.
//  - `teclea` (V1b): « y» en s1; despues « w» en s2.
//  - `teclea en las dos, 900 ms` y `100 ms` (V1c): ademas « z» en s2, dentro
//    de la ventana, 900 o 100 ms antes del fin.
// Entra «en la ventana» (antes del aviso de fin) o «tras el fin» (despues
// del aviso, con la relectura del oyente de una vez todavia en la cola).
// Antes, en la ventana: se perdia «Titulo PRE*nuevo» o « y». Ninguno queda
// peor que la base (d81c08bc), que escribia enseguida; con el turno y 100 ms
// la base perdia « z» y aqui queda.
const titulosVuelve = () =>
  parseSavedDevotionals(disco(DEVOTIONAL_SAVED_KEY))
    .map(
      e =>
        e.bundle.ti +
        (e.createdAt === '2026-11-01T00:00:00Z' ||
        e.createdAt === '2026-10-02T00:00:00Z'
          ? ''
          : '*nuevo'),
    )
    .join(',');
const borradorVuelve = () => {
  const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
  return x ? x.title : 'null';
};
type QueVuelve =
  | 'comparte'
  | 'teclea'
  | 'teclea en las dos, 900 ms'
  | 'teclea en las dos, 100 ms';
type Entra = 'en la ventana' | 'tras el fin';
type CasoV = 'multiSet en vuelo' | 'turno';
const COMBOS_VUELVE: Array<[QueVuelve, Entra, CasoV]> = [];
for (const q of [
  'comparte',
  'teclea',
  'teclea en las dos, 900 ms',
  'teclea en las dos, 100 ms',
] as const)
  for (const e of ['en la ventana', 'tras el fin'] as const)
    for (const c of ['multiSet en vuelo', 'turno'] as const)
      if (e === 'en la ventana' || q === 'comparte' || q === 'teclea')
        COMBOS_VUELVE.push([q, e, c]);
const COMPARTE_VUELVE = {
  alEntrar: '',
  fin: {
    borrador: 'null',
    pantalla: '',
    enviados: 'Titulo PRE*nuevo,PRE-import',
    filas: 2,
  },
  despues: {
    borrador: 'null',
    pantalla: '',
    enviados: 'PRE-import*nuevo,Titulo PRE*nuevo',
  },
};
const tecleaVuelve = (alEntrar: string, fin: string, despues: string) => ({
  alEntrar,
  fin: {borrador: fin, pantalla: fin, enviados: 'PRE-import', filas: 1},
  despues: {borrador: despues, pantalla: despues, enviados: 'PRE-import'},
});
// Con el multiSet en vuelo, la lectura de s2 espera detras del multiSet: lo
// tecleado en s2 antes de que cargue lo reemplaza la carga (como en la base).
const ESPERADO_VUELVE: Record<
  QueVuelve,
  Record<CasoV, ReturnType<typeof tecleaVuelve>>
> = {
  comparte: {'multiSet en vuelo': COMPARTE_VUELVE, turno: COMPARTE_VUELVE},
  teclea: {
    'multiSet en vuelo': tecleaVuelve('', 'Titulo PRE y', 'Titulo PRE y w'),
    turno: tecleaVuelve('Titulo PRE y', 'Titulo PRE y', 'Titulo PRE y w'),
  },
  'teclea en las dos, 900 ms': {
    'multiSet en vuelo': tecleaVuelve('', 'Titulo PRE y', 'Titulo PRE y w'),
    turno: tecleaVuelve('Titulo PRE y', 'Titulo PRE y z', 'Titulo PRE y z w'),
  },
  'teclea en las dos, 100 ms': {
    'multiSet en vuelo': tecleaVuelve('', 'Titulo PRE y', 'Titulo PRE y w'),
    turno: tecleaVuelve('Titulo PRE y', 'Titulo PRE y z', 'Titulo PRE y z w'),
  },
};
it.each(COMBOS_VUELVE)(
  'R9-284: devocional, %s, sale y vuelve a entrar %s, respaldo sin sus claves (%s)',
  async (que, entra, caso) => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const nombre = (s: ReturnType<typeof render>) =>
      s.getByPlaceholderText(translations.es.devotionalBuilder.namePlaceholder);
    const teclea = async (s: ReturnType<typeof render>, extra: string) => {
      await act(async () => {
        const n = nombre(s);
        fireEvent.changeText(n, n.props.value + extra);
      });
    };
    const s1 = render(<DevotionalBuilderScreen />);
    await vueltas();
    await espera(50);
    const g = puerta();
    const lect = puerta();
    let store: Promise<void> | null = null;
    const turno = jest.spyOn(prepAccount, 'prepMultiSet');
    if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
    else {
      store = prepAccount.prepWrite(Promise.resolve('@prep_notes'), () => g.p);
      await vueltas(1);
    }
    const imp = importBackup(respaldoSinDevocional());
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    if (que === 'comparte') {
      await act(async () => {
        fireEvent.press(
          s1.getByLabelText(translations.es.devotionalBuilder.share),
        );
      });
    } else await teclea(s1, ' y');
    await espera(900);
    s1.unmount();
    let s2: ReturnType<typeof render>;
    let alEntrar = '';
    let filasAlEntrar = 0;
    if (entra === 'en la ventana') {
      s2 = render(<DevotionalBuilderScreen />);
      await vueltas(2);
      await espera(50);
      alEntrar = String(nombre(s2).props.value);
      filasAlEntrar = s2.queryAllByLabelText(
        translations.es.devotionalBuilder.resend,
      ).length;
      if (que === 'teclea en las dos, 900 ms') {
        await teclea(s2, ' z');
        await espera(900);
      } else if (que === 'teclea en las dos, 100 ms') {
        await teclea(s2, ' z');
        await espera(100);
      }
      g.abrir();
      await act(async () => {
        await store;
        await imp;
      });
    } else {
      // La relectura del oyente de una vez se queda en la cola: s2 entra
      // despues del aviso de fin y lee antes de que aterrice.
      lecturaRetenida = {key: DEVOTIONAL_SAVED_KEY, p: lect.p};
      g.abrir();
      await act(async () => {
        await store;
        await imp;
      });
      s2 = render(<DevotionalBuilderScreen />);
      await vueltas(2);
      lect.abrir();
    }
    await vueltas(6);
    await espera(900);
    const fin = {
      borrador: borradorVuelve(),
      pantalla: String(nombre(s2).props.value),
      enviados: titulosVuelve(),
      filas: s2.queryAllByLabelText(translations.es.devotionalBuilder.resend)
        .length,
    };
    if (que === 'comparte') {
      await act(async () => {
        const b = s2.getAllByLabelText(
          translations.es.devotionalBuilder.resend,
        );
        fireEvent.press(b[b.length - 1]);
      });
    } else await teclea(s2, ' w');
    await vueltas(6);
    await espera(900);
    const despues = {
      borrador: borradorVuelve(),
      pantalla: String(nombre(s2).props.value),
      enviados: titulosVuelve(),
    };
    s2.unmount();
    const esperado = ESPERADO_VUELVE[que][caso];
    expect({
      ventana: traza
        .filter(x => /^(edita|pide-respaldo|pide-lectura-retenida)$/.test(x))
        .join(' > '),
      ...(entra === 'en la ventana' ? {alEntrar, filasAlEntrar} : {}),
      fin,
      despues,
    }).toEqual({
      // CONTROL: la ventana del caso (y que s2 leyo antes de la relectura).
      ventana:
        (caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita') +
        (entra === 'tras el fin' ? ' > pide-lectura-retenida' : ''),
      ...(entra === 'en la ventana'
        ? {
            alEntrar: esperado.alEntrar,
            // El enviado retenido se ve ya en la ventana (con el multiSet en
            // vuelo, s2 todavia no cargo).
            filasAlEntrar: caso === 'turno' ? (que === 'comparte' ? 2 : 1) : 0,
          }
        : {}),
      fin: esperado.fin,
      despues: esperado.despues,
    });
  },
  30000,
);

// R9-284 (V1d del revisor) — el respaldo SI trae los enviados: se reenvia
// en la ventana, se sale y se vuelve. La pantalla nueva muestra el reenvio
// sobre lo que lee, y despues de su reenvio quedan los dos. La base perdia
// lo restaurado (en vuelo) o el reenvio (turno); la rama anterior, este.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, reenvia, sale y vuelve a entrar, respaldo con los enviados (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const s1 = render(<DevotionalBuilderScreen />);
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
    const imp = importBackup(respaldo(false));
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      fireEvent.press(
        s1.getAllByLabelText(translations.es.devotionalBuilder.resend)[0],
      );
    });
    await espera(900);
    s1.unmount();
    const s2 = render(<DevotionalBuilderScreen />);
    await vueltas(2);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const fin = {
      disco: titulosVuelve(),
      pantalla: ['PRE-import', 'RESTAURADO-1']
        .filter(l => s2.queryByText(l))
        .join(','),
    };
    await act(async () => {
      const b = s2.getAllByLabelText(translations.es.devotionalBuilder.resend);
      fireEvent.press(b[b.length - 1]);
    });
    await vueltas(6);
    await espera(900);
    const despues = titulosVuelve();
    s2.unmount();
    expect({
      ventana: traza.filter(x => /^(edita|pide-respaldo)$/.test(x)).join(' > '),
      fin,
      despues,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      fin: {
        disco: 'PRE-import*nuevo,RESTAURADO-1',
        pantalla: 'PRE-import,RESTAURADO-1',
      },
      despues: 'RESTAURADO-1*nuevo,PRE-import*nuevo',
    });
  },
  30000,
);

// R9-284 — como el anterior, pero el respaldo trae un borrador y se teclea:
// gana el restaurado (R9-30), tambien cuando la pantalla nueva lo lee en la
// ventana (con el multiSet en vuelo lee detras de el). Lo que lee una
// pantalla mientras se retiene no cuenta como «lo que habia»: si contara, la
// relectura no veria nada restaurado y escribiria « y» encima.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, teclea, sale y vuelve a entrar, respaldo con borrador (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const nombre = (s: ReturnType<typeof render>) =>
      s.getByPlaceholderText(translations.es.devotionalBuilder.namePlaceholder);
    const s1 = render(<DevotionalBuilderScreen />);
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
    const imp = importBackup(respaldo(true));
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      const n = nombre(s1);
      fireEvent.changeText(n, n.props.value + ' y');
    });
    await espera(900);
    s1.unmount();
    const s2 = render(<DevotionalBuilderScreen />);
    await vueltas(2);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
    const pantalla = String(nombre(s2).props.value);
    s2.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      disco: x ? x.title + '|' + x.days[0].note : 'null',
      pantalla,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      disco: 'Titulo RESTAURADO|nota RESTAURADA',
      pantalla: 'Titulo RESTAURADO',
    });
  },
  30000,
);

// R9-284 (D2 del revisor) — dos devocionales apilados (doble toque en
// Funcionalidades o un enlace profundo), respaldo sin las claves del
// devocional. En la ventana se teclea « y» arriba; despues del fin, « w»
// abajo. Lo tecleado en la ventana tiene que llegar a las dos pantallas:
// si la de abajo sigue con «Titulo PRE», su « w» escribe «Titulo PRE w» y
// se pierde « y». La base guardaba «Titulo PRE y w» (la relectura del
// aviso de fin refrescaba las dos).
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, dos pantallas apiladas, teclea arriba en la ventana y abajo despues (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const r = respaldo(false) as unknown as {local: Record<string, string>};
    r.local = {'@audio_preferences': JSON.stringify({playbackSpeed: 1})};
    const s = render(
      <>
        <DevotionalBuilderScreen />
        <DevotionalBuilderScreen />
      </>,
    );
    const campo = (i: number) =>
      s.getAllByPlaceholderText(
        translations.es.devotionalBuilder.namePlaceholder,
      )[i];
    const teclea = async (i: number, extra: string) => {
      await act(async () => {
        const n = campo(i);
        fireEvent.changeText(n, n.props.value + extra);
      });
      return String(campo(i).props.value);
    };
    await vueltas();
    await espera(700);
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
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    const arriba = await teclea(1, ' y');
    await espera(900);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const fin = {
      disco: parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY))?.title ?? 'null',
      abajo: String(campo(0).props.value),
      arriba: String(campo(1).props.value),
    };
    const abajo = await teclea(0, ' w');
    await vueltas(4);
    await espera(900);
    const despues =
      parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY))?.title ?? 'null';
    s.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      arriba,
      fin,
      abajo,
      despues,
    }).toEqual({
      // CONTROL: la ventana del caso, y el campo de arriba cambio al teclear.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      arriba: 'Titulo PRE y',
      fin: {
        disco: 'Titulo PRE y',
        abajo: 'Titulo PRE y',
        arriba: 'Titulo PRE y',
      },
      abajo: 'Titulo PRE y w',
      despues: 'Titulo PRE y w',
    });
  },
  30000,
);

// R9-284 (D1 del revisor) — dos devocionales montados; el primero se cierra
// ANTES del respaldo; el que queda reenvia en la ventana (el respaldo trae
// los enviados). Cada pantalla se suscribe al aviso de inicio con su propio
// oyente: si las dos usaran la misma referencia, el conjunto de oyentes la
// guardaria una vez y el desmontaje de la primera la borraria para la otra,
// y no habria retencion (en vuelo se perdia RESTAURADO-1; con el turno, el
// reenvio).
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, dos pantallas, la primera se cierra antes del respaldo y la otra reenvia (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const s1 = render(<DevotionalBuilderScreen />);
    const s2 = render(<DevotionalBuilderScreen />);
    await vueltas();
    await espera(700);
    s1.unmount();
    const g = puerta();
    let store: Promise<void> | null = null;
    const turno = jest.spyOn(prepAccount, 'prepMultiSet');
    if (caso === 'multiSet en vuelo') retenerRespaldo = g.p;
    else {
      store = prepAccount.prepWrite(Promise.resolve('@prep_notes'), () => g.p);
      await vueltas(1);
    }
    const imp = importBackup(respaldo(false));
    if (caso === 'multiSet en vuelo') {
      for (let i = 0; i < 40 && !respaldoPedido; i++) await tick();
    } else {
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await act(async () => {
      fireEvent.press(
        s2.getAllByLabelText(translations.es.devotionalBuilder.resend)[0],
      );
    });
    await espera(900);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const enviados = titulosVuelve();
    s2.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      enviados,
    }).toEqual({
      // CONTROL: la ventana del caso.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      enviados: 'PRE-import*nuevo,RESTAURADO-1',
    });
  },
  30000,
);

// R9-284 (T1 del revisor) — se teclea « x» ANTES de la ventana (el
// autoguardado lo escribe) y « y» en ella; el respaldo no trae las claves
// del devocional. La relectura del fin encuentra en disco lo que esta app
// escribio («Titulo PRE x»): no es un borrador restaurado, y se guarda lo
// tecleado («x y»). Si writeDraft no anotara lo que escribe, «x» pareceria
// restaurado y ganaria sobre « y».
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, teclea antes y en la ventana, respaldo sin las claves (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const r = respaldo(false) as unknown as {local: Record<string, string>};
    r.local = {'@audio_preferences': JSON.stringify({playbackSpeed: 1})};
    const nombre = (s: ReturnType<typeof render>) =>
      s.getByPlaceholderText(translations.es.devotionalBuilder.namePlaceholder);
    const teclea = async (s: ReturnType<typeof render>, extra: string) => {
      await act(async () => {
        const n = nombre(s);
        fireEvent.changeText(n, n.props.value + extra);
      });
    };
    const s1 = render(<DevotionalBuilderScreen />);
    await vueltas();
    await espera(50);
    await teclea(s1, ' x');
    await espera(900);
    const antes = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY))?.title;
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
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await teclea(s1, ' y');
    await espera(900);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const fin = {
      disco: parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY))?.title ?? 'null',
      pantalla: String(nombre(s1).props.value),
    };
    s1.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      antes,
      fin,
    }).toEqual({
      // CONTROL: la ventana del caso, y « x» llego al disco antes de ella.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      antes: 'Titulo PRE x',
      fin: {disco: 'Titulo PRE x y', pantalla: 'Titulo PRE x y'},
    });
  },
  30000,
);

// R9-284 — tecla tardia: respaldo sin las claves; « y» en la ventana; la
// relectura del fin tarda (se retiene) y mientras se teclea « z». Lo
// retenido («Titulo PRE y») no pisa la tecla posterior al aviso de fin: su
// autoguardado sigue pendiente y escribe «Titulo PRE y z». (Con lo retenido
// mostrado en toda pantalla, D2, se perdia « z» si la relectura llegaba
// antes del autoguardado.)
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, una tecla entre el aviso de fin y la relectura no se pierde (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const r = respaldo(false) as unknown as {local: Record<string, string>};
    r.local = {'@audio_preferences': JSON.stringify({playbackSpeed: 1})};
    const nombre = (s: ReturnType<typeof render>) =>
      s.getByPlaceholderText(translations.es.devotionalBuilder.namePlaceholder);
    const teclea = async (s: ReturnType<typeof render>, extra: string) => {
      await act(async () => {
        const n = nombre(s);
        fireEvent.changeText(n, n.props.value + extra);
      });
    };
    const s1 = render(<DevotionalBuilderScreen />);
    await vueltas();
    await espera(700);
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
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    await teclea(s1, ' y');
    await espera(900);
    const lect = puerta();
    lecturaRetenida = {key: DEVOTIONAL_DRAFT_KEY, p: lect.p};
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(2);
    await teclea(s1, ' z');
    await espera(50);
    lect.abrir();
    await vueltas(6);
    await espera(900);
    const fin = {
      disco: parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY))?.title ?? 'null',
      pantalla: String(nombre(s1).props.value),
    };
    s1.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      retenida: traza.includes('pide-lectura-retenida'),
      fin,
    }).toEqual({
      // CONTROL: la ventana del caso, y la relectura del fin se retuvo.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      retenida: true,
      fin: {disco: 'Titulo PRE y z', pantalla: 'Titulo PRE y z'},
    });
  },
  30000,
);

// R9-284 — dos devocionales apilados; respaldo sin las claves; arriba se
// VACIA el formulario en la ventana (titulo vacio y sin dias): el borrador
// se borra, pero la pantalla de abajo no se blanquea (como en la base, que
// releia un disco sin borrador y no tocaba el formulario). Su « w» guarda
// su propio formulario.
it.each(['multiSet en vuelo', 'turno'] as const)(
  'R9-284: devocional, dos pantallas apiladas, arriba vacia el formulario en la ventana (%s)',
  async caso => {
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_SAVED_KEY] =
      serializeSavedDevotionals([entry('PRE-import', '2026-11-01T00:00:00Z')]);
    AS.__INTERNAL_MOCK_STORAGE__[DEVOTIONAL_DRAFT_KEY] = draft(
      'Titulo PRE',
      'nota PRE',
    );
    const r = respaldo(false) as unknown as {local: Record<string, string>};
    r.local = {'@audio_preferences': JSON.stringify({playbackSpeed: 1})};
    const s = render(
      <>
        <DevotionalBuilderScreen />
        <DevotionalBuilderScreen />
      </>,
    );
    const campo = (i: number) =>
      s.getAllByPlaceholderText(
        translations.es.devotionalBuilder.namePlaceholder,
      )[i];
    const dias = () =>
      s.queryAllByLabelText(translations.es.devotionalBuilder.removeDay).length;
    await vueltas();
    await espera(700);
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
      for (let i = 0; i < 40 && turno.mock.calls.length === 0; i++)
        await tick();
    }
    turno.mockRestore();
    traza.push('edita');
    const diasAntes = dias();
    await act(async () => {
      fireEvent.changeText(campo(1), '');
    });
    await act(async () => {
      const b = s.getAllByLabelText(
        translations.es.devotionalBuilder.removeDay,
      );
      fireEvent.press(b[b.length - 1]);
    });
    const diasTras = dias();
    await espera(900);
    g.abrir();
    await act(async () => {
      await store;
      await imp;
    });
    await vueltas(6);
    await espera(900);
    const fin = {
      disco: disco(DEVOTIONAL_DRAFT_KEY),
      abajo: String(campo(0).props.value),
      arriba: String(campo(1).props.value),
      dias: dias(),
    };
    await act(async () => {
      const n = campo(0);
      fireEvent.changeText(n, n.props.value + ' w');
    });
    await vueltas(4);
    await espera(900);
    const x = parseDevotionalDraft(disco(DEVOTIONAL_DRAFT_KEY));
    s.unmount();
    expect({
      ventana: traza.filter(p => /^(edita|pide-respaldo)$/.test(p)).join(' > '),
      diasAntes,
      diasTras,
      fin,
      despues: x ? x.title + '|' + x.days.length : 'null',
    }).toEqual({
      // CONTROL: la ventana del caso, y arriba se quito su unico dia.
      ventana:
        caso === 'turno' ? 'edita > pide-respaldo' : 'pide-respaldo > edita',
      diasAntes: 2,
      diasTras: 1,
      fin: {disco: null, abajo: 'Titulo PRE', arriba: '', dias: 1},
      despues: 'Titulo PRE w|1',
    });
  },
  30000,
);
