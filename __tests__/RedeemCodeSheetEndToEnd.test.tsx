/**
 * R9-651 — el canje de punta a punta, con el SERVIDOR real: la hoja REAL,
 * giftCodeService REAL, offeringService REAL, el PremiumContext REAL y el
 * handler REAL del endpoint (vercel/gift-code-redeem/api/redeem.ts). El
 * `fetch` de la app a REDEEM_GIFT_CODE_URL se le entrega al handler como lo
 * hace Vercel, y el `fetch` del handler a RevenueCat se contesta aqui.
 *
 * Lo simulado es el borde: firebase-admin (como en
 * giftCodeRedeemEndpoint.test.ts: los mocks van en la ruta que resuelve el
 * propio redeem.ts, asi la suite carga tambien donde existe
 * vercel/gift-code-redeem/node_modules), Firebase Auth, el portapapeles y
 * RevenueCat. RevenueCat lleva aqui un modelo con CLIENTES: `mockRcEntitled`
 * es quien tiene el entitlement en su servidor (lo escribe el grant del
 * handler; `delete` es Victor revocando a mano), y el SDK contesta por el
 * cliente en el que esta (`sdkOn`), que solo cambia con un logIn que
 * contesto.
 *
 * Por que existe: desde R9-651 un codigo ENTREGADO contesta 409 «ya
 * canjeado» tambien a la cuenta que lo canjeo. Esa cuenta tiene el
 * entitlement en RevenueCat; la app tiene que enlazar, releer y mostrarlo.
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

let mockCurrentUser: {uid: string; getIdToken: () => Promise<string>} | null =
  null;
jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  getAuth: jest.fn(() => ({
    get currentUser() {
      return mockCurrentUser;
    },
  })),
}));

// --- El servidor: firebase-admin simulado, como en
// giftCodeRedeemClientContract.test.ts. ---

type CodeDoc = {
  redeemed: boolean;
  redeemedByUid: string | null;
  redeemedAt: unknown;
  granted?: boolean;
  grantedAt?: unknown;
};
const mockDocs = new Map<string, CodeDoc>();
const mockVerifyIdToken = jest.fn();
let mockTransactions = 0;

function mockRef(id: string) {
  const snap = () => {
    const data = mockDocs.get(id);
    return {exists: data !== undefined, data: () => (data ? {...data} : data)};
  };
  return {id, get: async () => snap(), snap};
}
const mockDb = {
  collection: () => ({doc: (id: string) => mockRef(id)}),
  runTransaction: async <T,>(
    fn: (tx: {
      get: (ref: ReturnType<typeof mockRef>) => Promise<unknown>;
      update: (ref: ReturnType<typeof mockRef>, data: object) => void;
    }) => Promise<T>,
  ): Promise<T> => {
    mockTransactions++;
    const writes: Array<() => void> = [];
    const result = await fn({
      get: async ref => ref.snap(),
      update: (ref, data) =>
        writes.push(() =>
          mockDocs.set(ref.id, {...(mockDocs.get(ref.id) as CodeDoc), ...data}),
        ),
    });
    writes.forEach(w => w());
    return result;
  },
};

const ENDPOINT_DIR = require('path').join(
  __dirname,
  '../vercel/gift-code-redeem/api',
);
function mockForEndpoint(name: string, factory: () => unknown) {
  let target = name;
  let virtual = false;
  try {
    target = require.resolve(name, {paths: [ENDPOINT_DIR]});
  } catch {
    virtual = true;
  }
  jest.doMock(target, factory, {virtual});
}
mockForEndpoint('firebase-admin/app', () => ({
  cert: (x: unknown) => x,
  getApps: () => [],
  initializeApp: jest.fn(),
}));
mockForEndpoint('firebase-admin/auth', () => ({
  getAuth: () => ({verifyIdToken: mockVerifyIdToken}),
}));
mockForEndpoint('firebase-admin/firestore', () => ({
  getFirestore: () => mockDb,
  FieldValue: {serverTimestamp: () => 'SERVER_TS'},
}));

process.env.FIREBASE_SERVICE_ACCOUNT = '{}';
process.env.REVENUECAT_SECRET_KEY = 'sk_test';

const handler = require('../vercel/gift-code-redeem/api/redeem').default as (
  req: unknown,
  res: unknown,
) => Promise<void>;

import RedeemCodeSheet from '../src/components/settings/RedeemCodeSheet';
import {PremiumProvider, usePremium} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {setPendingLinkUid} from '../src/lib/offering/pendingLink';
import {
  REDEEM_GIFT_CODE_URL,
  __resetForTests as resetGiftCodeService,
} from '../src/lib/offering/giftCodeService';
import {
  ENTITLEMENT_ID,
  initialize,
  linkUser,
  setSessionAccount,
  getLastKnownEntitlement,
  __resetForTests,
  __setApiKeyForTests,
} from '../src/lib/offering/offeringService';

const es = require('../src/i18n/translations').translations.es;
const sdk = Purchases as unknown as {
  logIn: jest.Mock;
  getCustomerInfo: jest.Mock;
  invalidateCustomerInfoCache: jest.Mock;
  __reset: () => void;
};
const active = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const inactive = {entitlements: {active: {}, all: {}}};

/** El codigo que teclea `submit()`: 'ABCD2345' queda 'ABCD-2345'. */
const CODE = 'ABCD-2345';
const ANONYMOUS = '$RCAnonymousID:mock';

