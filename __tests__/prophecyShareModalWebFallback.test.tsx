/**
 * Wiring test for `ProphecyShareModal` — one of the 7 standalone "share as
 * image" call sites that were hand-edited (not covered by the
 * `useShareImage` hook's own test) to call the new `shareOrDownloadImage`
 * web fallback. `shareOrDownloadImage.test.ts` covers the share-vs-download
 * decision itself; `useShareImageWebFallback.test.ts` covers the 11
 * hook-based modals. This pins that THIS site's hand-written branch is
 * wired correctly and preserves its deliberately asymmetric pre-existing
 * behavior: no success toast on the native "shared" path (the OS share
 * sheet is its own confirmation), but an explicit "downloaded" toast for
 * the new silent web-download path — and `onClose()` fires either way,
 * matching what the screen did before this change.
 */
import {render, act} from '@testing-library/react-native';
import {
  ProphecyShareModal,
  type ProphecyShareContent,
} from '../src/components/study/ProphecyShareModal';

type RootInstance = ReturnType<typeof render>['UNSAFE_root'];

/**
 * Presses the share button by invoking the `onPress` PROP directly, bypassing
 * `fireEvent.press`'s simulated touch-responder lifecycle. `getByLabelText`
 * resolves to the underlying HOST view (no `onPress` in its own props — RN
 * translates that into `onStartShouldSetResponder`/`onResponderRelease`
 * handlers instead), so `findAllByProps` walks the whole tree for the
 * composite `TouchableOpacity` that actually owns `onPress`.
 *
 * This button also swaps its children between an icon+label and an
 * `ActivityIndicator` when `sharing` flips true (mid-press, via
 * `setSharing(true)`). Calling the `onPress` prop directly exercises the
 * exact same `handleShare` this test cares about. (It was chosen because
 * `fireEvent.press` was said to crash react-test-renderer with "Unable to
 * locate attached view in the native tree" once the child swap and
 * TouchableOpacity's opacity fade raced. RN only throws that when NODE_ENV
 * isn't 'test', which jest.config.js now pins; and in S24 `fireEvent.press`
 * on this button passed all 3 cases under both 'test' and 'development'.)
 */
async function pressShare(root: RootInstance) {
  const candidates = root.findAllByProps({accessibilityLabel: 'Compartir'});
  const touchable = candidates.find(
    (el: (typeof candidates)[number]) => typeof el.props.onPress === 'function',
  );
  if (!touchable) throw new Error('Share TouchableOpacity not found');
  await act(async () => {
    touchable.props.onPress();
  });
}

const mockColors = {
  background: '#0f172a',
  surface: '#111827',
  border: '#374151',
  text: '#f1f5f9',
  textSecondary: '#94a3b8',
  textTertiary: '#64748b',
  primary: '#38bdf8',
  onPrimary: '#ffffff',
};

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({colors: mockColors}),
}));

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({t: require('../src/i18n/translations').translations.es}),
}));

const mockToastSuccess = jest.fn();
const mockToastError = jest.fn();
jest.mock('@context/ToastContext', () => ({
  useToast: () => ({success: mockToastSuccess, error: mockToastError}),
}));

jest.mock('@lib/haptics', () => ({
  haptics: {press: jest.fn(), tap: jest.fn()},
}));

jest.mock('@expo/vector-icons', () => ({
  Ionicons: () => null,
}));

