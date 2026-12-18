/**
 * D29 — la barra de pestañas con la letra del sistema grande.
 *
 * Con la letra del sistema a 2,0 en un teléfono de 360 dp, la barra pinta
 * «Busc…», «Logr…», «Ajust…»: la etiqueta de `Tabs` (expo-router) es un
 * `<Text numberOfLines={1}>` que crece con la letra del sistema y no cabe en
 * su pestaña (ancho / 5 − 10 dp). Eso solo se ve en un aparato: jest no mide
 * texto ni dibuja «…».
 *
 * Lo que SÍ se puede fijar aquí, y debe seguir valiendo con cualquier arreglo
 * que se elija (tope de escala, dos líneas, solo ícono, nombres más cortos):
 *  1. la barra muestra exactamente las cinco pestañas visibles, en su orden;
 *  2. cada una lleva a los lectores de pantalla el nombre ENTERO, en español
 *     y en inglés, aunque en pantalla se vea cortado. Hoy ese nombre sale del
 *     texto de la etiqueta (en Android no hay `accessibilityLabel` por
 *     defecto); si un arreglo quita o acorta el texto visible, esta prueba
 *     exige que el nombre entero llegue por `tabBarAccessibilityLabel`.
 *
 * Lo REAL: expo-router (renderRouter), su `Tabs` y su barra, el
 * `app/(tabs)/_layout.tsx` y las traducciones. Lo sustituido: el tema, el
 * idioma (se elige por prueba), los íconos y las pantallas (vacías).
 */
import React from 'react';
import {StyleSheet, Text} from 'react-native';
import {renderRouter, screen} from 'expo-router/testing-library';
import {translations} from '@/i18n/translations';

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  const insets = {top: 24, bottom: 24, left: 0, right: 0};
  return {
    ...actual,
    useSafeAreaInsets: () => insets,
    SafeAreaProvider: ({children}: {children: unknown}) => children,
    SafeAreaInsetsContext: actual.SafeAreaInsetsContext,
  };
});
const mockColors = new Proxy({}, {get: () => '#123456'});
const mockTheme = {
  isDark: false,
  colors: mockColors,
  gradient: {headerColors: ['#000', '#111']},
};
jest.mock('@hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang: {language: string; t: unknown} = {
  language: 'es',
  t: translations.es,
};
jest.mock('@hooks/useLanguage', () => ({useLanguage: () => mockLang}));

const TabLayout = require('../app/(tabs)/_layout').default;

const S = (name: string) => () => <Text>{`pantalla ${name}`}</Text>;
// Every screen the layout names, so no "no route named …" noise; only five
// are visible in the bar (the rest have `href: null`).
const SCREENS = [
  'index',
  'bible',
  'search',
  'achievements',
  'favorites',
  'notes',
  'highlights',
  'chapter/[book]',
  'verse/[book]/[chapter]',
  'features/study',
  'features/reference-chain',
  'features/constellation',
  'features/word-study',
  'plan/[id]',
  'conflicts',
  'settings',
];
function routes() {
  const r: Record<string, () => React.ReactElement> = {
    '(tabs)/_layout': TabLayout,
  };
  for (const s of SCREENS) r[`(tabs)/${s}`] = S(s);
  return r;
}

/** All the text under a node, joined. */
function textOf(node: {children: unknown[]}): string {
  const parts: string[] = [];
  const walk = (n: unknown) => {
    if (typeof n === 'string') parts.push(n);
    else if (n && typeof n === 'object' && 'children' in n)
      ((n as {children: unknown[]}).children ?? []).forEach(walk);
  };
  node.children.forEach(walk);
  return parts.join('');
}

// The label the bar itself adds on iOS only ("Buscar, tab, 3 of 16"); on
// Android the bar adds none and TalkBack reads the text inside the button.
const IOS_DEFAULT_LABEL = /, tab, \d+ of \d+$/;