// --- RevenueCat, con clientes. ---
/** Quien tiene el entitlement en el servidor de RevenueCat. */
const mockRcEntitled = new Set<string>();
/** Cada grant que el handler le pidio a RevenueCat, en orden. */
let grants: string[] = [];
/** El cliente en el que esta el SDK de este aparato. */
let sdkOn = ANONYMOUS;
/** Cada `<http> <status>` que el endpoint puso en el cable, en orden. */
let wire: string[] = [];
/** El handler corre entero y su respuesta NO llega a la app. */
let loseNextAnswer = false;

const sdkInfo = () => (mockRcEntitled.has(sdkOn) ? active : inactive);

async function runHandler(code: string, authorization: string) {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(c: number) {
      this.statusCode = c;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  await handler({method: 'POST', body: {code}, headers: {authorization}}, res);
  wire.push(`${res.statusCode} ${(res.body as {status: string}).status}`);
  return res;
}

/** Otra cuenta canjea el codigo desde su propio aparato (directo al handler). */
async function redeemedElsewhereBy(uid: string) {
  const res = await runHandler(CODE, `Bearer token-${uid}`);
  expect(res.statusCode).toBe(200);
  wire = [];
}

async function flush() {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await new Promise(r => setImmediate(r));
    });
  }
}

function PremiumProbe() {
  const {isPremium} = usePremium();
  return <Text testID="premium">{String(isPremium)}</Text>;
}
function mount(onClose = jest.fn()) {
  const view = render(
    <PremiumProvider>
      <PremiumProbe />
      <RedeemCodeSheet visible onClose={onClose} />
    </PremiumProvider>,
  );
  return {view, onClose};
}
type View = ReturnType<typeof mount>['view'];
const premiumOnScreen = (view: View) =>
  view.getByTestId('premium').props.children;
const codeInField = (view: View) =>
  view.getByPlaceholderText(es.redeemCode.inputPlaceholder).props.value;
async function typeCode(view: View) {
  fireEvent.changeText(
    view.getByPlaceholderText(es.redeemCode.inputPlaceholder),
    'ABCD2345',
  );
  await flush();
}
async function tapRedeem(view: View) {
  fireEvent.press(view.getByLabelText(es.redeemCode.submitLabel));
  await flush();
}

