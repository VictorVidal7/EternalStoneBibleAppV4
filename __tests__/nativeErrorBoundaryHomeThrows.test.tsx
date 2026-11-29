/**
 * R9-412 — the exit when the screen that throws IS Home. «Volver al inicio»
 * (0a985ae3) replaces to `/`: when a saved datum makes Home itself throw (the
 * S115 device measure, `@reading_plan_progress = null`, Home → «Algo salió
 * mal»), that button lands on the same throw, and so does «Reintentar» and a
 * cold start. On the device, a deep link to Settings plus «Reintentar» did
 * get out (S115): Settings opens and the user keeps every local datum (the
 * backup export lives there). Decided 2026-11-28: no «borrar datos» in the
 * fallback; a way out that destroys nothing.
 *
 * R9-411 is fixed, so the S115 datum no longer throws: Home is a stand-in
 * that always throws, as any future render throw in Home would.
 *
 * Lo REAL: expo-router (renderRouter) with a Tabs navigator like
 * `app/(tabs)/_layout.tsx` (lazy tabs, Home first), and the native
 * `ErrorBoundary` with its fallback, wrapping the root Stack as in
 * `app/_layout.tsx`. Lo sustituido: the screens.
 */
import React from 'react';
import {Text} from 'react-native';
import {act, fireEvent} from '@testing-library/react-native';
import {renderRouter, screen} from 'expo-router/testing-library';
import {Stack, Tabs} from 'expo-router';
import {ErrorBoundary} from '../src/components/ErrorBoundary';
import {logger} from '../src/lib/utils/logger';
import {translations} from '../src/i18n/translations';

const es = translations.es.app;
const en = translations.en.app;

const fallbackVisible = () =>
  !!(
    screen.queryByText(es.unexpectedErrorTitle) ??
    screen.queryByText(en.unexpectedErrorTitle)
  );
const pressLabel = (esLabel: string, enLabel: string) =>
  fireEvent.press(
    screen.queryByLabelText(esLabel) ?? screen.getByLabelText(enLabel),
  );

function RootLayout() {
  return (
    <ErrorBoundary>
      <Stack screenOptions={{headerShown: false}} />
    </ErrorBoundary>
  );
}
function TabsLayout() {
  return (
    <Tabs screenOptions={{headerShown: false}}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="bible" />
      <Tabs.Screen name="settings" />
    </Tabs>
  );
}
function BrokenHome(): React.ReactElement {
  throw new Error('un dato guardado tumba el inicio');
}
function Bible() {
  return <Text>biblia</Text>;
}
function Settings() {
  return <Text>ajustes</Text>;
}

const routes = () =>
  ({
    _layout: RootLayout,
    '(tabs)/_layout': TabsLayout,
    '(tabs)/index': BrokenHome,
    '(tabs)/bible': Bible,
    '(tabs)/settings': Settings,
  }) as never;

describe('R9-412 — when Home itself throws, the fallback still has a way out', () => {
  let errSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    logSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('MEASURE: «Volver al inicio» and «Reintentar» land on the same throw (the loop)', () => {
    renderRouter(routes(), {initialUrl: '/'});
    expect(fallbackVisible()).toBe(true);
    act(() => pressLabel(es.goHome, en.goHome));
    expect(fallbackVisible()).toBe(true);
    act(() => pressLabel(es.retry, en.retry));
    expect(fallbackVisible()).toBe(true);
    expect(screen.queryByText('ajustes')).toBeNull();
  }, 120000);

  it('«Ir a Ajustes» leaves Home and opens Settings, which does not throw', () => {
    const r = renderRouter(routes(), {initialUrl: '/'});
    expect(fallbackVisible()).toBe(true);
    act(() => pressLabel(es.goToSettings, en.goToSettings));
    expect(fallbackVisible()).toBe(false);
    expect(screen.getByText('ajustes')).toBeTruthy();
    expect(r.getPathname()).toBe('/settings');
  }, 120000);

  it('the root fallback (no navigator under it) does not throw on «Ir a Ajustes»', () => {
    const root = require('../app/_layout');
    function ThrowingRootLayout(): React.ReactElement {
      throw new Error('un provider de la raíz lanza');
    }
    renderRouter(
      {
        _layout: {
          default: ThrowingRootLayout,
          ErrorBoundary: root.ErrorBoundary,
        },
        index: Bible,
        settings: Settings,
      } as never,
      {initialUrl: '/'},
    );
    expect(fallbackVisible()).toBe(true);
    // The press must not throw; the root still throws for every route, so
    // the fallback stays.
    act(() => pressLabel(es.goToSettings, en.goToSettings));
    expect(fallbackVisible()).toBe(true);
  }, 120000);
});
