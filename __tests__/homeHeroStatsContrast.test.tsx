/**
 * R9-456 — la fila de estadísticas del recuadro de cabecera de Home (racha,
 * nivel, progreso) era un blanco fijo (el valor `#ffffff`, la etiqueta
 * `rgba(255,255,255,0.75)` de 9 px) sobre un vidrio blanco, y el degradado
 * del tema (`gradient.headerColors`, diagonal) termina claro en seis temas de
 * mañana: las cifras caían bajo 3:1.
 *
 * Lo REAL: Home, la `StatsCard` y el `ThemeProvider`, movido con sus propios
 * setters (modo, tema de color, alto contraste) y la hora del día (la lee al
 * montar), en las 129 paletas del recuadro: 16 temas × 4 horas × claro y
 * oscuro, más alto contraste. Los colores se leen de lo dibujado: la tinta de
 * cada cifra y etiqueta, el fondo de la fila y los colores del degradado. El
 * contraste se mide sobre cada color del degradado con el fondo de la fila
 * encima (la fila cruza el recuadro de lado a lado). Lo demás de Home, de
 * relleno (el arnés `helpers/homeHarness`).
 */
import {home, flush} from './helpers/homeHarness';
import {StyleSheet} from 'react-native';
import {render, screen, act} from '@testing-library/react-native';
import {
  ThemeProvider,
  useTheme,
  themePrimaryColors,
} from '../src/hooks/useTheme';
import type {ColorTheme} from '../src/hooks/useTheme';
import {contrastRatio} from '../src/lib/a11y/contrast';

jest.mock('expo-router', () =>
  require('./helpers/homeHarness').expoRouter('onMount'),
);
// La tarjeta real: lo que se prueba.
jest.mock('@components/celestial', () =>
  require('./helpers/homeHarness').celestial({StatsCard: 'real'}),
);
// Sin la animación de las cifras (CountUpText la salta con movimiento reducido).
jest.mock('@hooks/useReducedMotion', () =>
  require('./helpers/homeHarness').fakeReducedMotion(),
);
jest.mock('@context/ReadingProgressContext', () =>
  require('./helpers/homeHarness').fakeReadingProgress(),
);
jest.mock('@context/CustomPlansContext', () =>
  require('./helpers/homeHarness').fakeCustomPlans(),
);
jest.mock('@context/FavoritesContext', () =>
  require('./helpers/homeHarness').fakeFavorites(),
);

import HomeScreen from '../app/(tabs)/index';

beforeEach(() => {
  home.data.reducedMotion = true;
  home.data.stats = {totalVersesRead: 0, currentStreak: 12, level: 3};
});

const t = home.t;
const THEMES = Object.keys(themePrimaryColors) as ColorTheme[];
const HOURS = {morning: 8, afternoon: 14, evening: 19, night: 23} as const;
const r2 = (n: number) => Math.round(n * 100) / 100;

