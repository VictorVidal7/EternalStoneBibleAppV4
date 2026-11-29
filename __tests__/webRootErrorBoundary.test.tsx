/**
 * R9-412 (web) — `app/_layout.web.tsx` exported no `ErrorBoundary`, so a
 * throw in one of its root providers (above the boundary that wraps
 * `<AppContent />`) had nothing to catch it: expo-router only wraps a route
 * in its `Try` when the module exports `ErrorBoundary`, and the page went
 * blank. The native twin is `0a985ae3` + `cd1e3802`.
 *
 * Lo REAL: expo-router (renderRouter), the `ErrorBoundary` export of the real
 * `app/_layout.web.tsx` module, and the real WEB boundary file. Jest runs the
 * native platform, so the bare `@/components/ErrorBoundary` that the web
 * layout imports would load the NATIVE file; it is remapped here to the
 * actual `ErrorBoundary.web.tsx`, which is what Metro bundles for the web.
 * Lo sustituido: the root layout (one that throws, as a root provider
 * would) and a Home stand-in.
 */
import React from 'react';
import {Text} from 'react-native';
import {act, fireEvent} from '@testing-library/react-native';
import {renderRouter, screen} from 'expo-router/testing-library';
import {logger} from '../src/lib/utils/logger';
import {translations} from '../src/i18n/translations';

jest.mock('../src/components/ErrorBoundary', () =>
  jest.requireActual('../src/components/ErrorBoundary.web'),
);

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

function Index() {
  return <Text>inicio</Text>;
}
function ThrowingRootLayout(): React.ReactElement {
  throw new Error('un provider de la raíz web lanza');
}

describe('R9-412 (web) — a throw in a web root provider shows a fallback, not a blank page', () => {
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

  it('the web layout exports the WEB root fallback (not the native one)', () => {
    const root = require('../app/_layout.web');
    const web = jest.requireActual('../src/components/ErrorBoundary.web');
    expect(typeof root.ErrorBoundary).toBe('function');
    expect(root.ErrorBoundary).toBe(web.RootErrorFallback);
  });

  it('a throw above the inner boundary is caught, recorded once, and «Reintentar» records the new one', () => {
    const root = require('../app/_layout.web');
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
    expect(logSpy).toHaveBeenCalledTimes(1);
    const first = logSpy.mock.calls[0][1] as Error;
    expect(first.message).toBe('un provider de la raíz web lanza');
    expect(logSpy.mock.calls[0][2]).toMatchObject({
      component: 'RootErrorFallback',
    });
    // «Reintentar» re-renders the root layout, which throws a NEW error.
    act(() => pressLabel(es.retry, en.retry));
    expect(fallbackVisible()).toBe(true);
    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls[1][1]).not.toBe(first);
  }, 120000);

  it('CONTROL: a root that does not throw renders its routes', () => {
    const root = require('../app/_layout.web');
    function OkLayout() {
      const {Slot} = require('expo-router');
      return <Slot />;
    }
    renderRouter(
      {
        _layout: {default: OkLayout, ErrorBoundary: root.ErrorBoundary},
        index: Index,
      } as never,
      {initialUrl: '/'},
    );
    expect(fallbackVisible()).toBe(false);
    expect(screen.getByText('inicio')).toBeTruthy();
    expect(logSpy).not.toHaveBeenCalled();
  }, 120000);
});
