/**
 * R9-417 — in release, an unhandled promise rejection leaves a trace.
 *
 * On Hermes the global `Promise` is Hermes' own; RN turns its rejection
 * tracker on only in `__DEV__`, and Crashlytics hooks the `promise` library,
 * not Hermes. In release a rejection nobody caught reached neither a log nor
 * Crashlytics (S114, probe a7-3 with `__DEV__=false`).
 *
 * Lo REAL: `trackUnhandledRejections` from `app/_layout.tsx` and the real
 * `logger` (its `error` spied: that is the line to Crashlytics). Lo
 * sustituido: `HermesInternal` (a double with Hermes' two functions; jest
 * runs on Node, not Hermes), and the layout's providers and services (the
 * same doubles as `_layout.test.tsx`, so the module can load). Not
 * measurable here: that a release build on Hermes calls `onUnhandled` and the
 * non-fatal reaches the Crashlytics dashboard (emulator / internal testing).
 */
import React from 'react';
import {trackUnhandledRejections} from '../app/_layout';
import {logger} from '../src/lib/utils/logger';

jest.mock('../src/hooks/useTheme', () => ({
  ThemeProvider: ({children}: {children: React.ReactNode}) => children,
  useTheme: () => ({colors: {}}),
}));
jest.mock('../src/hooks/useBibleVersion', () => ({
  BibleVersionProvider: ({children}: {children: React.ReactNode}) => children,
  useBibleVersion: () => ({selectedVersion: {id: 'RVR1960'}}),
}));
jest.mock('../src/hooks/useLanguage', () => ({
  LanguageProvider: ({children}: {children: React.ReactNode}) => children,
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));
jest.mock('../src/hooks/useOnboarding', () => ({
  useOnboarding: () => ({completed: null, complete: jest.fn()}),
}));

// captured at factory-eval time would resolve to `undefined`. A wrapper
// closure defers the lookup to actual call time (inside `initializeApp()`,
// well after the whole file has finished initializing), which is safe.
const mockInitializeBibleData = jest.fn();
jest.mock('../src/lib/database/data-loader', () => ({
  initializeBibleData: (onProgress?: (loaded: number, total: number) => void) =>
    mockInitializeBibleData(onProgress),
}));

// ---- Best-effort services (Sprint V5.1) — controllable per-test ----
const mockPredictiveInitialize = jest.fn(() => Promise.resolve());
const mockWarmupCache = jest.fn(() => Promise.resolve());
const mockCleanup = jest.fn(() => Promise.resolve());
jest.mock('../src/lib/cache/PredictiveCache', () => ({
  predictiveCacheService: {
    initialize: () => mockPredictiveInitialize(),
    warmupCache: () => mockWarmupCache(),
    cleanup: () => mockCleanup(),
  },
}));

const mockBadgeInitialize = jest.fn();
jest.mock('../src/lib/badges/BadgeSystem', () => ({
  badgeSystemService: {
    initialize: () => mockBadgeInitialize(),
  },
}));

const mockVersionComparisonInitialize = jest.fn(() => Promise.resolve());
jest.mock('../src/lib/comparison/VersionComparison', () => ({
  versionComparisonService: {
    initialize: () => mockVersionComparisonInitialize(),
  },
}));

const mockWidgetInitialize = jest.fn(() => Promise.resolve());
jest.mock('../src/widgets/WidgetTaskHandler', () => ({
  widgetTaskHandler: {
    initialize: () => mockWidgetInitialize(),
  },
}));

const mockLoadReaderFonts = jest.fn(() => Promise.resolve());
jest.mock('../src/lib/reader/fontAssets', () => ({
  loadReaderFonts: () => mockLoadReaderFonts(),
}));

const mockInitializeOffering = jest.fn(() => Promise.resolve());
jest.mock('../src/lib/offering/offeringService', () => ({
  initialize: () => mockInitializeOffering(),
}));

// ---- Fired the moment `isLoading` flips to false — must not blow up ----
jest.mock('../src/lib/notifications/NotificationService', () => ({
  refreshDailyVerseNotifications: jest.fn(() => Promise.resolve()),
  refreshMemoryReminders: jest.fn(() => Promise.resolve()),
  refreshPrayerReminders: jest.fn(() => Promise.resolve()),
  refreshDevotionReminders: jest.fn(() => Promise.resolve()),
  refreshPropheticReminders: jest.fn(() => Promise.resolve()),
  refreshSabiasQueReminders: jest.fn(() => Promise.resolve()),
}));

// ---- expo-router: Stack is imported but never reached (onboarding is
// still `null` in this test), just needs to not throw on import ----
jest.mock('expo-router', () => ({
  Stack: Object.assign(() => null, {Screen: () => null}),
}));

// ---- Ancestor providers / components from `app/_layout.tsx`'s default
// `RootLayout` export — irrelevant to `AppContent` (which we import and
// render directly, bypassing `RootLayout`), but importing `_layout.tsx`
// still evaluates every top-level import in the file, so each of these
// must be stubbed to avoid dragging in native/Firebase-backed transitive
// dependencies (Firestore, SQLite, RevenueCat UI, audio, etc). ----
jest.mock('../src/context/AccessibilityPreferencesContext', () => ({
  AccessibilityPreferencesProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/ServicesContext', () => ({
  ServicesProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/ToastContext', () => ({
  ToastProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/ReadingProgressContext', () => ({
  ReadingProgressProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/FavoritesContext', () => ({
  FavoritesProvider: ({children}: {children: React.ReactNode}) => children,
  useFavorites: () => ({
    favorites: [],
    loading: false,
    addFavorite: jest.fn(() => Promise.resolve()),
  }),
}));
jest.mock('../src/lib/migrations/retiredBookmarksMigration', () => ({
  migrateRetiredBookmarksToFavorites: jest.fn(() => Promise.resolve()),
}));
jest.mock('../src/context/ReadingPlanProgressContext', () => ({
  ReadingPlanProgressProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/TogetherContext', () => ({
  TogetherProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/CustomPlansContext', () => ({
  CustomPlansProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/ReaderPreferencesContext', () => ({
  ReaderPreferencesProvider: ({children}: {children: React.ReactNode}) =>
    children,
}));
jest.mock('../src/context/MemoryDeckContext', () => ({
  MemoryDeckProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/AuthContext', () => ({
  AuthProvider: ({children}: {children: React.ReactNode}) => children,
  useAuth: () => ({user: null, isLoading: false}),
}));
jest.mock('../src/context/SyncEngineContext', () => ({
  SyncEngineProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/components/onboarding/OnboardingScreen', () => ({
  OnboardingScreen: () => null,
}));
jest.mock('../src/lib/database', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('../src/components/AchievementNotifications', () => ({
  AchievementNotifications: () => null,
}));
jest.mock('../src/features/audio/context/AudioPlayerContext', () => ({
  AudioPlayerProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/features/audio/components/MiniAudioPlayer', () => ({
  MiniAudioPlayer: () => null,
}));
jest.mock('../src/features/audio/components/AudioResumeRestorer', () => ({
  AudioResumeRestorer: () => null,
}));
jest.mock('../src/components/ScreenAwakeManager', () => ({
  ScreenAwakeManager: () => null,
}));
jest.mock('../src/features/audio/components/AudioChapterAdvancer', () => ({
  AudioChapterAdvancer: () => null,
}));
jest.mock('../src/features/audio/components/AudioListeningTracker', () => ({
  AudioListeningTracker: () => null,
}));
jest.mock('../src/context/PremiumContext', () => ({
  PremiumProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/OfferingSheetContext', () => ({
  OfferingSheetProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/context/DonationSheetContext', () => ({
  DonationSheetProvider: ({children}: {children: React.ReactNode}) => children,
}));
jest.mock('../src/components/PropheticReminderRouter', () => ({
  PropheticReminderRouter: () => null,
}));
jest.mock('../src/components/ErrorBoundary', () => ({
  ErrorBoundary: ({children}: {children: React.ReactNode}) => children,
}));

type Options = {
  allRejections: boolean;
  onUnhandled: (id: number, rejection: unknown) => void;
  onHandled: (id: number) => void;
};

/** Hermes' two functions, with `hasPromise` as the build says. */
function fakeHermes(hasPromise = true) {
  const enable = jest.fn<void, [Options]>();
  return {
    hermes: {
      hasPromise: () => hasPromise,
      enablePromiseRejectionTracker: enable,
    },
    enable,
    options: () => enable.mock.calls[0][0],
  };
}

const g = globalThis as {__DEV__?: boolean};
const wasDev = g.__DEV__;
let errorSpy: jest.SpyInstance;

beforeEach(() => {
  g.__DEV__ = false; // release
  errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  g.__DEV__ = wasDev;
  errorSpy.mockRestore();
});

describe('R9-417 — release logs each unhandled promise rejection', () => {
  it('in release, it turns on Hermes’ tracker for every rejection', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    expect(h.enable).toHaveBeenCalledTimes(1);
    expect(h.options().allRejections).toBe(true);
  });

  it('a rejection nobody caught goes to logger.error (a non-fatal), and nothing else', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);
    const boom = new Error('boom');

    expect(() => h.options().onUnhandled(7, boom)).not.toThrow();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('Unhandled promise rejection', boom, {
      component: 'RootLayout',
      action: 'unhandledRejection',
      id: 7,
    });
  });

  it('a rejection with a value that is not an Error is logged as one', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    h.options().onUnhandled(3, 'offline');

    const [, error] = errorSpy.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('offline');
  });

  it('a handled-later rejection logs nothing more', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    expect(() => h.options().onHandled(7)).not.toThrow();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('capped: a storm of rejections logs 20 per session', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    for (let i = 0; i < 50; i++) h.options().onUnhandled(i, new Error('x'));

    expect(errorSpy).toHaveBeenCalledTimes(20);
  });

  it('in __DEV__ it leaves RN’s own tracker (LogBox) alone', () => {
    g.__DEV__ = true;
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    expect(h.enable).not.toHaveBeenCalled();
  });

  it('loading the root layout in release turns it on (no call needed)', () => {
    const h = fakeHermes();
    const withHermes = globalThis as {HermesInternal?: unknown};
    withHermes.HermesInternal = h.hermes;
    try {
      jest.isolateModules(() => {
        require('../app/_layout');
      });
    } finally {
      delete withHermes.HermesInternal;
    }

    expect(h.enable).toHaveBeenCalledTimes(1);
  });

  it('without Hermes’ Promise (or without Hermes) it does nothing', () => {
    const h = fakeHermes(false);
    trackUnhandledRejections(h.hermes);
    expect(h.enable).not.toHaveBeenCalled();

    expect(() => trackUnhandledRejections(undefined)).not.toThrow();
  });
});

