/**
 * Offering infrastructure tanda (T4 — UI) — OfferingSheet.
 *
 * Integration-style: renders against the REAL PremiumContext + offeringService,
 * backed by the manual react-native-purchases mock, so this exercises the
 * actual load → purchase/restore → entitlement-sync chain, not a stubbed one.
 */

import {render, waitFor, fireEvent, act} from '@testing-library/react-native';
import {Modal, Pressable, StyleSheet, Text} from 'react-native';
import Purchases from 'react-native-purchases';
import * as SecureStore from 'expo-secure-store';
import {OfferingSheet} from '../src/components/offering/OfferingSheet';
import {PremiumProvider} from '../src/context/PremiumContext';
import {
  OfferingSheetProvider,
  useOfferingSheet,
} from '../src/context/OfferingSheetContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {
  ENTITLEMENT_ID,
  initialize,
  linkUser,
  setSessionAccount,
  forgetSessionAccount,
  __resetForTests,
  __setApiKeyForTests,
  STORE_CALL_TIMEOUT_MS,
} from '../src/lib/offering/offeringService';

// `onPrimary` deliberately differs from staticColors.white (#FFFFFF) so a
// component that still reads the hardcoded white instead of colors.onPrimary
// (Tanda K regression) fails the assertion below instead of passing by
// coincidence.
const mockColors = {
  background: '#ffffff',
  card: '#f8fafc',
  surface: '#f8fafc',
  text: '#0f172a',
  textSecondary: '#475569',
  textTertiary: '#94a3b8',
  primary: '#1d4ed8',
  onPrimary: '#000000',
  border: '#cbd5e1',
};

const colorOf = (node: {props: {style?: unknown}}): string | undefined =>
  (StyleSheet.flatten(node.props.style) as {color?: string})?.color;

jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors, isDark: false}),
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

const mockPurchases = Purchases as unknown as {
  purchasePackage: jest.Mock;
  restorePurchases: jest.Mock;
  __setCustomerInfo: (info: unknown) => void;
  __setOfferings: (offerings: unknown) => void;
  __reset: () => void;
};

const activeEntitlementInfo = {
  entitlements: {
    active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
    all: {},
  },
};
const noEntitlementInfo = {entitlements: {active: {}, all: {}}};

// Deliberately NOT price-sorted — OfferingSheet must reorder these itself
// (cheapest first) regardless of what order the store returns them in.
const fakePackages = [
  {
    identifier: 'ofrenda_extras_3',
    product: {priceString: '$6.99', price: 6.99},
  },
  {
    identifier: 'ofrenda_extras_1',
    product: {priceString: '$0.99', price: 0.99},
  },
  {
    identifier: 'ofrenda_extras_2',
    product: {priceString: '$2.99', price: 2.99},
  },
];

function renderSheet(onClose = jest.fn()) {
  return render(
    <PremiumProvider>
      <OfferingSheet visible onClose={onClose} />
    </PremiumProvider>,
  );
}

