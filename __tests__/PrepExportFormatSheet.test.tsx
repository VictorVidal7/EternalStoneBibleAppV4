/**
 * PrepExportFormatSheet (Tanda 3) — the export-format picker for the "Mesa de
 * preparación". Pins the fully-controlled contract: 'manuscript' is always
 * tappable regardless of `isPremium`, the other 3 rows route to
 * `onLockedAction` instead of `onSelect` while locked, and the component
 * never reaches for usePremium()/useOfferingSheet() itself.
 */
import {render, fireEvent} from '@testing-library/react-native';
import {PrepExportFormatSheet} from '../src/features/study/PrepExportFormatSheet';

const mockColors = {
  text: '#0f172a',
  textSecondary: '#475569',
  border: '#cbd5e1',
  surface: '#ffffff',
  card: '#f8fafc',
  primary: '#2563eb',
  onPrimary: '#ffffff',
  overlay: 'rgba(0, 0, 0, 0.75)',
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
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), press: jest.fn(), success: jest.fn()},
}));

const p = require('../src/i18n/translations').translations.es.prepTable;

describe('PrepExportFormatSheet', () => {
  it('renders the title and all 4 format rows', () => {
    const {getByText} = render(
      <PrepExportFormatSheet
        visible
        isPremium={false}
        onSelect={jest.fn()}
        onLockedAction={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    expect(getByText(p.exportFormatSheetTitle)).toBeTruthy();
    expect(getByText(p.exportFormatManuscriptLabel)).toBeTruthy();
    expect(getByText(p.exportFormatOutlineLabel)).toBeTruthy();
    expect(getByText(p.exportFormatHandoutLabel)).toBeTruthy();
    expect(getByText(p.exportFormatDiscussionLabel)).toBeTruthy();
  });

  it('lets a free reader tap the free "manuscript" row', () => {
    const onSelect = jest.fn();
    const onLockedAction = jest.fn();
    const {getByLabelText} = render(
      <PrepExportFormatSheet
        visible
        isPremium={false}
        onSelect={onSelect}
        onLockedAction={onLockedAction}
        onClose={jest.fn()}
      />,
    );
    fireEvent.press(getByLabelText(p.exportFormatManuscriptLabel));
    expect(onSelect).toHaveBeenCalledWith('manuscript');
    expect(onLockedAction).not.toHaveBeenCalled();
  });

  it('routes a locked row (free reader) to onLockedAction, never onSelect', () => {
    const onSelect = jest.fn();
    const onLockedAction = jest.fn();
    const {getByLabelText} = render(
      <PrepExportFormatSheet
        visible
        isPremium={false}
        onSelect={onSelect}
        onLockedAction={onLockedAction}
        onClose={jest.fn()}
      />,
    );
    // Locked rows carry an accessibility label suffixed with the shared
    // offering-badge a11y text, same idiom as ReaderPreferencesSheet.
    const label = `${p.exportFormatOutlineLabel} — ${require('../src/i18n/translations').translations.es.offering.badgeA11y}`;
    fireEvent.press(getByLabelText(label));
    expect(onLockedAction).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('lets a premium reader tap every row, each calling onSelect with its own format', () => {
    const onSelect = jest.fn();
    const onLockedAction = jest.fn();
    const {getByLabelText} = render(
      <PrepExportFormatSheet
        visible
        isPremium
        onSelect={onSelect}
        onLockedAction={onLockedAction}
        onClose={jest.fn()}
      />,
    );
    fireEvent.press(getByLabelText(p.exportFormatOutlineLabel));
    fireEvent.press(getByLabelText(p.exportFormatHandoutLabel));
    fireEvent.press(getByLabelText(p.exportFormatDiscussionLabel));
    expect(onSelect.mock.calls).toEqual([
      ['outline'],
      ['handout'],
      ['discussion'],
    ]);
    expect(onLockedAction).not.toHaveBeenCalled();
  });

  it('fires onClose when the close button is tapped', () => {
    const onClose = jest.fn();
    const {getByLabelText} = render(
      <PrepExportFormatSheet
        visible
        isPremium={false}
        onSelect={jest.fn()}
        onLockedAction={jest.fn()}
        onClose={onClose}
      />,
    );
    fireEvent.press(getByLabelText(p.exportFormatCloseLabel));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// S197 F1 — on Android a fixed `lineHeight` does not obey
// `maxFontSizeMultiplier` (measured in S193 on the offering sheet: a capped
// letter, but lines from 20 to ~34 dp at font scale 2.0). This card has no
// scroll: four descriptions with doubled lines can push the last rows and
// the close button off the screen. Jest has no layout engine and measures no
// height: this pins the sizes the native side will draw, modelling the
// measured behaviour (a scaled Text multiplies its `lineHeight` by the full
// font scale; a Text with `allowFontScaling={false}` draws what it is given).
describe('S197 F1 — a 2,0 el interlineado crece con la letra, no más', () => {
  const {Dimensions, StyleSheet} = require('react-native');
  const {act} = require('@testing-library/react-native');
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

  const descs = [
    p.exportFormatManuscriptDesc,
    p.exportFormatOutlineDesc,
    p.exportFormatHandoutDesc,
    p.exportFormatDiscussionDesc,
  ];
  const renderSheet = () =>
    render(
      <PrepExportFormatSheet
        visible
        isPremium={false}
        onSelect={jest.fn()}
        onLockedAction={jest.fn()}
        onClose={jest.fn()}
      />,
    );

  it('a 2,0: las cuatro descripciones con letra e interlineado topados a 1,6x', () => {
    setFontScale(2);
    const view = renderSheet();
    for (const desc of descs) {
      expect(drawn(view.getByText(desc), 2)).toEqual({
        fontSize: 20,
        lineHeight: 27.2,
      });
    }
  });

  it('CONTROL a 1,0: los tamaños de siempre', () => {
    setFontScale(1);
    const view = renderSheet();
    for (const desc of descs) {
      expect(drawn(view.getByText(desc), 1)).toEqual({
        fontSize: 12.5,
        lineHeight: 17,
      });
    }
  });
});
