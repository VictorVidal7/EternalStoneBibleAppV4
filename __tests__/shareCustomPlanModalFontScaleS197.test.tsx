/**
 * S197 F1 — the «share your plan» dialog's intro at the system font's maximum.
 *
 * On Android a fixed `lineHeight` does not obey `maxFontSizeMultiplier`
 * (measured in S193 on the offering sheet: a capped letter, but lines from 20
 * to ~34 dp at font scale 2.0). The intro (13.5/20) stops at AppText's default
 * cap (1.6×) but its line would double to 40, in a card with no scroll.
 *
 * Jest has no layout engine and measures no height: this pins the sizes the
 * native side will draw, modelling the measured behaviour (a scaled Text
 * multiplies its `lineHeight` by the full font scale; a Text with
 * `allowFontScaling={false}` draws what it is given).
 *
 * The REAL component and the REAL AppText. Mocked: theme, toast, the toast
 * host, haptics, and the link builders (the link is not what is measured).
 */
import {render, act} from '@testing-library/react-native';
import {Dimensions, StyleSheet} from 'react-native';
import {ShareCustomPlanModal} from '../src/components/together/ShareCustomPlanModal';
import type {ReadingPlan} from '../src/constants/reading-plans';

jest.mock('@hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#123456'});
  const value = {isDark: false, colors};
  return {useTheme: () => value};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {show: jest.fn(), success: jest.fn(), error: jest.fn()};
  return {useToast: () => value};
});
jest.mock('@context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('@lib/together', () => ({
  encodeHttpsLink: () => 'https://example.invalid/p',
}));
jest.mock('@lib/reading/customPlans', () => ({
  bundleFromCustomPlan: () => ({}),
}));

const intro = require('../src/i18n/translations').translations.es.together
  .shareCustomIntro as string;
const plan = {id: 'custom-1', name: 'Mi plan'} as unknown as ReadingPlan;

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
  render(<ShareCustomPlanModal visible plan={plan} onClose={jest.fn()} />);

describe('S197 F1 — la intro de «compartir plan» a 2,0', () => {
  it('a 2,0: letra e interlineado topados a 1,6x (20 → 32, no 40)', () => {
    setFontScale(2);
    const view = renderModal();
    expect(drawn(view.getByText(intro), 2)).toEqual({
      fontSize: 21.6,
      lineHeight: 32,
    });
  });

  it('CONTROL a 1,0: los tamaños de siempre', () => {
    setFontScale(1);
    const view = renderModal();
    expect(drawn(view.getByText(intro), 1)).toEqual({
      fontSize: 13.5,
      lineHeight: 20,
    });
  });
});
