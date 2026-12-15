/**
 * R9-136 (S230) — el BORRADOR de reglas (`firestore.rules.draft`) con lo que
 * la app escribe DE VERDAD, no con fábricas a mano.
 *
 * Un tope demasiado corto es pérdida de datos: la escritura rechazada se
 * reintenta 8 veces y la cola la descarta (R9-33). Así que cada payload de
 * esta prueba sale de los PRODUCTORES REALES y del MOTOR REAL:
 *
 * 1. GRABAR. Corren de verdad: el `SyncEngine` (`start`, el bulk push inicial,
 *    `queueWrite`, `queueDelete`, la detección de un conflicto y
 *    `resolveConflict`), los `*ToRemote` de cada colección (los de notas y
 *    resaltados por su adaptador; los de favoritos y tarjetas, que no se
 *    exportan, por el adaptador que registran sus PROVIDERS montados con
 *    react-test-renderer), `pushNotesFold`, `reviewEventToRemote`, y
 *    `maybeWriteMemoryStatsSummary` (por el paso a segundo plano que lo
 *    dispara). Las entidades salen de sus constructores reales cuando los hay
 *    (`addFavorite`, `addCard`, `reviewCard`, `createCard`, `applyReview`,
 *    `buildReviewEvent`). Lo que se sustituye: la capa nativa de Firestore
 *    (`@react-native-firebase/firestore`, el módulo que `sync/firestore.ts`
 *    envuelve: un falso que GRABA cada `setDoc` con su ruta y sus opciones y
 *    entrega instantáneas vacías del servidor), SQLite (`lib/database` y
 *    `HighlightService`, tablas en memoria), el log de repasos
 *    (`reviewEventStore`, en memoria), AsyncStorage (su mock oficial),
 *    NetInfo, `react-native` (solo `AppState`), y de los contextos solo lo
 *    que monta Auth (`SyncEngineContext`) y los servicios (`ServicesContext`).
 * 2. REPRODUCIR. Cada escritura grabada va al emulador contra el borrador,
 *    como dueño, dos veces: sobre un doc que no existe (create) y sobre uno
 *    que ya existe (update: lo sembrado es la versión anterior del mismo doc
 *    si el motor escribió una, si no, el mismo payload). Con las opciones
 *    que usó el productor (`pushOne`: `{merge: true}`; el log de conflictos y
 *    el resumen de memoria: `set` sin merge), y además con merge.
 *
 * Si mañana un adaptador agrega un campo o una colección que el borrador no
 * admite, esto cae: el campo viaja en el payload grabado, y cada colección de
 * `USER_DATA_COLLECTIONS` tiene que tener una escritura grabada o una
 * excepción con nombre.
 *
 * Los extremos (medidos en S230):
 * - Versículo más largo: Ester 8:9, 491 caracteres en WEB (450 en RVR1960),
 *   de `assets/bible-seed.db`.
 * - La cita de una nota es la selección de versículos de UN capítulo
 *   (`[chapter].tsx`: `${v.verse}. ${v.text}` unidos con `\n`): el capítulo
 *   entero más largo es Salmos 119, 13 404 caracteres en WEB (13 135 RVR1960).
 * - Notas (de versículo y de resaltado): la UI NO tiene `maxLength`. Se toma
 *   el tope del borrador (200 000) como extremo: es el borde, no un margen.
 * - Colecciones de un favorito (`tags`): cada nombre ≤ 40
 *   (`AddToCollectionSheet`), pero la UI no limita CUÁNTAS. Se toma el tope
 *   del borrador (200) como extremo: también es el borde.
 *
 * Correr: `node scripts/test-rules.cjs` (desde un worktree bajo `.claude/`,
 * con `--testMatch "**\/rules-tests/payloadsReales.rules.test.ts"`: el glob
 * de `jest.rules.config.js` no encuentra nada en esa ruta en Windows).
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {createElement} from 'react';
import TestRenderer, {act} from 'react-test-renderer';
import {NEW_RULES, ROOT, rulesEnv} from './harness';

// ---- la capa nativa de Firestore: graba lo que el motor escribe ----------

type Grabada = {
  path: string;
  data: Record<string, unknown>;
  merge: boolean;
};
const mockGrabadas: Grabada[] = [];
/** El `onNext` del listener vivo de cada colección (por ruta). */
const mockEscuchas = new Map<string, (snap: unknown) => void>();

jest.mock('@react-native-firebase/firestore', () => {
  const instantanea = (changes: unknown[]) => ({
    docChanges: () => changes,
    docs: [],
    size: 0,
    metadata: {fromCache: false},
  });
  return {
    getFirestore: () => ({}),
    collection: (_db: unknown, p: string) => ({path: p}),
    doc: (c: {path: string}, id: string) => ({path: `${c.path}/${id}`, id}),
    query: (q: unknown) => q,
    where: () => ({}),
    orderBy: () => ({}),
    limit: () => ({}),
    onSnapshot: (
      q: {path: string},
      _options: unknown,
      onNext: (s: unknown) => void,
    ) => {
      mockEscuchas.set(q.path, onNext);
      setImmediate(() => onNext(instantanea([])));
      return () => {
        if (mockEscuchas.get(q.path) === onNext) mockEscuchas.delete(q.path);
      };
    },
    getDocs: async () => instantanea([]),
    getDoc: async (d: {id: string}) => ({
      exists: () => false,
      id: d.id,
      data: () => undefined,
    }),
    setDoc: async (
      d: {path: string},
      data: Record<string, unknown>,
      options?: {merge?: boolean},
    ) => {
      mockGrabadas.push({
        path: d.path,
        data: JSON.parse(JSON.stringify(data)),
        merge: options?.merge === true,
      });
    },
    deleteDoc: async () => undefined,
    serverTimestamp: () => ({serverTimestamp: true}),
  };
});

