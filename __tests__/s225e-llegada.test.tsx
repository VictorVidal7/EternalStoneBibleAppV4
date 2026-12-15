/**
 * S225e — cuatro fallas chicas de la «llegada» en el lector.
 *
 * 1. R9-929: el audio que avanza suelta el versículo de llegada en Foco, pero
 *    no marcaba `arrivalDismissedRef`: un cambio de versión volvía a saltar a
 *    él y a encenderlo, como si el lector no lo hubiera dejado.
 * 2. El mismo `?verse` empujado otra vez, tras un arrastre lejos de él, no
 *    volvía (la ruta y sus valores no cambian; solo el objeto de parámetros).
 * 3. Cambiar solo `?strongs` con el mismo `?verse` no cambiaba el chip.
 * 4. R9-931: al quitar `?verse` del capítulo abierto se quedaba el chip.
 *
 * Arnés: el de S222 (R9-932): el lector real con `renderRouter`, capítulos de
 * 20 versículos, `onLayout` a mano (y = 100 × versículo), un espía sobre
 * `scrollTo` y `getOriginalWords` simulado (Juan 3:2 trae G3778; 3:16 trae
 * G25 y G2889). El audio es un store que la prueba mueve (`audioAdvance`).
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
  '3:16': [
    mockWord('ἠγάπησεν', 'amó', 'G25'),
    mockWord('κόσμον', 'mundo', 'G2889'),
  ],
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
// The audio engine's state, in a store the probe moves (one object per
// change, as the real provider hands back).
// eslint-disable-next-line no-var
var mockAudioListeners = new Set<() => void>();
// eslint-disable-next-line no-var
var mockAudioState = {
  isPlaying: false,
  currentVerseIndex: 0,
  contentVersionId: null,
};
function mockSetAudioIndex(i: number) {
  mockAudioState = {...mockAudioState, currentVerseIndex: i};
  mockAudioListeners.forEach(l => l());
}
jest.mock('@/features/audio', () => {
  const React = require('react');
  const actual = jest.requireActual('../src/features/audio');
  const base = {
    loadChapter: jest.fn(),
    play: jest.fn(),
    pause: jest.fn(),
    goToVerse: jest.fn(),
    isVisible: false,
    verses: [],
    readerFollowsAudio: false,
    setBottomOffset: jest.fn(),
  };
  return {
    ...actual,
    useAudioPlayer: () => {
      const state = React.useSyncExternalStore(
        (l: () => void) => {
          mockAudioListeners.add(l);
          return () => mockAudioListeners.delete(l);
        },
        () => mockAudioState,
      );
      return React.useMemo(() => ({...base, state}), [state]);
    },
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

function focusOn() {
  const b = screen
    .getAllByLabelText(t.verse.focusMode)
    .find(n => n.props.accessibilityState);
  return !!b?.props.accessibilityState?.selected;
}

beforeEach(async () => {
  const AS = require('@react-native-async-storage/async-storage');
  await (AS.default ?? AS).clear();
  mounts = 0;
  mockFavRows = [];
  mockSetVersion('RVR1960');
  mockSetAudioIndex(0);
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

/** Holds the next original-words lookup until the test lets it go. */
function deferOriginals() {
  let release: () => void = () => {};
  const db = require('../src/lib/database').default;
  const real = db.getOriginalWords.getMockImplementation();
  db.getOriginalWords.mockImplementationOnce(
    async (b: number, c: number, v: number) => {
      await new Promise<void>(res => {
        release = res;
      });
      return real(b, c, v);
    },
  );
  return {release: () => release()};
}

// A held lookup that a test never reached must not leak into the next one.
beforeEach(() => {
  const db = require('../src/lib/database').default;
  db.getOriginalWords.mockReset();
  db.getOriginalWords.mockImplementation(
    async (_b: number, ch: number, v: number) =>
      mockOriginals[`${ch}:${v}`] ?? [],
  );
});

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

async function press(label: string) {
  await act(async () => {
    fireEvent.press(screen.getAllByLabelText(label)[0]);
  });
  await settle(60);
}

