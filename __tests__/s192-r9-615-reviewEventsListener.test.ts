/**
 * R9-615 — el listener de `reviewEvents` ya no se abre.
 *
 * `registerOfflineAdapters` REAL sobre el `SyncEngine` REAL; Firestore y
 * NetInfo simulados en su frontera, y SQLite en la suya. La nube simulada
 * entrega a cada listener los docs que su `where` pide, como `added`, y cuenta
 * cada doc entregado: es la lectura que Firestore cobra.
 *
 * Antes del arreglo, en un aparato nuevo (cursor 0) el listener de
 * `users/{uid}/reviewEvents` bajaba todo el historial subido antes de R9-29
 * (hasta ~7 300 docs por cuenta), el motor consultaba SQLite por cada uno y el
 * adapter los descartaba: nadie lee esa colección de la nube.
 */
interface MockDoc {
  id: string;
  data: Record<string, unknown>;
}
interface MockClause {
  field: string;
  op: string;
  value: number;
}

const mockCloud = new Map<string, MockDoc[]>();
/** Cada `onSnapshot` abierto: la ruta y el piso de su `where`. */
const mockListeners: Array<{path: string; floor: number | undefined}> = [];
/** Docs entregados por un listener, por ruta (una lectura cobrada cada uno). */
const mockDelivered: Record<string, number> = {};
/** Lo que este aparato escribe en la nube, en orden. */
const mockWrites: string[] = [];

function mockMatches(doc: MockDoc, clauses: MockClause[]): boolean {
  return clauses.every(c => {
    const actual = doc.data[c.field];
    if (typeof actual !== 'number') return false;
    if (c.op === '<') return actual < c.value;
    if (c.op === '>=') return actual >= c.value;
    return false;
  });
}

function mockQuery(
  path: string,
  clauses: MockClause[],
  max = Infinity,
): unknown {
  const docs = () =>
    (mockCloud.get(path) ?? [])
      .filter(d => mockMatches(d, clauses))
      .slice(0, max);
  const snap = (d: MockDoc) => ({id: d.id, exists: true, data: () => d.data});
  return {
    where: (field: string, op: string, value: number) =>
      mockQuery(path, [...clauses, {field, op, value}], max),
    orderBy: () => mockQuery(path, clauses, max),
    limit: (n: number) => mockQuery(path, clauses, n),
    get: async () => ({docs: docs().map(snap)}),
    doc: (id: string) => ({
      set: async () => {
        mockWrites.push(`set ${path}/${id}`);
      },
      delete: async () => {
        mockWrites.push(`delete ${path}/${id}`);
        mockCloud.set(
          path,
          (mockCloud.get(path) ?? []).filter(d => d.id !== id),
        );
      },
      get: async () => ({exists: false, id, data: () => undefined}),
    }),
    onSnapshot: (...args: unknown[]) => {
      // El motor pasa `{includeMetadataChanges}` primero.
      const [onNext] = (
        typeof args[0] === 'function' ? args : args.slice(1)
      ) as [(s: unknown) => void];
      mockListeners.push({path, floor: clauses[0]?.value});
      let open = true;
      setTimeout(() => {
        if (!open) return;
        const now = docs();
        mockDelivered[path] = (mockDelivered[path] ?? 0) + now.length;
        onNext({
          metadata: {fromCache: false},
          docChanges: () => now.map(d => ({type: 'added', doc: snap(d)})),
        });
      }, 0);
      return () => {
        open = false;
      };
    },
  };
}

jest.mock('../src/lib/sync/firestore', () => ({
  __esModule: true,
  getFirestore: () => () => ({collection: (p: string) => mockQuery(p, [])}),
  serverTimestamp: () => 'SERVER_TS',
  __resetFirestoreCacheForTests: () => {},
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: () => () => {},
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
  },
}));

