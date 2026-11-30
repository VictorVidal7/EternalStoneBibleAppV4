/**
 * R9-644 — in «Océano» light, the blue `primary` and `info` reach 4.5:1 with
 * every ink and ground the theme pairs them with.
 *
 * `primary` and `info` were sky-600 (#0284c7): white on it 4.10:1, and it on
 * white 4.10:1 too; the info toast, with the best theme ink, 4.36:1. Normal
 * text asks 4.5:1. Now sky-700 (#0369a1), already in that theme's gradients.
 *
 * Lo REAL: the ThemeProvider, driven through its own setters (light mode,
 * «Océano», no high contrast) over the AsyncStorage mock, so the palette is
 * the one the app composes; the ratio is `contrastRatio`, the one
 * `toastInkContrast.test.tsx` uses. `card`/`surface` are translucent: they
 * are composited over the background and over the darkest stop of every
 * «Océano» gradient (the worst ground a card can sit on).
 */
import {act, render} from '@testing-library/react-native';
import {ThemeProvider, useTheme, colorThemes} from '../src/hooks/useTheme';
import {contrastRatio, parseHexColor} from '../src/lib/a11y/contrast';
import {staticColors} from '../src/styles/designTokens';

let theme: ReturnType<typeof useTheme> | null = null;
function Grab() {
  theme = useTheme();
  return null;
}

const hex = (n: number) => Math.round(n).toString(16).padStart(2, '0');

/** `rgba(r, g, b, a)` laid over a solid `#rrggbb`. */
function over(rgba: string, ground: string): string {
  const m = rgba.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/);
  if (!m) return rgba;
  const a = Number(m[4]);
  const g = parseHexColor(ground);
  const mix = (c: string, b: number) => Number(c) * a + b * (1 - a);
  return `#${hex(mix(m[1], g.r))}${hex(mix(m[2], g.g))}${hex(mix(m[3], g.b))}`;
}

async function oceanLight() {
  const r = render(
    <ThemeProvider>
      <Grab />
    </ThemeProvider>,
  );
  await act(async () => {});
  await act(async () => {
    await theme!.setThemeMode('light');
    await theme!.setColorTheme('ocean');
    await theme!.setHighContrast(false);
  });
  r.unmount();
  const r2 = render(
    <ThemeProvider>
      <Grab />
    </ThemeProvider>,
  );
  await act(async () => {});
  expect({dark: theme!.isDark, ct: theme!.colorTheme}).toEqual({
    dark: false,
    ct: 'ocean',
  });
  const colors = theme!.colors;
  r2.unmount();
  return colors;
}

describe('R9-644 — «Océano» light, primary and info', () => {
  it('every pair is ≥ 4.5:1', async () => {
    const c = await oceanLight();
    const darkest = Object.values(colorThemes.ocean.gradients).map(
      g => g.colors[0],
    );
    const pairs: Record<string, [string, string]> = {
      'onPrimary on primary': [c.onPrimary, c.primary],
      'primary on background': [c.primary, c.background],
      'primary on cardSolid': [c.primary, c.cardSolid],
      'primary on surfaceVariant': [c.primary, c.surfaceVariant],
      'primary on card (over background)': [
        c.primary,
        over(c.card, c.background),
      ],
      'primary on primaryLight': [c.primary, c.primaryLight],
      // The toast's info ink is the theme's text or background, whichever
      // contrasts more with the fill (R9-454).
      'toast ink on info': [
        contrastRatio(c.text, c.info) >= contrastRatio(c.background, c.info)
          ? c.text
          : c.background,
        c.info,
      ],
      'info on background': [c.info, c.background],
    };
    for (const g of darkest) {
      pairs[`primary on card (over ${g})`] = [c.primary, over(c.card, g)];
    }
    const under: string[] = [];
    for (const [name, [fg, bg]] of Object.entries(pairs)) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < 4.5) under.push(`${name}=${ratio.toFixed(2)}`);
    }
    expect(under).toEqual([]);
  });
});

/** A solid `#rrggbb` at `alpha` laid over a solid `#rrggbb` (the `+ '40'` suffixes). */
function tint(color: string, alpha: number, ground: string): string {
  const f = parseHexColor(color);
  const g = parseHexColor(ground);
  const mix = (a: number, b: number) => a * alpha + b * (1 - alpha);
  return `#${hex(mix(f.r, g.r))}${hex(mix(f.g, g.g))}${hex(mix(f.b, g.b))}`;
}

/**
 * R9-644, second half — `primaryDark` was `#0369a1`, the same as the new
 * `primary`, so every `[primary, primaryDark]` gradient of «Océano» light
 * (the feature headers, the empty-state button) was one flat tone. Now
 * sky-800 (#075985). The pairs are the ones `git grep primaryDark -- src app`
 * draws in light mode: ink on the gradients (checked against BOTH ends), and
 * `primaryDark` as ink on the theme's light grounds.
 */
describe('R9-644 — «Océano» light, primaryDark', () => {
  it('is a second tone, not primary again', async () => {
    const c = await oceanLight();
    expect(c.primaryDark.toLowerCase()).not.toBe(c.primary.toLowerCase());
  });

  it('every pair on it or in it is ≥ 4.5:1', async () => {
    const c = await oceanLight();
    const pairs: Record<string, [string, string]> = {};
    // Feature headers: `[colors.primary, colors.primaryDark]` (and the
    // reversed one of guided/lectio) under white titles and glass-white
    // subtitles; the empty-state button under `onPrimary`.
    const inks = {
      white: staticColors.white,
      glassWhite85: staticColors.glassWhite85,
      glassWhite90: staticColors.glassWhite90,
      glassWhite95: staticColors.glassWhite95,
      onPrimary: c.onPrimary,
    };
    for (const [inkName, ink] of Object.entries(inks)) {
      for (const [endName, end] of Object.entries({
        primary: c.primary,
        primaryDark: c.primaryDark,
      })) {
        pairs[`${inkName} on gradient end ${endName}`] = [over(ink, end), end];
      }
    }
    // Quiz: the selected filter chip, `primaryDark` ink on a white fill.
    pairs['quiz chip: primaryDark on white'] = [
      c.primaryDark,
      staticColors.white,
    ];
    pairs['primaryDark on primaryLight'] = [c.primaryDark, c.primaryLight];
    for (const [groundName, ground] of Object.entries({
      background: c.background,
      cardSolid: c.cardSolid,
      surfaceVariant: c.surfaceVariant,
    })) {
      pairs[`primaryDark on ${groundName}`] = [c.primaryDark, ground];
      // Settings: the active light/dark/auto option, `primary + '40'`.
      pairs[
        `settings active option: primaryDark on primary+40 over ${groundName}`
      ] = [c.primaryDark, tint(c.primary, 0x40 / 255, ground)];
      // Reader («Sistema» reading theme): a selected verse, `primary + '26'`.
      pairs[
        `reader selected verse: primaryDark on primary+26 over ${groundName}`
      ] = [c.primaryDark, tint(c.primary, 0x26 / 255, ground)];
      // IllustratedEmptyState: icons on the `primary + '14'` circles.
      pairs[`empty state icon: primaryDark on primary+14 over ${groundName}`] =
        [c.primaryDark, tint(c.primary, 0x14 / 255, ground)];
    }
    const under: string[] = [];
    for (const [name, [fg, bg]] of Object.entries(pairs)) {
      const ratio = contrastRatio(fg, bg);
      if (ratio < 4.5) under.push(`${name}=${ratio.toFixed(2)}`);
    }
    expect(under).toEqual([]);
  });
});
