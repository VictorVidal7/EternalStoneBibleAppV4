/**
 * R9-872 — the turn of `SyncEngine.intend` (R9-843) when a wait rejects.
 *
 * `intend` keeps one turn per doc (`intentTurns`): each call's answer waits
 * for the earlier one of its doc, and a turn that settles leaves the map
 * only if it is still the doc's newest (`leave` checks identity). Two paths
 * of that had no test: the tests of R9-843 (round 2, `82f0e024`) stayed
 * green with either mutation below (S211 revS5b, sondas P1 and P2; brought
 * here as they were measured).
 *
 * - X4: on the rejected side, the turn leaves WITHOUT checking whose it is.
 *   The newer turn of the doc is erased with it, so a tap made between the
 *   rejection of an earlier one and the answer of the next finds nobody to
 *   wait for and comes back first: the broken order of R9-843 (its row
 *   lands under the older one).
 * - X9: after an earlier one that rejected, its own rejection is swallowed:
 *   the caller hears «done» for a wait that failed.
 *
 * Nothing in `awaitIntent` rejects today (a failed or late intention is
 * logged, not thrown). The tests force it as the tests of R9-843 do: the
 * warning of the deadline throws.
 *
 * Lo REAL: `SyncEngine` (`intend`, `awaitIntent`, the deadline), the
 * highlights adapter and `HighlightService`. Lo sustituido: SQLite (the
 * `highlights` table in memory), Firestore (the least the engine uses),
 * NetInfo, AsyncStorage's key of the intentions (hung by hand) and
 * `logger.warn` (to make a wait reject). The harness is a cut of
 * `s211-r9-843-orden-toques.test.tsx` (highlights only).
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {act} from '@testing-library/react-native';

type HRow = {
  id: string;
  verse_id: string;
  book_id: string;
  chapter: number;
  verse: number;
  color: string;
  category: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
};

/** The `highlights` table, by `verse_id` (UNIQUE). */
const mockHighlights = new Map<string, HRow>();

jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getDatabase: jest.fn(async () => ({execAsync: async () => undefined})),
    executeSql: jest.fn(async (sql: string, p: unknown[] = []) => {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SELECT * FROM highlights WHERE verse_id')) {
        const row = mockHighlights.get(p[0] as string);
        const arr = row ? [{...row}] : [];
        return {rows: {_array: arr, length: arr.length}};
      }
      throw new Error('sentencia no prevista en la prueba: ' + s);
    }),
  },
}));

// ---- Firestore: the least the engine uses ----
type MockData = Record<string, unknown>;
const mockServer = new Map<string, MockData>();
const mockListeners = new Map<string, (snapshot: unknown) => void>();

function mockSnapshot(changes: Array<{id: string; data: MockData}>) {
  const docs = changes.map(c => ({id: c.id, exists: true, data: () => c.data}));
  return {
    docChanges: () => docs.map(doc => ({type: 'modified', doc})),
    docs,
    size: docs.length,
  };
}

function mockCollection(path: string) {
  const query = {
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    onSnapshot: (...args: unknown[]) => {
      const next = (typeof args[0] === 'function' ? args[0] : args[1]) as (
        snapshot: unknown,
      ) => void;
      mockListeners.set(path, next);
      setImmediate(() => {
        if (mockListeners.get(path) === next) next(mockSnapshot([]));
      });
      return () => {
        if (mockListeners.get(path) === next) mockListeners.delete(path);
      };
    },
    get: async () => mockSnapshot([]),
    doc: (id: string) => ({
      set: async (data: MockData, options?: {merge?: boolean}) => {
        const key = `${path}/${id}`;
        const next = {
          ...(options?.merge ? mockServer.get(key) : undefined),
          ...data,
        };
        mockServer.set(key, next);
        mockListeners.get(path)?.(mockSnapshot([{id, data: next}]));
        await new Promise(resolve => setImmediate(resolve));
      },
      get: async () => {
        const data = mockServer.get(`${path}/${id}`);
        return {id, exists: data !== undefined, data: () => data};
      },
      delete: async () => {
        mockServer.delete(`${path}/${id}`);
      },
    }),
  };
  return query;
}

const mockFirestoreFn = Object.assign(
  () => ({collection: (path: string) => mockCollection(path)}),
  {FieldValue: {serverTimestamp: () => 'SERVER_TS'}},
);

