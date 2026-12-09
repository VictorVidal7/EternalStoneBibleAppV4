/**
 * S212 (d7) — R9-870: el reintento del aviso de «sin enlazar»
 * (retryUnreadLink) vuelve a preguntar en quien esta el SDK antes de negar.
 *
 * getAppUserID() rechazaba UNA vez en P1 (R9-857 (a): queda el aviso) y las
 * lecturas seguian caidas: cada monto se negaba, tambien con el SDK ya en la
 * cuenta (revM, K3; la base cobraba ahi, a la cuenta correcta). Ahora, si la
 * lectura del reintento cae, se le pregunta otra vez al SDK: si dice la
 * cuenta en sesion, se cobra a esa cuenta, sin logIn; cualquier otra cosa se
 * niega como antes.
 *
 * Servicio real; el SDK simulado solo en su frontera (el arnes de «R9-135
 * P1» de offeringService.test.ts, copiado sin cambios).
 */
import * as SecureStore from 'expo-secure-store';
import Purchases from 'react-native-purchases';
import {
  ENTITLEMENT_ID,
  initialize,
  linkUser,
  linkUpgradedUser,
  purchaseUnlock,
  restore,
  setSessionAccount,
  forgetSessionAccount,
  __resetForTests,
  __setApiKeyForTests,
  STORE_CALL_TIMEOUT_MS,
} from '../src/lib/offering/offeringService';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {
  getPendingLinkUid,
  setPendingLinkUid,
} from '../src/lib/offering/pendingLink';

type Info = {entitlements: {active: Record<string, unknown>; all: object}};
const sdk = Purchases as unknown as {
  logIn: jest.Mock;
  getCustomerInfo: jest.Mock;
  getAppUserID: jest.Mock;
  isAnonymous: jest.Mock;
  purchasePackage: jest.Mock;
  restorePurchases: jest.Mock;
  __reset: () => void;
};
const active: Info = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const inactive: Info = {entitlements: {active: {}, all: {}}};
const ANON = '$RCAnonymousID:7e17';
const pkg = {identifier: 'o2'} as never;
const offline = {code: '10', message: 'network'};
const linkFailed = {status: 'error', message: 'Account link failed'};

function world(startAs: string, customers: Record<string, Info> = {}) {
  const w = {
    user: startAs,
    customers: {...customers},
    storeHolds: false,
    charges: [] as string[],
    restoredAs: [] as string[],
    /** Ronda 2: con `holdLogIns`, cada logIn queda en `held` hasta go(). */
    holdLogIns: false,
    held: [] as {uid: string; go: () => void}[],
  };
  const info = (id: string) => w.customers[id] ?? inactive;
  sdk.getAppUserID.mockImplementation(async () => w.user);
  sdk.isAnonymous.mockImplementation(async () =>
    w.user.startsWith('$RCAnonymousID'),
  );
  sdk.logIn.mockImplementation((uid: string) => {
    if (!w.holdLogIns) {
      w.user = uid;
      return Promise.resolve({customerInfo: info(uid)});
    }
    return new Promise(res => {
      const h = {
        uid,
        go: () => {
          w.held.splice(w.held.indexOf(h), 1);
          w.user = uid;
          res({customerInfo: info(uid)});
        },
      };
      w.held.push(h);
    });
  });
  sdk.getCustomerInfo.mockImplementation(async () => info(w.user));
  sdk.purchasePackage.mockImplementation(async () => {
    w.charges.push(w.user);
    w.storeHolds = true;
    w.customers[w.user] = active;
    return {customerInfo: active};
  });
  sdk.restorePurchases.mockImplementation(async () => {
    w.restoredAs.push(w.user);
    if (w.storeHolds) w.customers[w.user] = active;
    return info(w.user);
  });
  return w;
}
/** RevenueCat no contesta lecturas (sin red y sin cache) hasta readsUp(). */
const readsDown = () =>
  sdk.getCustomerInfo.mockImplementation(async () => {
    throw offline;
  });
const readsUp = (w: ReturnType<typeof world>) =>
  sdk.getCustomerInfo.mockImplementation(
    async () => w.customers[w.user] ?? inactive,
  );
