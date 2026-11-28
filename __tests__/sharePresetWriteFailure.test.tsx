/**
 * R9-416 — saving or deleting a share style with storage failing must say
 * so, keep the list as it was, and leave no unhandled rejection.
 *
 * Both share composers chained `.then` on the preset store's write with no
 * `.catch`: `PremiumShareExtras` (compact presets) and its flagship sibling
 * `ImageShareModal` (full presets). With `AsyncStorage.setItem` rejecting
 * (disk full), the user saw nothing — no toast, the list untouched — and the
 * rejection went unhandled.
 *
 * The real components and the real stores over the AsyncStorage jest mock;
 * only `setItem` is made to reject once. The «deleted» preset is measured on
 * disk: a failed delete leaves it there, so it must stay in the list too.
 */
import {render, fireEvent, waitFor} from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {ImageShareModal} from '../src/components/reading/ImageShareModal';
import {PremiumShareExtras} from '../src/features/share/PremiumShareExtras';
import {SHARE_TEMPLATES} from '../src/features/share/imageTemplates';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {__resetForTests} from '../src/lib/offering/offeringService';
import {getCompactStylePresets} from '../src/features/share/compactStylePresetsStore';
import {getStylePresets} from '../src/features/share/stylePresetsStore';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(async () => 'file://mock.png'),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn()},
}));
const mockColors = {
  background: '#ffffff',
  text: '#0f172a',
  textSecondary: '#475569',
  textTertiary: '#94a3b8',
  primary: '#1d4ed8',
  primaryLight: '#dbeafe',
  primaryDark: '#1e3a8a',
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
  show: jest.fn(),
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
};
jest.mock('../src/context/ToastContext', () => ({useToast: () => mockToast}));
jest.mock('../src/context/ReaderPreferencesContext', () => ({
  useReaderPreferences: () => ({
    preferences: {fontFamily: 'serif', fontSize: 20},
  }),
}));
jest.mock('../src/context/OfferingSheetContext', () => ({
  useOfferingSheet: () => ({open: jest.fn()}),
}));

const es = require('../src/i18n/translations').translations.es;

const unhandled: unknown[] = [];
const onUnhandled = (r: unknown) => unhandled.push(r);
beforeAll(() => process.on('unhandledRejection', onUnhandled));
afterAll(() => process.off('unhandledRejection', onUnhandled));

beforeEach(async () => {
  __resetForTests();
  jest.clearAllMocks();
  unhandled.length = 0;
  await AsyncStorage.clear();
  await SecureStore.setItemAsync(ENTITLEMENT_CACHE_KEY, 'true');
});

const flush = () => new Promise(r => setTimeout(r, 20));

// The AsyncStorage jest mock's methods are jest.fn()s themselves: a spy's
// mockRestore() would wipe their implementation for the next test. Swap the
// property by hand instead, and put the original back.
function failNextWrite() {
  const original = AsyncStorage.setItem;
  let failed = false;
  AsyncStorage.setItem = ((...args: Parameters<typeof original>) => {
    if (!failed) {
      failed = true;
      return Promise.reject(new Error('disk full'));
    }
    return original(...args);
  }) as typeof original;
  return {
    mockRestore: () => {
      AsyncStorage.setItem = original;
    },
  };
}

describe('R9-416 — PremiumShareExtras (compact presets)', () => {
  const KEY = '@share_style_presets_compact';
  const seed = [
    {
      id: 'p1',
      name: 'Mi estilo azul',
      templateId: 'classic',
      texture: 'none',
      createdAt: 1,
    },
  ];
  const renderExtras = () =>
    render(
      <PremiumShareExtras
        templates={SHARE_TEMPLATES}
        templateIndex={0}
        onSelectTemplate={jest.fn()}
        texture="none"
        onSelectTexture={jest.fn()}
        isPremium
        onLockedAction={jest.fn()}
      />,
    );

  it('a failed save warns and keeps the list', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(seed));
    const screen = renderExtras();
    expect(await screen.findByLabelText('Mi estilo azul')).toBeTruthy();

    const spy = failNextWrite();
    fireEvent.press(screen.getByLabelText(es.verse.imageSavePreset));
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.verse.imageStyleSaveError,
      ),
    );
    spy.mockRestore();
    await flush();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText(es.verse.imageDeletePreset)).toHaveLength(
      1,
    );
    expect(unhandled).toEqual([]);
  });

  it('a failed delete warns, and the preset stays on disk and in the list', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(seed));
    const screen = renderExtras();
    expect(await screen.findByLabelText('Mi estilo azul')).toBeTruthy();

    const spy = failNextWrite();
    fireEvent.press(screen.getByLabelText(es.verse.imageDeletePreset));
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.verse.imageStyleDeleteError,
      ),
    );
    spy.mockRestore();
    await flush();
    expect((await getCompactStylePresets()).map(p => p.id)).toEqual(['p1']);
    expect(screen.getByLabelText('Mi estilo azul')).toBeTruthy();
    expect(unhandled).toEqual([]);
  });
});

describe('R9-416 — ImageShareModal (full presets)', () => {
  const KEY = '@share_style_presets';
  const seed = [
    {
      id: 'p1',
      name: 'Mi estilo azul',
      templateId: 'classic',
      texture: 'none',
      fontSize: 20,
      textAlign: 'center',
      fontFamilyId: 'serif',
      aspect: 'square',
      createdAt: 1,
    },
  ];
  const renderModal = () =>
    render(
      <PremiumProvider>
        <ImageShareModal
          visible
          verseText="Porque de tal manera amó Dios al mundo..."
          verseReference="Juan 3:16"
          versionAbbr="RVR1960"
          verseCount={1}
          hasSelection
          cardSize={360}
          onClose={jest.fn()}
        />
      </PremiumProvider>,
    );

  it('a failed save warns and keeps the list', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(seed));
    const screen = renderModal();
    expect(await screen.findByText('Mi estilo azul')).toBeTruthy();
    // Wait for the entitlement: the button is unlabeled-premium once it lands.
    const save = await screen.findByLabelText(es.verse.imageSavePreset);

    const spy = failNextWrite();
    fireEvent.press(save);
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.verse.imageStyleSaveError,
      ),
    );
    spy.mockRestore();
    await flush();
    expect(mockToast.success).not.toHaveBeenCalled();
    expect(screen.getAllByLabelText(es.verse.imageDeletePreset)).toHaveLength(
      1,
    );
    expect(unhandled).toEqual([]);
  });

  it('a failed delete warns, and the preset stays on disk and in the list', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(seed));
    const screen = renderModal();
    expect(await screen.findByText('Mi estilo azul')).toBeTruthy();

    const spy = failNextWrite();
    fireEvent.press(screen.getByLabelText(es.verse.imageDeletePreset));
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        es.verse.imageStyleDeleteError,
      ),
    );
    spy.mockRestore();
    await flush();
    expect((await getStylePresets()).map(p => p.id)).toEqual(['p1']);
    expect(screen.getByText('Mi estilo azul')).toBeTruthy();
    expect(unhandled).toEqual([]);
  });
});
