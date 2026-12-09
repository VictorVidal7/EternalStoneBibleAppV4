/**
 * S214 — R9-888: con el SDK todavía en ana y beto en sesión (beto llegó antes
 * de configurar), un monto o «Restaurar» tocado mientras corre la primera
 * lectura de initialize() iba a la tienda como ana: el enlace de P1 todavía
 * no estaba en vuelo. La hoja muestra los montos con esa lectura afuera
 * (solo mira `configured`).
 *
 * La hoja real (OfferingSheetProvider + PremiumProvider + offeringService
 * real); el SDK simulado solo en su frontera, con la primera getCustomerInfo()
 * retenida hasta que la prueba la suelta.
 */
import {render, fireEvent, act} from '@testing-library/react-native';
import {Pressable, Text} from 'react-native';
import Purchases from 'react-native-purchases';
import * as SecureStore from 'expo-secure-store';
import {PremiumProvider} from '../src/context/PremiumContext';
import {
  OfferingSheetProvider,
  useOfferingSheet,
} from '../src/context/OfferingSheetContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {
  PENDING_LINK_KEY,
  setPendingLinkUid,
} from '../src/lib/offering/pendingLink';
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

jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#fff',
      card: '#fff',
      cardSolid: '#fff',
      text: '#000',
      textSecondary: '#111',
      textTertiary: '#222',
      primary: '#00f',
      onPrimary: '#000',
      border: '#ccc',
    },
    isDark: false,
  }),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
