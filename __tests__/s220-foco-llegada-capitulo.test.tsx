/**
 * S220 — in Focus mode the verse the reader arrived at (`?verse=N`,
 * `arrivalFocusVerse`, #15) outranks the centered and the audio verse. It was
 * cleared only by a drag or an audio advance, never by a chapter change, and
 * the reader is a tab screen: `router.replace` to another chapter keeps the
 * same instance. So Juan 3 `?verse=2` → Siguiente lit verse 2 of Juan 4 (and
 * of Juan 3 again on the way back), Anterior lit verse 2 of Juan 2, and with
 * Focus off the verse stayed latent until Focus was turned on in Juan 4. Now
 * every `loadChapter` drops it before loading; the same load sets it again
 * when the route asks for `?verse=N`.
 *
 * Lo REAL: the whole reader screen, expo-router (`renderRouter`, the reader as
 * a `Tabs.Screen` like the app, so the instance is reused) and the
 * `FavoritesProvider`. Lo sustituido: the harness of
 * `s219-r9-919-libro-desconocido.test.tsx` without its expo-router mock (the
 * bible SQLite layer, the sync engine, the version hook, the reader's other
 * sheets, the contexts this doesn't read).
 */
import React from 'react';
import {ScrollView, StyleSheet, TouchableOpacity} from 'react-native';
import {Tabs, Stack} from 'expo-router';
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
      [1, 2, 3].map(v => ({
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
jest.mock('@hooks/useBibleVersion', () => {
  const v = {
    selectedVersion: {
      id: 'RVR1960',
      language: 'es',
      name: 'RVR1960',
      abbreviation: 'RVR1960',
    },
    availableVersions: [],
    setVersion: jest.fn(),
  };
  return {useBibleVersion: () => v};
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

const allLit = (ch: number) => ({
  [`${ch}:1`]: 1,
  [`${ch}:2`]: 1,
  [`${ch}:3`]: 1,
});
const verse2Lit = (ch: number) => ({
  [`${ch}:1`]: expect.any(Number),
  [`${ch}:2`]: 1,
  [`${ch}:3`]: expect.any(Number),
});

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

async function open(url: string) {
  const r = renderRouter(routes(), {initialUrl: url});
  await settle(60);
  return r;
}

function expectVerse2Dimmed(ch: number) {
  const o = opacities();
  expect(o).toEqual(verse2Lit(ch));
  expect(o[`${ch}:1`]).toBeLessThan(1);
  expect(o[`${ch}:3`]).toBeLessThan(1);
}

beforeEach(async () => {
  const AS = require('@react-native-async-storage/async-storage');
  await (AS.default ?? AS).clear();
  mounts = 0;
  mockFavRows = [];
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

describe('S220 — the Focus arrival verse does not outlive a chapter change', () => {
  it('arriving with ?verse=2 in Focus still lights verse 2 of that chapter', async () => {
    await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expectVerse2Dimmed(3);
  }, 30000);

  it('F1: Siguiente → Juan 4 all lit, and back to Juan 3 all lit', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expectVerse2Dimmed(3);
    await press(t.next);
    expect(r.getPathname()).toBe('/verse/Juan/4');
    // Same instance: the bug's precondition.
    expect(mounts).toBe(1);
    expect(opacities()).toEqual(allLit(4));
    await press(t.previous);
    expect(r.getPathname()).toBe('/verse/Juan/3');
    expect(mounts).toBe(1);
    expect(opacities()).toEqual(allLit(3));
  }, 30000);

  it('F2: Anterior → Juan 2 all lit', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expectVerse2Dimmed(3);
    await press(t.previous);
    expect(r.getPathname()).toBe('/verse/Juan/2');
    expect(opacities()).toEqual(allLit(2));
  }, 30000);

  it('F3: arrives without Focus, Siguiente, then Focus on in Juan 4 → all lit', async () => {
    const r = await open('/verse/Juan/3?verse=2');
    expect(opacities()).toEqual(allLit(3));
    await press(t.next);
    expect(r.getPathname()).toBe('/verse/Juan/4');
    expect(opacities()).toEqual(allLit(4));
    await turnFocusOn();
    expect(opacities()).toEqual(allLit(4));
  }, 30000);

  it('control: no ?verse in Focus, Siguiente → all lit in both chapters', async () => {
    await open('/verse/Juan/3');
    await turnFocusOn();
    expect(opacities()).toEqual(allLit(3));
    await press(t.next);
    expect(opacities()).toEqual(allLit(4));
  }, 30000);

  it('control: a drag before Siguiente clears it', async () => {
    await open('/verse/Juan/3?verse=2');
    await turnFocusOn();
    expectVerse2Dimmed(3);
    const sv = screen
      .UNSAFE_getAllByType(ScrollView)
      .find(n => typeof n.props.onScrollBeginDrag === 'function');
    await act(async () => {
      sv!.props.onScrollBeginDrag();
    });
    expect(opacities()).toEqual(allLit(3));
    await press(t.next);
    expect(opacities()).toEqual(allLit(4));
  }, 30000);
});
