/**
 * R9-670 — el canje de punta a punta: la hoja REAL, giftCodeService REAL,
 * offeringService REAL y el PremiumContext REAL. Solo se simula el borde: el
 * SDK de RevenueCat (el mock manual), `fetch`, Firebase Auth y el
 * portapapeles. (RedeemCodeSheet.test.tsx simula los dos servicios: sirve
 * para cada rama de la hoja, no para lo que pasa entre ellos.)
 */

import {Text} from 'react-native';
import {render, fireEvent, act} from '@testing-library/react-native';
import Purchases from 'react-native-purchases';
import * as SecureStore from 'expo-secure-store';

const mockColors = {
  background: '#ffffff',
  card: '#f8fafc',
  text: '#0f172a',
  textSecondary: '#475569',
  textTertiary: '#94a3b8',
  primary: '#1d4ed8',
  onPrimary: '#ffffff',
  border: '#cbd5e1',
};
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false}),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
};
jest.mock('../src/context/ToastContext', () => ({
  useToast: () => mockToast,
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn().mockResolvedValue(''),
}));

const mockGetIdToken = jest.fn();
let mockCurrentUser: {uid: string; getIdToken: jest.Mock} | null = null;
jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  getAuth: jest.fn(() => ({
    get currentUser() {
      return mockCurrentUser;
    },
  })),
}));

import RedeemCodeSheet from '../src/components/settings/RedeemCodeSheet';
import {PremiumProvider, usePremium} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {setPendingLinkUid} from '../src/lib/offering/pendingLink';
import {
  REDEEM_TIMEOUT_MS,
  __resetForTests as resetGiftCodeService,
} from '../src/lib/offering/giftCodeService';
import {
  ENTITLEMENT_ID,
  STORE_CALL_TIMEOUT_MS,
  initialize,
  linkUser,
  setSessionAccount,
  getLastKnownEntitlement,
  forgetSessionAccount,
  purchaseUnlock,
  __resetForTests,
  __setApiKeyForTests,
} from '../src/lib/offering/offeringService';

const es = require('../src/i18n/translations').translations.es;
const sdk = Purchases as unknown as {
  logIn: jest.Mock;
  getCustomerInfo: jest.Mock;
  invalidateCustomerInfoCache: jest.Mock;
  purchasePackage: jest.Mock;
  __reset: () => void;
};
const active = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const inactive = {entitlements: {active: {}, all: {}}};
const T = STORE_CALL_TIMEOUT_MS;

async function flush() {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await new Promise(r => setImmediate(r));
    });
  }
}
async function advance(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await flush();
}
const fake = () =>
  jest.useFakeTimers({
    doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
  });

/** El servidor canjea el codigo: 200 `success`. */
function serverRedeems() {
  (global.fetch as jest.Mock).mockResolvedValue({
    status: 200,
    json: jest.fn().mockResolvedValue({status: 'success'}),
  });
}

function mount(onClose = jest.fn()) {
  const view = render(
    <PremiumProvider>
      <RedeemCodeSheet visible onClose={onClose} />
    </PremiumProvider>,
  );
  return {view, onClose};
}
type View = ReturnType<typeof mount>['view'];
async function submit(view: View) {
  fireEvent.changeText(
    view.getByPlaceholderText(es.redeemCode.inputPlaceholder),
    'ABCD2345',
  );
  await flush();
  fireEvent.press(view.getByLabelText(es.redeemCode.submitLabel));
  await flush();
}
const spinning = (view: View) =>
  view.getByLabelText(es.redeemCode.submitLabel).props.accessibilityState
    ?.disabled === true;