async function turnFocusOn() {
  if (!focusOn()) await press(t.verse.focusMode);
  expect(focusOn()).toBe(true);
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

/** The audio engine moves to its next verse (not this chapter's audio). */
async function audioAdvance() {
  await act(async () => {
    mockSetAudioIndex(mockAudioState.currentVerseIndex + 1);
  });
  await settle(10);
}

describe('S225e·1 (R9-929) — el audio que suelta la llegada la da por descartada', () => {
  it('llegada a 3:2, Foco, avanza el audio, cambio de versión: ni salto ni Foco en 3:2', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expect((await snapshot(r)).focoEncendido).toEqual(['3:2']);
    await audioAdvance();
    const released = await snapshot(r);
    expect(released.focoEncendido).not.toEqual(['3:2']);
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.version).toBe('NVI');
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(released.focoEncendido);
  }, 60000);

  it('control: el audio avanza sin llegada en pie (Foco ya suelto por arrastre): igual que el arrastre solo', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await drag();
    await audioAdvance();
    const before = await snapshot(r);
    scrolls = [];
    await changeVersion('NVI');
    const s = await snapshot(r);
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(before.focoEncendido);
  }, 60000);

  it('control: tras el audio, un ?verse nuevo vuelve a aplicar la llegada, y el cambio de versión la repite', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    await audioAdvance();
    scrolls = [];
    await go('/verse/Juan/3?verse=16');
    let s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
    scrolls = [];
    await changeVersion('NVI');
    s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('control: el audio avanza y enseguida otro capítulo con ?verse: la llegada nueva se aplica', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    scrolls = [];
    await act(async () => {
      router.push('/verse/Juan/4?verse=16' as never);
      mockSetAudioIndex(mockAudioState.currentVerseIndex + 1);
    });
    await settle(60);
    spyScroll();
    await waitRetries();
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/4?verse=16');
    expect(s.saltos).toEqual([16]);
  }, 60000);
});

describe('S225e·2 — el mismo ?verse empujado otra vez', () => {
  it('tras un arrastre, push del mismo Juan/3?verse=16: vuelve a 3:16, sin recargar', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    await turnFocusOn();
    await drag();
    const dragged = await snapshot(r);
    expect(dragged.focoEncendido).not.toEqual(['3:16']);
    scrolls = [];
    await go('/verse/Juan/3?verse=16');
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=16');
    expect(s.montajes).toBe(1);
    expect(s.cargas).toBe(dragged.cargas);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('tras un arrastre, el mismo enlace abierto desde otra pestaña (navigate): vuelve a 3:16', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    await turnFocusOn();
    await drag();
    await act(async () => {
      router.navigate('/' as never);
    });
    await settle(60);
    scrolls = [];
    await go('/verse/Juan/3?verse=16', 'navigate');
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=16');
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
  }, 60000);

  it('control: tras un arrastre, ir a otra pestaña y volver con «atrás» no salta', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    await turnFocusOn();
    await drag();
    const dragged = await snapshot(r);
    scrolls = [];
    await act(async () => {
      router.push('/' as never);
    });
    await settle(60);
    await act(async () => {
      router.back();
    });
    await settle(60);
    await waitRetries();
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3?verse=16');
    expect(s.cargas).toBe(dragged.cargas);
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(dragged.focoEncendido);
  }, 60000);

  it('tras volver por el mismo enlace, el arrastre y el cambio de versión siguen como R9-929', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    await turnFocusOn();
    await drag();
    await go('/verse/Juan/3?verse=16');
    // Sin arrastre después: el cambio de versión vuelve a 3:16.
    scrolls = [];
    await changeVersion('NVI');
    let s = await snapshot(r);
    expect(s.saltos).toEqual([16]);
    expect(s.focoEncendido).toEqual(['3:16']);
    // Otro arrastre y otro cambio: ya no vuelve.
    await drag();
    const dragged = await snapshot(r);
    scrolls = [];
    await changeVersion('LBLA');
    s = await snapshot(r);
    expect(s.saltos).toEqual([]);
    expect(s.focoEncendido).toEqual(dragged.focoEncendido);
  }, 60000);

  it('con ?strongs: tras un arrastre, el mismo enlace otra vez vuelve y deja el chip', async () => {
    const r = await open('/verse/Juan/3?verse=16&strongs=G25');
    expect(await chip()).toBe('ἠγάπησεν · amó');
    await drag();
    scrolls = [];
    await go('/verse/Juan/3?verse=16&strongs=G25');
    expect((await snapshot(r)).saltos).toEqual([16]);
    expect(await chip()).toBe('ἠγάπησεν · amó');
  }, 60000);
});

