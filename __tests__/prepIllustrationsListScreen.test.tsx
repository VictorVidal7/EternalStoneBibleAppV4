/**
 * Tanda 4 — "Banco de ilustraciones" list screen.
 *
 * Covers the premium gate (locked teaser for a free reader, opens the
 * offering sheet on tap; the real list once unlocked), creating a BLANK
 * illustration (navigates straight to its editor — no name-required modal,
 * unlike the sibling "Series de predicación" list), listing with category
 * badges, search, category-chip filtering, the MAX_ILLUSTRATIONS limit
 * warning, and delete-with-confirm.
 *
 * Mirrors prepSeriesListScreen.test.tsx's harness: the REAL PremiumProvider
 * (toggled via the SecureStore-backed entitlement cache) and the REAL
 * prepIllustrations store (seeded through AsyncStorage's global jest mock)
 * rather than hand-mocking either — only the offering sheet, toast, and
 * navigation/theme plumbing are mocked.
 *
 * Also covers Tanda 4's "insert mode" (opened with an `insertPassageKey`
 * param from the single-passage Mesa de preparación): the banner with the
 * passage label, tapping an illustration appending it to that passage's
 * REAL `application` notes (verified via the real prepNotesStore, not a
 * mock) and navigating back, and dismissing the banner to fall back to
 * normal browsing — same "attach mode" pattern prepSeriesListScreen.test.tsx
 * already pins for "Series de predicación".
 */
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import PrepIllustrationsListScreen from '../app/features/prep/illustrations/index';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {
  MAX_ILLUSTRATIONS,
  serializePrepIllustrationsMap,
  type PrepIllustrationsMap,
} from '../src/features/study/prepIllustrations';
import {getPrepNotes, savePrepNote} from '../src/features/study/prepNotesStore';
import {translations} from '../src/i18n/translations';

const PREP_ILLUSTRATIONS_KEY = '@prep_illustrations';

// Same TouchableOpacity → Pressable swap prepSeriesListScreen.test.tsx uses.
// The "Unable to locate attached view in the native tree" it was added for
// depends on NODE_ENV, not on react-test-renderer (see that file); in S24
// this suite passed without the swap under both 'test' and 'development'.
jest.mock(
  'react-native/Libraries/Components/Touchable/TouchableOpacity',
  () => {
    const ReactActual = require('react');
    const {Pressable} = jest.requireActual('react-native');
    const MockTouchableOpacity = ReactActual.forwardRef(
      ({children, ...props}: Record<string, unknown>, ref: unknown) =>
        ReactActual.createElement(Pressable, {...props, ref}, children),
    );
    return {__esModule: true, default: MockTouchableOpacity};
  },
);

const mockPush = jest.fn();
const mockBack = jest.fn();
// Tanda 4 — mutable route params, reassigned by the "insert mode" describe
// block below (needs a render WITH an `insertPassageKey` param). Read at
// CALL time by the closure, same pattern as prepSeriesListScreen.test.tsx's
// own `mockParams`.
let mockParams: {insertPassageKey?: string} = {};

// ONE object, like the real `useRouter()` (R9-159): a fresh object per
// render would rebuild every `useCallback` that lists `router`, and a
// handler missing a dependency could never go stale here.
const mockRouter = {push: mockPush, back: mockBack};
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  return {
    useRouter: () => mockRouter,
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (cb: () => void) => ReactActual.useEffect(cb, [cb]),
    Stack: {Screen: () => null},
  };
});

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));

const mockColors = {
  background: '#000000',
  card: '#111111',
  border: '#222222',
  primary: '#6366f1',
  primaryDark: '#4338ca',
  text: '#ffffff',
  textSecondary: '#cccccc',
  textTertiary: '#999999',
  surface: '#111111',
  overlay: 'rgba(0,0,0,0.5)',
  error: '#ff0000',
};

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

// Tanda 4 — the insert-mode banner formats the pending passage's label via
// formatPassageLabel(parsed, bookLang), which needs this hook (same mock
// prepSeriesListScreen.test.tsx uses for its own attach-mode banner).
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));

const mockOpenOfferingSheet = jest.fn();
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: mockOpenOfferingSheet}),
}));

const mockToast = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
  show: jest.fn(),
};
jest.mock('@context/ToastContext', () => ({
  useToast: () => mockToast,
}));

const h = translations.es.prepIllustrations;
const offering = translations.es.offering;

function renderScreen() {
  return render(
    <PremiumProvider>
      <PrepIllustrationsListScreen />
    </PremiumProvider>,
  );
}

async function seedIllustrations(map: PrepIllustrationsMap) {
  await AsyncStorage.setItem(
    PREP_ILLUSTRATIONS_KEY,
    serializePrepIllustrationsMap(map),
  );
}

async function unlockPremium() {
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
}

