/**
 * R9-715 — the pulpit's status bar follows its STAGE, not only the theme.
 *
 * The pulpit is the one render that asks for light icons in the light theme:
 * its optional dark stage paints a fixed near-black (STAGE_BG) in both
 * themes, so `<ThemedStatusBar darkBackground={darkStage} />`. Without the
 * dark stage it paints `colors.background` (white in the light theme): dark
 * icons. An inverted prop (`!darkStage`) gave white on white and black on
 * black, and nothing caught it (S196, reviewer C).
 *
 * Lo REAL: the pulpit screen, the `PremiumProvider` (unlocked through the
 * entitlement cache in the simulated SecureStore, as prepPulpitScreen.test),
 * the `ThemeProvider` (the light theme saved in the simulated AsyncStorage)
 * and the dark-stage toggle pressed by its label. The focus: the mock runs
 * the effect on mount, as in themedStatusBarR9715. No medible acá: that
 * Android paints the icons (emulator).
 */
import {render, act, fireEvent} from '@testing-library/react-native';
import {StatusBar} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

jest.mock(
  'react-native/Libraries/Components/Touchable/TouchableOpacity',
  () => {
    const ReactActual = require('react');
    const {Pressable} = jest.requireActual('react-native');
    return {
      __esModule: true,
      default: ReactActual.forwardRef(
        ({children, ...props}: Record<string, unknown>, ref: unknown) =>
          ReactActual.createElement(Pressable, {...props, ref}, children),
      ),
    };
  },
);

const mockRouter = {back: jest.fn(), push: jest.fn()};
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    // Focused on mount (the cleanup runs on unmount).
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => cb(), [cb]);
    },
    useRouter: () => mockRouter,
    useLocalSearchParams: () => ({
      book: 'John',
      chapter: '3',
      startVerse: '16',
      endVerse: '21',
      version: 'RVR1960',
    }),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    getVerse: jest.fn().mockResolvedValue({text: 'Texto del versículo'}),
  },
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn()},
}));
jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));
jest.mock('@context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: jest.fn()}),
}));

import PulpitModeScreen from '../app/features/prep/pulpit';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ThemeProvider} from '../src/hooks/useTheme';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {translations} from '../src/i18n/translations';

const h = translations.es.prepPulpit;

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  }
}

/** The premium pulpit, under the real theme provider, the LIGHT theme saved. */
async function mountLightPulpit() {
  await AsyncStorage.clear();
  await AsyncStorage.setItem('@app_theme_mode', 'light');
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
  const r = render(
    <ThemeProvider>
      <PremiumProvider>
        <PulpitModeScreen />
      </PremiumProvider>
    </ThemeProvider>,
  );
  await flush();
  // The presenter view, not the locked teaser (premium is on).
  await r.findAllByText(/Texto del versículo/);
  expect(r.queryByText(h.lockedTitle)).toBeNull();
  return r;
}

const barStyles = (r: ReturnType<typeof render>) =>
  r.UNSAFE_queryAllByType(StatusBar).map(b => b.props.barStyle);

afterEach(async () => {
  await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
});

describe('R9-715 — the pulpit status bar follows the dark stage', () => {
  it('tema claro, sin escenario oscuro (fondo colors.background): íconos oscuros', async () => {
    const r = await mountLightPulpit();
    expect(
      r.getByLabelText(h.darkBackgroundToggle).props.accessibilityState,
    ).toEqual(expect.objectContaining({selected: false}));
    expect(barStyles(r)).toEqual(['dark-content']);
    r.unmount();
  });

  it('tema claro, con escenario oscuro (STAGE_BG en los dos temas): íconos claros', async () => {
    const r = await mountLightPulpit();
    await act(async () => {
      fireEvent.press(r.getByLabelText(h.darkBackgroundToggle));
    });
    await flush();
    expect(
      r.getByLabelText(h.darkBackgroundToggle).props.accessibilityState,
    ).toEqual(expect.objectContaining({selected: true}));
    expect(barStyles(r)).toEqual(['light-content']);
    r.unmount();
  });
});