type RGBA = [number, number, number, number];
/** `#RRGGBB`, `#RRGGBBAA` o `rgba(r, g, b, a)`, como se dibujan. */
function parse(c: string): RGBA {
  const m = /^rgba?\(([^)]+)\)$/.exec(c.trim());
  if (m) {
    const [r, g, b, a = '1'] = m[1].split(',').map(s => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  const h = c.replace('#', '');
  const ch = (i: number) => parseInt(h.slice(i, i + 2), 16);
  return [ch(0), ch(2), ch(4), h.length === 8 ? ch(6) / 255 : 1];
}
/** `fg` (con su alfa) encima de un color sólido. */
function over(fg: string, solid: string): string {
  const [r, g, b, a] = parse(fg);
  const [R, G, B] = parse(solid);
  const mix = (x: number, y: number) =>
    Math.round(x * a + y * (1 - a))
      .toString(16)
      .padStart(2, '0');
  return '#' + mix(r, R) + mix(g, G) + mix(b, B);
}

let theme: ReturnType<typeof useTheme> | null = null;
function Grab() {
  theme = useTheme();
  return null;
}

function styleOf(
  node: {props: {style?: unknown}} | null,
): {backgroundColor?: unknown; color?: unknown} | null {
  return node?.props?.style
    ? (StyleSheet.flatten(node.props.style as never) as {
        backgroundColor?: unknown;
        color?: unknown;
      })
    : null;
}

/** Lo dibujado de la fila: cada etiqueta, su cifra, el fondo y el degradado. */
function readRow() {
  const label = screen.getByText(t.home.streakDays);
  let node = label.parent;
  let rowFill: string | undefined;
  let stops: string[] | undefined;
  while (node && !stops) {
    const st = styleOf(node);
    if (!rowFill && st?.backgroundColor) rowFill = st.backgroundColor as string;
    if (Array.isArray(node.props.colors)) stops = node.props.colors as string[];
    node = node.parent;
  }
  const texts: {what: string; ink: string}[] = [];
  for (const [name, text] of [
    ['racha', t.home.streakDays],
    ['nivel', t.home.level],
    ['progreso', t.home.progress],
  ] as const) {
    const l = screen.getByText(text);
    texts.push({what: name + ':etiqueta', ink: styleOf(l)!.color as string});
    // La cifra: el otro texto de la misma tarjeta.
    const hostTexts = (n: typeof l) =>
      n.findAll(x => (x.type as unknown) === 'Text');
    let card = l.parent!;
    while (hostTexts(card).length < 2) card = card.parent!;
    const value = hostTexts(card).find(x => x !== l)!;
    texts.push({what: name + ':cifra', ink: styleOf(value)!.color as string});
  }
  return {rowFill: rowFill!, stops: stops!, texts};
}

/** El peor contraste de cada texto sobre los colores del degradado con la fila encima. */
function worst(row: ReturnType<typeof readRow>) {
  const out: Record<string, number> = {};
  for (const {what, ink} of row.texts) {
    out[what] = Math.min(
      ...row.stops.map(stop => {
        const bg = over(row.rowFill, stop);
        return contrastRatio(over(ink, bg), bg);
      }),
    );
  }
  return out;
}

let hourSpy: jest.SpyInstance;
afterEach(() => hourSpy?.mockRestore());

async function measureHour(hour: number, name: string) {
  hourSpy = jest.spyOn(Date.prototype, 'getHours').mockReturnValue(hour);
  const r = render(
    <ThemeProvider>
      <Grab />
      <HomeScreen />
    </ThemeProvider>,
  );
  await flush(6);
  const rows: Record<string, Record<string, number>> = {};
  for (const mode of ['light', 'dark'] as const) {
    for (const ct of THEMES) {
      await act(async () => {
        await theme!.setHighContrast(false);
        await theme!.setThemeMode(mode);
        await theme!.setColorTheme(ct);
      });
      // El provider compuso de verdad la paleta pedida.
      expect([theme!.isDark, theme!.colorTheme, theme!.timeOfDay]).toEqual([
        mode === 'dark',
        ct,
        name,
      ]);
      rows[`${ct}.${name}.${mode}`] = worst(readRow());
    }
  }
  await act(async () => {
    await theme!.setHighContrast(true);
  });
  rows[`altoContraste.${name}`] = worst(readRow());
  r.unmount();
  hourSpy.mockRestore();
  return rows;
}

function under(rows: Record<string, Record<string, number>>, min: number) {
  const bad: string[] = [];
  for (const [p, row] of Object.entries(rows)) {
    for (const [what, v] of Object.entries(row)) {
      if (v < min) bad.push(`${p} ${what}=${r2(v)}`);
    }
  }
  return bad;
}

describe('R9-456 — la fila de estadísticas de Home se lee en cada paleta', () => {
  it.each(Object.entries(HOURS))(
    '%s: cifras y etiquetas ≥ 4.5:1 sobre todo el degradado, en los 16 temas, claro, oscuro y alto contraste',
    async (name, hour) => {
      const rows = await measureHour(hour, name);
      expect(Object.keys(rows)).toHaveLength(THEMES.length * 2 + 1);
      expect(under(rows, 4.5)).toEqual([]);
    },
  );
});
