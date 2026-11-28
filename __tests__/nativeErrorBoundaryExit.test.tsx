/**
 * R9-412 — the native boundary was one, inside 19 providers, with nothing
 * above it, and «Reintentar» re-rendered the same route: a screen that throws
 * every time was a loop with no way out (measured on the device in S115).
 *
 * Lo REAL: expo-router (renderRouter), the native `ErrorBoundary` and its
 * fallback, and the `ErrorBoundary` export of `app/_layout.tsx` (the real
 * module). Lo sustituido: the routes (a screen that always throws, a Home
 * stand-in) and the root layout in the second part (one that throws, as a
 * provider above the inner boundary would).
 */
import React from 'react';
import {Text} from 'react-native';
import {act, fireEvent} from '@testing-library/react-native';
import {renderRouter, screen} from 'expo-router/testing-library';
import {Stack} from 'expo-router';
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

function Layout() {
  return (
    <ErrorBoundary>
      <Stack screenOptions={{headerShown: false}} />
    </ErrorBoundary>
  );
}
function Index() {
  return <Text>inicio</Text>;
}
function Rota(): React.ReactElement {
  throw new Error('pantalla rota');
}
function ThrowingRootLayout(): React.ReactElement {
  throw new Error('un provider de la raíz lanza');
}

describe('R9-412 — the native boundary has a way out', () => {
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

  it('CONTROL: «Reintentar» on a screen that always throws stays in the fallback', () => {
    const r = renderRouter(
      {_layout: Layout, index: Index, rota: Rota},
      {initialUrl: '/rota'},
    );
    expect(fallbackVisible()).toBe(true);
    pressLabel(es.retry, en.retry);
    expect(fallbackVisible()).toBe(true);
    expect(r.getPathname()).toBe('/rota');
  });

  it('«Volver al inicio» leaves the throwing route and shows Home', () => {
    const r = renderRouter(
      {_layout: Layout, index: Index, rota: Rota},
      {initialUrl: '/rota'},
    );
    expect(fallbackVisible()).toBe(true);
    act(() => pressLabel(es.goHome, en.goHome));
    expect(fallbackVisible()).toBe(false);
    expect(screen.getByText('inicio')).toBeTruthy();
    expect(r.getPathname()).toBe('/');
  });

  it('app/_layout.tsx exports an ErrorBoundary: a throw above the inner boundary shows the fallback instead of escaping', () => {
    const root = require('../app/_layout');
    let escaped: unknown = null;
    try {
      renderRouter(
        {
          _layout: {
            default: ThrowingRootLayout,
            ErrorBoundary: root.ErrorBoundary,
          },
          index: Index,
        } as never,
        {initialUrl: '/'},
      );
    } catch (e) {
      escaped = e;
    }
    expect(escaped).toBeNull();
    expect(fallbackVisible()).toBe(true);
    // No navigator is mounted under a root layout that threw: the button
    // must not throw either, and the retry re-renders (and falls again).
    act(() => pressLabel(es.goHome, en.goHome));
    expect(fallbackVisible()).toBe(true);
  }, 120000);

  // expo-router's `Try` has no componentDidCatch: if the root fallback does
  // not log, a throw in a root provider reaches no one (not Crashlytics).
  it('the root fallback (export of app/_layout) records the error once, and again for a new throw', () => {
    const root = require('../app/_layout');
    renderRouter(
      {
        _layout: {
          default: ThrowingRootLayout,
          ErrorBoundary: root.ErrorBoundary,
        },
        index: Index,
      } as never,
      {initialUrl: '/'},
    );
    expect(fallbackVisible()).toBe(true);
    expect(logSpy).toHaveBeenCalledTimes(1);
    const first = logSpy.mock.calls[0][1] as Error;
    expect(first).toBeInstanceOf(Error);
    expect(first.message).toBe('un provider de la raíz lanza');
    // «Reintentar» re-renders the root layout, which throws a NEW error.
    act(() => pressLabel(es.retry, en.retry));
    expect(fallbackVisible()).toBe(true);
    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls[1][1]).not.toBe(first);
  }, 120000);

  it('CONTROL: with the root export present, a screen throw is recorded once, by the inner boundary', () => {
    const root = require('../app/_layout');
    renderRouter(
      {
        _layout: {default: Layout, ErrorBoundary: root.ErrorBoundary},
        index: Index,
        rota: Rota,
      } as never,
      {initialUrl: '/rota'},
    );
    expect(fallbackVisible()).toBe(true);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][2]).toMatchObject({
      component: 'ErrorBoundary',
      action: 'componentDidCatch',
    });
    expect((logSpy.mock.calls[0][1] as Error).message).toBe('pantalla rota');
  }, 120000);
});