// Crashlytics no existe en node: el logger lo pide dentro de un try.
jest.mock('@react-native-firebase/crashlytics', () => {
  throw new Error('sin módulo nativo');
});

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => undefined,
    fetch: () =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
  },
}));

/** Los oyentes de `AppState` (el de MemoryDeck escribe el resumen). */
const mockAppState: Array<(s: string) => void> = [];
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_e: string, cb: (s: string) => void) => {
      mockAppState.push(cb);
      return {remove: () => undefined};
    },
  },
  Platform: {OS: 'android', select: (o: {android?: unknown}) => o.android},
}));

// ---- SQLite y el log de repasos, en memoria ------------------------------

type Fila = Record<string, unknown> & {id: string};
const mockTablas = {
  notes: new Map<string, Fila>(),
  favorites: new Map<string, Fila>(),
  highlights: new Map<string, Fila>(),
};
const mockCopia = (f: Fila): Fila =>
  JSON.parse(
    JSON.stringify(f, (_k, v) => (v === undefined ? null : v)),
    (_k, v) => (v === null ? undefined : v),
  );

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: async () => undefined,
    getNotes: async () => [...mockTablas.notes.values()].map(mockCopia),
    applyRemoteNote: async (row: Fila) => {
      mockTablas.notes.set(row.id, mockCopia(row));
    },
    removeNote: async (id: string) => {
      mockTablas.notes.delete(id);
    },
    getFavorites: async () => [...mockTablas.favorites.values()].map(mockCopia),
    getFavoriteById: async (id: string) => {
      const f = mockTablas.favorites.get(id);
      return f ? mockCopia(f) : null;
    },
    addFavorite: async (f: Fila) => {
      mockTablas.favorites.set(f.id, mockCopia(f));
    },
    removeFavorite: async (id: string) => {
      mockTablas.favorites.delete(id);
    },
    // Los INSERT OR REPLACE de los `applyRemoteUpsert` (favoritos, resaltados).
    executeSql: async (sql: string, p: unknown[] = []) => {
      if (/INTO favorites/.test(sql)) {
        mockTablas.favorites.set(p[0] as string, {
          id: p[0] as string,
          verseId: p[1],
          book: p[2],
          chapter: p[3],
          verse: p[4],
          text: p[5],
          category: p[6],
          rating: p[7],
          tags: JSON.parse(p[8] as string),
          note: p[9] ?? undefined,
          createdAt: p[10],
          updatedAt: p[11],
        });
      } else if (/INTO highlights/.test(sql)) {
        mockTablas.highlights.set(p[1] as string, {
          id: p[0] as string,
          verseId: p[1],
          bookId: p[2],
          chapter: p[3],
          verse: p[4],
          color: p[5],
          category: p[6] ?? undefined,
          note: p[7] ?? undefined,
          createdAt: p[8],
          updatedAt: p[9],
        });
      }
      return {rows: {length: 0, item: () => null, _array: []}};
    },
  },
}));

jest.mock('../src/lib/highlights/HighlightService', () => ({
  HighlightService: class {
    async initialize() {}
    async getAllHighlights() {
      return [...mockTablas.highlights.values()].map(mockCopia);
    }
    async getHighlightByVerse(verseId: string) {
      const h = mockTablas.highlights.get(verseId);
      return h ? mockCopia(h) : null;
    }
    async removeHighlight(verseId: string) {
      mockTablas.highlights.delete(verseId);
    }
  },
}));

const mockRepasos: Array<Record<string, unknown>> = [];
jest.mock('../src/lib/memory/reviewEventStore', () => ({
  __esModule: true,
  addReviewEvent: async (e: Record<string, unknown>) => {
    mockRepasos.push(e);
  },
  getAllReviewEvents: async () => [...mockRepasos],
  getReviewEventById: async () => null,
  clearAllReviewEvents: async () => {
    mockRepasos.length = 0;
  },
  removeReviewEvent: async () => undefined,
}));

jest.mock('../src/context/ServicesContext', () => ({
  useServices: () => ({achievementService: null}),
}));

/** El motor de la prueba, para los providers (sin montar Auth). */
const mockMotor: {engine: unknown} = {engine: null};
jest.mock('../src/context/SyncEngineContext', () => ({
  useSyncEngineOptional: () => mockMotor,
}));

// Después de los mocks: los `require` perezosos de la capa nativa los toman.
import {SyncEngine} from '../src/lib/sync/SyncEngine';
import {setSyncEngine} from '../src/lib/sync/instance';
import {USER_DATA_COLLECTIONS} from '../src/lib/sync/deleteAccountData';
import {registerOfflineAdapters} from '../src/lib/sync/registerOfflineAdapters';
import {
  buildNoteRemotePayload,
  pushNotesFold,
} from '../src/lib/sync/adapters/notes';
import {buildHighlightRemotePayload} from '../src/lib/sync/adapters/highlights';
import {HighlightCategory, HighlightColor} from '../src/lib/highlights';
import {verseNoteId} from '../src/lib/notes/verseNoteKey';
import {
  FavoritesProvider,
  useFavorites,
  type FavoritesContextType,
} from '../src/context/FavoritesContext';
import {
  MemoryDeckProvider,
  useMemoryDeck,
  type MemoryDeckContextValue,
} from '../src/context/MemoryDeckContext';
import {
  applyReview,
  buildVerseKey,
  createCard,
  type MemoryCard,
} from '../src/lib/memory/srs';
import {
  buildReviewEvent,
  reviewEventToRemote,
} from '../src/lib/memory/reviewEvents';
import {logger} from '../src/lib/utils/logger';
import type {Note} from '../src/types/bible';