beforeEach(async () => {
  __resetForTests();
  resetGiftCodeService();
  sdk.__reset();
  for (const fn of Object.values(mockToast)) fn.mockClear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await setPendingLinkUid(null);
  mockGetIdToken.mockReset().mockResolvedValue('fake-id-token');
  mockCurrentUser = {uid: 'ana', getIdToken: mockGetIdToken};
  global.fetch = jest.fn();
  __setApiKeyForTests('test-key');
  // Arranque en frio: el listener de AuthContext llega antes de que el SDK
  // este configurado, y ese logIn no se pide (R9-135). R9-135 P1 (S202):
  // initialize() enlaza a la cuenta en sesion al terminar; para llegar a
  // «ana sin enlazar», el SDK no dice en quien esta y P1 no enlaza.
  setSessionAccount('ana');
  await linkUser('ana');
  (
    Purchases as unknown as {getAppUserID: jest.Mock}
  ).getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
  await initialize();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe('R9-670 — el canje no queda girando si RevenueCat no contesta', () => {
  it('el servidor canjeo y el logIn del canje NO vuelve: a los 30 s el canje termina y dice lo que sabe, no «Ya tienes todo»; el logIn tardio se aplica', async () => {
    serverRedeems();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: active});
        }),
    );
    const {view, onClose} = mount();
    await flush();
    fake();
    await submit(view);
    expect(sdk.logIn).toHaveBeenCalledWith('ana');
    expect(spinning(view)).toBe(true);

    await advance(T - 1);
    expect(spinning(view)).toBe(true);
    expect(mockToast.info).not.toHaveBeenCalled();
    await advance(1);

    expect(spinning(view)).toBe(false);
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.notConfirmedToast,
    );
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
    // La hoja sigue abierta, con el codigo en el campo.
    expect(onClose).not.toHaveBeenCalled();
    expect(
      view.getByPlaceholderText(es.redeemCode.inputPlaceholder).props.value,
    ).toBe('ABCD-2345');

    // El logIn contesta tarde con lo que el servidor concedio: se aplica.
    await act(async () => release());
    await flush();
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('el plazo del canje no suelta nada de dinero: con su logIn todavia vivo, una compra no cobra a su lado (espera a ese logIn, R9-593)', async () => {
    serverRedeems();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: inactive});
        }),
    );
    const {view} = mount();
    await flush();
    fake();
    await submit(view);
    await advance(T);
    expect(spinning(view)).toBe(false);

    let outcome: unknown;
    void purchaseUnlock({identifier: 'o1'} as never).then(o => (outcome = o));
    await advance(T - 1);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();

    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await act(async () => release());
    await flush();
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({status: 'success'});
  });

  it('el logIn sale bien y la relectura (getCustomerInfo) NO vuelve: a los 30 s el canje termina y dice lo que sabe; la respuesta tardia se aplica', async () => {
    serverRedeems();
    let answer: (info: unknown) => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    const {view, onClose} = mount();
    await flush();
    fake();
    await submit(view);
    expect(sdk.invalidateCustomerInfoCache).toHaveBeenCalledTimes(1);
    expect(spinning(view)).toBe(true);

    await advance(T - 1);
    expect(spinning(view)).toBe(true);
    await advance(1);

    expect(spinning(view)).toBe(false);
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.notConfirmedToast,
    );
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => answer(active));
    await flush();
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('el logIn del canje vence y contesta DURANTE la relectura, que trae la foto del cliente anterior: gana el logIn (R9-666) y el canje dice «Ya tienes todo»', async () => {
    serverRedeems();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: active});
        }),
    );
    let answer: (info: unknown) => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    const {view, onClose} = mount();
    await flush();
    fake();
    await submit(view);
    await advance(T);
    // La relectura ya salio, con el SDK todavia en el cliente anterior.
    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);

    await act(async () => release());
    await flush();
    await act(async () => answer(inactive));
    await flush();

    expect(getLastKnownEntitlement()).toBe(true);
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('el logIn del canje FALLA y la relectura no trae los extras: el canje no dice «Ya tienes todo»', async () => {
    serverRedeems();
    sdk.logIn.mockRejectedValue({code: '10', message: 'network'});
    const {view, onClose} = mount();
    await flush();
    await submit(view);

    expect(getLastKnownEntitlement()).toBe(false);
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.notConfirmedToast,
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('CONTROL — todo contesta: «¡Código canjeado! Ya tienes todo…», los extras a la vista y la hoja se cierra', async () => {
    serverRedeems();
    sdk.getCustomerInfo.mockResolvedValue(active);
    const {view, onClose} = mount();
    await flush();
    await submit(view);

    expect(getLastKnownEntitlement()).toBe(true);
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CONTROL — el token que no vuelve ya tenia plazo (R9-655): a los 20 s «No se pudo canjear…», sin enviar nada', async () => {
    mockGetIdToken.mockImplementation(() => new Promise(() => {}));
    const {view} = mount();
    await flush();
    fake();
    await submit(view);
    expect(spinning(view)).toBe(true);

    await advance(REDEEM_TIMEOUT_MS);

    expect(spinning(view)).toBe(false);
    expect(mockToast.error).toHaveBeenCalledWith(es.redeemCode.errorToast);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// R9-651 — el servidor contesta 409 «ya canjeado» tambien a la cuenta que SI
// canjeo el codigo, una vez entregado. Aqui el 409 es un `fetch` simulado; el
// mismo recorrido contra el handler real esta en
// RedeemCodeSheetEndToEnd.test.tsx.
// ---------------------------------------------------------------------------

/** El servidor contesta 409 `already_redeemed`: no dice QUIEN lo canjeo. */
function serverSaysAlreadyRedeemed() {
  (global.fetch as jest.Mock).mockResolvedValue({
    status: 409,
    json: jest.fn().mockResolvedValue({status: 'already_redeemed'}),
  });
}

/**
 * RevenueCat con CLIENTES (el mock manual contesta una sola foto, sea quien
 * sea): `entitled` son los que tienen el entitlement en RevenueCat, y el SDK
 * contesta por el cliente en el que esta. Arranca en su id anonimo: el logIn
 * del arranque en frio no se pidio (R9-135, el beforeEach).
 */
function customers(entitled: string[]) {
  let on = '$RCAnonymousID:mock';
  const info = () => (entitled.includes(on) ? active : inactive);
  sdk.logIn.mockImplementation(async (uid: string) => {
    on = uid;
    return {customerInfo: info()};
  });
  sdk.getCustomerInfo.mockImplementation(async () => info());
  return {sdkOn: () => on};
}

function PremiumProbe() {
  const {isPremium} = usePremium();
  return <Text testID="premium">{String(isPremium)}</Text>;
}
/** La hoja, y al lado lo que el resto de la app lee de usePremium(). */
function mountWithProbe(onClose = jest.fn()) {
  const view = render(
    <PremiumProvider>
      <PremiumProbe />
      <RedeemCodeSheet visible onClose={onClose} />
    </PremiumProvider>,
  );
  return {view, onClose};
}
const premiumOnScreen = (view: View) =>
  view.getByTestId('premium').props.children;
const codeInField = (view: View) =>
  view.getByPlaceholderText(es.redeemCode.inputPlaceholder).props.value;

describe('R9-651 — «ya canjeado» y la cuenta en sesion ya tiene los extras: la app enlaza, relee y los muestra', () => {
  it('quien canjeo, con el SDK sin enlazar a su cuenta: el 409 enlaza a la cuenta en sesion, los extras quedan a la vista y la hoja se cierra diciendo que estan activos (nada del codigo)', async () => {
    const rc = customers(['ana']);
    serverSaysAlreadyRedeemed();
    const {view, onClose} = mountWithProbe();
    await flush();
    expect(premiumOnScreen(view)).toBe('false');

    await submit(view);

    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(rc.sdkOn()).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.alreadyPremiumToast,
    );
    // Un 409 no dice quien canjeo: ni «¡Código canjeado!» ni «ya fue canjeado».
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(codeInField(view)).toBe('');
  });

  it('el SDK ya estaba en la cuenta y su foto era vieja (el logIn contesta la foto en cache): la RELECTURA trae los extras', async () => {
    serverSaysAlreadyRedeemed();
    sdk.logIn.mockResolvedValue({customerInfo: inactive});
    sdk.getCustomerInfo.mockImplementation(async () =>
      sdk.invalidateCustomerInfoCache.mock.calls.length > 0 ? active : inactive,
    );
    const {view, onClose} = mountWithProbe();
    await flush();

    await submit(view);

    expect(sdk.invalidateCustomerInfoCache).toHaveBeenCalledTimes(1);
    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.alreadyPremiumToast,
    );
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('el codigo de OTRA cuenta (celda 03): el aviso de siempre, sin extras, la hoja abierta con el codigo, y RevenueCat queda en la cuenta en sesion; «Canjear» otra vez repite lo mismo', async () => {
    const rc = customers(['beto']);
    serverSaysAlreadyRedeemed();
    const {view, onClose} = mountWithProbe();
    await flush();

    await submit(view);

    // Solo se enlazo a quien esta en sesion: nunca a quien canjeo el codigo
    // (el 409 ni lo nombra).
    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(rc.sdkOn()).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(false);
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(codeInField(view)).toBe('ABCD-2345');
    expect(spinning(view)).toBe(false);

    fireEvent.press(view.getByLabelText(es.redeemCode.submitLabel));
    await flush();

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['ana']]);
    expect(rc.sdkOn()).toBe('ana');
    expect(mockToast.warning).toHaveBeenCalledTimes(2);
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(premiumOnScreen(view)).toBe('false');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('R9-592 — ENTRO otra cuenta mientras el servidor contestaba el 409: no se enlaza a la que se fue, y la que entro no ve los extras de la otra', async () => {
    const rc = customers(['ana']);
    (global.fetch as jest.Mock).mockImplementationOnce(async () => {
      // Lo que hace el listener de AuthContext cuando entra una cuenta.
      mockCurrentUser = {uid: 'beto', getIdToken: mockGetIdToken};
      setSessionAccount('beto');
      await linkUser('beto');
      return {
        status: 409,
        json: jest.fn().mockResolvedValue({status: 'already_redeemed'}),
      };
    });
    const {view, onClose} = mountWithProbe();
    await flush();

    await submit(view);

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(rc.sdkOn()).toBe('beto');
    expect(getLastKnownEntitlement()).toBe(false);
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('R9-592 — CERRO sesion mientras el servidor contestaba el 409: no se pide ningun logIn', async () => {
    const rc = customers(['ana']);
    (global.fetch as jest.Mock).mockImplementationOnce(async () => {
      mockCurrentUser = null;
      await forgetSessionAccount();
      return {
        status: 409,
        json: jest.fn().mockResolvedValue({status: 'already_redeemed'}),
      };
    });
    const {view} = mountWithProbe();
    await flush();

    await submit(view);

    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(rc.sdkOn()).toBe('$RCAnonymousID:mock');
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
  });

  it('CONTROL — «no encontramos ese codigo» (404) no enlaza ni relee', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      status: 404,
      json: jest.fn().mockResolvedValue({status: 'not_found'}),
    });
    const {view} = mountWithProbe();
    await flush();

    await submit(view);

    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.invalidateCustomerInfoCache).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(es.redeemCode.notFoundToast);
  });
});

describe('R9-651 — el enlace y la relectura del 409 llevan los plazos de R9-670', () => {
  it('el logIn del 409 NO vuelve: a los 30 s la hoja sale con el aviso de siempre (cierto: el codigo SI fue canjeado), abierta; el logIn tardio se aplica y los extras aparecen', async () => {
    serverSaysAlreadyRedeemed();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: active});
        }),
    );
    const {view, onClose} = mountWithProbe();
    await flush();
    fake();
    await submit(view);
    expect(sdk.logIn).toHaveBeenCalledWith('ana');
    expect(spinning(view)).toBe(true);

    await advance(T - 1);
    expect(spinning(view)).toBe(true);
    expect(mockToast.warning).not.toHaveBeenCalled();
    await advance(1);

    expect(spinning(view)).toBe(false);
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(codeInField(view)).toBe('ABCD-2345');
    expect(premiumOnScreen(view)).toBe('false');

    await act(async () => release());
    await flush();
    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
  });

  it('el plazo del 409 no suelta nada de dinero: con su logIn todavia vivo, una compra no cobra a su lado (espera a ese logIn, R9-593)', async () => {
    serverSaysAlreadyRedeemed();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: inactive});
        }),
    );
    const {view} = mountWithProbe();
    await flush();
    fake();
    await submit(view);
    await advance(T);
    expect(spinning(view)).toBe(false);

    let outcome: unknown;
    void purchaseUnlock({identifier: 'o1'} as never).then(o => (outcome = o));
    await advance(T - 1);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();

    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await act(async () => release());
    await flush();
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({status: 'success'});
  });

  it('el logIn sale bien y la relectura (getCustomerInfo) NO vuelve: a los 30 s la hoja sale con el aviso de siempre; la respuesta tardia se aplica', async () => {
    serverSaysAlreadyRedeemed();
    let answer: (info: unknown) => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    const {view, onClose} = mountWithProbe();
    await flush();
    fake();
    await submit(view);
    expect(sdk.invalidateCustomerInfoCache).toHaveBeenCalledTimes(1);
    expect(spinning(view)).toBe(true);

    await advance(T - 1);
    expect(spinning(view)).toBe(true);
    await advance(1);

    expect(spinning(view)).toBe(false);
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => answer(active));
    await flush();
    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
  });

  it('EL PEOR CASO de un 409, medido: el pedido contesta al filo de sus 20 s, el logIn no vuelve (30 s) y la relectura tampoco (30 s): la hoja sale a los 80 s', async () => {
    (global.fetch as jest.Mock).mockImplementation(
      () =>
        new Promise(res =>
          setTimeout(
            () =>
              res({
                status: 409,
                json: async () => ({status: 'already_redeemed'}),
              }),
            REDEEM_TIMEOUT_MS - 1,
          ),
        ),
    );
    sdk.logIn.mockImplementation(() => new Promise(() => {}));
    sdk.getCustomerInfo.mockImplementation(() => new Promise(() => {}));
    const {view, onClose} = mountWithProbe();
    await flush();
    fake();
    await submit(view);

    await advance(REDEEM_TIMEOUT_MS - 1);
    expect(sdk.logIn).toHaveBeenCalledWith('ana');
    await advance(T);
    expect(sdk.invalidateCustomerInfoCache).toHaveBeenCalledTimes(1);
    await advance(T - 1);
    expect(spinning(view)).toBe(true);
    expect(mockToast.warning).not.toHaveBeenCalled();
    await advance(1);

    // (20 000 - 1) + 30 000 + 30 000 ms: un 409 tardaba 20 s como mucho.
    expect(REDEEM_TIMEOUT_MS - 1 + 2 * T).toBe(79_999);
    expect(spinning(view)).toBe(false);
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});

