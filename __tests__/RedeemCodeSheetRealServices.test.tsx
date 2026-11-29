/**
 * R9-670 — el canje de punta a punta: la hoja REAL, giftCodeService REAL,
 * offeringService REAL y el PremiumContext REAL. Solo se simula el borde: el
 * SDK de RevenueCat (el mock manual), `fetch`, Firebase Auth y el
 * portapapeles. (RedeemCodeSheet.test.tsx simula los dos servicios: sirve
 * para cada rama de la hoja, no para lo que pasa entre ellos.)
 */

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
import {PremiumProvider} from '../src/context/PremiumContext';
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
  // este configurado, y ese logIn no se pide (R9-135).
  setSessionAccount('ana');
  await linkUser('ana');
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
