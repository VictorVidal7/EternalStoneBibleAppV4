/**
 * Offering infrastructure tanda — offeringService state machine.
 *
 * Exercises the wrapper against the manual react-native-purchases mock
 * (see __mocks__/react-native-purchases.js), not the real SDK.
 */

import * as SecureStore from 'expo-secure-store';
import Purchases from 'react-native-purchases';
import {
  ENTITLEMENT_ID,
  initialize,
  isBillingAvailable,
  linkUser,
  linkUpgradedUser,
  getUnlockPackages,
  getDonationProducts,
  purchaseUnlock,
  purchaseDonation,
  restore,
  refreshEntitlement,
  onEntitlementChange,
  getLastKnownEntitlement,
  setSessionAccount,
  forgetSessionAccount,
  __resetForTests,
  __setApiKeyForTests,
  STORE_CALL_TIMEOUT_MS,
} from '../src/lib/offering/offeringService';
import {
  ENTITLEMENT_CACHE_KEY,
  getCachedEntitlement,
} from '../src/lib/offering/entitlementCache';
import {
  PENDING_LINK_KEY,
  getPendingLinkUid,
  setPendingLinkUid,
} from '../src/lib/offering/pendingLink';

const mockPurchases = Purchases as unknown as {
  configure: jest.Mock;
  getCustomerInfo: jest.Mock;
  getOfferings: jest.Mock;
  getProducts: jest.Mock;
  purchasePackage: jest.Mock;
  purchaseStoreProduct: jest.Mock;
  restorePurchases: jest.Mock;
  logIn: jest.Mock;
  invalidateCustomerInfoCache: jest.Mock;
  canMakePayments: jest.Mock;
  __setCustomerInfo: (info: unknown) => void;
  __setOfferings: (offerings: unknown) => void;
  __setProducts: (products: unknown) => void;
  __getListenerCount: () => number;
  __reset: () => void;
};

const activeEntitlementInfo = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const noEntitlementInfo = {entitlements: {active: {}, all: {}}};

describe('offeringService', () => {
  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  describe('initialize', () => {
    it('stays dormant without an API key — never calls Purchases.configure', async () => {
      await initialize();
      expect(mockPurchases.configure).not.toHaveBeenCalled();
      expect(await isBillingAvailable()).toBe(false);
    });

    it('configures the SDK and syncs entitlement once an API key is set', async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
      __setApiKeyForTests('test-key');
      await initialize();
      expect(mockPurchases.configure).toHaveBeenCalledWith({
        apiKey: 'test-key',
      });
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('is idempotent — a second call does not re-configure', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      await initialize();
      expect(mockPurchases.configure).toHaveBeenCalledTimes(1);
    });
  });

  describe('entitlement change listener', () => {
    it('notifies subscribers only when the entitlement actually flips', async () => {
      __setApiKeyForTests('test-key');
      await initialize();

      const seen: boolean[] = [];
      const unsubscribe = onEntitlementChange(unlocked => seen.push(unlocked));

      // The mock's listener firing kicks off offeringService's async
      // handleCustomerInfo chain (it awaits the secure-store write before
      // notifying) — flush microtasks between each change so assertions see
      // the settled state, not a mid-flight one.
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
      await Promise.resolve();
      await Promise.resolve();
      mockPurchases.__setCustomerInfo(activeEntitlementInfo); // no-op, still active
      await Promise.resolve();
      await Promise.resolve();
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      await Promise.resolve();
      await Promise.resolve();

      expect(seen).toEqual([true, false]);
      unsubscribe();

      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([true, false]); // no more updates after unsubscribe
    });

    it('persists every entitlement flip to the secure cache', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      await expect(getCachedEntitlement()).resolves.toBe(false);
    });
  });

  describe('linkUser', () => {
    it('no-ops when not configured or uid is null', async () => {
      await linkUser('some-uid');
      expect(mockPurchases.logIn).not.toHaveBeenCalled();
      __setApiKeyForTests('test-key');
      await initialize();
      // R9-135 P1 (S202): the account that came before initialize() is
      // linked when it ends (before: no logIn here either).
      expect(mockPurchases.logIn.mock.calls).toEqual([['some-uid']]);
      await linkUser(null);
      expect(mockPurchases.logIn).toHaveBeenCalledTimes(1);
    });

    it('logs in and syncs the returned entitlement', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.logIn.mockResolvedValueOnce({
        customerInfo: activeEntitlementInfo,
      });
      await linkUser('firebase-uid-123');
      expect(mockPurchases.logIn).toHaveBeenCalledWith('firebase-uid-123');
      expect(getLastKnownEntitlement()).toBe(true);
    });
  });

  describe('getUnlockPackages / getDonationProducts', () => {
    it('returns an empty list when not configured', async () => {
      expect(await getUnlockPackages()).toEqual([]);
      expect(await getDonationProducts()).toEqual([]);
    });

    it('returns the configured offering packages once initialized', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      const pkgs = [
        {identifier: 'ofrenda_extras_1'},
        {identifier: 'ofrenda_extras_2'},
      ];
      mockPurchases.__setOfferings({all: {default: {availablePackages: pkgs}}});
      await expect(getUnlockPackages()).resolves.toEqual(pkgs);
    });

    it('returns the donation products once initialized', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      const products = [{identifier: 'donacion_1'}, {identifier: 'donacion_2'}];
      mockPurchases.__setProducts(products);
      await expect(getDonationProducts()).resolves.toEqual(products);
      // donación products are one-time ("Productos únicos" in Play
      // Console), not subscriptions — the SDK defaults to SUBSCRIPTION
      // when no type is passed, which silently returns [] for these ids.
      expect(mockPurchases.getProducts).toHaveBeenCalledWith(
        expect.any(Array),
        'NON_SUBSCRIPTION',
      );
    });
  });

  describe('purchaseUnlock / purchaseDonation', () => {
    it('reports success and syncs entitlement on a successful unlock purchase', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchasePackage.mockResolvedValueOnce({
        customerInfo: activeEntitlementInfo,
      });
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({status: 'success'});
      expect(getLastKnownEntitlement()).toBe(true);
    });

    describe('R9-17 — success quiere decir «la entitlement esta activa»', () => {
      it('cobrado pero sin entitlement: notActivated, nunca success', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.purchasePackage.mockResolvedValueOnce({
          customerInfo: noEntitlementInfo,
        });
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome).toEqual({status: 'notActivated'});
        expect(getLastKnownEntitlement()).toBe(false);
        await expect(getCachedEntitlement()).resolves.toBe(false);
      });

      it('relee UNA vez saltando la cache del SDK: si ahi ya esta activa, success', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.getCustomerInfo.mockClear();
        mockPurchases.purchasePackage.mockResolvedValueOnce({
          customerInfo: noEntitlementInfo,
        });
        // El SDK ya tiene la entitlement; la foto que devolvio la compra, no.
        mockPurchases.getCustomerInfo.mockResolvedValueOnce(
          activeEntitlementInfo,
        );
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome).toEqual({status: 'success'});
        expect(getLastKnownEntitlement()).toBe(true);
        await expect(getCachedEntitlement()).resolves.toBe(true);
        expect(mockPurchases.getCustomerInfo).toHaveBeenCalledTimes(1);
        expect(
          mockPurchases.invalidateCustomerInfoCache.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockPurchases.getCustomerInfo.mock.invocationCallOrder[0],
        );
      });

      it('si la relectura falla, sigue siendo notActivated: tras cobrar no se dice error', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.purchasePackage.mockResolvedValueOnce({
          customerInfo: noEntitlementInfo,
        });
        mockPurchases.getCustomerInfo.mockRejectedValueOnce({
          code: '10',
          message: 'network',
        });
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome).toEqual({status: 'notActivated'});
      });

      it('con la entitlement en la respuesta de la compra no relee nada', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.getCustomerInfo.mockClear();
        mockPurchases.purchasePackage.mockResolvedValueOnce({
          customerInfo: activeEntitlementInfo,
        });
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome).toEqual({status: 'success'});
        expect(mockPurchases.getCustomerInfo).not.toHaveBeenCalled();
        expect(
          mockPurchases.invalidateCustomerInfoCache,
        ).not.toHaveBeenCalled();
      });
    });

    it('reports cancelled when the store reports PURCHASE_CANCELLED_ERROR', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '1'});
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({status: 'cancelled'});
    });

    it('reports cancelled via the deprecated userCancelled flag too', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchasePackage.mockRejectedValueOnce({
        userCancelled: true,
      });
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({status: 'cancelled'});
    });

    it('reports alreadyOwned when the store reports PRODUCT_ALREADY_PURCHASED_ERROR', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '6'});
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({status: 'alreadyOwned'});
    });

    describe('R9-18 — el pago pendiente no es un fallo', () => {
      it('purchaseUnlock: PAYMENT_PENDING_ERROR es pending, no error', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.purchasePackage.mockRejectedValueOnce({
          code: '20',
          message: 'The payment is pending.',
        });
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome).toEqual({status: 'pending'});
        expect(getLastKnownEntitlement()).toBe(false);
      });

      it('purchaseDonation: PAYMENT_PENDING_ERROR es pending, no error', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.purchaseStoreProduct.mockRejectedValueOnce({
          code: '20',
          message: 'The payment is pending.',
        });
        const outcome = await purchaseDonation({
          identifier: 'donacion_1',
        } as never);
        expect(outcome).toEqual({status: 'pending'});
      });

      it.each([
        ['STORE_PROBLEM_ERROR', '2'],
        ['PURCHASE_NOT_ALLOWED_ERROR', '3'],
        ['RECEIPT_ALREADY_IN_USE_ERROR', '7'],
        ['NETWORK_ERROR', '10'],
        ['OFFLINE_CONNECTION_ERROR', '35'],
      ])('%s sigue siendo error', async (_name, code) => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.purchasePackage.mockRejectedValueOnce({code});
        const outcome = await purchaseUnlock({
          identifier: 'ofrenda_extras_1',
        } as never);
        expect(outcome.status).toBe('error');
      });

      // R9-578 — la guarda de outcomeFromError contra `undefined ===
      // undefined`: un SDK sin la constante y un error sin codigo.
      describe('con un SDK que no trae PAYMENT_PENDING_ERROR', () => {
        const codes = (
          Purchases as unknown as {
            PURCHASES_ERROR_CODE: Record<string, string | undefined>;
          }
        ).PURCHASES_ERROR_CODE;
        let saved: string | undefined;
        beforeEach(() => {
          saved = codes.PAYMENT_PENDING_ERROR;
          delete codes.PAYMENT_PENDING_ERROR;
        });
        afterEach(() => {
          codes.PAYMENT_PENDING_ERROR = saved;
        });

        it('purchaseUnlock: un error SIN codigo sigue siendo error, no pending', async () => {
          __setApiKeyForTests('test-key');
          await initialize();
          mockPurchases.purchasePackage.mockRejectedValueOnce(
            new Error('boom'),
          );
          await expect(purchaseUnlock({} as never)).resolves.toEqual({
            status: 'error',
            message: 'boom',
          });
        });

        it('purchaseDonation: un error SIN codigo sigue siendo error, no pending', async () => {
          __setApiKeyForTests('test-key');
          await initialize();
          mockPurchases.purchaseStoreProduct.mockRejectedValueOnce(
            new Error('boom'),
          );
          await expect(purchaseDonation({} as never)).resolves.toEqual({
            status: 'error',
            message: 'boom',
          });
        });

        it('y un error CON el codigo 20 tampoco es pending: ese SDK no lo conoce', async () => {
          __setApiKeyForTests('test-key');
          await initialize();
          mockPurchases.purchasePackage.mockRejectedValueOnce({
            code: '20',
            message: 'pending',
          });
          await expect(purchaseUnlock({} as never)).resolves.toEqual({
            status: 'error',
            message: '[object Object]',
          });
        });
      });

      it('los codigos del mock son los del SDK real', () => {
        // El mock es la frontera: si su '20' no fuera el del SDK, las
        // pruebas de arriba pasarian y en el dispositivo no se reconoceria.
        const real = jest.requireActual(
          '@revenuecat/purchases-typescript-internal',
        ).PURCHASES_ERROR_CODE;
        const mocked = (
          Purchases as unknown as {
            PURCHASES_ERROR_CODE: Record<string, string>;
          }
        ).PURCHASES_ERROR_CODE;
        expect(real.PAYMENT_PENDING_ERROR).toBe('20');
        for (const name of Object.keys(mocked)) {
          expect([name, mocked[name]]).toEqual([name, real[name]]);
        }
      });
    });

    it('R9-19 — purchaseDonation tambien reporta alreadyOwned (PRODUCT_ALREADY_PURCHASED_ERROR)', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchaseStoreProduct.mockRejectedValueOnce({code: '6'});
      const outcome = await purchaseDonation({
        identifier: 'donacion_1',
      } as never);
      expect(outcome).toEqual({status: 'alreadyOwned'});
    });

    it('reports a generic error for any other failure', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchasePackage.mockRejectedValueOnce(
        new Error('network down'),
      );
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({status: 'error', message: 'network down'});
    });

    it('purchaseDonation never touches the entitlement', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.purchaseStoreProduct.mockResolvedValueOnce({
        customerInfo: noEntitlementInfo,
      });
      const outcome = await purchaseDonation({
        identifier: 'donacion_1',
      } as never);
      expect(outcome).toEqual({status: 'success'});
      expect(getLastKnownEntitlement()).toBe(false);
    });

    it('errors clearly when purchasing before initialization', async () => {
      const outcome = await purchaseUnlock({
        identifier: 'ofrenda_extras_1',
      } as never);
      expect(outcome).toEqual({
        status: 'error',
        message: 'Offering system not initialized',
      });
    });
  });

  describe('restore', () => {
    // R9-16 — estas tres pruebas fijaban `{unlocked: false}` para «la tienda
    // dijo que no hay compra», para «no se pudo preguntar» y para «sin
    // configurar»: la confusion, congelada como esperada. Ahora son tres
    // respuestas, y `notFound` solo la puede dar la tienda.
    it('reports error (never notFound) when not configured', async () => {
      await expect(restore()).resolves.toEqual({status: 'error'});
    });

    it('restores a previous unlock and syncs the cache', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.restorePurchases.mockResolvedValueOnce(
        activeEntitlementInfo,
      );
      await expect(restore()).resolves.toEqual({status: 'restored'});
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('reports notFound only when the store ANSWERED with no entitlement', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.restorePurchases.mockResolvedValueOnce(noEntitlementInfo);
      await expect(restore()).resolves.toEqual({status: 'notFound'});
    });

    describe('R9-574 — «la tienda respondio sin entitlement» no es «no hay compra»', () => {
      const tx = (productIdentifier: string) => ({
        transactionIdentifier: 'tx-' + productIdentifier,
        productIdentifier,
        purchaseDate: '2026-11-12T00:00:00Z',
      });

      it('la cuenta tiene una ofrenda y la entitlement no esta: notActivated, nunca notFound', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.restorePurchases.mockResolvedValueOnce({
          ...noEntitlementInfo,
          nonSubscriptionTransactions: [tx('ofrenda_extras_1')],
        });
        await expect(restore()).resolves.toEqual({status: 'notActivated'});
        await expect(getCachedEntitlement()).resolves.toBe(false);
      });

      it('una donacion no es una ofrenda: con solo donaciones sigue siendo notFound', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.restorePurchases.mockResolvedValueOnce({
          ...noEntitlementInfo,
          nonSubscriptionTransactions: [tx('donacion_1'), tx('donacion_4')],
        });
        await expect(restore()).resolves.toEqual({status: 'notFound'});
      });

      it('una ofrenda entre donaciones: notActivated', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.restorePurchases.mockResolvedValueOnce({
          ...noEntitlementInfo,
          nonSubscriptionTransactions: [
            tx('donacion_2'),
            tx('ofrenda_extras_3'),
          ],
        });
        await expect(restore()).resolves.toEqual({status: 'notActivated'});
      });

      it('con la entitlement activa es restored, tenga o no la transaccion', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.restorePurchases.mockResolvedValueOnce({
          ...activeEntitlementInfo,
          nonSubscriptionTransactions: [tx('ofrenda_extras_1')],
        });
        await expect(restore()).resolves.toEqual({status: 'restored'});
      });

      it('una respuesta sin la lista de transacciones es notFound, no un error', async () => {
        __setApiKeyForTests('test-key');
        await initialize();
        // `noEntitlementInfo` no trae `nonSubscriptionTransactions`.
        mockPurchases.restorePurchases.mockResolvedValueOnce(noEntitlementInfo);
        await expect(restore()).resolves.toEqual({status: 'notFound'});
      });

      // R9-585 — filas 8, 10 y 10b de la matriz de la 147: el filtro iba por
      // la negativa (todo lo que no es donación), y una compra ajena o una
      // transacción sin id decían «Tu ofrenda ya está registrada». Ahora
      // cuenta solo un producto de los paquetes de la oferta; si la oferta no
      // se puede leer, vuelve a la regla vieja (R9-574 primero).
      describe('R9-585 — solo cuenta un producto de la oferta', () => {
        const offeringWith = (...productIds: string[]) => ({
          all: {
            default: {
              availablePackages: productIds.map((id, i) => ({
                identifier: `$rc_tier_${i + 1}`,
                product: {identifier: id},
              })),
            },
          },
        });
        const restoreWith = async (txs: unknown[]) => {
          __setApiKeyForTests('test-key');
          await initialize();
          mockPurchases.restorePurchases.mockResolvedValueOnce({
            ...noEntitlementInfo,
            nonSubscriptionTransactions: txs,
          });
          return restore();
        };

        beforeEach(() => {
          mockPurchases.__setOfferings(
            offeringWith('ofrenda_1', 'ofrenda_2', 'ofrenda_3'),
          );
        });

        it('fila 8: solo un producto que no es ofrenda ni donación es notFound', async () => {
          await expect(restoreWith([tx('otro_producto')])).resolves.toEqual({
            status: 'notFound',
          });
        });

        it('fila 10: una transacción sin productIdentifier es notFound', async () => {
          await expect(
            restoreWith([{transactionIdentifier: 'tx-x', purchaseDate: 'x'}]),
          ).resolves.toEqual({status: 'notFound'});
        });

        it('fila 10b (control): solo allPurchasedProductIdentifiers no cuenta', async () => {
          __setApiKeyForTests('test-key');
          await initialize();
          mockPurchases.restorePurchases.mockResolvedValueOnce({
            ...noEntitlementInfo,
            allPurchasedProductIdentifiers: ['ofrenda_1'],
            nonSubscriptionTransactions: [],
          });
          await expect(restore()).resolves.toEqual({status: 'notFound'});
        });

        it('una ofrenda de la oferta entre donaciones y un producto ajeno: notActivated', async () => {
          await expect(
            restoreWith([
              tx('donacion_1'),
              tx('otro_producto'),
              tx('ofrenda_2'),
            ]),
          ).resolves.toEqual({status: 'notActivated'});
        });

        it('si la oferta no se puede leer, la regla vieja: un producto ajeno es notActivated', async () => {
          mockPurchases.getOfferings.mockRejectedValueOnce(
            new Error('offline'),
          );
          await expect(restoreWith([tx('otro_producto')])).resolves.toEqual({
            status: 'notActivated',
          });
        });

        // Con un id fuera de la lista fija: uno de la lista se contesta antes
        // de pedir la oferta y no pasaría por la vuelta a la regla vieja.
        it('si la oferta viene vacía, la regla vieja: un producto que no es donación es notActivated', async () => {
          mockPurchases.__setOfferings({all: {}});
          await expect(restoreWith([tx('nivel_nuevo')])).resolves.toEqual({
            status: 'notActivated',
          });
        });

        // Revisor D (S192c), mutación que sobrevivía: base() sin el corte en
        // ':'. Un id de la tienda puede traer un sufijo tras ':' (el plan
        // base de una suscripción) de un lado y no del otro: se compara el
        // producto, hasta el primer ':', en la oferta, en la transacción y
        // contra la lista fija. Y se compara entero: un prefijo no alcanza.
        describe('el id se compara hasta su primer «:»', () => {
          it('la oferta trae «nivel_nuevo:plan» y la transacción «nivel_nuevo»: notActivated', async () => {
            mockPurchases.__setOfferings(offeringWith('nivel_nuevo:plan'));
            await expect(restoreWith([tx('nivel_nuevo')])).resolves.toEqual({
              status: 'notActivated',
            });
          });

          it('la transacción trae «nivel_nuevo:plan» y la oferta «nivel_nuevo»: notActivated', async () => {
            mockPurchases.__setOfferings(offeringWith('nivel_nuevo'));
            await expect(
              restoreWith([tx('nivel_nuevo:plan')]),
            ).resolves.toEqual({status: 'notActivated'});
          });

          it('la transacción trae «ofrenda_3:plan» y la oferta llega sin ese nivel: cuenta por la lista fija', async () => {
            mockPurchases.__setOfferings(
              offeringWith('ofrenda_1', 'ofrenda_2'),
            );
            await expect(restoreWith([tx('ofrenda_3:plan')])).resolves.toEqual({
              status: 'notActivated',
            });
          });

          it('CONTROL — un prefijo no es el producto: «ofrenda_10» y «ofrenda» son notFound', async () => {
            await expect(
              restoreWith([tx('ofrenda_10'), tx('ofrenda')]),
            ).resolves.toEqual({status: 'notFound'});
          });
        });

        // Revisor D (S192c), filas 2 y 5 — la oferta dice lo que se vende
        // HOY, no lo que se vendió: puede llegar sin un nivel (una respuesta
        // parcial, o un nivel quitado en RevenueCat), y quien pagó ESE nivel
        // volvía a oír «No encontramos una ofrenda confirmada» (R9-574 otra
        // vez; antes del filtro positivo oía `notActivated`). Los productos
        // de ofrenda vendidos alguna vez cuentan siempre.
        describe('un producto de ofrenda que hoy no está en la oferta', () => {
          const never = () => new Promise<never>(() => {});

          it('pagó ofrenda_3 y la oferta llega con ofrenda_1 y ofrenda_2: notActivated, nunca notFound', async () => {
            mockPurchases.__setOfferings(
              offeringWith('ofrenda_1', 'ofrenda_2'),
            );
            await expect(restoreWith([tx('ofrenda_3')])).resolves.toEqual({
              status: 'notActivated',
            });
          });

          it.each(['ofrenda_1', 'ofrenda_2', 'ofrenda_3'])(
            '%s cuenta aunque la oferta traiga solo otro producto',
            async paid => {
              mockPurchases.__setOfferings(offeringWith('nivel_nuevo'));
              await expect(restoreWith([tx(paid)])).resolves.toEqual({
                status: 'notActivated',
              });
            },
          );

          it('la lista se SUMA a la oferta: un nivel nuevo de la oferta sigue contando', async () => {
            mockPurchases.__setOfferings(offeringWith('nivel_nuevo'));
            await expect(restoreWith([tx('nivel_nuevo')])).resolves.toEqual({
              status: 'notActivated',
            });
          });

          it('las cuatro donaciones no son ofrenda: con la oferta legible, notFound', async () => {
            await expect(
              restoreWith([
                tx('donacion_1'),
                tx('donacion_2'),
                tx('donacion_3'),
                tx('donacion_4'),
              ]),
            ).resolves.toEqual({status: 'notFound'});
          });

          it('la fila 8 no cambia: un producto ajeno, con la oferta sin un nivel, es notFound', async () => {
            mockPurchases.__setOfferings(
              offeringWith('ofrenda_1', 'ofrenda_2'),
            );
            await expect(restoreWith([tx('otro_producto')])).resolves.toEqual({
              status: 'notFound',
            });
          });

          it('no espera a la oferta: con getOfferings colgado, quien pagó ofrenda_1 oye notActivated enseguida', async () => {
            __setApiKeyForTests('test-key');
            await initialize();
            mockPurchases.getOfferings.mockImplementation(never);
            mockPurchases.restorePurchases.mockResolvedValueOnce({
              ...noEntitlementInfo,
              nonSubscriptionTransactions: [tx('ofrenda_1')],
            });
            jest.useFakeTimers();
            try {
              let outcome: unknown;
              void restore().then(o => (outcome = o));
              await jest.advanceTimersByTimeAsync(0);
              expect(outcome).toEqual({status: 'notActivated'});
              expect(mockPurchases.getOfferings).not.toHaveBeenCalled();
            } finally {
              jest.clearAllTimers();
              jest.useRealTimers();
              mockPurchases.__reset();
            }
          });

          // Lo que el comentario de hasOfferingPurchase decía de más («no
          // answer» vuelve a la regla vieja): un getOfferings que no vuelve
          // corre dentro del plazo de restore(), y no hay respuesta que dar.
          it('CONTROL — un getOfferings colgado NO es la regla vieja: un producto fuera de la lista da error al vencer el plazo', async () => {
            __setApiKeyForTests('test-key');
            await initialize();
            mockPurchases.getOfferings.mockImplementationOnce(never);
            mockPurchases.restorePurchases.mockResolvedValueOnce({
              ...noEntitlementInfo,
              nonSubscriptionTransactions: [tx('otro_producto')],
            });
            jest.useFakeTimers();
            try {
              let outcome: unknown;
              void restore().then(o => (outcome = o));
              await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
              expect(outcome).toBeUndefined();
              await jest.advanceTimersByTimeAsync(1);
              expect(outcome).toEqual({status: 'error'});
            } finally {
              jest.clearAllTimers();
              jest.useRealTimers();
            }
          });
        });
      });
    });

    it.each([
      ['an Error', new Error('offline')],
      ['NETWORK_ERROR', {code: '10', message: 'network'}],
      ['OFFLINE_CONNECTION_ERROR', {code: '35', message: 'offline'}],
      ['STORE_PROBLEM_ERROR', {code: '2', message: 'store problem'}],
    ])(
      'R9-16 — resolves error (not throw, and NOT notFound) when the store call fails with %s',
      async (_label, rejection) => {
        __setApiKeyForTests('test-key');
        await initialize();
        mockPurchases.restorePurchases.mockRejectedValueOnce(rejection);
        await expect(restore()).resolves.toEqual({status: 'error'});
      },
    );
  });

  describe('refreshEntitlement', () => {
    it('is a no-op when not configured', async () => {
      await refreshEntitlement();
      expect(mockPurchases.invalidateCustomerInfoCache).not.toHaveBeenCalled();
    });

    it('invalidates the SDK cache BEFORE re-reading customer info, and syncs the result', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      expect(getLastKnownEntitlement()).toBe(false);

      // Simulate an out-of-band grant (a redeemed gift code) landing
      // between the cache invalidation and the subsequent getCustomerInfo()
      // read — exactly the case invalidateCustomerInfoCache() exists for.
      mockPurchases.getCustomerInfo.mockResolvedValueOnce(
        activeEntitlementInfo,
      );

      await refreshEntitlement();

      expect(mockPurchases.invalidateCustomerInfoCache).toHaveBeenCalledTimes(
        1,
      );
      const invalidateOrder =
        mockPurchases.invalidateCustomerInfoCache.mock.invocationCallOrder[0];
      const getInfoOrder =
        mockPurchases.getCustomerInfo.mock.invocationCallOrder[
          mockPurchases.getCustomerInfo.mock.invocationCallOrder.length - 1
        ];
      expect(invalidateOrder).toBeLessThan(getInfoOrder);
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('never throws when the SDK call fails', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.invalidateCustomerInfoCache.mockRejectedValueOnce(
        new Error('offline'),
      );
      await expect(refreshEntitlement()).resolves.toBeUndefined();
    });
  });

  describe('R9-9 — la revocacion tiene que propagarse', () => {
    it('un arranque en frio con la entitlement ya revocada corrige la cache Y avisa', async () => {
      // Pago, y le reembolsaron. En disco quedo su compra.
      await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      __setApiKeyForTests('test-key');

      const seen: boolean[] = [];
      onEntitlementChange(unlocked => seen.push(unlocked));
      await initialize();

      // Pre-fix `lastKnownUnlocked` arrancaba en `false` en CADA arranque del
      // proceso, asi que el dedupe `false === false` cortaba ANTES de escribir
      // la cache y ANTES de avisar a los listeners. El 'true' viejo no se
      // corregia jamas: solo lo borraba desinstalar la app.
      await expect(getCachedEntitlement()).resolves.toBe(false);
      expect(seen).toEqual([false]);
      expect(getLastKnownEntitlement()).toBe(false);
    });

    it('si el arranque no pudo resolver, la primera respuesta que llegue corrige igual', async () => {
      // El vecino del caso de arriba: el defecto NO es de `initialize()`, es
      // del dedupe, asi que el arreglo tiene que estar en el punto de paso
      // —`handleCustomerInfo`— y no en un llamador. Aqui `initialize()` deja
      // el SDK configurado pero sin resolver (arranque sin red), y quien
      // resuelve primero es `linkUser`: el telefono compartido, con Beto
      // entrando sobre la compra de Ana.
      await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
      __setApiKeyForTests('test-key');
      mockPurchases.getCustomerInfo.mockRejectedValueOnce(new Error('sin red'));
      await initialize();

      // Nada se resolvio todavia, asi que la cache NO se toca: 'true' aqui
      // significa «no lo se», no «premium confirmado».
      await expect(getCachedEntitlement()).resolves.toBe(true);

      await linkUser('uid-beto');
      await expect(getCachedEntitlement()).resolves.toBe(false);
      expect(getLastKnownEntitlement()).toBe(false);
    });

    it('sigue sin avisar dos veces de lo mismo', async () => {
      // Control: el dedupe tiene que seguir haciendo su trabajo. Lo que estaba
      // mal no era deduplicar, era tomar `false` por estado CONOCIDO cuando en
      // realidad era «todavia no se».
      __setApiKeyForTests('test-key');
      await initialize();
      const seen: boolean[] = [];
      onEntitlementChange(unlocked => seen.push(unlocked));
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      await Promise.resolve();
      await Promise.resolve();
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
      await Promise.resolve();
      await Promise.resolve();
      expect(seen).toEqual([]);
    });
  });
});

describe('R9-105 — la linea exacta de R9-9 con el modulo RECIEN CARGADO', () => {
  // El arreglo de R9-9 vive en el inicializador de nivel de modulo,
  // `let lastKnownUnlocked: boolean | null = null`. Las pruebas de arriba NO lo
  // ejercitan: su `beforeEach` llama a `__resetForTests()`, que pone `null` por
  // su cuenta, asi que bajo jest ese inicializador no corria nunca. Revertido a
  // `= false` —el P0 tal cual— la suite entera seguia en verde.
  //
  // Por eso esta prueba carga el modulo de cero con `isolateModulesAsync` y no
  // llama ni a `__resetForTests()` ni a `__setApiKeyForTests()`: lo que corre es
  // exactamente lo que corre al arrancar el proceso. Todo se pide DENTRO del
  // registro aislado. El mock de RevenueCat de fuera es otra instancia, con
  // otro estado. El de SecureStore NO (R9-156, medido en la sesion 23 y otra
  // vez en la 195): es la MISMA instancia, con la misma `getItemAsync`, y lo
  // que se escribe fuera se lee dentro. No cambia lo que discrimina: la
  // prueba escribe ella misma el 'true' de la cache antes de arrancar.
  it('un arranque en frio con la entitlement revocada corrige la cache Y avisa', async () => {
    await jest.isolateModulesAsync(async () => {
      const isolatedSecureStore =
        require('expo-secure-store') as typeof SecureStore;
      const isolatedPurchases = require('react-native-purchases') as {
        configure: jest.Mock;
        __setCustomerInfo: (info: unknown) => void;
      };
      const service =
        require('../src/lib/offering/offeringService') as typeof import('../src/lib/offering/offeringService');
      const cache =
        require('../src/lib/offering/entitlementCache') as typeof import('../src/lib/offering/entitlementCache');

      // Pago, y le reembolsaron. En disco quedo su compra.
      await isolatedSecureStore.setItemAsync(
        cache.ENTITLEMENT_CACHE_KEY,
        'true',
      );
      isolatedPurchases.__setCustomerInfo(noEntitlementInfo);

      const seen: boolean[] = [];
      service.onEntitlementChange(unlocked => seen.push(unlocked));
      await service.initialize();

      // Control del mecanismo: el modulo tiene que haber configurado el SDK con
      // la clave de su propia constante. Si alguien lo deja dormido (clave
      // vacia), `initialize()` sale antes de mirar RevenueCat y la cache sigue
      // en 'true' — y entonces es ESTO lo que falla, no la asercion de abajo,
      // que culparia a R9-9 de algo que no hizo.
      expect(isolatedPurchases.configure).toHaveBeenCalledTimes(1);

      // Con `= false` en el inicializador, la primera respuesta «inactiva» del
      // proceso se deduplica contra ese `false`: sale antes de escribir la cache
      // y antes de avisar. Queda `{cache: 'true', seen: []}` — premium despues
      // del reembolso.
      await expect(cache.getCachedEntitlement()).resolves.toBe(false);
      expect(seen).toEqual([false]);
    });
  });
});

