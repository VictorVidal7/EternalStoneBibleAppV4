/**
 * R9-929 — un cambio de versión no revive la llegada después de un arrastre.
 *
 * Un cambio de versión recarga el capítulo con la misma ruta, todavía con
 * `?verse=N`. Antes, `loadChapter()` volvía a aplicar la llegada: saltaba a
 * N y encendía N en el Foco, aunque el lector ya se hubiera ido arrastrando.
 * Ahora, tras un arrastre en esa ruta, la recarga deja la llegada en paz.
 * Sin arrastre vuelve a N como antes; una ruta nueva (otro `?verse`, otro
 * capítulo) la vuelve a aplicar.
 *
 * Arnés: el lector real con `renderRouter` (como S220), capítulos de 20
 * versículos, `onLayout` disparado a mano (y = 100 × versículo) y un espía
 * sobre `scrollTo` de la ScrollView del lector (cada salto se anota como el
 * versículo donde cae). `renderRouter` usa los timers falsos de jest.
 */
import React from 'react';
import {ScrollView, StyleSheet, TouchableOpacity} from 'react-native';
import {Tabs, Stack, router} from 'expo-router';
import {
  renderRouter,
  screen,
  act,
  fireEvent,
} from 'expo-router/testing-library';

type FavRow = {
  id: string;
  verseId: string;
  book: string;
  chapter: number;
  verse: number;
  text: string;
  category: string;
  rating: number;
  tags: string[];
  note?: string;
  createdAt: number;
  updatedAt: number;
};