describe('OfferingSheet', () => {
  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  it('renders nothing when billing is unavailable (no API key / sideload)', async () => {
    const {toJSON} = renderSheet();
    // Waits for the FULL async load() chain to settle into 'unavailable'
    // (not just the loading state, which also renders no visible text).
    await waitFor(() => expect(toJSON()).toBeNull());
  });

  it('shows the three tiers cheapest-first, with no tier singled out, once configured', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });

    const {findByText, getByText, getAllByText, queryByText} = renderSheet();

    expect(await findByText('Una ofrenda voluntaria')).toBeTruthy();
    expect(getByText('$0.99')).toBeTruthy();
    expect(getByText('$2.99')).toBeTruthy();
    expect(getByText('$6.99')).toBeTruthy();
    // No tier is badged/highlighted — all three read as equally valid.
    expect(queryByText('Lo más sencillo')).toBeNull();
    // Confirms OfferingSheet re-sorts the store's own package order
    // (fakePackages is deliberately given as 6.99/0.99/2.99 above) rather
    // than trusting whatever order the store/offering returns.
    const prices = getAllByText(/^\$\d+\.\d{2}$/).map(
      node => node.props.children,
    );
    expect(prices).toEqual(['$0.99', '$2.99', '$6.99']);
    // The unlocked-extras list is data-driven (t.offering.extras); assert the
    // first grouped benefit renders so a broken/empty map can't slip through.
    expect(getByText('Mesa de preparación')).toBeTruthy();
  });

  it('shows the thank-you state after a successful purchase', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.purchasePackage.mockResolvedValueOnce({
      customerInfo: activeEntitlementInfo,
    });

    const {findByText, findByLabelText} = renderSheet();
    fireEvent.press(await findByLabelText('$0.99'));

    expect(await findByText('Gracias por sembrar en esta obra')).toBeTruthy();
    // The "Cerrar" CTA sits on a colors.primary-filled button — its ink must
    // come from colors.onPrimary (theme-aware), not a hardcoded white that
    // washes out under high contrast (Tanda K).
    expect(colorOf(await findByText('Cerrar'))).toBe(mockColors.onPrimary);
  });

  it('returns to the tier picker silently on a cancelled purchase', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.purchasePackage.mockRejectedValueOnce({
      userCancelled: true,
    });

    const {findByText, findByLabelText} = renderSheet();
    fireEvent.press(await findByLabelText('$0.99'));

    expect(await findByText('$0.99')).toBeTruthy();
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('shows an error toast and returns to the tier picker on a real failure', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.purchasePackage.mockRejectedValueOnce(
      new Error('network down'),
    );

    const {findByText, findByLabelText} = renderSheet();
    fireEvent.press(await findByLabelText('$0.99'));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(await findByText('$0.99')).toBeTruthy();
  });

  it('restores a previous offering and shows the thank-you state', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.restorePurchases.mockResolvedValueOnce(activeEntitlementInfo);

    const {findByText, findByLabelText} = renderSheet();
    fireEvent.press(await findByLabelText('Restaurar mi ofrenda anterior'));

    expect(await findByText('Gracias por sembrar en esta obra')).toBeTruthy();
    expect(mockToast.success).toHaveBeenCalled();
  });

  it('toasts "not found" and stays on the tier picker when restore finds nothing', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.restorePurchases.mockResolvedValueOnce(noEntitlementInfo);

    const {findByText, findByLabelText} = renderSheet();
    fireEvent.press(await findByLabelText('Restaurar mi ofrenda anterior'));

    await waitFor(() => expect(mockToast.info).toHaveBeenCalled());
    expect(await findByText('$0.99')).toBeTruthy();
  });

  describe('R9-16 — restaurar sin poder preguntarle a la tienda', () => {
    const es = require('../src/i18n/translations').translations.es;

    it('dice que no se pudo comprobar, NO que no hay una ofrenda anterior', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.restorePurchases.mockRejectedValueOnce({
        code: '10',
        message: 'network',
      });

      const {findByText, findByLabelText} = renderSheet();
      fireEvent.press(await findByLabelText('Restaurar mi ofrenda anterior'));

      await waitFor(() =>
        expect(mockToast.error).toHaveBeenCalledWith(es.offering.restoreError),
      );
      // A quien ya pago no se le afirma que su compra no existe.
      expect(mockToast.info).not.toHaveBeenCalled();
      expect(await findByText('$0.99')).toBeTruthy();
    });

    it('«ya comprado» + restaurar sin red: tampoco dice «inténtalo de nuevo» a secas', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '6'});
      mockPurchases.restorePurchases.mockRejectedValueOnce({
        code: '10',
        message: 'network',
      });

      const {findByText, findByLabelText} = renderSheet();
      fireEvent.press(await findByLabelText('$0.99'));

      await waitFor(() =>
        expect(mockToast.error).toHaveBeenCalledWith(es.offering.restoreError),
      );
      expect(mockToast.error).not.toHaveBeenCalledWith(
        es.offering.purchaseError,
      );
      expect(await findByText('$0.99')).toBeTruthy();
    });
  });

  describe('R9-17 — cobrado y sin entitlement', () => {
    const es = require('../src/i18n/translations').translations.es;

    it('no da las gracias ni pide repetir: avisa en la hoja, sin los montos a la vista', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockResolvedValueOnce({
        customerInfo: noEntitlementInfo,
      });

      const {findByText, findByLabelText, queryByText} = renderSheet();
      fireEvent.press(await findByLabelText('$0.99'));

      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
      expect(await findByText(es.offering.notActivatedMessage)).toBeTruthy();
      expect(queryByText('Gracias por sembrar en esta obra')).toBeNull();
      // Los montos invitan a pagar otra vez: no se muestran junto al aviso.
      expect(queryByText('$0.99')).toBeNull();
      expect(mockToast.error).not.toHaveBeenCalled();
      expect(colorOf(await findByText('Cerrar'))).toBe(mockColors.onPrimary);
    });

    it('el aviso nombra el enlace de restaurar con su texto exacto, en los dos idiomas', () => {
      const all = require('../src/i18n/translations').translations;
      for (const lang of ['es', 'en'] as const) {
        expect(all[lang].offering.notActivatedMessage).toContain(
          all[lang].offering.restoreLink,
        );
      }
    });

    it('«ya comprado» y la tienda responde sin entitlement: el mismo aviso, no «Inténtalo de nuevo»', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '6'});
      mockPurchases.restorePurchases.mockResolvedValueOnce(noEntitlementInfo);

      const {findByText, findByLabelText, queryByText} = renderSheet();
      fireEvent.press(await findByLabelText('$0.99'));

      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
      expect(queryByText('$0.99')).toBeNull();
      expect(mockToast.error).not.toHaveBeenCalled();
    });

    it('al cerrar y reabrir vuelve a los montos, con el enlace de restaurar', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockResolvedValueOnce({
        customerInfo: noEntitlementInfo,
      });

      const onClose = jest.fn();
      const tree = (visible: boolean) => (
        <PremiumProvider>
          <OfferingSheet visible={visible} onClose={onClose} />
        </PremiumProvider>
      );
      const {findByText, findByLabelText, rerender} = render(tree(true));
      fireEvent.press(await findByLabelText('$0.99'));
      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();

      fireEvent.press(await findByLabelText('Cerrar'));
      expect(onClose).toHaveBeenCalledTimes(1);
      rerender(tree(false));
      rerender(tree(true));
      expect(await findByLabelText('$0.99')).toBeTruthy();
      expect(
        await findByLabelText('Restaurar mi ofrenda anterior'),
      ).toBeTruthy();
    });
  });

  describe('R9-574 — el aviso manda a «Restaurar»: se toca «Restaurar» en ese mismo estado', () => {
    const all = require('../src/i18n/translations').translations;
    const es = all.es;
    // Lo que la tienda responde de verdad tras un cobro sin entitlement: la
    // compra figura en la cuenta y la entitlement no esta.
    const purchasedNoEntitlementInfo = {
      ...noEntitlementInfo,
      nonSubscriptionTransactions: [
        {
          transactionIdentifier: 'tx-1',
          productIdentifier: 'ofrenda_extras_1',
          purchaseDate: '2026-11-12T00:00:00Z',
        },
      ],
    };
    const tree = (visible: boolean, onClose = jest.fn()) => (
      <PremiumProvider>
        <OfferingSheet visible={visible} onClose={onClose} />
      </PremiumProvider>
    );

    it('cobrado sin activar → cerrar → reabrir → «Restaurar»: el mismo aviso, nunca «No encontramos»', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockResolvedValueOnce({
        customerInfo: purchasedNoEntitlementInfo,
      });
      mockPurchases.restorePurchases.mockResolvedValueOnce(
        purchasedNoEntitlementInfo,
      );

      const {findByText, findByLabelText, queryByText, rerender} = render(
        tree(true),
      );
      fireEvent.press(await findByLabelText('$0.99'));
      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
      fireEvent.press(await findByLabelText('Cerrar'));
      rerender(tree(false));
      rerender(tree(true));

      fireEvent.press(await findByLabelText(es.offering.restoreLink));

      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
      expect(await findByText(es.offering.notActivatedMessage)).toBeTruthy();
      expect(queryByText('$0.99')).toBeNull();
      expect(mockToast.info).not.toHaveBeenCalled();
      expect(mockToast.error).not.toHaveBeenCalled();
      expect(mockToast.success).not.toHaveBeenCalled();
    });

    it('pendiente → «ya comprado» → el aviso → reabrir → «Restaurar»: el toast no niega un pago pendiente', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      // Un pago pendiente no figura en la cuenta: la tienda responde vacio.
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '6'});
      mockPurchases.restorePurchases
        .mockResolvedValueOnce(noEntitlementInfo)
        .mockResolvedValueOnce(noEntitlementInfo);

      const {findByText, findByLabelText, rerender} = render(tree(true));
      fireEvent.press(await findByLabelText('$0.99'));
      expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
      fireEvent.press(await findByLabelText('Cerrar'));
      rerender(tree(false));
      rerender(tree(true));

      fireEvent.press(await findByLabelText(es.offering.restoreLink));

      await waitFor(() =>
        expect(mockToast.info).toHaveBeenCalledWith(
          es.offering.restoreNotFound,
        ),
      );
      expect(await findByLabelText('$0.99')).toBeTruthy();
      expect(mockPurchases.restorePurchases).toHaveBeenCalledTimes(2);
    });

    it('«No encontramos» ya no afirma que no hay ofrenda: nombra el pago pendiente, en los dos idiomas', () => {
      expect(all.es.offering.restoreNotFound).toContain('pendiente');
      expect(all.es.offering.restoreNotFound).toContain('confirmada');
      expect(all.es.offering.restoreNotFound).not.toContain('anterior');
      expect(all.en.offering.restoreNotFound).toContain('pending');
      expect(all.en.offering.restoreNotFound).toContain('confirmed');
      expect(all.en.offering.restoreNotFound).not.toContain('previous');
    });

    it('con solo donaciones en la cuenta, «Restaurar» sigue siendo el toast y los montos', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.restorePurchases.mockResolvedValueOnce({
        ...noEntitlementInfo,
        nonSubscriptionTransactions: [
          {
            transactionIdentifier: 'tx-d',
            productIdentifier: 'donacion_1',
            purchaseDate: '2026-11-12T00:00:00Z',
          },
        ],
      });

      const {findByLabelText, queryByText} = render(tree(true));
      fireEvent.press(await findByLabelText(es.offering.restoreLink));

      await waitFor(() =>
        expect(mockToast.info).toHaveBeenCalledWith(
          es.offering.restoreNotFound,
        ),
      );
      expect(await findByLabelText('$0.99')).toBeTruthy();
      expect(queryByText(es.offering.notActivatedTitle)).toBeNull();
    });
  });

  describe('R9-18 — el pago pendiente (OXXO, SPEI)', () => {
    const es = require('../src/i18n/translations').translations.es;

    it('avisa que quedó pendiente; ni «Inténtalo de nuevo» ni los montos', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockRejectedValueOnce({
        code: '20',
        message: 'The payment is pending.',
      });

      const {findByText, findByLabelText, queryByText} = renderSheet();
      fireEvent.press(await findByLabelText('$0.99'));

      expect(await findByText(es.offering.pendingTitle)).toBeTruthy();
      expect(await findByText(es.offering.pendingMessage)).toBeTruthy();
      expect(mockToast.error).not.toHaveBeenCalled();
      expect(queryByText('$0.99')).toBeNull();
      expect(queryByText('Gracias por sembrar en esta obra')).toBeNull();
    });

    it('cuando el pago se confirma con la hoja cerrada, al reabrir dice «desbloqueado»', async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      mockPurchases.purchasePackage.mockRejectedValueOnce({code: '20'});

      const tree = (visible: boolean) => (
        <PremiumProvider>
          <OfferingSheet visible={visible} onClose={jest.fn()} />
        </PremiumProvider>
      );
      const {findByText, findByLabelText, rerender} = render(tree(true));
      fireEvent.press(await findByLabelText('$0.99'));
      expect(await findByText(es.offering.pendingTitle)).toBeTruthy();

      rerender(tree(false));
      // La tienda confirma el pago: el SDK avisa por su listener.
      await act(async () => {
        mockPurchases.__setCustomerInfo(activeEntitlementInfo);
      });
      rerender(tree(true));
      expect(await findByText('Extras desbloqueados')).toBeTruthy();
    });
  });

  it('shows the already-unlocked state instead of tiers when isPremium is true', async () => {
    // R9-9 — «ya desbloqueado» tiene que venir de la entitlement REAL. Estas
    // dos pruebas sembraban solo un 'true' viejo en la cache y pasaban porque
    // el bug hacia que `initialize()` NUNCA corrigiera la direccion que quita
    // el acceso: RevenueCat decia «inactiva» y la cache se quedaba en 'true'.
    // Arreglado eso, sembrar la cache da (correctamente) «no premium», asi que
    // el escenario hay que montarlo como es: con la entitlement activa.
    mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });

    const {findByText, queryByText} = renderSheet();

    expect(await findByText('Extras desbloqueados')).toBeTruthy();
    expect(queryByText('$0.99')).toBeNull();
    // Same doneButton/doneText pairing as the 'success' state, rendered from
    // a separate JSX branch — must independently use colors.onPrimary.
    expect(colorOf(await findByText('Cerrar'))).toBe(mockColors.onPrimary);
  });

  it('shows what unlocks even when already unlocked, with no pricing/purchase UI', async () => {
    // R9-9 — «ya desbloqueado» tiene que venir de la entitlement REAL. Estas
    // dos pruebas sembraban solo un 'true' viejo en la cache y pasaban porque
    // el bug hacia que `initialize()` NUNCA corrigiera la direccion que quita
    // el acceso: RevenueCat decia «inactiva» y la cache se quedaba en 'true'.
    // Arreglado eso, sembrar la cache da (correctamente) «no premium», asi que
    // el escenario hay que montarlo como es: con la entitlement activa.
    mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });

    const {findByText, getByText, queryByText, queryByLabelText} =
      renderSheet();

    expect(await findByText('Extras desbloqueados')).toBeTruthy();
    // The same data-driven extras list the tier picker renders — reused, not
    // duplicated. Spot-check the first and last (newly-added) bullets.
    expect(getByText('Esto es lo que se desbloquea:')).toBeTruthy();
    expect(getByText('Mesa de preparación')).toBeTruthy();
    expect(getByText('Diccionario bíblico')).toBeTruthy();
    // No tiers, no restore link, no legend — this is informational only.
    expect(queryByText(/^\$\d+\.\d{2}$/)).toBeNull();
    expect(queryByLabelText('Restaurar mi ofrenda anterior')).toBeNull();
    // settingsUnlockedDesc ("Toca para ver todo lo que incluye") is a
    // tap-to-open hint for the Settings card — false once the reader is
    // already looking at the opened sheet, so this branch deliberately
    // doesn't render it (ExtrasSettings.test.tsx covers that string).
    expect(queryByText(/Gracias por tu ofrenda/)).toBeNull();
  });
});