beforeEach(async () => {
  __resetForTests();
  resetGiftCodeService();
  sdk.__reset();
  for (const fn of Object.values(mockToast)) fn.mockClear();
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  await setPendingLinkUid(null);

  mockDocs.clear();
  mockDocs.set(CODE, {
    redeemed: false,
    redeemedByUid: null,
    redeemedAt: null,
    granted: false,
    grantedAt: null,
  });
  mockTransactions = 0;
  mockRcEntitled.clear();
  grants = [];
  wire = [];
  sdkOn = ANONYMOUS;
  loseNextAnswer = false;
  mockVerifyIdToken.mockReset().mockImplementation(async (token: string) => ({
    uid: token.replace('token-', ''),
    firebase: {sign_in_provider: 'google.com'},
  }));
  sdk.logIn.mockImplementation(async (uid: string) => {
    sdkOn = uid;
    return {customerInfo: sdkInfo()};
  });
  sdk.getCustomerInfo.mockImplementation(async () => sdkInfo());

  global.fetch = jest.fn(
    async (
      url: unknown,
      init: {method: string; headers: Record<string, string>; body: string},
    ) => {
      if (String(url) === REDEEM_GIFT_CODE_URL) {
        const res = await runHandler(
          (JSON.parse(init.body) as {code: string}).code,
          init.headers.Authorization,
        );
        if (loseNextAnswer) {
          loseNextAnswer = false;
          throw new TypeError('Network request failed');
        }
        return {status: res.statusCode, json: async () => res.body};
      }
      const rc = /api\.revenuecat\.com\/v1\/subscribers\/([^/]+)\//.exec(
        String(url),
      );
      if (!rc) throw new Error(`unexpected fetch: ${String(url)}`);
      grants.push(rc[1]);
      mockRcEntitled.add(rc[1]);
      return {ok: true, status: 200, text: async () => ''};
    },
  ) as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});

  mockCurrentUser = {uid: 'ana', getIdToken: async () => 'token-ana'};
  __setApiKeyForTests('test-key');
  // Arranque en frio: el listener de AuthContext llega antes de que el SDK
  // este configurado, y ese logIn no se pide (R9-135): el SDK queda en su id
  // anonimo, y la cuenta en sesion es `ana`. R9-135 P1 (S202): initialize()
  // enlaza a la cuenta en sesion al terminar; para llegar a «ana sin
  // enlazar», el SDK no dice en quien esta y P1 no enlaza.
  setSessionAccount('ana');
  await linkUser('ana');
  (
    Purchases as unknown as {getAppUserID: jest.Mock}
  ).getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
  await initialize();
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('R9-651 — quien canjeo y reintenta recibe 409 del handler real, y termina viendo los extras', () => {
  it('la respuesta del primer canje se PERDIO (el servidor canjeo y entrego): «Canjear» otra vez recibe 409, sin segundo grant, y la app enlaza, relee y muestra los extras', async () => {
    const {view, onClose} = mount();
    await flush();
    await typeCode(view);

    loseNextAnswer = true;
    await tapRedeem(view);

    // El servidor hizo todo; la app no se entero de nada.
    expect(wire).toEqual(['200 success']);
    expect(grants).toEqual(['ana']);
    expect(mockDocs.get(CODE)).toMatchObject({
      redeemedByUid: 'ana',
      granted: true,
    });
    expect(mockToast.error).toHaveBeenCalledWith(es.redeemCode.errorToast);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(premiumOnScreen(view)).toBe('false');
    expect(onClose).not.toHaveBeenCalled();
    expect(codeInField(view)).toBe(CODE);

    await tapRedeem(view);

    expect(wire).toEqual(['200 success', '409 already_redeemed']);
    expect(grants).toEqual(['ana']);
    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(sdkOn).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(true);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.alreadyPremiumToast,
    );
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(codeInField(view)).toBe('');
  });

  it('el SDK quedo SIN ENLAZAR (el logIn del primer canje fallo): el reintento recibe 409, esta vez el logIn contesta, y los extras quedan a la vista', async () => {
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    const {view, onClose} = mount();
    await flush();
    await typeCode(view);

    await tapRedeem(view);

    expect(wire).toEqual(['200 success']);
    expect(sdkOn).toBe(ANONYMOUS);
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.notConfirmedToast,
    );
    expect(premiumOnScreen(view)).toBe('false');
    expect(onClose).not.toHaveBeenCalled();
    mockToast.info.mockClear();

    await tapRedeem(view);

    expect(wire).toEqual(['200 success', '409 already_redeemed']);
    expect(grants).toEqual(['ana']);
    expect(sdkOn).toBe('ana');
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.info).toHaveBeenCalledWith(
      es.redeemCode.alreadyPremiumToast,
    );
    expect(mockToast.warning).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CONTROL — celda 01, un codigo bueno: 200, un grant, «¡Código canjeado!…» y la hoja se cierra', async () => {
    const {view, onClose} = mount();
    await flush();
    await typeCode(view);

    await tapRedeem(view);

    expect(wire).toEqual(['200 success']);
    expect(grants).toEqual(['ana']);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('R9-651 — un 409 no da nada a quien no lo tiene, ni mueve RevenueCat a nadie mas', () => {
  it('el codigo de OTRA cuenta (celda 03): 409, el aviso de siempre, sin extras y sin grant; RevenueCat queda en la cuenta en sesion. «Canjear» otra vez: otro POST, otro 409, nada mas', async () => {
    await redeemedElsewhereBy('beto');
    const txBefore = mockTransactions;
    const {view, onClose} = mount();
    await flush();
    await typeCode(view);

    await tapRedeem(view);

    expect(wire).toEqual(['409 already_redeemed']);
    expect(grants).toEqual(['beto']);
    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    expect(sdkOn).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(false);
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledWith(
      es.redeemCode.alreadyRedeemedToast,
    );
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(codeInField(view)).toBe(CODE);
    // Lo que le costo al servidor: una transaccion de lectura, ningun grant.
    expect(mockTransactions - txBefore).toBe(1);

    await tapRedeem(view);

    expect(wire).toEqual(['409 already_redeemed', '409 already_redeemed']);
    expect(grants).toEqual(['beto']);
    expect(mockTransactions - txBefore).toBe(2);
    expect(mockDocs.get(CODE)).toMatchObject({
      redeemedByUid: 'beto',
      granted: true,
    });
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['ana']]);
    expect(sdkOn).toBe('ana');
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('celda 15 — entregado a esta cuenta y REVOCADO a mano en RevenueCat: 409, el aviso de siempre y sin extras; enlazar y releer no devuelven lo revocado, por mas que se toque «Canjear»', async () => {
    mockDocs.set(CODE, {
      redeemed: true,
      redeemedByUid: 'ana',
      redeemedAt: 'T',
      granted: true,
      grantedAt: 'T',
    });
    const {view, onClose} = mount();
    await flush();
    await typeCode(view);

    await tapRedeem(view);
    await tapRedeem(view);

    expect(wire).toEqual(['409 already_redeemed', '409 already_redeemed']);
    expect(grants).toEqual([]);
    expect(sdkOn).toBe('ana');
    expect(getLastKnownEntitlement()).toBe(false);
    expect(premiumOnScreen(view)).toBe('false');
    expect(mockToast.warning).toHaveBeenCalledTimes(2);
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// R9-135 P1 (S202, revisor revD, hallazgo 9): el beforeEach arma el arranque
// raro («P1 no enlazo»). Este caso corre desde el arranque normal: P1 enlaza
// a ana en frio, y el canje se hace con la cuenta ya enlazada.
describe('R9-135 P1 — el canje desde el arranque normal (P1 ya enlazo la cuenta)', () => {
  it('celda 01 con ana enlazada por P1: 200, un grant, «¡Código canjeado!…», los extras a la vista, y RevenueCat sigue en ana', async () => {
    (
      Purchases as unknown as {getAppUserID: jest.Mock}
    ).getAppUserID.mockImplementation(async () => sdkOn);
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    sdk.logIn.mockClear();
    await initialize();
    expect(sdk.logIn.mock.calls).toEqual([['ana']]); // P1, en frio
    expect(sdkOn).toBe('ana');

    const {view, onClose} = mount();
    await flush();
    await typeCode(view);
    await tapRedeem(view);

    expect(wire).toEqual(['200 success']);
    expect(grants).toEqual(['ana']);
    expect(premiumOnScreen(view)).toBe('true');
    expect(mockToast.success).toHaveBeenCalledWith(es.redeemCode.successToast);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sdk.logIn.mock.calls.every(([uid]) => uid === 'ana')).toBe(true);
    expect(sdkOn).toBe('ana');
  });
});