// ---------------------------------------------------------------------------
// R9-135 — el logIn que falla al CAMBIAR de cuenta se reintenta. El mock del
// SDK no modela clientes: solo sabe en que id esta (ver __mocks__).
// ---------------------------------------------------------------------------
describe('R9-135 — un logIn que falla al cambiar de cuenta se reintenta', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    isAnonymous: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const pkg = {identifier: 'o1'} as never;
  const offline = {code: '10', message: 'network'};

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
  });

  /** Ana (con la ofrenda) esta enlazada; entra Beto y su logIn falla. */
  async function betoFailsAfterAna(): Promise<void> {
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    await linkUser('ana');
    // El mock responde con Once sin pasar por su implementacion: se dice a
    // mano que el SDK quedo en la cuenta de Ana.
    (
      Purchases as unknown as {__setAppUserID: (id: string) => void}
    ).__setAppUserID('ana');
    expect(getLastKnownEntitlement()).toBe(true);
    sdk.logIn.mockRejectedValueOnce(offline);
    await linkUser('beto');
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]);
    // Mientras no se pueda preguntar por Beto, se sigue viendo lo de Ana.
    expect(getLastKnownEntitlement()).toBe(true);
  }

  /** Un proceso nuevo: el servicio arranca de cero; el SDK y el disco no. */
  async function nextProcess(earlyUid: string | null): Promise<void> {
    __resetForTests();
    sdk.logIn.mockClear();
    __setApiKeyForTests('test-key');
    // El orden del arranque en frio: AuthContext llama antes de initialize().
    await linkUser(earlyUid);
    await initialize();
  }

  it('queda anotado en disco y se reintenta antes de una compra', async () => {
    await betoFailsAfterAna();
    await expect(getPendingLinkUid()).resolves.toBe('beto');

    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['beto']]);
    expect(sdk.logIn.mock.invocationCallOrder[2]).toBeLessThan(
      sdk.purchasePackage.mock.invocationCallOrder[0],
    );
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('se reintenta antes de restaurar, y lo que se ve pasa a ser lo de la cuenta que entro', async () => {
    await betoFailsAfterAna();
    // R9-584 — la tienda responde por el usuario en que esta el SDK: Ana tiene
    // la ofrenda y Beto no. Sin el reintento, el SDK sigue en Ana y Beto se
    // restauraria lo de Ana (`restored`). Con el global vacio por quien sea,
    // este expect pasaba con y sin el reintento.
    sdk.restorePurchases.mockImplementationOnce(async () =>
      (await Purchases.getAppUserID()) === 'ana'
        ? active
        : {entitlements: {active: {}, all: {}}},
    );

    await expect(restore()).resolves.toEqual({status: 'notFound'});

    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['beto']]);
    expect(sdk.logIn.mock.invocationCallOrder[2]).toBeLessThan(
      sdk.restorePurchases.mock.invocationCallOrder[0],
    );
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('en el arranque siguiente, con esa cuenta en sesion, se reintenta al terminar initialize()', async () => {
    await betoFailsAfterAna();
    // R9-584 — el getCustomerInfo del arranque responde por el usuario en que
    // esta el SDK: sigue en Ana, con la ofrenda. Solo el logIn de Beto hace que
    // se vea lo de Beto (el global, vacio). Con el global vacio por quien sea,
    // lo que se ve daba `false` con y sin el reintento.
    sdk.getCustomerInfo.mockImplementationOnce(async () =>
      (await Purchases.getAppUserID()) === 'ana'
        ? active
        : {entitlements: {active: {}, all: {}}},
    );

    await nextProcess('beto');

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getCachedEntitlement()).resolves.toBe(false);
    await expect(getPendingLinkUid()).resolves.toBeNull();

    // Y ya no queda nada que reintentar en los arranques que siguen.
    await nextProcess('beto');
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('si el reintento del arranque vuelve a fallar, sigue pendiente', async () => {
    await betoFailsAfterAna();
    sdk.logIn.mockRejectedValueOnce(offline);

    await nextProcess('beto');

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    await expect(getPendingLinkUid()).resolves.toBe('beto');
    await nextProcess('beto');
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it.each([
    ['nadie (cerro sesion)', null],
    ['otra cuenta', 'carla'],
  ])(
    'en el arranque siguiente con %s en sesion NO se reintenta',
    async (_label, early) => {
      await betoFailsAfterAna();

      await nextProcess(early);

      expect(sdk.logIn).not.toHaveBeenCalledWith('beto');
      if (early === null) {
        expect(sdk.logIn).not.toHaveBeenCalled();
        await expect(getPendingLinkUid()).resolves.toBe('beto');
      } else {
        // R9-135 P1 (S202): el SDK sigue en ana y en sesion esta carla: se
        // enlaza a carla (antes, ningun logIn), y su logIn, que sale bien,
        // borra el pendiente de beto como cualquier logIn logrado.
        expect(sdk.logIn.mock.calls).toEqual([[early]]);
        await expect(getPendingLinkUid()).resolves.toBeNull();
      }
    },
  );

  it('un logIn que sale bien borra el pendiente: ya no hay nada que reintentar', async () => {
    await betoFailsAfterAna();

    await linkUser('carla');
    await expect(getPendingLinkUid()).resolves.toBeNull();
    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await purchaseUnlock(pkg);

    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['carla']]);
  });

  // R9-582 y R9-589 — el pendiente se reintenta solo para la cuenta en sesion,
  // mirada al reintentar. La sesion cambia aqui sin pasar por el cierre de
  // sesion de AuthContext (que ademas borra el pendiente): asi se mide la
  // guarda sola. El mock afirma LLAMADAS, no de quien quedan las compras.
  describe('R9-582 — solo para la cuenta en sesion', () => {
    it.each([
      ['otra cuenta', 'carla'],
      ['un anonimo', null],
    ])(
      'con %s en sesion, comprar NO reintenta el pendiente',
      async (_label, session) => {
        await betoFailsAfterAna();
        setSessionAccount(session);

        sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
        await purchaseUnlock(pkg);

        expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]);
        await expect(getPendingLinkUid()).resolves.toBe('beto');
      },
    );

    it.each([
      ['otra cuenta', 'carla'],
      ['un anonimo', null],
    ])(
      'con %s en sesion, restaurar NO reintenta el pendiente',
      async (_label, session) => {
        await betoFailsAfterAna();
        setSessionAccount(session);

        await restore();

        expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]);
        await expect(getPendingLinkUid()).resolves.toBe('beto');
      },
    );

    it('R9-589 — si la sesion cambia mientras initialize() espera a getCustomerInfo, no reintenta a la que salio', async () => {
      await betoFailsAfterAna();
      __resetForTests();
      sdk.logIn.mockClear();
      __setApiKeyForTests('test-key');
      // El arranque en frio: Firebase avisa a beto antes de initialize().
      await linkUser('beto');
      let answer: (info: unknown) => void = () => {};
      sdk.getCustomerInfo.mockImplementationOnce(
        () => new Promise(resolve => (answer = resolve)),
      );
      const started = initialize();
      await new Promise(r => setImmediate(r));
      // Beto sale y entra carla mientras tanto.
      setSessionAccount('carla');
      answer({entitlements: {active: {}, all: {}}});
      await started;

      expect(sdk.logIn).not.toHaveBeenCalledWith('beto');
      // R9-135 P1 (S202): la cuenta en sesion al terminar es carla, con el
      // SDK en ana: se la enlaza (antes, ningun logIn y el pendiente de beto
      // seguia anotado; el logIn logrado de carla lo borra).
      expect(sdk.logIn.mock.calls).toEqual([['carla']]);
      await expect(getPendingLinkUid()).resolves.toBeNull();
    });

    it('un logIn que falla cuando su cuenta ya salio de la sesion no se anota', async () => {
      sdk.logIn.mockResolvedValueOnce({customerInfo: active});
      await linkUser('ana');
      (
        Purchases as unknown as {__setAppUserID: (id: string) => void}
      ).__setAppUserID('ana');
      let reject: (err: unknown) => void = () => {};
      sdk.logIn.mockImplementationOnce(
        () => new Promise((_resolve, rej) => (reject = rej)),
      );
      const linking = linkUser('beto');
      await new Promise(r => setImmediate(r));
      // Beto cierra sesion con su logIn en vuelo; el rechazo llega despues.
      await forgetSessionAccount();
      reject(offline);
      await linking;

      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]);
      await expect(getPendingLinkUid()).resolves.toBeNull();
    });

    it('forgetSessionAccount borra el pendiente del disco', async () => {
      await betoFailsAfterAna();

      await forgetSessionAccount();

      await expect(getPendingLinkUid()).resolves.toBeNull();
    });
  });

  // R9-594 — el bloque que lee el pendiente del disco iba despues de
  // `await getCustomerInfo()`, en el mismo try: si esa llamada rechazaba, el
  // pendiente no se leia en todo el proceso (fila S3 de la 152: la compra y
  // «Restaurar» sin el logIn de la cuenta en sesion). El mock afirma LLAMADAS.
  describe('R9-594 — el getCustomerInfo del arranque rechaza', () => {
    /** El arranque siguiente, con el getCustomerInfo de initialize() rechazando. */
    async function nextProcessWithoutAnAnswer(
      earlyUid: string | null,
    ): Promise<void> {
      sdk.getCustomerInfo.mockRejectedValueOnce(offline);
      const readsBefore = sdk.getCustomerInfo.mock.results.length;
      await nextProcess(earlyUid);
      // CONTROL: el rechazo fue el del (primer) getCustomerInfo de ESTE
      // arranque (R9-135 P1, S202: puede seguirle la lectura antes de enlazar).
      await expect(
        sdk.getCustomerInfo.mock.results[readsBefore]?.value,
      ).rejects.toEqual(offline);
    }

    it('fila S3: el pendiente se lee igual, y la compra lo reintenta antes de cobrar', async () => {
      await betoFailsAfterAna();
      // Sin red: el reintento del arranque tambien falla.
      sdk.logIn.mockRejectedValueOnce(offline);

      await nextProcessWithoutAnAnswer('beto');

      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      await expect(getPendingLinkUid()).resolves.toBe('beto');

      sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

      expect(sdk.logIn.mock.calls).toEqual([['beto'], ['beto']]);
      expect(sdk.logIn.mock.invocationCallOrder[1]).toBeLessThan(
        sdk.purchasePackage.mock.invocationCallOrder[0],
      );
      await expect(getPendingLinkUid()).resolves.toBeNull();
    });

    it('fila S3: «Restaurar» tambien lo reintenta antes de ir a la tienda', async () => {
      await betoFailsAfterAna();
      sdk.logIn.mockRejectedValueOnce(offline);
      await nextProcessWithoutAnAnswer('beto');

      await restore();

      expect(sdk.logIn.mock.calls).toEqual([['beto'], ['beto']]);
      expect(sdk.logIn.mock.invocationCallOrder[1]).toBeLessThan(
        sdk.restorePurchases.mock.invocationCallOrder[0],
      );
    });

    it('si el reintento del arranque sale bien, lo que se ve pasa a ser lo de la cuenta en sesion', async () => {
      await betoFailsAfterAna();
      await expect(getCachedEntitlement()).resolves.toBe(true);

      await nextProcessWithoutAnAnswer('beto');

      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      await expect(getPendingLinkUid()).resolves.toBeNull();
      // La primera respuesta del proceso es la del logIn de beto (sin ofrenda).
      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
    });

    it('R9-589 — la sesion se mira al reintentar: si cambio mientras getCustomerInfo estaba en vuelo, no reintenta a la que salio', async () => {
      await betoFailsAfterAna();
      __resetForTests();
      sdk.logIn.mockClear();
      __setApiKeyForTests('test-key');
      await linkUser('beto');
      let fail: (err: unknown) => void = () => {};
      sdk.getCustomerInfo.mockImplementationOnce(
        () => new Promise((_resolve, reject) => (fail = reject)),
      );
      const started = initialize();
      await new Promise(r => setImmediate(r));
      // Beto sale y entra carla mientras tanto.
      setSessionAccount('carla');
      fail(offline);
      await started;

      expect(sdk.logIn).not.toHaveBeenCalledWith('beto');
      // R9-135 P1 (S202): carla, con el SDK en ana (otra cuenta: sin lectura
      // previa), se enlaza aunque la lectura haya caido; antes, ningun logIn.
      expect(sdk.logIn.mock.calls).toEqual([['carla']]);
      await expect(getPendingLinkUid()).resolves.toBeNull();
    });

    it.each([
      ['nadie (cerro sesion)', null],
      ['otra cuenta', 'carla'],
    ])('con %s en sesion NO se reintenta', async (_label, early) => {
      await betoFailsAfterAna();

      await nextProcessWithoutAnAnswer(early);

      expect(sdk.logIn).not.toHaveBeenCalledWith('beto');
      // R9-135 P1 (S202): con carla en sesion y el SDK en ana, se enlaza a
      // carla (antes, ningun logIn); con nadie, nada, como antes.
      const linked = early === null ? [] : [[early]];
      expect(sdk.logIn.mock.calls).toEqual(linked);
      await expect(getPendingLinkUid()).resolves.toBe(
        early === null ? 'beto' : null,
      );
      sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
      await purchaseUnlock(pkg);
      expect(sdk.logIn.mock.calls).toEqual(linked);
    });

    // Antes: «El limite de R9-135 (abierto): sin nada anotado, no se enlaza a
    // nadie» y la prueba «…NO se enlaza». R9-135 P1 (S202): se enlaza al
    // terminar initialize(); con el SDK en un anonimo y la primera lectura
    // caida, despues de leer otra vez (para que la opcion B sepa si el
    // anonimo tenia los extras).
    it('sin nada pendiente, la cuenta que llego antes de initialize() se enlaza al terminar, tras leer otra vez', async () => {
      await nextProcessWithoutAnAnswer('ana');

      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      expect(sdk.getCustomerInfo.mock.invocationCallOrder.at(-1)).toBeLessThan(
        sdk.logIn.mock.invocationCallOrder[0],
      );
      sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
      await purchaseUnlock(pkg);
      await restore();

      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      // Solo las de initialize(), una por proceso (R9-135 N); ninguna mas.
      expect(sdk.isAnonymous).toHaveBeenCalledTimes(2);
    });
  });

  describe('lo que NO se reintenta (espera la medicion en vivo)', () => {
    it('un logIn que falla con RevenueCat en su id ANONIMO no queda pendiente', async () => {
      sdk.logIn.mockRejectedValueOnce(offline);
      await linkUser('ana');

      await expect(getPendingLinkUid()).resolves.toBeNull();
      sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
      await purchaseUnlock(pkg);
      await restore();
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);

      await nextProcess('ana');
      // R9-135 P1 (S202): en el arranque siguiente no lo reintenta el
      // pendiente (sigue sin anotarse): lo enlaza initialize() al terminar,
      // como a toda cuenta en sesion. Antes, ningun logIn.
      await expect(getPendingLinkUid()).resolves.toBeNull();
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    });

    // Antes: «…sin nada pendiente NO se enlaza al terminar» (ningun logIn).
    it('R9-135 P1 (S202) — una cuenta que llega antes de initialize() sin nada pendiente se enlaza al terminar', async () => {
      await nextProcess('ana');

      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      // Solo las de initialize(), una por proceso (R9-135 N); ninguna mas.
      expect(sdk.isAnonymous).toHaveBeenCalledTimes(2);
    });

    it('si el SDK no sabe decir si esta en un id anonimo, no se anota nada', async () => {
      sdk.logIn.mockResolvedValueOnce({customerInfo: active});
      await linkUser('ana');
      sdk.isAnonymous.mockRejectedValueOnce(new Error('no configurado'));
      sdk.logIn.mockRejectedValueOnce(offline);
      await linkUser('beto');

      await expect(getPendingLinkUid()).resolves.toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// R9-584 — lo que logInAs hace DESPUES de un logIn que sale bien: borra el
// pendiente y despues procesa la respuesta, dentro de su propio try/catch. En
// el codigo de hoy lo unico de ese tramo que puede lanzar es procesar una
// respuesta ilegible (aqui, un customerInfo sin `entitlements`): la cache y
// los listeners ya atajan lo suyo. El mock no modela clientes: se afirman
// LLAMADAS, el disco y el resultado de la compra.
// ---------------------------------------------------------------------------
describe('R9-584 — logInAs tras un logIn que sale bien', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    purchasePackage: jest.Mock;
    __reset: () => void;
    __setAppUserID: (id: string) => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const pkg = {identifier: 'o1'} as never;
  const offline = {code: '10', message: 'network'};
  const unreadable = {customerInfo: {}};

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
  });

  /** Ana esta enlazada; entra Beto, su logIn falla y queda anotado. */
  async function betoPending(): Promise<void> {
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    await linkUser('ana');
    sdk.__setAppUserID('ana');
    sdk.logIn.mockRejectedValueOnce(offline);
    await linkUser('beto');
    await expect(getPendingLinkUid()).resolves.toBe('beto');
  }

  it('una respuesta ilegible del reintento no tumba la compra que lo pidio', async () => {
    await betoPending();
    sdk.logIn.mockResolvedValueOnce(unreadable);
    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['beto']]);
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('el pendiente se borra ANTES de procesar la respuesta: una ilegible no lo deja para la compra siguiente', async () => {
    await betoPending();
    sdk.logIn.mockResolvedValueOnce(unreadable);
    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await purchaseUnlock(pkg);

    // RevenueCat ya respondio por Beto: no queda nada que reintentar.
    await expect(getPendingLinkUid()).resolves.toBeNull();
    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: active});
    await purchaseUnlock(pkg);
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['beto']]);
  });
});

// ---------------------------------------------------------------------------
// R9-580 — una cuenta nacida del anonimo por linkWithCredential (sin evento de
// Firebase) se enlaza solo si RevenueCat NO esta en un `$RCAnonymousID`. El
// mock no modela clientes: estas pruebas afirman LLAMADAS, no de quien quedan
// las compras, y el id del SDK se dice a mano (__setAppUserID).
// ---------------------------------------------------------------------------
describe('R9-580 — linkUpgradedUser', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    isAnonymous: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
  });
  afterEach(async () => {
    __resetForTests();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  it('con RevenueCat en la cuenta que salio, enlaza la cuenta nueva', async () => {
    sdk.__setAppUserID('ana');
    await linkUpgradedUser('anon-nuevo');
    expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo']]);
  });

  // Antes: «con RevenueCat en su id anonimo, no enlaza (espera la medicion en
  // vivo)», sin ningun logIn. R9-135 P2 (S202): la 194f midio N y la opcion B
  // devuelve lo del anonimo; con lo del anonimo ya leido, se enlaza.
  it('R9-135 P2 — con RevenueCat en su id anonimo, enlaza (lo del anonimo ya se leyo)', async () => {
    sdk.__setAppUserID('$RCAnonymousID:0123456789abcdef0123456789abcdef');
    await linkUpgradedUser('anon-nuevo');
    // La de initialize() (R9-135 N) y la de linkUpgradedUser.
    expect(sdk.isAnonymous).toHaveBeenCalledTimes(2);
    expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo']]);
  });

  it('si el SDK no sabe decir si esta en un id anonimo, no enlaza', async () => {
    sdk.__setAppUserID('ana');
    sdk.isAnonymous.mockRejectedValueOnce(new Error('no configurado'));
    await linkUpgradedUser('anon-nuevo');
    expect(sdk.logIn).not.toHaveBeenCalled();
  });

  it('sin configurar, no enlaza', async () => {
    __resetForTests();
    sdk.isAnonymous.mockClear(); // la del initialize() del beforeEach (R9-135 N)
    __setApiKeyForTests('test-key');
    sdk.__setAppUserID('ana');
    await linkUpgradedUser('anon-nuevo');
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.isAnonymous).not.toHaveBeenCalled();
  });

  it('si el ultimo logIn pedido ya es ese uid (un evento llego a linkUser), no lo repite', async () => {
    await linkUser('anon-nuevo');
    await linkUpgradedUser('anon-nuevo');
    expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo']]);
  });

  it('si su logIn falla, queda pendiente y se reintenta antes de comprar', async () => {
    sdk.__setAppUserID('ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUpgradedUser('anon-nuevo');
    await expect(getPendingLinkUid()).resolves.toBe('anon-nuevo');
    await purchaseUnlock({identifier: 'o1'} as never);
    expect(sdk.logIn.mock.calls).toEqual([['anon-nuevo'], ['anon-nuevo']]);
  });
});

// ---------------------------------------------------------------------------
// R9-581 — un rechazo de logIn que llega DESPUES de que otro logIn ya se pidio
// no anota nada: la nota lleva el orden del pedido.
// ---------------------------------------------------------------------------
describe('R9-581 — un rechazo tardio no anota a una cuenta que ya no es la ultima', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
  });
  afterEach(async () => {
    __resetForTests();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  it('beto en vuelo; carla entra y resuelve; despues rechaza beto: nada pendiente, y la compra no hace logIn', async () => {
    sdk.__setAppUserID('ana');
    let rejectBeto!: (e: unknown) => void;
    sdk.logIn.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rejectBeto = rej;
        }),
    );
    const beto = linkUser('beto');
    await linkUser('carla');
    sdk.__setAppUserID('carla');
    rejectBeto({code: '10', message: 'network'});
    await beto;

    await expect(getPendingLinkUid()).resolves.toBeNull();
    await purchaseUnlock({identifier: 'o1'} as never);
    expect(sdk.logIn.mock.calls).toEqual([['beto'], ['carla']]);
  });

  it('control: el rechazo del ultimo pedido si se anota', async () => {
    sdk.__setAppUserID('ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUser('beto');
    await expect(getPendingLinkUid()).resolves.toBe('beto');
  });
});

// R9-655 — the sheets hold their one-call guard until the call returns
// (R9-576): a store call that never returned left them on «Procesando…» until
// the app restarted. Every call that shows no store screen has a deadline; the
// purchase itself (the store's payment screen) does not.
describe('R9-655 — store calls without a store screen have a deadline', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive = {entitlements: {active: {}, all: {}}};
  const pkg = {identifier: 'o1'} as never;
  const never = () => new Promise<never>(() => {});

  /** Settles `p` into a box, so a hang reads as `undefined`. */
  function track<T>(p: Promise<T>): {value?: T} {
    const box: {value?: T} = {};
    void p.then(v => (box.value = v));
    return box;
  }

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('a restore that never returns: error at the deadline, not «Procesando…» forever', async () => {
    sdk.restorePurchases.mockImplementationOnce(never);
    const outcome = track(restore());
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
    expect(outcome.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome.value).toEqual({status: 'error'});
  });

  it('a restore answered after the deadline still unlocks (the late answer is applied)', async () => {
    let answer: (info: unknown) => void = () => undefined;
    sdk.restorePurchases.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    const seen: boolean[] = [];
    onEntitlementChange(v => seen.push(v));
    const outcome = track(restore());
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
    expect(outcome.value).toEqual({status: 'error'});
    answer(active);
    await jest.advanceTimersByTimeAsync(0);
    expect(getLastKnownEntitlement()).toBe(true);
    expect(seen.at(-1)).toBe(true);
  });

  it('charged, and the confirming re-read never returns: notActivated at the deadline', async () => {
    sdk.purchasePackage.mockResolvedValueOnce({customerInfo: inactive});
    sdk.getCustomerInfo.mockImplementationOnce(never);
    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
    expect(outcome.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome.value).toEqual({status: 'notActivated'});
  });

  it('a pending link retry that never returns: error before any charge', async () => {
    // Ana is linked; Beto signs in and his logIn fails: Beto is pending.
    sdk.logIn.mockResolvedValueOnce({customerInfo: active});
    await linkUser('ana');
    sdk.__setAppUserID('ana');
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUser('beto');
    await expect(getPendingLinkUid()).resolves.toBe('beto');
    // The retry before the purchase hangs.
    sdk.logIn.mockImplementationOnce(never);
    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
    expect(outcome.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome.value).toEqual({status: 'error', message: 'Timed out'});
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('CONTROL: the purchase itself (the store screen) has no deadline', async () => {
    sdk.purchasePackage.mockImplementationOnce(
      () =>
        new Promise(res =>
          setTimeout(
            () => res({customerInfo: active}),
            STORE_CALL_TIMEOUT_MS * 10,
          ),
        ),
    );
    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS * 10 - 1);
    expect(outcome.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome.value).toEqual({status: 'success'});
  });
});

