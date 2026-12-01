/**
 * R9-756 vecino (S199, dK2) — the web reader drew its verse numbers in
 * `colors.primary` on `colors.background`: 3.30 forest light, 3.56 sunset
 * light (under 4.5:1). Now it takes the native reader's accent ink.
 *
 * Lo REAL: the web reader screen, the real `ThemeProvider` (driven by its own
 * setters over the AsyncStorage mock: every colour theme in light and dark,
 * and high contrast), the real `ReaderPreferencesProvider` and
 * `contrastRatio`. Premium/OfferingSheet are their real `.web` stubs (as in
 * chapterReaderWebFontPicker.test.tsx). Lo sustituido: the bible data, the
 * red-letter data, the router, icons, i18n, haptics.
 */
import {act, render} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';

jest.mock('@context/PremiumContext', () =>
  require('../src/context/PremiumContext.web'),
);
jest.mock('@context/OfferingSheetContext', () =>
  require('../src/context/OfferingSheetContext.web'),
);
const mockRouter = {push: jest.fn(), replace: jest.fn()};
const mockParams = {book: 'Juan', chapter: '3'};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: {Screen: () => null},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn()},
}));
jest.mock('@lib/reading/redLetterText.web', () => ({
  ...jest.requireActual('@lib/reading/redLetterText.web'),
  getRedLetterSpans: jest.fn(() => []),
  mergeRedLetterSpans: jest.fn((text: string) => [{text, isRedLetter: false}]),
  loadRedLetterSpans: jest.fn(async () => undefined),
}));
jest.mock('@lib/reading/redLetterText', () =>
  require('@lib/reading/redLetterText.web'),
);
const SAMPLE_VERSE = {
  book: 'Juan',
  chapter: 3,
  verse: 16,
  text: 'Porque de tal manera amó Dios al mundo...',
};
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async () => [SAMPLE_VERSE]),
  },
}));
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useBibleVersion', () => {
  const value = {
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  };
  return {
    useBibleVersion: () => value,
    useBibleVersionOptional: () => value,
  };
});

import ChapterReaderWeb from '../app/(tabs)/verse/[book]/[chapter].web';
import {ReaderPreferencesProvider} from '../src/context/ReaderPreferencesContext';
import {PremiumProvider} from '@context/PremiumContext';
import {OfferingSheetProvider} from '@context/OfferingSheetContext';
import {
  ThemeProvider,
  useTheme,
  colorThemes,
  type ColorTheme,
} from '../src/hooks/useTheme';
import {contrastRatio} from '../src/lib/a11y/contrast';

async function settle(turns = 10) {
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
      <PremiumProvider>
        <OfferingSheetProvider>
          <ReaderPreferencesProvider>
            <ChapterReaderWeb />
          </ReaderPreferencesProvider>
        </OfferingSheetProvider>
      </PremiumProvider>
    </ThemeProvider>
  );
}

describe('R9-756 vecino — the web reader verse number reaches 4.5:1 and keeps the accent', () => {
  it('every app colour theme in light and dark, and high contrast', async () => {
    const r = render(<Screen />);
    await settle();
    const under: string[] = [];
    let count = 0;
    let keptAccent = 0;
    const each = (label: string) => {
      count++;
      const verse = r.getByTestId('web-verse-text-16');
      const number = verse.findAll(
        c =>
          (c.type as unknown) === 'Text' &&
          StyleSheet.flatten(c.props.style)?.fontFamily !== undefined &&
          c.props.children?.[0] === 16,
      )[0];
      const ink = StyleSheet.flatten(number.props.style).color as string;
      // The nearest host ancestor with a background: the screen.
      let host = verse.parent;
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
      const ratio = contrastRatio(ink, ground);
      if (ratio < 4.5) {
        under.push(`${label} number ${ink} on ${ground}=${ratio.toFixed(2)}`);
      }
      const primary = theme!.colors.primary;
      if (contrastRatio(primary, ground) >= 4.5) {
        keptAccent++;
        if (ink !== primary) {
          under.push(`${label} number ${ink} != primary ${primary}`);
        }
      }
    };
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
        each(`${ct}/${mode}`);
      }
    }
    await act(async () => {
      await theme!.setHighContrast(true);
    });
    await settle(3);
    each('highContrast');
    expect(count).toBe(33);
    expect(keptAccent).toBeGreaterThan(0);
    expect(under).toEqual([]);
    r.unmount();
  });
});