/** Los ids de repaso que el motor fue a buscar a SQLite (`getLocal`). */
const mockReviewLookups: string[] = [];
const mockApplyRemoteNote = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('../src/lib/database', () => {
  const instance = {
    initialize: jest.fn().mockResolvedValue(undefined),
    getNotes: jest.fn().mockResolvedValue([]),
    applyRemoteNote: (...args: unknown[]) => mockApplyRemoteNote(...args),
    getDatabase: jest.fn().mockResolvedValue({
      getFirstAsync: async (_sql: string, params: string[]) => {
        mockReviewLookups.push(params[0]);
        return null;
      },
    }),
  };
  return {__esModule: true, default: instance, bibleDB: instance};
});
jest.mock('../src/lib/highlights/HighlightService', () => ({
  HighlightService: jest.fn().mockImplementation(() => ({
    initialize: jest.fn().mockResolvedValue(undefined),
    getAllHighlights: jest.fn().mockResolvedValue([]),
    getHighlightByVerse: jest.fn().mockResolvedValue(null),
  })),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {SyncEngine} from '../src/lib/sync/SyncEngine';
import {registerOfflineAdapters} from '../src/lib/sync/registerOfflineAdapters';
import {REVIEW_EVENT_SYNC_WINDOW_MS} from '../src/lib/memory/reviewEvents';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'info').mockImplementation(() => {});

const UID = 'u1';
const AHORA = Date.now();
const DIA = 24 * 60 * 60 * 1000;
const RUTA = `users/${UID}/reviewEvents`;

async function asentar(): Promise<void> {
  for (let k = 0; k < 30; k++) {
    await new Promise(r => setTimeout(r, 0));
  }
}

let engine: SyncEngine;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCloud.clear();
  mockListeners.length = 0;
  mockWrites.length = 0;
  mockReviewLookups.length = 0;
  mockApplyRemoteNote.mockClear();
  for (const k of Object.keys(mockDelivered)) delete mockDelivered[k];
  engine = new SyncEngine();
});

afterEach(() => {
  engine.stop();
});

it('R9-615: en un aparato nuevo no se abre un listener de reviewEvents ni se lee su historial', async () => {
  // 40 eventos subidos antes de R9-29, dentro de la ventana de 12 meses, y
  // 3 más viejos que la ventana (los borra la limpieza de cada arranque).
  mockCloud.set(RUTA, [
    ...Array.from({length: 40}, (_, i) => ({
      id: `John~3~16__${AHORA - DIA - i}`,
      data: {verseKey: 'John/3/16', updatedAt: AHORA - DIA - i},
    })),
    ...Array.from({length: 3}, (_, i) => ({
      id: `viejo-${i}`,
      data: {updatedAt: AHORA - REVIEW_EVENT_SYNC_WINDOW_MS - (i + 1) * DIA},
    })),
  ]);
  // CONTROL: una nota de otro aparato; su listener sigue y la aplica.
  mockCloud.set(`users/${UID}/notes`, [
    {
      id: 'vnote:John:3:16',
      data: {
        book: 'John',
        chapter: 3,
        verse: 16,
        text: 't',
        note: 'n',
        createdAt: AHORA - DIA,
        updatedAt: AHORA - DIA,
      },
    },
  ]);
  // CONTROL: un evento que quedó en la cola antes de R9-29 sube igual que
  // antes (el flush no usa adapters).
  await AsyncStorage.setItem(
    '@sync_queue_v1',
    JSON.stringify([
      {
        uid: UID,
        collection: 'reviewEvents',
        id: 'John/3/16__777',
        data: {verseKey: 'John/3/16', updatedAt: AHORA - 2 * DIA},
        queuedAt: AHORA - 2 * DIA,
        attempts: 0,
      },
    ]),
  );

  registerOfflineAdapters(engine);
  await engine.start(UID);
  await asentar();
  await engine.__flushForTests();
  await asentar();

  expect({
    listeners: mockListeners.map(l => `${l.path} >= ${l.floor}`).sort(),
    leidosPorListener: mockDelivered[RUTA] ?? 0,
    consultasSqlite: mockReviewLookups.length,
    // CONTROLES
    notasLeidas: mockDelivered[`users/${UID}/notes`],
    notasAplicadas: mockApplyRemoteNote.mock.calls.map(
      c => (c[0] as {id: string}).id,
    ),
    escrituras: [...mockWrites].sort(),
    cola: engine.__getQueueForTests().length,
  }).toEqual({
    // Antes: también `users/u1/reviewEvents >= 0`, 40 leídos y 40 consultas.
    listeners: [`users/${UID}/highlights >= 0`, `users/${UID}/notes >= 0`],
    leidosPorListener: 0,
    consultasSqlite: 0,
    notasLeidas: 1,
    notasAplicadas: ['vnote:John:3:16'],
    escrituras: [
      `delete ${RUTA}/viejo-0`,
      `delete ${RUTA}/viejo-1`,
      `delete ${RUTA}/viejo-2`,
      `set ${RUTA}/John~3~16__777`,
    ],
    cola: 0,
  });
});