// react-test-renderer bajo `act`, sin el aviso de que está obsoleto.
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT =
  true;
const consoleError = console.error;
jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
  if (String(args[0]).includes('react-test-renderer is deprecated')) return;
  consoleError(...args);
});

const avisos: string[] = [];
for (const nivel of ['debug', 'info', 'warn', 'error'] as const) {
  jest.spyOn(logger, nivel).mockImplementation(((msg: string) => {
    if (nivel === 'warn' || nivel === 'error') avisos.push(msg);
  }) as never);
}

// ---- los extremos ----------------------------------------------------------

const UID = 'ana';
const DIA = 24 * 60 * 60 * 1000;
/** Ester 8:9 en WEB (`assets/bible-seed.db`): el versículo más largo. */
const VERSICULO_MAX = 491;
/** Salmos 119 entero en WEB, como lo une `[chapter].tsx`. */
const CITA_MAX = 13404;
/** Sin `maxLength` en la UI: el tope del borrador, a propósito. Bajarlo en el
 *  borrador hace caer esta prueba: la UI deja escribir más. */
const NOTA_MAX = 200000;
/** Sin tope de cantidad en la UI: el tope del borrador, a propósito. */
const COLECCIONES_MAX = 200;
/** `AddToCollectionSheet`: `maxLength={40}`. */
const NOMBRE_COLECCION_MAX = 40;
/** El nombre de libro más largo de la base (canónico, inglés). */
const LIBRO_LARGO = '1 Thessalonians';

const FRASE =
  'En el principio era el Verbo, y el Verbo era con Dios, y el Verbo era ' +
  'Dios. Él estaba en el principio con Dios; la luz en las tinieblas ' +
  'resplandece, y las tinieblas no prevalecieron contra ella. ';
/** `n` caracteres de español real (con tildes). */
function texto(n: number, semilla = ''): string {
  const base = semilla + FRASE;
  return base.repeat(Math.ceil(n / base.length) + 1).slice(0, n);
}

const T0 = Date.parse('2026-11-01T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

// Notas: la fila de SQLite (`Note`), lo que el adaptador lee.
const notaTipica: Note = {
  id: verseNoteId('John', 3, 16),
  book: 'John',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito.',
  note: 'Gracia: no por obras.',
  createdAt: iso(T0),
  updatedAt: iso(T0),
  version: 'RVR1960',
  verseEnd: null,
};
const notaExtrema: Note = {
  id: verseNoteId('Psalms', 119, 1),
  book: 'Psalms',
  chapter: 119,
  verse: 1,
  text: texto(CITA_MAX, '1. '),
  note: texto(NOTA_MAX, 'Sermón. '),
  createdAt: iso(T0),
  updatedAt: iso(T0 + 1000),
  version: 'WEB',
  verseEnd: 176,
};
/** Una nota de antes de R9-56: sin versión (no manda el trío). */
const notaSinVersion: Note = {
  id: verseNoteId('Romans', 8, 28),
  book: 'Romans',
  chapter: 8,
  verse: 28,
  text: 'Y sabemos que a los que aman a Dios, todas las cosas les ayudan a bien.',
  note: 'Promesa.',
  createdAt: iso(T0),
  updatedAt: iso(T0),
};

// Resaltados: el típico sin categoría ni nota (viajan como null).
const resaltadoTipico = {
  id: `highlight_John:3:16_${T0}`,
  verseId: 'John:3:16',
  bookId: 'John',
  chapter: 3,
  verse: 16,
  color: HighlightColor.YELLOW,
  createdAt: T0,
  updatedAt: T0,
};
const resaltadoExtremo = {
  id: `highlight_${LIBRO_LARGO}:5:23_${T0}`,
  verseId: `${LIBRO_LARGO}:5:23`,
  bookId: LIBRO_LARGO,
  chapter: 5,
  verse: 23,
  color: HighlightColor.PURPLE,
  category: HighlightCategory.MEMORIZE,
  note: texto(NOTA_MAX, 'Estudio. '),
  createdAt: T0,
  updatedAt: T0 + 1000,
};

// Favoritos ya guardados (los sube el bulk push): la fila de SQLite.
const favoritoTipico = {
  id: 'fav_1700000000000_tipico01',
  verseId: 'John_3_16',
  book: 'John',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo, que ha dado a su Hijo unigénito.',
  category: 'promise',
  rating: 5,
  tags: [] as string[],
  createdAt: T0,
  updatedAt: T0,
};
const favoritoExtremo = {
  id: 'fav_1700000000001_extremo1',
  verseId: 'Esther_8_9',
  book: 'Esther',
  chapter: 8,
  verse: 9,
  text: texto(VERSICULO_MAX, 'Entonces fueron llamados. '),
  category: 'encouragement',
  rating: 3,
  tags: Array.from({length: COLECCIONES_MAX}, (_, i) =>
    texto(NOMBRE_COLECCION_MAX, `Colección ${i + 1} `),
  ),
  note: texto(NOTA_MAX, 'Marcador. '),
  createdAt: T0,
  updatedAt: T0 + 1000,
};

// Tarjetas: de `createCard` y `applyReview`, como el mazo.
function tarjeta(
  libro: string,
  cap: number,
  vers: number,
  text: string,
  version: string,
): MemoryCard {
  return createCard({
    verseKey: buildVerseKey(libro, cap, vers),
    bookName: libro,
    chapter: cap,
    verse: vers,
    text,
    version,
    now: iso(T0),
  });
}
const tarjetaTipica = tarjeta('John', 3, 16, notaTipica.text, 'RVR1960');
let tarjetaExtrema = tarjeta(
  'Esther',
  8,
  9,
  texto(VERSICULO_MAX, 'Entonces fueron llamados. '),
  'WEB',
);
// Repasada: todos los campos de repaso con valor (fallos incluidos).
for (const [i, g] of (
  ['good', 'again', 'good', 'easy', 'hard'] as const
).entries()) {
  tarjetaExtrema = applyReview(tarjetaExtrema, g, new Date(T0 + (i + 1) * DIA));
}

// Un año de repasos en el log (el resumen de memoria con 365 días).
function unAnoDeRepasos(): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let antes = tarjetaTipica;
  const hoy = Date.now();
  for (let d = 364; d >= 0; d--) {
    const now = new Date(hoy - d * DIA);
    const grado = d % 7 === 0 ? 'again' : 'good';
    const despues = applyReview(antes, grado, now);
    out.push(
      buildReviewEvent({
        cardBefore: antes,
        cardAfter: despues,
        grade: grado,
        now,
      }) as unknown as Record<string, unknown>,
    );
    antes = despues;
  }
  return out;
}