// Revisor A (S195): `onUnhandled` runs from a timer, so a throw out of it
// reaches the global error handler. `String()` throws for these values.
describe('R9-417 — the handler never throws (revisor A)', () => {
  const unconvertible: [string, () => unknown][] = [
    ['Object.create(null)', () => Object.create(null)],
    ['{toString: 1, valueOf: 1}', () => ({toString: 1, valueOf: 1})],
    [
      'a toString that throws',
      () => ({
        toString() {
          throw new Error('toString broke');
        },
      }),
    ],
  ];

  it.each(unconvertible)(
    'a rejection with %s does not throw and is still logged once, with a fixed text',
    (_name, make) => {
      const h = fakeHermes();
      trackUnhandledRejections(h.hermes);

      expect(() => h.options().onUnhandled(9, make())).not.toThrow();

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const [message, error, context] = errorSpy.mock.calls[0];
      expect(message).toBe('Unhandled promise rejection');
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        'Unhandled promise rejection (value not convertible to text)',
      );
      expect(context).toEqual({
        component: 'RootLayout',
        action: 'unhandledRejection',
        id: 9,
      });
    },
  );

  it('an unconvertible rejection counts once toward the cap', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    for (let i = 0; i < 25; i++)
      h.options().onUnhandled(i, Object.create(null));

    expect(errorSpy).toHaveBeenCalledTimes(20);
  });

  it('if logger.error itself throws, nothing leaves the handler', () => {
    errorSpy.mockImplementation(() => {
      throw new Error('logger broke');
    });
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    expect(() => h.options().onUnhandled(1, new Error('boom'))).not.toThrow();
    expect(() => h.options().onUnhandled(2, 'offline')).not.toThrow();
    expect(() => h.options().onUnhandled(3, Object.create(null))).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(3);
  });
});

// Revisor J (S195): two holes the 13 cases above leave open.
describe('R9-417 — the same Error, and the cap with a logger that throws (revisor J)', () => {
  // `toHaveBeenCalledWith(boom)` compares by equality: a copy with the same
  // message (and a new stack) passes it. The original stack is what makes the
  // non-fatal useful in Crashlytics.
  it('a rejected Error reaches logger.error as the same object, with its own stack', () => {
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);
    const boom = new Error('boom');
    const stack = boom.stack;

    h.options().onUnhandled(1, boom);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [, error] = errorSpy.mock.calls[0];
    expect(error).toBe(boom);
    expect((error as Error).stack).toBe(stack);
  });

  // Counting AFTER the logger would never count a call that throws: the
  // handler would try to log every rejection for the whole session.
  it('if logger.error always throws, the cap still stops it at 20', () => {
    errorSpy.mockImplementation(() => {
      throw new Error('logger broke');
    });
    const h = fakeHermes();
    trackUnhandledRejections(h.hermes);

    for (let i = 0; i < 25; i++)
      expect(() => h.options().onUnhandled(i, new Error('x'))).not.toThrow();

    expect(errorSpy).toHaveBeenCalledTimes(20);
  });
});