describe('R9-584 — «ya comprado» y la tienda trae la compra sin entitlement', () => {
  const es = require('../src/i18n/translations').translations.es;
  // La compra figura en la cuenta y la entitlement no esta: restore() dice
  // 'notActivated' (R9-574). La prueba vecina de R9-17 restaura una
  // respuesta sin la lista: es 'notFound'.
  const purchasedNoEntitlementInfo = {
    ...noEntitlementInfo,
    nonSubscriptionTransactions: [
      {
        transactionIdentifier: 'tx-1',
        productIdentifier: 'ofrenda_extras_1',
        purchaseDate: '2026-11-12T00:00:00Z',
      },
    ],
  };

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  it('el aviso de «sin activar», no «No se pudo restaurar» ni los montos otra vez', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    mockPurchases.purchasePackage.mockRejectedValueOnce({code: '6'});
    mockPurchases.restorePurchases.mockResolvedValueOnce(
      purchasedNoEntitlementInfo,
    );

    const {findByText, findByLabelText, queryByText} = renderSheet();
    fireEvent.press(await findByLabelText('$0.99'));

    expect(await findByText(es.offering.notActivatedTitle)).toBeTruthy();
    expect(await findByText(es.offering.notActivatedMessage)).toBeTruthy();
    expect(mockPurchases.restorePurchases).toHaveBeenCalledTimes(1);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(queryByText('$0.99')).toBeNull();
  });
});

