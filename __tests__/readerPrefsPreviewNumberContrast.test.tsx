/**
 * R9-756 vecino (S199, dK2) — the live preview of the reader preferences sheet
 * drew its verse number in `previewColors.primary`, which measured 3.30
 * (forest light), 3.56 (sunset light) and 3.41 (paper) on the preview ground,
 * and no longer matched the reader (which takes `primaryDark` there since
 * R9-756). Now it takes the reader's accent ink.
 *
 * Lo REAL: the sheet, the real `ThemeProvider` (driven by its own setters over
 * the AsyncStorage mock: every colour theme in light and dark, and high
 * contrast), the real reading palettes (`resolveReaderTheme`) and
 * `contrastRatio`. Lo sustituido: the reader preferences hook (only the
 * reading theme is read here), premium, the offering sheet, i18n, haptics.
 */
import {act, render} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';

// eslint-disable-next-line no-var
var mockReaderTheme = 'system';

jest.mock('../src/context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const noop = () => undefined;
  return {
    ...actual,
    useReaderPreferences: () => ({
      preferences: {
        ...actual.DEFAULT_READER_PREFERENCES,
        theme: mockReaderTheme,
      },
      hydrated: true,
      setFontFamily: noop,
      setFontSize: noop,
      setLineHeightMultiplier: noop,
      setTextAlign: noop,
      setMargin: noop,
      setTheme: noop,
      setAutoImmersiveOnListen: noop,
      setSwipeChapterNavigation: noop,
      setRedLetterWords: noop,
      reset: noop,
    }),
  };
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: true, isLoading: false};
  return {usePremium: () => value};
});
jest.mock('@context/OfferingSheetContext', () => {
  const value = {open: jest.fn()};
  return {useOfferingSheet: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), selection: jest.fn()},
}));

import {ReaderPreferencesSheet} from '../src/components/reading/ReaderPreferencesSheet';
import {
  ThemeProvider,
  useTheme,
  colorThemes,
  type ColorTheme,
} from '../src/hooks/useTheme';
import {
  READER_THEME_ORDER,
  resolveReaderTheme,
  type ReaderTheme,
} from '../src/styles/readerThemes';
import {contrastRatio} from '../src/lib/a11y/contrast';

async function settle(turns = 5) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

let theme: ReturnType<typeof useTheme> | null = null;
function Grab() {
  theme = useTheme();
  return null;
}

function Screen() {
  return (
    <ThemeProvider>
      <Grab />
      <ReaderPreferencesSheet visible onClose={jest.fn()} />
    </ThemeProvider>
  );
}

describe('R9-756 vecino — the preview verse number reaches 4.5:1 and keeps the accent', () => {
  it('every one of the 40 reading surfaces', async () => {
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    let count = 0;
    let keptAccent = 0;
    const each = (label: string) => {
      count++;
      const preview = r.getByTestId('reader-prefs-preview-text');
      const number = preview.findAll(
        c =>
          (c.type as unknown) === 'Text' &&
          StyleSheet.flatten(c.props.style)?.fontWeight === '700',
      )[0];
      const ink = StyleSheet.flatten(number.props.style).color as string;
      // The nearest host ancestor with a background: the preview card.
      let host = preview.parent;
      while (
        host &&
        !(
          typeof host.type === 'string' &&
          StyleSheet.flatten(host.props.style)?.backgroundColor
        )
      ) {
        host = host.parent;
      }
      const ground = StyleSheet.flatten(host!.props.style)
        .backgroundColor as string;
      const palette = resolveReaderTheme(
        theme!.colors,
        mockReaderTheme as ReaderTheme,
        theme!.isDark,
      );
      // The preview's own ground is the reading ground.
      if (ground !== palette.background) {
        under.push(`${label} ground ${ground} != ${palette.background}`);
      }
      const ratio = contrastRatio(ink, ground);
      if (ratio < 4.5) {
        under.push(`${label} number ${ink} on ${ground}=${ratio.toFixed(2)}`);
      }
      // The accent is kept wherever it reads (as in the reader).
      if (contrastRatio(palette.primary, ground) >= 4.5) {
        keptAccent++;
        if (ink !== palette.primary) {
          under.push(`${label} number ${ink} != primary ${palette.primary}`);
        }
      }
    };
    mockReaderTheme = 'system';
    await act(async () => {
      await theme!.setHighContrast(false);
    });
    for (const ct of Object.keys(colorThemes) as ColorTheme[]) {
      for (const mode of ['light', 'dark'] as const) {
        await act(async () => {
          await theme!.setColorTheme(ct);
          await theme!.setThemeMode(mode);
        });
        await settle(3);
        expect({ct: theme!.colorTheme, dark: theme!.isDark}).toEqual({
          ct,
          dark: mode === 'dark',
        });
        each(`system ${ct}/${mode}`);
      }
    }
    await act(async () => {
      await theme!.setHighContrast(true);
    });
    await settle(3);
    each('system highContrast');
    await act(async () => {
      await theme!.setHighContrast(false);
      await theme!.setColorTheme('ocean');
      await theme!.setThemeMode('light');
    });
    await settle(3);
    for (const rt of READER_THEME_ORDER.filter(t => t !== 'system')) {
      mockReaderTheme = rt;
      r.rerender(<Screen />);
      await settle(3);
      each(rt);
    }
    expect(count).toBe(40);
    expect(keptAccent).toBeGreaterThan(0);
    expect(under).toEqual([]);
    r.unmount();
  });
});