// ---------------------------------------------------------------------------
// R9-593 — una compra con el logIn de la cuenta en sesion todavia en vuelo
// quedaba en la cuenta anterior, aunque ese logIn saliera bien: en el SDK real
// el recibo lleva el usuario en que el SDK esta cuando la tienda informa la
// compra, y logIn cambia de usuario solo cuando vuelve su respuesta de exito.
// Comprar y restaurar ESPERAN ese logIn. El mock no modela clientes: aqui el
// logIn retenido cambia el id del SDK solo al resolver (como el real), y la
// tienda anota en que id estaba el SDK AL COBRAR. Ninguna prueba pide un logIn
// que el codigo no hubiera pedido ya (R9-135 sigue abierto).
// ---------------------------------------------------------------------------
describe('R9-593 — comprar y restaurar esperan el logIn en vuelo de la cuenta en sesion', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    isAnonymous: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive = {entitlements: {active: {}, all: {}}};
  const pkg = {identifier: 'o1'} as never;
  const offline = {code: '10', message: 'network'};
  const ANONYMOUS_ID = '$RCAnonymousID:mock';
  const flush = () => new Promise(r => setImmediate(r));

  /**
   * El proximo logIn queda EN VUELO hasta `ok()` o `fail()`. El SDK cambia de
   * usuario solo cuando vuelve la respuesta de exito.
   */
  function holdNextLogIn(): {ok: () => void; fail: () => void} {
    let release: (ok: boolean) => void = () => {};
    sdk.logIn.mockImplementationOnce(
      (uid: string) =>
        new Promise((resolve, reject) => {
          release = ok => {
            if (!ok) return reject(offline);
            sdk.__setAppUserID(uid);
            resolve({customerInfo: inactive});
          };
        }),
    );
    return {ok: () => release(true), fail: () => release(false)};
  }

  /** En que id estaba el SDK cada vez que la tienda cobro. */
  let chargedTo: string[] = [];
  function storeCharges(): void {
    sdk.purchasePackage.mockImplementation(async () => {
      chargedTo.push(await Purchases.getAppUserID());
      return {customerInfo: active};
    });
  }

  /** CONTROL de la carrera: el logIn se pidio y sigue en vuelo. */
  async function expectInFlight(
    calls: string[][],
    sdkStillOn: string,
  ): Promise<void> {
    expect(sdk.logIn.mock.calls).toEqual(calls);
    await expect(Purchases.getAppUserID()).resolves.toBe(sdkStillOn);
  }

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    chargedTo = [];
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
  });
  afterEach(async () => {
    __resetForTests();
    sdk.__reset();
    await setPendingLinkUid(null);
  });

  it('fila P0: carla entra con su logIn en vuelo y compra; el cobro espera y va a carla', async () => {
    await linkUser('ana');
    const carla = holdNextLogIn();
    // El listener de AuthContext no espera a linkUser.
    const linking = linkUser('carla');
    storeCharges();

    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['ana'], ['carla']], 'ana');
    carla.ok();

    await expect(buying).resolves.toEqual({status: 'success'});
    await linking;
    expect(chargedTo).toEqual(['carla']);
    // Ningun logIn de mas, ni nada anotado.
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
    await expect(getPendingLinkUid()).resolves.toBeNull();
    // Y con el logIn ya de vuelta, la compra siguiente no espera nada.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(chargedTo).toEqual(['carla', 'carla']);
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
  });

  it('fila P0f: el logIn en vuelo falla con RevenueCat en ana: queda anotada, se reintenta, y el cobro va a carla', async () => {
    await linkUser('ana');
    const carla = holdNextLogIn();
    const linking = linkUser('carla');
    storeCharges();

    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['ana'], ['carla']], 'ana');
    carla.fail();

    await expect(buying).resolves.toEqual({status: 'success'});
    await linking;
    expect(chargedTo).toEqual(['carla']);
    // El camino de hoy del logIn fallido: anotada, y UN reintento antes de cobrar.
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla'], ['carla']]);
    expect(sdk.logIn.mock.invocationCallOrder[2]).toBeLessThan(
      sdk.purchasePackage.mock.invocationCallOrder[0],
    );
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  // UNA sola regla (decidido en la 192c): mientras el logIn de la cuenta en
  // sesion no haya salido bien, no se cobra ni se restaura; `error`, y el
  // usuario reintenta. Antes, un reintento que fallaba seguia a la tienda, y
  // la compra quedaba en la cuenta en que RevenueCat seguia (ana).
  it('fila P0f sin red: el reintento tambien falla: error SIN cobrar, carla sigue anotada, y el intento siguiente cobra a carla', async () => {
    await linkUser('ana');
    const carla = holdNextLogIn();
    sdk.logIn.mockRejectedValueOnce(offline);
    const linking = linkUser('carla');
    storeCharges();

    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['ana'], ['carla']], 'ana');
    carla.fail();

    await expect(buying).resolves.toEqual({
      status: 'error',
      message: 'Account link failed',
    });
    await linking;
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla'], ['carla']]);
    expect(chargedTo).toEqual([]);
    await expect(getPendingLinkUid()).resolves.toBe('carla');

    // Vuelve la red: el usuario reintenta, y el pendiente se resuelve antes.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(chargedTo).toEqual(['carla']);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  describe('la misma regla para el pendiente anotado (R9-135), sin ningun logIn en vuelo', () => {
    /** Ana enlazada; el logIn de carla fallo y quedo anotado; nada en vuelo. */
    async function carlaPending(): Promise<void> {
      await linkUser('ana');
      sdk.logIn.mockRejectedValueOnce(offline);
      await linkUser('carla');
      await expect(getPendingLinkUid()).resolves.toBe('carla');
    }

    it('comprar: el reintento falla: error SIN cobrar; no se compra a nombre de ana', async () => {
      await carlaPending();
      sdk.logIn.mockRejectedValueOnce(offline);
      storeCharges();

      await expect(purchaseUnlock(pkg)).resolves.toEqual({
        status: 'error',
        message: 'Account link failed',
      });

      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla'], ['carla']]);
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      await expect(getPendingLinkUid()).resolves.toBe('carla');
    });

    it('restaurar: el reintento falla: error SIN ir a la tienda; no se restaura sobre ana', async () => {
      await carlaPending();
      sdk.logIn.mockRejectedValueOnce(offline);

      await expect(restore()).resolves.toEqual({status: 'error'});

      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla'], ['carla']]);
      expect(sdk.restorePurchases).not.toHaveBeenCalled();
      await expect(getPendingLinkUid()).resolves.toBe('carla');
    });

    it('CONTROL: con el pendiente de OTRA cuenta (no la de la sesion) no hay nada que resolver: se cobra', async () => {
      await carlaPending();
      // Carla sale; el anonimo no reintenta nada (R9-582) y compra como hoy.
      setSessionAccount(null);
      storeCharges();

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
      expect(chargedTo).toEqual(['ana']);
    });
  });

  it('restaurar tambien espera: la tienda responde por la cuenta en sesion', async () => {
    await linkUser('ana');
    const carla = holdNextLogIn();
    const linking = linkUser('carla');
    const restoredFor: string[] = [];
    sdk.restorePurchases.mockImplementationOnce(async () => {
      restoredFor.push(await Purchases.getAppUserID());
      return inactive;
    });

    const restoring = restore();
    await flush();
    await expectInFlight([['ana'], ['carla']], 'ana');
    carla.ok();

    await expect(restoring).resolves.toEqual({status: 'notFound'});
    await linking;
    expect(restoredFor).toEqual(['carla']);
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
  });

  it('con RevenueCat en su id anonimo y el logIn en vuelo saliendo bien, el cobro va a la cuenta en sesion, sin un logIn de mas', async () => {
    const ana = holdNextLogIn();
    const linking = linkUser('ana');
    storeCharges();

    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['ana']], ANONYMOUS_ID);
    ana.ok();

    await expect(buying).resolves.toEqual({status: 'success'});
    await linking;
    expect(chargedTo).toEqual(['ana']);
    expect(sdk.logIn.mock.calls).toEqual([['ana']]);
  });

  it('si la sesion cambia durante la espera, espera tambien el logIn de la cuenta que entro', async () => {
    await linkUser('ana');
    const beto = holdNextLogIn();
    const linkingBeto = linkUser('beto');
    storeCharges();
    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['ana'], ['beto']], 'ana');
    // Beto sale y entra carla, con su logIn en vuelo, antes de que vuelva el de beto.
    const carla = holdNextLogIn();
    const linkingCarla = linkUser('carla');
    beto.ok();
    await flush();
    await expectInFlight([['ana'], ['beto'], ['carla']], 'beto');
    carla.ok();

    await expect(buying).resolves.toEqual({status: 'success'});
    await Promise.all([linkingBeto, linkingCarla]);
    expect(chargedTo).toEqual(['carla']);
    expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto'], ['carla']]);
  });

  it('el reintento del arranque (R9-135) en vuelo tambien se espera, y no se pide dos veces', async () => {
    await linkUser('ana');
    sdk.logIn.mockRejectedValueOnce(offline);
    await linkUser('beto');
    await expect(getPendingLinkUid()).resolves.toBe('beto');
    // El proceso siguiente: beto llega antes de initialize(), y el reintento
    // del arranque queda en vuelo.
    __resetForTests();
    sdk.logIn.mockClear();
    __setApiKeyForTests('test-key');
    await linkUser('beto');
    const beto = holdNextLogIn();
    const starting = initialize();
    await flush();
    storeCharges();

    const buying = purchaseUnlock(pkg);
    await flush();
    await expectInFlight([['beto']], 'ana');
    beto.ok();

    await expect(buying).resolves.toEqual({status: 'success'});
    await starting;
    expect(chargedTo).toEqual(['beto']);
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
  });

  describe('lo que NO cambia (el limite de R9-135, abierto)', () => {
    it('con RevenueCat en su id anonimo, el logIn en vuelo que falla NO se anota ni se reintenta: ese intento no cobra, y el siguiente compra como hoy', async () => {
      const ana = holdNextLogIn();
      const linking = linkUser('ana');
      storeCharges();

      const buying = purchaseUnlock(pkg);
      await flush();
      await expectInFlight([['ana']], ANONYMOUS_ID);
      ana.fail();

      // La compra que espero ese logIn no cobra (la regla unica)...
      await expect(buying).resolves.toEqual({
        status: 'error',
        message: 'Account link failed',
      });
      await linking;
      expect(chargedTo).toEqual([]);
      // ...y nada se anota ni se reintenta: el limite de R9-135.
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      await expect(getPendingLinkUid()).resolves.toBeNull();

      // El intento siguiente no tiene nada en vuelo ni anotado: compra, como
      // hoy, en el id anonimo de RevenueCat, y sin pedir ningun logIn.
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      await restore();
      expect(chargedTo).toEqual([ANONYMOUS_ID]);
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
    });

    it('el logIn en vuelo de una cuenta que ya NO esta en sesion no se espera', async () => {
      await linkUser('ana');
      const beto = holdNextLogIn();
      const linking = linkUser('beto');
      await flush();
      // Beto cierra sesion con su logIn en vuelo; compra el anonimo.
      await forgetSessionAccount();
      storeCharges();

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

      await expectInFlight([['ana'], ['beto']], 'ana');
      expect(chargedTo).toEqual(['ana']);
      beto.ok();
      await linking;
    });

    // Antes: «…: la cuenta que llego antes de initialize() sigue sin enlazar»,
    // y la compra iba al id anonimo. R9-135 P1 (S202): la enlaza initialize().
    it('sin ningun logIn en vuelo, comprar y restaurar no piden ninguno: la cuenta que llego antes de initialize() la enlazo initialize() (P1), y la compra va a ella', async () => {
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('ana');
      await initialize();
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      storeCharges();

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      await restore();

      expect(chargedTo).toEqual(['ana']);
      expect(sdk.logIn.mock.calls).toEqual([['ana']]);
      // Solo las de initialize(), una por proceso (R9-135 N); ninguna mas.
      expect(sdk.isAnonymous).toHaveBeenCalledTimes(2);
    });
  });

  describe('el plazo (el de R9-655)', () => {
    function track<T>(p: Promise<T>): {value?: T} {
      const box: {value?: T} = {};
      void p.then(v => (box.value = v));
      return box;
    }

    /** Ana enlazada; el logIn de carla queda en vuelo (se suelta a mano). */
    let carla: {ok: () => void; fail: () => void};
    beforeEach(async () => {
      await linkUser('ana');
      carla = holdNextLogIn();
      void linkUser('carla');
      await flush();
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });

    it('el logIn en vuelo no vuelve: la compra termina en error al plazo, sin cobrar; si vuelve tarde, tampoco cobra', async () => {
      storeCharges();
      const outcome = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
      expect(outcome.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(outcome.value).toEqual({status: 'error', message: 'Timed out'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      // El logIn vuelve despues del plazo: el intento vencido no cobra ni
      // pide nada mas.
      carla.ok();
      await jest.advanceTimersByTimeAsync(0);
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
      // Y el intento siguiente del usuario cobra a carla.
      const again = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(0);
      expect(again.value).toEqual({status: 'success'});
      expect(chargedTo).toEqual(['carla']);
    });

    it('el logIn en vuelo no vuelve: restaurar termina en error al plazo; si vuelve tarde, la tienda NO se llama a destiempo', async () => {
      const outcome = track(restore());
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
      expect(outcome.value).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(outcome.value).toEqual({status: 'error'});
      expect(sdk.restorePurchases).not.toHaveBeenCalled();

      carla.ok();
      await jest.advanceTimersByTimeAsync(0);
      // Nadie espera ya ese restore: no arranca solo (su respuesta se
      // aplicaria a quien este en sesion entonces).
      expect(sdk.restorePurchases).not.toHaveBeenCalled();
      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
    });

    it('el logIn en vuelo FALLA despues del plazo: queda anotado, y el intento vencido no pide el reintento por su cuenta', async () => {
      const outcome = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
      expect(outcome.value).toEqual({status: 'error', message: 'Timed out'});

      carla.fail();
      await jest.advanceTimersByTimeAsync(0);
      await expect(getPendingLinkUid()).resolves.toBe('carla');
      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla']]);
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    });

    it('el reintento del pendiente no vuelve (sonda P3 del revisor): restaurar da error al plazo, y restorePurchases NO arranca cuando el logIn vuelve tarde', async () => {
      // El logIn en vuelo de carla falla: queda anotada. Su reintento cuelga.
      let lateLogIn: (v: unknown) => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        () => new Promise(resolve => (lateLogIn = resolve)),
      );
      const outcome = track(restore());
      carla.fail();
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
      // CONTROL: el reintento se pidio y sigue en vuelo.
      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['carla'], ['carla']]);
      expect(outcome.value).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(outcome.value).toEqual({status: 'error'});

      lateLogIn({customerInfo: inactive});
      await jest.advanceTimersByTimeAsync(0);
      expect(sdk.restorePurchases).not.toHaveBeenCalled();
    });

    it('la espera NO gasta el plazo del restore: el logIn vuelve a los 20 s, la tienda responde 15 s despues, y la ofrenda restaurada se aplica', async () => {
      const restoredFor: string[] = [];
      sdk.restorePurchases.mockImplementationOnce(async () => {
        restoredFor.push(await Purchases.getAppUserID());
        await new Promise(resolve => setTimeout(resolve, 15_000));
        return active;
      });
      const seen: boolean[] = [];
      onEntitlementChange(v => seen.push(v));

      const outcome = track(restore());
      await jest.advanceTimersByTimeAsync(20_000);
      // CONTROL: 20 s esperando el logIn, y la tienda sin llamar.
      expect(outcome.value).toBeUndefined();
      expect(sdk.restorePurchases).not.toHaveBeenCalled();
      carla.ok();
      await jest.advanceTimersByTimeAsync(0);
      expect(restoredFor).toEqual(['carla']);
      // A los 30 s del toque (el plazo viejo, compartido) sigue viva...
      await jest.advanceTimersByTimeAsync(10_000);
      expect(outcome.value).toBeUndefined();
      // ...y a los 35 s la tienda responde: restaurada, y aplicada.
      await jest.advanceTimersByTimeAsync(5_000);
      expect(outcome.value).toEqual({status: 'restored'});
      expect(getLastKnownEntitlement()).toBe(true);
      expect(seen.at(-1)).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// R9-655 (revisor D de la 192c, MEDIDO) — el plazo de «Restaurar» suelta la
// guarda de la hoja (R9-576) con restorePurchases todavia viva en la tienda:
// la hoja vuelve a mostrar los niveles, y un toque llamaba a purchasePackage al
// lado de ese restore. Antes de R9-655 la guarda no se soltaba. La compra
// espera, con plazo, el restore vivo antes de cobrar.
// ---------------------------------------------------------------------------
describe('R9-655 — con un restore vencido y todavia vivo, la compra no cobra a su lado', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
    __reset: () => void;
  };
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive = {entitlements: {active: {}, all: {}}};
  const pkg = {identifier: 'o1'} as never;
  function track<T>(p: Promise<T>): {value?: T} {
    const box: {value?: T} = {};
    void p.then(v => (box.value = v));
    return box;
  }

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
    await initialize();
    sdk.purchasePackage.mockResolvedValue({customerInfo: active});
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  /**
   * «Restaurar» no vuelve: a los 30 s la hoja recibe `error` y suelta su
   * guarda. CONTROL: restorePurchases se pidio y sigue viva (`alive()`).
   */
  async function restoreTimedOutAndAlive(): Promise<{
    answer: (info: unknown) => void;
    reject: (err: unknown) => void;
    alive: () => boolean;
  }> {
    let answer: (info: unknown) => void = () => undefined;
    let reject: (err: unknown) => void = () => undefined;
    let alive = true;
    sdk.restorePurchases.mockImplementationOnce(() =>
      new Promise((res, rej) => {
        answer = res;
        reject = rej;
      }).finally(() => (alive = false)),
    );
    const restoring = track(restore());
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
    expect(restoring.value).toEqual({status: 'error'});
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
    expect(alive).toBe(true);
    return {answer, reject, alive: () => alive};
  }

  it('un toque en un nivel con el restore vivo: no cobra mientras siga vivo, y al plazo da error sin cobrar', async () => {
    const live = await restoreTimedOutAndAlive();

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
    expect(outcome.value).toBeUndefined();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome.value).toEqual({status: 'error', message: 'Timed out'});
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    // CONTROL: el restore seguia vivo todo ese tiempo.
    expect(live.alive()).toBe(true);

    // Si el restore responde despues, el intento vencido tampoco cobra.
    live.answer(inactive);
    await jest.advanceTimersByTimeAsync(0);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('el intento vencido no pide nada mas cuando el restore responde tarde (ni el reintento de un pendiente)', async () => {
    await linkUser('ana');
    const live = await restoreTimedOutAndAlive();
    // Con el restore vivo entra carla y su logIn falla: queda anotada.
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUser('carla');
    await expect(getPendingLinkUid()).resolves.toBe('carla');

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
    expect(outcome.value).toEqual({status: 'error', message: 'Timed out'});
    sdk.logIn.mockClear();
    live.answer(inactive);
    await jest.advanceTimersByTimeAsync(0);

    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('el restore vivo responde SIN ofrenda mientras la compra espera: recien entonces cobra, una vez', async () => {
    const live = await restoreTimedOutAndAlive();

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(live.alive()).toBe(true);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    live.answer(inactive);
    await jest.advanceTimersByTimeAsync(0);

    expect(outcome.value).toEqual({status: 'success'});
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('el restore vivo RECHAZA mientras la compra espera: la compra sigue y cobra', async () => {
    const live = await restoreTimedOutAndAlive();

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    live.reject({code: '10', message: 'network'});
    await jest.advanceTimersByTimeAsync(0);

    expect(outcome.value).toEqual({status: 'success'});
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('el restore vivo responde CON la ofrenda mientras la compra espera: no se cobra otra vez (alreadyOwned)', async () => {
    const live = await restoreTimedOutAndAlive();

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(live.alive()).toBe(true);
    live.answer(active);
    await jest.advanceTimersByTimeAsync(0);

    // La respuesta tardia desbloqueo los extras: cobrar ahora seria pagar dos
    // veces. `alreadyOwned` es lo que la hoja ya sabe tratar (restaura y lo dice).
    expect(getLastKnownEntitlement()).toBe(true);
    expect(outcome.value).toEqual({status: 'alreadyOwned'});
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it('CONTROL: un restore que ya respondio no frena nada, aunque no haya ofrenda', async () => {
    sdk.restorePurchases.mockResolvedValueOnce(inactive);
    const restoring = track(restore());
    await jest.advanceTimersByTimeAsync(0);
    expect(restoring.value).toEqual({status: 'notFound'});

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(0);

    expect(outcome.value).toEqual({status: 'success'});
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('CONTROL: con los extras ya activos y ningun restore vivo, comprar sigue yendo a la tienda (como hoy)', async () => {
    sdk.restorePurchases.mockResolvedValueOnce(active);
    const restoring = track(restore());
    await jest.advanceTimersByTimeAsync(0);
    expect(restoring.value).toEqual({status: 'restored'});

    const outcome = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(0);

    expect(outcome.value).toEqual({status: 'success'});
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
  });

  // Carril 26b, N2 — «vivo» es la llamada a la tienda y su respuesta
  // aplicada, no la lectura de la oferta que viene después (R9-585). Con un
  // getOfferings que no vuelve, un restore YA contestado seguía contando
  // como vivo: cada compra esperaba sus 30 s y daba `error`, hasta reiniciar.
  // Le pasaba a quien tiene en la tienda solo donaciones o un producto ajeno
  // (los de la lista fija se contestan sin pedir la oferta).
  describe('un restore que ya contestó no sigue «vivo» por la lectura de la oferta', () => {
    const never = () => new Promise<never>(() => {});
    const getOfferings = (Purchases as unknown as {getOfferings: jest.Mock})
      .getOfferings;

    it.each([
      ['solo donaciones', 'donacion_1'],
      ['un producto ajeno', 'otro_producto'],
    ])(
      'la tienda contestó (%s) y getOfferings no vuelve: la compra no espera ni da error; cobra una vez',
      async (_label, product) => {
        getOfferings.mockImplementationOnce(never);
        sdk.restorePurchases.mockResolvedValueOnce({
          ...inactive,
          nonSubscriptionTransactions: [
            {
              transactionIdentifier: 'tx-1',
              productIdentifier: product,
              purchaseDate: '2026-11-28T00:00:00Z',
            },
          ],
        });
        const restoring = track(restore());
        await jest.advanceTimersByTimeAsync(0);
        // CONTROL: la tienda ya contestó y restore() sigue en la oferta.
        expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
        expect(getOfferings).toHaveBeenCalledTimes(1);
        expect(restoring.value).toBeUndefined();

        const outcome = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(0);
        expect(outcome.value).toEqual({status: 'success'});
        expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);

        // El plazo de restore() no cambia: sin la oferta no hay respuesta.
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
        expect(restoring.value).toEqual({status: 'error'});
        const again = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(0);
        expect(again.value).toEqual({status: 'success'});
      },
    );

    it('CONTROL: sigue vivo hasta que su respuesta queda APLICADA (la caché escrita y el aviso dado), no solo recibida', async () => {
      const live = await restoreTimedOutAndAlive();
      const seen: boolean[] = [];
      onEntitlementChange(v => seen.push(v));
      // La escritura de la caché, retenida: la respuesta a medio aplicar.
      let written: () => void = () => undefined;
      (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce(
        () => new Promise<void>(res => (written = res)),
      );
      const outcome = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(5_000);
      live.answer(active);
      await jest.advanceTimersByTimeAsync(0);

      // La tienda ya contestó, y la compra todavía espera.
      expect(live.alive()).toBe(false);
      expect(seen).toEqual([]);
      expect(outcome.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      written();
      await jest.advanceTimersByTimeAsync(0);
      expect(seen).toEqual([true]);
      expect(outcome.value).toEqual({status: 'alreadyOwned'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    });
  });
});

// Carril 26b, N1 — la ventana del arranque. initialize() pone `configured`
// antes de esperar su primer getCustomerInfo(), y el pendiente del disco se
// leia recien despues: en ese hueco una compra o un «Restaurar» de la cuenta
// en sesion (con su enlace pendiente en disco) iban a la tienda con
// RevenueCat todavia en la cuenta anterior. La politica es la de R9-593 (sin
// el enlace de la cuenta en sesion resuelto no se cobra ni se restaura); lo
// que faltaba era SABER del pendiente sin esperar a esa llamada.
describe('R9-594 — la ventana del arranque: comprar y restaurar leen el pendiente del disco sin esperar a getCustomerInfo', () => {
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    getAppUserID: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
    __setAppUserID: (id: string) => void;
    __reset: () => void;
  };
  const diskRead = SecureStore.getItemAsync as jest.Mock;
  const active = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive = {entitlements: {active: {}, all: {}}};
  const pkg = {identifier: 'o1'} as never;
  const pendingReads = () =>
    diskRead.mock.calls.filter(call => call[0] === PENDING_LINK_KEY).length;

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });

  /**
   * Arranque en frio: `stored` anotado en disco, `session` en sesion y el SDK
   * todavia en `ana`. initialize() queda en su getCustomerInfo(), que no
   * vuelve hasta `answer` (o nunca). CONTROL: nadie pidio un logIn todavia.
   */
  async function coldStartWithFirstReadOut(
    stored: string | null,
    session: string,
  ): Promise<{answer: (info: unknown) => void; init: Promise<void>}> {
    await setPendingLinkUid(stored);
    sdk.__setAppUserID('ana');
    let answer: (info: unknown) => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    // El listener de AuthContext, antes de que el SDK este configurado.
    setSessionAccount(session);
    await linkUser(session);
    const init = initialize();
    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
    expect(sdk.logIn).not.toHaveBeenCalled();
    return {answer, init};
  }
  /** En que id estaba el SDK cuando se llamo a la tienda. */
  function storeCalledAs(call: jest.Mock, result: unknown): () => string {
    let as = '(no se llamo a la tienda)';
    call.mockImplementationOnce(async () => {
      as = await sdk.getAppUserID();
      return result;
    });
    return () => as;
  }

  it('beto (pendiente en disco, en sesion) COMPRA con getCustomerInfo en vuelo: primero su logIn, y se cobra con el SDK en beto', async () => {
    const {answer, init} = await coldStartWithFirstReadOut('beto', 'beto');
    const chargedAs = storeCalledAs(sdk.purchasePackage, {
      customerInfo: active,
    });

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(chargedAs()).toBe('beto');
    await expect(getPendingLinkUid()).resolves.toBeNull();
    // initialize() termina despues: el pendiente ya no esta, no pide otro logIn.
    answer(active);
    await init;
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
  });

  it('beto RESTAURA con getCustomerInfo en vuelo: primero su logIn, y la tienda se pregunta con el SDK en beto', async () => {
    const {answer, init} = await coldStartWithFirstReadOut('beto', 'beto');
    const restoredAs = storeCalledAs(sdk.restorePurchases, active);

    await expect(restore()).resolves.toEqual({status: 'restored'});

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(restoredAs()).toBe('beto');
    answer(active);
    await init;
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
  });

  it('si ese reintento FALLA en la ventana: error, sin cobrar ni restaurar, y el pendiente sigue anotado', async () => {
    await coldStartWithFirstReadOut('beto', 'beto');
    sdk.logIn.mockRejectedValue({code: '10', message: 'network'});

    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'error',
      message: 'Account link failed',
    });
    await expect(restore()).resolves.toEqual({status: 'error'});

    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
    await expect(getPendingLinkUid()).resolves.toBe('beto');
  });

  // R9-888 (S214, parche C, decidido por Victor) — beto llego antes de
  // configurar y el SDK sigue en ana: hasta que initialize() ponga en vuelo
  // el enlace de beto, comprar y restaurar lo esperan dentro de su plazo.
  // Antes estas dos cobraban y restauraban como ana (lo que fijaba el bug).
  it('R9-888 — getCustomerInfo no vuelve NUNCA y no hay pendiente: la compra no va a la tienda como ana; a los 30 s, «Timed out», sin pedir ningun logIn', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      await coldStartWithFirstReadOut(null, 'beto');
      const bought: {value?: unknown} = {};
      void purchaseUnlock(pkg).then(v => (bought.value = v));

      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
      expect(bought.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      expect(bought.value).toEqual({status: 'error', message: 'Timed out'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(sdk.logIn).not.toHaveBeenCalled();
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('R9-888 — el pendiente del disco es de OTRA cuenta que la de la sesion, la lectura sin volver: ni compra ni restaura como ana; a los 30 s, «Timed out» y error, sin logIn', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      await coldStartWithFirstReadOut('carla', 'beto');
      const bought: {value?: unknown} = {};
      const restored: {value?: unknown} = {};
      void purchaseUnlock(pkg).then(v => (bought.value = v));
      void restore().then(v => (restored.value = v));

      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1);
      expect(bought.value).toBeUndefined();
      expect(restored.value).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);

      expect(bought.value).toEqual({status: 'error', message: 'Timed out'});
      expect(restored.value).toEqual({status: 'error'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(sdk.restorePurchases).not.toHaveBeenCalled();
      expect(sdk.logIn).not.toHaveBeenCalled();
      await expect(getPendingLinkUid()).resolves.toBe('carla');
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('el disco se lee UNA vez por proceso, compartida: la compra, el restore y el final de initialize() no lo releen', async () => {
    const {answer, init} = await coldStartWithFirstReadOut('beto', 'beto');
    const before = pendingReads();

    await purchaseUnlock(pkg);
    await restore();
    answer(inactive);
    await init;
    await purchaseUnlock(pkg);

    expect(pendingReads() - before).toBe(1);
  });

  it('initialize() conserva su regla: al final reintenta solo si el DISCO tenia un pendiente (uno anotado solo en memoria no se pide dos veces)', async () => {
    const {answer, init} = await coldStartWithFirstReadOut(null, 'beto');
    // En la ventana, el logIn de beto falla y se anota; el disco falla al guardar.
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(
      new Error('disk'),
    );
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUser('beto');
    await expect(getPendingLinkUid()).resolves.toBeNull();

    answer(inactive);
    await init;
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);

    // El anotado en memoria sigue valiendo: la compra lo reintenta.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'notActivated',
    });
    expect(sdk.logIn.mock.calls).toEqual([['beto'], ['beto']]);
  });

  it('un enlace anotado MIENTRAS la lectura del disco esta en vuelo no se pisa con lo viejo del disco', async () => {
    // En disco, un pendiente viejo de beto; en sesion, carla.
    await coldStartWithFirstReadOut('beto', 'carla');
    let release: (value: string | null) => void = () => undefined;
    diskRead.mockImplementationOnce(() => new Promise(res => (release = res)));
    const chargedAs = storeCalledAs(sdk.purchasePackage, {
      customerInfo: active,
    });
    const buying = purchaseUnlock(pkg);
    // Con esa lectura en vuelo, el logIn de carla falla y queda anotada.
    sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
    await linkUser('carla');
    await expect(getPendingLinkUid()).resolves.toBe('carla');
    release('beto');

    await expect(buying).resolves.toEqual({status: 'success'});
    // Se reintento a carla (la anotada despues), y se cobro con el SDK en ella.
    expect(sdk.logIn.mock.calls).toEqual([['carla'], ['carla']]);
    expect(chargedAs()).toBe('carla');
  });

  it('si el plazo vence con la lectura del disco todavia en vuelo, el intento vencido no pide nada mas', async () => {
    await coldStartWithFirstReadOut('beto', 'beto');
    let release: (value: string | null) => void = () => undefined;
    diskRead.mockImplementationOnce(() => new Promise(res => (release = res)));
    jest.useFakeTimers();
    try {
      let outcome: unknown;
      void purchaseUnlock(pkg).then(o => (outcome = o));
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
      expect(outcome).toEqual({status: 'error', message: 'Timed out'});
      release('beto');
      await jest.advanceTimersByTimeAsync(0);
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});

// Revisor H (S192d), fila 1 — la lectura del arranque es la foto del cliente
// en el que el SDK estaba AL PEDIRLA. Si un logIn contesta mientras esa
// lectura sigue en vuelo, la foto es mas vieja y puede ser de otro cliente:
// aplicarla despues pisaba lo de la cuenta que entro. Con la ventana del
// arranque cerrada (el logIn pendiente sale antes, desde la compra o el
// «Restaurar»), eso le apagaba los extras a quien acababa de restaurarlos.
// El mock no modela clientes: `world` los pone encima.
describe('R9-587 — la lectura del arranque no pisa a un logIn que contesto mientras estaba en vuelo', () => {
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
  const pkg = {identifier: 'o1'} as never;
  const logIns = () => sdk.logIn.mock.calls.map(call => call[0]);

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });

  /**
   * Arranque en frio con clientes: el SDK sigue en `ana`, `session` esta en
   * sesion y `pending` anotado en disco. La primera lectura de initialize()
   * queda en vuelo con la foto de `ana` al pedirla, hasta `answer()`.
   */
  async function coldStart(
    session: string,
    pending: string | null,
    customers: Record<string, Info>,
  ) {
    const w = {
      user: 'ana',
      customers: {...customers},
      charges: [] as string[],
      restoredAs: [] as string[],
    };
    const info = (id: string) => w.customers[id] ?? inactive;
    sdk.getAppUserID.mockImplementation(async () => w.user);
    sdk.isAnonymous.mockImplementation(async () => false);
    sdk.logIn.mockImplementation(async (uid: string) => {
      w.user = uid;
      return {customerInfo: info(uid)};
    });
    sdk.getCustomerInfo.mockImplementation(async () => info(w.user));
    sdk.purchasePackage.mockImplementation(async () => {
      w.charges.push(w.user);
      w.customers[w.user] = active;
      return {customerInfo: active};
    });
    sdk.restorePurchases.mockImplementation(async () => {
      w.restoredAs.push(w.user);
      return info(w.user);
    });
    await setPendingLinkUid(pending);
    let answer: () => void = () => undefined;
    sdk.getCustomerInfo.mockImplementationOnce(() => {
      const photo = info(w.user);
      return new Promise(res => (answer = () => res(photo)));
    });
    // El listener de AuthContext, antes de que el SDK este configurado.
    setSessionAccount(session);
    await linkUser(session);
    const seen: boolean[] = [];
    onEntitlementChange(v => seen.push(v));
    const init = initialize();
    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
    expect(sdk.logIn).not.toHaveBeenCalled();
    return {w, init, seen, answer: () => answer()};
  }

  it('beto (pendiente en disco, ya habia pagado) RESTAURA en la ventana; despues contesta la lectura con la foto de ana: sus extras siguen', async () => {
    const {w, init, answer} = await coldStart('beto', 'beto', {beto: active});

    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.restoredAs).toEqual(['beto']);
    expect(getLastKnownEntitlement()).toBe(true);

    answer();
    await init;
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
    expect(logIns()).toEqual(['beto']);
  });

  it('beto COMPRA en la ventana; despues contesta la lectura con la foto de ana (sin extras): lo comprado sigue a la vista', async () => {
    const {w, init, seen, answer} = await coldStart('beto', 'beto', {});

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);

    answer();
    await init;
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
    expect(seen).toEqual([false, true]);
  });

  it('ana tenia extras y beto no: el logIn de beto contesta en la ventana (por su «Restaurar»); la foto de ana no le presta los extras', async () => {
    const {init, seen, answer} = await coldStart('beto', 'beto', {
      ana: active,
    });

    await expect(restore()).resolves.toEqual({status: 'notFound'});

    answer();
    await init;
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getCachedEntitlement()).resolves.toBe(false);
    expect(seen).toEqual([false]);
  });

  it('la fila E1 de la sonda 148: beto ENTRA con la lectura en vuelo y su logIn contesta; la foto de ana (con extras) ya no gana', async () => {
    const {init, seen, answer} = await coldStart('carla', null, {ana: active});
    setSessionAccount('beto');
    await linkUser('beto');
    expect(logIns()).toEqual(['beto']);

    answer();
    await init;
    expect(getLastKnownEntitlement()).toBe(false);
    expect(seen).toEqual([false]);
  });

  it('CONTROL (R9-9) — un logIn PEDIDO en la ventana que FALLA no cuenta: la lectura del arranque se aplica y corrige la cache vieja', async () => {
    await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
    // ana, con su ofrenda revocada y la cache todavia en `true`.
    const {init, seen, answer} = await coldStart('ana', null, {});
    sdk.logIn.mockImplementation(async () => {
      throw {code: '10', message: 'network'};
    });
    await linkUser('ana');
    expect(logIns().length).toBeGreaterThan(0);

    answer();
    await init;
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getCachedEntitlement()).resolves.toBe(false);
    expect(seen).toEqual([false]);
  });

  it('CONTROL — si la lectura contesta ANTES de que ningun logIn conteste, se aplica como siempre, y el logIn del final la corrige', async () => {
    const {init, seen, answer} = await coldStart('beto', 'beto', {
      ana: active,
    });

    answer();
    await init;
    expect(logIns()).toEqual(['beto']);
    expect(seen).toEqual([true, false]);
    await expect(getCachedEntitlement()).resolves.toBe(false);
  });

  // Revisor H (S192d), fila 3 — la misma foto vieja, sin pendiente ni cambio
  // de cuenta (anterior a esta ola): ana compra, o restaura, con la lectura
  // del arranque en vuelo, y la lectura contesta despues con la foto de ANTES
  // de pagar: «Gracias», y los extras apagados. La compra y el restore que
  // contestaron tambien son una respuesta mas nueva que esa lectura.
  describe('una compra o un restore que contestaron tambien son mas nuevos que la lectura del arranque', () => {
    it('ana COMPRA con la lectura en vuelo; la lectura contesta con la foto de antes de pagar: lo comprado sigue a la vista', async () => {
      const {w, init, seen, answer} = await coldStart('ana', null, {});

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual(['ana']);
      expect(logIns()).toEqual([]);

      answer();
      await init;
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(seen).toEqual([true]);
    });

    it('ana RESTAURA con la lectura en vuelo (la tienda ya tiene su ofrenda); la foto de antes no apaga lo restaurado', async () => {
      const {w, init, seen, answer} = await coldStart('ana', null, {});
      // La foto de la lectura ya se tomo (sin extras); la tienda la tiene.
      w.customers.ana = active;

      await expect(restore()).resolves.toEqual({status: 'restored'});

      answer();
      await init;
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(seen).toEqual([true]);
    });

    it('CONTROL — sin compra ni restore en el medio, la lectura del arranque se aplica como hoy', async () => {
      const {init, seen, answer} = await coldStart('ana', null, {ana: active});

      answer();
      await init;
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(seen).toEqual([true]);
    });

    it('CONTROL — una compra CANCELADA en la ventana no cuenta: la lectura del arranque se aplica', async () => {
      const {init, seen, answer} = await coldStart('ana', null, {ana: active});
      sdk.purchasePackage.mockImplementationOnce(async () => {
        throw {code: '1', message: 'cancelled'};
      });

      await expect(purchaseUnlock(pkg)).resolves.toEqual({
        status: 'cancelled',
      });

      answer();
      await init;
      expect(getLastKnownEntitlement()).toBe(true);
      expect(seen).toEqual([true]);
    });

    it('CONTROL (R9-9) — un restore que FALLA en la ventana no cuenta: la lectura se aplica y corrige la cache vieja', async () => {
      await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
      const {init, seen, answer} = await coldStart('ana', null, {});
      sdk.restorePurchases.mockImplementationOnce(async () => {
        throw {code: '10', message: 'network'};
      });

      await expect(restore()).resolves.toEqual({status: 'error'});

      answer();
      await init;
      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
      expect(seen).toEqual([false]);
    });
  });
});

describe('R9-666 — la respuesta de un restore o de refreshEntitlement no se aplica si la cuenta cambio mientras estaba en vuelo', () => {
  type Info = {entitlements: {active: Record<string, unknown>; all: object}};
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    getOfferings: jest.Mock;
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
  const pkg = {identifier: 'o1'} as never;
  const T = STORE_CALL_TIMEOUT_MS;

  /**
   * Clientes modelados sobre el mock del SDK: en quien esta, que tiene cada
   * uno, a quien se cobro y a nombre de quien se pregunto. El SDK arranca en
   * `startAs` (lo recuerda de un proceso anterior).
   */
  function world(startAs: string, customers: Record<string, Info> = {}) {
    const w = {
      user: startAs,
      customers: {...customers},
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
      w.customers[w.user] = active;
      return {customerInfo: active};
    });
    sdk.restorePurchases.mockImplementation(async () => {
      w.restoredAs.push(w.user);
      return info(w.user);
    });
    return w;
  }
  /** La proxima llamada queda en vuelo hasta `answer(info)`. */
  function hold(fn: jest.Mock) {
    let answer: (info: Info) => void = () => undefined;
    fn.mockImplementationOnce(() => new Promise(res => (answer = res)));
    return (info: Info) => answer(info);
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = () => new Promise(res => setImmediate(res));

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  describe('restore()', () => {
    it('beto (sin extras) restaura y sale; entra ana (con extras); contesta el restore de beto: ana conserva sus extras (revisor D, fila 6)', async () => {
      world('$RCAnonymousID:x', {ana: active});
      await initialize();
      await linkUser('beto');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();
      expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);

      await forgetSessionAccount();
      await linkUser('ana');
      expect(getLastKnownEntitlement()).toBe(true);

      answer(inactive);
      await settle();
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      // No se pudo preguntar por la cuenta que esta ahora: ni «restaurado» ni
      // «no encontramos una ofrenda», y la oferta no se lee.
      expect(r.value).toEqual({status: 'error'});
      expect(sdk.getOfferings).not.toHaveBeenCalled();
    });

    it('el restore de ana vencido y vivo; ana sale, entra beto (nunca pago) y toca un nivel; contesta el restore de ana CON extras: a beto se le cobra lo que pidio, una vez (revisor H, fila 4)', async () => {
      const w = world('ana');
      await initialize();
      await linkUser('ana');
      jest.useFakeTimers();
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await jest.advanceTimersByTimeAsync(T);
      expect(r.value).toEqual({status: 'error'});

      await forgetSessionAccount();
      await linkUser('beto');
      const b = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(5_000);
      // La compra de beto espera al restore vivo (R9-655).
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      answer(active); // la respuesta de la cuenta de ana
      await jest.advanceTimersByTimeAsync(0);
      // Antes: «alreadyOwned» sin cobro, y la hoja le decia a beto «Tu ofrenda
      // ya está registrada».
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('el mismo cambio sin la compra: el restore de ana (con extras) contesta con beto en sesion y beto NO ve los extras de ana', async () => {
      world('ana');
      await initialize();
      await linkUser('ana');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await forgetSessionAccount();
      await linkUser('beto');
      answer(active);
      await settle();

      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
      expect(r.value).toEqual({status: 'error'});
    });

    it('arranque en frio (ningun logIn de ana en este proceso, R9-135): ana restaura, sale y entra beto; el restore de ana contesta CON extras: beto no los ve', async () => {
      world('ana');
      // El listener de AuthContext llega antes de que el SDK este configurado.
      setSessionAccount('ana');
      await linkUser('ana');
      await initialize();
      expect(sdk.logIn).not.toHaveBeenCalled();
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();
      expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);

      await forgetSessionAccount();
      await linkUser('beto');
      answer(active);
      await settle();

      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
      expect(r.value).toEqual({status: 'error'});
    });

    // Revisor D de la ola 4, D2. Esta prueba era «EL COSTO, medido» y fijaba
    // «error» con los extras apagados: el restore de quien ya pago se
    // descartaba, la hoja volvia a los montos, y un toque iba a la tienda.
    describe('arranque en frio: el PRIMER logIn del proceso contesta con el restore en vuelo (D2)', () => {
      /**
       * El listener de AuthContext llega antes de que el SDK este configurado: ana en sesion, ningun logIn.
       * R9-135 P1 (S202): initialize() enlaza a la cuenta en sesion al terminar; este arranque «sin enlazar»
       * queda solo si P1 no llega a enlazar. Aqui, el SDK no dice en quien esta (P1 no enlaza, como antes).
       */
      async function coldStartWithAnaInSession() {
        setSessionAccount('ana');
        await linkUser('ana');
        sdk.getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
        await initialize();
        expect(sdk.logIn).not.toHaveBeenCalled();
      }
      /** El proximo restore queda en vuelo; anota como quien se pregunto. */
      function holdRestoreOf(w: ReturnType<typeof world>) {
        let answer: (info: Info) => void = () => undefined;
        sdk.restorePurchases.mockImplementationOnce(() => {
          w.restoredAs.push(w.user);
          return new Promise(res => (answer = res));
        });
        return (info: Info) => answer(info);
      }

      it('el SDK ya estaba en ana (la recuerda de otro proceso) y el logIn es de ana: no es un cambio de cuenta; «restored», con los extras', async () => {
        const w = world('ana');
        await coldStartWithAnaInSession();
        const answer = holdRestoreOf(w);
        const r = track(restore());
        await settle();
        expect(w.restoredAs).toEqual(['ana']);

        await linkUser('ana'); // contesta con lo que hay antes de restaurar
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
        expect(getLastKnownEntitlement()).toBe(false);
        expect(r.value).toBeUndefined();
        w.customers.ana = active; // la tienda le reconoce su ofrenda
        answer(active);
        await settle();

        expect(r.value).toEqual({status: 'restored'});
        expect(getLastKnownEntitlement()).toBe(true);
        await expect(getCachedEntitlement()).resolves.toBe(true);
      });

      it('lo mismo con el restore vencido y vivo, y ana toca un monto: «alreadyOwned», y la tienda no se llama', async () => {
        const w = world('ana');
        await coldStartWithAnaInSession();
        jest.useFakeTimers();
        const answer = holdRestoreOf(w);
        const r = track(restore());
        await jest.advanceTimersByTimeAsync(T);
        expect(r.value).toEqual({status: 'error'});

        await linkUser('ana');
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
        const b = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(5_000);
        // La compra espera al restore vivo (R9-655).
        expect(b.value).toBeUndefined();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();

        w.customers.ana = active;
        answer(active);
        await jest.advanceTimersByTimeAsync(0);
        // Antes: el restore se descartaba y la compra seguia a la tienda.
        expect(b.value).toEqual({status: 'alreadyOwned'});
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
        expect(getLastKnownEntitlement()).toBe(true);
      });

      it('el SDK estaba en OTRA cuenta (carla, con extras): el restore, preguntado como carla, se descarta; ana no ve los extras de carla', async () => {
        const w = world('carla', {carla: active});
        await coldStartWithAnaInSession();
        const answer = holdRestoreOf(w);
        const r = track(restore());
        await settle();
        expect(w.restoredAs).toEqual(['carla']);

        await linkUser('ana');
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
        expect(getLastKnownEntitlement()).toBe(false);
        answer(active); // la foto de carla
        await settle();

        expect(r.value).toEqual({status: 'error'});
        expect(getLastKnownEntitlement()).toBe(false);
        await expect(getCachedEntitlement()).resolves.toBe(false);
      });

      it('y con ese restore vencido y vivo, ana (nunca pago) toca un monto: se le cobra lo que pidio, una vez, y no «alreadyOwned»', async () => {
        const w = world('carla', {carla: active});
        await coldStartWithAnaInSession();
        jest.useFakeTimers();
        const answer = holdRestoreOf(w);
        const r = track(restore());
        await jest.advanceTimersByTimeAsync(T);
        expect(r.value).toEqual({status: 'error'});

        await linkUser('ana');
        const b = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(5_000);
        expect(sdk.purchasePackage).not.toHaveBeenCalled();

        answer(active); // la foto de carla
        await jest.advanceTimersByTimeAsync(0);
        expect(b.value).toEqual({status: 'success'});
        expect(w.charges).toEqual(['ana']);
      });

      // Revisor D2 de la ola 4, X1. Aqui estaba «LO QUE NO CUBRE (R9-135, sin
      // medir en aparato) — el SDK estaba en un $RCAnonymousID: se descarta
      // como antes («error»), y el reintento restaura». Fijaba el descarte y
      // nada mas: el restore de quien ya pago terminaba en «error», y con ese
      // restore vencido y vivo un toque en un monto iba a la tienda. La foto
      // pedida como anonimo se sigue descartando; lo nuevo es que la tienda
      // se pregunta UNA vez mas, como la cuenta que pidio el restore.
      describe('el SDK estaba en un $RCAnonymousID y el logIn que contesta es el de la cuenta que pidio el restore (X1)', () => {
        const ANON = '$RCAnonymousID:x';
        /**
         * La tienda tiene la ofrenda: un restore se la deja al cliente en que
         * esta el SDK, sea quien sea (el modelo de la sonda del revisor D2).
         */
        function storeHoldsTheOffering(w: ReturnType<typeof world>) {
          sdk.restorePurchases.mockImplementation(async () => {
            w.restoredAs.push(w.user);
            w.customers[w.user] = active;
            return active;
          });
        }
        /** Frio, SDK anonimo, ana en sesion; su restore queda en vuelo. */
        async function anaRestoresOnAnAnonymousSdk(
          w: ReturnType<typeof world>,
        ) {
          await coldStartWithAnaInSession();
          const answer = holdRestoreOf(w);
          const r = track(restore());
          await settle();
          // El control de la carrera: se pregunto como el anonimo, y nada mas.
          expect(w.restoredAs).toEqual([ANON]);
          expect(sdk.logIn).not.toHaveBeenCalled();
          return {answer, r};
        }
        const twoAssumptions: [string, boolean][] = [
          ['supuesto A de R9-135 (el logIn UNE lo del anonimo a ana)', true],
          ['supuesto B de R9-135 (el logIn NO lo une)', false],
        ];

        describe.each(twoAssumptions)('%s', (_label, merges) => {
          it('con el restore en vuelo: «restored», con los extras, y la lectura siguiente no los apaga', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);

            await linkUser('ana'); // el PRIMER logIn de la instalacion
            expect(sdk.logIn).toHaveBeenCalledTimes(1);
            expect(getLastKnownEntitlement()).toBe(false);
            expect(r.value).toBeUndefined();
            expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
            w.customers[ANON] = active;
            if (merges) w.customers.ana = active;
            answer(active); // la foto pedida como anonimo
            await settle();

            // Antes: «error», extras apagados, y habia que restaurar a mano.
            expect(r.value).toEqual({status: 'restored'});
            expect(w.restoredAs).toEqual([ANON, 'ana']);
            expect(getLastKnownEntitlement()).toBe(true);
            await expect(getCachedEntitlement()).resolves.toBe(true);

            await refreshEntitlement();
            expect(getLastKnownEntitlement()).toBe(true);
          });

          it('con el restore vencido y vivo, y ana toca un monto: «alreadyOwned», y la tienda no se llama', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            await coldStartWithAnaInSession();
            jest.useFakeTimers();
            const answer = holdRestoreOf(w);
            const r = track(restore());
            await jest.advanceTimersByTimeAsync(T);
            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);

            await linkUser('ana');
            expect(sdk.logIn).toHaveBeenCalledTimes(1);
            const b = track(purchaseUnlock(pkg));
            await jest.advanceTimersByTimeAsync(5_000);
            // La compra espera al restore vivo (R9-655).
            expect(b.value).toBeUndefined();
            expect(sdk.purchasePackage).not.toHaveBeenCalled();
            expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);

            w.customers[ANON] = active;
            if (merges) w.customers.ana = active;
            answer(active);
            await jest.advanceTimersByTimeAsync(0);
            // Antes: «success», la tienda llamada una vez y cobrado a ana, que
            // ya habia pagado.
            expect(b.value).toEqual({status: 'alreadyOwned'});
            expect(sdk.purchasePackage).not.toHaveBeenCalled();
            expect(w.charges).toEqual([]);
            expect(w.restoredAs).toEqual([ANON, 'ana']);
            expect(getLastKnownEntitlement()).toBe(true);

            // Lo que hace la hoja ante «alreadyOwned»: restaura, ya como ana.
            jest.useRealTimers();
            await expect(restore()).resolves.toEqual({status: 'restored'});
            expect(sdk.purchasePackage).not.toHaveBeenCalled();
          });
        });

        it('la foto pedida como anonimo NO se aplica: trae extras, la tienda no tiene nada para ana, y ana no los ve ni un momento («notFound»)', async () => {
          const w = world(ANON);
          const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
          const seen: boolean[] = [];
          onEntitlementChange(unlocked => seen.push(unlocked));

          await linkUser('ana');
          w.customers[ANON] = active;
          answer(active); // la foto del anonimo, CON extras
          await settle();

          expect(w.restoredAs).toEqual([ANON, 'ana']);
          expect(r.value).toEqual({status: 'notFound'});
          expect(getLastKnownEntitlement()).toBe(false);
          await expect(getCachedEntitlement()).resolves.toBe(false);
          expect(seen).toEqual([]);
        });

        it('quien canjeo un codigo conserva los extras: la foto del anonimo llega SIN ellos, no los apaga, y la tienda preguntada como ana dice «restored»', async () => {
          const w = world(ANON, {ana: active}); // el grant del canje esta en ana
          const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);

          await linkUser('ana');
          expect(getLastKnownEntitlement()).toBe(true);
          const seen: boolean[] = [];
          onEntitlementChange(unlocked => seen.push(unlocked));
          answer(inactive); // la foto del anonimo: nada
          await settle();

          expect(w.restoredAs).toEqual([ANON, 'ana']);
          expect(r.value).toEqual({status: 'restored'});
          expect(getLastKnownEntitlement()).toBe(true);
          await expect(getCachedEntitlement()).resolves.toBe(true);
          expect(seen).toEqual([]);
        });

        it('CONTROL — quien nunca pago: la tienda, preguntada otra vez como ana, no tiene nada («notFound»), y una compra despues se cobra una vez', async () => {
          const w = world(ANON);
          const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);

          await linkUser('ana');
          answer(inactive);
          await settle();
          expect(w.restoredAs).toEqual([ANON, 'ana']);
          expect(r.value).toEqual({status: 'notFound'});
          expect(getLastKnownEntitlement()).toBe(false);

          await expect(purchaseUnlock(pkg)).resolves.toEqual({
            status: 'success',
          });
          expect(w.charges).toEqual(['ana']);
        });

        describe('la segunda pregunta es el mismo restore «vivo» (el camino 3)', () => {
          it.each([
            ['CON la ofrenda: «alreadyOwned», sin llamar a la tienda', true],
            ['SIN nada (nunca pago): se cobra una vez', false],
          ])(
            'una compra hecha MIENTRAS corre la espera, y no se cobra a su lado — la segunda respuesta llega %s',
            async (_label, paid) => {
              const w = world(ANON);
              const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
              await linkUser('ana');
              const answerAgain = holdRestoreOf(w);
              answer(paid ? active : inactive);
              await settle();
              // La segunda pregunta ya salio, como ana, y sigue en vuelo.
              expect(w.restoredAs).toEqual([ANON, 'ana']);
              expect(r.value).toBeUndefined();

              const b = track(purchaseUnlock(pkg));
              await settle();
              await settle();
              expect(b.value).toBeUndefined();
              expect(sdk.purchasePackage).not.toHaveBeenCalled();

              if (paid) w.customers.ana = active;
              answerAgain(paid ? active : inactive);
              await settle();
              await settle();
              expect(r.value).toEqual({status: paid ? 'restored' : 'notFound'});
              expect(b.value).toEqual({
                status: paid ? 'alreadyOwned' : 'success',
              });
              expect(w.charges).toEqual(paid ? [] : ['ana']);
              expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
            },
          );

          // R9-708 (fila V8 del revisor D3 de la ola 4): la compra de arriba
          // empieza con la segunda pregunta ya en vuelo, asi que tambien la
          // esperaria si fuera otra entrada de liveRestores. Esta empieza
          // ANTES, mientras corre la primera (vencida y viva): solo sigue
          // esperando si las dos preguntas son UNA entrada.
          it('una compra que ya esperaba a la PRIMERA pregunta (el restore vencido y vivo) sigue esperando mientras corre la segunda: «alreadyOwned», sin llamar a la tienda', async () => {
            const w = world(ANON);
            await coldStartWithAnaInSession();
            jest.useFakeTimers();
            const answer = holdRestoreOf(w);
            const r = track(restore());
            await jest.advanceTimersByTimeAsync(T);
            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);

            await linkUser('ana');
            const b = track(purchaseUnlock(pkg));
            await jest.advanceTimersByTimeAsync(5_000);
            // La compra espera a la primera pregunta, viva (R9-655).
            expect(b.value).toBeUndefined();
            expect(sdk.purchasePackage).not.toHaveBeenCalled();

            const answerAgain = holdRestoreOf(w);
            w.customers[ANON] = active;
            answer(active);
            await jest.advanceTimersByTimeAsync(0);
            // La segunda pregunta salio, como ana, y sigue en vuelo: la compra
            // que esperaba a la primera la espera tambien.
            expect(w.restoredAs).toEqual([ANON, 'ana']);
            expect(b.value).toBeUndefined();
            expect(sdk.purchasePackage).not.toHaveBeenCalled();

            w.customers.ana = active;
            answerAgain(active);
            await jest.advanceTimersByTimeAsync(0);
            expect(b.value).toEqual({status: 'alreadyOwned'});
            expect(sdk.purchasePackage).not.toHaveBeenCalled();
            expect(w.charges).toEqual([]);
            expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
          });

          it('si la segunda pregunta NO vuelve: restore() contesta «error» en el plazo que ya tenia (no corre uno nuevo), y las compras esperan su plazo sin llamar a la tienda', async () => {
            const w = world(ANON);
            await coldStartWithAnaInSession();
            jest.useFakeTimers();
            const answer = holdRestoreOf(w);
            const r = track(restore());
            await jest.advanceTimersByTimeAsync(0);
            await linkUser('ana');
            await jest.advanceTimersByTimeAsync(10_000);
            const answerAgain = holdRestoreOf(w);
            answer(active); // a los 10 s; la segunda pregunta sale ahora
            await jest.advanceTimersByTimeAsync(0);
            expect(w.restoredAs).toEqual([ANON, 'ana']);
            expect(r.value).toBeUndefined();

            // El plazo es el del restore, contado desde la PRIMERA pregunta.
            await jest.advanceTimersByTimeAsync(T - 10_000 - 1);
            expect(r.value).toBeUndefined();
            await jest.advanceTimersByTimeAsync(1);
            expect(r.value).toEqual({status: 'error'});

            // Sigue vivo: una compra lo espera, y a su plazo es un error que
            // no cobro nada.
            const b1 = track(purchaseUnlock(pkg));
            await jest.advanceTimersByTimeAsync(T - 1);
            expect(b1.value).toBeUndefined();
            await jest.advanceTimersByTimeAsync(1);
            expect(b1.value).toEqual({status: 'error', message: 'Timed out'});
            expect(sdk.purchasePackage).not.toHaveBeenCalled();

            // Y cuando por fin vuelve, con la ofrenda, la compra que esperaba
            // no se cobra.
            const b2 = track(purchaseUnlock(pkg));
            await jest.advanceTimersByTimeAsync(5_000);
            expect(b2.value).toBeUndefined();
            w.customers.ana = active;
            answerAgain(active);
            await jest.advanceTimersByTimeAsync(0);
            expect(b2.value).toEqual({status: 'alreadyOwned'});
            expect(sdk.purchasePackage).not.toHaveBeenCalled();
            expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
          });

          it.each([
            ['y su logIn contesta antes que la tienda', true],
            ['y su logIn todavia NO contesto (RevenueCat sigue en ana)', false],
          ])(
            'la cuenta cambia DURANTE la segunda pregunta: ana sale, entra beto %s: esa respuesta se descarta, no hay tercera, y beto no ve los extras de ana ni un momento',
            async (_label, logInAnswersFirst) => {
              const w = world(ANON);
              const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
              await linkUser('ana');
              const answerAgain = holdRestoreOf(w);
              answer(active);
              await settle();
              expect(w.restoredAs).toEqual([ANON, 'ana']);
              const seen: boolean[] = [];
              onEntitlementChange(unlocked => seen.push(unlocked));

              await forgetSessionAccount();
              // El logIn de beto: el SDK cambia de cliente recien al contestar.
              let logInAnswers: () => void = () => undefined;
              sdk.logIn.mockImplementationOnce(
                (uid: string) =>
                  new Promise(res => {
                    logInAnswers = () => {
                      w.user = uid;
                      res({customerInfo: inactive});
                    };
                  }),
              );
              const link = linkUser('beto');
              await settle();
              if (logInAnswersFirst) {
                logInAnswers();
                await link;
              }
              expect(w.user).toBe(logInAnswersFirst ? 'beto' : 'ana');
              w.customers.ana = active;
              answerAgain(active); // la ofrenda de ana
              await settle();
              await settle();

              expect(r.value).toEqual({status: 'error'});
              expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
              expect(w.restoredAs).toEqual([ANON, 'ana']);
              expect(getLastKnownEntitlement()).toBe(false);
              logInAnswers();
              await link;
              expect(seen).toEqual([]);
              await expect(getCachedEntitlement()).resolves.toBe(false);
              // Y a beto, que nunca pago, se le cobra lo que pide, una vez.
              await expect(purchaseUnlock(pkg)).resolves.toEqual({
                status: 'success',
              });
              expect(w.charges).toEqual(['beto']);
            },
          );

          it('ana sale DURANTE la segunda pregunta y no entra nadie: tambien se descarta («error»); se pregunto para ana en sesion, y ya no lo esta', async () => {
            const w = world(ANON);
            const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
            await linkUser('ana');
            const answerAgain = holdRestoreOf(w);
            answer(active);
            await settle();
            expect(w.restoredAs).toEqual([ANON, 'ana']);

            await forgetSessionAccount();
            w.customers.ana = active;
            answerAgain(active);
            await settle();
            await settle();

            expect(r.value).toEqual({status: 'error'});
            expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
            expect(getLastKnownEntitlement()).toBe(false);
          });

          it.each([
            [
              'FALLA',
              () =>
                sdk.restorePurchases.mockRejectedValueOnce({
                  code: '10',
                  message: 'network',
                }),
            ],
            [
              'contesta ILEGIBLE',
              () => sdk.restorePurchases.mockResolvedValueOnce({}),
            ],
          ])(
            'si la segunda pregunta %s: «error», como un restore que falla, y los extras que estaban no se apagan',
            async (_label, breakTheSecondCall) => {
              // Los extras ya estaban: la foto del anonimo al arrancar, y el
              // logIn de ana los trae (supuesto A).
              const w = world(ANON, {[ANON]: active, ana: active});
              const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
              expect(getLastKnownEntitlement()).toBe(true);
              await linkUser('ana');
              breakTheSecondCall();
              answer(active);
              await settle();
              await settle();

              expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);
              expect(r.value).toEqual({status: 'error'});
              expect(getLastKnownEntitlement()).toBe(true);
              await expect(getCachedEntitlement()).resolves.toBe(true);
            },
          );
        });

        describe('NO se pregunta otra vez si quien esta en sesion ya no es quien pidio el restore, o RevenueCat no contesta por esa cuenta: «error», como antes', () => {
          it('ana salio antes de que contestara y no entro nadie (RevenueCat queda en ana)', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
            await linkUser('ana');
            await forgetSessionAccount();
            answer(active);
            await settle();
            await settle();

            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);
            expect(getLastKnownEntitlement()).toBe(false);
          });

          it('ana salio y entro beto, cuyo logIn FALLA (RevenueCat sigue en ana): beto no recibe la ofrenda de la tienda a nombre de ana', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
            await linkUser('ana');
            await forgetSessionAccount();
            sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
            await linkUser('beto');
            expect(w.user).toBe('ana');
            answer(active);
            await settle();
            await settle();

            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);
            expect(getLastKnownEntitlement()).toBe(false);
          });

          it('ana esta otra vez en sesion pero RevenueCat quedo en beto (ana, beto, y el segundo logIn de ana FALLA): no se restaura a nombre de beto', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            const {answer, r} = await anaRestoresOnAnAnonymousSdk(w);
            await linkUser('ana');
            await forgetSessionAccount();
            await linkUser('beto');
            await forgetSessionAccount();
            sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
            await linkUser('ana');
            expect(w.user).toBe('beto');
            answer(active);
            await settle();
            await settle();

            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);
            expect(w.customers.beto).toBeUndefined();
            expect(getLastKnownEntitlement()).toBe(false);
          });

          it('nadie en sesion al pedirlo (instalacion nueva) y entra beto: lo restaurado como anonimo no se le pregunta a nombre de beto', async () => {
            const w = world(ANON);
            storeHoldsTheOffering(w);
            await initialize();
            const answer = holdRestoreOf(w);
            const r = track(restore());
            await settle();
            expect(w.restoredAs).toEqual([ANON]);

            await linkUser('beto');
            expect(sdk.logIn).toHaveBeenCalledTimes(1);
            answer(active);
            await settle();
            await settle();

            expect(r.value).toEqual({status: 'error'});
            expect(w.restoredAs).toEqual([ANON]);
            expect(getLastKnownEntitlement()).toBe(false);
          });
        });
      });

      describe.each([
        [
          'getAppUserID() rechaza',
          () => sdk.getAppUserID.mockRejectedValue(new Error('native')),
        ],
        [
          'getAppUserID() lanza',
          () =>
            sdk.getAppUserID.mockImplementation(() => {
              throw new Error('native');
            }),
        ],
        [
          'getAppUserID() no contesta nunca',
          () =>
            sdk.getAppUserID.mockImplementation(() => new Promise(() => {})),
        ],
        [
          'getAppUserID() no contesta un uid',
          () => sdk.getAppUserID.mockImplementation(async () => undefined),
        ],
      ])('si el SDK no dice en quien esta — %s', (_label, breakTheSdk) => {
        it('se descarta como antes («error»), nada queda esperando, y el reintento restaura', async () => {
          const w = world('ana');
          await coldStartWithAnaInSession();
          breakTheSdk();
          const answer = holdRestoreOf(w);
          const r = track(restore());
          await settle();
          // Nada se espera antes de la tienda: ya se le pregunto.
          expect(w.restoredAs).toEqual(['ana']);

          await linkUser('ana');
          w.customers.ana = active;
          answer(active);
          await settle();
          expect(r.value).toEqual({status: 'error'});
          expect(getLastKnownEntitlement()).toBe(false);

          // El restore ya no esta «vivo»: el reintento no espera a nadie.
          await expect(restore()).resolves.toEqual({status: 'restored'});
          expect(getLastKnownEntitlement()).toBe(true);
        });
      });

      it('CONTROL — sin ningun logIn en el medio, el restore se aplica como siempre, diga lo que diga el SDK', async () => {
        const w = world('$RCAnonymousID:x');
        await coldStartWithAnaInSession();
        const answer = holdRestoreOf(w);
        const r = track(restore());
        await settle();

        answer(active);
        await settle();
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(w.restoredAs).toEqual(['$RCAnonymousID:x']);
        expect(r.value).toEqual({status: 'restored'});
        expect(getLastKnownEntitlement()).toBe(true);
      });
    });

    it('CONTROL — un logIn del MISMO uid ya enlazado en este proceso no descarta nada: el restore se aplica', async () => {
      const w = world('$RCAnonymousID:x');
      await initialize();
      await linkUser('ana');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await linkUser('ana');
      w.customers.ana = active;
      answer(active);
      await settle();

      expect(r.value).toEqual({status: 'restored'});
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('CONTROL — ana restaura y cierra sesion, nadie entra: su respuesta se aplica (RevenueCat sigue en ana, R9-119)', async () => {
      world('$RCAnonymousID:x');
      await initialize();
      await linkUser('ana');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await forgetSessionAccount();
      answer(active);
      await settle();

      expect(r.value).toEqual({status: 'restored'});
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('CONTROL — ana va y vuelve (ana, beto, ana) con su restore en vuelo: la respuesta es de ana y se aplica', async () => {
      const w = world('$RCAnonymousID:x');
      await initialize();
      await linkUser('ana');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await forgetSessionAccount();
      await linkUser('beto');
      await forgetSessionAccount();
      await linkUser('ana');
      w.customers.ana = active;
      answer(active);
      await settle();

      expect(r.value).toEqual({status: 'restored'});
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('LO QUE NO CUBRE, medido — el logIn de la cuenta que entra todavia NO contesto cuando llega el restore: se aplica (el SDK sigue en la que salio) y el logIn lo corrige al contestar', async () => {
      world('$RCAnonymousID:x', {ana: active});
      await initialize();
      await linkUser('beto');
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await forgetSessionAccount();
      let release: () => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        () =>
          new Promise(res => {
            release = () => res({customerInfo: active});
          }),
      );
      const link = linkUser('ana');
      await settle();
      answer(inactive);
      await settle();
      expect(r.value).toEqual({status: 'notFound'});
      expect(getLastKnownEntitlement()).toBe(false);

      release();
      await link;
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });
  });

  describe('refreshEntitlement() (tras un canje)', () => {
    it('ana canjea; con la lectura en vuelo sale y entra beto (sin extras); contesta la foto de ana: beto no ve los extras de ana', async () => {
      world('$RCAnonymousID:x', {ana: active});
      await initialize();
      await linkUser('ana');
      await forgetSessionAccount();
      // La foto de ana, pedida antes de que el SDK cambie de cliente.
      const answer = hold(sdk.getCustomerInfo);
      const refresh = refreshEntitlement();
      await settle();

      await linkUser('beto');
      expect(getLastKnownEntitlement()).toBe(false);
      answer(active);
      await refresh;

      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
    });

    it('al reves: la foto de beto (sin extras) contesta con ana (con extras) ya enlazada: ana conserva sus extras', async () => {
      world('$RCAnonymousID:x', {ana: active});
      await initialize();
      await linkUser('beto');
      const answer = hold(sdk.getCustomerInfo);
      const refresh = refreshEntitlement();
      await settle();

      await forgetSessionAccount();
      await linkUser('ana');
      expect(getLastKnownEntitlement()).toBe(true);
      answer(inactive);
      await refresh;

      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('CONTROL — un logIn del MISMO uid contesta con la lectura en vuelo (su foto es de antes del canje): la lectura fresca se aplica', async () => {
      world('$RCAnonymousID:x');
      await initialize();
      await linkUser('ana');
      const answer = hold(sdk.getCustomerInfo);
      const refresh = refreshEntitlement();
      await settle();

      await linkUser('ana'); // sin extras todavia
      answer(active); // la lectura ya trae lo que el canje concedio
      await refresh;

      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    // Revisor D de la ola 4, D3: el control de arriba no valia en un arranque
    // en frio (ningun logIn contestado todavia en el proceso).
    describe('arranque en frio: el PRIMER logIn del proceso contesta con la lectura en vuelo (D3)', () => {
      /** R9-135 P1 (S202): como el de D2, el SDK no dice en quien esta y P1 no enlaza. */
      async function coldStartWithAnaInSession() {
        setSessionAccount('ana');
        await linkUser('ana');
        sdk.getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
        await initialize();
        expect(sdk.logIn).not.toHaveBeenCalled();
      }

      it('el SDK ya estaba en ana y el logIn es de ana (el re-enlace del canje): la lectura fresca, con lo que el canje concedio, se aplica', async () => {
        world('ana');
        await coldStartWithAnaInSession();
        const answer = hold(sdk.getCustomerInfo);
        const refresh = refreshEntitlement();
        await settle();

        await linkUser('ana'); // sin extras todavia
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
        expect(getLastKnownEntitlement()).toBe(false);
        answer(active);
        await refresh;

        expect(getLastKnownEntitlement()).toBe(true);
        await expect(getCachedEntitlement()).resolves.toBe(true);
      });

      it('el SDK estaba en OTRA cuenta (carla, con extras): su foto no le presta los extras a ana', async () => {
        world('carla', {carla: active});
        await coldStartWithAnaInSession();
        const answer = hold(sdk.getCustomerInfo);
        const refresh = refreshEntitlement();
        await settle();

        await linkUser('ana');
        expect(getLastKnownEntitlement()).toBe(false);
        answer(active); // la foto de carla
        await refresh;

        expect(getLastKnownEntitlement()).toBe(false);
        await expect(getCachedEntitlement()).resolves.toBe(false);
      });

      it('LO QUE NO CUBRE (R9-135, sin medir en aparato) — el SDK estaba en un $RCAnonymousID: la lectura se descarta, como antes', async () => {
        world('$RCAnonymousID:x');
        await coldStartWithAnaInSession();
        const answer = hold(sdk.getCustomerInfo);
        const refresh = refreshEntitlement();
        await settle();

        await linkUser('ana');
        answer(active);
        await refresh;

        expect(getLastKnownEntitlement()).toBe(false);
      });

      it('si el SDK no dice en quien esta (getAppUserID() rechaza), la lectura se descarta, como antes', async () => {
        world('ana');
        await coldStartWithAnaInSession();
        sdk.getAppUserID.mockRejectedValue(new Error('native'));
        const answer = hold(sdk.getCustomerInfo);
        const refresh = refreshEntitlement();
        await settle();

        await linkUser('ana');
        answer(active);
        await refresh;

        expect(getLastKnownEntitlement()).toBe(false);
      });
    });
  });
});

describe('R9-667 — comprar y restaurar esperan tambien a linkUpgradedUser mientras pregunta isAnonymous()', () => {
  type Info = {entitlements: {active: Record<string, unknown>; all: object}};
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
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
  const pkg = {identifier: 'o1'} as never;
  const T = STORE_CALL_TIMEOUT_MS;

  /** Clientes modelados: en quien esta el SDK, a quien se cobro, como quien se pregunto. */
  function world(startAs: string, customers: Record<string, Info> = {}) {
    const w = {
      user: startAs,
      customers: {...customers},
      charges: [] as string[],
      restoredAs: [] as string[],
    };
    const info = (id: string) => w.customers[id] ?? inactive;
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
      w.customers[w.user] = active;
      return {customerInfo: active};
    });
    sdk.restorePurchases.mockImplementation(async () => {
      w.restoredAs.push(w.user);
      return info(w.user);
    });
    return w;
  }
  /** El proximo isAnonymous() queda en vuelo hasta `answer(valor)` o `fail()`. */
  function holdIsAnonymous() {
    let answer: (value: boolean) => void = () => undefined;
    let fail: () => void = () => undefined;
    sdk.isAnonymous.mockImplementationOnce(
      () =>
        new Promise<boolean>((res, rej) => {
          answer = res;
          fail = () => rej(new Error('native'));
        }),
    );
    return {answer: (v: boolean) => answer(v), fail: () => fail()};
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = () => new Promise(res => setImmediate(res));

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('el SDK sigue en ana (la que salio); el anonimo se vuelve la cuenta beto y toca un monto con isAnonymous() en vuelo: la compra espera y se le cobra a BETO', async () => {
    const w = world('ana');
    await initialize();
    const anon = holdIsAnonymous();
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();
    const callsWhileAsking = sdk.purchasePackage.mock.calls.length;

    anon.answer(false);
    await link;
    await settle();

    // Antes: sin logIn en vuelo que esperar, la tienda cobraba ya, en ana, y
    // el logIn de beto apagaba despues los extras: pagado y sin extras.
    expect(w.charges).toEqual(['beto']);
    expect(b.value).toEqual({status: 'success'});
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
    expect(callsWhileAsking).toBe(0);
  });

  it('una sola marca para las dos esperas: isAnonymous() ya contesto y el logIn de beto sigue en vuelo: la compra sigue esperando, y cobra a beto cuando vuelve', async () => {
    const w = world('ana');
    await initialize();
    const anon = holdIsAnonymous();
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      (uid: string) =>
        new Promise(res => {
          release = () => {
            w.user = uid;
            res({customerInfo: inactive});
          };
        }),
    );
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();

    anon.answer(false);
    await settle();
    expect(sdk.logIn).toHaveBeenCalledWith('beto');
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    release();
    await link;
    await settle();
    expect(w.charges).toEqual(['beto']);
    expect(b.value).toEqual({status: 'success'});
  });

  it('lo mismo con «Restaurar»: se pregunta a la tienda como beto, no como ana', async () => {
    const w = world('ana', {ana: active});
    await initialize();
    const anon = holdIsAnonymous();
    const link = linkUpgradedUser('beto');
    const r = track(restore());
    await settle();
    expect(sdk.restorePurchases).not.toHaveBeenCalled();

    anon.answer(false);
    await link;
    await settle();

    expect(w.restoredAs).toEqual(['beto']);
    expect(r.value).toEqual({status: 'notFound'});
    expect(getLastKnownEntitlement()).toBe(false);
  });

  // Revisor D de la ola 4, D10: tal como estaba, esta prueba pasaba tambien
  // con la marca en `true` (su mutacion L4): el logIn fallido quedaba anotado
  // como pendiente (R9-135) y lo que frenaba la compra era el REINTENTO, que
  // fallaba tambien. Aqui el fallo no queda anotado, asi que nada se
  // reintenta y lo unico que frena la compra es el valor de la marca.
  it('y si ese logIn FALLA: la compra que esperaba no cobra (la politica unica de R9-593)', async () => {
    const w = world('ana');
    await initialize();
    sdk.logIn.mockRejectedValue({code: '10', message: 'network'});
    const anon = holdIsAnonymous();
    // La segunda pregunta al SDK, la de notePendingLink, no contesta bien.
    sdk.isAnonymous.mockRejectedValueOnce(new Error('native'));
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();

    anon.answer(false);
    await link;
    await settle();

    expect(b.value).toEqual({status: 'error', message: 'Account link failed'});
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    // CONTROL: no hubo reintento que frenara la compra en lugar de la marca.
    // (Mas la de initialize(), R9-135 N.)
    expect(sdk.isAnonymous).toHaveBeenCalledTimes(3);
    expect(sdk.logIn).toHaveBeenCalledTimes(1);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('y si ese logIn FALLA y queda anotado como pendiente (R9-135): la compra lo reintenta, falla tambien, y no cobra', async () => {
    const w = world('ana');
    await initialize();
    sdk.logIn.mockRejectedValue({code: '10', message: 'network'});
    const anon = holdIsAnonymous();
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();

    anon.answer(false);
    await link;
    await settle();

    expect(b.value).toEqual({status: 'error', message: 'Account link failed'});
    expect(w.charges).toEqual([]);
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.logIn).toHaveBeenCalledTimes(2);
    await expect(getPendingLinkUid()).resolves.toBe('beto');
  });

  it('isAnonymous() NO vuelve nunca: la compra da «error» a los 30 s sin cobrar, y una respuesta tardia no cobra nada', async () => {
    const w = world('ana');
    await initialize();
    jest.useFakeTimers();
    const anon = holdIsAnonymous();
    void linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(T - 1);
    expect(b.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(b.value).toEqual({status: 'error', message: 'Timed out'});
    expect(w.charges).toEqual([]);

    anon.answer(false);
    await jest.advanceTimersByTimeAsync(0);
    expect(sdk.logIn).toHaveBeenCalledWith('beto');
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    // Con el logIn ya contestado, el intento siguiente cobra, y a beto.
    const again = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(0);
    expect(again.value).toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
  });

  // Antes: «CONTROL — el SDK esta en un $RCAnonymousID: no se pide logIn
  // (R9-135, abierto) y la compra sigue en cuanto isAnonymous() contesta», y
  // se cobraba al id anonimo. R9-135 P2 (S202): se pide el logIn de beto, la
  // compra lo espera y se cobra a beto.
  it('R9-135 P2 — el SDK esta en un $RCAnonymousID: se pide el logIn de beto, y la compra lo espera y se cobra a beto', async () => {
    const w = world('$RCAnonymousID:x');
    await initialize();
    const anon = holdIsAnonymous();
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();

    anon.answer(true);
    await link;
    await settle();

    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(b.value).toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
  });

  it('CONTROL — isAnonymous() rechaza: no se pide logIn y la compra sigue, como antes', async () => {
    const w = world('ana');
    await initialize();
    const anon = holdIsAnonymous();
    const link = linkUpgradedUser('beto');
    const b = track(purchaseUnlock(pkg));
    await settle();

    anon.fail();
    await link;
    await settle();

    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(b.value).toEqual({status: 'success'});
    expect(w.charges).toEqual(['ana']);
  });

  it('CONTROL — la marca se va al terminar: con linkUpgradedUser ya resuelto, comprar no espera nada', async () => {
    const w = world('ana');
    await initialize();
    await linkUpgradedUser('beto');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual(['beto']);
  });

  it('CONTROL — si la cuenta que subia ya no esta en sesion, la compra de quien esta no espera a su isAnonymous()', async () => {
    const w = world('$RCAnonymousID:x');
    await initialize();
    holdIsAnonymous();
    void linkUpgradedUser('beto');
    await forgetSessionAccount();

    const b = track(purchaseUnlock(pkg));
    await settle();
    expect(b.value).toEqual({status: 'success'});
    expect(w.charges).toEqual(['$RCAnonymousID:x']);
  });

  // Revisor D de la ola 4, D7 (y el §6 del carril 11): la espera terminaba y
  // la tienda se llamaba sin mirar con que habia vuelto el logIn.
  describe('una compra que espero a un logIn que volvio CON los extras no llama a la tienda (D7)', () => {
    /** El proximo logIn queda en vuelo; al soltarlo el SDK pasa a ese uid y contesta lo que ese cliente tiene. */
    function holdLogIn(w: ReturnType<typeof world>) {
      let release: () => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        (uid: string) =>
          new Promise(res => {
            release = () => {
              w.user = uid;
              res({customerInfo: w.customers[uid] ?? inactive});
            };
          }),
      );
      return () => release();
    }

    it('ana ya tiene los extras (otra compra, un codigo); entra y toca un monto con su logIn en vuelo: «alreadyOwned», y la tienda no se llama', async () => {
      const w = world('$RCAnonymousID:x', {ana: active});
      await initialize();
      const release = holdLogIn(w);
      const link = linkUser('ana');
      const b = track(purchaseUnlock(pkg));
      await settle();
      // CONTROL de la carrera: el logIn se pidio, la compra lo espera.
      expect(sdk.logIn).toHaveBeenCalledWith('ana');
      expect(b.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(getLastKnownEntitlement()).toBe(false);

      release();
      await link;
      await settle();

      expect(getLastKnownEntitlement()).toBe(true);
      // Antes: «success», con la tienda llamada una vez.
      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(w.charges).toEqual([]);
    });

    it('lo mismo por linkUpgradedUser: el anonimo se vuelve la cuenta beto, que ya tiene los extras', async () => {
      const w = world('ana', {beto: active});
      await initialize();
      const anon = holdIsAnonymous();
      const link = linkUpgradedUser('beto');
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      anon.answer(false);
      await link;
      await settle();

      expect(sdk.logIn).toHaveBeenCalledWith('beto');
      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(w.charges).toEqual([]);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('y por el reintento del enlace pendiente (R9-135): vuelve con los extras de beto y no se cobra', async () => {
      const w = world('ana', {beto: active});
      await initialize();
      sdk.logIn.mockRejectedValueOnce({code: '10', message: 'network'});
      await linkUser('beto');
      await expect(getPendingLinkUid()).resolves.toBe('beto');
      expect(getLastKnownEntitlement()).toBe(false);

      await expect(purchaseUnlock(pkg)).resolves.toEqual({
        status: 'alreadyOwned',
      });
      expect(sdk.logIn).toHaveBeenCalledTimes(2);
      expect(w.user).toBe('beto');
      expect(w.charges).toEqual([]);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('si el logIn que esperaba FALLA manda la politica de R9-593 («error»), aunque en la espera hayan llegado extras del cliente en el que el SDK sigue', async () => {
      world('$RCAnonymousID:x');
      await initialize();
      let fail: () => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        () =>
          new Promise((_, rej) => {
            fail = () => rej({code: '10', message: 'network'});
          }),
      );
      const link = linkUser('ana');
      const b = track(purchaseUnlock(pkg));
      await settle();
      // El SDK avisa de extras para el cliente en el que todavia esta.
      (
        Purchases as unknown as {__setCustomerInfo: (info: Info) => void}
      ).__setCustomerInfo(active);
      await settle();
      expect(getLastKnownEntitlement()).toBe(true);
      expect(b.value).toBeUndefined();

      fail();
      await link;
      await settle();

      expect(b.value).toEqual({
        status: 'error',
        message: 'Account link failed',
      });
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    });

    it('CONTROL — el logIn vuelve SIN los extras: la compra que esperaba cobra, una vez, a esa cuenta', async () => {
      const w = world('$RCAnonymousID:x');
      await initialize();
      const release = holdLogIn(w);
      const link = linkUser('ana');
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      release();
      await link;
      await settle();

      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['ana']);
    });

    // La segunda pieza de D7: en la primera (5f7d163d) este caso era un
    // CONTROL que fijaba «success» y un cobro a beto.
    it('y con los extras de la cuenta ANTERIOR todavia a la vista: el logIn de beto vuelve CON los suyos: «alreadyOwned», y la tienda no se llama', async () => {
      const w = world('ana', {ana: active, beto: active});
      await initialize();
      expect(getLastKnownEntitlement()).toBe(true);
      const release = holdLogIn(w);
      const link = linkUser('beto');
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.logIn).toHaveBeenCalledWith('beto');
      expect(b.value).toBeUndefined();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      release();
      await link;
      await settle();

      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
      expect(w.charges).toEqual([]);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    // Antes: «…y al final no se pide ningun logIn: tampoco se llama a la
    // tienda». R9-135 P2 (S202): con el SDK en un anonimo se pide el logIn de
    // beto; no une (N) y la opcion B restaura lo que la tienda tiene. Aqui la
    // tienda TIENE lo que trajo el aviso (una compra de este aparato): sin
    // eso, el restore no lo devuelve (ver «LO QUE NO CUBRE» de P2).
    it('los extras llegan por el aviso del SDK mientras la compra espera a isAnonymous(); el logIn de beto (P2) no los trae, el restore de B si: tampoco se llama a la tienda', async () => {
      const w = world('$RCAnonymousID:x');
      sdk.restorePurchases.mockImplementation(async () => {
        w.restoredAs.push(w.user);
        w.customers[w.user] = active;
        return active;
      });
      await initialize();
      const anon = holdIsAnonymous();
      const link = linkUpgradedUser('beto');
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(getLastKnownEntitlement()).toBe(false);
      (
        Purchases as unknown as {__setCustomerInfo: (info: Info) => void}
      ).__setCustomerInfo(active);
      await settle();
      expect(b.value).toBeUndefined();

      anon.answer(true);
      await link;
      await settle();

      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      expect(w.restoredAs).toEqual(['beto']);
      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(w.charges).toEqual([]);
    });

    it('CONTROL — con los extras de la cuenta anterior a la vista y el logIn de beto de vuelta SIN extras: se apagan y la compra cobra, una vez, a beto', async () => {
      const w = world('ana', {ana: active});
      await initialize();
      expect(getLastKnownEntitlement()).toBe(true);
      const release = holdLogIn(w);
      const link = linkUser('beto');
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();

      release();
      await link;
      await settle();

      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
    });
  });
});

// ---------------------------------------------------------------------------
// R9-135, rama N (la 194f, 3B): el SDK arranca en un $RCAnonymousID nuevo (un
// segundo aparato, una reinstalacion), alguien compra ahi sin haber iniciado
// sesion, y entra a una cuenta que RevenueCat ya conocia con un alias anonimo.
// Ese logIn no une ni transfiere (RevenueCat, «Identifying Customers»): vuelve
// con lo de la cuenta, sin los extras, y la hoja ofrece montos (otro nivel
// cobra: R9-707, medido en la 194f). La opcion B de D6 (decidida por
// delegacion de Victor el 2026-12-01): un restorePurchases() silencioso dentro
// de requestLogIn, solo con las cuatro condiciones juntas. El mock no modela
// el servidor: cada prueba dice lo que contesta el logIn (N: sin extras) y lo
// que hace el restore (la tienda tiene la ofrenda del anonimo y la deja en el
// cliente en que esta el SDK: el alias medido en 3B, paso 6).
// ---------------------------------------------------------------------------
describe('R9-135 N — la compra del id anonimo vuelve tras un logIn que no une (opcion B de D6)', () => {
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
  const tier2 = {identifier: 'o2'} as never;
  const otherTier = {identifier: 'o1'} as never;
  const T = STORE_CALL_TIMEOUT_MS;

  /**
   * Clientes modelados: en quien esta el SDK, que tiene cada uno, a quien se
   * cobro y como quien se restauro. `merges` = el logIn UNE lo del anonimo
   * (U); por defecto no (N, lo medido en 3B). Un restore deja la ofrenda de
   * la tienda en el cliente en que esta el SDK, si la tienda tiene alguna.
   */
  function world(startAs: string, customers: Record<string, Info> = {}) {
    const w = {
      user: startAs,
      customers: {...customers},
      storeHolds: false,
      merges: false,
      charges: [] as string[],
      restoredAs: [] as string[],
    };
    const info = (id: string) => w.customers[id] ?? inactive;
    sdk.getAppUserID.mockImplementation(async () => w.user);
    sdk.isAnonymous.mockImplementation(async () =>
      w.user.startsWith('$RCAnonymousID'),
    );
    sdk.logIn.mockImplementation(async (uid: string) => {
      if (w.merges && info(w.user) === active) w.customers[uid] = active;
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
  /** 3B hasta antes de entrar: arranque en el anonimo nuevo y compra ahi, sin sesion. */
  async function boughtAsAnonymous() {
    const w = world(ANON);
    await initialize();
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(purchaseUnlock(tier2)).resolves.toEqual({status: 'success'});
    expect(w.charges).toEqual([ANON]); // CONTROL: se pago como el anonimo
    expect(getLastKnownEntitlement()).toBe(true);
    return w;
  }
  /** El proximo restorePurchases queda en vuelo; anota como quien se pregunto. */
  function holdRestore(w: ReturnType<typeof world>) {
    let answer: () => void = () => undefined;
    let fail: () => void = () => undefined;
    sdk.restorePurchases.mockImplementationOnce(() => {
      const asked = w.user;
      w.restoredAs.push(asked);
      return new Promise((res, rej) => {
        answer = () => {
          if (w.storeHolds) w.customers[asked] = active;
          res(w.customers[asked] ?? inactive);
        };
        fail = () => rej(new Error('store'));
      });
    });
    return {answer: () => answer(), fail: () => fail()};
  }
  /** El proximo logIn queda en vuelo hasta `release()`. */
  function holdLogIn(w: ReturnType<typeof world>) {
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      (uid: string) =>
        new Promise(res => {
          release = () => {
            w.user = uid;
            res({customerInfo: w.customers[uid] ?? inactive});
          };
        }),
    );
    return () => release();
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = () => new Promise(res => setImmediate(res));

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('T1 — 3B: compra como el anonimo, entra la cuenta y el logIn vuelve SIN extras: un restore silencioso los devuelve, como la cuenta', async () => {
    const w = await boughtAsAnonymous();

    await linkUser('qdly');

    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    // Antes: ningun restore, los extras apagados y la cache en 'false'.
    expect(w.restoredAs).toEqual(['qdly']);
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
    await expect(getPendingLinkUid()).resolves.toBeNull();
    expect(w.charges).toEqual([ANON]);
  });

  it('T2 — el cobro doble (R9-707): un monto de otro nivel tocado MIENTRAS el restore silencioso esta en vuelo no llama a la tienda', async () => {
    const w = await boughtAsAnonymous();
    const restoring = holdRestore(w);
    const link = linkUser('qdly');
    await settle();

    const b = track(purchaseUnlock(otherTier));
    await settle();
    expect(b.value).toBeUndefined();

    restoring.answer();
    await link;
    await settle();

    // Antes: «success», y la tienda cobraba otro nivel a quien ya habia pagado.
    expect(w.charges).toEqual([ANON]);
    expect(b.value).toEqual({status: 'alreadyOwned'});
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('T2b — lo mismo con el monto tocado mientras el logIn de la cuenta todavia esta en vuelo', async () => {
    const w = await boughtAsAnonymous();
    const release = holdLogIn(w);
    const link = linkUser('qdly');
    const b = track(purchaseUnlock(otherTier));
    await settle();
    expect(b.value).toBeUndefined(); // CONTROL: la compra espera el logIn

    release();
    await link;
    await settle();

    // Antes: «success», cobrado otra vez, ahora a la cuenta.
    expect(w.charges).toEqual([ANON]);
    expect(b.value).toEqual({status: 'alreadyOwned'});
  });

  it('T2c — el restore silencioso vence vivo; un monto tocado despues espera, y la respuesta tardia CON la ofrenda da «alreadyOwned», sin tienda', async () => {
    const w = await boughtAsAnonymous();
    jest.useFakeTimers();
    const restoring = holdRestore(w);
    const link = track(linkUser('qdly'));
    await jest.advanceTimersByTimeAsync(T);
    expect('value' in link).toBe(true); // linkUser ya resolvio, al plazo
    expect(getLastKnownEntitlement()).toBe(false);

    const b = track(purchaseUnlock(otherTier));
    await jest.advanceTimersByTimeAsync(5_000);
    expect(b.value).toBeUndefined(); // espera al restore vivo (R9-655)

    restoring.answer();
    await jest.advanceTimersByTimeAsync(0);
    expect(b.value).toEqual({status: 'alreadyOwned'});
    expect(w.charges).toEqual([ANON]);
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('un «Restaurar» tocado mientras corre el restore silencioso lo espera (el enlace en vuelo) y despues pregunta el suyo: «restored»', async () => {
    const w = await boughtAsAnonymous();
    const restoring = holdRestore(w);
    const link = linkUser('qdly');
    await settle();
    const r = track(restore());
    await settle();
    expect(w.restoredAs).toEqual(['qdly']); // solo el silencioso, en vuelo

    restoring.answer();
    await link;
    await settle();
    expect(w.restoredAs).toEqual(['qdly', 'qdly']);
    expect(r.value).toEqual({status: 'restored'});
  });

  it('T3 — CONTROL: el SDK en otra cuenta (ana, contestada CON extras) y entra beto SIN extras: ningun restore', async () => {
    const w = world(ANON, {ana: active});
    w.storeHolds = true;
    await initialize();
    await linkUser('ana');
    expect(getLastKnownEntitlement()).toBe(true);
    await linkUser('beto');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('T3b — CONTROL: en frio el SDK recuerda a ana (con extras) y entra beto SIN extras: ningun restore (el SDK no empezo anonimo)', async () => {
    const w = world('ana', {ana: active});
    w.storeHolds = true;
    await initialize();
    expect(getLastKnownEntitlement()).toBe(true);
    await linkUser('beto');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(false);
  });

  // Revisor revD2 (S203), hallazgo 3 (su mutante mu2 y la fila Q3i de su
  // sonda). «Nadie movio el SDK» es «ningun logIn habia contestado antes», no
  // «el que contesto antes era este mismo uid»: aflojada a eso no caia ninguna
  // prueba, y un segundo logIn de la misma cuenta, ya sin los extras que la
  // app seguia creyendo, restauraba solo. Con un recibo de otra cuenta en la
  // misma cuenta de Play, ese restore se lo pasa a qdly.
  it('T3c — el mismo uid otra vez: qdly ya enlazada CON extras (del servidor), los pierde sin aviso y llega otro linkUser(qdly): ningun restore, y el recibo de otra cuenta en la misma cuenta de Play no pasa a qdly', async () => {
    const w = world(ANON, {qdly: active});
    w.storeHolds = true; // el recibo de otra cuenta, en la cuenta de Play del aparato
    await initialize();
    await linkUser('qdly');
    expect(w.restoredAs).toEqual([]); // CONTROL: el anonimo no tenia nada
    // qdly pierde los extras en el servidor (un reembolso, una promo que
    // vence) y el aviso no llega: la app sigue creyendo que los tiene.
    delete w.customers.qdly;
    expect(getLastKnownEntitlement()).toBe(true); // CONTROL: (a) se cumple al pedir

    await linkUser('qdly'); // otro evento de auth, o el relink de un canje
    await settle();

    // CONTROL: el segundo logIn salio, y contesto SIN extras (c).
    expect(sdk.logIn.mock.calls).toEqual([['qdly'], ['qdly']]);
    expect(w.restoredAs).toEqual([]); // aflojada: ['qdly']
    expect(w.customers.qdly).toBeUndefined(); // qdly no se quedo ese recibo
    expect(getLastKnownEntitlement()).toBe(false);
    expect(w.charges).toEqual([]);
  });

  it('T4 — CONTROL: el anonimo SIN extras y el logIn SIN extras: ningun restore', async () => {
    const w = world(ANON);
    w.storeHolds = true;
    await initialize();
    await linkUser('qdly');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('T5 — CONTROL U: el logIn une y vuelve CON los extras: ningun restore', async () => {
    const w = await boughtAsAnonymous();
    w.merges = true;
    await linkUser('qdly');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('T6 — el restore silencioso rechaza: linkUser resuelve, queda lo que dijo el logIn, sin pendiente; un «Restaurar» despues funciona', async () => {
    const w = await boughtAsAnonymous();
    const restoring = holdRestore(w);
    const link = linkUser('qdly');
    await settle();
    expect(w.restoredAs).toEqual(['qdly']); // CONTROL: se pregunto
    restoring.fail();
    await expect(link).resolves.toBeUndefined();
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getPendingLinkUid()).resolves.toBeNull();

    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('T6b — el restore silencioso no vuelve: linkUser resuelve al plazo, sin pendiente', async () => {
    const w = await boughtAsAnonymous();
    jest.useFakeTimers();
    holdRestore(w);
    const link = track(linkUser('qdly'));
    await jest.advanceTimersByTimeAsync(T - 1);
    expect(w.restoredAs).toEqual(['qdly']); // CONTROL: se pregunto
    expect('value' in link).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect('value' in link).toBe(true);
    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getPendingLinkUid()).resolves.toBeNull();
  });

  it('T7 — otra cuenta entra y contesta mientras el restore silencioso esta en vuelo: la respuesta del restore no se aplica', async () => {
    const w = await boughtAsAnonymous();
    const restoring = holdRestore(w);
    const link = linkUser('qdly');
    await settle();
    expect(w.restoredAs).toEqual(['qdly']); // CONTROL: en vuelo

    await forgetSessionAccount();
    await linkUser('beto');
    expect(getLastKnownEntitlement()).toBe(false);
    restoring.answer(); // la foto de qdly, CON la ofrenda
    await link;
    await settle();

    expect(getLastKnownEntitlement()).toBe(false);
    await expect(getCachedEntitlement()).resolves.toBe(false);
    expect(w.restoredAs).toEqual(['qdly']); // beto no restauro
  });

  it('T8 — la cuenta salio de la sesion antes de preguntar: ningun restore', async () => {
    const w = await boughtAsAnonymous();
    const release = holdLogIn(w);
    const link = linkUser('qdly');
    await settle();
    await forgetSessionAccount();
    release();
    await link;
    await settle();
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL
    expect(w.restoredAs).toEqual([]);
  });

  // Revisor de dR135, hallazgo 1 (sonda S3). (d) solo con sessionUid no
  // alcanzaba: ana, beto, ana mientras el primer logIn de ana escribe a disco,
  // y el restore silencioso salia como beto (el SDK estaba en beto), que no
  // esta en sesion; beto se quedaba la ofrenda y ana veia la foto de beto.
  it('T8b — ana, beto, ana mientras el primer logIn de ana escribe a disco: ningun restore como beto, que no pidio', async () => {
    const w = await boughtAsAnonymous();
    const disk = SecureStore as unknown as {deleteItemAsync: jest.Mock};
    let releaseDisk: () => void = () => undefined;
    disk.deleteItemAsync.mockImplementationOnce(
      () => new Promise<void>(res => (releaseDisk = () => res())),
    );
    const first = linkUser('ana');
    await settle();
    expect(w.user).toBe('ana'); // CONTROL: el logIn de ana contesto
    setSessionAccount(null);
    await linkUser('beto');
    expect(w.user).toBe('beto'); // CONTROL: beto contesto
    setSessionAccount(null);
    const releaseAna = holdLogIn(w);
    const again = linkUser('ana'); // ana en sesion; su logIn, en vuelo
    releaseDisk();
    await settle();
    await settle();

    expect(w.restoredAs).toEqual([]); // antes: ['beto']
    releaseAna();
    await first;
    await again;
    await settle();

    expect(w.restoredAs).toEqual([]);
    expect(w.customers.beto).toBeUndefined(); // beto no se quedo la ofrenda
    expect(getLastKnownEntitlement()).toBe(false); // ana no ve la foto de beto
  });

  it('T9 — isAnonymous() rechaza en initialize(): ningun restore', async () => {
    const w = world(ANON);
    sdk.isAnonymous.mockRejectedValueOnce(new Error('native'));
    await initialize();
    await purchaseUnlock(tier2);
    expect(getLastKnownEntitlement()).toBe(true); // CONTROL: (a) se cumple
    await linkUser('qdly');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('T1b — el listener del SDK aplica el «sin extras» de la cuenta ANTES de que vuelva el logIn: el restore silencioso sale igual ((a) se lee al pedir)', async () => {
    const w = await boughtAsAnonymous();
    const push = sdk as unknown as {__setCustomerInfo: (i: Info) => void};
    sdk.logIn.mockImplementationOnce(async (uid: string) => {
      w.user = uid;
      push.__setCustomerInfo(inactive); // el listener, antes de la respuesta
      return {customerInfo: inactive};
    });

    await linkUser('qdly');

    expect(w.restoredAs).toEqual(['qdly']);
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('T9c — isAnonymous() lanza sincronico en initialize(): el listener y la primera lectura siguen, y ningun restore', async () => {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    sdk.isAnonymous.mockImplementationOnce(() => {
      throw new Error('native');
    });
    await initialize();
    expect(getLastKnownEntitlement()).toBe(true); // la primera lectura
    await linkUser('qdly');
    expect(w.restoredAs).toEqual([]);
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('T9b — un SDK sin isAnonymous(): ningun restore', async () => {
    const w = world(ANON);
    const sdkAny = sdk as unknown as {isAnonymous?: jest.Mock};
    const original = sdkAny.isAnonymous;
    sdkAny.isAnonymous = undefined;
    try {
      await initialize();
      await purchaseUnlock(tier2);
      await linkUser('qdly');
    } finally {
      sdkAny.isAnonymous = original;
    }
    expect(w.restoredAs).toEqual([]);
  });

  // R9-707: el caso que 3B puso a la vista (otro nivel cobra tras entrar) lo
  // cierran T2, T2b y T2c. La entrada misma (arranque en frio, restore
  // vencido y vivo, falla la SEGUNDA consulta) no cambia: alli los extras del
  // anonimo estan apagados, y el restore silencioso no dispara (sin (a)).
  it('R9-707, LO QUE NO CUBRE: el restore silencioso falla y un monto de otro nivel tocado despues cobra, como hoy', async () => {
    const w = await boughtAsAnonymous();
    const restoring = holdRestore(w);
    const link = linkUser('qdly');
    await settle();
    restoring.fail();
    await link;
    await expect(purchaseUnlock(otherTier)).resolves.toEqual({
      status: 'success',
    });
    expect(w.charges).toEqual([ANON, 'qdly']);
  });
});

// ---------------------------------------------------------------------------
// R9-684 (S193, carril 12 y revisores D2 y D3): una respuesta VIEJA del mismo
// cliente. Un restore o una lectura pedidos ANTES salen sin extras; mientras
// estan en vuelo, un logIn del mismo cliente contesta CON ellos (acaba de
// canjear, o pago en otro aparato). Al contestar, la respuesta vieja apagaba
// los extras (notFound, cache false) y la hoja volvia a los montos.
// ---------------------------------------------------------------------------
describe('R9-684 — una respuesta pedida antes de otra que trajo los extras no los apaga', () => {
  type Info = {
    entitlements: {active: Record<string, unknown>; all: object};
    nonSubscriptionTransactions?: unknown[];
  };
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    getOfferings: jest.Mock;
    getAppUserID: jest.Mock;
    isAnonymous: jest.Mock;
    restorePurchases: jest.Mock;
    addCustomerInfoUpdateListener: jest.Mock;
    __reset: () => void;
  };
  const active: Info = {
    entitlements: {
      active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
      all: {},
    },
  };
  const inactive: Info = {entitlements: {active: {}, all: {}}};
  const ANON = '$RCAnonymousID:x';

  /** El SDK arranca en `startAs`; cada cliente tiene lo que dice `customers`. */
  function world(startAs: string, customers: Record<string, Info> = {}) {
    const w = {user: startAs, customers: {...customers}};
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
    sdk.restorePurchases.mockImplementation(async () => info(w.user));
    return w;
  }
  /** La proxima llamada queda en vuelo hasta `answer(info)`. */
  function hold(fn: jest.Mock) {
    let answer: (info: Info) => void = () => undefined;
    fn.mockImplementationOnce(() => new Promise(res => (answer = res)));
    return (info: Info) => answer(info);
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = () => new Promise(res => setImmediate(res));
  /** Frio: el listener de AuthContext llega antes que el SDK; tibio: ana ya enlazada. */
  async function anaInSession(warm: boolean) {
    setSessionAccount('ana');
    await linkUser('ana');
    await initialize();
    if (warm) await linkUser('ana');
    expect(sdk.logIn).toHaveBeenCalledTimes(warm ? 1 : 0);
  }
  const coldAndWarm: [string, boolean][] = [
    ['en frio (ningun logIn contestado antes)', false],
    ['en tibio (ana ya enlazada en este proceso)', true],
  ];

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });

  describe.each(coldAndWarm)('%s', (_label, warm) => {
    it('restore en vuelo (sin extras) y un logIn de ana que contesta CON ellos: la respuesta vieja no los apaga («error», como una respuesta descartada)', async () => {
      const w = world('ana');
      await anaInSession(warm);
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      w.customers.ana = active; // el canje
      await linkUser('ana');
      expect(getLastKnownEntitlement()).toBe(true);
      const seen: boolean[] = [];
      onEntitlementChange(unlocked => seen.push(unlocked));
      answer(inactive); // la foto de antes del canje
      await settle();
      await settle();

      // Antes: «notFound», los extras y la cache en false.
      expect(r.value).toEqual({status: 'error'});
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(seen).toEqual([]);
      expect(sdk.getOfferings).not.toHaveBeenCalled();
    });

    it('refreshEntitlement en vuelo (sin extras) y un logIn de ana que contesta CON ellos: la lectura vieja no los apaga', async () => {
      const w = world('ana');
      await anaInSession(warm);
      const answer = hold(sdk.getCustomerInfo);
      const refresh = refreshEntitlement();
      await settle();

      w.customers.ana = active;
      await linkUser('ana');
      expect(getLastKnownEntitlement()).toBe(true);
      answer(inactive);
      await refresh;

      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    it('CONTROL (el reembolso) — un restore pedido DESPUES del logIn que trajo los extras, y que contesta sin ellos, si los apaga', async () => {
      const w = world('ana', {ana: active});
      await anaInSession(warm);
      await linkUser('ana');
      expect(getLastKnownEntitlement()).toBe(true);

      delete w.customers.ana; // reembolsada
      await expect(restore()).resolves.toEqual({status: 'notFound'});
      expect(getLastKnownEntitlement()).toBe(false);
      await expect(getCachedEntitlement()).resolves.toBe(false);
    });

    it('CONTROL (fila N del carril 12) — el logIn contesta SIN extras: el restore que contesta despues se aplica como siempre («notActivated»)', async () => {
      world('ana');
      await anaInSession(warm);
      const answer = hold(sdk.restorePurchases);
      const r = track(restore());
      await settle();

      await linkUser('ana');
      answer({
        ...inactive,
        nonSubscriptionTransactions: [
          {
            transactionIdentifier: 't1',
            productIdentifier: 'ofrenda_extras_1',
            purchaseDate: '2026-11-28T00:00:00Z',
          },
        ],
      });
      await settle();
      await settle();

      expect(r.value).toEqual({status: 'notActivated'});
      expect(getLastKnownEntitlement()).toBe(false);
    });
  });

  it('el listener del SDK aplica la respuesta del logIn antes que el propio logIn: la respuesta vieja tampoco apaga los extras', async () => {
    const w = world('ana');
    await anaInSession(true);
    const listener = sdk.addCustomerInfoUpdateListener.mock.calls[0][0] as (
      info: Info,
    ) => void;
    const answer = hold(sdk.restorePurchases);
    const r = track(restore());
    await settle();

    w.customers.ana = active;
    sdk.logIn.mockImplementationOnce(async (uid: string) => {
      w.user = uid;
      listener(active); // el SDK avisa antes de que logIn vuelva
      await settle();
      return {customerInfo: active};
    });
    await linkUser('ana');
    expect(getLastKnownEntitlement()).toBe(true);
    answer(inactive);
    await settle();
    await settle();

    expect(r.value).toEqual({status: 'error'});
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
  });

  // Ronda 2 (revisor revD2b, M3): el criterio de la 146 — una respuesta CON
  // extras nunca se descarta por esto, aunque llegue despues de otra con extras.
  it('una respuesta CON extras nunca se descarta: restore en vuelo, logIn de ana CON extras, el restore vuelve CON ellos: «restored»', async () => {
    const w = world('ana');
    await anaInSession(true);
    const answer = hold(sdk.restorePurchases);
    const r = track(restore());
    await settle();

    w.customers.ana = active;
    await linkUser('ana');
    answer(active);
    await settle();
    await settle();

    expect(r.value).toEqual({status: 'restored'});
    expect(getLastKnownEntitlement()).toBe(true);
  });

  // Ronda 2 (revisor revD2b, M1): el contador suma ANTES del dedupe. Con los
  // extras ya encendidos, el logIn que los confirma no cambia nada en
  // handleCustomerInfo, y aun asi cuenta como la respuesta mas nueva.
  it('con los extras ya encendidos antes del restore, un logIn que los confirma tambien cuenta: la respuesta vieja sin ellos no los apaga', async () => {
    world('ana', {ana: active});
    await anaInSession(true);
    expect(getLastKnownEntitlement()).toBe(true);
    const answer = hold(sdk.restorePurchases);
    const r = track(restore());
    await settle();

    await linkUser('ana'); // CON extras, igual que antes: el dedupe no cambia nada
    answer(inactive);
    await settle();
    await settle();

    expect(r.value).toEqual({status: 'error'});
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
  });

  // Ronda 2 (revisor revD2b, fila E): el contador no es por cliente; con
  // ana, beto, ana lo mueve beto. Si el logIn de ana los apago, la respuesta
  // de ana se aplica como siempre.
  it('ana, beto (CON extras), ana (SIN) con el restore de ana en vuelo: la respuesta de ana se aplica, como siempre («notFound»)', async () => {
    world('ana', {beto: active});
    await anaInSession(true);
    const answer = hold(sdk.restorePurchases);
    const r = track(restore());
    await settle();

    await forgetSessionAccount();
    await linkUser('beto');
    expect(getLastKnownEntitlement()).toBe(true);
    await forgetSessionAccount();
    await linkUser('ana');
    expect(getLastKnownEntitlement()).toBe(false);
    answer(inactive);
    await settle();
    await settle();

    expect(r.value).toEqual({status: 'notFound'});
    expect(getLastKnownEntitlement()).toBe(false);
  });

  it('la segunda pregunta del restore (X1, fila V6 del revisor D3) sale antes de un canje y contesta sin extras despues: no los apaga', async () => {
    const w = world(ANON);
    setSessionAccount('ana');
    await linkUser('ana');
    // R9-135 P1 (S202): el SDK no dice en quien esta; P1 no enlaza.
    sdk.getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
    await initialize();
    const answer = hold(sdk.restorePurchases);
    const r = track(restore());
    await settle();
    await linkUser('ana'); // el primer logIn, sin extras
    const answerAgain = hold(sdk.restorePurchases);
    answer(inactive); // la foto del anonimo: descartada; sale la segunda
    await settle();
    await settle();
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(2);

    w.customers.ana = active; // el canje: linkUser + relectura
    await linkUser('ana');
    await refreshEntitlement();
    expect(getLastKnownEntitlement()).toBe(true);
    answerAgain(inactive); // la foto de antes del canje
    await settle();
    await settle();

    expect(r.value).toEqual({status: 'error'});
    expect(getLastKnownEntitlement()).toBe(true);
    await expect(getCachedEntitlement()).resolves.toBe(true);
  });
});

// ---------------------------------------------------------------------------
// R9-709 (S193, revisor D3, fila V4): la segunda pregunta del restore (X1)
// salia sin esperar el enlace. Con ana, beto, ana durante la primera, salia
// con los dos logIn en vuelo; en el SDK un recibo va al cliente en que esta
// cuando la tienda lo reporta (R9-593), asi que podia quedar a nombre de beto.
// ---------------------------------------------------------------------------
describe('R9-709 — la segunda pregunta del restore espera el enlace de la cuenta en sesion', () => {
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
  const ANON = '$RCAnonymousID:x';
  const pkg = {identifier: 'o1'} as never;
  const T = STORE_CALL_TIMEOUT_MS;

  /**
   * La tienda tiene la ofrenda de quien pago como el anonimo: un restore se
   * la deja al cliente en que esta el SDK cuando la tienda lo reporta.
   * `logInsOut` cuenta los logIn que el SDK todavia no contesto.
   */
  function world() {
    const w = {
      user: ANON,
      customers: {} as Record<string, Info>,
      charges: [] as string[],
      restoredAs: [] as string[],
      logInsOut: 0,
      logInsOutWhenAsked: [] as number[],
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
      w.customers[w.user] = active;
      return {customerInfo: active};
    });
    return w;
  }
  type W = ReturnType<typeof world>;
  /**
   * Cada restore queda en vuelo; `report()` lo contesta: el recibo queda en
   * el cliente en que esta el SDK en ese momento.
   */
  function restoresHeld(w: W) {
    const pending: (() => void)[] = [];
    sdk.restorePurchases.mockImplementation(() => {
      w.logInsOutWhenAsked.push(w.logInsOut);
      return new Promise(res =>
        pending.push(() => {
          w.restoredAs.push(w.user);
          w.customers[w.user] = active;
          res(active);
        }),
      );
    });
    return {
      asked: () => sdk.restorePurchases.mock.calls.length,
      report: () => pending.splice(0).forEach(answer => answer()),
    };
  }
  /** El proximo logIn queda en vuelo hasta `ok()`. */
  function holdLogIn(w: W) {
    let ok: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce((uid: string) => {
      w.logInsOut += 1;
      return new Promise(res => {
        ok = () => {
          w.logInsOut -= 1;
          w.user = uid;
          res({customerInfo: w.customers[uid] ?? inactive});
        };
      });
    });
    return () => ok();
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = () => new Promise(res => setImmediate(res));
  /** Frio, SDK anonimo, ana en sesion; su restore sale como el anonimo. */
  async function anaRestoresOnAnAnonymousSdk() {
    setSessionAccount('ana');
    await linkUser('ana');
    // R9-135 P1 (S202): el SDK no dice en quien esta; P1 no enlaza.
    sdk.getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
    await initialize();
    expect(sdk.logIn).not.toHaveBeenCalled();
    return track(restore());
  }

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
    __setApiKeyForTests('test-key');
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('ana, beto, ana durante la primera pregunta: la segunda sale cuando contestaron los dos logIn, como ana; beto no se queda con la ofrenda', async () => {
    const w = world();
    const store = restoresHeld(w);
    const r = await anaRestoresOnAnAnonymousSdk();
    await settle();
    expect(store.asked()).toBe(1);

    await linkUser('ana'); // el primer logIn: contesta
    await forgetSessionAccount();
    const betoAnswers = holdLogIn(w);
    const linkBeto = linkUser('beto');
    await settle();
    setSessionAccount('ana');
    const anaAnswers = holdLogIn(w);
    const linkAna = linkUser('ana');
    await settle();

    // La primera, pedida como el anonimo (la tienda la reporta ya en ana):
    // se descarta, y toca la segunda.
    store.report();
    await settle();
    await settle();
    betoAnswers();
    await linkBeto;
    await settle();
    store.report(); // la tienda reporta con el SDK en beto
    await settle();
    anaAnswers();
    await linkAna;
    await settle();
    await settle();
    store.report();
    await settle();
    await settle();

    // Antes: la segunda salia con 2 logIn en vuelo, el recibo quedaba en beto
    // y el restore de ana terminaba en «error».
    expect(w.logInsOutWhenAsked).toEqual([0, 0]);
    expect(w.restoredAs).toEqual(['ana', 'ana']);
    expect(w.customers.beto).toBeUndefined();
    expect(r.value).toEqual({status: 'restored'});
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('un logIn de ana que FALLA (y su reintento tambien) no frena la segunda pregunta: sale cuando volvio, como ana, y quien pago no queda en los montos', async () => {
    const w = world();
    const store = restoresHeld(w);
    const r = await anaRestoresOnAnAnonymousSdk();
    await settle();
    await linkUser('ana');
    let fail: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(() => {
      w.logInsOut += 1;
      return new Promise((_res, rej) => {
        fail = () => {
          w.logInsOut -= 1;
          rej(new Error('net'));
        };
      });
    });
    const linkAna = linkUser('ana'); // un evento de auth mas de ana
    await settle();
    // Queda anotado como pendiente y se reintenta una vez (R9-135): falla tambien.
    sdk.logIn.mockRejectedValueOnce(new Error('net'));

    store.report();
    await settle();
    await settle();
    fail();
    await linkAna;
    await settle();
    await settle();
    store.report();
    await settle();
    await settle();

    // Antes: la segunda salia con ese logIn en vuelo.
    expect(w.logInsOutWhenAsked).toEqual([0, 0]);
    expect(sdk.logIn).toHaveBeenCalledTimes(3);
    expect(w.restoredAs).toEqual(['ana', 'ana']);
    expect(r.value).toEqual({status: 'restored'});
    expect(getLastKnownEntitlement()).toBe(true);
    // Tomar ese fallo por un «no» dejaba «error», los montos, y este toque cobraba.
    await expect(purchaseUnlock(pkg)).resolves.toEqual({
      status: 'alreadyOwned',
    });
    expect(w.charges).toEqual([]);
  });

  it('ana, beto, ana donde contesta el logIn de beto y el de ana FALLA (y su reintento): no hay segunda pregunta, «error», y beto no se queda con la ofrenda', async () => {
    const w = world();
    const store = restoresHeld(w);
    const r = await anaRestoresOnAnAnonymousSdk();
    await settle();
    await linkUser('ana');
    await forgetSessionAccount();
    const betoAnswers = holdLogIn(w);
    const linkBeto = linkUser('beto');
    await settle();
    setSessionAccount('ana');
    let fail: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(() => {
      w.logInsOut += 1;
      return new Promise((_res, rej) => {
        fail = () => {
          w.logInsOut -= 1;
          rej(new Error('net'));
        };
      });
    });
    const linkAna = linkUser('ana');
    await settle();
    sdk.logIn.mockRejectedValueOnce(new Error('net')); // el reintento

    store.report(); // la primera, como el anonimo: se descarta
    await settle();
    await settle();
    betoAnswers();
    await linkBeto;
    await settle();
    store.report(); // la tienda reporta con el SDK en beto
    await settle();
    fail();
    await linkAna;
    await settle();
    await settle();
    store.report();
    await settle();
    await settle();

    // RevenueCat contesta por beto: preguntar ahora seria restaurar para beto.
    expect(store.asked()).toBe(1);
    expect(sdk.logIn).toHaveBeenCalledTimes(4);
    expect(w.customers.beto).toBeUndefined();
    expect(r.value).toEqual({status: 'error'});
  });

  it('el camino 3 — si el enlace que espera NO vuelve: restore() contesta «error» en su plazo, sigue vivo, y una compra espera su plazo sin llamar a la tienda', async () => {
    const w = world();
    const store = restoresHeld(w);
    jest.useFakeTimers();
    const r = await anaRestoresOnAnAnonymousSdk();
    await jest.advanceTimersByTimeAsync(0);
    await linkUser('ana');
    holdLogIn(w); // nunca contesta
    void linkUser('ana');
    await jest.advanceTimersByTimeAsync(0);

    store.report(); // la primera, a los 0 s: la segunda espera el enlace
    await jest.advanceTimersByTimeAsync(0);
    expect(store.asked()).toBe(1);
    await jest.advanceTimersByTimeAsync(T);
    expect(r.value).toEqual({status: 'error'});

    const b = track(purchaseUnlock(pkg));
    await jest.advanceTimersByTimeAsync(T - 1);
    expect(b.value).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(b.value).toEqual({status: 'error', message: 'Timed out'});
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
    expect(store.asked()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// R9-135 P1 (S202, rama aparte sobre la opcion B) — al terminar initialize(),
// la cuenta en sesion cuyo SDK NO esta en su uid se enlaza. Clientes
// modelados como en «R9-135 N»: en quien esta el SDK, que tiene cada uno, a
// quien se cobro y como quien se restauro. `merges` = el logIn desde un
// anonimo UNE lo de ese anonimo (U); por defecto no (N, lo medido en 3B). Un
// restore deja la ofrenda de la tienda en el cliente en que esta el SDK.
// ---------------------------------------------------------------------------
describe('R9-135 P1 — initialize() enlaza a la cuenta en sesion (sobre la opcion B)', () => {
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

  function world(startAs: string, customers: Record<string, Info> = {}) {
    const w = {
      user: startAs,
      customers: {...customers},
      storeHolds: false,
      merges: false,
      charges: [] as string[],
      restoredAs: [] as string[],
    };
    const info = (id: string) => w.customers[id] ?? inactive;
    sdk.getAppUserID.mockImplementation(async () => w.user);
    sdk.isAnonymous.mockImplementation(async () =>
      w.user.startsWith('$RCAnonymousID'),
    );
    sdk.logIn.mockImplementation(async (uid: string) => {
      if (
        w.merges &&
        w.user.startsWith('$RCAnonymousID') &&
        info(w.user) === active
      ) {
        w.customers[uid] = active;
      }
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
  /** 5b: la cuenta en sesion; la compra quedo en el anonimo (un build sin P1). */
  function boughtUnderTheAnonymousId(merges: boolean) {
    const w = world(ANON, {[ANON]: active});
    w.storeHolds = true;
    w.merges = merges;
    return w;
  }
  /** El proximo logIn queda en vuelo hasta `release()`. */
  function holdLogIn(w: ReturnType<typeof world>) {
    let release: () => void = () => undefined;
    sdk.logIn.mockImplementationOnce(
      (uid: string) =>
        new Promise(res => {
          release = () => {
            w.user = uid;
            res({customerInfo: w.customers[uid] ?? inactive});
          };
        }),
    );
    return () => release();
  }
  function track<R>(p: Promise<R>): {value?: R} {
    const box: {value?: R} = {};
    void p.then(v => (box.value = v));
    return box;
  }
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
  };
  /** Un arranque en frio: AuthContext avisa antes de initialize(). */
  async function coldStart(account: string | null) {
    __resetForTests();
    __setApiKeyForTests('test-key');
    if (account !== null) await linkUser(account);
    else setSessionAccount(null);
    await initialize();
  }

  beforeEach(async () => {
    __resetForTests();
    sdk.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    await setPendingLinkUid(null);
  });

  it.each([
    ['N (el logIn no une: la opcion B restaura)', false, ['qdly']],
    ['U (el logIn une: ningun restore)', true, []],
  ])(
    'filas 5b y 5c, supuesto %s: la cuenta vuelve en frio con la compra en el anonimo; se enlaza y conserva los extras, sin cobrar',
    async (_label, merges, restoredAs) => {
      const w = boughtUnderTheAnonymousId(merges);

      await coldStart('qdly');

      // Antes: ningun logIn; el SDK seguia en el anonimo (con los extras).
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.user).toBe('qdly');
      expect(w.restoredAs).toEqual(restoredAs);
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      // El arranque siguiente: el SDK ya esta en la cuenta; ni logIn ni restore.
      sdk.logIn.mockClear();
      await coldStart('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.restoredAs).toEqual(restoredAs);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    },
  );

  it('la cuenta tiene la ofrenda en RevenueCat (de otro aparato) y el anonimo no: al enlazar la ve', async () => {
    const w = world(ANON, {qdly: active});
    await coldStart('qdly');
    // Antes: false (el SDK en el anonimo, sin nada).
    expect(getLastKnownEntitlement()).toBe(true);
    expect(w.restoredAs).toEqual([]);
  });

  it('el hueco: la primera lectura cae (R9-594); P1 lee otra vez ANTES de enlazar, y B devuelve los extras (N)', async () => {
    const w = boughtUnderTheAnonymousId(false);
    sdk.getCustomerInfo.mockRejectedValueOnce(offline);

    await coldStart('qdly');

    // Sin la lectura previa: el logIn sale con lastKnownUnlocked en null, B
    // no se dispara y quien pago queda sin extras (el hueco de D6 §2).
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(w.restoredAs).toEqual(['qdly']);
    expect(getLastKnownEntitlement()).toBe(true);
    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);
    expect(sdk.getCustomerInfo.mock.invocationCallOrder[1]).toBeLessThan(
      sdk.logIn.mock.invocationCallOrder[0],
    );
    expect(w.charges).toEqual([]);
  });

  it('el hueco: si la lectura de P1 tambien cae, no enlaza en este arranque ni anota nada; el arranque siguiente enlaza, con B', async () => {
    const w = boughtUnderTheAnonymousId(false);
    sdk.getCustomerInfo
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline);

    await coldStart('qdly');

    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(w.user).toBe(ANON);
    await expect(getPendingLinkUid()).resolves.toBeNull();

    await coldStart('qdly');
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(w.restoredAs).toEqual(['qdly']);
    expect(getLastKnownEntitlement()).toBe(true);
    expect(w.charges).toEqual([]);
  });

  it('la raiz de la 151: beto vuelve en frio sin pendiente con el SDK en ana; se enlaza a beto, que ve lo suyo, sin restore', async () => {
    const w = world('ana', {ana: active});
    w.storeHolds = true;

    await coldStart('beto');

    // Antes: ningun logIn, y beto veia los extras de ana en cada arranque.
    expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    expect(getLastKnownEntitlement()).toBe(false);
    expect(w.restoredAs).toEqual([]); // B no corre: el SDK no estaba en un anonimo
    // Sin lectura previa con el SDK en otra cuenta (B no puede dispararse).
    expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
    // «Restaurar» trae la ofrenda de la cuenta de Play del aparato (el panel).
    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(w.charges).toEqual([]);
  });

  it('la raiz de la 151, sin red: el logIn de P1 cae, queda anotado (el SDK en otra cuenta) y la compra lo reintenta: se cobra a beto, no a ana', async () => {
    const w = world('ana');
    sdk.logIn.mockRejectedValueOnce(offline);

    await coldStart('beto');
    await expect(getPendingLinkUid()).resolves.toBe('beto');

    await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
    // Antes: sin logIn ni pendiente, la compra iba a ana.
    expect(sdk.logIn.mock.calls).toEqual([['beto'], ['beto']]);
    expect(w.charges).toEqual(['beto']);
  });

  it('un monto tocado mientras el logIn de P1 esta en vuelo lo espera: con la compra del anonimo (N), «alreadyOwned» y la tienda no se llama', async () => {
    const w = boughtUnderTheAnonymousId(false);
    __resetForTests();
    __setApiKeyForTests('test-key');
    await linkUser('qdly');
    const release = holdLogIn(w);
    const init = initialize();
    await settle();
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo

    const b = track(purchaseUnlock(pkg));
    await settle();
    expect(b.value).toBeUndefined();

    release();
    await init;
    await settle();
    expect(b.value).toEqual({status: 'alreadyOwned'});
    expect(w.charges).toEqual([]);
  });

  it('un «Restaurar» tocado mientras el logIn de P1 esta en vuelo lo espera, y restaura como la cuenta', async () => {
    const w = boughtUnderTheAnonymousId(false);
    __resetForTests();
    __setApiKeyForTests('test-key');
    await linkUser('qdly');
    const release = holdLogIn(w);
    const init = initialize();
    await settle();
    const r = track(restore());
    await settle();
    expect(w.restoredAs).toEqual([]);

    release();
    await init;
    await settle();
    expect(r.value).toEqual({status: 'restored'});
    expect(w.restoredAs.length).toBeGreaterThan(0);
    expect(w.restoredAs.every(id => id === 'qdly')).toBe(true);
    expect(w.charges).toEqual([]);
  });

  it.each([
    ['un anonimo de Firebase en sesion (R9-119)', ANON, null],
    ['el SDK ya esta en la cuenta', 'qdly', 'qdly'],
  ])('CONTROL — %s: ningun logIn', async (_label, sdkOn, account) => {
    world(sdkOn, {[sdkOn]: active});
    await coldStart(account);
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(getLastKnownEntitlement()).toBe(true);
  });

  it('CONTROL — si el SDK no dice en quien esta, no se enlaza (como antes)', async () => {
    const w = boughtUnderTheAnonymousId(false);
    sdk.getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
    await coldStart('qdly');
    expect(sdk.logIn).not.toHaveBeenCalled();
    expect(w.user).toBe(ANON);
    expect(getLastKnownEntitlement()).toBe(true);
  });

  // LO QUE NO CUBRE (para Victor, dinero): con N, si el restore silencioso de
  // B falla tras el logIn de P1, quien pago como el anonimo queda sin extras
  // hasta «Restaurar», tambien en los arranques siguientes (el SDK ya esta en
  // la cuenta: ni P1 ni B vuelven a correr). Antes de P1 no habia logIn y los
  // veia. Fija lo que pasa hoy en la rama, no lo que deberia.
  it('LO QUE NO CUBRE — N y el restore silencioso falla: sin extras hasta «Restaurar» (antes, con extras)', async () => {
    const w = boughtUnderTheAnonymousId(false);
    sdk.restorePurchases.mockRejectedValueOnce(new Error('store'));

    await coldStart('qdly');
    expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
    expect(getLastKnownEntitlement()).toBe(false);
    await coldStart('qdly');
    expect(getLastKnownEntitlement()).toBe(false);

    await expect(restore()).resolves.toEqual({status: 'restored'});
    expect(getLastKnownEntitlement()).toBe(true);
    expect(w.charges).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Revisor revD (S202, ronda 2): una prueba por pieza de P1 que ninguna otra
  // discriminaba (sus mutantes M3, M5, M6, M7, M8, M9 y M11). Cada una mide a
  // quien se cobra, si se ven los extras o si la compra espera.
  // -------------------------------------------------------------------------
  describe('las piezas de P1, una por una', () => {
    afterEach(() => {
      jest.clearAllTimers();
      jest.useRealTimers();
    });
    /** El proximo `fn` queda en vuelo hasta `release(valor)`. */
    function holdNext<T>(fn: jest.Mock) {
      let release: (v: T) => void = () => undefined;
      fn.mockImplementationOnce(() => new Promise<T>(res => (release = res)));
      return (v: T) => release(v);
    }

    it('M3 — la sesion se relee tras los awaits de P1: si ana cierra sesion mientras P1 pregunta, no se la enlaza y la compra del anonimo no va a ana', async () => {
      const w = world(ANON);
      const answerWho = holdNext<string>(sdk.getAppUserID);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('ana');
      const init = initialize();
      await settle();
      await forgetSessionAccount(); // ana sale con P1 en vuelo
      answerWho(ANON);
      await init;
      await settle();

      expect(sdk.logIn).not.toHaveBeenCalled();
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]);
    });

    it('M5 — con el SDK en OTRA cuenta, P1 enlaza sin leer: caidas las dos lecturas, el logIn de beto se pide, y la compra se cobra a beto (no a ana)', async () => {
      const w = world('ana');
      sdk.getCustomerInfo
        .mockRejectedValueOnce(offline)
        .mockRejectedValueOnce(offline);

      await coldStart('beto');

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
    });

    it('M6 — la lectura de P1 no pisa una respuesta mas nueva (R9-587): la compra hecha en la primera lectura contesta antes, y quien pago conserva los extras', async () => {
      const w = world(ANON);
      w.storeHolds = true; // la tienda tiene lo que se compra aqui
      // La primera lectura queda en vuelo y cae; la de P1 queda en vuelo con
      // la foto de ANTES de la compra.
      let failFirst: () => void = () => undefined;
      sdk.getCustomerInfo.mockImplementationOnce(
        () => new Promise((_res, rej) => (failFirst = () => rej(offline))),
      );
      const answerP1Read = holdNext<Info>(sdk.getCustomerInfo);
      const answerBuy = holdNext<{customerInfo: Info}>(sdk.purchasePackage);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = initialize();
      await settle();
      const b = track(purchaseUnlock(pkg)); // va a la tienda: nada en vuelo
      await settle();
      failFirst();
      await settle(); // P1 pregunta y lee (en vuelo)
      w.charges.push(w.user);
      w.customers[w.user] = active;
      answerBuy({customerInfo: active});
      await settle();
      expect(b.value).toEqual({status: 'success'});
      answerP1Read(inactive); // la foto vieja, sin la compra
      await init;
      await settle();

      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([ANON]);
    });

    it('M7 — P1 no pisa la marca de un logIn de la cuenta ya pedido: la compra lo espera y se cobra a qdly, no al anonimo', async () => {
      const w = world(ANON);
      const answerFirstRead = holdNext<Info>(sdk.getCustomerInfo);
      const releaseLogIn = holdLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      const init = initialize();
      await settle();
      // El evento de auth llega con el SDK ya configurado: su linkUser pide
      // el logIn (en vuelo) mientras initialize() espera su lectura.
      const link = linkUser('qdly');
      await settle();
      answerFirstRead(inactive);
      await init;
      await settle();
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined(); // espera el logIn de qdly

      releaseLogIn();
      await link;
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['qdly']);
    });

    it('M8 — el getAppUserID de P1 tiene plazo: si no contesta, a los 30 s initialize() termina y una compra ya no espera', async () => {
      const w = world(ANON);
      sdk.getAppUserID.mockImplementationOnce(() => new Promise(() => {}));
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = track(initialize().then(() => 'done'));
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
      expect(sdk.logIn).not.toHaveBeenCalled(); // P1 desiste sin enlazar

      // Sin plazo, la compra esperaria a P1 para siempre (y venceria sola).
      const b = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(0);
      expect(b.value).toEqual({status: 'success'});
      expect(init.value).toBe('done');
      // R9-857 (a) — P1 dejo el aviso: la compra lee y enlaza antes de cobrar.
      // Antes iba a la tienda sin logIn, con qdly en sesion: w.charges = [ANON].
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.charges).toEqual(['qdly']);
    });

    it('M9 — la lectura previa tiene plazo: si no contesta, a los 30 s P1 desiste (sin enlazar) y una compra ya no espera', async () => {
      const w = world(ANON);
      sdk.getCustomerInfo
        .mockRejectedValueOnce(offline)
        .mockImplementationOnce(() => new Promise(() => {}));
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = track(initialize().then(() => 'done'));
      await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
      expect(init.value).toBe('done');
      expect(sdk.logIn).not.toHaveBeenCalled();

      const b = track(purchaseUnlock(pkg));
      await jest.advanceTimersByTimeAsync(0);
      expect(b.value).toEqual({status: 'success'});
      // R9-834 — P1 dejo el aviso: la compra lee y enlaza antes de cobrar.
      // Antes iba a la tienda sin logIn: w.charges = [ANON].
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.charges).toEqual(['qdly']);
    });

    it('M11 — si el logIn de P1 cae, la compra que lo esperaba NO cobra (R9-593); la siguiente cobra como hoy, al anonimo', async () => {
      const w = world(ANON);
      let fail: () => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        () => new Promise((_res, rej) => (fail = () => rej(offline))),
      );
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = initialize();
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined();

      fail();
      await init;
      await settle();
      expect(b.value).toEqual({
        status: 'error',
        message: 'Account link failed',
      });
      expect(w.charges).toEqual([]);
      // Un logIn caido en un anonimo no se anota: el toque siguiente cobra.
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]);
    });
  });

  // -------------------------------------------------------------------------
  // R9-135 P2 (S202) — linkUpgradedUser con el SDK en un $RCAnonymousID: el
  // anonimo que compro pasa a Google (linkWithCredential, mismo uid) y se
  // enlaza, una vez leido lo del anonimo; si el logIn no une (N), B restaura.
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // R9-809 (S207; filas H1 y H2 de revD; decidido por Victor el 2026-12-03:
  // leer SIEMPRE antes de enlazar) — el hueco de la lectura caida seguia
  // abierto por linkUser: con nada leido en el proceso y el SDK en el
  // anonimo, el evento de auth siguiente o el relink de un canje enlazaban
  // SIN leer; con N, B no se disparaba y quien pago como el anonimo quedaba
  // sin extras hasta «Restaurar» (y otro monto cobraba). Ahora linkUser lee
  // antes, como P1, y si esa lectura cae no enlaza. Cada caso mide si se ven
  // los extras, a quien se cobra o si la tienda espera.
  // -------------------------------------------------------------------------
  describe('R9-809 — linkUser lee antes de enlazar desde un $RCAnonymousID con nada leido', () => {
    /** El proximo `fn` queda en vuelo hasta `release(valor)`. */
    function holdNext<T>(fn: jest.Mock) {
      let release: (v: T) => void = () => undefined;
      fn.mockImplementationOnce(() => new Promise<T>(res => (release = res)));
      return (v: T) => release(v);
    }
    /** La proxima lectura queda en vuelo: contesta (lo que el SDK tenga entonces) o cae. */
    function heldRead(w: ReturnType<typeof world>) {
      let answer: () => void = () => undefined;
      let fail: () => void = () => undefined;
      sdk.getCustomerInfo.mockImplementationOnce(
        () =>
          new Promise((res, rej) => {
            answer = () => res(w.customers[w.user] ?? inactive);
            fail = () => rej(offline);
          }),
      );
      return {answer: () => answer(), fail: () => fail()};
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

    it('H1 — el evento de auth llega tras un initialize() cuya lectura cayo (N): lee, enlaza, y B devuelve los extras del anonimo, sin cobrar', async () => {
      const w = boughtUnderTheAnonymousId(false);
      readsDown();
      await coldStart(null);
      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1); // CONTROL: nada leido
      readsUp(w);

      setSessionAccount('qdly');
      await linkUser('qdly');

      // Antes: el logIn salia sin leer; con N, sin restore y sin extras.
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.restoredAs).toEqual(['qdly']);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);
      expect(sdk.getCustomerInfo.mock.invocationCallOrder[1]).toBeLessThan(
        sdk.logIn.mock.invocationCallOrder[0],
      );
      expect(w.charges).toEqual([]);
    });

    it('H2 — caidas las dos lecturas del arranque (P1 no enlazo), el linkUser siguiente (otro evento de auth, el relink de un canje) lee antes: extras, y el frio siguiente no pide nada', async () => {
      const w = boughtUnderTheAnonymousId(false);
      readsDown();
      await coldStart('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
      readsUp(w);

      await linkUser('qdly');

      // Antes: enlazaba sin leer y los extras quedaban apagados.
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.restoredAs).toEqual(['qdly']);
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      sdk.logIn.mockClear();
      await coldStart('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    it('si esa lectura tambien cae, no enlaza: el SDK sigue en el anonimo, la cache no se toca y nada queda anotado; el linkUser siguiente, con red, enlaza con B', async () => {
      const w = boughtUnderTheAnonymousId(false);
      await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true'); // de un proceso anterior
      readsDown();
      await coldStart(null);

      setSessionAccount('qdly');
      await expect(linkUser('qdly')).resolves.toBeUndefined();

      // Antes: logIn sin leer; con N la cache pasaba a `false`, la hoja
      // ofrecia los montos y otro monto cobraba a quien ya habia pagado.
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.user).toBe(ANON);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      await expect(getPendingLinkUid()).resolves.toBeNull();

      readsUp(w);
      await linkUser('qdly');
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    it('un «Restaurar» tocado mientras lee, y la lectura cae: no se enlaza y la tienda se llama como antes (restaura como el anonimo, no «error»)', async () => {
      const w = boughtUnderTheAnonymousId(false);
      readsDown();
      await coldStart(null);
      const read = heldRead(w);
      setSessionAccount('qdly');
      const link = linkUser('qdly');
      await settle();
      const r = track(restore());
      await settle();
      expect(w.restoredAs).toEqual([]); // CONTROL: espera la lectura

      read.fail();
      await link;
      await settle();
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(r.value).toEqual({status: 'restored'});
      expect(w.restoredAs).toEqual([ANON]);
      expect(w.charges).toEqual([]);
    });

    it('pieza — con el SDK en OTRA cuenta no hay lectura previa: caidas las lecturas, el logIn de beto se pide y la compra se cobra a beto (no a ana)', async () => {
      const w = world('ana', {ana: active});
      readsDown();
      await coldStart(null);

      setSessionAccount('beto');
      await linkUser('beto');

      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
    });

    // Construido: para llegar a «el SDK arranco en un anonimo, nada leido y
    // un logIn YA contestado» hace falta un pendiente en disco con el SDK en
    // un anonimo y una respuesta de logIn que no se puede leer. Fija que la
    // lectura previa es solo para el anonimo en que el SDK arranco (la
    // condicion (b) de B), no para una cuenta.
    it('pieza — con un logIn ya contestado en el proceso (el SDK en una cuenta) tampoco: caidas las lecturas, el logIn de beto se pide y la compra se cobra a beto', async () => {
      const w = world(ANON);
      await setPendingLinkUid('ana');
      readsDown();
      sdk.logIn.mockImplementationOnce(async (uid: string) => {
        w.user = uid;
        return {customerInfo: {}};
      });
      await coldStart('ana');
      expect(sdk.logIn.mock.calls).toEqual([['ana']]); // CONTROL
      expect(w.user).toBe('ana');

      setSessionAccount('beto');
      await linkUser('beto');

      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]);
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
    });

    it('pieza — la sesion se relee tras la lectura: si la cuenta cierra sesion mientras lee, no se la enlaza y la compra del anonimo sigue en el anonimo', async () => {
      const w = boughtUnderTheAnonymousId(false);
      readsDown();
      await coldStart(null);
      const read = heldRead(w);
      setSessionAccount('ana');
      const link = linkUser('ana');
      await settle();
      await forgetSessionAccount(); // ana sale con la lectura en vuelo
      read.answer();
      await link;
      await settle();

      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.user).toBe(ANON);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('pieza — entra OTRA cuenta mientras lee: solo se enlaza a la que esta en sesion, y la compra se le cobra a ella', async () => {
      const w = world(ANON);
      readsDown();
      await coldStart(null);
      const readOfAna = heldRead(w);
      const readOfBeto = heldRead(w);
      setSessionAccount('ana');
      const a = linkUser('ana');
      await settle();
      setSessionAccount('beto');
      const b = linkUser('beto');
      await settle();
      readOfBeto.answer();
      await settle();
      readOfAna.answer(); // la de ana contesta DESPUES: sin releer, su logIn salia ultimo
      await a;
      await b;
      await settle();

      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      expect(w.user).toBe('beto');
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
    });

    it('pieza — un monto tocado mientras lee espera la lectura y el logIn: con la compra del anonimo (N), «alreadyOwned» y la tienda no se llama', async () => {
      const w = boughtUnderTheAnonymousId(false);
      readsDown();
      await coldStart(null);
      const read = heldRead(w);
      setSessionAccount('qdly');
      const link = linkUser('qdly');
      await settle();
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined();
      expect(w.charges).toEqual([]);

      read.answer();
      await link;
      await settle();
      // Antes: el logIn (N) ya habia apagado los extras y el monto cobraba.
      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(w.restoredAs).toEqual(['qdly']);
      expect(w.charges).toEqual([]);
    });

    it('pieza — nadie tenia extras: un monto tocado mientras lee se cobra a la cuenta, no al anonimo', async () => {
      const w = world(ANON);
      readsDown();
      await coldStart(null);
      const read = heldRead(w);
      setSessionAccount('qdly');
      const link = linkUser('qdly');
      await settle();
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(w.charges).toEqual([]);

      read.answer();
      await link;
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['qdly']);
    });

    it('pieza — el evento de auth entre configure y el fin de initialize(): P1 le deja la cuenta a linkUser (un solo logIn), y un monto tocado con ese logIn en vuelo lo espera', async () => {
      const w = boughtUnderTheAnonymousId(false);
      const firstRead = heldRead(w); // la de initialize()
      const linkRead = heldRead(w); // la de linkUser
      const answerWho = holdNext<string>(sdk.getAppUserID); // la de P1, si pregunta
      const release = holdLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      setSessionAccount(null);
      const init = initialize();
      await settle();
      setSessionAccount('qdly');
      const link = linkUser('qdly'); // el evento de auth, con nada leido
      await settle();
      expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: lee antes
      firstRead.answer(); // initialize() sigue hasta P1
      await settle();
      linkRead.answer(); // linkUser pide su logIn, que queda en vuelo
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
      answerWho(ANON);
      await settle();

      // Sin anotar la cuenta en el turno de linkUser, P1 pasaba a ser el
      // enlace en vuelo, asentaba al ver este logIn pedido y el monto iba a
      // la tienda con el SDK todavia en el anonimo.
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined();
      expect(w.charges).toEqual([]);

      release();
      await link;
      await init;
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(b.value).toEqual({status: 'alreadyOwned'});
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    it('pieza — con algo ya leido no espera nada: el logIn se pide en el mismo turno (como antes)', async () => {
      world(ANON);
      await coldStart(null);
      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1); // CONTROL: leido

      setSessionAccount('qdly');
      const link = linkUser('qdly');
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      await link;
      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
    });

    it('pieza — dos eventos de auth de la misma cuenta leyendo a la vez: si la lectura del segundo cae, un monto tocado con el logIn del primero en vuelo lo espera y se cobra a la cuenta', async () => {
      const w = world(ANON);
      readsDown();
      await coldStart(null);
      const read = heldRead(w); // la del primero; la del segundo cae
      const release = holdLogIn(w);
      setSessionAccount('qdly');
      const first = linkUser('qdly');
      await settle();
      const second = linkUser('qdly');
      await settle();
      read.answer();
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo

      // Sin asentar con el primero, el segundo (el ultimo enlace en vuelo)
      // asentaba al caer su lectura y el monto iba a la tienda en el anonimo.
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(b.value).toBeUndefined();
      expect(w.charges).toEqual([]);

      release();
      await first;
      await second;
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['qdly']);
    });

    // R9-809 variante (S207b): antes, este monto se cobraba al anonimo con
    // beto sin enlazar. Ahora la compra relee antes de cobrar; la lectura
    // sigue caida y la venta se niega sin cobrar (no por el plazo: no espera
    // a ana).
    it('pieza — …y no espera al enlace de OTRA cuenta: con ana todavia leyendo, la lectura de beto cae; su monto relee, cae otra vez y se niega sin cobrar (no queda esperando a ana)', async () => {
      const w = world(ANON);
      readsDown();
      await coldStart(null);
      heldRead(w); // la de ana: no vuelve
      setSessionAccount('ana');
      void linkUser('ana');
      await settle();
      setSessionAccount('beto');
      const beto = track(linkUser('beto').then(() => 'fin'));
      await settle();

      expect(beto.value).toBe('fin');
      expect(sdk.logIn).not.toHaveBeenCalled();
      const out = await purchaseUnlock(pkg);
      expect(w.charges).toEqual([]);
      expect(out).toEqual({status: 'error', message: 'Account link failed'});
      expect(sdk.logIn).not.toHaveBeenCalled();
    });

    // R9-809 variante (S207b; filas H1c2, N1, N6, H1f de dM2 y revM2): un
    // linkUser que no enlazo porque su lectura cayo deja a la cuenta sin
    // enlazar con el SDK en el anonimo. Sin la variante, el monto siguiente
    // se cobraba a ese anonimo (a quien ya tenia los extras en la cuenta, o
    // ya los habia pagado como el anonimo). Ahora la compra lee y enlaza antes
    // de cobrar; si no puede, se niega sin cobrar.
    it.each([
      [
        'H1c2 (el evento de auth en caliente)',
        async () => {
          await coldStart(null);
          setSessionAccount('qdly');
        },
      ],
      [
        'N1 (P1 no enlazo y el relink de un canje)',
        async () => {
          await coldStart('qdly');
          expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
        },
      ],
    ])(
      '%s — la lectura del linkUser cae donde el logIn pasaria; la red vuelve y toca un monto: la compra lee y enlaza antes, y la cuenta ya tenia los extras: «alreadyOwned», nada cobrado al anonimo',
      async (_label, start) => {
        const w = world(ANON, {qdly: active}); // extras de otro aparato o de un regalo
        readsDown();
        await start();
        await linkUser('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: no enlazo
        expect(w.user).toBe(ANON);
        readsUp(w);
        const readsBefore = sdk.getCustomerInfo.mock.calls.length;

        const out = await purchaseUnlock(pkg);

        // Antes: {status: 'success'} y w.charges = [ANON].
        expect(w.charges).toEqual([]);
        expect(out).toEqual({status: 'alreadyOwned'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.user).toBe('qdly');
        expect(getLastKnownEntitlement()).toBe(true);
        // La compra leyo (el anonimo) antes de pedir el logIn.
        expect(
          sdk.getCustomerInfo.mock.invocationCallOrder[readsBefore],
        ).toBeLessThan(sdk.logIn.mock.invocationCallOrder[0]);
        // Lo que hace la hoja con «alreadyOwned»: restaura, como la cuenta.
        await expect(restore()).resolves.toEqual({status: 'restored'});
        expect(w.restoredAs).toEqual(['qdly']);
        expect(w.charges).toEqual([]);
      },
    );

    it('N6 — lo mismo con el logIn caido: el 1er toque se niega sin cobrar, el 2o tambien (vuelve a intentar enlazar), y el 3o con red enlaza: «alreadyOwned», nada cobrado', async () => {
      const w = world(ANON, {qdly: active});
      readsDown();
      await coldStart(null);
      setSessionAccount('qdly');
      await linkUser('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: no enlazo
      readsUp(w);
      const logInOk = sdk.logIn.getMockImplementation();
      sdk.logIn.mockImplementation(async () => {
        throw offline;
      });

      const linkFailed = {status: 'error', message: 'Account link failed'};
      // Antes: el 1er toque cobraba al anonimo ({status: 'success'}).
      const first = await purchaseUnlock(pkg);
      expect(w.charges).toEqual([]);
      expect(first).toEqual(linkFailed);
      expect(sdk.logIn).toHaveBeenCalledTimes(1);
      // Con el aviso borrado al reintentar (la v1 de revM2), este cobraba.
      const second = await purchaseUnlock(pkg);
      expect(w.charges).toEqual([]);
      expect(second).toEqual(linkFailed);
      expect(sdk.logIn).toHaveBeenCalledTimes(2);
      expect(w.user).toBe(ANON);

      sdk.logIn.mockImplementation(logInOk);
      await expect(purchaseUnlock(pkg)).resolves.toEqual({
        status: 'alreadyOwned',
      });
      expect(w.charges).toEqual([]);
      expect(w.user).toBe('qdly');
      expect(getLastKnownEntitlement()).toBe(true);
      // La hoja restaura: como la cuenta, no como el anonimo.
      await expect(restore()).resolves.toEqual({status: 'restored'});
      expect(w.restoredAs).toEqual(['qdly']);
      expect(w.charges).toEqual([]);
    });

    it('H1f — compro como el anonimo (N), la cache dice extras; la lectura del linkUser cae y SIGUE caida: el monto tocado relee, cae y se niega sin cobrar (ni al anonimo que ya pago)', async () => {
      const w = boughtUnderTheAnonymousId(false);
      await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true'); // de un proceso anterior
      readsDown();
      await coldStart(null);
      setSessionAccount('qdly');
      await linkUser('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: no enlazo
      const readsBefore = sdk.getCustomerInfo.mock.calls.length;

      const out = await purchaseUnlock(pkg);

      // Antes: {status: 'success'} y w.charges = [ANON] (un 2o pago).
      expect(w.charges).toEqual([]);
      expect(out).toEqual({status: 'error', message: 'Account link failed'});
      expect(sdk.getCustomerInfo.mock.calls.length).toBe(readsBefore + 1);
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.user).toBe(ANON);
      await expect(getCachedEntitlement()).resolves.toBe(true);
    });

    // R9-836 (revM3, S207b) — las tres guardas de retryUnreadLink no tenian
    // prueba: sin ellas (mutaciones Y1, Y2, Y3) las demas seguian verdes.
    // T1 y T2 caen sin releer la sesion tras la lectura del reintento (Y2);
    // T1 cae tambien sin mirar si la cuenta del aviso esta en sesion (Y3);
    // T3 cae si un logIn contestado no retira el aviso (Y1).
    describe('R9-836 — las guardas de retryUnreadLink', () => {
      /** qdly en sesion, el SDK en el anonimo: su linkUser no enlazo porque la lectura cayo. */
      async function unlinkedAfterAFailedRead() {
        const w = world(ANON);
        readsDown();
        await coldStart(null);
        setSessionAccount('qdly');
        await linkUser('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: no enlazo
        return w;
      }
      const linkFailed = {status: 'error', message: 'Account link failed'};

      it('T1 — la cuenta cierra sesion durante la lectura del reintento: ni logIn ni cobro; despues, sin nadie en sesion, el monto va a la tienda como siempre', async () => {
        const w = await unlinkedAfterAFailedRead();
        const read = heldRead(w);
        const tap = track(purchaseUnlock(pkg));
        await settle();
        await forgetSessionAccount();
        read.answer();
        await settle();

        expect(w.charges).toEqual([]);
        expect(tap.value).toEqual(linkFailed);
        expect(sdk.logIn).not.toHaveBeenCalled();
        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]);
        expect(sdk.logIn).not.toHaveBeenCalled();
      });

      it('T2 — entra beto durante la lectura del reintento: ningun logIn de qdly y nada cobrado; el monto siguiente se cobra a beto', async () => {
        const w = await unlinkedAfterAFailedRead();
        const read = heldRead(w);
        const tap = track(purchaseUnlock(pkg));
        await settle();
        setSessionAccount('beto');
        const readBeto = heldRead(w);
        const l = linkUser('beto');
        await settle();
        read.answer();
        await settle();

        expect(w.charges).toEqual([]);
        expect(tap.value).toEqual(linkFailed);
        readBeto.answer();
        await l;
        expect(sdk.logIn.mock.calls).toEqual([['beto']]);
        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(w.charges).toEqual(['beto']);
      });

      it('T3 — el aviso se retira: otro evento de auth enlaza con red, y el monto siguiente no lee ni pide otro logIn', async () => {
        const w = await unlinkedAfterAFailedRead();
        readsUp(w);
        await linkUser('qdly');
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        const reads = sdk.getCustomerInfo.mock.calls.length;

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(w.charges).toEqual(['qdly']);
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
        expect(sdk.getCustomerInfo.mock.calls.length).toBe(reads);
      });
    });

    // R9-834 (dM2v; por delegacion, 2026-12-07: medir y, si se reproduce,
    // arreglar con el aviso) — P1 no enlazaba cuando su lectura caia y no
    // dejaba el aviso: en un frio SIN linkUser posterior, el monto iba a la
    // tienda sin leer ni enlazar (las filas N1 de arriba tienen ese linkUser).
    describe('R9-834 — P1 deja el aviso de «sin enlazar» cuando su lectura cae', () => {
      it.each([
        [
          'la cuenta ya tenia los extras (otro aparato, un regalo): «alreadyOwned», nada cobrado',
          {qdly: active},
          {status: 'alreadyOwned'},
          [],
        ],
        [
          'la cuenta no los tenia: se cobra a la cuenta, no al anonimo',
          {},
          {status: 'success'},
          ['qdly'],
        ],
      ])(
        'frio con la cuenta en sesion, caen las dos lecturas (P1 no enlaza) y no hay otro linkUser; la red vuelve y toca un monto: la compra lee y enlaza antes — %s',
        async (_label, customers, outcome, charges) => {
          const w = world(ANON, customers);
          readsDown();
          await coldStart('qdly');
          expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
          expect(w.user).toBe(ANON);
          readsUp(w);
          const readsBefore = sdk.getCustomerInfo.mock.calls.length;

          const out = await purchaseUnlock(pkg);

          // Antes: {status: 'success'} y w.charges = [ANON], sin lectura ni logIn.
          expect(out).toEqual(outcome);
          expect(w.charges).toEqual(charges);
          expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
          expect(w.user).toBe('qdly');
          expect(
            sdk.getCustomerInfo.mock.invocationCallOrder[readsBefore],
          ).toBeLessThan(sdk.logIn.mock.invocationCallOrder[0]);
          expect(getLastKnownEntitlement()).toBe(true);
        },
      );

      it('las lecturas SIGUEN caidas y el anonimo ya habia pagado (N, la cache dice extras): el monto relee, cae y se niega sin cobrar', async () => {
        const w = boughtUnderTheAnonymousId(false);
        await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true'); // de un proceso anterior
        readsDown();
        await coldStart('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
        const readsBefore = sdk.getCustomerInfo.mock.calls.length;

        const out = await purchaseUnlock(pkg);

        // Antes: {status: 'success'} y w.charges = [ANON] (un 2o pago).
        expect(w.charges).toEqual([]);
        expect(out).toEqual({status: 'error', message: 'Account link failed'});
        expect(sdk.getCustomerInfo.mock.calls.length).toBe(readsBefore + 1);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(w.user).toBe(ANON);
        await expect(getCachedEntitlement()).resolves.toBe(true);
        await expect(getPendingLinkUid()).resolves.toBeNull();
      });

      it('«Restaurar» no cambia: tras esa lectura caida llama a la tienda como antes (como el anonimo), sin logIn', async () => {
        const w = boughtUnderTheAnonymousId(false);
        readsDown();
        await coldStart('qdly');

        await expect(restore()).resolves.toEqual({status: 'restored'});
        expect(w.restoredAs).toEqual([ANON]);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
      });
    });

    // R9-857 (a) (revM y d2, S210; la regla de R9-834, por la misma
    // delegacion) — P1 tampoco dejaba el aviso cuando el SDK no decia en
    // quien estaba (getAppUserID() rechaza, o no contesta y vence su plazo):
    // con la cuenta en sesion, el monto iba a la tienda sin leer ni enlazar,
    // por quien estuviera el SDK (el anonimo, o la cuenta que salio).
    describe('R9-857 (a) — P1 deja el aviso cuando el SDK no dice en quien esta', () => {
      afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
      });
      type How = 'rechaza' | 'no contesta';
      /**
       * Un frio con `account` en sesion y un getAppUserID() que rechaza o no
       * contesta nunca; el reloj (falso) avanza `ms`: a los 30 s vence el
       * plazo de P1.
       */
      async function coldStartNotKnowingWho(
        account: string,
        how: How,
        ms = STORE_CALL_TIMEOUT_MS,
      ) {
        if (how === 'rechaza') {
          sdk.getAppUserID.mockRejectedValue(new Error('native'));
        } else {
          sdk.getAppUserID.mockImplementation(() => new Promise(() => {}));
        }
        jest.useFakeTimers({
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser(account);
        const init = track(initialize().then(() => 'done'));
        await jest.advanceTimersByTimeAsync(ms);
        return init;
      }
      const linkFailed = {status: 'error', message: 'Account link failed'};

      it.each([
        [
          'rechaza',
          'la cuenta ya tenia los extras (otro aparato, un regalo): «alreadyOwned», nada cobrado',
          {qdly: active},
          {status: 'alreadyOwned'},
          [],
        ],
        [
          'rechaza',
          'la cuenta no los tenia: se cobra a la cuenta, no al anonimo',
          {},
          {status: 'success'},
          ['qdly'],
        ],
        [
          'no contesta',
          'la cuenta ya tenia los extras (otro aparato, un regalo): «alreadyOwned», nada cobrado',
          {qdly: active},
          {status: 'alreadyOwned'},
          [],
        ],
        [
          'no contesta',
          'la cuenta no los tenia: se cobra a la cuenta, no al anonimo',
          {},
          {status: 'success'},
          ['qdly'],
        ],
      ] as [How, string, Record<string, Info>, object, string[]][])(
        'frio con la cuenta en sesion y getAppUserID() %s (P1 no enlaza); toca un monto: la compra lee y enlaza antes — %s',
        async (how, _label, customers, outcome, charges) => {
          const w = world(ANON, customers);
          const init = await coldStartNotKnowingWho('qdly', how);
          expect(init.value).toBe('done');
          expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
          expect(w.user).toBe(ANON);

          const out = await purchaseUnlock(pkg);

          // Antes: {status: 'success'} y w.charges = [ANON], sin logIn.
          expect(out).toEqual(outcome);
          expect(w.charges).toEqual(charges);
          expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
          expect(w.user).toBe('qdly');
        },
      );

      it('el SDK estaba en OTRA cuenta (ana, la que salio) y beto en sesion: el monto se cobra a beto, no a ana', async () => {
        const w = world('ana');
        await coldStartNotKnowingWho('beto', 'rechaza');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});

        // Antes: w.charges = ['ana'], sin logIn.
        expect(w.charges).toEqual(['beto']);
        expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      });

      it('el SDK en OTRA cuenta (ana) y el logIn del reintento cae: beto queda anotado como siempre (notePendingLink) y nada se cobra; el monto siguiente reintenta y se cobra a beto', async () => {
        const w = world('ana');
        sdk.logIn.mockRejectedValueOnce(offline);
        await coldStartNotKnowingWho('beto', 'rechaza');

        // Antes: {status: 'success'} y w.charges = ['ana'], sin logIn.
        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(w.charges).toEqual([]);
        await expect(getPendingLinkUid()).resolves.toBe('beto');

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['beto'], ['beto']]);
        expect(w.charges).toEqual(['beto']);
        await expect(getPendingLinkUid()).resolves.toBeNull();
      });

      it('un monto tocado con P1 todavia esperando al SDK: espera; al vencer el plazo de P1 lee, enlaza y se cobra a la cuenta', async () => {
        const w = world(ANON);
        const init = await coldStartNotKnowingWho('qdly', 'no contesta', 5_000);
        expect(init.value).toBeUndefined(); // CONTROL: P1 en vuelo

        const tap = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(24_000);
        expect(tap.value).toBeUndefined();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(1_000);
        // Antes: a los 30 s salia a la tienda como el anonimo.
        expect(tap.value).toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.charges).toEqual(['qdly']);
      });

      it('las lecturas tambien caidas (nada leido): el monto relee, cae y se niega sin cobrar; con la red de vuelta, el siguiente lee, enlaza y se cobra a la cuenta', async () => {
        const w = world(ANON);
        readsDown();
        await coldStartNotKnowingWho('qdly', 'rechaza');
        const readsBefore = sdk.getCustomerInfo.mock.calls.length;

        // Antes: {status: 'success'} y w.charges = [ANON].
        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(sdk.getCustomerInfo.mock.calls.length).toBe(readsBefore + 1);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        await expect(getPendingLinkUid()).resolves.toBeNull();

        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.charges).toEqual(['qdly']);
      });

      it('el logIn del reintento cae (en el anonimo no se anota): el monto se niega sin cobrar; cuando vuelve, el siguiente se cobra a la cuenta', async () => {
        const w = world(ANON);
        sdk.logIn.mockRejectedValueOnce(offline);
        await coldStartNotKnowingWho('qdly', 'rechaza');

        // Antes: {status: 'success'} y w.charges = [ANON], sin logIn.
        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        await expect(getPendingLinkUid()).resolves.toBeNull();

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly'], ['qdly']]);
        expect(w.charges).toEqual(['qdly']);
      });

      it('con el SDK mudo (R9-835: isAnonymous() no contesta) el monto se niega al momento, sin leer ni enlazar; cuando contesta, el siguiente lee, enlaza y se cobra a la cuenta', async () => {
        const w = world(ANON);
        let answer: (v: boolean) => void = () => undefined;
        sdk.isAnonymous.mockImplementation(
          () => new Promise<boolean>(res => (answer = res)),
        );
        await coldStartNotKnowingWho('qdly', 'rechaza');
        const reads = sdk.getCustomerInfo.mock.calls.length;

        // Antes: {status: 'success'} y w.charges = [ANON].
        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(sdk.getCustomerInfo.mock.calls.length).toBe(reads);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();

        answer(true);
        await settle();
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.charges).toEqual(['qdly']);
      });

      it.each([
        ['rechaza', 'despues de que P1 desistio'],
        ['no contesta', 'con P1 todavia esperando al SDK'],
      ] as [How, string][])(
        'la cuenta que cerro sesion no frena (getAppUserID() %s; sale %s): sin nadie en sesion el monto va a la tienda como siempre, sin logIn',
        async how => {
          const w = world(ANON);
          await coldStartNotKnowingWho('qdly', how, 10_000);
          await forgetSessionAccount();
          await jest.advanceTimersByTimeAsync(20_000);

          await expect(purchaseUnlock(pkg)).resolves.toEqual({
            status: 'success',
          });
          expect(w.charges).toEqual([ANON]);
          expect(sdk.logIn).not.toHaveBeenCalled();
        },
      );

      // revM (S211), K1 — la guarda `sessionUid === uid` del aviso es
      // portante: sin ella P1, al vencer, pisaba con la cuenta que salio el
      // aviso que la que entro acababa de dejar, y el monto de esta iba a
      // la tienda sin enlazar ({status: 'success'}, w.charges = [ANON]).
      it('K1 — con P1 esperando al SDK sale qdly y entra beto, cuya lectura cae (su aviso); al vencer, P1 no pisa ese aviso: el monto de beto se niega sin cobrar, y con la red de vuelta se cobra a beto', async () => {
        const w = world(ANON);
        readsDown();
        const init = await coldStartNotKnowingWho(
          'qdly',
          'no contesta',
          10_000,
        );
        expect(init.value).toBeUndefined(); // CONTROL: P1 en vuelo
        await forgetSessionAccount();
        setSessionAccount('beto');
        await linkUser('beto');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: beto sin enlazar
        await jest.advanceTimersByTimeAsync(20_000); // vence P1 (qdly)
        expect(init.value).toBe('done');

        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(w.charges).toEqual([]);
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(sdk.logIn).not.toHaveBeenCalled();

        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['beto']]);
        expect(w.charges).toEqual(['beto']);
      });

      // revM (S211), K15 — lo mismo para la guarda gemela, la del aviso de
      // R9-834 (la lectura de P1): getAppUserID() contesta y es esa lectura
      // la que queda en vuelo hasta su plazo.
      it('K15 (R9-834) — con la lectura de P1 en vuelo sale qdly y entra beto, cuya lectura cae (su aviso); al vencer, P1 no pisa ese aviso: el monto de beto se niega sin cobrar, y con la red de vuelta se cobra a beto', async () => {
        const w = world(ANON);
        readsDown();
        sdk.getCustomerInfo
          .mockRejectedValueOnce(offline) // la primera de initialize()
          .mockImplementationOnce(() => new Promise(() => {})); // la de P1
        jest.useFakeTimers({
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser('qdly');
        const init = track(initialize().then(() => 'done'));
        await jest.advanceTimersByTimeAsync(10_000);
        expect(init.value).toBeUndefined(); // CONTROL: la lectura de P1 en vuelo
        await forgetSessionAccount();
        setSessionAccount('beto');
        await linkUser('beto');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: beto sin enlazar
        await jest.advanceTimersByTimeAsync(20_000); // vence la lectura de P1
        expect(init.value).toBe('done');

        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(w.charges).toEqual([]);
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(sdk.logIn).not.toHaveBeenCalled();

        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['beto']]);
        expect(w.charges).toEqual(['beto']);
      });

      it('el anonimo sin cuenta no cambia: P1 ni pregunta, y el monto va a la tienda como siempre', async () => {
        const w = world(ANON);
        sdk.getAppUserID.mockRejectedValue(new Error('native'));
        await coldStart(null);

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]);
        expect(sdk.getAppUserID).not.toHaveBeenCalled();
        expect(sdk.logIn).not.toHaveBeenCalled();
      });

      it('«Restaurar» no cambia: llama a la tienda como antes (como el anonimo), sin logIn', async () => {
        const w = boughtUnderTheAnonymousId(false);
        await coldStartNotKnowingWho('qdly', 'rechaza');

        await expect(restore()).resolves.toEqual({status: 'restored'});
        expect(w.restoredAs).toEqual([ANON]);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
      });

      it('un «Restaurar» tocado con P1 todavia esperando al SDK: al vencer el plazo de P1 llama a la tienda como antes (no «error»)', async () => {
        const w = boughtUnderTheAnonymousId(false);
        await coldStartNotKnowingWho('qdly', 'no contesta', 5_000);

        const r = track(restore());
        await jest.advanceTimersByTimeAsync(24_000);
        expect(r.value).toBeUndefined();
        expect(w.restoredAs).toEqual([]);

        await jest.advanceTimersByTimeAsync(1_000);
        expect(r.value).toEqual({status: 'restored'});
        expect(w.restoredAs).toEqual([ANON]);
        expect(sdk.logIn).not.toHaveBeenCalled();
      });

      // LO QUE CUESTA: sin saber en quien esta el SDK no se distingue «ya
      // esta en esta cuenta» de «esta en el anonimo»: tambien ahi se lee
      // antes, y con las lecturas caidas la venta se niega (antes cobraba, a
      // la cuenta correcta).
      it('LO QUE CUESTA — el SDK ya estaba en la cuenta: con las lecturas caidas el monto se niega (antes se cobraba a la cuenta); con la red de vuelta pide un logIn de mas y se cobra a la cuenta', async () => {
        const w = world('qdly');
        readsDown();
        await coldStartNotKnowingWho('qdly', 'rechaza');

        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(w.charges).toEqual([]);
        expect(sdk.logIn).not.toHaveBeenCalled();

        readsUp(w);
        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.charges).toEqual(['qdly']);
      });

      // R9-869 (S212, decidido por Victor): un getAppUserID() que CONTESTA
      // algo que no es un id tambien deja el aviso. Antes no lo dejaba y el
      // monto iba a la tienda por el anonimo (w.charges = [ANON], sin logIn).
      // Mas casos en s212-r9-870-reintento-pregunta.test.ts.
      it.each([
        ['undefined', undefined],
        ['«»', ''],
      ])(
        'R9-869 — getAppUserID() contesta %s: P1 no enlaza pero deja el aviso; el monto enlaza antes y se cobra a la cuenta',
        async (_label, answer) => {
          const w = world(ANON);
          sdk.getAppUserID.mockImplementation(async () => answer);
          await coldStart('qdly');

          await expect(purchaseUnlock(pkg)).resolves.toEqual({
            status: 'success',
          });
          expect(w.charges).toEqual(['qdly']);
          expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        },
      );
    });

    // R9-835 (revM3, Q1; por delegacion, 2026-12-07: un plazo, y al vencer
    // ni enlazar ni cobrar) — con nada leido, linkUser esperaba SIN plazo a
    // que el SDK dijera si arranco en un anonimo: con un isAnonymous() que no
    // contesta quedaba en vuelo todo el proceso, y cada monto y cada
    // «Restaurar» vencian a los 30 s. El plazo es STORE_CALL_TIMEOUT_MS.
    // Ronda 2 (revM, S210): SOLO linkUser tiene plazo. Mientras el SDK no
    // diga si arranco en un anonimo, el monto de la cuenta con aviso se niega
    // al momento, sin leer, sin logIn y sin tienda. Las otras esperas de
    // isAnonymous() (B, notePendingLink) siguen sin plazo, como la base: con
    // plazo, al vencer salia a la tienda el monto que esperaba (RB1, RB2,
    // T3) o se cobraba a la cuenta que salio (H1, H2).
    describe('R9-835 — isAnonymous() no contesta: la espera de linkUser tiene plazo', () => {
      afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
      });
      const fakeTimers = () =>
        jest.useFakeTimers({
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
      const mute = () =>
        sdk.isAnonymous.mockImplementation(() => new Promise(() => undefined));
      /**
       * isAnonymous() no contesta (se suelta a mano) y la lectura del
       * arranque cayo: nada leido. La red vuelve y entra qdly.
       */
      async function silentSdk(w: ReturnType<typeof world>) {
        let answer: (v: boolean) => void = () => undefined;
        sdk.isAnonymous.mockImplementation(
          () => new Promise<boolean>(res => (answer = res)),
        );
        readsDown();
        await coldStart(null);
        expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1); // CONTROL: nada leido
        readsUp(w);
        setSessionAccount('qdly');
        fakeTimers();
        return (v: boolean) => answer(v);
      }
      const linkFailed = {status: 'error', message: 'Account link failed'};
      const timedOut = {status: 'error', message: 'Timed out'};

      it('Q1 — al vencer, linkUser termina SIN logIn y el monto que lo esperaba NO se cobra (con la red de vuelta); la respuesta tardia no dispara nada y el evento de auth siguiente lee y enlaza', async () => {
        const w = world(ANON);
        const answerLate = await silentSdk(w);

        const link = track(linkUser('qdly').then(() => 'done'));
        await jest.advanceTimersByTimeAsync(1_000);
        const tap = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1_001);
        expect(link.value).toBeUndefined(); // CONTROL: en vuelo hasta el plazo
        expect(tap.value).toBeUndefined();

        await jest.advanceTimersByTimeAsync(1);
        // Antes: linkUser en vuelo para siempre; el monto, 'Timed out' a sus 30 s.
        expect(link.value).toBe('done');
        expect(tap.value).toEqual(linkFailed);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
        expect(w.user).toBe(ANON);
        expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);

        // El SDK contesta tarde: la llamada vencida no pide nada.
        answerLate(true);
        await jest.advanceTimersByTimeAsync(0);
        await settle();
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
        // La llamada siguiente si lo lee: como siempre, lee y enlaza.
        await linkUser('qdly');
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);
        expect(sdk.getCustomerInfo.mock.invocationCallOrder[1]).toBeLessThan(
          sdk.logIn.mock.invocationCallOrder[0],
        );
        expect(w.charges).toEqual([]);
      });

      it('un «Restaurar» que esperaba ese enlace da «error» una vez, sin llamar a la tienda; el siguiente la llama', async () => {
        const w = world(ANON);
        await silentSdk(w);

        void linkUser('qdly');
        await jest.advanceTimersByTimeAsync(1_000);
        const r = track(restore());
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 1_000);

        expect(r.value).toEqual({status: 'error'});
        expect(w.restoredAs).toEqual([]);
        expect(sdk.logIn).not.toHaveBeenCalled();
        // Antes: 'error' a los 30 s, cada vez.
        const again = track(restore());
        await jest.advanceTimersByTimeAsync(0);
        expect(again.value).toEqual({status: 'notFound'});
        expect(w.restoredAs).toEqual([ANON]);
      });

      it.each([
        ['que arranco en un anonimo', true],
        ['que NO arranco en un anonimo', false],
      ])(
        'queda el aviso y el SDK sigue mudo: cada monto se niega AL MOMENTO, sin leer, sin logIn y sin tienda (con la red de vuelta); el SDK dice tarde %s: el monto siguiente lee, enlaza y se cobra a la cuenta',
        async (_label, lateAnswer) => {
          const w = world(ANON);
          const answerLate = await silentSdk(w);
          void linkUser('qdly');
          await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
          expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: vencio sin enlazar

          // Sin el aviso: {status: 'success'} y w.charges = [ANON]. Con el
          // reintento sin mirar al SDK (el diseño anterior): leia, pedia el
          // logIn y cobraba a qdly, y ese logIn podia acabar en B o en
          // notePendingLink, que esperan al SDK sin plazo.
          for (let i = 0; i < 2; i++) {
            const tap = track(purchaseUnlock(pkg));
            await jest.advanceTimersByTimeAsync(0);
            expect(tap.value).toEqual(linkFailed);
          }
          expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(1);
          expect(sdk.logIn).not.toHaveBeenCalled();
          expect(sdk.purchasePackage).not.toHaveBeenCalled();

          answerLate(lateAnswer);
          await jest.advanceTimersByTimeAsync(0);
          await settle();
          expect(sdk.logIn).not.toHaveBeenCalled(); // nadie toma sola la respuesta tardia
          const after = track(purchaseUnlock(pkg));
          await jest.advanceTimersByTimeAsync(0);
          expect(after.value).toEqual({status: 'success'});
          expect(w.charges).toEqual(['qdly']);
          expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
          expect(sdk.getCustomerInfo.mock.invocationCallOrder[1]).toBeLessThan(
            sdk.logIn.mock.invocationCallOrder[0],
          );
        },
      );

      it('el aviso de P1 (R9-834) con el SDK mudo: lo mismo; el monto se niega al momento, sin leer ni enlazar, aunque la red haya vuelto', async () => {
        const w = world(ANON, {qdly: active});
        mute();
        readsDown();
        await coldStart('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 no enlazo
        readsUp(w);
        const reads = sdk.getCustomerInfo.mock.calls.length;

        // El diseño anterior: leia y enlazaba ({status: 'alreadyOwned'}).
        await expect(purchaseUnlock(pkg)).resolves.toEqual(linkFailed);
        expect(sdk.getCustomerInfo.mock.calls.length).toBe(reads);
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
        expect(w.user).toBe(ANON);
      });

      it('un logIn contestado retira el aviso aunque el SDK siga mudo: el monto va a la tienda, a la cuenta ya enlazada', async () => {
        const w = world(ANON);
        mute();
        readsDown();
        await coldStart('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: P1 dejo el aviso
        readsUp(w);
        // «Restaurar» contesta (como el anonimo): ya hay algo leido, y el
        // evento de auth siguiente enlaza al momento, sin esperar al SDK.
        await expect(restore()).resolves.toEqual({status: 'notFound'});
        await linkUser('qdly');
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);

        await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
        expect(w.charges).toEqual(['qdly']);
        expect(sdk.logIn).toHaveBeenCalledTimes(1);
      });

      // revM (S210), H1 y H2 — el aviso nunca se borra (lo retira un logIn
      // contestado). Con el plazo de notePendingLink elegido por ese aviso
      // (el diseño anterior), a beto, ya enlazado una vez, con el SDK en ana
      // y su logIn caido, no se le anotaba nada al vencer: el monto siguiente
      // daba {status: 'success'} y w.charges = ['ana']. H1s: si el SDK
      // contesta tarde que no es anonimo, beto queda anotado, como siempre.
      it.each([
        [
          'H1 (el aviso de P1, R9-834)',
          async (w: ReturnType<typeof world>) => {
            readsDown();
            await coldStart('beto');
            readsUp(w);
          },
        ],
        [
          'H2 (el aviso de linkUser por la lectura caida, R9-809)',
          async (w: ReturnType<typeof world>) => {
            readsDown();
            await coldStart(null);
            setSessionAccount('beto');
            await linkUser('beto');
            readsUp(w);
          },
        ],
      ])(
        '%s — beto tuvo el aviso y despues enlazo; pasa ana; vuelve beto, su logIn rechaza y el SDK no dice si es anonimo: ese enlace espera sin plazo y el monto vence SIN cobrar a ana; con la respuesta tardia beto queda anotado',
        async (_label, noticed) => {
          const w = world(ANON, {ana: active});
          await noticed(w);
          expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: quedo el aviso
          await linkUser('beto');
          await forgetSessionAccount();
          setSessionAccount('ana');
          await linkUser('ana');
          await forgetSessionAccount();
          setSessionAccount('beto');
          expect(sdk.logIn.mock.calls).toEqual([['beto'], ['ana']]); // CONTROL
          expect(w.user).toBe('ana');
          sdk.logIn.mockImplementation(async () => {
            throw offline;
          });
          let answerLate: (v: boolean) => void = () => undefined;
          sdk.isAnonymous.mockImplementation(
            () => new Promise<boolean>(res => (answerLate = res)),
          );
          fakeTimers();

          const link = track(linkUser('beto').then(() => 'done'));
          await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS + 1);
          const tap = track(purchaseUnlock(pkg));
          await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
          expect(w.charges).toEqual([]);
          expect(sdk.purchasePackage).not.toHaveBeenCalled();
          expect(tap.value).toEqual(timedOut);
          expect(w.restoredAs).toEqual([]);
          expect(link.value).toBeUndefined(); // sigue esperando al SDK
          await expect(getPendingLinkUid()).resolves.toBeNull();

          answerLate(false);
          await jest.advanceTimersByTimeAsync(0);
          await settle();
          expect(link.value).toBe('done');
          await expect(getPendingLinkUid()).resolves.toBe('beto');
          expect(w.charges).toEqual([]);
        },
      );

      // revM (S210), RB1 y RB2 — con plazo en la espera de B (el diseño
      // anterior), al vencer el enlace decia `true` y el monto que esperaba
      // salia a la tienda solo, sin otro toque (w.charges = ['qdly']). B
      // espera sin plazo, como la base: initialize() o linkUser siguen en
      // vuelo (Q1f, previo: LO QUE NO CUBRE) y la tienda no se llama.
      it.each([
        [
          'RB1 (en frio: enlaza P1)',
          async () => {
            fakeTimers();
            __resetForTests();
            __setApiKeyForTests('test-key');
            await linkUser('qdly');
            return track(initialize().then(() => 'done'));
          },
        ],
        [
          'RB2 (el evento de auth llega con lo del anonimo ya leido)',
          async () => {
            await coldStart(null);
            expect(getLastKnownEntitlement()).toBe(true); // CONTROL: leido
            setSessionAccount('qdly');
            fakeTimers();
            return track(linkUser('qdly').then(() => 'done'));
          },
        ],
      ])(
        '%s — la compra en el anonimo (N) y el SDK mudo: el logIn apaga los extras, B espera, y el monto tocado en esa espera NUNCA sale a la tienda',
        async (_label, start) => {
          const w = boughtUnderTheAnonymousId(false);
          mute();
          const linking = await start();
          await jest.advanceTimersByTimeAsync(5_000);
          expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: enlazo (N)
          expect(getLastKnownEntitlement()).toBe(false);

          const tap = track(purchaseUnlock(pkg));
          await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS - 4_998);
          expect(sdk.purchasePackage).not.toHaveBeenCalled();
          await jest.advanceTimersByTimeAsync(5_000);
          expect(tap.value).toEqual(timedOut);
          expect(sdk.purchasePackage).not.toHaveBeenCalled();
          expect(w.charges).toEqual([]);
          expect(w.restoredAs).toEqual([]);
          expect(linking.value).toBeUndefined();
        },
      );

      it('T3 — la cuenta sale durante el plazo: sin nadie en sesion el monto va a la tienda como siempre (el anonimo); vuelve la cuenta, su logIn (N) deja a B esperando, y el monto tocado ahi NO sale a la tienda', async () => {
        const w = world(ANON);
        await silentSdk(w);
        const first = track(linkUser('qdly').then(() => 'done'));
        await jest.advanceTimersByTimeAsync(10_000);
        await forgetSessionAccount();
        await jest.advanceTimersByTimeAsync(21_000);
        expect(first.value).toBe('done');

        // Nadie en sesion: ningun aviso que mirar, y el SDK mudo no niega nada.
        const anonymousTap = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(0);
        expect(anonymousTap.value).toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]);

        setSessionAccount('qdly');
        void linkUser('qdly');
        await jest.advanceTimersByTimeAsync(5_000);
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: enlazo (N)
        const tap = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
        // El diseño anterior: B desistia y este monto salia solo ([ANON, 'qdly']).
        expect(tap.value).toEqual(timedOut);
        expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
        expect(w.charges).toEqual([ANON]);
      });

      // Fija lo que pasa hoy, no lo que deberia: la espera de notePendingLink
      // no tiene plazo, tampoco sin ningun aviso. Con plazo y sin anotar
      // nada, el monto siguiente iba a la tienda en la cuenta que salio
      // (medido: {status: 'success'} y w.charges = ['ana']); anotar sin saber
      // es una decision de dinero que nadie tomo.
      it('LO QUE NO CUBRE — el SDK en ana, entra beto, su logIn rechaza y el SDK no dice si es anonimo: ese enlace sigue en vuelo; los montos vencen sin cobrar a ana', async () => {
        const w = world('ana', {ana: active});
        await coldStart(null);
        mute();
        sdk.logIn.mockImplementation(async () => {
          throw offline;
        });
        setSessionAccount('beto');
        fakeTimers();
        void linkUser('beto');
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);

        const tap = track(purchaseUnlock(pkg));
        await jest.advanceTimersByTimeAsync(STORE_CALL_TIMEOUT_MS);
        expect(tap.value).toEqual(timedOut);
        expect(sdk.purchasePackage).not.toHaveBeenCalled();
        expect(w.charges).toEqual([]);
        expect(w.restoredAs).toEqual([]);
      });
    });

    // LO QUE NO CUBRE: la cuenta queda anotada (requestedUid) aunque la
    // lectura de linkUser caiga, asi que P1 tampoco la enlaza en ese proceso.
    // Nada se apaga ni se cobra solo; enlaza el linkUser o el frio siguiente.
    // Fija lo que pasa hoy, no lo que deberia.
    it('LO QUE NO CUBRE — el evento de auth llega con la primera lectura en vuelo y SU lectura cae: P1 no la enlaza en este proceso (los extras del anonimo siguen a la vista); el frio siguiente enlaza con B', async () => {
      const w = boughtUnderTheAnonymousId(false);
      const firstRead = heldRead(w); // la de initialize()
      sdk.getCustomerInfo.mockRejectedValueOnce(offline); // la de linkUser
      __resetForTests();
      __setApiKeyForTests('test-key');
      setSessionAccount(null);
      const init = initialize();
      await settle();
      setSessionAccount('qdly');
      await linkUser('qdly');
      firstRead.answer();
      await init;
      await settle();

      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.user).toBe(ANON);
      expect(getLastKnownEntitlement()).toBe(true);

      await coldStart('qdly');
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });
  });

  describe('P2 — linkUpgradedUser desde un $RCAnonymousID', () => {
    /** Fila 6 hasta antes de pasar a Google: compra como el anonimo, sin sesion. */
    async function boughtAsAnonymous(merges: boolean) {
      const w = world(ANON);
      w.merges = merges;
      await coldStart(null);
      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]); // CONTROL
      return w;
    }

    it.each([
      ['N (B restaura)', false, ['qdly']],
      ['U (une)', true, []],
    ])(
      'fila 6, supuesto %s: compro como anonimo y pasa a Google en la misma sesion; se enlaza y conserva los extras, sin cobrar',
      async (_label, merges, restoredAs) => {
        const w = await boughtAsAnonymous(merges);

        await linkUpgradedUser('qdly');

        // Antes: ningun logIn; el SDK seguia en el anonimo (con los extras).
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(w.restoredAs).toEqual(restoredAs);
        expect(getLastKnownEntitlement()).toBe(true);
        sdk.logIn.mockClear();
        await coldStart('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled();
        expect(getLastKnownEntitlement()).toBe(true);
        expect(w.charges).toEqual([ANON]);
      },
    );

    it('fila 6, en OTRO aparato con OTRA cuenta de Play: la cuenta trae los extras (antes, sin extras)', async () => {
      const w = await boughtAsAnonymous(false);
      await linkUpgradedUser('qdly');
      // El otro aparato: un anonimo nuevo y una tienda sin esa compra.
      w.user = '$RCAnonymousID:dos0';
      w.storeHolds = false;
      w.restoredAs = [];
      sdk.logIn.mockClear();

      await coldStart('qdly');

      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.restoredAs).toEqual([]);
      expect(w.charges).toEqual([ANON]);
    });

    it.each([['linkUser antes'], ['linkUpgradedUser antes']])(
      'fila 6 con 6b (Firebase tambien avisa), N, %s: un solo restore, los extras se quedan, sin cobrar',
      async order => {
        const w = await boughtAsAnonymous(false);

        if (order === 'linkUser antes') {
          await linkUser('qdly');
          await linkUpgradedUser('qdly');
        } else {
          await linkUpgradedUser('qdly');
          await linkUser('qdly');
        }

        expect(sdk.logIn.mock.calls[0]).toEqual(['qdly']);
        expect(w.restoredAs).toEqual(['qdly']);
        expect(getLastKnownEntitlement()).toBe(true);
        expect(w.charges).toEqual([ANON]);
      },
    );

    it('el hueco: nada leido en este proceso; P2 lee antes de enlazar, y B devuelve los extras (N)', async () => {
      const w = world(ANON, {[ANON]: active});
      w.storeHolds = true;
      sdk.getCustomerInfo.mockRejectedValueOnce(offline);
      await coldStart(null);
      expect(getLastKnownEntitlement()).toBe(false); // CONTROL: nada leido

      await linkUpgradedUser('qdly');

      // Sin la lectura: el logIn salia con lastKnownUnlocked en null, B no
      // se disparaba y quien pago quedaba sin extras.
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    // Revisor revD (S202, ronda 2), mutante M4: la sesion y requestedUid se
    // releen tras la lectura de P2.
    it('M4 — si la cuenta cierra sesion mientras P2 lee, no se la enlaza: la compra del anonimo que sigue no va a esa cuenta', async () => {
      const w = world(ANON);
      sdk.getCustomerInfo.mockRejectedValueOnce(offline);
      await coldStart(null); // nada leido en este proceso
      let answerRead: (v: Info) => void = () => undefined;
      sdk.getCustomerInfo.mockImplementationOnce(
        () => new Promise<Info>(res => (answerRead = res)),
      );
      const link = linkUpgradedUser('qdly');
      await settle();
      await forgetSessionAccount(); // sale con la lectura en vuelo
      answerRead(inactive);
      await link;
      await settle();

      await expect(purchaseUnlock(pkg)).resolves.toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]);
      expect(sdk.logIn).not.toHaveBeenCalled();
    });

    it('el hueco: si la lectura de P2 tambien cae, no enlaza (como antes) ni anota nada', async () => {
      const w = world(ANON, {[ANON]: active});
      w.storeHolds = true;
      sdk.getCustomerInfo
        .mockRejectedValueOnce(offline)
        .mockRejectedValueOnce(offline);
      await coldStart(null);

      await linkUpgradedUser('qdly');

      expect(sdk.getCustomerInfo).toHaveBeenCalledTimes(2);
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.user).toBe(ANON);
      await expect(getPendingLinkUid()).resolves.toBeNull();
      // El arranque siguiente lo enlaza P1, con B.
      await coldStart('qdly');
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(getLastKnownEntitlement()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // R9-135 B2 (S203; la fila 4 de revD, decidido por Victor el 2026-12-02) —
  // una respuesta CON los extras entregada mientras el logIn esta en vuelo
  // cuenta como «el anonimo tenia extras»: al pedirlo todavia no se sabia.
  // Cada caso mide a quien se cobro, como quien se restauro y si se ven los
  // extras. Los CONTROL son verdes con y sin B2: fijan lo que B2 NO cambia.
  // -------------------------------------------------------------------------
  describe('B2 — los extras entregados con el logIn en vuelo (fila 4 de revD)', () => {
    /** El aviso del SDK de este proceso (addCustomerInfoUpdateListener). */
    const sdkListener = () =>
      (
        Purchases as unknown as {addCustomerInfoUpdateListener: jest.Mock}
      ).addCustomerInfoUpdateListener.mock.calls.slice(-1)[0][0] as (
        info: Info,
      ) => void;
    /** El proximo `fn` queda en vuelo hasta `release(valor)`. */
    function holdNext<T>(fn: jest.Mock) {
      let release: (v: T) => void = () => undefined;
      fn.mockImplementationOnce(() => new Promise<T>(res => (release = res)));
      return (v: T) => release(v);
    }
    /**
     * El proximo logIn queda en vuelo: contesta (N: lo que la cuenta tenga) o
     * cae. Al contestar, el aviso del SDK entrega esa misma respuesta ANTES de
     * que el logIn vuelva (revD2, S203, hallazgo 1): con N llega «sin extras»
     * y, al volver, lastKnownUnlocked ya es `false`. Sin el aviso, leer esa
     * bandera al volver en vez del contador (extrasAnswers) pasaba todas.
     */
    function heldLogIn(w: ReturnType<typeof world>) {
      let answer: () => void = () => undefined;
      let fail: () => void = () => undefined;
      sdk.logIn.mockImplementationOnce(
        (uid: string) =>
          new Promise((res, rej) => {
            answer = () => {
              w.user = uid;
              sdkListener()(w.customers[uid] ?? inactive);
              res({customerInfo: w.customers[uid] ?? inactive});
            };
            fail = () => rej(offline);
          }),
      );
      return {answer: () => answer(), fail: () => fail()};
    }
    /** La proxima compra queda en la tienda; al volver se cobra a quien este el SDK ENTONCES. */
    function heldPurchase(w: ReturnType<typeof world>) {
      let answer: () => void = () => undefined;
      sdk.purchasePackage.mockImplementationOnce(
        () =>
          new Promise(res => {
            answer = () => {
              w.charges.push(w.user);
              w.storeHolds = true;
              w.customers[w.user] = active;
              res({customerInfo: active});
            };
          }),
      );
      return () => answer();
    }
    /**
     * La fila 4 hasta el logIn en vuelo: `account` en sesion, un monto tocado
     * durante la primera lectura de initialize() (nada en vuelo: va a la
     * tienda), la lectura vuelve y P1 pide el logIn, que no contesta todavia.
     */
    async function tierTappedDuringFirstRead(
      w: ReturnType<typeof world>,
      account: string,
    ) {
      const startedOn = w.user;
      const answerRead = holdNext<Info>(sdk.getCustomerInfo);
      const answerBuy = heldPurchase(w);
      const logIn = heldLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser(account);
      const init = initialize();
      await settle();
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.purchasePackage).toHaveBeenCalledTimes(1); // CONTROL: en la tienda
      answerRead(w.customers[startedOn] ?? inactive);
      await settle();
      // CONTROL: el logIn pedido y en vuelo, la compra sin volver.
      expect(sdk.logIn.mock.calls).toEqual([[account]]);
      expect(w.user).toBe(startedOn);
      expect(b.value).toBeUndefined();
      return {init, b, answerBuy, logIn};
    }

    it('fila 4, N: el monto tocado en la primera lectura se cobra al anonimo con el logIn de P1 en vuelo; el restore silencioso sale como la cuenta y los extras se quedan', async () => {
      const w = world(ANON);
      const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
        w,
        'qdly',
      );

      answerBuy();
      await settle();
      // CONTROL: cobrado al anonimo, «Gracias», con el logIn todavia en vuelo.
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]);
      expect(w.user).toBe(ANON);
      expect(getLastKnownEntitlement()).toBe(true);

      logIn.answer(); // N: la cuenta contesta SIN lo del anonimo
      await init;
      await settle();

      // Antes: ningun restore (al pedir el logIn el anonimo no tenia nada),
      // los extras apagados tras «Gracias», y otro monto cobraba otra vez.
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      await expect(getCachedEntitlement()).resolves.toBe(true);
      expect(w.charges).toEqual([ANON]);
      // El arranque siguiente: ni logIn ni restore, y los extras siguen.
      sdk.logIn.mockClear();
      await coldStart('qdly');
      expect(sdk.logIn).not.toHaveBeenCalled();
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('CONTROL — fila 4, U: el logIn trae lo del anonimo; ningun restore (guarda c), aunque los extras llegaron en vuelo', async () => {
      const w = world(ANON);
      const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
        w,
        'qdly',
      );
      answerBuy();
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: en vuelo

      w.customers.qdly = active; // U: el logIn une
      logIn.answer();
      await init;
      await settle();

      expect(w.restoredAs).toEqual([]);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([ANON]);
    });

    it('CONTROL — el aviso entrega con el logIn en vuelo la respuesta CON extras de la propia cuenta (ya los tenia): ningun restore', async () => {
      const w = world(ANON, {qdly: active});
      const logIn = heldLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = initialize();
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
      expect(getLastKnownEntitlement()).toBe(false);

      sdkListener()(active); // el SDK avisa antes de que logIn vuelva
      await settle();
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregado en vuelo
      expect(w.user).toBe(ANON);
      logIn.answer();
      await init;
      await settle();

      expect(w.restoredAs).toEqual([]);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    it('la raiz de la 151 (el SDK en ana, beto en sesion), R9-888: el monto tocado en la primera lectura ya no se cobra a ana; espera el logIn de beto, se cobra a beto y no se restaura nada', async () => {
      // Antes (B2 no la cerraba) la compra iba a la tienda como ana con la
      // lectura afuera. Desde R9-888 (S214, parche C, decidido por Victor)
      // espera a que initialize() ponga en vuelo el enlace de beto.
      const w = world('ana');
      const answerRead = holdNext<Info>(sdk.getCustomerInfo);
      const answerBuy = heldPurchase(w);
      const logIn = heldLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('beto');
      const init = initialize();
      await settle();
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.purchasePackage).not.toHaveBeenCalled(); // la lectura afuera

      answerRead(inactive);
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['beto']]);
      expect(sdk.purchasePackage).not.toHaveBeenCalled(); // el logIn en vuelo
      expect(b.value).toBeUndefined();

      logIn.answer();
      await init;
      await settle();
      expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
      answerBuy();
      await settle();

      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual(['beto']);
      // Sin restore: aca no llegan extras con el logIn en vuelo, asi que esta
      // prueba ya no pasa por la guarda (b) de B2; esa la fija B2g en
      // s214-r9-888-primera-lectura.test.tsx.
      expect(w.restoredAs).toEqual([]);
      expect(w.user).toBe('beto');
      expect(getLastKnownEntitlement()).toBe(true);
    });

    it('otro logIn contesto antes (ana, luego beto): los extras entregados con el logIn de beto en vuelo no restauran como beto', async () => {
      const w = world(ANON);
      await coldStart(null);
      const anaLogIn = heldLogIn(w);
      const betoLogIn = heldLogIn(w);
      const linkAna = linkUser('ana');
      const linkBeto = linkUser('beto');
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['ana'], ['beto']]); // CONTROL

      anaLogIn.answer();
      await linkAna;
      await settle();
      expect(w.user).toBe('ana');
      // ana tiene la ofrenda (otro aparato) y el aviso la entrega, con el
      // logIn de beto todavia en vuelo.
      w.customers.ana = active;
      sdkListener()(active);
      await settle();
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregado en vuelo
      betoLogIn.answer();
      await linkBeto;
      await settle();

      // El SDK ya no estaba en el anonimo: esos extras eran de ana.
      expect(w.restoredAs).toEqual([]);
      expect(w.user).toBe('beto');
      expect(getLastKnownEntitlement()).toBe(false);
      expect(w.charges).toEqual([]);
    });

    it('CONTROL — el logIn de P1 cae con la compra ya cobrada al anonimo: nada cambia (sin restore, los extras a la vista, nada anotado)', async () => {
      const w = world(ANON);
      const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
        w,
        'qdly',
      );
      answerBuy();
      await settle();
      expect(b.value).toEqual({status: 'success'});

      logIn.fail();
      await init;
      await settle();

      expect(w.restoredAs).toEqual([]);
      expect(w.user).toBe(ANON);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([ANON]);
      await expect(getPendingLinkUid()).resolves.toBeNull();
    });

    it('CONTROL — la cuenta cierra sesion con el logIn de P1 en vuelo y la compra ya cobrada al anonimo: no se restaura para quien ya no esta (guarda d)', async () => {
      const w = world(ANON);
      const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
        w,
        'qdly',
      );
      answerBuy();
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregado en vuelo

      await forgetSessionAccount(); // sale con el logIn en vuelo
      logIn.answer();
      await init;
      await settle();

      expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
      expect(w.user).toBe('qdly');
      expect(w.restoredAs).toEqual([]);
      expect(w.charges).toEqual([ANON]);
    });

    it('P2, N: la compra del anonimo vuelve con el logIn de linkUpgradedUser en vuelo; el restore silencioso sale como la cuenta y los extras se quedan', async () => {
      const w = world(ANON);
      await coldStart(null);
      const answerBuy = heldPurchase(w);
      const b = track(purchaseUnlock(pkg));
      await settle();
      expect(sdk.purchasePackage).toHaveBeenCalledTimes(1); // CONTROL: en la tienda
      const logIn = heldLogIn(w);
      const link = linkUpgradedUser('qdly');
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo

      answerBuy();
      await settle();
      expect(b.value).toEqual({status: 'success'});
      expect(w.charges).toEqual([ANON]); // CONTROL: cobrado al anonimo
      expect(getLastKnownEntitlement()).toBe(true);
      logIn.answer();
      await link;
      await settle();

      // Antes: sin restore y los extras apagados tras «Gracias».
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([ANON]);
    });

    it('«Restaurar» tocado en la primera lectura y contestado (como el anonimo) con el logIn de P1 en vuelo, N: el restore silencioso lo trae a la cuenta', async () => {
      const w = world(ANON);
      w.storeHolds = true; // la cuenta de Play del aparato tiene una ofrenda
      const answerRead = holdNext<Info>(sdk.getCustomerInfo);
      const answerRestore = holdNext<Info>(sdk.restorePurchases);
      const logIn = heldLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      await linkUser('qdly');
      const init = initialize();
      await settle();
      const r = track(restore());
      await settle();
      expect(sdk.restorePurchases).toHaveBeenCalledTimes(1); // CONTROL: en la tienda
      answerRead(inactive);
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo

      w.customers[ANON] = active; // la tienda se lo da al anonimo
      answerRestore(active);
      await settle();
      expect(r.value).toEqual({status: 'restored'});
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregado en vuelo
      logIn.answer();
      await init;
      await settle();

      // Antes: «restaurado» y, al contestar el logIn, los extras apagados.
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    it('la primera lectura entrega los extras del anonimo con el logIn de un linkUser ya en vuelo (el evento de auth tras configure), N: el restore silencioso los trae', async () => {
      const w = boughtUnderTheAnonymousId(false);
      const answerRead = holdNext<Info>(sdk.getCustomerInfo);
      // R9-809 (S207): linkUser lee antes de enlazar. Su lectura contesta
      // SIN los extras (la foto guardada del SDK, anterior a la compra); la
      // primera, la de la red, los entrega despues, con el logIn en vuelo.
      sdk.getCustomerInfo.mockResolvedValueOnce(inactive);
      const logIn = heldLogIn(w);
      __resetForTests();
      __setApiKeyForTests('test-key');
      const init = initialize();
      await settle();
      const link = linkUser('qdly'); // pide el logIn sin saber de los extras
      await settle();
      expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
      expect(getLastKnownEntitlement()).toBe(false);

      answerRead(active);
      await init;
      await settle();
      expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregado en vuelo
      expect(w.user).toBe(ANON);
      logIn.answer();
      await link;
      await settle();

      // Antes de B2: al pedir el logIn no se sabia de los extras; sin restore.
      expect(w.restoredAs).toEqual(['qdly']);
      expect(getLastKnownEntitlement()).toBe(true);
      expect(w.charges).toEqual([]);
    });

    // -----------------------------------------------------------------------
    // R9-814 (S204; la quinta fila de revD y las filas P2a, P2f y P2g de
    // revD2; decidido por delegacion de Victor el 2026-12-02) — la linea de
    // R9-684 en el restore silencioso (restoreAfterLogIn): su respuesta SIN
    // extras no se aplica si otra CON extras se entrego mientras estaba en
    // vuelo y los extras estan encendidos. Antes los apagaba hasta el frio
    // siguiente, y otro monto cobraba a quien ya los tenia.
    // Cada caso mide lo que mide la fila: si se ven los extras, el cache, y a
    // quien se cobra si se toca otro monto. Los CONTROL son verdes con y sin
    // la linea: fijan lo que NO cambia.
    // -----------------------------------------------------------------------
    describe('R9-814 — el restore silencioso contesta sin extras despues de que el aviso los entrego (fila 5)', () => {
      const anotherTier = {identifier: 'o1'} as never;
      /**
       * El proximo restore queda en la tienda. Sin argumento contesta con la
       * foto del cliente AL PEDIRLO: sin el recibo y sin lo que llego despues.
       */
      function heldRestore(w: ReturnType<typeof world>) {
        let answer: (info?: Info) => void = () => undefined;
        sdk.restorePurchases.mockImplementationOnce(() => {
          w.restoredAs.push(w.user);
          const photo = w.customers[w.user] ?? inactive;
          return new Promise<Info>(res => {
            answer = info => res(info ?? photo);
          });
        });
        return (info?: Info) => answer(info);
      }
      /**
       * Lo que se ve al terminar y, como la hoja, un toque en OTRO monto solo
       * si los montos se ofrecen (con los extras apagados).
       */
      async function seenAndAnotherTierTappedIfOffered(
        w: ReturnType<typeof world>,
      ) {
        const extras = getLastKnownEntitlement();
        const cache = await getCachedEntitlement();
        if (!extras) await purchaseUnlock(anotherTier);
        return {extras, cache, charges: w.charges};
      }
      /** La cuenta recibe los extras en el servidor (un canje, otro aparato) y el SDK avisa. */
      async function accountGrantedAndNotified(
        w: ReturnType<typeof world>,
        account: string,
      ) {
        w.customers[account] = active;
        sdkListener()(active);
        await settle();
        expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregados en vuelo
      }

      it('P2a — fila 4, N: el aviso entrega los extras de la cuenta con el restore silencioso en vuelo y el restore contesta sin el recibo: los extras se quedan y otro monto no cobra', async () => {
        const w = world(ANON);
        const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
          w,
          'qdly',
        );
        answerBuy();
        await settle();
        expect(b.value).toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]); // CONTROL: cobrado al anonimo
        const answerRestore = heldRestore(w);
        logIn.answer(); // N: la cuenta contesta SIN lo del anonimo
        await settle();
        // CONTROL: el restore silencioso (B2) en la tienda, como la cuenta, y
        // los extras apagados por el logIn.
        expect(w.restoredAs).toEqual(['qdly']);
        expect(getLastKnownEntitlement()).toBe(false);

        await accountGrantedAndNotified(w, 'qdly');
        answerRestore(); // la foto de la cuenta al pedirlo: sin extras
        await init;
        await settle();

        // Antes: aplicada, los apagaba (cache `false`), y el otro monto se
        // cobraba a la cuenta: dos cobros.
        await expect(seenAndAnotherTierTappedIfOffered(w)).resolves.toEqual({
          extras: true,
          cache: true,
          charges: [ANON],
        });
        expect(w.restoredAs).toEqual(['qdly']);
        // El arranque siguiente: los extras siguen (la cuenta los tiene).
        await coldStart('qdly');
        expect(getLastKnownEntitlement()).toBe(true);
        expect(w.restoredAs).toEqual(['qdly']);
      });

      it('P2f — la compra del anonimo vuelve ANTES de pedir el logIn (B de siempre), N: el aviso entrega los extras de la cuenta y el restore silencioso contesta sin el recibo: los extras se quedan y otro monto no cobra', async () => {
        const w = world(ANON);
        const answerRead = holdNext<Info>(sdk.getCustomerInfo);
        const answerBuy = heldPurchase(w);
        const logIn = heldLogIn(w);
        const answerRestore = heldRestore(w);
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser('qdly');
        const init = initialize();
        await settle();
        const b = track(purchaseUnlock(pkg));
        await settle();
        expect(sdk.purchasePackage).toHaveBeenCalledTimes(1); // CONTROL: en la tienda
        answerBuy();
        await settle();
        expect(b.value).toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]); // CONTROL: cobrado al anonimo
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: el logIn sin pedir
        answerRead(inactive); // la foto de antes de la compra (R9-587)
        await settle();
        // CONTROL: el logIn se pide con los extras encendidos (B de siempre).
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]);
        expect(getLastKnownEntitlement()).toBe(true);
        logIn.answer(); // N
        await settle();
        expect(w.restoredAs).toEqual(['qdly']); // CONTROL: en la tienda
        expect(getLastKnownEntitlement()).toBe(false);

        await accountGrantedAndNotified(w, 'qdly');
        answerRestore(); // sin el recibo recien cobrado
        await init;
        await settle();

        // Antes (tambien antes de B2): apagados y dos cobros.
        await expect(seenAndAnotherTierTappedIfOffered(w)).resolves.toEqual({
          extras: true,
          cache: true,
          charges: [ANON],
        });
        expect(w.restoredAs).toEqual(['qdly']);
      });

      it('F5 — el anonimo tenia los extras sin respaldo en la tienda, N: el aviso entrega los de la cuenta con el restore silencioso en vuelo y el restore vuelve sin ellos: se quedan y ningun monto cobra', async () => {
        const w = world(ANON, {[ANON]: active});
        const logIn = heldLogIn(w);
        const answerRestore = heldRestore(w);
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser('qdly');
        const init = initialize();
        await settle();
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
        logIn.answer(); // N
        await settle();
        expect(w.restoredAs).toEqual(['qdly']); // CONTROL: en la tienda
        expect(getLastKnownEntitlement()).toBe(false);

        await accountGrantedAndNotified(w, 'qdly');
        answerRestore(); // la tienda no tiene nada: sin extras
        await init;
        await settle();

        // Antes: apagados, y un monto cobraba a quien ya los tenia.
        await expect(seenAndAnotherTierTappedIfOffered(w)).resolves.toEqual({
          extras: true,
          cache: true,
          charges: [],
        });
      });

      it('CONTROL — un restore silencioso que contesta CON los extras se aplica como antes, aunque otra respuesta con extras llegara mientras estaba en vuelo y esten apagados al volver', async () => {
        const w = world(ANON);
        const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
          w,
          'qdly',
        );
        answerBuy();
        await settle();
        expect(b.value).toEqual({status: 'success'});
        const answerRestore = heldRestore(w);
        logIn.answer(); // N
        await settle();
        expect(w.restoredAs).toEqual(['qdly']); // CONTROL: en la tienda

        // El aviso entrega tarde la foto del anonimo (con extras) y despues
        // la de la cuenta (sin): el contador se movio y estan apagados.
        sdkListener()(active);
        await settle();
        expect(getLastKnownEntitlement()).toBe(true); // CONTROL
        sdkListener()(inactive);
        await settle();
        expect(getLastKnownEntitlement()).toBe(false); // CONTROL
        w.customers.qdly = active; // la tienda une el recibo a la cuenta
        answerRestore(active);
        await init;
        await settle();

        // Quien pago los tiene, y nada mas se cobra.
        await expect(seenAndAnotherTierTappedIfOffered(w)).resolves.toEqual({
          extras: true,
          cache: true,
          charges: [ANON],
        });
      });

      it('CONTROL — sin extras y NADIE entrego extras mientras estaba en vuelo: se aplica y los apaga como antes, aunque esten encendidos al volver (la foto del anonimo llego ANTES de pedir el restore)', async () => {
        const w = world(ANON, {[ANON]: active}); // sin respaldo en la tienda
        const answerLogIn = holdLogIn(w); // sin aviso: lo aplica el propio logIn
        const answerRestore = heldRestore(w);
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser('qdly');
        const init = initialize();
        await settle();
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
        expect(getLastKnownEntitlement()).toBe(true);
        // En cuanto la respuesta del logIn apaga los extras, y antes de que
        // el restore se pida, el aviso entrega tarde la foto del anonimo.
        let restoresAskedThen: number | null = null;
        const stop = onEntitlementChange(unlocked => {
          if (unlocked || restoresAskedThen !== null) return;
          restoresAskedThen = sdk.restorePurchases.mock.calls.length;
          sdkListener()(active);
        });
        answerLogIn(); // N
        await settle();
        stop();
        expect(restoresAskedThen).toBe(0); // CONTROL: antes de pedirlo
        expect(w.restoredAs).toEqual(['qdly']); // CONTROL: en la tienda
        // CONTROL: encendidos (prestados) con el restore en vuelo.
        expect(getLastKnownEntitlement()).toBe(true);

        answerRestore(); // la tienda no tiene nada: sin extras
        await init;
        await settle();

        // La cuenta no los tiene: es la palabra mas nueva y se aplica.
        expect(getLastKnownEntitlement()).toBe(false);
        await expect(getCachedEntitlement()).resolves.toBe(false);
        expect(w.charges).toEqual([]);
      });
    });

    // -----------------------------------------------------------------------
    // R9-813 (S207; la fila Q3c de revD2; decidido por Victor el 2026-12-03:
    // «B2 hace el restore silencioso solo si los extras son de ESTA cuenta»)
    // — una respuesta CON extras entregada con el logIn en vuelo cuenta para
    // B2 solo si se sabe que es del cliente en que estaba el SDK (el anonimo
    // de este aparato, que ese logIn vuelve la cuenta): la de una llamada del
    // propio servicio, o una del aviso que nombra (originalAppUserId) al
    // mismo cliente que esas llamadas. Antes contaba cualquiera: la foto de
    // OTRA cuenta entregada por el aviso hacia el restore silencioso, y ese
    // restore le pasaba a la cuenta que entra la ofrenda de la otra.
    // Las fotos llevan aqui lo que lleva el SDK real: de que cliente son.
    // Los CONTROL son verdes con y sin el arreglo: lo que NO cambia.
    // -----------------------------------------------------------------------
    describe('R9-813 — los extras que el aviso entrega con el logIn en vuelo cuentan solo si son del cliente en que estaba el SDK', () => {
      /** Otro `$RCAnonymousID`: el de otro aparato, o el de antes de reinstalar. */
      const OLD_ANON = '$RCAnonymousID:0a0a';
      /** La foto de un cliente de RevenueCat, que dice de quien es (o no lo dice). */
      const of = (originalAppUserId: string | undefined, info: Info) =>
        (originalAppUserId === undefined
          ? {...info}
          : {...info, originalAppUserId}) as Info;
      const holdsExtras = (w: ReturnType<typeof world>, id: string) =>
        Boolean(
          (w.customers[id] ?? inactive).entitlements.active[ENTITLEMENT_ID],
        );
      /**
       * En frio con `qdly` en sesion y el SDK en el anonimo: la primera
       * lectura contesta `firstRead` (sin extras) y el logIn de P1 queda en
       * vuelo.
       */
      async function p1LogInOutAfterFirstRead(
        w: ReturnType<typeof world>,
        firstRead: Info,
      ) {
        w.customers[ANON] = firstRead;
        w.customers.qdly = of('qdly', inactive);
        const logIn = heldLogIn(w);
        __resetForTests();
        __setApiKeyForTests('test-key');
        await linkUser('qdly');
        const init = initialize();
        await settle();
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
        expect(w.user).toBe(ANON);
        expect(getLastKnownEntitlement()).toBe(false);
        return {init, logIn};
      }

      it.each([
        ['la foto dice que es de ana', ANON, 'ana'],
        [
          'la foto dice otro $RCAnonymousID (ana pago primero como anonimo en otro aparato)',
          ANON,
          OLD_ANON,
        ],
        ['la foto no dice de quien es', ANON, undefined],
        [
          'ni la foto ni la lectura del arranque dicen de quien son (la sonda de revD2)',
          undefined,
          undefined,
        ],
      ])(
        'Q3c — el aviso entrega con el logIn de P1 en vuelo la foto CON extras de OTRA cuenta, el SDK en un anonimo sin nada y la ofrenda de ana en la cuenta de Play (%s): ni restore ni transferencia',
        async (_label, readSays, photoSays) => {
          const w = world(ANON, {ana: of('ana', active)});
          w.storeHolds = true; // la ofrenda de ana, en la cuenta de Play del aparato
          const {init, logIn} = await p1LogInOutAfterFirstRead(
            w,
            of(readSays, inactive),
          );

          sdkListener()(of(photoSays, active)); // la foto de ana
          await settle();
          // CONTROL: entregada en vuelo (a la vista, prestados), el SDK en el anonimo.
          expect(getLastKnownEntitlement()).toBe(true);
          expect(w.user).toBe(ANON);
          logIn.answer(); // N: la cuenta contesta sin extras
          await init;
          await settle();

          // Antes: restoredAs ['qdly'] (sin compra ni toque), y la ofrenda
          // de ana pasaba a qdly.
          expect(w.restoredAs).toEqual([]);
          expect(holdsExtras(w, 'qdly')).toBe(false);
          expect(holdsExtras(w, 'ana')).toBe(true);
          expect(w.user).toBe('qdly');
          expect(getLastKnownEntitlement()).toBe(false);
          await expect(getCachedEntitlement()).resolves.toBe(false);
          expect(w.charges).toEqual([]);
        },
      );

      it('CONTROL — fila 4, N, con las fotos como las da el SDK: la compra legitima del anonimo de este aparato (el aviso la entrega y la compra vuelve, con el logIn de P1 en vuelo) SIGUE restaurandose sola como la cuenta', async () => {
        const w = world(ANON);
        w.customers[ANON] = of(ANON, inactive);
        w.customers.qdly = of('qdly', inactive);
        const {init, b, answerBuy, logIn} = await tierTappedDuringFirstRead(
          w,
          'qdly',
        );

        sdkListener()(of(ANON, active)); // el SDK avisa de la compra...
        answerBuy(); // ...y la compra vuelve
        await settle();
        expect(b.value).toEqual({status: 'success'});
        expect(w.charges).toEqual([ANON]); // CONTROL: cobrado al anonimo
        expect(w.user).toBe(ANON);
        logIn.answer(); // N: el aviso y el logIn, con la foto de la cuenta, sin extras
        await init;
        await settle();

        expect(w.restoredAs).toEqual(['qdly']);
        expect(holdsExtras(w, 'qdly')).toBe(true);
        expect(getLastKnownEntitlement()).toBe(true);
        await expect(getCachedEntitlement()).resolves.toBe(true);
        expect(w.charges).toEqual([ANON]);
      });

      it.each([
        ['un anonimo nuevo (194f, 3B)', ANON],
        [
          'un anonimo que RevenueCat unio a un cliente anterior (reinstalar, S115)',
          OLD_ANON,
        ],
      ])(
        'CONTROL — solo el aviso entrega, con el logIn de P1 en vuelo, la foto CON extras del anonimo de este aparato (la lectura del arranque era vieja; %s), N: nombra al cliente de esa lectura y el restore silencioso los trae',
        async (_label, anonCustomer) => {
          const w = world(ANON);
          w.storeHolds = true; // la ofrenda del anonimo, en la cuenta de Play
          const {init, logIn} = await p1LogInOutAfterFirstRead(
            w,
            of(anonCustomer, inactive),
          );

          w.customers[ANON] = of(anonCustomer, active);
          sdkListener()(of(anonCustomer, active)); // el SDK se pone al dia y avisa
          await settle();
          expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregada en vuelo
          expect(w.user).toBe(ANON);
          logIn.answer(); // N
          await init;
          await settle();

          expect(w.restoredAs).toEqual(['qdly']);
          expect(holdsExtras(w, 'qdly')).toBe(true);
          expect(getLastKnownEntitlement()).toBe(true);
          expect(w.charges).toEqual([]);
        },
      );

      it('el limite — ninguna llamada propia dijo de que cliente era su respuesta (un SDK sin originalAppUserId) y solo el aviso entrega la foto del anonimo: no cuenta, sin restore; «Restaurar» la trae', async () => {
        const w = world(ANON);
        w.storeHolds = true; // la ofrenda del anonimo, en la cuenta de Play
        const {init, logIn} = await p1LogInOutAfterFirstRead(
          w,
          of(undefined, inactive),
        );

        w.customers[ANON] = of(ANON, active);
        sdkListener()(of(ANON, active));
        await settle();
        expect(getLastKnownEntitlement()).toBe(true); // CONTROL: entregada en vuelo
        logIn.answer(); // N
        await init;
        await settle();

        // Antes: restoredAs ['qdly'] y los extras encendidos. No se sabe de
        // quien era esa foto: queda como una fila 4 de antes de B2.
        expect(w.restoredAs).toEqual([]);
        expect(getLastKnownEntitlement()).toBe(false);
        expect(w.charges).toEqual([]);
        await expect(restore()).resolves.toEqual({status: 'restored'});
        expect(w.restoredAs).toEqual(['qdly']);
        expect(getLastKnownEntitlement()).toBe(true);
        expect(w.charges).toEqual([]);
      });

      // R9-836 (revM3, S207b) — el cruce de R9-809 con R9-813 no tenia
      // prueba: si la lectura antes de enlazar entra como si fuera del aviso
      // (sin nombrar al cliente: mutacion Z1), B2 no cuenta los extras que el
      // aviso entrega despues y las demas seguian verdes.
      it('T4 (R9-836) — el cruce con R9-809: la lectura del reintento nombra al cliente; el aviso entrega los extras del anonimo con el logIn del reintento en vuelo: B2 cuenta, restaura como la cuenta, «alreadyOwned», nada cobrado', async () => {
        const w = world(ANON);
        w.storeHolds = true;
        w.customers[ANON] = of(ANON, active);
        w.customers.qdly = of('qdly', inactive);
        sdk.getCustomerInfo.mockImplementation(async () => {
          throw offline; // RevenueCat no contesta lecturas
        });
        await coldStart(null);
        setSessionAccount('qdly');
        await linkUser('qdly');
        expect(sdk.logIn).not.toHaveBeenCalled(); // CONTROL: no enlazo
        sdk.getCustomerInfo.mockResolvedValueOnce(of(ANON, inactive)); // una foto vieja, sin extras
        const logIn = heldLogIn(w);
        const tap = track(purchaseUnlock(pkg));
        await settle();
        expect(sdk.logIn.mock.calls).toEqual([['qdly']]); // CONTROL: en vuelo
        sdkListener()(of(ANON, active));
        await settle();
        logIn.answer();
        await settle();

        expect(w.charges).toEqual([]);
        expect(tap.value).toEqual({status: 'alreadyOwned'});
        expect(w.restoredAs).toEqual(['qdly']);
        expect(getLastKnownEntitlement()).toBe(true);
      });
    });
  });
});