describe('R9-418 — la hoja no se sale de la pantalla por arriba', () => {
  const {ScrollView} = require('react-native');
  const es = require('../src/i18n/translations').translations.es;
  type Node = {type: unknown; parent: Node | null; props: {style?: unknown}};
  // Un nodo esta dentro del ScrollView si alguno de sus ancestros lo es.
  const insideScroll = (node: Node): boolean => {
    for (let cur = node.parent; cur; cur = cur.parent) {
      if (cur.type === ScrollView) return true;
    }
    return false;
  };
  // El tope de alto de la hoja (un ancestro del ScrollView).
  const sheetMaxHeight = (scroll: Node): unknown => {
    for (let cur = scroll.parent; cur; cur = cur.parent) {
      const flat = StyleSheet.flatten(cur.props.style) as
        {maxHeight?: unknown} | undefined;
      if (flat?.maxHeight !== undefined) return flat.maxHeight;
    }
    return undefined;
  };

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  it('los montos: titulo, intro y extras se desplazan; montos, leyendas y «Restaurar» quedan fuera, en una hoja con tope', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    const view = renderSheet();
    const title = await view.findByText('Una ofrenda voluntaria');

    expect(insideScroll(title)).toBe(true);
    expect(insideScroll(view.getByText(es.offering.sheetIntro))).toBe(true);
    expect(insideScroll(view.getByText('Mesa de preparación'))).toBe(true);
    // Lo que toca el dinero queda a la vista, fuera del desplazamiento.
    expect(insideScroll(view.getByText('$0.99'))).toBe(false);
    expect(insideScroll(view.getByText(es.offering.legend))).toBe(false);
    expect(insideScroll(view.getByText(es.offering.transparency))).toBe(false);
    expect(insideScroll(view.getByText(es.offering.restoreLink))).toBe(false);
    expect(sheetMaxHeight(view.UNSAFE_getByType(ScrollView))).toBeDefined();
  });

  it('«Extras desbloqueados»: los extras se desplazan y «Cerrar» queda fuera', async () => {
    mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    __setApiKeyForTests('test-key');
    await initialize();
    const view = renderSheet();

    expect(insideScroll(await view.findByText('Extras desbloqueados'))).toBe(
      true,
    );
    expect(insideScroll(view.getByText('Diccionario bíblico'))).toBe(true);
    expect(insideScroll(view.getByText('Cerrar'))).toBe(false);
    expect(sheetMaxHeight(view.UNSAFE_getByType(ScrollView))).toBeDefined();
  });

  // R9-676 — with the system font at its maximum, «MX$119.00» split in two
  // lines (display cap 1.3) and the taller row took its height from the
  // extras above. Jest has no layout engine: this pins the PROPERTY (each
  // amount at the plain size, never cut short), not the drawing.
  it('R9-676 — los montos no crecen con la letra del sistema ni se cortan, y siguen fuera del scroll', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    const view = renderSheet();
    await view.findByText('$0.99');

    for (const pkg of fakePackages) {
      const amount = view.getByText(pkg.product.priceString);
      expect(amount.props.maxFontSizeMultiplier).toBe(1);
      expect(amount.props.numberOfLines).toBeUndefined();
      expect(insideScroll(amount)).toBe(false);
    }
  });

  // R9-676, resto — measured on the device at font scale 2.0 (S193, carril
  // 9): the letter of the intro and the legend stopped at the compact cap
  // (1.2×) but a fixed `lineHeight` kept growing (intro 20 to ~34 dp, legend
  // 17 to ~29), so title and intro filled the scroll and the extras got
  // squeezed. Jest has no layout engine and measures no height: this pins
  // the sizes the native side will draw, modelling the measured behaviour (a
  // scaled Text multiplies its `lineHeight` by the full font scale; a Text
  // with `allowFontScaling={false}` draws what it is given).
  describe('R9-676 — a 2,0 el interlineado crece con la letra, no más', () => {
    const {Dimensions} = require('react-native');
    const original = Dimensions.get('window');
    const setFontScale = (fontScale: number) =>
      act(() => {
        Dimensions.set({
          window: {...original, fontScale},
          screen: {...original, fontScale},
        });
      });
    afterEach(() => setFontScale(original.fontScale));

    const drawn = (
      node: Node & {props: Record<string, unknown>},
      os: number,
    ) => {
      const flat = StyleSheet.flatten(node.props.style) as {
        fontSize: number;
        lineHeight: number;
      };
      if (node.props.allowFontScaling === false) {
        return {fontSize: flat.fontSize, lineHeight: flat.lineHeight};
      }
      const cap = (node.props.maxFontSizeMultiplier as number) ?? Infinity;
      return {
        fontSize: flat.fontSize * Math.min(os, cap),
        lineHeight: flat.lineHeight * os,
      };
    };

    const openTiers = async () => {
      __setApiKeyForTests('test-key');
      await initialize();
      mockPurchases.__setOfferings({
        all: {default: {availablePackages: fakePackages}},
      });
      const view = renderSheet();
      await view.findByText('$0.99');
      return view;
    };
    // Base sizes (fontSize.sm 14, fontSize.xs 12) and their 1.0 line heights.
    const texts = (view: ReturnType<typeof renderSheet>) => [
      {node: view.getByText(es.offering.sheetIntro), size: 14, line: 20},
      {node: view.getByText(es.offering.legend), size: 12, line: 17},
      {node: view.getByText(es.offering.transparency), size: 12, line: 17},
      {node: view.getByText(es.offering.extras[0].desc), size: 14, line: 19},
    ];

    it('a 2,0: intro, leyenda, transparencia y extras con letra e interlineado al tope compacto (1,2×); el título al de display (1,3)', async () => {
      await setFontScale(2);
      const view = await openTiers();
      for (const {node, size, line} of texts(view)) {
        const d = drawn(node, 2);
        expect(d.fontSize).toBeCloseTo(size * 1.2, 2);
        expect(d.lineHeight).toBeCloseTo(line * 1.2, 2);
      }
      expect(
        view.getByText('Una ofrenda voluntaria').props.maxFontSizeMultiplier,
      ).toBe(1.3);
      // R9-418 — lo del dinero sigue fuera del scroll.
      expect(insideScroll(view.getByText(es.offering.legend))).toBe(false);
      expect(insideScroll(view.getByText(es.offering.restoreLink))).toBe(false);
    });

    it('CONTROL a 1,0: los mismos tamaños de siempre', async () => {
      await setFontScale(1);
      const view = await openTiers();
      for (const {node, size, line} of texts(view)) {
        expect(drawn(node, 1)).toEqual({fontSize: size, lineHeight: line});
      }
    });
  });
});

describe('R9-576 — dos toques en el mismo cuadro, una sola llamada a la tienda', () => {
  const es = require('../src/i18n/translations').translations.es;

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });

  // Lets the store calls behind each press start (they sit behind awaits).
  async function flush() {
    for (let i = 0; i < 12; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  }

  function deferred() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return {promise, resolve, reject};
  }

  it('dos toques al mismo monto antes del re-render: una compra, y el aviso del pendiente no queda pisado', async () => {
    const first = deferred();
    mockPurchases.purchasePackage.mockImplementationOnce(() => first.promise);
    mockPurchases.purchasePackage.mockImplementationOnce(() =>
      Promise.reject({code: '15'}),
    );
    const view = renderSheet();
    const tier = await view.findByLabelText('$0.99');
    act(() => {
      fireEvent.press(tier);
      fireEvent.press(tier);
    });

    await flush();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.reject({code: '20'});
    });
    expect(await view.findByText(es.offering.pendingTitle)).toBeTruthy();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(view.queryByText('$0.99')).toBeNull();
  });

  it('un monto y «Restaurar» en el mismo cuadro: una sola llamada a la tienda', async () => {
    const first = deferred();
    mockPurchases.purchasePackage.mockImplementationOnce(() => first.promise);
    const view = renderSheet();
    const tier = await view.findByLabelText('$0.99');
    const restore = view.getByLabelText(es.offering.restoreLink);
    act(() => {
      fireEvent.press(tier);
      fireEvent.press(restore);
    });

    await flush();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
    expect(mockPurchases.restorePurchases).not.toHaveBeenCalled();
    await act(async () => {
      first.reject({userCancelled: true});
    });
  });

  it('CONTROL: terminada una compra (cancelada), el monto se puede volver a tocar', async () => {
    mockPurchases.purchasePackage.mockRejectedValueOnce({userCancelled: true});
    mockPurchases.purchasePackage.mockRejectedValueOnce({userCancelled: true});
    const view = renderSheet();
    fireEvent.press(await view.findByLabelText('$0.99'));
    await waitFor(() =>
      expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1),
    );
    fireEvent.press(await view.findByLabelText('$0.99'));
    await waitFor(() =>
      expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(2),
    );
  });
});

