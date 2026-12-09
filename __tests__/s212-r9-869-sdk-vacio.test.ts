/**
 * S212 (d7b) — R9-869, variante V1 de revM2 (decidida por Victor en la 212):
 * P1 con un getAppUserID() que CONTESTA algo que no es un id (`undefined`,
 * `''`).
 *
 * Antes salia sin aviso, por la misma rama que «el SDK ya esta en la
 * cuenta», y el monto iba a la tienda por quien estuviera el SDK: el
 * anonimo, o la cuenta que salio. Ahora deja el aviso de R9-857 (a); y si
 * isAnonymous() contesto «no anonimo» de verdad (no un rechazo), P1 pide el
 * logIn de la cuenta en sesion, la regla que P1 ya usa con el SDK en otra
 * cuenta. Nunca se cobra al anonimo ni a otra cuenta; con isAnonymous()
 * mudo se niega hasta que conteste y una lectura pase, o hasta que el SDK,
 * preguntado otra vez, diga la cuenta (R9-870) (E8; con las lecturas caidas
 * y el SDK que sigue sin decir un id, niega despues de que contesta: E8r,
 * para Victor).
 *
 * Las filas son las de revM2 (E1 a E10, E16, C1, C1b, C2, C5;
 * `revM2-filas-var.out.txt` y `revM2-sonda-var.out.txt` de la 212). Servicio
 * real; el SDK simulado solo en su frontera (el arnes de
 * s212-r9-870-reintento-pregunta.test.ts).
 */
