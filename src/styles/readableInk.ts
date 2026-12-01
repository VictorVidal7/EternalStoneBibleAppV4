/**
 * readableInk — pick a theme ink that reads on the ground it is painted on.
 *
 * The reader's accent (verse numbers, reference links) is the theme's
 * `primary`, but `primary` does not reach 4.5:1 (WCAG 1.4.3) on every reading
 * ground: 3.30 forest light, 3.56 sunset light, 3.41 paper (R9-756). No single
 * key clears it on every theme without losing the accent (`primaryDark` falls
 * to 3.08 on dark themes), so the ink is chosen per theme: the first of an
 * ordered list of the theme's own colours that reaches the minimum, else a
 * fallback that always does (`text`). No palette value changes.
 *
 * Pure: no React, no React Native.
 */
import {contrastRatio, parseHexColor} from '../lib/a11y/contrast';

/** WCAG 1.4.3 — normal-size text. */
export const TEXT_MIN_CONTRAST = 4.5;

/**
 * The first of `candidates` that reaches `min`:1 on `ground`; else
 * `fallback`. A colour that cannot be parsed is skipped (never throws).
 */
export function firstReadableInk(
  candidates: readonly string[],
  ground: string,
  fallback: string,
  min: number = TEXT_MIN_CONTRAST,
): string {
  return (
    candidates.find(c => {
      try {
        return contrastRatio(c, ground) >= min;
      } catch {
        return false;
      }
    }) ?? fallback
  );
}

/**
 * The solid colour of `color + alphaHex` (two hex digits, as the reader
 * appends them to a `#RRGGBB` key) laid over a solid `ground`, rounded per
 * channel. Returns `ground` unchanged if either colour cannot be parsed.
 */
export function tintOver(
  color: string,
  alphaHex: string,
  ground: string,
): string {
  try {
    const a = parseInt(alphaHex, 16) / 255;
    const f = parseHexColor(color);
    const g = parseHexColor(ground);
    if (Number.isNaN(a)) return ground;
    const mix = (x: number, y: number) =>
      Math.round(x * a + y * (1 - a))
        .toString(16)
        .padStart(2, '0');
    return `#${mix(f.r, g.r)}${mix(f.g, g.g)}${mix(f.b, g.b)}`;
  } catch {
    return ground;
  }
}

/** The theme keys the accent ink is chosen from. */
export interface AccentInkColors {
  primary: string;
  primaryDark: string;
  text: string;
}

/**
 * The accent ink on `ground`: `primary` where it reaches 4.5:1, else
 * `primaryDark`, else `text`.
 */
export function readableAccentInk(
  colors: AccentInkColors,
  ground: string,
): string {
  return firstReadableInk(
    [colors.primary, colors.primaryDark],
    ground,
    colors.text,
  );
}
