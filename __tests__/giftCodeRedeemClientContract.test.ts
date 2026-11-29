/**
 * R9-651 — the deploy condition of the gift-code endpoint: the APP against the
 * SERVER, both real, with nothing between them but the wire.
 *
 * The endpoint (vercel/gift-code-redeem/api/redeem.ts) is deployed on its own,
 * ahead of any app release, so every app already installed keeps talking to
 * it. This runs the app's real client (src/lib/offering/giftCodeService.ts)
 * against the real handler: the client's fetch() to REDEEM_GIFT_CODE_URL is
 * handed to the handler the way Vercel does (parsed JSON body, lower-cased
 * headers), and the handler's own fetch() to RevenueCat is answered here.
 * firebase-admin is simulated as in giftCodeRedeemEndpoint.test.ts (same
 * path-resolved mocks, so the suite also loads in a checkout that has
 * vercel/gift-code-redeem/node_modules).
 *
 * What an installed app does with each answer is decided by `body.status`
 * alone (outcomeFromResponse), and a status it does not know becomes the
 * «could not redeem, try again» toast. That mapping is the same in the client
 * of b54ac0fa (the one before R9-620's deadline); the same cells were run
 * against that file as a probe (S193, c10-cliente-viejo).
 */

type CodeDoc = {
  redeemed: boolean;
  redeemedByUid: string | null;
  redeemedAt: unknown;
  granted?: boolean;
  grantedAt?: unknown;
};

const mockDocs = new Map<string, CodeDoc>();
const mockVerifyIdToken = jest.fn();

function mockRef(id: string) {
  const snap = () => {
    const data = mockDocs.get(id);
    return {exists: data !== undefined, data: () => (data ? {...data} : data)};
  };
  return {id, get: async () => snap(), snap};
}