import * as SecureStore from 'expo-secure-store';
import Purchases from 'react-native-purchases';
import {
  ENTITLEMENT_ID,
  initialize,
  linkUser,
  purchaseUnlock,
  restore,
  setSessionAccount,
  forgetSessionAccount,
  __resetForTests,
  __setApiKeyForTests,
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
  };
  const info = (id: string) => w.customers[id] ?? inactive;
  sdk.getAppUserID.mockImplementation(async () => w.user);
  sdk.isAnonymous.mockImplementation(async () =>
    w.user.startsWith('$RCAnonymousID'),
  );
  sdk.logIn.mockImplementation(async (uid: string) => {
    w.user = uid;
    return {customerInfo: info(uid)};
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
const readsDown = () =>
  sdk.getCustomerInfo.mockImplementation(async () => {
    throw offline;
  });
const readsUp = (w: ReturnType<typeof world>) =>
  sdk.getCustomerInfo.mockImplementation(
    async () => w.customers[w.user] ?? inactive,
  );
async function coldStart(account: string | null) {
  __resetForTests();
  __setApiKeyForTests('test-key');
  if (account !== null) await linkUser(account);
  else setSessionAccount(null);
  await initialize();
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
const logIns = () => sdk.logIn.mock.calls.map(c => c[0]);

beforeEach(async () => {
  __resetForTests();
  sdk.__reset();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await setPendingLinkUid(null);
});

describe.each([
  ['undefined', undefined],
  ['«»', ''],
])('R9-869 (V1) — getAppUserID() contesta %s en P1', (_tag, answer) => {
  const sdkSays = () => sdk.getAppUserID.mockImplementation(async () => answer);

  it('E1 — el SDK en el anonimo, lecturas bien: se cobra a la cuenta, no al anonimo', async () => {
    const w = world(ANON);
    sdkSays();
    await coldStart('qdly');

    // Antes: w.charges = [ANON], sin logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E2 — el SDK en el anonimo, lecturas caidas: se niega sin cobrar; con la red, se cobra a la cuenta', async () => {
    const w = world(ANON);
    sdkSays();
    readsDown();
    await coldStart('qdly');

    // Antes: w.charges = [ANON].
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    readsUp(w);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E3 — el SDK en ana, beto en sesion, lecturas bien: P1 enlaza a beto y se cobra a beto, no a ana', async () => {
    const w = world('ana');
    sdkSays();
    await coldStart('beto');
    expect(logIns()).toEqual(['beto']); // P1 pidio el logIn

    // Antes: w.charges = ['ana'], sin logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
  });

  it('E4 — el SDK en ana, beto en sesion, lecturas caidas: P1 enlaza a beto y se cobra a beto (sin V1: se negaba)', async () => {
    const w = world('ana');
    sdkSays();
    readsDown();
    await coldStart('beto');

    // Antes: w.charges = ['ana'].
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
    expect(logIns()).toEqual(['beto']);
  });

  it('E5 — el SDK YA en la cuenta, lecturas bien: un logIn de mas y se cobra a la cuenta', async () => {
    const w = world('qdly');
    sdkSays();
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E6 — el SDK YA en la cuenta, lecturas caidas: se cobra a la cuenta, como antes (sin V1: se negaba)', async () => {
    const w = world('qdly');
    sdkSays();
    readsDown();
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E7 — el SDK YA en la cuenta, el logIn de mas cae una vez: el monto lo reintenta y se cobra a la cuenta (sin V1: se negaba)', async () => {
    const w = world('qdly');
    sdkSays();
    sdk.logIn.mockRejectedValueOnce(offline);
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly', 'qdly']);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('E8 — el SDK YA en la cuenta, isAnonymous() mudo: se niega sin cobrar; cuando contesta, se cobra a la cuenta', async () => {
    const w = world('qdly');
    sdkSays();
    let say: (v: boolean) => void = () => undefined;
    sdk.isAnonymous.mockImplementation(
      () => new Promise<boolean>(res => (say = res)),
    );
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    say(false);
    await settle();
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['qdly']);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E9 — el anonimo ya pago (N): «alreadyOwned», nada cobrado, y B restaura como la cuenta', async () => {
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

  it('E10 — el SDK en el anonimo y la cuenta ya tiene los extras: «alreadyOwned», nada cobrado', async () => {
    const w = world(ANON, {qdly: active});
    sdkSays();
    await coldStart('qdly');

    // Antes: w.charges = [ANON].
    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'alreadyOwned',
    });
    expect(w.charges).toEqual([]);
    expect(logIns()).toEqual(['qdly']);
  });

  it('E16 — vacio solo en P1, el SDK en el anonimo, lecturas caidas: se niega sin cobrar (nada al anonimo)', async () => {
    const w = world(ANON);
    sdk.getAppUserID.mockImplementationOnce(async () => answer);
    readsDown();
    await coldStart('qdly');

    // Antes: w.charges = [ANON].
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('C1 (lo que cuesta) — el SDK YA en la cuenta, el logIn de mas cae DOS veces: «Restaurar» da error y queda anotado; el monto siguiente enlaza: «alreadyOwned»', async () => {
    const w = world('qdly', {qdly: active});
    w.storeHolds = true;
    sdkSays();
    sdk.logIn.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    await coldStart('qdly');

    // Antes: «Restaurar» restaura como qdly, sin logIn.
    await expect(restore()).resolves.toEqual({status: 'error'});
    expect(w.restoredAs).toEqual([]);
    await expect(getPendingLinkUid()).resolves.toBe('qdly');
    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'alreadyOwned',
    });
    expect(w.charges).toEqual([]);
    expect(logIns()).toEqual(['qdly', 'qdly', 'qdly']);
  });

  it('C1b (lo que cuesta) — igual, primero un monto: se niega sin cobrar; «Restaurar» despues enlaza y restaura como la cuenta', async () => {
    const w = world('qdly', {qdly: active});
    w.storeHolds = true;
    sdkSays();
    sdk.logIn.mockRejectedValueOnce(offline).mockRejectedValueOnce(offline);
    await coldStart('qdly');

    // Antes: el monto cobraba a qdly, sin logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(w.charges).toEqual([]);
    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual(['qdly']);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('C5 — el SDK en el anonimo, lecturas caidas, isAnonymous() RECHAZA: un rechazo no es «no anonimo»: se niega, sin logIn a ciegas y sin cobrar', async () => {
    const w = world(ANON);
    sdkSays();
    readsDown();
    sdk.isAnonymous.mockRejectedValue(new Error('native'));
    await coldStart('qdly');

    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  it('la guarda de la sesion: si qdly sale y entra beto antes de que P1 oiga la respuesta vacia, P1 no pide el logIn de qdly y el monto de beto se cobra a beto', async () => {
    const w = world('ana');
    let answerP1: (v: unknown) => void = () => undefined;
    sdk.getAppUserID.mockImplementationOnce(
      () => new Promise(res => (answerP1 = res)),
    );
    __resetForTests();
    __setApiKeyForTests('test-key');
    await linkUser('qdly');
    let initDone = false;
    void initialize().then(() => (initDone = true));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1); // CONTROL: P1 pregunta
    await forgetSessionAccount();
    await linkUser('beto');
    expect(logIns()).toEqual(['beto']); // CONTROL: beto enlazo
    answerP1(answer);
    await settle();
    expect(initDone).toBe(true);

    // Sin la guarda: logIn de qdly despues del de beto, y el monto de beto
    // se cobraba a qdly.
    expect(logIns()).toEqual(['beto']);
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
  });

  it('C2 — el SDK en ana, beto en sesion: «Restaurar» primero restaura como beto, no como ana', async () => {
    const w = world('ana', {ana: active});
    w.storeHolds = true;
    sdkSays();
    await coldStart('beto');

    // Antes: restaura como ana, sin logIn.
    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual(['beto']);
    expect(logIns()).toEqual(['beto']);
  });

  // revM3 (S212): el aviso tiene que quedar TAMBIEN cuando V1 pide el logIn.
  // Si ese logIn cae y notePendingLink no lo anota (isAnonymous() rechaza la
  // segunda vez), sin el aviso el monto iba a la tienda con el SDK en ana y
  // beto en sesion: cobrado a ana (mutacion MB, que dejaba todo verde).
  /** isAnonymous() dice «no anonimo» en initialize() y rechaza despues. */
  function notAnonymousThenRejects() {
    let n = 0;
    sdk.isAnonymous.mockImplementation(async () => {
      n += 1;
      if (n === 1) return false;
      throw new Error('native');
    });
  }

  it('Vb — el SDK en ana, beto en sesion, lecturas caidas; el logIn de V1 cae sin anotarse: se niega, nada a ana', async () => {
    const w = world('ana', {ana: active});
    w.storeHolds = true;
    sdkSays();
    readsDown();
    notAnonymousThenRejects();
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    await coldStart('beto');
    expect(logIns()).toEqual(['beto']); // CONTROL: V1 pidio y cayo
    expect(sdk.isAnonymous).toHaveBeenCalledTimes(2); // CONTROL: no anoto
    await expect(getPendingLinkUid()).resolves.toBeNull();

    // Sin el aviso (MB): success, cobrado a ana con beto en sesion.
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });

  it('Vc — igual con las lecturas bien: el monto lee, enlaza a beto y se cobra a beto, no a ana', async () => {
    const w = world('ana');
    sdkSays();
    notAnonymousThenRejects();
    sdk.logIn.mockImplementationOnce(() => Promise.reject(offline));
    await coldStart('beto');
    expect(logIns()).toEqual(['beto']); // CONTROL: V1 pidio y cayo
    expect(sdk.isAnonymous).toHaveBeenCalledTimes(2); // CONTROL: no anoto

    // Sin el aviso (MB): cobrado a ana, sin otro logIn.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
    expect(logIns()).toEqual(['beto', 'beto']);
  });

  // revM3 (S212): V1 solo con un «no anonimo» DICHO (`false`). Un SDK que
  // contesta `undefined` no dijo nada: con el anonimo que ya pago y las
  // lecturas caidas, `v !== true` (mutacion MA) pedia el logIn a ciegas y
  // cobraba otra vez a la cuenta.
  it('Vf — el SDK en el anonimo que ya pago, isAnonymous() contesta undefined, lecturas caidas: se niega, sin logIn a ciegas ni cobro', async () => {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    sdkSays();
    readsDown();
    sdk.isAnonymous.mockImplementation(async () => undefined);
    await coldStart('qdly');
    expect(sdk.isAnonymous).toHaveBeenCalled(); // CONTROL: se pregunto

    // Con `v !== true`: logIn de qdly y cobrado a qdly otra vez.
    await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });
});