/** Un arranque en frio: AuthContext avisa antes de initialize(). */
async function coldStart(account: string | null) {
  __resetForTests();
  __setApiKeyForTests('test-key');
  if (account !== null) await linkUser(account);
  else setSessionAccount(null);
  await initialize();
}
function track<R>(p: Promise<R>): {value?: R} {
  const box: {value?: R} = {};
  void p.then(v => (box.value = v));
  return box;
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
/**
 * Frio con `account` en sesion; el getAppUserID() de P1 rechaza UNA vez (o,
 * `'lanza'`, lanza en el acto, sincronico, UNA vez).
 */
async function coldStartAfterOneRejection(
  account: string,
  how: 'rechaza' | 'lanza' = 'rechaza',
) {
  if (how === 'rechaza') {
    sdk.getAppUserID.mockRejectedValueOnce(new Error('native'));
  } else {
    sdk.getAppUserID.mockImplementationOnce(() => {
      throw new Error('native');
    });
  }
  await coldStart(account);
  expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
  expect(sdk.getAppUserID).toHaveBeenCalledTimes(1);
}

beforeEach(async () => {
  __resetForTests();
  sdk.__reset();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await setPendingLinkUid(null);
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('R9-870 — el reintento vuelve a preguntar en quien esta el SDK antes de negar', () => {
  it('K3 — el SDK ya en la cuenta y las lecturas caidas: el monto pregunta otra vez, el SDK dice la cuenta, y se cobra a la cuenta, sin logIn', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');

    // Antes: linkFailed (y asi cada monto mientras siguieran las lecturas
    // caidas), con una sola pregunta a getAppUserID().
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('K3, con el getAppUserID() de P1 que LANZA en el acto (una vez): lo mismo, se cobra a la cuenta, sin logIn', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly', 'lanza');

    // Antes: linkFailed.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
  });

  it('el SDK dice el anonimo: se niega como antes, sin logIn y sin tienda; con la red de vuelta lee, enlaza y cobra a la cuenta', async () => {
    const w = world(ANON);
    readsDown();
    await coldStartAfterOneRejection('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(w.charges).toEqual(['qdly']);
  });

  it('el SDK dice OTRA cuenta (ana) con beto en sesion: se niega como antes (nada a ana, sin logIn a ciegas); con la red de vuelta se cobra a beto', async () => {
    const w = world('ana');
    readsDown();
    await coldStartAfterOneRejection('beto');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
    expect(w.charges).toEqual([]);
    expect(sdk.logIn).not.toHaveBeenCalled();

    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(w.charges).toEqual(['beto']);
  });

  it.each([
    [
      'rechaza otra vez',
      () => sdk.getAppUserID.mockRejectedValue(new Error('native')),
    ],
    [
      'contesta undefined',
      () => sdk.getAppUserID.mockImplementation(async () => undefined),
    ],
    ['contesta «»', () => sdk.getAppUserID.mockImplementation(async () => '')],
    [
      'lanza en el acto',
      () =>
        sdk.getAppUserID.mockImplementation(() => {
          throw new Error('native');
        }),
    ],
  ])(
    'la segunda pregunta tampoco dice la cuenta (%s): se niega como antes, sin cobrar',
    async (_label, breakIt) => {
      const w = world('qdly');
      readsDown();
      await coldStartAfterOneRejection('qdly');
      breakIt();

      await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
      expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
      expect(w.charges).toEqual([]);
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(sdk.logIn).not.toHaveBeenCalled();
    },
  );

  it('la segunda pregunta no contesta: el monto se niega al vencer su plazo («Timed out»), sin tienda', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    sdk.getAppUserID.mockImplementation(() => new Promise(() => {}));
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });

    const tap = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
    expect(tap.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(tap.value).toEqual({status: 'error', message: 'Timed out'});
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  it('el getAppUserID() de P1 no contesto (vencio su plazo): el monto no vuelve a preguntar y se niega al momento, como antes; cuando el SDK contesta, tarde, el siguiente pregunta y se cobra a la cuenta', async () => {
    const w = world('qdly');
    readsDown();
    let answerLate: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answerLate = res)),
    );
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    __resetForTests();
    __setApiKeyForTests('test-key');
    await linkUser('qdly');
    const init = track(initialize().then(() => 'done'));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
    expect(init.value).toBe('done'); // CONTROL: vencio el plazo de P1

    // Sin la espera de una pregunta que no contesto: al momento.
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1);
    expect(w.charges).toEqual([]);

    answerLate('qdly');
    await settle();
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('la cuenta sale y entra beto mientras se pregunta: aunque el SDK diga qdly, el monto no se cobra (nada a qdly con beto en sesion)', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    await forgetSessionAccount();
    setSessionAccount('beto');
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('un logIn de OTRA cuenta contesta mientras se pregunta y qdly vuelve a la sesion: la respuesta vieja «qdly» no cobra (el SDK ya esta en ana)', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    await linkUser('ana'); // algo ya leido no hay: el SDK dice que no es anonimo
    expect(w.user).toBe('ana'); // CONTROL: el logIn de ana contesto
    setSessionAccount('qdly');
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('el aviso de R9-834 (P1 vio el anonimo y su lectura cayo) no cambia: se pregunta, dice el anonimo, y se niega', async () => {
    const w = world(ANON);
    readsDown();
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2);
    expect(w.charges).toEqual([]);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('con el SDK mudo (R9-835: isAnonymous() no contesta) se niega al momento como antes: sin leer y sin volver a preguntar', async () => {
    const w = world('qdly');
    sdk.isAnonymous.mockImplementation(() => new Promise(() => {}));
    await coldStartAfterOneRejection('qdly');
    const reads = sdk.getCustomerInfo.mock.calls.length;

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.getCustomerInfo.mock.calls.length).toBe(reads);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1);
    expect(w.charges).toEqual([]);
  });

  // Lo que cambia en «Restaurar» (sin tocar su codigo): tocado mientras el
  // reintento de un monto lee, espera a ese reintento (revM, K7). Si la
  // lectura cae y el SDK dice la cuenta en sesion, ahora restaura como esa
  // cuenta; antes daba «error» sin tienda.
  it('K7 — «Restaurar» tocado mientras el reintento de un monto lee: si esa lectura cae y el SDK dice la cuenta, el monto se cobra y «Restaurar» restaura como la cuenta', async () => {
    const w = world('qdly', {qdly: active});
    w.storeHolds = true;
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let fail: () => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise((_res, rej) => (fail = () => rej(offline))),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    const r = track(restore());
    await settle();
    fail();
    await settle();
    await settle();

    // Antes: el monto linkFailed y «Restaurar» {status: 'error'}, sin tienda.
    expect(tap.value).toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(r.value).toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual(['qdly']);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });
});

// Ronda 2 (revM2, S212): un linkUser que entra mientras el reintento lee o
// vuelve a preguntar deja su logIn afuera; la respuesta vieja «qdly» no
// puede llamar a la tienda con ese logIn sin contestar (R9-593).
describe('R9-870 (ronda 2) — un logIn pedido mientras el reintento lee o pregunta', () => {
  /** K3 con la segunda pregunta en la mano: devuelve con que contestarla. */
  async function k3WithHeldQuestion() {
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );
    return (v: string) => answer(v);
  }

  it('A1 — entran beto y despues qdly (logIn sin contestar) mientras se pregunta: la respuesta vieja «qdly» no cobra; contestados los logIn, el monto siguiente cobra a qdly', async () => {
    const w = world('qdly');
    const answer = await k3WithHeldQuestion();

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    void linkUser('qdly');
    await settle();
    expect(w.held.map(h => h.uid)).toEqual(['beto', 'qdly']); // CONTROL
    answer('qdly');
    await settle();

    // Antes (870 ronda 1): success, cobrado a qdly con beto y qdly afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    w.held.slice().forEach(h => h.go());
    await settle();
    w.holdLogIns = false;
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
  });

  it('A5 — entran beto y despues qdly mientras LEE el reintento (la lectura cae despues): no cobra', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let fail: () => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise((_res, rej) => (fail = () => rej(offline))),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1); // CONTROL: todavia lee
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    void linkUser('qdly');
    await settle();
    expect(w.held.map(h => h.uid)).toEqual(['beto', 'qdly']); // CONTROL
    fail();
    await settle();

    // Antes (870 ronda 1): success, cobrado a qdly con beto y qdly afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: si pregunto
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  it('A2 (lo que cuesta) — otro linkUser de qdly mientras se pregunta: tambien se niega, como la base; contestado su logIn, el monto siguiente cobra a qdly', async () => {
    const w = world('qdly');
    const answer = await k3WithHeldQuestion();

    const tap = track(purchaseUnlock(pkg));
    await settle();
    w.holdLogIns = true;
    void linkUser('qdly');
    await settle();
    expect(w.held.map(h => h.uid)).toEqual(['qdly']); // CONTROL
    answer('qdly');
    await settle();

    // Antes (870 ronda 1): success, cobrado a qdly con su logIn afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    w.held.slice().forEach(h => h.go());
    await settle();
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
  });

  it('A1b — igual que A1, pero el logIn de beto contesta antes que la respuesta vieja: no cobra (ya negaba)', async () => {
    const w = world('qdly');
    const answer = await k3WithHeldQuestion();

    const tap = track(purchaseUnlock(pkg));
    await settle();
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    void linkUser('qdly');
    await settle();
    w.held[0].go(); // beto contesta
    await settle();
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    w.held.slice().forEach(h => h.go());
    await settle();
    expect(w.charges).toEqual([]);
  });

  it('A3 — entra beto (logIn sin contestar) mientras se pregunta: no cobra (ya negaba)', async () => {
    const w = world('qdly');
    const answer = await k3WithHeldQuestion();

    const tap = track(purchaseUnlock(pkg));
    await settle();
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    w.held.slice().forEach(h => h.go());
    await settle();
    expect(w.charges).toEqual([]);
  });

  it('A4 — la cuenta cierra sesion mientras se pregunta: no cobra (ya negaba)', async () => {
    const w = world('qdly');
    const answer = await k3WithHeldQuestion();

    const tap = track(purchaseUnlock(pkg));
    await settle();
    await forgetSessionAccount();
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  // revM2, hallazgo 3: sin el plazo propio de la segunda pregunta, el monto
  // igual vence a los 30 s, pero el enlace queda en vuelo para siempre y
  // «Restaurar» lo espera hasta su propio plazo.
  it('B2 — K3e (la segunda pregunta no contesta): «Restaurar» tocado a los 31 s restaura como qdly', async () => {
    const w = world('qdly', {qdly: active});
    w.storeHolds = true;
    readsDown();
    await coldStartAfterOneRejection('qdly');
    sdk.getAppUserID.mockImplementation(() => new Promise(() => {}));
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });

    const tap = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS + 1_000);
    expect(tap.value).toEqual({status: 'error', message: 'Timed out'}); // CONTROL
    const r = track(restore());
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS * 2 + 1_000);

    // Sin el plazo de la segunda pregunta: {status: 'error'}, sin tienda.
    expect(r.value).toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual(['qdly']);
    expect(w.charges).toEqual([]);
  });
});