jest.mock('../src/lib/sync/firestore', () => ({
  ...jest.requireActual('../src/lib/sync/firestore'),
  getFirestore: () => mockFirestoreFn,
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

import {HighlightColor} from '../src/lib/highlights';
import {setSyncEngine} from '../src/lib/sync';
import {highlightsSyncAdapter} from '../src/lib/sync/adapters/highlights';
import {
  INTENT_TIMEOUT_MS,
  SyncEngine,
  cursorStorageKey,
} from '../src/lib/sync/SyncEngine';
import {INTENTS_STORAGE_KEY} from '../src/lib/sync/intents';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const UID = 'uid-r9-872';
const HOUR = 60 * 60 * 1000;
const HLS = `users/${UID}/highlights`;
const VID = 'Juan:3:16';

let engine: SyncEngine;

const settle = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

const store = AsyncStorage as unknown as {setItem: jest.Mock};
/** Puts back what a test replaced in AsyncStorage, also when it failed. */
let restoreStore: (() => void) | null = null;
/** The fake clock when the last `timeline` began. */
let t0 = 0;

/** The key of the intentions never answers (the rest of the disk does). */
function hangDiskOfIntents(): void {
  const realSet = store.setItem.getMockImplementation()!;
  const real = (...a: unknown[]) =>
    (realSet as (...b: unknown[]) => unknown)(...a);
  restoreStore = () => store.setItem.mockImplementation(realSet);
  store.setItem.mockImplementation((key: unknown, ...rest: unknown[]) => {
    if (key !== INTENTS_STORAGE_KEY) return real(key, ...rest);
    return new Promise(() => undefined);
  });
}

type Tap = {at: number; name: string; run: () => Promise<unknown>};

/** `intend` alone, as a caller awaits it. */
const tap = (at: number, name: string): Tap => ({
  at,
  name,
  run: () => engine.intend('highlights', VID),
});

/**
 * The taps, each at its time on a fake clock. The clock stops at every tap
 * and at every deadline, so what comes back is told with the ms it came
 * back at (or with the error it rejected with).
 */
async function timeline(taps: Tap[]): Promise<string[]> {
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });
  t0 = Date.now();
  const back: string[] = [];
  const times = [
    ...new Set(taps.flatMap(x => [x.at, x.at + INTENT_TIMEOUT_MS])),
  ].sort((a, b) => a - b);
  let now = 0;
  for (const time of times) {
    await act(async () => {
      jest.advanceTimersByTime(time - now);
      await settle();
    });
    now = time;
    for (const x of taps.filter(y => y.at === time)) {
      await act(async () => {
        void x.run().then(
          () => back.push(`${x.name}@${Date.now() - t0}`),
          (e: unknown) => back.push(`${x.name} FALLÓ: ${String(e)}`),
        );
        await settle();
      });
    }
  }
  jest.useRealTimers();
  await act(async () => {
    await settle(12);
  });
  return back;
}

/** What the engine still holds of the turns of `intend` (private). */
const turnsHeld = (): number =>
  (engine as unknown as {intentTurns?: Map<string, unknown>}).intentTurns
    ?.size ?? 0;

/** This phone and the cloud hold a yellow highlight on `VID`; the engine
 *  runs for the account, with the highlights adapter. */
async function startWithHighlight(): Promise<void> {
  const T = Date.now() - HOUR;
  await AsyncStorage.setItem(`@sync_first_push_done:${UID}`, '2');
  await AsyncStorage.setItem(cursorStorageKey('highlights', UID), String(T));
  await AsyncStorage.setItem('@local_store_owner_uid', UID);
  mockHighlights.set(VID, {
    id: 'h-16',
    verse_id: VID,
    book_id: 'Juan',
    chapter: 3,
    verse: 16,
    color: HighlightColor.YELLOW,
    category: null,
    note: null,
    created_at: T,
    updated_at: T + 60_000,
  });
  mockServer.set(`${HLS}/${VID}`, {
    verseId: VID,
    color: HighlightColor.YELLOW,
    updatedAt: T + 60_000,
  });
  engine.register(highlightsSyncAdapter);
  await engine.start(UID);
  await settle();
}

const warn = logger.warn as unknown as jest.Mock;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockHighlights.clear();
  mockServer.clear();
  mockListeners.clear();
  engine = new SyncEngine();
  setSyncEngine(engine);
});

afterEach(() => {
  jest.useRealTimers();
  restoreStore?.();
  restoreStore = null;
  engine.stop();
  setSyncEngine(null);
  warn.mockReset();
  warn.mockImplementation(() => {});
});

describe('R9-872 — el turno de intend cuando una espera rechaza', () => {
  it('un toque hecho ENTRE el rechazo del anterior y la vuelta del siguiente espera su turno (no vuelve antes)', async () => {
    await startWithHighlight();
    hangDiskOfIntents();
    const back = await timeline([
      tap(0, 't1'),
      tap(200, 't2'),
      {
        // The next warning is the one of the deadline of t1 (3000): its wait
        // rejects. t2 still waits for its own deadline (3200).
        at: 2950,
        name: 'aviso roto',
        run: async () => {
          warn.mockImplementationOnce(() => {
            throw new Error('aviso roto');
          });
        },
      },
      // Made after t1 rejected and before t2 is back: one is past its
      // deadline, so these skip the disk and wait only for their turn.
      tap(3100, 'tX'),
      tap(3150, 'tY'),
    ]);
    // With the turn of t1 leaving without checking whose turn it erases
    // (X4), t2's turn went with it: tX@3100 and tY@3150 came back before
    // t2@3200, and their rows would land under the older one.
    expect({vuelven: back, turnos: turnsHeld()}).toEqual({
      vuelven: [
        'aviso roto@2950',
        't1 FALLÓ: Error: aviso roto',
        't2@3200',
        'tX@3200',
        'tY@3200',
      ],
      turnos: 0,
    });
  });

  it('dos rechazos SEGUIDOS del mismo doc: cada llamador oye el suyo, y el tercero vuelve', async () => {
    await startWithHighlight();
    hangDiskOfIntents();
    let n = 0;
    const back = await timeline([
      tap(0, 't1'),
      tap(200, 't2'),
      {
        // The next two warnings are the ones of the deadlines of t1 (3000)
        // and of t2 (3200): both waits reject, each with its own number.
        at: 2950,
        name: 'avisos rotos',
        run: async () => {
          const broken = () => {
            n += 1;
            throw new Error('aviso roto ' + n);
          };
          warn.mockImplementationOnce(broken).mockImplementationOnce(broken);
        },
      },
      tap(3500, 't3'),
    ]);
    // With the own rejection swallowed behind an earlier one that rejected
    // (X9), t2 heard «t2@3200»: done, for a wait that failed.
    expect({vuelven: back, turnos: turnsHeld()}).toEqual({
      vuelven: [
        'avisos rotos@2950',
        't1 FALLÓ: Error: aviso roto 1',
        't2 FALLÓ: Error: aviso roto 2',
        't3@3500',
      ],
      turnos: 0,
    });
  });
});