// ---- el recorrido real ------------------------------------------------------

const vuelta = () => new Promise(r => setImmediate(r));
async function asentar(motor: SyncEngine): Promise<void> {
  // Hasta que no haya escrituras nuevas en tres vueltas seguidas.
  let n = -1;
  let quietas = 0;
  for (let i = 0; i < 400 && quietas < 3; i++) {
    await act(async () => {
      await vuelta();
      await new Promise(r => setTimeout(r, 5));
    });
    if (mockGrabadas.length === n && motor.__getQueueForTests().length === 0) {
      quietas += 1;
    } else {
      quietas = 0;
    }
    n = mockGrabadas.length;
  }
}

/** Escrituras grabadas, con la etapa que las produjo. */
const etapas: Array<{desde: number; etapa: string}> = [];
const marcar = (etapa: string) =>
  etapas.push({desde: mockGrabadas.length, etapa});
function etapaDe(i: number): string {
  let e = '?';
  for (const m of etapas) if (m.desde <= i) e = m.etapa;
  return e;
}

/** Un cambio del otro dispositivo, por el listener vivo de la colección. */
function remoto(
  coleccion: string,
  id: string,
  data: Record<string, unknown>,
): void {
  const onNext = mockEscuchas.get(`users/${UID}/${coleccion}`);
  if (!onNext) throw new Error(`sin listener para ${coleccion}`);
  onNext({
    docChanges: () => [
      {
        type: 'modified',
        doc: {id: id.replace(/\//g, '~'), exists: () => true, data: () => data},
      },
    ],
    docs: [],
    size: 1,
    metadata: {fromCache: false},
  });
}

let favs: FavoritesContextType;
let mazo: MemoryDeckContextValue;
function Captura(): null {
  favs = useFavorites();
  mazo = useMemoryDeck();
  return null;
}

async function recorrer(): Promise<void> {
  // El estado local de antes de iniciar sesión: lo sube el bulk push.
  for (const n of [notaTipica, notaExtrema, notaSinVersion]) {
    mockTablas.notes.set(n.id, {...n});
  }
  for (const h of [resaltadoTipico, resaltadoExtremo]) {
    mockTablas.highlights.set(h.verseId, {...h});
  }
  for (const f of [favoritoTipico, favoritoExtremo]) {
    mockTablas.favorites.set(f.id, {...f, tags: [...f.tags]});
  }
  const AsyncStorage = require('@react-native-async-storage/async-storage');
  await AsyncStorage.setItem(
    '@memory_deck',
    JSON.stringify({
      [tarjetaTipica.verseKey]: tarjetaTipica,
      [tarjetaExtrema.verseKey]: tarjetaExtrema,
    }),
  );
  mockRepasos.push(...unAnoDeRepasos());

  const motor = new SyncEngine();
  setSyncEngine(motor);
  mockMotor.engine = motor;
  registerOfflineAdapters(motor);
  let arbol: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    arbol = TestRenderer.create(
      createElement(
        FavoritesProvider,
        null,
        createElement(MemoryDeckProvider, null, createElement(Captura)),
      ),
    );
  });
  for (let i = 0; i < 100 && !(mazo?.hydrated && favs && !favs.loading); i++) {
    await act(async () => {
      await vuelta();
    });
  }
  if (!mazo.hydrated || favs.loading)
    throw new Error('los providers no cargaron');

  // 1. El bulk push inicial (deleted: false, deletedAt: null).
  marcar('bulk push');
  await motor.start(UID);
  await asentar(motor);

  // 2. Escrituras de la UI, por sus caminos reales.
  marcar('queueWrite');
  await act(async () => {
    await favs.addFavorite(
      {
        book: 'Juan',
        chapter: 1,
        verse: 1,
        text: 'En el principio era el Verbo.',
      },
      'worship',
      4,
      ['Mañana'],
      'Anotación.',
    );
    mazo.addCard({
      bookName: 'Juan',
      chapter: 1,
      verse: 1,
      text: 'En el principio era el Verbo.',
      version: 'RVR1960',
    });
    mazo.reviewCard(tarjetaExtrema.verseKey, 'again');
  });
  const notaEditada: Note = {
    ...notaExtrema,
    note: texto(NOTA_MAX, 'Editada. '),
    updatedAt: iso(Date.now()),
  };
  mockTablas.notes.set(notaEditada.id, {...notaEditada});
  motor.queueWrite(
    'notes',
    notaEditada.id,
    buildNoteRemotePayload(notaEditada),
  );
  const resaltadoEditado = {...resaltadoExtremo, updatedAt: Date.now()};
  mockTablas.highlights.set(resaltadoEditado.verseId, {...resaltadoEditado});
  motor.queueWrite(
    'highlights',
    resaltadoEditado.verseId,
    buildHighlightRemotePayload(resaltadoEditado),
  );
  // R9-615: ya no se registra; una entrada vieja de la cola sube por su ruta.
  const evento = buildReviewEvent({
    cardBefore: tarjetaExtrema,
    cardAfter: applyReview(tarjetaExtrema, 'good', new Date()),
    grade: 'good',
    now: new Date(),
  });
  motor.queueWrite('reviewEvents', evento.id, reviewEventToRemote(evento));
  await asentar(motor);

  // 3. El resumen de memoria: lo escribe el paso a segundo plano.
  marcar('memoryStats');
  for (const cb of mockAppState) cb('background');
  await asentar(motor);

  // 4. Lápidas (queueDelete con la última copia conocida).
  marcar('queueDelete');
  await act(async () => {
    await favs.removeFavorite(favoritoTipico.id);
    mazo.removeCard(tarjetaTipica.verseKey);
  });
  mockTablas.notes.delete(notaTipica.id);
  motor.queueDelete('notes', notaTipica.id, buildNoteRemotePayload(notaTipica));
  mockTablas.highlights.delete(resaltadoTipico.verseId);
  motor.queueDelete(
    'highlights',
    resaltadoTipico.verseId,
    buildHighlightRemotePayload(resaltadoTipico),
  );
  // R9-51: el pliegue borra un id viejo sin copia (`data: {}`).
  pushNotesFold({written: [], removedIds: ['note_1700000000000_viejo']});
  await asentar(motor);

  // 5. Conflictos con los extremos: el otro dispositivo escribió dentro de la
  // ventana de 30 s; se resuelven por los tres caminos.
  marcar('conflicts');
  const favLocal = mockTablas.favorites.get(favoritoExtremo.id)!;
  remoto('favorites', favoritoExtremo.id, {
    ...favLocal,
    note: texto(NOTA_MAX, 'Del otro. '),
    updatedAt: (favLocal.updatedAt as number) + 1000,
    deleted: false,
    deletedAt: null,
  });
  const notaLocal = buildNoteRemotePayload(notaEditada);
  remoto('notes', notaEditada.id, {
    ...notaLocal,
    note: texto(NOTA_MAX, 'Del otro. '),
    updatedAt: (notaLocal.updatedAt as number) + 1000,
    deleted: false,
    deletedAt: null,
  });
  const resLocal = buildHighlightRemotePayload(resaltadoEditado);
  remoto('highlights', resaltadoEditado.verseId, {
    ...resLocal,
    note: texto(NOTA_MAX, 'Del otro. '),
    category: HighlightCategory.STUDY,
    updatedAt: (resLocal.updatedAt as number) + 1000,
    deleted: false,
    deletedAt: null,
  });
  await asentar(motor);
  const conflictos = motor.__getConflictsForTests();
  const de = (c: string) => conflictos.find(x => x.collection === c);
  if (!de('favorites') || !de('notes') || !de('highlights')) {
    throw new Error(
      'la sonda no armó los tres conflictos: ' +
        conflictos.map(c => c.collection).join(','),
    );
  }
  await act(async () => {
    await motor.resolveConflict(de('favorites')!.id, 'keepMine');
    await motor.resolveConflict(de('notes')!.id, 'keepTheirs');
    const h = de('highlights')!;
    await motor.resolveConflict(h.id, 'merge', {
      ...h.remoteVersion,
      note: h.localVersion.note,
    });
  });
  await asentar(motor);

  motor.stop();
  await act(async () => {
    arbol?.unmount();
  });
}