// Ronda 3 (revM3, S212): la guarda de la ronda 2 comparaba el uid del ultimo
// logIn pedido. Si ese uid YA era qdly al empezar el reintento (su logIn se
// pidio y cayo sin anotarse), beto y despues qdly entraban mientras se
// preguntaba, el uid volvia a qdly y la respuesta vieja «qdly» llamaba a la
// tienda con los dos logIn afuera (R9-593: podia ir a beto). `main` negaba.
describe('R9-870 (ronda 3) — el ultimo logIn pedido ya era de la cuenta al empezar el reintento', () => {
  /** Entran beto y despues qdly, con sus logIn en la mano. */
  async function betoThenQdlyComeIn(w: ReturnType<typeof world>) {
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    void linkUser('qdly');
    await settle();
    expect(w.held.map(h => h.uid)).toEqual(['beto', 'qdly']); // CONTROL
  }

  it('A6 — el logIn de qdly cayo sin anotarse (isAnonymous() rechaza); beto y qdly entran mientras se pregunta: la respuesta vieja «qdly» no cobra; contestados, el monto siguiente cobra a qdly', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    sdk.isAnonymous.mockImplementation(async () => {
      throw new Error('native');
    });
    await linkUser('qdly');
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: cayo
    await expect(getPendingLinkUid()).resolves.toBeNull(); // CONTROL
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    await betoThenQdlyComeIn(w);
    answer('qdly');
    await settle();

    // Antes (ronda 2): success, cobrado a qdly con beto y qdly afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    w.held.slice().forEach(h => h.go());
    await settle();
    w.holdLogIns = false;
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
  });

  it('A6b (por R9-835) — isAnonymous() no contesta a tiempo al linkUser(qdly) y despues dice «no anonimo»; beto y qdly entran mientras se pregunta: no cobra', async () => {
    const w = world('qdly');
    readsDown();
    let say: (v: boolean) => void = () => undefined;
    sdk.isAnonymous.mockImplementation(
      () => new Promise<boolean>(res => (say = res)),
    );
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount(null);
    await initialize();
    const link = track(linkUser('qdly').then(() => 'ok'));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
    expect(link.value).toBe('ok'); // CONTROL: vencio sin logIn
    expect(sdk.logIn).not.toHaveBeenCalled();
    say(false);
    await settle();
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1); // CONTROL: pregunta en vuelo
    await betoThenQdlyComeIn(w);
    answer('qdly');
    await settle();

    // Antes (ronda 2): success, cobrado a qdly con beto y qdly afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    w.held.slice().forEach(h => h.go());
    await settle();
    expect(w.charges).toEqual([]);
  });

  it.each([
    ['undefined', undefined],
    ['«»', ''],
  ])(
    'A6-V1 (P1 contesta %s) — el logIn de V1 cae sin anotarse; beto y qdly entran mientras se pregunta: no cobra',
    async (_tag, empty) => {
      const w = world('qdly');
      sdk.getAppUserID.mockImplementationOnce(async () => empty);
      readsDown();
      let n = 0;
      sdk.isAnonymous.mockImplementation(async () => {
        n += 1;
        if (n === 1) return false;
        throw new Error('native');
      });
      sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
      await coldStart('qdly');
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: V1 pidio y cayo
      await expect(getPendingLinkUid()).resolves.toBeNull(); // CONTROL
      let answer: (v: string) => void = () => undefined;
      sdk.getAppUserID.mockImplementationOnce(
        () => new Promise<string>(res => (answer = res)),
      );

      const tap = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
      await betoThenQdlyComeIn(w);
      answer('qdly');
      await settle();

      // Antes (ronda 2): success, cobrado a qdly con beto y qdly afuera.
      expect(tap.value).toEqual(linkFailed);
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      w.held.slice().forEach(h => h.go());
      await settle();
      expect(w.charges).toEqual([]);
    },
  );

  it('A6c — beto y qdly entran en el MISMO turno en que el SDK contesta «qdly» (sus logIn todavia sin pedir): no cobra', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    sdk.isAnonymous.mockImplementation(async () => {
      throw new Error('native');
    });
    await linkUser('qdly');
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    w.holdLogIns = true;
    void linkUser('beto');
    void linkUser('qdly');
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    w.held.slice().forEach(h => h.go());
    await settle();
    expect(w.charges).toEqual([]);
  });

  it('A6d — mientras se pregunta, el logIn de beto (linkUpgradedUser) se pide y cae, y qdly vuelve con setSessionAccount solo: no cobra (un logIn se pidio)', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    let answer: (v: string) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise<string>(res => (answer = res)),
    );

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: pregunta en vuelo
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    await linkUpgradedUser('beto');
    expect(sdk.logIn.mock.calls).toEqual([['beto']]); // CONTROL: pedido y caido
    setSessionAccount('qdly');
    answer('qdly');
    await settle();

    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  it('A7 — un logIn de beto ya estaba afuera al empezar el reintento (qdly vuelve con setSessionAccount solo): la respuesta «qdly» no cobra', async () => {
    const w = world('qdly');
    readsDown();
    await coldStartAfterOneRejection('qdly');
    w.holdLogIns = true;
    void linkUser('beto');
    await settle();
    expect(w.held.map(h => h.uid)).toEqual(['beto']); // CONTROL
    setSessionAccount('qdly');

    const tap = track(purchaseUnlock(pkg));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(2); // CONTROL: si pregunto

    // Sin la cuenta de logIn afuera: success, cobrado a qdly con beto afuera.
    expect(tap.value).toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    w.held.slice().forEach(h => h.go());
    await settle();
    expect(w.charges).toEqual([]);
  });

  it('A6-V1, CONTROL — sin nadie que entre se sigue cobrando a qdly, como `main`', async () => {
    const w = world('qdly');
    sdk.getAppUserID.mockImplementationOnce(async () => undefined);
    readsDown();
    let n = 0;
    sdk.isAnonymous.mockImplementation(async () => {
      n += 1;
      if (n === 1) return false;
      throw new Error('native');
    });
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
  });
});