jest.mock('react-native-view-shot', () => ({
  captureRef: jest.fn(() => Promise.resolve('data:image/png;base64,xxx')),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));

const mockShareOrDownloadImage = jest.fn();
jest.mock('@/features/share/shareOrDownloadImage', () => ({
  shareOrDownloadImage: (...args: unknown[]) =>
    mockShareOrDownloadImage(...args),
}));

const content: ProphecyShareContent = {
  accent: '#38bdf8',
  groupTitle: 'Mesiánica',
  label: 'El Siervo sufriente',
  note: 'Isaías anticipa la pasión de Cristo.',
  prophecyLabel: 'Profecía',
  prophecyRef: 'Isaías 53:5',
  prophecyText: 'Mas él herido fue por nuestras rebeliones...',
  fulfilledLabel: 'Cumplida en',
  fulfillmentRef: '1 Pedro 2:24',
  fulfillmentText: 'quien llevó él mismo nuestros pecados...',
  quoted: true,
  quotedLabel: 'Citada en el NT',
  signature: 'Eternal Stone Bible',
};

describe('ProphecyShareModal — web fallback wiring', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  function renderModal(onClose = jest.fn()) {
    const utils = render(
      <ProphecyShareModal visible onClose={onClose} content={content} />,
    );
    return {...utils, onClose};
  }

  it('on "shared": shows no success toast, but still calls onClose (matches pre-existing native behavior)', async () => {
    mockShareOrDownloadImage.mockResolvedValue('shared');
    const {UNSAFE_root, onClose} = renderModal();

    await pressShare(UNSAFE_root);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('on "downloaded": shows the distinct "Imagen descargada" toast AND still calls onClose (the new web fallback path)', async () => {
    mockShareOrDownloadImage.mockResolvedValue('downloaded');
    const {UNSAFE_root, onClose} = renderModal();

    await pressShare(UNSAFE_root);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).toHaveBeenCalledWith('Imagen descargada');
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('on "unavailable": shows the error toast and does NOT call onClose', async () => {
    mockShareOrDownloadImage.mockResolvedValue('unavailable');
    const {UNSAFE_root, onClose} = renderModal();

    await pressShare(UNSAFE_root);

    expect(mockToastError).toHaveBeenCalledWith(
      'No se pudo compartir la imagen',
    );
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// S197 F1 — on Android a fixed `lineHeight` does not obey
// `maxFontSizeMultiplier` (measured in S193 on the offering sheet: a capped
// letter, but lines from 20 to ~34 dp at font scale 2.0). This bottom sheet
// has no scroll: two verses and a note with doubled lines can push the
// card's top off the screen. Jest has no layout engine and measures no
// height: this pins the sizes the native side will draw, modelling the
// measured behaviour (a scaled Text multiplies its `lineHeight` by the full
// font scale; a Text with `allowFontScaling={false}` draws what it is given).
describe('S197 F1 — a 2,0 el interlineado crece con la letra, no más', () => {
  const {Dimensions, StyleSheet} = require('react-native');
  const original = Dimensions.get('window');
  const setFontScale = (fontScale: number) =>
    act(() => {
      Dimensions.set({
        window: {...original, fontScale},
        screen: {...original, fontScale},
      });
    });
  afterEach(() => setFontScale(original.fontScale));

  const drawn = (node: {props: Record<string, unknown>}, os: number) => {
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

  const renderModal = () =>
    render(
      <ProphecyShareModal visible onClose={jest.fn()} content={content} />,
    );

  it('a 2,0: los dos versículos y la nota topados a 1,6x', () => {
    setFontScale(2);
    const view = renderModal();
    for (const verse of [content.prophecyText, content.fulfillmentText]) {
      expect(drawn(view.getByText(verse), 2)).toEqual({
        fontSize: 28.8,
        lineHeight: 43.2,
      });
    }
    expect(drawn(view.getByText(content.note), 2)).toEqual({
      fontSize: 22.4,
      lineHeight: 33.6,
    });
  });

  it('CONTROL a 1,0: los tamaños de siempre', () => {
    setFontScale(1);
    const view = renderModal();
    for (const verse of [content.prophecyText, content.fulfillmentText]) {
      expect(drawn(view.getByText(verse), 1)).toEqual({
        fontSize: 18,
        lineHeight: 27,
      });
    }
    expect(drawn(view.getByText(content.note), 1)).toEqual({
      fontSize: 14,
      lineHeight: 21,
    });
  });
});