const mockToast = {success: jest.fn(), error: jest.fn(), info: jest.fn()};
jest.mock('../src/context/ToastContext', () => ({
  useToast: () => mockToast,
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));

type Info = {entitlements: {active: Record<string, unknown>; all: object}};
const sdk = Purchases as unknown as {
  logIn: jest.Mock;
  getCustomerInfo: jest.Mock;
  getAppUserID: jest.Mock;
  isAnonymous: jest.Mock;
  purchasePackage: jest.Mock;
  restorePurchases: jest.Mock;
  __setOfferings: (o: unknown) => void;
  __reset: () => void;
};
const active: Info = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const inactive: Info = {entitlements: {active: {}, all: {}}};
const pkgs = [
  {identifier: 'o1', product: {priceString: '$0.99', price: 0.99}},
  {identifier: 'o2', product: {priceString: '$2.99', price: 2.99}},
];
const RESTORE = 'Restaurar mi ofrenda anterior';

/** El SDK en `startAs`; la PRIMERA getCustomerInfo() queda retenida. */
function world(startAs: string, customers: Record<string, Info> = {}) {
  const w = {
    user: startAs,
    // null: getAppUserID() contesta el id en que está el SDK.
    appUserIdAnswer: null as string | undefined | null,
    customers: {...customers},
    storeHolds: false,
    charges: [] as string[],
    restoredAs: [] as string[],
    logIns: [] as string[],
    reads: 0,
    heldRead: null as null | (() => void),
  };
  const info = (id: string) => w.customers[id] ?? inactive;
  sdk.isAnonymous.mockImplementation(async () =>
    w.user.startsWith('$RCAnonymousID'),
  );
  sdk.getAppUserID.mockImplementation(async () =>
    w.appUserIdAnswer === null ? w.user : w.appUserIdAnswer,
  );
  sdk.logIn.mockImplementation(async (uid: string) => {
    w.logIns.push(uid);
    w.user = uid;
    return {customerInfo: info(uid)};
  });
  sdk.getCustomerInfo.mockImplementation(() => {
    w.reads += 1;
    const askedOn = w.user;
    if (w.reads === 1) {
      return new Promise(res => {
        w.heldRead = () => {
          w.heldRead = null;
          res(info(askedOn));
        };
      });
    }
    return Promise.resolve(info(w.user));
  });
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
  sdk.__setOfferings({all: {default: {availablePackages: pkgs}}});
  return w;
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
};
const settleAct = () => act(settle);
function track<R>(p: Promise<R>): {v?: R} {
  const box: {v?: R} = {};
  void p.then(v => (box.v = v));
  return box;
}
function Opener() {
  const {open} = useOfferingSheet();
  return (
    <Pressable accessibilityLabel="abrir" onPress={open}>
      <Text>abrir</Text>
    </Pressable>
  );
}
function renderApp() {
  return render(
    <PremiumProvider>
      <OfferingSheetProvider>
        <Opener />
      </OfferingSheetProvider>
    </PremiumProvider>,
  );
}

beforeEach(async () => {
  __resetForTests();
  sdk.__reset();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await setPendingLinkUid(null);
  mockToast.success.mockClear();
  mockToast.error.mockClear();
  mockToast.info.mockClear();
});

describe('R9-888 — un monto o «Restaurar» durante la primera lectura de initialize()', () => {
  it('la hoja real: el monto tocado con la lectura afuera no cobra a ana; espera el enlace y cobra a beto', async () => {
    const w = world('ana');
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    void initialize();
    const ui = renderApp();
    fireEvent.press(ui.getByLabelText('abrir'));
    // The tiers are on screen while the first read is still out.
    fireEvent.press(await ui.findByLabelText('$0.99'));
    expect(w.heldRead).not.toBeNull();
    await settleAct();
    expect(w.charges).toEqual([]);
    w.heldRead?.();
    await settleAct();
    expect(w.logIns).toEqual(['beto']);
    expect(w.charges).toEqual(['beto']);
    ui.unmount();
  });

  it('la hoja real: «Restaurar» con la lectura afuera no restaura como ana; espera el enlace', async () => {
    const w = world('ana', {ana: active});
    w.storeHolds = true;
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    void initialize();
    const ui = renderApp();
    fireEvent.press(ui.getByLabelText('abrir'));
    fireEvent.press(await ui.findByLabelText(RESTORE));
    expect(w.heldRead).not.toBeNull();
    await settleAct();
    expect(w.restoredAs).toEqual([]);
    w.heldRead?.();
    await settleAct();
    expect(w.restoredAs).toEqual(['beto']);
    ui.unmount();
  });

  it.each([
    ['getAppUserID() = ana', null],
    ['getAppUserID() = undefined (V1)', undefined],
  ] as [string, string | undefined | null][])(
    'servicio, %s: la lectura que no vuelve en el plazo: monto «Timed out» y «Restaurar» error, nada a ana',
    async (_tag, appUserIdAnswer) => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      try {
        const w = world('ana', {ana: active});
        w.storeHolds = true;
        w.appUserIdAnswer = appUserIdAnswer;
        __setApiKeyForTests('test-key');
        await linkUser('beto');
        void initialize();
        await settle();
        const p = track(purchaseUnlock(pkgs[0] as never));
        const r = track(restore());
        await settle();
        jest.advanceTimersByTime(STORE_CALL_TIMEOUT_MS - 1);
        await settle();
        expect(w.charges).toEqual([]);
        expect(w.restoredAs).toEqual([]);
        expect(p.v).toBeUndefined();
        expect(r.v).toBeUndefined();
        jest.advanceTimersByTime(2);
        await settle();
        expect(p.v).toEqual({status: 'error', message: 'Timed out'});
        expect(r.v).toEqual({status: 'error'});
        w.heldRead?.();
        await settle();
        expect(w.charges).toEqual([]);
        expect(w.restoredAs).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('servicio, también retenida la lectura del pendiente: el aviso no se suelta antes de que P1 ponga su enlace en vuelo', async () => {
    // The purchase starts the pending read itself (settleSessionLink); held
    // here, initialize() reaches readPendingLinkOnce with its first read
    // done. A notice released there (before P1's link is in flight) lets
    // the purchase, resumed first, go to the store as ana. beto's logIn is
    // held too, so the store call cannot land after it by luck.
    const getItem = SecureStore.getItemAsync as jest.Mock;
    const original = getItem.getMockImplementation()!;
    let releasePending: null | (() => void) = null;
    getItem.mockImplementation((key: string) =>
      key === PENDING_LINK_KEY
        ? new Promise(res => {
            releasePending = () => {
              releasePending = null;
              res(original(key));
            };
          })
        : original(key),
    );
    try {
      const w = world('ana');
      let releaseLogIn: null | (() => void) = null;
      sdk.logIn.mockImplementation(
        (uid: string) =>
          new Promise(res => {
            w.logIns.push(uid);
            releaseLogIn = () => {
              releaseLogIn = null;
              w.user = uid;
              res({customerInfo: inactive});
            };
          }),
      );
      __setApiKeyForTests('test-key');
      await linkUser('beto');
      void initialize();
      await settle();
      const p = track(purchaseUnlock(pkgs[0] as never));
      await settle();
      expect(w.heldRead).not.toBeNull();
      expect(releasePending).not.toBeNull();
      w.heldRead?.();
      await settle();
      expect(w.charges).toEqual([]);
      (releasePending as null | (() => void))?.();
      await settle();
      expect(w.logIns).toEqual(['beto']);
      expect(w.charges).toEqual([]);
      (releaseLogIn as null | (() => void))?.();
      await settle();
      expect(w.charges).toEqual(['beto']);
      expect(p.v).toEqual({status: 'success'});
    } finally {
      getItem.mockImplementation(original);
    }
  });

  it('control: el SDK ya está en beto (beto en sesión), la lectura afuera: cobra y restaura como beto sin esperarla', async () => {
    const w = world('beto', {beto: active});
    w.storeHolds = true;
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    void initialize();
    await settle();
    const p = track(purchaseUnlock(pkgs[0] as never));
    const r = track(restore());
    await settle();
    expect(w.heldRead).not.toBeNull();
    expect(w.charges).toEqual(['beto']);
    expect(w.restoredAs).toEqual(['beto']);
    expect(p.v).toEqual({status: 'success'});
    expect(r.v).toEqual({status: 'restored'});
    expect(w.logIns).toEqual([]);
    w.heldRead?.();
    await settle();
  });

  it('control: nadie en sesión, la lectura afuera: el monto va a la tienda como siempre', async () => {
    const w = world('ana');
    __setApiKeyForTests('test-key');
    void initialize();
    await settle();
    const p = track(purchaseUnlock(pkgs[0] as never));
    await settle();
    expect(w.heldRead).not.toBeNull();
    expect(w.charges).toEqual(['ana']);
    expect(p.v).toEqual({status: 'success'});
    w.heldRead?.();
    await settle();
  });

  it('control: beto llega durante la lectura (ya configurado): espera su logIn, no la lectura', async () => {
    const w = world('ana');
    __setApiKeyForTests('test-key');
    void initialize();
    await settle();
    void linkUser('beto');
    const p = track(purchaseUnlock(pkgs[0] as never));
    await settle();
    expect(w.heldRead).not.toBeNull();
    expect(w.charges).toEqual(['beto']);
    expect(p.v).toEqual({status: 'success'});
    w.heldRead?.();
    await settle();
  });

  it.each([['compra'], ['restaurar']] as ['compra' | 'restaurar'][])(
    'ronda 3 (S3, %s): la pregunta colgada (gana la decisión) y el logIn de P1 retenido: nada a la tienda hasta que vuelve; luego como beto',
    async kind => {
      // ana has the offering: going on without P1's link would answer
      // alreadyOwned with ana's extras, or restore as ana (revM2's R3).
      const w = world('ana', {ana: active});
      w.storeHolds = true;
      sdk.getAppUserID.mockImplementationOnce(
        () => new Promise(() => undefined),
      );
      let releaseLogIn: null | (() => void) = null;
      sdk.logIn.mockImplementation(
        (uid: string) =>
          new Promise(res => {
            w.logIns.push(uid);
            releaseLogIn = () => {
              releaseLogIn = null;
              w.user = uid;
              res({customerInfo: inactive});
            };
          }),
      );
      __setApiKeyForTests('test-key');
      await linkUser('beto');
      void initialize();
      await settle();
      const p = track<unknown>(
        kind === 'compra' ? purchaseUnlock(pkgs[0] as never) : restore(),
      );
      await settle();
      w.heldRead?.();
      await settle();
      expect(w.logIns).toEqual(['beto']);
      expect(w.charges).toEqual([]);
      expect(w.restoredAs).toEqual([]);
      expect(p.v).toBeUndefined();
      (releaseLogIn as null | (() => void))?.();
      await settle();
      if (kind === 'compra') {
        expect(w.charges).toEqual(['beto']);
        expect(p.v).toEqual({status: 'success'});
      } else {
        expect(w.restoredAs).toEqual(['beto']);
        expect(p.v).toEqual({status: 'restored'});
      }
    },
  );

  it('ronda 2 (H2): la pregunta a getAppUserID() compite con la decisión; colgada solo la primera, tras la lectura cobra a beto, nunca a ana (que espere el enlace de P1 lo fija S3)', async () => {
    const w = world('ana');
    // Only the purchase's question hangs; P1's own question answers.
    sdk.getAppUserID.mockImplementationOnce(() => new Promise(() => undefined));
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    void initialize();
    await settle();
    const p = track(purchaseUnlock(pkgs[0] as never));
    await settle();
    expect(sdk.getAppUserID).toHaveBeenCalledTimes(1); // the purchase's
    expect(w.charges).toEqual([]);
    w.heldRead?.();
    await settle();
    expect(w.logIns).toEqual(['beto']);
    expect(w.charges).toEqual(['beto']);
    expect(p.v).toEqual({status: 'success'});
  });

  it('ronda 2 (H5): addCustomerInfoUpdateListener tira en initialize(): el finally suelta el aviso y la compra sigue como la base (a ana, sin P1); sin el finally quedaría colgada', async () => {
    const w = world('ana');
    (
      Purchases as unknown as {addCustomerInfoUpdateListener: jest.Mock}
    ).addCustomerInfoUpdateListener.mockImplementationOnce(() => {
      throw new Error('listener');
    });
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    await initialize();
    await settle();
    const p = track(purchaseUnlock(pkgs[0] as never));
    await settle();
    // Lo de la base (initialize() cayó antes de P1): no es lo deseable, es
    // lo que había; lo que se fija es que el aviso no quede sin soltar.
    expect(w.charges).toEqual(['ana']);
    expect(p.v).toEqual({status: 'success'});
  });
});

describe('ronda 2 (H1) — la guarda (b) de B2 sigue alcanzable tras R9-888', () => {
  it('B2g: nadie en sesión compra como ana; beto entra con la compra afuera; la compra contesta con extras antes del logIn: ningún restore como beto', async () => {
    const w = world('ana');
    let releaseBuy: () => void = () => undefined;
    sdk.purchasePackage.mockImplementation(() => {
      const askedOn = w.user;
      return new Promise(res => {
        releaseBuy = () => {
          w.charges.push(askedOn);
          w.storeHolds = true;
          w.customers[askedOn] = active;
          res({customerInfo: active});
        };
      });
    });
    let releaseLogIn: () => void = () => undefined;
    sdk.logIn.mockImplementation(
      (uid: string) =>
        new Promise(res => {
          releaseLogIn = () => {
            w.logIns.push(uid);
            w.user = uid;
            res({customerInfo: w.customers[uid] ?? inactive});
          };
        }),
    );
    __setApiKeyForTests('test-key');
    void initialize();
    await settle();
    w.heldRead?.();
    await settle();
    const p = track(purchaseUnlock(pkgs[0] as never));
    await settle();
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
    void linkUser('beto');
    await settle();
    expect(sdk.logIn).toHaveBeenCalledWith('beto');
    releaseBuy();
    await settle();
    expect(p.v).toEqual({status: 'success'});
    expect(w.charges).toEqual(['ana']);
    releaseLogIn();
    await settle();
    expect(w.user).toBe('beto');
    // La guarda (b): el SDK no empezó en un anónimo; restaurar como beto le
    // transferiría lo de ana.
    expect(w.restoredAs).toEqual([]);
  });
});