describe('R9-577 — la entitlement que llega con la hoja abierta', () => {
  const es = require('../src/i18n/translations').translations.es;

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });

  it('con el aviso del pago pendiente a la vista: al confirmarse, «Extras desbloqueados» sin cerrar la hoja', async () => {
    mockPurchases.purchasePackage.mockRejectedValueOnce({code: '20'});
    const view = renderSheet();
    fireEvent.press(await view.findByLabelText('$0.99'));
    expect(await view.findByText(es.offering.pendingTitle)).toBeTruthy();

    // La tienda confirma el pago: el SDK avisa por su listener.
    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });

    expect(await view.findByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByText(es.offering.pendingTitle)).toBeNull();
  });

  it('con «cobrado sin activar» a la vista: al activarse, deja de decir que no se activaron', async () => {
    mockPurchases.purchasePackage.mockResolvedValueOnce({
      customerInfo: noEntitlementInfo,
    });
    const view = renderSheet();
    fireEvent.press(await view.findByLabelText('$0.99'));
    expect(await view.findByText(es.offering.notActivatedTitle)).toBeTruthy();

    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });

    expect(await view.findByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByText(es.offering.notActivatedTitle)).toBeNull();
  });

  it('con los montos a la vista: al llegar la entitlement, los montos se van (no hay una segunda compra que tocar)', async () => {
    const view = renderSheet();
    expect(await view.findByLabelText('$0.99')).toBeTruthy();

    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });

    expect(await view.findByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(mockPurchases.purchasePackage).not.toHaveBeenCalled();
  });

  it('CONTROL: una compra que sale bien sigue en «Gracias», no salta a «Extras desbloqueados»', async () => {
    mockPurchases.purchasePackage.mockResolvedValueOnce({
      customerInfo: activeEntitlementInfo,
    });
    const view = renderSheet();
    fireEvent.press(await view.findByLabelText('$0.99'));

    expect(
      await view.findByText('Gracias por sembrar en esta obra'),
    ).toBeTruthy();
    expect(view.queryByText('Extras desbloqueados')).toBeNull();
  });
});