// R9-135 P1 (S202, revisor revD, hallazgo 9): el beforeEach arma el arranque
// raro («P1 no enlazo»). Este caso corre desde el arranque normal: P1 enlaza
// a ana en frio, y el canje se hace con la cuenta ya enlazada.
describe('R9-135 P1 — el canje desde el arranque normal (P1 ya enlazo la cuenta)', () => {
  it('con ana enlazada por P1, el servidor canjea: «¡Código canjeado! Ya tienes todo…», los extras a la vista, la hoja se cierra y RevenueCat sigue en ana', async () => {
    const entitled: string[] = [];
    const rc = customers(entitled);
    (
      Purchases as unknown as {getAppUserID: jest.Mock}
    ).getAppUserID.mockImplementation(async () => rc.sdkOn());
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    sdk.logIn.mockClear();
    await initialize();
    expect(sdk.logIn.mock.calls).toEqual([['ana']]); // P1, en frio
    expect(rc.sdkOn()).toBe('ana');

    serverRedeems();
    const {view, onClose} = mountWithProbe();
    await flush();
    expect(premiumOnScreen(view)).toBe('false');
    entitled.push('ana'); // el servidor le concede el entitlement a ana
    await submit(view);

    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sdk.logIn.mock.calls.every(([uid]) => uid === 'ana')).toBe(true);
    expect(rc.sdkOn()).toBe('ana');
  });
});