describe('S225e·3 — solo ?strongs cambia con el mismo ?verse', () => {
  it('Juan/3?verse=16&strongs=G25 → &strongs=G2889: el chip pasa a «mundo», sin salto ni recarga', async () => {
    const r = await open('/verse/Juan/3?verse=16&strongs=G25');
    const before = await snapshot(r);
    expect(await chip()).toBe('ἠγάπησεν · amó');
    scrolls = [];
    await go('/verse/Juan/3?verse=16&strongs=G2889');
    const s = await snapshot(r);
    expect(s.cargas).toBe(before.cargas);
    expect(s.montajes).toBe(1);
    expect(s.saltos).toEqual([]);
    expect(s.tenido).toEqual(['3:16']);
    expect(await chip()).toBe('κόσμον · mundo');
  }, 60000);

  it('?strongs quitado con el mismo ?verse: el chip se va', async () => {
    const r = await open('/verse/Juan/3?verse=16&strongs=G25');
    expect(await chip()).toBe('ἠγάπησεν · amó');
    scrolls = [];
    await go('/verse/Juan/3?verse=16');
    expect((await snapshot(r)).saltos).toEqual([]);
    expect(await chip()).toBeNull();
  }, 60000);

  it('?strongs puesto con el mismo ?verse (Juan/3?verse=16 → &strongs=G25): sale el chip', async () => {
    const r = await open('/verse/Juan/3?verse=16');
    expect(await chip()).toBeNull();
    scrolls = [];
    await go('/verse/Juan/3?verse=16&strongs=G25');
    expect((await snapshot(r)).saltos).toEqual([]);
    expect(await chip()).toBe('ἠγάπησεν · amó');
  }, 60000);

  it('la búsqueda del chip vuelve tarde, tras otro ?strongs: pinta solo el último', async () => {
    await open('/verse/Juan/3?verse=16');
    const slow = deferOriginals();
    await go('/verse/Juan/3?verse=16&strongs=G2889');
    await go('/verse/Juan/3?verse=16&strongs=G25');
    slow.release();
    await settle(20);
    expect(await chip()).toBe('ἠγάπησεν · amó');
  }, 60000);
});

describe('S225e·4 (R9-931) — quitar ?verse del capítulo abierto quita el chip', () => {
  it('Juan/3?verse=16&strongs=G25 → Juan/3: sin chip, sin salto ni recarga', async () => {
    const r = await open('/verse/Juan/3?verse=16&strongs=G25');
    const before = await snapshot(r);
    expect(await chip()).toBe('ἠγάπησεν · amó');
    scrolls = [];
    await go('/verse/Juan/3');
    const s = await snapshot(r);
    expect(s.ruta).toBe('/verse/Juan/3');
    expect(s.cargas).toBe(before.cargas);
    expect(s.saltos).toEqual([]);
    expect(s.tenido).toEqual([]);
    expect(await chip()).toBeNull();
  }, 60000);

  it('la búsqueda del chip vuelve tarde, tras quitar ?verse: no lo pinta', async () => {
    const slow = deferOriginals();
    await open('/verse/Juan/3?verse=16&strongs=G25');
    await go('/verse/Juan/3');
    slow.release();
    await settle(20);
    expect(await chip()).toBeNull();
  }, 60000);
});