// eslint-disable-next-line no-var
var mockFavRows: FavRow[] = [];

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getChapter: jest.fn(async (_b: number, ch: number, ver: string) =>
      Array.from({length: 20}, (_x, k) => k + 1).map(v => ({
        book: 'Juan',
        chapter: ch,
        verse: v,
        text: `texto ${ch}:${v} ${ver}`,
      })),
    ),
    updateReadingProgress: jest.fn(async () => undefined),
    getReadingProgress: jest.fn(async () => null),
    getFavorites: jest.fn(async () => [...mockFavRows]),
    addFavorite: jest.fn(async () => undefined),
    removeFavorite: jest.fn(async () => undefined),
    updateFavorite: jest.fn(async () => undefined),
    getFavoriteById: jest.fn(async () => null),
    getNotes: jest.fn(async () => []),
    getNoteForVerse: jest.fn(async () => null),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: jest.fn(),
    intend: jest.fn(async () => undefined),
  };
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (p: string) => 'eternalbible://' + p,
  resolveScheme: () => 'eternalbible',
  addEventListener: () => ({remove() {}}),
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {...actual, useSafeAreaInsets: () => insets};
});
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn()}));
jest.mock('@lib/haptics', () => ({
  haptics: {
    tap: jest.fn(),
    press: jest.fn(),
    success: jest.fn(),
    selection: jest.fn(),
    warning: jest.fn(),
  },
}));
jest.mock('@hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {
    ...actual,
    colors: actual.lightColors,
    isDark: false,
    mode: 'light',
    setThemeMode: jest.fn(),
  };
  return {...actual, useTheme: () => value};
});
// The selected version, in a store the probe changes (one object per
// version, as the real provider hands back).
// eslint-disable-next-line no-var
var mockVersionListeners = new Set<() => void>();
// eslint-disable-next-line no-var
var mockVersionValue: unknown = null;
function mockMakeVersion(id: string) {
  return {
    selectedVersion: {id, language: 'es', name: id, abbreviation: id},
    availableVersions: [],
    setVersion: (v: {id: string} | string) =>
      mockSetVersion(typeof v === 'string' ? v : v.id),
  };
}
function mockSetVersion(id: string) {
  mockVersionValue = mockMakeVersion(id);
  mockVersionListeners.forEach(l => l());
}
jest.mock('@hooks/useBibleVersion', () => {
  const React = require('react');
  return {
    useBibleVersion: () =>
      React.useSyncExternalStore(
        (l: () => void) => {
          mockVersionListeners.add(l);
          return () => mockVersionListeners.delete(l);
        },
        () => mockVersionValue,
      ),
  };
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@context/ToastContext', () => {
  const value = {
    info: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    show: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('@context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {markChapterRead: jest.fn(), getPlanDuration: jest.fn()};
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: false};
  return {usePremium: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@context/ReaderPreferencesContext', () => {
  const actual = jest.requireActual('../src/context/ReaderPreferencesContext');
  const value = {
    preferences: actual.DEFAULT_READER_PREFERENCES,
    hydrated: true,
  };
  return {...actual, useReaderPreferences: () => value};
});
jest.mock('@/features/audio', () => {
  const actual = jest.requireActual('../src/features/audio');
  const value = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    state: {isPlaying: false, currentVerseIndex: 0, contentVersionId: null},
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => value,
    KaraokeText: () => null,
    getLastPosition: jest.fn(async () => null),
  };
});
jest.mock('@components/reading/ImmersiveReader', () => ({
  ImmersiveReader: () => null,
}));
jest.mock('@components/reading/NoteImageModal', () => ({
  NoteImageModal: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));

import type {AchievementService} from '../src/lib/achievements/AchievementService';
import {setAchievementServiceInstance} from '../src/lib/achievements/instance';
import {translations} from '../src/i18n/translations';
import {FavoritesProvider} from '../src/context/FavoritesContext';
import {logger} from '../src/lib/utils/logger';

jest.spyOn(logger, 'info').mockImplementation(() => {});
jest.spyOn(logger, 'warn').mockImplementation(() => {});
jest.spyOn(logger, 'error').mockImplementation(() => {});

const ChapterReader = require('../app/(tabs)/verse/[book]/[chapter]').default;
const t = translations.es;
let mounts = 0;
function Counted() {
  React.useEffect(() => {
    mounts++;
  }, []);
  return <ChapterReader />;
}

function routes() {
  return {
    _layout: () => (
      <FavoritesProvider>
        <Stack screenOptions={{headerShown: false}}>
          <Stack.Screen name="(tabs)" />
        </Stack>
      </FavoritesProvider>
    ),
    '(tabs)/_layout': () => (
      <Tabs backBehavior="history" screenOptions={{headerShown: false}}>
        <Tabs.Screen name="index" />
        <Tabs.Screen name="verse/[book]/[chapter]" options={{href: null}} />
      </Tabs>
    ),
    '(tabs)/index': () => null,
    '(tabs)/verse/[book]/[chapter]': Counted,
  };
}

async function settle(turns = 40) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** "ch:v" -> opacity on the row's own TouchableOpacity style. */
function opacities() {
  const found: Record<string, number> = {};
  screen.UNSAFE_getAllByType(TouchableOpacity).forEach(n => {
    if (n.props.accessibilityHint !== t.verse.verseA11yHint) return;
    const m = String(n.props.accessibilityLabel).match(/texto (\d+):(\d+)/);
    if (!m) return;
    const s = StyleSheet.flatten(n.props.style) as {opacity?: number};
    found[`${m[1]}:${m[2]}`] = s.opacity ?? 1;
  });
  return found;
}

async function press(label: string) {
  await act(async () => {
    fireEvent.press(screen.getAllByLabelText(label)[0]);
  });
  await settle(60);
}

function focusOn() {
  const b = screen
    .getAllByLabelText(t.verse.focusMode)
    .find(n => n.props.accessibilityState);
  return !!b?.props.accessibilityState?.selected;
}

async function turnFocusOn() {
  if (!focusOn()) await press(t.verse.focusMode);
  expect(focusOn()).toBe(true);
}

beforeEach(async () => {
  const AS = require('@react-native-async-storage/async-storage');
  await (AS.default ?? AS).clear();
  mounts = 0;
  mockFavRows = [];
  mockSetVersion('RVR1960');
  setAchievementServiceInstance({
    initialize: jest.fn().mockResolvedValue(undefined),
    getRawUserStats: jest.fn().mockResolvedValue({}),
    getAllAchievements: jest.fn().mockResolvedValue([]),
    getReadingLog: jest.fn().mockResolvedValue([]),
    getCompletedBooks: jest.fn().mockResolvedValue([]),
    getBookReadingLog: jest.fn().mockResolvedValue([]),
    getChaptersReadLog: jest.fn().mockResolvedValue([]),
  } as unknown as AchievementService);
});
afterAll(() => setAchievementServiceInstance(null));

/** Every `scrollTo` the reader's ScrollView got, as the verse it lands on. */
let scrolls: number[] = [];
let spied: unknown = null;
function readerScroll() {
  return screen
    .UNSAFE_getAllByType(ScrollView)
    .find(n => typeof n.props.onScrollBeginDrag === 'function')!;
}
function spyScroll() {
  const inst = readerScroll().instance as {
    scrollTo?: (o: {y: number}) => void;
  } | null;
  if (!inst || inst === spied || typeof inst.scrollTo !== 'function') return;
  spied = inst;
  const orig = inst.scrollTo.bind(inst);
  inst.scrollTo = (o: {y: number}) => {
    scrolls.push(Math.round((o.y + 120) / 100));
    return orig(o);
  };
}

/** Fires each verse row's onLayout (y = 100 × verse). */
async function layoutRows() {
  await act(async () => {
    screen.UNSAFE_getAllByType(TouchableOpacity).forEach(n => {
      if (n.props.accessibilityHint !== t.verse.verseA11yHint) return;
      const m = String(n.props.accessibilityLabel).match(/texto \d+:(\d+)/);
      if (!m) return;
      n.props.onLayout?.({
        nativeEvent: {
          layout: {x: 0, y: Number(m[1]) * 100, width: 300, height: 90},
        },
      });
    });
  });
}

/** Lets the arrival scroll's retries (every 120 ms, 10 times) run (on
 *  jest's fake clock, which `renderRouter` turns on). */
async function waitRetries() {
  await layoutRows();
  for (let i = 0; i < 4; i++) {
    // `renderRouter` turns jest's fake timers on: advance them.
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    await layoutRows();
  }
  await settle(20);
}

/** The verses tinted as «arrived» (the row's `verseHighlighted` style). */
function tinted(): string[] {
  const found: string[] = [];
  screen.UNSAFE_getAllByType(TouchableOpacity).forEach(n => {
    if (n.props.accessibilityHint !== t.verse.verseA11yHint) return;
    const m = String(n.props.accessibilityLabel).match(/texto (\d+):(\d+)/);
    if (!m) return;
    const st = StyleSheet.flatten(n.props.style) as {borderLeftWidth?: number};
    if (st.borderLeftWidth === 3) found.push(`${m[1]}:${m[2]}`);
  });
  return found;
}

/** In Focus: the verses at full opacity («lit»), or «todos» if all are. */
function lit(): string[] | 'todos' {
  const o = opacities();
  const keys = Object.keys(o);
  const on = keys.filter(k => o[k] === 1);
  return on.length === keys.length ? 'todos' : on;
}

const getChapter = () =>
  (require('../src/lib/database').default.getChapter as jest.Mock).mock.calls
    .length;

async function snapshot(r: ReturnType<typeof renderRouter>) {
  return {
    ruta:
      r.getPathname() +
      (r.getSearchParams().verse ? `?verse=${r.getSearchParams().verse}` : ''),
    montajes: mounts,
    cargas: getChapter(),
    saltos: [...scrolls],
    tenido: tinted(),
    focoEncendido: focusOn() ? lit() : 'foco apagado',
    // The version the rows are in (the mock's text ends with it).
    version:
      String(
        screen
          .UNSAFE_getAllByType(TouchableOpacity)
          .find(n => n.props.accessibilityHint === t.verse.verseA11yHint)?.props
          .accessibilityLabel ?? '',
      ).match(/texto \d+:\d+ (\S+)/)?.[1] ?? null,
  };
}

async function open(url: string) {
  scrolls = [];
  spied = null;
  (require('../src/lib/database').default.getChapter as jest.Mock).mockClear();
  const r = renderRouter(routes(), {initialUrl: url});
  await settle(60);
  spyScroll();
  await waitRetries();
  return r;
}

async function go(href: string, how: 'push' | 'navigate' = 'push') {
  await act(async () => {
    router[how](href as never);
  });
  await settle(60);
  spyScroll();
  await waitRetries();
}

async function drag() {
  await act(async () => {
    readerScroll().props.onScrollBeginDrag();
  });
  await settle(5);
}

async function changeVersion(id: string) {
  await act(async () => {
    mockSetVersion(id);
  });
  await settle(60);
  spyScroll();
  await waitRetries();
}

describe('R9-929 — cambio de versión con ?verse en la ruta', () => {
  it('2a: llegada, Foco, arrastre, cambio de versión: ni salto ni Foco en v2', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expect((await snapshot(r)).focoEncendido).toEqual(['3:2']);
    await drag();
    const dragged = await snapshot(r);
    expect(dragged.focoEncendido).not.toEqual(['3:2']);
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.version).toBe('NVI');
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(dragged.focoEncendido);
  }, 60000);

  it('2b: sin arrastre, el cambio de versión vuelve a v2 (como hoy)', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.version).toBe('NVI');
    expect(s.saltos).toEqual([2]);
    expect(s.focoEncendido).toEqual(['3:2']);
  }, 60000);

  it('2c: arrastre con el Foco apagado, cambio de versión, Foco encendido: v2 no se enciende', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await drag();
    scrolls = [];
    await changeVersion('NVI');
    expect((await snapshot(r)).saltos).toEqual([]);
    await turnFocusOn();
    expect((await snapshot(r)).focoEncendido).not.toEqual(['3:2']);
  }, 60000);

  it('control sin ?verse: arrastre y cambio de versión, ni salto ni cambio de Foco', async () => {
    const r = await open('/verse/Juan/3');
    await turnFocusOn();
    await drag();
    const dragged = await snapshot(r);
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(dragged.focoEncendido);
  }, 60000);

  it('arrastre y dos cambios de versión: la llegada sigue sin volver', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await drag();
    scrolls = [];
    await changeVersion('NVI');
    await changeVersion('LBLA');
    const s = await snapshot(r);
    expect(s.version).toBe('LBLA');
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).not.toEqual(['3:2']);
  }, 60000);

  it('tras el arrastre, un ?verse nuevo vuelve a aplicar la llegada (R9-928)', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await drag();
    scrolls = [];
    await go('/verse/Juan/3?verse=16');
    let s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
    // Sin arrastre después, un cambio de versión vuelve a v16.
    scrolls = [];
    await changeVersion('NVI');
    s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('tras arrastre y cambio de versión, un ?verse nuevo vuelve a aplicar la llegada', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await drag();
    await changeVersion('NVI');
    scrolls = [];
    await go('/verse/Juan/3?verse=16');
    const s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('tras el arrastre, otro capítulo con ?verse vuelve a aplicar la llegada', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await drag();
    scrolls = [];
    await go('/verse/Juan/4?verse=16');
    const s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['4:16']);
  }, 60000);
});