// Pedido por el revisor de d2 (S212): ninguna prueba cubria P1 con un
// getAppUserID() que LANZA en el acto (sincronico), solo uno que rechaza.
// Fija la conducta de hoy (la de R9-857 (a)): es un rechazo, P1 no enlaza y
// deja el aviso. Sin contar timers (R9-871 cambia withTimeout).
describe('P1 con un getAppUserID() que LANZA en el acto, siempre', () => {
  const throwing = () =>
    sdk.getAppUserID.mockImplementation(() => {
      throw new Error('native');
    });

  it('el SDK en el anonimo: initialize() termina sin logIn; el monto enlaza antes y se cobra a la cuenta', async () => {
    const w = world(ANON);
    throwing();
    await coldStart('qdly');
    expect(sdk.logIn).not.toHaveBeenCalled(); // P1 no enlazo

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
  });

  it('el SDK en la cuenta y las lecturas caidas: se niega sin cobrar (la segunda pregunta tambien lanza); con la red de vuelta se cobra a la cuenta', async () => {
    const w = world('qdly');
    throwing();
    readsDown();
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
  });

  it('«Restaurar» no espera a P1 ni lo mira: restaura como el anonimo, como antes', async () => {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    throwing();
    await coldStart('qdly');
    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual([ANON]);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });
});