describe('PrepIllustrationsListScreen — Tanda 4', () => {
  beforeEach(async () => {
    mockPush.mockClear();
    mockBack.mockClear();
    mockOpenOfferingSheet.mockClear();
    mockToast.success.mockClear();
    mockToast.warning.mockClear();
    mockParams = {};
    await AsyncStorage.removeItem(PREP_ILLUSTRATIONS_KEY);
    await AsyncStorage.removeItem('@prep_notes');
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  it('shows a locked teaser for a free reader instead of the list', async () => {
    const {findByText, queryByText} = renderScreen();
    expect(await findByText(h.lockedTitle)).toBeTruthy();
    expect(queryByText(h.emptyTitle)).toBeNull();
  });

  it('opens the offering sheet when a free reader taps the unlock button', async () => {
    const {findByLabelText} = renderScreen();
    fireEvent.press(
      await findByLabelText(`${h.title} — ${offering.badgeA11y}`),
    );
    expect(mockOpenOfferingSheet).toHaveBeenCalledTimes(1);
  });

  // Header-overflow fix: on a long title the EXCLUSIVO badge must never be
  // pushed off-screen — the title truncates (numberOfLines) and shrinks
  // (flexShrink via styles, not asserted here) while the badge always
  // renders its full text and never shrinks.
  it('truncates the header title instead of letting it push the EXCLUSIVO badge off-screen', async () => {
    const {findByText} = renderScreen();
    const title = await findByText(h.title);
    expect(title.props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(title.props.style).flexShrink).toBe(1);
    const badge = await findByText(h.exclusiveLabel);
    expect(badge.props.numberOfLines).toBe(1);
    expect(badge.props.adjustsFontSizeToFit).toBe(true);
  });

  it('shows the empty state for a premium reader with no illustrations', async () => {
    await unlockPremium();
    const {findByText} = renderScreen();
    expect(await findByText(h.emptyTitle)).toBeTruthy();
  });

  it('creates a BLANK illustration and navigates straight to its editor', async () => {
    await unlockPremium();
    const {findByLabelText, findByText} = renderScreen();
    await findByText(h.emptyTitle);
    fireEvent.press(await findByLabelText(h.newIllustration));

    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    const [path] = mockPush.mock.calls[0];
    expect(path).toMatch(/^\/features\/prep\/illustrations\/illustration_/);
  });

  it('lists an existing illustration with its category badge and body preview', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: 'El reloj y el relojero',
        body: 'Un argumento clásico de diseño',
        category: 'analogy',
        createdAt: 1,
        updatedAt: 100,
      },
    });
    const {findByText, findAllByText} = renderScreen();
    expect(await findByText('El reloj y el relojero')).toBeTruthy();
    // Appears twice: the filter chip AND the row's own category badge.
    expect(
      (await findAllByText(h.categories.analogy)).length,
    ).toBeGreaterThanOrEqual(2);
    expect(await findByText('Un argumento clásico de diseño')).toBeTruthy();
  });

  it('shows the untitled placeholder for a blank illustration', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: '',
        body: '',
        category: 'humor',
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const {findByText} = renderScreen();
    expect(await findByText(h.untitled)).toBeTruthy();
  });

  it('opens an existing illustration on tap', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: 'Cita de Spurgeon',
        body: 'Sobre la oración',
        category: 'quote',
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const {findByText} = renderScreen();
    fireEvent.press(await findByText('Cita de Spurgeon'));
    expect(mockPush).toHaveBeenCalledWith('/features/prep/illustrations/i1');
  });

  it('filters the search results by title/body substring', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: 'El reloj y el relojero',
        body: 'Diseño',
        category: 'analogy',
        createdAt: 1,
        updatedAt: 2,
      },
      i2: {
        id: 'i2',
        title: 'La semilla de mostaza',
        body: 'Crece en fe',
        category: 'analogy',
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const {findByPlaceholderText, findByText, queryByText} = renderScreen();
    await findByText('El reloj y el relojero');
    fireEvent.changeText(
      await findByPlaceholderText(h.searchPlaceholder),
      'mostaza',
    );
    expect(await findByText('La semilla de mostaza')).toBeTruthy();
    await waitFor(() =>
      expect(queryByText('El reloj y el relojero')).toBeNull(),
    );
  });

  it('filters by category chip', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: 'Anécdota histórica',
        body: '',
        category: 'historical',
        createdAt: 1,
        updatedAt: 2,
      },
      i2: {
        id: 'i2',
        title: 'Un chiste',
        body: '',
        category: 'humor',
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const {findAllByText, findByText, queryByText} = renderScreen();
    await findByText('Anécdota histórica');
    // Two matches expected: the filter chip AND the row's own category
    // badge — press the chip (first match).
    const humorMatches = await findAllByText(h.categories.humor);
    fireEvent.press(humorMatches[0]);
    expect(await findByText('Un chiste')).toBeTruthy();
    await waitFor(() => expect(queryByText('Anécdota histórica')).toBeNull());
  });

  it('shows a limit warning instead of creating past MAX_ILLUSTRATIONS', async () => {
    await unlockPremium();
    const map: PrepIllustrationsMap = {};
    for (let i = 0; i < MAX_ILLUSTRATIONS; i++) {
      map[`i${i}`] = {
        id: `i${i}`,
        title: `Ilustración ${i}`,
        body: '',
        category: 'humor',
        createdAt: i,
        updatedAt: i,
      };
    }
    await seedIllustrations(map);
    const {findByLabelText} = renderScreen();
    fireEvent.press(await findByLabelText(h.newIllustration));
    await waitFor(() => expect(mockToast.warning).toHaveBeenCalledTimes(1));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('deletes an illustration after confirming', async () => {
    await unlockPremium();
    await seedIllustrations({
      i1: {
        id: 'i1',
        title: 'Para borrar',
        body: '',
        category: 'humor',
        createdAt: 1,
        updatedAt: 1,
      },
    });
    const {findByText, findByLabelText, queryByText} = renderScreen();
    await findByText('Para borrar');
    fireEvent.press(await findByLabelText(h.deleteLabel));
    expect(await findByText(h.deleteConfirmTitle)).toBeTruthy();
    fireEvent.press(await findByText(translations.es.delete));

    // Generous timeout: under the full parallel test run this reload
    // (confirm → delete → reload the list) can occasionally take longer
    // than RTL's default 1000ms wait.
    expect(await findByText(h.emptyTitle, {}, {timeout: 5000})).toBeTruthy();
    expect(queryByText('Para borrar')).toBeNull();
  });

  // R9-52, the bank (S162) — the real store, with `setItem` rejecting only
  // for `@prep_illustrations`. Creating used to resolve `null` (the tap did
  // nothing) and deleting used to resolve (nothing said).
  describe('a failed write of the bank', () => {
    const setItem = AsyncStorage.setItem as jest.Mock;
    const real = setItem.getMockImplementation()!;
    let failed = 0;
    beforeEach(() => {
      mockToast.error.mockClear();
      failed = 0;
    });
    afterEach(() => {
      setItem.mockImplementation(real);
    });
    function failBankWrites() {
      setItem.mockImplementation((key: string, value: string) => {
        if (key === '@prep_illustrations') {
          failed += 1;
          return Promise.reject(new Error('disco lleno'));
        }
        return real(key, value);
      });
    }

    it('creating shows an error and opens nothing', async () => {
      await unlockPremium();
      const {findByLabelText, findByText} = renderScreen();
      await findByText(h.emptyTitle);
      failBankWrites();
      fireEvent.press(await findByLabelText(h.newIllustration));

      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
      expect(mockToast.error).toHaveBeenCalledWith(
        translations.es.prepTable.saveError,
      );
      expect(failed).toBe(1);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('deleting shows an error, and the illustration stays listed', async () => {
      await unlockPremium();
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'No se borra',
          body: '',
          category: 'humor',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      const {findByText, findByLabelText} = renderScreen();
      await findByText('No se borra');
      failBankWrites();
      fireEvent.press(await findByLabelText(h.deleteLabel));
      fireEvent.press(await findByText(translations.es.delete));

      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
      expect(mockToast.error).toHaveBeenCalledWith(
        translations.es.prepTable.saveError,
      );
      expect(failed).toBe(1);
      expect(await findByText('No se borra')).toBeTruthy();
    });
  });

  describe('insert mode (adding a saved illustration to the current preparation)', () => {
    beforeEach(() => {
      mockParams = {insertPassageKey: 'John/3/16'};
    });

    it('shows the insert banner with the passage label', async () => {
      await unlockPremium();
      const {findByText} = renderScreen();
      expect(
        await findByText(h.insertTitle.replace('{{passage}}', 'Juan 3:16')),
      ).toBeTruthy();
    });

    it("inserts the tapped illustration into the passage's application notes and goes back", async () => {
      await unlockPremium();
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'El reloj y el relojero',
          body: 'Un argumento clásico de diseño',
          category: 'analogy',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      const {findByText} = renderScreen();
      fireEvent.press(await findByText('El reloj y el relojero'));

      await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
      expect(mockToast.success).toHaveBeenCalledWith(h.insertedToast);

      const notes = await getPrepNotes('John/3/16');
      expect(notes.sections.application).toBe(
        'El reloj y el relojero\nUn argumento clásico de diseño',
      );
      // The editor is never opened while inserting.
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('appends to existing application notes instead of overwriting them', async () => {
      await unlockPremium();
      await savePrepNote(
        'John/3/16',
        'application',
        'Nota previa del predicador.',
      );
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'La semilla de mostaza',
          body: 'Crece en fe',
          category: 'analogy',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      const {findByText} = renderScreen();
      fireEvent.press(await findByText('La semilla de mostaza'));

      await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
      const notes = await getPrepNotes('John/3/16');
      expect(notes.sections.application).toBe(
        'Nota previa del predicador.\n\nLa semilla de mostaza\nCrece en fe',
      );
    });

    // R9-52 — the write of the notes fails (the real store, with `setItem`
    // rejecting only for `@prep_notes`). It used to resolve anyway, and the
    // screen said "added" and went back with nothing saved.
    it('a failed save shows an error, no success toast, and stays on the screen', async () => {
      await unlockPremium();
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'El hijo pródigo',
          body: 'El padre corre',
          category: 'testimony',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      mockToast.error.mockClear();
      const setItem = AsyncStorage.setItem as jest.Mock;
      const real = setItem.getMockImplementation()!;
      let failed = 0;
      setItem.mockImplementation((key: string, value: string) => {
        if (key === '@prep_notes') {
          failed += 1;
          return Promise.reject(new Error('disco lleno'));
        }
        return real(key, value);
      });
      try {
        const {findByText} = renderScreen();
        fireEvent.press(await findByText('El hijo pródigo'));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
        expect(mockToast.error).toHaveBeenCalledWith(
          translations.es.prepTable.saveError,
        );
        // CONTROL: the write was attempted and failed.
        expect(failed).toBe(1);
        expect(mockToast.success).not.toHaveBeenCalled();
        expect(mockBack).not.toHaveBeenCalled();
        expect(await AsyncStorage.getItem('@prep_notes')).toBeNull();
      } finally {
        setItem.mockImplementation(real);
      }
    });

    // R9-600 — the read of the notes fails once (the real store, with
    // `getItem` rejecting only for `@prep_notes`). It used to come back as
    // "no notes", and the screen saved the illustration ALONE over the
    // section, then said "added": the preparer's prose was gone.
    it('a failed read of the notes keeps the prose, shows an error, and stays', async () => {
      await unlockPremium();
      await savePrepNote('John/3/16', 'application', 'Prosa previa a mano.');
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'La oveja perdida',
          body: 'El pastor deja las noventa y nueve',
          category: 'testimony',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      const before = await AsyncStorage.getItem('@prep_notes');
      mockToast.error.mockClear();
      const getItem = AsyncStorage.getItem as jest.Mock;
      const real = getItem.getMockImplementation()!;
      let failed = 0;
      getItem.mockImplementation((key: string) => {
        if (key === '@prep_notes' && failed === 0) {
          failed += 1;
          return Promise.reject(new Error('lectura rota'));
        }
        return real(key);
      });
      try {
        const {findByText} = renderScreen();
        fireEvent.press(await findByText('La oveja perdida'));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
        expect(mockToast.error).toHaveBeenCalledWith(
          translations.es.prepTable.saveError,
        );
        // CONTROL: the read was attempted and failed.
        expect(failed).toBe(1);
        expect(mockToast.success).not.toHaveBeenCalled();
        expect(mockBack).not.toHaveBeenCalled();
        const notes = await getPrepNotes('John/3/16');
        expect(notes.sections.application).toBe('Prosa previa a mano.');
        // Nothing was written: not even the same prose with a new stamp.
        expect(await AsyncStorage.getItem('@prep_notes')).toBe(before);
      } finally {
        getItem.mockImplementation(real);
      }
    });

    it('dismisses the insert banner and browses normally afterward', async () => {
      await unlockPremium();
      await seedIllustrations({
        i1: {
          id: 'i1',
          title: 'Cita de Spurgeon',
          body: 'Sobre la oración',
          category: 'quote',
          createdAt: 1,
          updatedAt: 1,
        },
      });
      const {findByText, queryByText} = renderScreen();
      fireEvent.press(await findByText(h.insertDismiss));

      await waitFor(() =>
        expect(
          queryByText(h.insertTitle.replace('{{passage}}', 'Juan 3:16')),
        ).toBeNull(),
      );

      fireEvent.press(await findByText('Cita de Spurgeon'));
      expect(mockPush).toHaveBeenCalledWith('/features/prep/illustrations/i1');
      expect(mockBack).not.toHaveBeenCalled();
    });
  });
});

// R9-461 — a repeated key (`?insertPassageKey=a&insertPassageKey=b`) arrives
// as an array: `parsePassageKey` threw in the render.
describe('R9-461 — a repeated insertPassageKey does not take the screen down', () => {
  it('mounts with the key repeated (the free teaser shows)', async () => {
    mockParams = {insertPassageKey: ['John/3/16', 'John/3/16']} as never;
    const {findByText} = renderScreen();
    expect(await findByText(h.lockedTitle)).toBeTruthy();
  });
});
