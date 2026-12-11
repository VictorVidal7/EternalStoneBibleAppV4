/**
 * R9-930 — un `?verse` nuevo mientras carga el capítulo gana sobre el viejo.
 *
 * Desde Juan 1, `Juan/3?verse=2` empieza a cargar Juan 3; antes de que
 * termine llega `Juan/3?verse=16`. Antes, la carga usaba el `?verse` del
 * render que la empezó: saltaba a v2 y el Foco encendía 3:2, con el tinte
 * en 3:16. Ahora la carga lee la ruta de cuando termina: un solo salto,
 * a v16, y Foco en 3:16.
 *
 * Arnés: el de S221 (R9-928): el lector real con `renderRouter`, capítulos
 * de 20 versículos, `onLayout` a mano (y = 100 × versículo), un espía sobre
 * `scrollTo` y `deferChapter` para retener la carga de un capítulo.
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
function mockWord(word: string, gloss: string, strongs: string) {
  return {
    position: 1,
    lang: 'grc',
    word,
    translit: null,
    gloss_en: null,
    gloss_es: gloss,
    strongs,
    grammar: null,
  };
}
// eslint-disable-next-line no-var
var mockOriginals: Record<string, ReturnType<typeof mockWord>[]> = {
  '3:2': [mockWord('οὗτος', 'este', 'G3778')],
  '3:16': [mockWord('ἠγάπησεν', 'amó', 'G25')],
};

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
    // Juan 3:2 trae G3778 («este») y 3:16 trae G25 («amó»).
    getOriginalWords: jest.fn(
      async (_b: number, ch: number, v: number) =>
        mockOriginals[`${ch}:${v}`] ?? [],
    ),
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

async function drag() {
  await act(async () => {
    readerScroll().props.onScrollBeginDrag();
  });
  await settle(5);
}

/** A promise the test resolves by hand (a slow chapter load). */
function deferChapter(ch: number) {
  let release: () => void = () => {};
  const db = require('../src/lib/database').default;
  const real = db.getChapter.getMockImplementation();
  db.getChapter.mockImplementation(
    async (b: number, c: number, ver: string) => {
      if (c === ch) {
        await new Promise<void>(res => {
          release = res;
        });
      }
      return real(b, c, ver);
    },
  );
  return {
    release: () => release(),
    restore: () => db.getChapter.mockImplementation(real),
  };
}

async function changeVersion(id: string) {
  await act(async () => {
    mockSetVersion(id);
  });
  await settle(60);
  spyScroll();
  await waitRetries();
}

/** Juan 1 → each href in turn, pushed while Juan 3 still loads (held). */
async function pushWhileLoading(hrefs: string[]) {
  const slow = deferChapter(3);
  for (const href of hrefs) {
    await act(async () => {
      router.push(href as never);
    });
    await settle(20);
  }
  return slow;
}

/** Lets the held load of Juan 3 finish, and the arrival retries run. */
async function land(slow: ReturnType<typeof deferChapter>) {
  slow.release();
  await settle(40);
  spyScroll();
  await waitRetries();
  slow.restore();
}

/** The original-word chip: the verse its marker sits on and its text. */
async function chip() {
  const marks = screen.queryAllByLabelText(t.verse.originalWordMarkerHint);
  if (marks.length !== 1) return marks.length === 0 ? null : 'varios';
  await act(async () => {
    fireEvent.press(marks[0]);
  });
  await settle(10);
  const pop = screen.queryAllByLabelText(
    new RegExp(' — ' + t.verse.originalWordHint + '$'),
  );
  const text = pop.length
    ? String(pop[0].props.accessibilityLabel).split(' — ')[0]
    : null;
  await act(async () => {
    fireEvent.press(marks[0]);
  });
  await settle(10);
  return text;
}

describe('R9-930 — otro ?verse mientras carga el mismo capítulo', () => {
  it('Juan/3?verse=2 y, antes de que cargue, ?verse=16: salta a v16 y Foco en 3:16', async () => {
    const r = await open('/verse/Juan/1');
    await turnFocusOn();
    scrolls = [];
    const slow = await pushWhileLoading([
      '/verse/Juan/3?verse=2',
      '/verse/Juan/3?verse=16',
    ]);
    await land(slow);
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=16');
    expect(s.montajes).toBe(1);
    expect(s.cargas).toBe(2);
    expect(s.saltos).toEqual([16]);
    expect(s.tenido).toEqual(['3:16']);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('control sin retener la carga: los mismos pasos, salta a v16', async () => {
    const r = await open('/verse/Juan/1');
    await turnFocusOn();
    scrolls = [];
    for (const href of ['/verse/Juan/3?verse=2', '/verse/Juan/3?verse=16']) {
      await act(async () => {
        router.push(href as never);
      });
      await settle(20);
    }
    await settle(40);
    spyScroll();
    await waitRetries();
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=16');
    expect(s.cargas).toBe(2);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('un tercer ?verse antes de soltar la carga (2 → 16 → 9): gana el 9', async () => {
    const r = await open('/verse/Juan/1');
    await turnFocusOn();
    scrolls = [];
    const slow = await pushWhileLoading([
      '/verse/Juan/3?verse=2',
      '/verse/Juan/3?verse=16',
      '/verse/Juan/3?verse=9',
    ]);
    await land(slow);
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=9');
    expect(s.cargas).toBe(2);
    expect(s.saltos).toEqual([9]);
    expect(s.tenido).toEqual(['3:9']);
    expect(s.focoEncendido).toEqual(['3:9']);
  }, 60000);

  it('el ?verse se quita mientras carga (Juan/3?verse=2 → Juan/3): ni salto ni Foco en v2', async () => {
    const r = await open('/verse/Juan/1');
    await turnFocusOn();
    scrolls = [];
    const slow = await pushWhileLoading([
      '/verse/Juan/3?verse=2',
      '/verse/Juan/3',
    ]);
    await land(slow);
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3');
    expect(s.saltos).toEqual([]);
    expect(s.tenido).toEqual([]);
    expect(s.focoEncendido).not.toContain('3:2');
  }, 60000);

  it('?strongs también: Juan/3?verse=2&strongs=G3778 y luego ?verse=16&strongs=G25: chip de «amó»', async () => {
    const r = await open('/verse/Juan/1');
    scrolls = [];
    const slow = await pushWhileLoading([
      '/verse/Juan/3?verse=2&strongs=G3778',
      '/verse/Juan/3?verse=16&strongs=G25',
    ]);
    await land(slow);
    expect((await snapshot(r)).saltos).toEqual([16]);
    expect(await chip()).toBe('ἠγάπησεν · amó');
  }, 60000);

  it('R9-929 sigue: llegada, arrastre y cambio de versión, sin revivir la llegada', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    await turnFocusOn();
    await drag();
    const dragged = await snapshot(r);
    expect(dragged.focoEncendido).not.toEqual(['3:16']);
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.version).toBe('NVI');
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(dragged.focoEncendido);
  }, 60000);
});