describe('R9-576 — cerrar y reabrir la hoja con la tienda sin responder', () => {
  const es = require('../src/i18n/translations').translations.es;

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });

  async function flush() {
    for (let i = 0; i < 12; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  }

  function OpenButton() {
    const {open} = useOfferingSheet();
    return (
      <Pressable onPress={open}>
        <Text>abrir la hoja</Text>
      </Pressable>
    );
  }

  // La hoja real, montada por su provider real (que la deja montada cerrada).
  function renderWithProvider() {
    return render(
      <PremiumProvider>
        <OfferingSheetProvider>
          <OpenButton />
        </OfferingSheetProvider>
      </PremiumProvider>,
    );
  }

  async function closeAndReopen(view: ReturnType<typeof renderWithProvider>) {
    act(() => {
      view.UNSAFE_getByType(Modal).props.onRequestClose();
    });
    await flush();
    expect(view.UNSAFE_getByType(Modal).props.visible).toBe(false);
    fireEvent.press(view.getByText('abrir la hoja'));
    await flush();
  }

  it('una compra que no vuelve: al reabrir, «Procesando…», no montos que no hacen nada', async () => {
    mockPurchases.purchasePackage.mockImplementation(
      () => new Promise(() => {}),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    fireEvent.press(await view.findByLabelText('$0.99'));
    await flush();

    await closeAndReopen(view);

    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(view.queryByLabelText('$2.99')).toBeNull();
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('una compra que no vuelve pero la entitlement llega: al reabrir, «Extras desbloqueados»', async () => {
    mockPurchases.purchasePackage.mockImplementation(
      () => new Promise(() => {}),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    fireEvent.press(await view.findByLabelText('$0.99'));
    await flush();
    // La tienda confirma por su listener; la promesa de la compra sigue sin volver.
    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });

    await closeAndReopen(view);

    expect(view.getByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByText(es.offering.purchasing)).toBeNull();
    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('una restauración que no vuelve: al reabrir, «Restaurando…»', async () => {
    mockPurchases.restorePurchases.mockImplementation(
      () => new Promise(() => {}),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    await view.findByLabelText('$0.99');
    fireEvent.press(view.getByLabelText(es.offering.restoreLink));
    await flush();

    await closeAndReopen(view);

    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(view.getByText(es.offering.restoring)).toBeTruthy();
    expect(mockPurchases.restorePurchases).toHaveBeenCalledTimes(1);
  });

  it('la compra sigue viva al reabrir: su resultado llega a la hoja, y no hubo una segunda', async () => {
    let resolveFirst!: (v: unknown) => void;
    mockPurchases.purchasePackage.mockImplementationOnce(
      () => new Promise(res => (resolveFirst = res)),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    fireEvent.press(await view.findByLabelText('$0.99'));
    await flush();

    await closeAndReopen(view);
    await act(async () => {
      resolveFirst({customerInfo: activeEntitlementInfo});
    });

    expect(
      await view.findByText('Gracias por sembrar en esta obra'),
    ).toBeTruthy();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('CONTROL: cancelada después de reabrir, los montos vuelven y comprar funciona', async () => {
    let rejectFirst!: (e: unknown) => void;
    mockPurchases.purchasePackage.mockImplementationOnce(
      () => new Promise((_res, rej) => (rejectFirst = rej)),
    );
    mockPurchases.purchasePackage.mockRejectedValueOnce({userCancelled: true});
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    fireEvent.press(await view.findByLabelText('$0.99'));
    await flush();

    await closeAndReopen(view);
    await act(async () => {
      rejectFirst({userCancelled: true});
    });

    fireEvent.press(await view.findByLabelText('$2.99'));
    await waitFor(() =>
      expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(2),
    );
  });
});

describe('R9-666 — el restore tardío de la cuenta que salió no le dice «ya registrada» a la que entró', () => {
  const es = require('../src/i18n/translations').translations.es;
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
  };

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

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

  it('el restore de ana vencido y vivo; entra beto (nunca pagó) y toca un monto; contesta el restore de ana con extras: a beto se le cobra una vez y ve «Gracias», no el aviso (revisor H, HS4)', async () => {
    sdk.logIn.mockResolvedValue({customerInfo: noEntitlementInfo});
    await linkUser('ana');
    const view = renderSheet();
    await flush();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let answer: (info: unknown) => void = () => undefined;
    sdk.restorePurchases.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    fireEvent.press(view.getByText(es.offering.restoreLink));
    await flush();
    await advance(30_000);
    expect(mockToast.error).toHaveBeenCalledWith(es.offering.restoreError);

    await act(async () => {
      await forgetSessionAccount();
      await linkUser('beto');
    });
    await flush();
    sdk.purchasePackage.mockResolvedValueOnce({
      customerInfo: activeEntitlementInfo,
    });
    fireEvent.press(view.getByText('$2.99'));
    await flush();
    // La compra de beto espera al restore vivo (R9-655).
    expect(sdk.purchasePackage).not.toHaveBeenCalled();

    await act(async () => {
      answer(activeEntitlementInfo); // la respuesta de la cuenta de ana
    });
    await flush();

    expect(view.queryByText(es.offering.notActivatedTitle)).toBeNull();
    expect(sdk.purchasePackage).toHaveBeenCalledTimes(1);
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
    expect(view.getByText(es.offering.thankYouTitle)).toBeTruthy();
  });

  it('arranque en frío con el SDK ya en ana (quien SÍ pagó); su restore vencido y vivo; contesta el PRIMER logIn de ana y ana toca un monto; contesta el restore con su ofrenda: no se llama a la tienda y la hoja le restaura (revisor D de la ola 4, D2)', async () => {
    // El SDK recuerda a ana de otro proceso; el listener de auth llega antes
    // de initialize() y ese logIn no se pide (R9-135).
    __resetForTests();
    (
      Purchases as unknown as {__setAppUserID: (id: string) => void}
    ).__setAppUserID('ana');
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    await initialize();
    expect(sdk.logIn).not.toHaveBeenCalled();

    const view = renderSheet();
    await flush();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let answer: (info: unknown) => void = () => undefined;
    sdk.restorePurchases
      .mockImplementationOnce(() => new Promise(res => (answer = res)))
      // El restore con que la hoja contesta «alreadyOwned».
      .mockResolvedValueOnce(activeEntitlementInfo);
    fireEvent.press(view.getByText(es.offering.restoreLink));
    await flush();
    await advance(30_000);
    expect(mockToast.error).toHaveBeenCalledWith(es.offering.restoreError);

    // Un evento de auth repetido de la misma cuenta, o el re-enlace del canje.
    sdk.logIn.mockResolvedValueOnce({customerInfo: noEntitlementInfo});
    await act(async () => {
      await linkUser('ana');
    });
    await flush();
    expect(sdk.logIn).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByText('$2.99'));
    await flush();
    // La compra espera al restore vivo (R9-655).
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(activeEntitlementInfo); // la respuesta de la cuenta de ana
    });
    await flush();

    // Antes: el restore se descartaba y la tienda se llamaba una vez.
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(mockToast.success).toHaveBeenCalledWith(es.offering.restoreSuccess);
    expect(view.queryByText('$2.99')).toBeNull();
    expect(view.queryByText(es.offering.notActivatedTitle)).toBeNull();
  });

  it('lo mismo con el SDK en un $RCAnonymousID (quien SÍ pagó, instalación sin enlazar): la foto pedida como anónimo se descarta, la tienda se pregunta otra vez como ana, y el toque en un monto NO llama a la tienda (revisor D2 de la ola 4, X1)', async () => {
    // Arranque en frío: el SDK sigue en su id anónimo; el listener de auth
    // llega antes de initialize() y el logIn de ana no se pide (R9-135).
    // R9-135 P1 (S202): initialize() la enlaza al terminar; para llegar a
    // «ana sin enlazar», el SDK no dice en quien esta y P1 no enlaza.
    __resetForTests();
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await linkUser('ana');
    (
      Purchases as unknown as {getAppUserID: jest.Mock}
    ).getAppUserID.mockRejectedValueOnce(new Error('sin respuesta'));
    await initialize();
    expect(sdk.logIn).not.toHaveBeenCalled();
    const sdkId = Purchases as unknown as {getAppUserID: () => Promise<string>};
    expect(await sdkId.getAppUserID()).toMatch(/^\$RCAnonymousID:/);

    const view = renderSheet();
    await flush();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    let answer: (info: unknown) => void = () => undefined;
    sdk.restorePurchases.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    fireEvent.press(view.getByText(es.offering.restoreLink));
    await flush();
    await advance(30_000);
    expect(mockToast.error).toHaveBeenCalledWith(es.offering.restoreError);

    // El PRIMER logIn de la instalación: un evento de auth repetido, o el
    // re-enlace de un canje.
    sdk.logIn.mockResolvedValueOnce({customerInfo: noEntitlementInfo});
    await act(async () => {
      await linkUser('ana');
    });
    await flush();
    expect(sdk.logIn).toHaveBeenCalledTimes(1);
    fireEvent.press(view.getByText('$2.99'));
    await flush();
    // La compra espera al restore vivo (R9-655).
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);

    // La tienda tiene la ofrenda de ana: se la reconoce a quien restaure.
    sdk.restorePurchases.mockResolvedValue(activeEntitlementInfo);
    await act(async () => {
      answer(activeEntitlementInfo); // la foto pedida como anónimo
    });
    await flush();

    // Antes: la foto se descartaba y nada más; la tienda se llamaba una vez
    // («Gracias»), para quien ya había pagado.
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    // El restore vencido, su segunda pregunta como ana, y el restore con que
    // la hoja contesta «alreadyOwned».
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(3);
    expect(mockToast.success).toHaveBeenCalledWith(es.offering.restoreSuccess);
    expect(view.queryByText('$2.99')).toBeNull();
    expect(view.queryByText(es.offering.notActivatedTitle)).toBeNull();
  });
});

describe('R9-667 — quien toca un monto con su logIn en vuelo, y el logIn vuelve CON los extras, no pasa por la tienda', () => {
  const es = require('../src/i18n/translations').translations.es;
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
  };

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });

  async function flush() {
    for (let i = 0; i < 12; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  }

  it('ana (ya tiene los extras) entra y toca un monto antes de que su logIn conteste: la hoja no llama a la tienda y le restaura (revisor D de la ola 4, D7)', async () => {
    const view = renderSheet();
    await flush();
    let answer: (value: unknown) => void = () => undefined;
    sdk.logIn.mockImplementationOnce(() => new Promise(res => (answer = res)));
    // El restore con que la hoja contesta «alreadyOwned»: la foto de ana.
    sdk.restorePurchases.mockResolvedValueOnce(activeEntitlementInfo);
    let link: Promise<void> = Promise.resolve();
    await act(async () => {
      link = linkUser('ana');
    });
    fireEvent.press(view.getByText('$2.99'));
    await flush();
    // CONTROL de la carrera: la compra espera al logIn de ana (R9-593).
    expect(sdk.logIn).toHaveBeenCalledWith('ana');
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).not.toHaveBeenCalled();

    await act(async () => {
      answer({customerInfo: activeEntitlementInfo});
      await link;
    });
    await flush();

    // Antes: la tienda se llamaba una vez.
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(sdk.restorePurchases).toHaveBeenCalledTimes(1);
    expect(mockToast.success).toHaveBeenCalledWith(es.offering.restoreSuccess);
    expect(view.queryByText('$2.99')).toBeNull();
  });
});

