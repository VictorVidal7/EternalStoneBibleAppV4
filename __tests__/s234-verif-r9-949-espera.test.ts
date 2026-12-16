/**
 * R9-949 (S234) — verificacion de tercero: `SyncEngine.awaitServerCaughtUp`
 * por si solo (las sondas de la 234 lo recorren con el import entero, donde
 * todas las colecciones contestan juntas y la sesion no cambia: tres
 * mutantes del metodo sobrevivian ahi). Estado interno puesto a mano (la
 * sesion, los adaptadores y lo que cada oyente ya aplico): lo que se prueba
 * es la regla del metodo, no el oyente.
 */
jest.mock('../src/lib/sync/firestore', () => ({
  __esModule: true,
  getFirestore: () => () => ({}),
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

import {SyncEngine} from '../src/lib/sync';

type Interno = {
  uid: string | null;
  adapters: Map<string, unknown>;
  serverSync: Map<string, {caughtUp: boolean; settle: () => void}>;
};

function motor(
  uid: string | null,
  colecciones: Record<string, boolean>,
): {engine: SyncEngine; interno: Interno} {
  const engine = new SyncEngine();
  const interno = engine as unknown as Interno;
  for (const [c, alDia] of Object.entries(colecciones)) {
    interno.adapters.set(c, {collection: c});
    interno.serverSync.set(c, {caughtUp: alDia, settle: () => {}});
  }
  interno.uid = uid;
  return {engine, interno};
}

/** La promesa y si ya termino (sin esperarla). */
function seguir(p: Promise<boolean>) {
  const estado = {listo: false, valor: undefined as boolean | undefined};
  void p.then(v => {
    estado.listo = true;
    estado.valor = v;
  });
  return estado;
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('VERIF R9-949 (S234) — `awaitServerCaughtUp`', () => {
  it('sin sesion contesta `false` en el acto: no hace esperar el plazo entero a nadie', async () => {
    const {engine} = motor(null, {notes: false, favorites: false});
    const e = seguir(
      engine.awaitServerCaughtUp(['notes', 'favorites'], 15_000),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(e).toEqual({listo: true, valor: false});
  });

  it('espera a TODAS las colecciones pedidas: una al dia y otra no es `false` al vencer el plazo, y `true` cuando la otra contesta', async () => {
    const {engine, interno} = motor('ana', {notes: true, favorites: false});
    const vence = seguir(
      engine.awaitServerCaughtUp(['notes', 'favorites'], 1_000),
    );
    await jest.advanceTimersByTimeAsync(500);
    expect(vence.listo).toBe(false);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(vence).toEqual({listo: true, valor: false});

    const contesta = seguir(
      engine.awaitServerCaughtUp(['notes', 'favorites'], 1_000),
    );
    await jest.advanceTimersByTimeAsync(300);
    expect(contesta.listo).toBe(false);
    interno.serverSync.get('favorites')!.caughtUp = true;
    await jest.advanceTimersByTimeAsync(200);
    expect(contesta).toEqual({listo: true, valor: true});
  });

  // S234, tras el revisor de sync (`df221388`): una coleccion sin adaptador no
  // tiene oyente, asi que la nube no dijo nada de ella: no cuenta como al dia
  // (antes esta fila fijaba lo contrario, la prueba de la cola).
  it('una coleccion sin adaptador NO cuenta como confirmada: espera el plazo y da `false`', async () => {
    const {engine} = motor('ana', {notes: true});
    const e = seguir(
      engine.awaitServerCaughtUp(['notes', 'memoryCards'], 1_000),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(e.listo).toBe(false);
    await jest.advanceTimersByTimeAsync(1_200);
    expect(e).toEqual({listo: true, valor: false});
  });

  it('la sesion cambia durante la espera (otra cuenta, ya al dia): `false`, no la nube de la otra cuenta como si fuera la de esta', async () => {
    const {engine, interno} = motor('ana', {notes: false, favorites: false});
    const e = seguir(
      engine.awaitServerCaughtUp(['notes', 'favorites'], 15_000),
    );
    await jest.advanceTimersByTimeAsync(200);
    expect(e.listo).toBe(false);
    interno.uid = 'beto';
    interno.serverSync.get('notes')!.caughtUp = true;
    interno.serverSync.get('favorites')!.caughtUp = true;
    await jest.advanceTimersByTimeAsync(100);
    expect(e).toEqual({listo: true, valor: false});
  });

  it('la sesion termina durante la espera (`stop()`): `false` en el siguiente vistazo, no al vencer el plazo', async () => {
    const {engine} = motor('ana', {notes: false});
    const e = seguir(engine.awaitServerCaughtUp(['notes'], 15_000));
    await jest.advanceTimersByTimeAsync(200);
    engine.stop();
    await jest.advanceTimersByTimeAsync(100);
    expect(e).toEqual({listo: true, valor: false});
  });
});