// R9-869 (d4, S211, A4 y A5) — un getAppUserID() que CONTESTA algo que no es
// un id (`undefined`, `''`) tampoco dice en quien esta el SDK: P1 deja el
// aviso de R9-857 (a). Antes salia sin aviso y el monto iba a la tienda por
// quien estuviera el SDK (el anonimo, o la cuenta que salio).
describe.each([
  ['undefined', undefined],
  ['«»', ''],
])('R9-869 — getAppUserID() contesta %s: P1 deja el aviso', (_tag, answer) => {
  const sdkSays = () => sdk.getAppUserID.mockImplementation(async () => answer);

  it('el SDK en el anonimo: el monto enlaza antes y se cobra a la cuenta, no al anonimo', async () => {
    const w = world(ANON);
    sdkSays();
    await coldStart('qdly');
    expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo

    // Antes: w.charges = [ANON], sin logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
  });

  it('el SDK en OTRA cuenta (ana) y beto en sesion: se cobra a beto, no a ana', async () => {
    const w = world('ana');
    sdkSays();
    await coldStart('beto');

    // Antes: w.charges = ['ana'], sin logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
  });

  it('el anonimo ya pago (N): «alreadyOwned», nada cobrado, y B restaura como la cuenta', async () => {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    sdkSays();
    await coldStart('qdly');

    // Antes: {status: 'success'} y w.charges = [ANON] (otra vez).
    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'alreadyOwned',
    });
    expect(w.charges).toEqual([]);
    expect(w.restoredAs).toEqual(['qdly']);
  });

  it('las lecturas caidas: se niega sin cobrar; con la red de vuelta lee, enlaza y se cobra a la cuenta', async () => {
    const w = world(ANON);
    sdkSays();
    readsDown();
    await coldStart('qdly');

    // Antes: w.charges = [ANON].
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(w.charges).toEqual(['qdly']);
  });

  it('la guarda de la sesion: si qdly sale y entra beto (su lectura cae: su aviso) antes de que P1 oiga la respuesta, P1 no pisa ese aviso y el monto de beto no va al anonimo', async () => {
    const w = world(ANON);
    readsDown();
    let answerP1: (v: unknown) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise(res => (answerP1 = res)),
    );
    __resetForTests();
    __setApiKeyForTests('test-key');
    await linkUser('qdly');
    const init = track(initialize().then(() => 'done'));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1); // CONTROL: P1 pregunta
    await forgetSessionAccount();
    setSessionAccount('beto');
    await linkUser('beto');
    answerP1(answer);
    await settle();
    expect(init.value).toBe('done');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  // R9-869 V1 (decidida por Victor, S212): sin el id, isAnonymous() que
  // contesto «no anonimo» basta para no leer: P1 pide el logIn de la cuenta.
  // Antes de V1 esto era «LO QUE CUESTA»: con las lecturas caidas se negaba.
  it('V1 — el SDK ya estaba en la cuenta, lecturas caidas: P1 pide un logIn de mas y el monto se cobra a la cuenta, como antes de R9-869', async () => {
    const w = world('qdly');
    sdkSays();
    readsDown();
    await coldStart('qdly');
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // P1 pidio el logIn

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);

    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(w.charges).toEqual(['qdly', 'qdly']);
  });

  it('nada cambia sin nadie en sesion, tras cerrar sesion, ni en «Restaurar»', async () => {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    sdkSays();
    await coldStart('qdly');
    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual([ANON]);

    await forgetSessionAccount();
    w.customers = {};
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual([ANON]);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });
});

it('R9-869, CONTROL — el SDK dice la cuenta: ni aviso ni logIn de mas, tambien con las lecturas caidas', async () => {
  const w = world('qdly');
  readsDown();
  await coldStart('qdly');

  await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
  expect(w.charges).toEqual(['qdly']);
  expect(sdk.logIn).not.toHaveBeenCalled();
  expect(sdk.getAppUserID).toHaveBeenCalledTimes(1);
});