/**
 * The name TalkBack announces on Android: an explicit
 * `tabBarAccessibilityLabel` if the layout sets one, else the text inside.
 * (This suite runs under jest-expo's iOS preset, where `Platform.OS` and
 * `process.env.EXPO_OS` are 'ios'; the bar's iOS-only default label is set
 * aside so the check stands for Android.)
 */
function androidName(node: {
  props: Record<string, unknown>;
  children: unknown[];
}): string {
  const label =
    (node.props.accessibilityLabel as string | undefined) ??
    (node.props['aria-label'] as string | undefined);
  if (label && !IOS_DEFAULT_LABEL.test(label)) return label;
  return textOf(node);
}

/** The five tab buttons: pressables that carry a selected state. */
function tabButtons() {
  return screen
    .getAllByRole(/^(tab|button)$/)
    .filter(
      n =>
        (n.props.accessibilityState as {selected?: boolean} | undefined)
          ?.selected !== undefined,
    );
}

describe.each([
  ['es', ['Inicio', 'Biblia', 'Buscar', 'Logros', 'Ajustes']],
  // S237c — «Achievements» se cortaba a letra normal en 360 dp (D29-3):
  // Victor eligió «Badges» para la pestaña (solo la pestaña); en la 237d,
  // «Awards» (D30-3: «Badges» chocaba con «Badges and Titles» de adentro).
  ['en', ['Home', 'Bible', 'Search', 'Awards', 'Settings']],
] as const)('barra de pestañas (%s)', (lang, names) => {
  beforeEach(() => {
    mockLang.language = lang;
    mockLang.t = translations[lang];
  });

  it('los nombres esperados son los de las traducciones', () => {
    const t = translations[lang].tabs;
    expect([t.home, t.bible, t.search, t.achievements, t.settings]).toEqual(
      names,
    );
  });

  it('muestra solo las cinco pestañas visibles, en orden', () => {
    renderRouter(routes(), {initialUrl: '/'});
    expect(tabButtons()).toHaveLength(5);
  });

  it('cada pestaña anuncia su nombre ENTERO (aunque se vea cortado)', () => {
    renderRouter(routes(), {initialUrl: '/'});
    const announced = tabButtons().map(t => androidName(t as never));
    // The whole word, never «Busc…»: the «…» is only drawn on screen.
    expect(announced).toEqual(names);
  });
});

/**
 * S237c (D29, opción A con el tope de la política `compact`): la etiqueta de
 * cada pestaña es un texto de UNA línea que crece con la letra del sistema
 * hasta 1,2 y no más (a 2,0 en 360 dp, «Busc…» y la etiqueta se metía en la
 * franja de gestos). Lo demás, igual que la etiqueta de `Tabs`: 11, -0,2 de
 * espaciado, 2 de margen arriba, centrada, el color de la pestaña y la
 * fuente `medium` del tema de navegación con el peso 600 de la app.
 */
describe('la etiqueta de la pestaña (S237c, tope 1,2)', () => {
  beforeEach(() => {
    mockLang.language = 'es';
    mockLang.t = translations.es;
  });

  it('cada etiqueta lleva el tope 1,2 y una sola línea', () => {
    renderRouter(routes(), {initialUrl: '/'});
    for (const name of ['Inicio', 'Biblia', 'Buscar', 'Logros', 'Ajustes']) {
      const label = screen.getByText(name);
      expect([name, label.props.maxFontSizeMultiplier]).toEqual([name, 1.2]);
      expect([name, label.props.numberOfLines]).toEqual([name, 1]);
    }
  });

  it('a letra normal se ve igual que antes (tamaño, espaciado, margen, color)', () => {
    renderRouter(routes(), {initialUrl: '/'});
    const style = StyleSheet.flatten(screen.getByText('Biblia').props.style);
    expect(style).toEqual(
      expect.objectContaining({
        fontSize: 11,
        fontWeight: '600',
        marginTop: 2,
        letterSpacing: -0.2,
        textAlign: 'center',
        color: '#123456',
      }),
    );
  });
});