describe('R9-670 — purchasePackage no vuelve: un «Cerrar» que no suelta la guarda, y la respuesta tardía avisa', () => {
  const es = require('../src/i18n/translations').translations.es;
  const T = STORE_CALL_TIMEOUT_MS;

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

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

  function OpenButton() {
    const {open} = useOfferingSheet();
    return (
      <Pressable onPress={open}>
        <Text>abrir la hoja</Text>
      </Pressable>
    );
  }
  // La hoja real, montada por su provider real (que la deja montada cerrada).
  function renderWithProvider() {
    return render(
      <PremiumProvider>
        <OfferingSheetProvider>
          <OpenButton />
        </OfferingSheetProvider>
      </PremiumProvider>,
    );
  }
  type View = ReturnType<typeof renderWithProvider>;
  const isOpen = (view: View) => view.UNSAFE_getByType(Modal).props.visible;
  async function reopen(view: View) {
    fireEvent.press(view.getByText('abrir la hoja'));
    await flush();
  }
  async function closeWithBack(view: View) {
    act(() => {
      view.UNSAFE_getByType(Modal).props.onRequestClose();
    });
    await flush();
    expect(isOpen(view)).toBe(false);
  }
  /** Abre la hoja y toca $0.99; desde aqui el reloj es falso. */
  async function tapTier(view: View) {
    fireEvent.press(view.getByText('abrir la hoja'));
    await view.findByLabelText('$0.99');
    fake();
    fireEvent.press(view.getByLabelText('$0.99'));
    await flush();
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();
  }
  /** La compra queda en vuelo; devuelve como contestarla o rechazarla. */
  function holdPurchase() {
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    mockPurchases.purchasePackage.mockImplementationOnce(
      () =>
        new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        }),
    );
    return {
      answer: async (v: unknown) => {
        await act(async () => resolve(v));
        await flush();
      },
      fail: async (e: unknown) => {
        await act(async () => reject(e));
        await flush();
      },
    };
  }

  it('a los 30 s de «Procesando…» aparecen el texto y «Cerrar»; cierra la hoja y la guarda sigue puesta: al reabrir no hay montos ni una segunda compra', async () => {
    holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);

    await advance(T - 1);
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    expect(view.queryByLabelText(es.offering.close)).toBeNull();
    await advance(1);
    expect(view.getByText(es.offering.purchaseSlowMessage)).toBeTruthy();
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();

    fireEvent.press(view.getByLabelText(es.offering.close));
    await flush();
    expect(isOpen(view)).toBe(false);

    await reopen(view);
    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(view.queryByLabelText('$2.99')).toBeNull();
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();
    // La salida sigue a la vista: no hay que esperar otros 30 s.
    expect(view.getByLabelText(es.offering.close)).toBeTruthy();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('tras «Cerrar», la tienda contesta que la ofrenda se completó: se aplica, avisa con un toast, y al reabrir «Extras desbloqueados»', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await advance(T);
    fireEvent.press(view.getByLabelText(es.offering.close));
    await flush();
    expect(mockToast.success).not.toHaveBeenCalled();

    await purchase.answer({customerInfo: activeEntitlementInfo});

    expect(mockToast.success).toHaveBeenCalledWith(
      es.offering.purchaseLateSuccess,
    );
    expect(mockToast.success).toHaveBeenCalledTimes(1);
    await reopen(view);
    expect(view.getByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByLabelText('$0.99')).toBeNull();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(1);
  });

  it('con la hoja cerrada, la tienda contesta «cobrado y sin activar»: avisa, y al reabrir se lee el aviso, NO los montos para pagar otra vez', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await closeWithBack(view);

    // Cobrado; la relectura tampoco trae el entitlement (R9-17).
    await purchase.answer({customerInfo: noEntitlementInfo});

    expect(mockToast.info).toHaveBeenCalledWith(es.offering.notActivatedTitle);
    await reopen(view);
    expect(view.getByText(es.offering.notActivatedTitle)).toBeTruthy();
    expect(view.getByText(es.offering.notActivatedMessage)).toBeTruthy();
    expect(view.queryByLabelText('$0.99')).toBeNull();

    // Vale para UNA apertura: leido el aviso, la hoja vuelve a cargar.
    await closeWithBack(view);
    await reopen(view);
    expect(view.getByLabelText('$0.99')).toBeTruthy();
    expect(view.queryByText(es.offering.notActivatedTitle)).toBeNull();
  });

  it('con la hoja cerrada, la tienda contesta «pago pendiente»: avisa, y al reabrir se lee el aviso, no los montos', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await closeWithBack(view);

    await purchase.fail({code: '20', message: 'pending'});

    expect(mockToast.info).toHaveBeenCalledWith(es.offering.pendingTitle);
    await reopen(view);
    expect(view.getByText(es.offering.pendingTitle)).toBeTruthy();
    expect(view.getByText(es.offering.pendingMessage)).toBeTruthy();
    expect(view.queryByLabelText('$0.99')).toBeNull();
  });

  it('el aviso guardado no le gana a la entitlement: si llega con la hoja cerrada, al reabrir «Extras desbloqueados» (R9-577)', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await closeWithBack(view);
    await purchase.fail({code: '20', message: 'pending'});

    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });
    await flush();

    await reopen(view);
    expect(view.getByText('Extras desbloqueados')).toBeTruthy();
    expect(view.queryByText(es.offering.pendingTitle)).toBeNull();
  });

  it('y la marca del aviso no queda vieja: la entitlement llega y despues SE VA con la hoja cerrada; al reabrir, los montos, no «Extras desbloqueados»', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await closeWithBack(view);
    await purchase.fail({code: '20', message: 'pending'});

    // Llega (el aviso ya no esta en la hoja) y despues se revoca.
    await act(async () => {
      mockPurchases.__setCustomerInfo(activeEntitlementInfo);
    });
    await flush();
    await act(async () => {
      mockPurchases.__setCustomerInfo(noEntitlementInfo);
    });
    await flush();

    await reopen(view);
    expect(view.queryByText('Extras desbloqueados')).toBeNull();
    expect(view.getByLabelText('$0.99')).toBeTruthy();
  });

  it('«Restaurar» tambien: contesta «la ofrenda esta en la cuenta, sin activar» con la hoja cerrada: avisa, y al reabrir se lee el aviso, no los montos', async () => {
    let answer!: (info: unknown) => void;
    mockPurchases.restorePurchases.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    await view.findByLabelText('$0.99');
    fake();
    fireEvent.press(view.getByLabelText(es.offering.restoreLink));
    await flush();
    await closeWithBack(view);

    // La tienda contesta: la compra esta en la cuenta, el entitlement no (R9-574).
    await act(async () =>
      answer({
        ...noEntitlementInfo,
        nonSubscriptionTransactions: [
          {
            transactionIdentifier: 'tx-1',
            productIdentifier: 'ofrenda_1',
            purchaseDate: '2026-01-01',
          },
        ],
      }),
    );
    await flush();

    expect(mockToast.info).toHaveBeenCalledWith(es.offering.notActivatedTitle);
    await reopen(view);
    expect(view.getByText(es.offering.notActivatedTitle)).toBeTruthy();
    expect(view.queryByLabelText('$0.99')).toBeNull();
  });

  it('con la hoja ABIERTA la respuesta tardía se ve en la hoja («Gracias»), sin toast, y el «Cerrar» de la espera se va', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await advance(T);
    expect(view.getByText(es.offering.purchaseSlowMessage)).toBeTruthy();

    await purchase.answer({customerInfo: activeEntitlementInfo});

    expect(view.getByText(es.offering.thankYouTitle)).toBeTruthy();
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.info).not.toHaveBeenCalled();
  });

  it('CONTROL — una compra cancelada tras «Cerrar»: silencio, la guarda se suelta y al reabrir se puede comprar', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await advance(T);
    fireEvent.press(view.getByLabelText(es.offering.close));
    await flush();

    await purchase.fail({userCancelled: true});

    expect(mockToast.success).not.toHaveBeenCalled();
    expect(mockToast.info).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
    await reopen(view);
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    // La compra siguiente empieza su propia espera, sin el «Cerrar» de la otra.
    holdPurchase();
    fireEvent.press(view.getByLabelText('$2.99'));
    await flush();
    expect(mockPurchases.purchasePackage).toHaveBeenCalledTimes(2);
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    expect(view.queryByLabelText(es.offering.close)).toBeNull();
  });

  it('CONTROL — con la hoja abierta, «cobrado y sin activar» se lee en la hoja, sin toast, y cerrar y reabrir vuelve a cargar como siempre', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);

    await purchase.answer({customerInfo: noEntitlementInfo});

    expect(view.getByText(es.offering.notActivatedTitle)).toBeTruthy();
    expect(mockToast.info).not.toHaveBeenCalled();
    await closeWithBack(view);
    await reopen(view);
    expect(view.getByLabelText('$0.99')).toBeTruthy();
  });

  it('CONTROL — una compra que contesta antes de los 30 s nunca muestra el texto ni el «Cerrar», tampoco en la compra siguiente', async () => {
    const purchase = holdPurchase();
    const view = renderWithProvider();
    await tapTier(view);
    await advance(T - 1);
    await purchase.fail({userCancelled: true});
    expect(view.getByLabelText('$0.99')).toBeTruthy();

    // El reloj de la primera no sigue corriendo para la segunda.
    holdPurchase();
    fireEvent.press(view.getByLabelText('$0.99'));
    await flush();
    await advance(T - 1);
    expect(view.getByText(es.offering.purchasing)).toBeTruthy();
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    expect(view.queryByLabelText(es.offering.close)).toBeNull();
    await advance(1);
    expect(view.getByText(es.offering.purchaseSlowMessage)).toBeTruthy();
  });

  it('CONTROL — «Restaurando…» no gana un «Cerrar» aunque pase de 30 s: restaurar tiene sus propios plazos', async () => {
    // El logIn de la cuenta en sesion contesta al filo de su plazo, y despues
    // la tienda no vuelve: «Restaurando…» dura casi 60 s (R9-593).
    const logIn = (Purchases as unknown as {logIn: jest.Mock}).logIn;
    let release: () => void = () => undefined;
    logIn.mockImplementationOnce(
      () =>
        new Promise(res => {
          release = () => res({customerInfo: noEntitlementInfo});
        }),
    );
    void linkUser('ana');
    mockPurchases.restorePurchases.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const view = renderWithProvider();
    fireEvent.press(view.getByText('abrir la hoja'));
    await view.findByLabelText('$0.99');
    fake();
    fireEvent.press(view.getByLabelText(es.offering.restoreLink));
    await flush();
    await advance(T - 1);
    await act(async () => release());
    await flush();
    expect(mockPurchases.restorePurchases).toHaveBeenCalledTimes(1);

    await advance(T - 1);
    expect(view.getByText(es.offering.restoring)).toBeTruthy();
    expect(view.queryByText(es.offering.purchaseSlowMessage)).toBeNull();
    expect(view.queryByLabelText(es.offering.close)).toBeNull();
  });
});