// R9-809 (S207; decidido por Victor el 2026-12-03: leer SIEMPRE antes de
// enlazar) — el relink del canje es un linkUser. Con nada leido en el proceso
// (las dos lecturas del arranque cayeron, P1 no enlazo) y el SDK en su
// anonimo, ahora lee antes de enlazar, y si esa lectura cae NO enlaza. Lo que
// recibe la hoja, de punta a punta: el canje no se pierde (el servidor lo
// concedio a la cuenta) y hay camino de vuelta sin comprar.
describe('R9-809 — el canje tras un arranque en que RevenueCat no contesto ninguna lectura', () => {
  const ANON = '$RCAnonymousID:mock';
  /** Arranque en frio con ana y las lecturas caidas: P1 no enlaza. */
  async function coldStartWithReadsDown(rc: {sdkOn: () => string}) {
    (
      Purchases as unknown as {getAppUserID: jest.Mock}
    ).getAppUserID.mockImplementation(async () => rc.sdkOn());
    sdk.getCustomerInfo.mockImplementation(async () => {
      throw {code: '10', message: 'network'};
    });
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    sdk.logIn.mockClear();
    await initialize();
    expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
    expect(rc.sdkOn()).toBe(ANON);
  }
  const readsUp = (rc: {sdkOn: () => string}, entitled: string[]) =>
    sdk.getCustomerInfo.mockImplementation(async () =>
      entitled.includes(rc.sdkOn()) ? active : inactive,
    );

  it('la red volvio: el relink LEE y despues enlaza a ana; «¡Código canjeado! Ya tienes todo…», los extras a la vista y la hoja se cierra', async () => {
    const entitled: string[] = [];
    const rc = customers(entitled);
    await coldStartWithReadsDown(rc);
    readsUp(rc, entitled);
    serverRedeems();
    const {view, onClose} = mountWithProbe();
    await flush();
    entitled.push('ana'); // el servidor le concede el entitlement a ana
    const readsBefore = sdk.getCustomerInfo.mock.calls.length;
    await submit(view);

    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    // Antes: el logIn salia sin ninguna lectura previa.
    expect(
      sdk.getCustomerInfo.mock.invocationCallOrder[readsBefore],
    ).toBeLessThan(sdk.logIn.mock.invocationCallOrder[0]);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('la lectura del relink TAMBIEN cae: no enlaza, la hoja dice lo que sabe («…todavía no pudimos confirmar…») y sigue abierta con el codigo; «Canjear» otra vez con la red de vuelta enlaza por el 409 y los extras quedan a la vista', async () => {
    const entitled: string[] = [];
    const rc = customers(entitled);
    await coldStartWithReadsDown(rc);
    serverRedeems();
    const {view, onClose} = mountWithProbe();
    await flush();
    entitled.push('ana');
    await submit(view);

    // Antes: el logIn salia sin leer y la hoja decia «¡Código canjeado!…».
    // Igual que cuando el logIn mismo falla (R9-670): nada se pierde.
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(rc.sdkOn()).toBe(ANON);
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.notConfirmedToast,
    );
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(codeInField(view)).toBe('ABCD-2345');
    expect(premiumOnScreen(view)).toBe('false');

    // El camino de vuelta, sin comprar: el mismo codigo otra vez.
    readsUp(rc, entitled);
    serverSaysAlreadyRedeemed();
    fireEvent.press(view.getByLabelText(es.redeemCode.submitLabel));
    await flush();

    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(rc.sdkOn()).toBe('ana');
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.info).toHaveBeenLastCalledWith(
      es.redeemCode.alreadyPremiumToast,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('…y sin reintentar: el arranque en frio siguiente, con red, enlaza a ana (P1) y los extras del canje aparecen', async () => {
    const entitled: string[] = [];
    const rc = customers(entitled);
    await coldStartWithReadsDown(rc);
    serverRedeems();
    const {view} = mountWithProbe();
    await flush();
    entitled.push('ana');
    await submit(view);
    expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: sin enlazar
    expect(getLastKnownEntitlement()).toBe(false);

    readsUp(rc, entitled);
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    await initialize();

    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(rc.sdkOn()).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(true);
  });
});