const mockDb = {
  collection: () => ({doc: (id: string) => mockRef(id)}),
  runTransaction: async <T>(
    fn: (tx: {
      get: (ref: ReturnType<typeof mockRef>) => Promise<unknown>;
      update: (ref: ReturnType<typeof mockRef>, data: object) => void;
    }) => Promise<T>,
  ): Promise<T> => {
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

// See giftCodeRedeemEndpoint.test.ts: the mocks go on the path redeem.ts
// itself resolves.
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

// The app side: the signed-in account, and offeringService's linkUser (the
// client calls it after a success and, since the app's half of R9-651, after
// an «already redeemed» too; RevenueCat's SDK is not under test here: the
// sheet, the SDK and this handler together are in
// RedeemCodeSheetEndToEnd.test.tsx).
let mockCurrentUser: {uid: string; getIdToken: () => Promise<string>} | null =
  null;
jest.mock('@react-native-firebase/auth', () => ({
  __esModule: true,
  getAuth: () => ({
    get currentUser() {
      return mockCurrentUser;
    },
  }),
}));
const mockLinkUser = jest.fn().mockResolvedValue(undefined);
jest.mock('../src/lib/offering/offeringService', () => ({
  linkUser: (...args: unknown[]) => mockLinkUser(...args),
  // The deadline the client puts on that re-link (R9-670), the real value.
  STORE_CALL_TIMEOUT_MS: 30_000,
}));

const handler = require('../vercel/gift-code-redeem/api/redeem').default as (
  req: unknown,
  res: unknown,
) => Promise<void>;
const client =
  require('../src/lib/offering/giftCodeService') as typeof import('../src/lib/offering/giftCodeService');

const CODE = 'ABCD-EFGH';

/** Every `body.status` the endpoint put on the wire, in order. */
let wireStatuses: string[] = [];
let grants: string[] = [];
let refuseNextGrant = false;

function signInAs(uid: string) {
  mockCurrentUser = {uid, getIdToken: async () => `token-${uid}`};
}

async function redeemAs(uid: string, code: string) {
  signInAs(uid);
  return client.redeemGiftCode(code);
}

beforeEach(() => {
  client.__resetForTests();
  mockDocs.clear();
  mockDocs.set(CODE, {
    redeemed: false,
    redeemedByUid: null,
    redeemedAt: null,
    granted: false,
    grantedAt: null,
  });
  wireStatuses = [];
  grants = [];
  refuseNextGrant = false;
  mockLinkUser.mockClear();
  mockVerifyIdToken.mockReset().mockImplementation(async (token: string) => ({
    uid: token.replace('token-', ''),
    firebase: {sign_in_provider: 'google.com'},
  }));
  global.fetch = jest.fn(
    async (
      url: unknown,
      init: {method: string; headers: Record<string, string>; body: string},
    ) => {
      if (String(url) === client.REDEEM_GIFT_CODE_URL) {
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
        await handler(
          {
            method: init.method,
            body: JSON.parse(init.body),
            headers: {authorization: init.headers.Authorization},
          },
          res,
        );
        wireStatuses.push(
          `${res.statusCode} ${(res.body as {status: string}).status}`,
        );
        return {status: res.statusCode, json: async () => res.body};
      }
      const rc = /api\.revenuecat\.com\/v1\/subscribers\/([^/]+)\//.exec(
        String(url),
      );
      if (!rc) throw new Error(`unexpected fetch: ${String(url)}`);
      if (refuseNextGrant) {
        refuseNextGrant = false;
        return {ok: false, status: 503, text: async () => ''};
      }
      grants.push(rc[1]);
      return {ok: true, status: 200, text: async () => ''};
    },
  ) as unknown as typeof fetch;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('R9-651 — the four cells an installed app must keep getting', () => {
  it('a good code: success, one grant to that account, and the app links that account', async () => {
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'success'});
    expect(wireStatuses).toEqual(['200 success']);
    expect(grants).toEqual(['uid-1']);
    expect(mockLinkUser).toHaveBeenCalledWith('uid-1');
  });

  it('a code that does not exist: not_found', async () => {
    expect(await redeemAs('uid-1', 'ZZZZ-ZZZZ')).toEqual({status: 'not_found'});
    expect(wireStatuses).toEqual(['404 not_found']);
    expect(grants).toEqual([]);
  });

  it('a code another account already redeemed: already_redeemed, and no grant for the second account', async () => {
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'success'});
    expect(await redeemAs('uid-2', CODE)).toEqual({status: 'already_redeemed'});
    expect(wireStatuses).toEqual(['200 success', '409 already_redeemed']);
    expect(grants).toEqual(['uid-1']);
    // The app's half of R9-651: the 409 links the account in session, the
    // one that asked. Never the account that redeemed the code, which the
    // answer does not even name.
    expect(mockLinkUser.mock.calls).toEqual([['uid-1'], ['uid-2']]);
  });

  it('a malformed code: invalid', async () => {
    expect(await redeemAs('uid-1', 'AB/CD')).toEqual({status: 'invalid'});
    expect(wireStatuses).toEqual(['400 invalid_request']);
    expect(grants).toEqual([]);
  });
});

describe('R9-651 — the new cell, as an installed app sees it', () => {
  it('delivered, and the same account tries again: «already redeemed» — not a success, not the «try again» error, and no grant', async () => {
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'success'});
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'already_redeemed'});
    expect(wireStatuses).toEqual(['200 success', '409 already_redeemed']);
    // The server's side of it: one grant, however many times they try. What
    // the app does next with «already redeemed» is the app's to decide: an
    // app from before R9-651's client half shows the notice and nothing
    // more; today's links the account again, so its refresh can find the
    // entitlement this account already holds.
    expect(grants).toEqual(['uid-1']);
    expect(mockLinkUser.mock.calls).toEqual([['uid-1'], ['uid-1']]);
  });

  it('refused first, and the same account tries again: success, with the grant', async () => {
    refuseNextGrant = true;
    expect((await redeemAs('uid-1', CODE)).status).toBe('error');
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'success'});
    expect(wireStatuses).toEqual(['500 server_error', '200 success']);
    expect(grants).toEqual(['uid-1']);
  });

  it('a code redeemed before the field existed: its account still gets a success and the grant', async () => {
    mockDocs.set(CODE, {
      redeemed: true,
      redeemedByUid: 'uid-1',
      redeemedAt: 'T',
    });
    expect(await redeemAs('uid-2', CODE)).toEqual({status: 'already_redeemed'});
    expect(await redeemAs('uid-1', CODE)).toEqual({status: 'success'});
    expect(grants).toEqual(['uid-1']);
  });
});