// R9-684, ronda 2 (revisor revD2b, fila E2, medida con esta hoja): el
// descarte de la respuesta vieja no puede caer sobre quien la tienda cobro
// sin activar. ana restaura; con el restore en vuelo entra beto (con extras)
// y vuelve ana (sin ellos). El contador de respuestas con extras lo movio
// beto; el restore de ana vuelve sin entitlement y con la compra.
describe('R9-684 — ana, beto, ana con su restore en vuelo: a quien la tienda cobro sin activar se le dice, y no se le cobra otra vez', () => {
  const es = require('../src/i18n/translations').translations.es;
  type Info = {entitlements: {active: Record<string, unknown>; all: object}};
  const sdk = Purchases as unknown as {
    logIn: jest.Mock;
    getCustomerInfo: jest.Mock;
    getAppUserID: jest.Mock;
    isAnonymous: jest.Mock;
    purchasePackage: jest.Mock;
    restorePurchases: jest.Mock;
  };

  beforeEach(async () => {
    __resetForTests();
    mockPurchases.__reset();
    mockToast.success.mockClear();
    mockToast.error.mockClear();
    mockToast.info.mockClear();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  async function flush() {
    for (let i = 0; i < 12; i++) {
      await act(async () => {
        await new Promise(r => setImmediate(r));
      });
    }
  }

  it('el restore vuelve cobrado-sin-activar: el aviso, sin montos, y nada se cobra', async () => {
    const w = {
      user: 'ana',
      customers: {beto: activeEntitlementInfo} as Record<string, Info>,
      charges: [] as string[],
    };
    const info = (id: string) => w.customers[id] ?? noEntitlementInfo;
    sdk.getAppUserID.mockImplementation(async () => w.user);
    sdk.isAnonymous.mockImplementation(async () => false);
    sdk.logIn.mockImplementation(async (uid: string) => {
      w.user = uid;
      return {customerInfo: info(uid)};
    });
    sdk.getCustomerInfo.mockImplementation(async () => info(w.user));
    sdk.purchasePackage.mockImplementation(async () => {
      w.charges.push(w.user);
      return {customerInfo: activeEntitlementInfo};
    });
    __setApiKeyForTests('test-key');
    setSessionAccount('ana');
    await initialize();
    await linkUser('ana');
    mockPurchases.__setOfferings({
      all: {default: {availablePackages: fakePackages}},
    });
    const view = renderSheet();
    await flush();
    let answer: (i: unknown) => void = () => undefined;
    sdk.restorePurchases.mockImplementationOnce(
      () => new Promise(res => (answer = res)),
    );
    fireEvent.press(view.getByText(es.offering.restoreLink));
    await flush();

    await act(async () => {
      await forgetSessionAccount();
      setSessionAccount('beto');
      await linkUser('beto');
    });
    await flush();
    await act(async () => {
      await forgetSessionAccount();
      setSessionAccount('ana');
      await linkUser('ana');
    });
    await flush();
    await act(async () => {
      answer({
        ...noEntitlementInfo,
        nonSubscriptionTransactions: [
          {
            transactionIdentifier: 't1',
            productIdentifier: 'ofrenda_extras_2',
            purchaseDate: '2026-11-28T00:00:00Z',
          },
        ],
      });
    });
    await flush();

    // Con el descarte sin mirar si los extras estan encendidos: «error», los
    // montos, y un toque cobraba a ana.
    expect(view.getByText(es.offering.notActivatedTitle)).toBeTruthy();
    expect(view.queryByText('$0.99')).toBeNull();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
    expect(w.charges).toEqual([]);
  });
});