// ---- medir ------------------------------------------------------------------

const borrador = fs.readFileSync(path.join(ROOT, NEW_RULES), 'utf8');
/**
 * Los topes de `strOk(d, 'k', n, top)` del borrador. Hasta 2d976f31 la
 * función se llamaba `optStr(d, 'k', n)`: con el nombre nuevo esta expresión
 * no encontraba nada, TOPES quedaba `{}` y los controles de abajo escribían
 * `texto(NaN)` (= ''), que pasa. La prueba «el parser encontró…» lo ata.
 */
const TOPES: Record<string, number> = Object.fromEntries(
  [...borrador.matchAll(/strOk\(d, '(\w+)', (\d+), top\)/g)].map(m => [
    m[1],
    Number(m[2]),
  ]),
);
const TOPE_TAGS = Number(/d\.tags\.size\(\) <= (\d+)/.exec(borrador)![1]);
/** Los caracteres de todas las etiquetas juntas (desde 2d976f31). */
const TOPE_TAGS_CHARS = Number(
  /d\.tags\.join\(''\)\.size\(\) <= (\d+)/.exec(borrador)![1],
);
const TOPE_ENTIDAD = Number(/d\.size\(\) <= (\d+)/.exec(borrador)![1]);
const TOPE_OTROS = Number(
  /'memoryStats'[\s\S]*?request\.resource\.data\.size\(\) <= (\d+)/.exec(
    borrador,
  )![1],
);
const SINCRONIZADAS = /c in \[([^\]]*)\]/
  .exec(borrador)![1]
  .split(',')
  .map(s => s.trim().replace(/'/g, ''));

const coleccionDe = (p: string) => p.split('/')[2];
const esEntidad = (p: string) => SINCRONIZADAS.includes(coleccionDe(p));

type Medida = {
  campos: number;
  tope: number;
  /** Cada string con tope: [clave, largo, tope]. */
  conTope: Array<[string, number, number]>;
  sinTope: string[];
  tags: number | null;
  /** Los caracteres de todas las etiquetas juntas. */
  tagsChars: number | null;
  bytes: number;
};
function medir(p: string, d: Record<string, unknown>): Medida {
  const entidad = esEntidad(p);
  const conTope: Array<[string, number, number]> = [];
  const sinTope: string[] = [];
  for (const [k, v] of Object.entries(d)) {
    if (typeof v !== 'string') continue;
    if (entidad && k in TOPES) conTope.push([k, v.length, TOPES[k]]);
    else sinTope.push(k);
  }
  return {
    campos: Object.keys(d).length,
    tope: entidad ? TOPE_ENTIDAD : TOPE_OTROS,
    conTope,
    sinTope: sinTope.sort(),
    tags: Array.isArray(d.tags) ? d.tags.length : null,
    tagsChars: Array.isArray(d.tags) ? d.tags.join('').length : null,
    bytes: Buffer.byteLength(JSON.stringify(d), 'utf8'),
  };
}
/** Por qué el borrador rechazaría `d`, si lo rechaza por un tope. */
function porQue(p: string, d: Record<string, unknown>): string[] {
  const m = medir(p, d);
  const out: string[] = [];
  if (m.campos > m.tope) out.push(`${m.campos} campos > ${m.tope}`);
  for (const [k, n, t] of m.conTope) if (n > t) out.push(`${k}: ${n} > ${t}`);
  if (m.tags !== null && m.tags > TOPE_TAGS)
    out.push(`tags: ${m.tags} > ${TOPE_TAGS}`);
  if (m.tagsChars !== null && m.tagsChars > TOPE_TAGS_CHARS)
    out.push(`tags: ${m.tagsChars} caracteres > ${TOPE_TAGS_CHARS}`);
  return out;
}

/** Los docs de las entidades extremas (el id, como lo escribe `toDocId`). */
const EXTREMOS = new Set([
  favoritoExtremo.id,
  notaExtrema.id,
  resaltadoExtremo.verseId,
  tarjetaExtrema.verseKey.replace(/\//g, '~'),
]);
const tipo = (p: string, d: Record<string, unknown>): string => {
  if (d.deleted === true) return 'lápida';
  const c = coleccionDe(p);
  if (c === 'conflicts') return 'extremo';
  if (c === 'memoryStats') return '365 días';
  return EXTREMOS.has(p.split('/').slice(3).join('/')) ? 'extremo' : 'típico';
};

// ---- las pruebas --------------------------------------------------------------

describe('R9-136: el borrador con los payloads reales de la app', () => {
  let env: RulesTestEnvironment;
  let grabadas: Grabada[];

  beforeAll(async () => {
    await recorrer();
    grabadas = [...mockGrabadas];
    env = await rulesEnv('payloads-reales', {file: NEW_RULES});
  }, 120000);
  afterAll(async () => {
    await env?.cleanup();
  });

  it('el recorrido grabó cada colección que la app escribe, por cada camino', () => {
    const vistas = (etapa: string) =>
      [
        ...new Set(
          grabadas
            .filter((_, i) => etapaDe(i) === etapa)
            .map(g => coleccionDe(g.path)),
        ),
      ].sort();
    expect({
      bulk: vistas('bulk push'),
      escrituras: vistas('queueWrite'),
      resumen: vistas('memoryStats'),
      lapidas: vistas('queueDelete'),
      conflictos: vistas('conflicts'),
    }).toEqual({
      bulk: ['favorites', 'highlights', 'memoryCards', 'notes'],
      escrituras: [
        'favorites',
        'highlights',
        'memoryCards',
        'notes',
        'reviewEvents',
      ],
      resumen: ['memoryStats'],
      lapidas: ['favorites', 'highlights', 'memoryCards', 'notes'],
      // keepMine y keepTheirs/merge suben además la entidad resuelta.
      conflictos: ['conflicts', 'favorites', 'highlights'],
    });
    // Nada falló en silencio en el motor ni en el resumen.
    expect(avisos).toEqual([]);
  });

  it('cada colección de USER_DATA_COLLECTIONS tiene una escritura real o una excepción con nombre', () => {
    // `bookmarks`: la app solo lo lee y lo borra (retiredBookmarksMigration).
    const exentas = ['bookmarks'];
    const escritas = new Set(grabadas.map(g => coleccionDe(g.path)));
    const sinCaso = USER_DATA_COLLECTIONS.filter(
      c => !escritas.has(c) && !exentas.includes(c),
    );
    expect(sinCaso).toEqual([]);
    // Y nada escribe fuera de esa lista.
    expect(
      [...escritas].filter(
        c => !(USER_DATA_COLLECTIONS as readonly string[]).includes(c),
      ),
    ).toEqual([]);
  });

  it('los opcionales viajan como null (deepNullifyUndefined), y el borrador los acepta', () => {
    const tipico = grabadas.find(
      g =>
        g.path === `users/${UID}/highlights/John:3:16` &&
        g.data.deleted === false,
    );
    expect(tipico?.data).toMatchObject({
      category: null,
      note: null,
      deletedAt: null,
    });
    const bulk = grabadas.filter((_, i) => etapaDe(i) === 'bulk push');
    for (const g of bulk) {
      expect(g.data).toMatchObject({deleted: false, deletedAt: null});
    }
  });

  it('la lápida lleva la última copia conocida + deleted: true', () => {
    const lapida = grabadas.find(
      g =>
        g.path === `users/${UID}/favorites/${favoritoTipico.id}` &&
        g.data.deleted === true,
    );
    expect(lapida?.data).toMatchObject({
      verseId: favoritoTipico.verseId,
      text: favoritoTipico.text,
      deleted: true,
    });
    expect(typeof lapida?.data.deletedAt).toBe('number');
  });

  it('memoryStats va al doc `summary`; conflicts con las tres versiones anidadas', () => {
    const resumen = grabadas.filter(g => coleccionDe(g.path) === 'memoryStats');
    expect(resumen.map(g => g.path)).toEqual([
      `users/${UID}/memoryStats/summary`,
    ]);
    const conflictos = grabadas.filter(
      g => coleccionDe(g.path) === 'conflicts',
    );
    expect(conflictos).toHaveLength(3);
    for (const c of conflictos) {
      expect(c.merge).toBe(false);
      expect(Object.keys(c.data).sort()).toEqual(
        expect.arrayContaining([
          'localVersion',
          'remoteVersion',
          'resolvedValue',
        ]),
      );
    }
  });

  it('cada escritura grabada pasa el borrador como create y como update, con las opciones del productor', async () => {
    const fallas: string[] = [];
    for (const [i, g] of grabadas.entries()) {
      const anterior = [...grabadas.slice(0, i)]
        .reverse()
        .find(x => x.path === g.path);
      const modos: boolean[] = g.merge ? [true] : [false, true];
      for (const merge of modos) {
        for (const caso of ['create', 'update'] as const) {
          const uid = `p${i}${merge ? 'm' : 's'}${caso[0]}`;
          const ruta = g.path.replace(`users/${UID}/`, `users/${uid}/`);
          if (caso === 'update') {
            await env.withSecurityRulesDisabled(async ctx => {
              await ctx
                .firestore()
                .doc(ruta)
                .set((anterior ?? g).data);
            });
          }
          const db = env.authenticatedContext(uid).firestore();
          try {
            await assertSucceeds(db.doc(ruta).set(g.data, {merge}));
          } catch (err) {
            fallas.push(
              `${g.path} [${etapaDe(i)}, ${caso}, merge=${merge}]: ` +
                `${porQue(g.path, g.data).join('; ') || String(err)}`,
            );
          }
        }
      }
    }
    expect(fallas).toEqual([]);
  });

  describe('controles: los mismos payloads SÍ caen cuando deben', () => {
    const extremoDe = (c: string) =>
      grabadas.find(
        g => coleccionDe(g.path) === c && tipo(g.path, g.data) === 'extremo',
      )!;

    it('un tope de campos por debajo del real rechaza el payload más ancho', async () => {
      const entidades = grabadas.filter(g => esEntidad(g.path));
      const ancho = entidades.reduce((a, b) =>
        Object.keys(b.data).length > Object.keys(a.data).length ? b : a,
      );
      const n = Object.keys(ancho.data).length;
      const ctl = await rulesEnv('payloads-ctl-campos', {
        text: borrador.replace('d.size() <= 64', `d.size() <= ${n - 1}`),
      });
      try {
        const db = ctl.authenticatedContext(UID).firestore();
        await assertFails(db.doc(ancho.path).set(ancho.data, {merge: true}));
      } finally {
        await ctl.cleanup();
      }
    });

    it('una colección fuera de la lista rechaza su payload', async () => {
      const fav = extremoDe('favorites');
      const ctl = await rulesEnv('payloads-ctl-lista', {
        text: borrador.replace("c in ['favorites', ", 'c in ['),
      });
      try {
        const db = ctl.authenticatedContext(UID).firestore();
        await assertFails(db.doc(fav.path).set(fav.data, {merge: true}));
      } finally {
        await ctl.cleanup();
      }
    });

    it('el parser encontró los topes del borrador (si no, los controles no controlan nada)', () => {
      expect(Object.keys(TOPES).sort()).toEqual([
        'book',
        'bookName',
        'category',
        'note',
        'text',
        'verseId',
        'verseKey',
      ]);
      for (const n of [
        ...Object.values(TOPES),
        TOPE_TAGS,
        TOPE_TAGS_CHARS,
        TOPE_ENTIDAD,
        TOPE_OTROS,
      ]) {
        expect(n).toBeGreaterThan(0);
      }
    });

    // Cayó con 2d976f31 por el parser (TOPES vacío: `texto(NaN)` = ''), no
    // por `kept`: las tres escrituras son creates sobre un uid nuevo. Con el
    // parser arreglado pasa igual que antes; se agrega el tope de caracteres
    // de las etiquetas.
    it('uno más del tope en note, text y tags se rechaza (el borde es el borde)', async () => {
      const nota = extremoDe('notes');
      const fav = extremoDe('favorites');
      const db = env.authenticatedContext('bordes').firestore();
      const ruta = (g: Grabada) =>
        g.path.replace(`users/${UID}/`, 'users/bordes/');
      await assertFails(
        db
          .doc(ruta(nota))
          .set({...nota.data, note: texto(TOPES.note + 1)}, {merge: true}),
      );
      await assertFails(
        db
          .doc(ruta(nota))
          .set({...nota.data, text: texto(TOPES.text + 1)}, {merge: true}),
      );
      await assertFails(
        db
          .doc(ruta(fav))
          .set(
            {...fav.data, tags: [...(fav.data.tags as string[]), 'una más']},
            {merge: true},
          ),
      );
      // Los caracteres: las etiquetas del extremo, la última estirada hasta
      // pasar el total por uno.
      const tags = [...(fav.data.tags as string[])];
      const faltan = TOPE_TAGS_CHARS - tags.join('').length;
      expect(faltan).toBeGreaterThan(0);
      tags[tags.length - 1] += texto(faltan + 1);
      await assertFails(
        db.doc(ruta(fav)).set({...fav.data, tags}, {merge: true}),
      );
      tags[tags.length - 1] = tags[tags.length - 1].slice(0, -1);
      await assertSucceeds(
        db.doc(ruta(fav)).set({...fav.data, tags}, {merge: true}),
      );
    });

    // Lo que leía el orquestador en la falla de arriba, como control aparte:
    // en un UPDATE el tope mira lo que la escritura cambia (`kept`).
    it('un update: el extremo en la nube y uno más del tope encima se rechaza; el mismo payload fuera de tope sobre sí mismo pasa', async () => {
      const nota = extremoDe('notes');
      const ruta = nota.path.replace(`users/${UID}/`, 'users/kept/');
      const db = env.authenticatedContext('kept').firestore();
      const sembrar = async (data: Record<string, unknown>) =>
        env.withSecurityRulesDisabled(async ctx => {
          await ctx.firestore().doc(ruta).set(data);
        });
      const reloj = (nota.data.updatedAt as number) + 1;
      await sembrar(nota.data);
      await assertFails(
        db
          .doc(ruta)
          .set(
            {...nota.data, note: texto(TOPES.note + 1), updatedAt: reloj},
            {merge: true},
          ),
      );
      // Un doc de antes de estas reglas, ya fuera de tope: su mismo payload
      // (la lápida de queueDelete lleva la copia local) pasa.
      const fuera = {...nota.data, note: texto(TOPES.note + 1)};
      await sembrar(fuera);
      await assertSucceeds(
        db
          .doc(ruta)
          .set({...fuera, updatedAt: reloj, deleted: true}, {merge: true}),
      );
    });

    it('en un update cuenta la UNIÓN de campos: lo que ya estaba en la nube suma', async () => {
      const fav = extremoDe('favorites');
      const n = Object.keys(fav.data).length;
      const extra = (k: number) =>
        Object.fromEntries(
          Array.from({length: k}, (_, i) => [`deOtraVersion${i}`, 1]),
        );
      const db = env.authenticatedContext('union').firestore();
      const a = 'users/union/favorites/cabe';
      const b = 'users/union/favorites/no-cabe';
      await env.withSecurityRulesDisabled(async ctx => {
        await ctx
          .firestore()
          .doc(a)
          .set(extra(TOPE_ENTIDAD - n));
        await ctx
          .firestore()
          .doc(b)
          .set(extra(TOPE_ENTIDAD - n + 1));
      });
      await assertSucceeds(db.doc(a).set(fav.data, {merge: true}));
      await assertFails(db.doc(b).set(fav.data, {merge: true}));
    });
  });

  it('informe: campos y largos de cada payload real contra sus topes', () => {
    const filas: string[] = [];
    const porClave = new Map<string, {g: Grabada; m: Medida; n: number}>();
    for (const g of grabadas) {
      const clave = `${coleccionDe(g.path)} | ${tipo(g.path, g.data)}`;
      const m = medir(g.path, g.data);
      const prev = porClave.get(clave);
      if (!prev || m.campos > prev.m.campos || m.bytes > prev.m.bytes) {
        porClave.set(clave, {g, m, n: (prev?.n ?? 0) + 1});
      } else {
        prev.n += 1;
      }
    }
    const sinTope = new Map<string, Set<string>>();
    for (const [clave, {m, n}] of [...porClave.entries()].sort()) {
      const largos = m.conTope
        .filter(([, l]) => l > 0)
        .map(([k, l, t]) => `${k} ${l}/${t}`)
        .join(', ');
      filas.push(
        `${clave} | ${m.campos}/${m.tope} (margen ${m.tope - m.campos}) | ` +
          `${largos || '-'}${m.tags !== null ? ` | tags ${m.tags}/${TOPE_TAGS}, ${m.tagsChars}/${TOPE_TAGS_CHARS} caracteres` : ''} | ` +
          `~${Math.round(m.bytes / 1024)} KiB | ${n} escrituras`,
      );
      const c = clave.split(' | ')[0];
      if (!sinTope.has(c)) sinTope.set(c, new Set());
      for (const k of m.sinTope) sinTope.get(c)!.add(k);
    }
    const lista = Object.fromEntries(
      [...sinTope.entries()].sort().map(([c, s]) => [c, [...s].sort()]),
    );
    // eslint-disable-next-line no-console -- el informe ES la salida de esta prueba
    console.log(
      'R9-136 — payloads reales contra el borrador\n' +
        filas.join('\n') +
        '\n\nStrings SIN tope (no están en entityOk; conflicts/memoryStats no topan ninguno):\n' +
        JSON.stringify(lista, null, 1),
    );
    // Un string nuevo sin tope es algo que mirar al revisar R9-136: esta
    // lista cambia a propósito cuando un productor agrega uno.
    expect(lista).toEqual({
      conflicts: ['choice', 'collection', 'docId', 'id'],
      favorites: ['id'],
      highlights: ['bookId', 'color'],
      memoryCards: ['addedAt', 'dueAt', 'lastReviewedAt', 'version'],
      memoryStats: [],
      notes: ['version'],
      reviewEvents: ['grade'],
    });
  });
});
