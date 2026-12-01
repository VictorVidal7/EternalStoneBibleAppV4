/**
 * S89 audit — the Home reading-plan card was a bare TouchableOpacity (no role,
 * no label) so a screen reader announced its inner text nodes as plain text
 * with no actionable affordance. Pins the button role, the composed label
 * (name + subtitle + progress), and the action hint (continue/start).
 */
import {render} from '@testing-library/react-native';
import ReadingPlanCard from '../src/components/celestial/ReadingPlanCard';

const mockColors = {
  text: '#f1f5f9',
  textSecondary: '#94a3b8',
  primary: '#38bdf8',
  primaryLight: '#7dd3fc',
  primaryDark: '#0284c7',
  info: '#38bdf8',
};

jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({isDark: true, colors: mockColors}),
}));

jest.mock('../src/hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

jest.mock('expo-blur', () => {
  const {View} = require('react-native');
  return {BlurView: View};
});

jest.mock('../src/components/celestial/ProgressCircle', () => {
  const {View} = require('react-native');
  return {__esModule: true, default: View};
});

describe('ReadingPlanCard a11y (S89)', () => {
  it('exposes a button role with a composed label and action hint', () => {
    const {getByRole} = render(
      <ReadingPlanCard
        name="Salmos en 30 días"
        subtitle="Plan devocional"
        description="Un salmo por día"
        duration={30}
        daysCompleted={12}
        onPress={jest.fn()}
        continueText="Continuar"
      />,
    );

    const button = getByRole('button');
    expect(button.props.accessibilityLabel).toBe(
      'Salmos en 30 días, Plan devocional, 12/30',
    );
    expect(button.props.accessibilityHint).toBe('Continuar');
  });

  it('drops the subtitle from the label when absent', () => {
    const {getByRole} = render(
      <ReadingPlanCard
        name="Proverbios"
        duration={31}
        daysCompleted={0}
        onPress={jest.fn()}
        continueText="Empezar"
      />,
    );

    const button = getByRole('button');
    expect(button.props.accessibilityLabel).toBe('Proverbios, 0/31');
    expect(button.props.accessibilityHint).toBe('Empezar');
  });
});

// S197 F1 — on Android a fixed `lineHeight` does not obey
// `maxFontSizeMultiplier` (measured in S193 on the offering sheet: a capped
// letter, but lines from 20 to ~34 dp at font scale 2.0). This card has a
// FIXED height (262) with `overflow: hidden`: the extra air hides the
// description and the progress. Jest has no layout engine and measures no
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

  const renderCard = () =>
    render(
      <ReadingPlanCard
        name="Salmos en 30 días"
        subtitle="Plan devocional"
        description="Un salmo por día"
        duration={30}
        daysCompleted={12}
        onPress={jest.fn()}
      />,
    );

  it('a 2,0: nombre, subtítulo y descripción topados a 1,6x', () => {
    setFontScale(2);
    const view = renderCard();
    expect(drawn(view.getByText('Salmos en 30 días'), 2)).toEqual({
      fontSize: 20.8,
      lineHeight: 27.2,
    });
    expect(drawn(view.getByText('Plan devocional'), 2)).toEqual({
      fontSize: 17.6,
      lineHeight: 22.4,
    });
    expect(drawn(view.getByText('Un salmo por día'), 2)).toEqual({
      fontSize: 16,
      lineHeight: 22.4,
    });
  });

  it('CONTROL a 1,0: los tamaños de siempre', () => {
    setFontScale(1);
    const view = renderCard();
    expect(drawn(view.getByText('Salmos en 30 días'), 1)).toEqual({
      fontSize: 13,
      lineHeight: 17,
    });
    expect(drawn(view.getByText('Plan devocional'), 1)).toEqual({
      fontSize: 11,
      lineHeight: 14,
    });
    expect(drawn(view.getByText('Un salmo por día'), 1)).toEqual({
      fontSize: 10,
      lineHeight: 14,
    });
  });
});
