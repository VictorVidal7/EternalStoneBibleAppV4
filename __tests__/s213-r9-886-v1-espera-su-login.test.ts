/**
 * S213 (d8) — R9-886: el logIn que pide V1 (R9-869, decidida por Victor en
 * la 212) es el enlace en vuelo de P1, y «Restaurar» o un monto pedidos
 * mientras ese logIn sigue afuera lo esperan (R9-593).
 *
 * Sin prueba hasta ahora: la mutacion N9 de revM4 (V1 pide el logIn sin
 * esperarlo) dejaba verdes las 453 pruebas, y con ella «Restaurar» con el
 * logIn de V1 afuera restauraba como ana con beto en sesion (la fila Va-held
 * de revM3). Aqui el logIn queda en la mano hasta que la prueba lo suelta.
 *
 * Ronda 2 (revM de la 213): la espera se mira con temporizadores falsos hasta
 * STORE_CALL_TIMEOUT_MS - 1, no solo unas vueltas de setImmediate: una espera
 * que se suelta por un temporizador (MB, ME de revM) quedaba verde a veces.
 * Y pasado el plazo, con el logIn todavia afuera: «Restaurar» da error y el
 * monto «Timed out», nada a ana (R1/R2 de R9-887, aceptado por Victor).
 *
 * Servicio real; el SDK simulado solo en su frontera (el arnes de
 * s212-r9-869-sdk-vacio.test.ts, con el logIn retenido de la sonda de revM3).
 */
import * as SecureStore from 'expo-secure-store';
import Purchases from 'react-native-purchases';
import {
  ENTITLEMENT_ID,
  initialize,
  linkUser,
  purchaseUnlock,
  restore,
  __resetForTests,
  __setApiKeyForTests,
  STORE_CALL_TIMEOUT_MS,
} from '../src/lib/offering/offeringService';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {setPendingLinkUid} from '../src/lib/offering/pendingLink';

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
const pkg = {identifier: 'o2'} as never;

/** El SDK arranca en `startAs`; cada logIn queda retenido hasta `go()`. */
function world(startAs: string, customers: Record<string, Info> = {}) {
  const w = {
    user: startAs,
    customers: {...customers},
    storeHolds: false,
    charges: [] as string[],
    restoredAs: [] as string[],
    held: [] as {uid: string; go: () => void}[],
  };
  const info = (id: string) => w.customers[id] ?? inactive;
  sdk.isAnonymous.mockImplementation(async () =>
    w.user.startsWith('$RCAnonymousID'),
  );
  sdk.logIn.mockImplementation(
    (uid: string) =>
      new Promise(res => {
        const h = {
          uid,
          go: () => {
            w.held.splice(w.held.indexOf(h), 1);
            w.user = uid;
            res({customerInfo: info(uid)});
          },
        };
        w.held.push(h);
      }),
  );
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
const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r));
};
function track<R>(p: Promise<R>): {v?: R} {
  const box: {v?: R} = {};
  void p.then(v => (box.v = v));
  return box;
}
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
])(
  'R9-886 — getAppUserID() contesta %s y V1 pide el logIn de beto',
  (_tag, answer) => {
    // Los plazos (withTimeout) en falso; setImmediate real, para settle().
    beforeEach(() => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    });
    afterEach(() => {
      jest.useRealTimers();
    });
    /** Avanza el reloj falso `ms` y deja correr lo que eso suelte. */
    async function elapse(ms: number) {
      jest.advanceTimersByTime(ms);
      await settle();
    }

    /** SDK en ana (que ya pago), beto en sesion; P1 pide el logIn de beto (V1) y queda afuera. */
    async function startWithV1LogInOut() {
      const w = world('ana', {ana: active});
      w.storeHolds = true;
      sdk.getAppUserID.mockImplementation(async () => answer);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('beto');
      void initialize();
      await settle();
      expect(logIns()).toEqual(['beto']); // V1 pidio el logIn de beto
      expect(w.held.map(h => h.uid)).toEqual(['beto']); // y sigue afuera
      return w;
    }

    it('«Restaurar» con el logIn de V1 afuera lo espera: no restaura como ana, y al volver restaura como beto', async () => {
      const w = await startWithV1LogInOut();

      const r = track(restore());
      await settle();
      // Con N9: restoredAs = ['ana'] y «restored» ya, con beto en sesion.
      expect(w.restoredAs).toEqual([]);
      expect(r.v).toBeUndefined();
      // Hasta el borde del plazo, sigue esperando (MB, ME: soltaban antes).
      await elapse(STORE_CALL_TIMEOUT_MS - 1);
      expect(w.restoredAs).toEqual([]);
      expect(r.v).toBeUndefined();

      w.held.slice().forEach(h => h.go());
      await settle();
      expect(r.v).toEqual({status: 'restored'});
      expect(w.restoredAs).toEqual(['beto']);
      expect(logIns()).toEqual(['beto']);
    });

    // El monto tiene ademas la red del aviso de R9-869 (retryUnreadLink): con
    // N9 tampoco cobra a ana, pero pide un segundo logIn de beto. Esperando el
    // de V1, uno solo.
    it('un monto con el logIn de V1 afuera lo espera: nada a ana, al volver se cobra a beto, sin un segundo logIn', async () => {
      const w = await startWithV1LogInOut();

      const p = track(purchaseUnlock(pkg));
      await settle();
      expect(p.v).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      await elapse(STORE_CALL_TIMEOUT_MS - 1);
      expect(p.v).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      w.held.slice().forEach(h => h.go());
      await settle();
      expect(p.v).toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
      expect(logIns()).toEqual(['beto']);
    });

    // R1/R2 de R9-887 (aceptado): un logIn de V1 que no vuelve en el plazo
    // deja «Restaurar» en error y el monto en «Timed out»; nunca a ana.
    it('pasado el plazo con el logIn de V1 afuera: «Restaurar» da error, nada como ana', async () => {
      const w = await startWithV1LogInOut();

      const r = track(restore());
      await settle();
      await elapse(STORE_CALL_TIMEOUT_MS - 1);
      expect(w.restoredAs).toEqual([]);
      expect(r.v).toBeUndefined();
      await elapse(2);
      expect(r.v).toEqual({status: 'error'});
      expect(w.restoredAs).toEqual([]);

      w.held.slice().forEach(h => h.go()); // vuelve tarde
      await settle();
      expect(w.restoredAs).toEqual([]);
    });

    it('pasado el plazo con el logIn de V1 afuera: el monto da «Timed out», nada cobrado', async () => {
      const w = await startWithV1LogInOut();

      const p = track(purchaseUnlock(pkg));
      await settle();
      await elapse(STORE_CALL_TIMEOUT_MS - 1);
      expect(p.v).toBeUndefined();
      await elapse(2);
      expect(p.v).toEqual({status: 'error', message: 'Timed out'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      w.held.slice().forEach(h => h.go()); // vuelve tarde
      await settle();
      expect(w.charges).toEqual([]);
    });
  },
);
