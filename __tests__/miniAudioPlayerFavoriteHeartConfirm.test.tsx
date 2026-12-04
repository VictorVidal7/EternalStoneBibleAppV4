/**
 * R9-661 (the player half) — the heart of the floating player's expanded
 * panel removed the favorite of the verse being heard with its note (the
 * label the user typed on a bookmark, shown by no screen) and its
 * collections (its tags) in one tap, not even with a toast. Now, with a note
 * or collections, it asks with the same dialog as the reader's heart
 * (R9-658) and names them; without, one tap, as before.
 *
 * The dialog is captured at the tap: the narration keeps advancing under it,
 * and «Eliminar» removes the favorite the dialog named, not the verse being
 * heard by then.
 *
 * Lo REAL: `MiniAudioPlayer` on the real `AudioPlayerProvider`, the real
 * `FavoritesProvider` (over an in-memory `favorites` table) and the real
 * `ConfirmDialog`. Lo sustituido: the same boundary mocks as
 * `miniAudioPlayerCloseRealProvider.test.tsx` (Reanimated, the heavy
 * children, theme, language, toast, premium, router, blur), the bible SQLite
 * layer and the sync engine (a spy).
 */
import {render, fireEvent, act} from '@testing-library/react-native';
import {Modal} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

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
// eslint-disable-next-line no-var
var mockQueueDelete: jest.Mock;

jest.mock('../src/lib/database', () => {
  const db = {
    initialize: jest.fn(async () => undefined),
    getFavorites: jest.fn(async () => [...mockFavRows]),
    removeFavorite: jest.fn(async (id: string) => {
      mockFavRows = mockFavRows.filter(f => f.id !== id);
    }),
    getFavoriteById: jest.fn(
      async (id: string) => mockFavRows.find(f => f.id === id) ?? null,
    ),
  };
  return {__esModule: true, default: db, bibleDB: db};
});
jest.mock('../src/lib/sync', () => {
  mockQueueDelete = jest.fn();
  const engine = {
    queueWrite: jest.fn(),
    queueDelete: (...a: unknown[]) => mockQueueDelete(...a),
    intend: jest.fn(async () => undefined),
  };
  return {
    ...jest.requireActual('../src/lib/sync'),
    getSyncEngine: () => engine,
  };
});

jest.mock('react-native-reanimated', () => {
  const R = require('react');
  const base = require('react-native-reanimated/mock');
  const interpolate = (x: number, input: number[], output: number[]) => {
    const t = Math.max(0, Math.min(1, (x - input[0]) / (input[1] - input[0])));
    return output[0] + (output[1] - output[0]) * t;
  };
  return {
    ...base,
    __esModule: true,
    default: base.default ?? base,
    useSharedValue: (init: unknown) => R.useRef({value: init}).current,
    interpolate,
  };
});
jest.mock('@hooks/useBibleVersion', () => {
  const version = {id: 'RVR1960', language: 'es'};
  return {
    useBibleVersion: () => ({selectedVersion: version}),
    useBibleVersionOptional: () => ({selectedVersion: version}),
  };
});
jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('../src/hooks/useTheme', () => {
  const actual = jest.requireActual('../src/hooks/useTheme');
  const value = {...actual, isDark: false, colors: actual.lightColors};
  return {...actual, useTheme: () => value};
});
jest.mock('../src/hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('../src/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));
jest.mock('../src/context/ToastContext', () => {
  const value = {
    show: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
  };
  return {useToast: () => value};
});
jest.mock('../src/context/PremiumContext', () => {
  const value = {isPremium: true, isLoading: false};
  return {usePremium: () => value, usePremiumOptional: () => value};
});
jest.mock('expo-router', () => ({usePathname: () => '/bible'}));
jest.mock('expo-blur', () => {
  const R = require('react');
  const {View} = require('react-native');
  return {
    BlurView: (props: {children?: unknown}) =>
      R.createElement(View, null, props.children),
  };
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('@components/ui/AppText', () => {
  const R = require('react');
  const {Text} = require('react-native');
  return {AppText: (props: object) => R.createElement(Text, props)};
});
jest.mock('@lib/haptics', () => ({
  haptics: new Proxy({}, {get: () => () => {}}),
}));
jest.mock('../src/features/audio/lib/narrationVoice', () => ({
  ...jest.requireActual('../src/features/audio/lib/narrationVoice'),
  shouldPromptForSpainVoice: () => false,
}));
jest.mock('../src/features/audio/components/AudioControls', () => ({
  AudioControls: () => null,
}));
jest.mock('../src/features/audio/components/AudioProgressBar', () => ({
  MiniVerseProgress: () => null,
}));
jest.mock('../src/features/audio/components/VerseScrubber', () => ({
  VerseScrubber: () => null,
}));
jest.mock('../src/features/audio/components/AudioWaveform', () => ({
  AudioWaveform: () => null,
}));
jest.mock('../src/features/audio/components/AudioSpeedSelector', () => ({
  AudioSpeedSelector: () => null,
}));
jest.mock('../src/features/audio/components/SleepTimerModal', () => ({
  SleepTimerModal: () => null,
}));
jest.mock('../src/features/audio/components/AudioQueueSheet', () => ({
  AudioQueueSheet: () => null,
}));
jest.mock('../src/features/audio/components/VoiceSelector', () => ({
  VoiceSelector: () => null,
}));
jest.mock('@components/FeatureGuideModal', () => ({
  FeatureGuideModal: () => null,
}));

import {MiniAudioPlayer} from '../src/features/audio/components/MiniAudioPlayer';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import type {AudioVerse} from '../src/features/audio/types/audio';
import {FavoritesProvider} from '../src/context/FavoritesContext';
import {translations} from '../src/i18n/translations';

const t = translations.es;

const chapter3: AudioVerse[] = [1, 2].map(verse => ({
  book: 'Juan',
  chapter: 3,
  verse,
  text: `Juan 3:${verse}`,
}));

function fav(id: string, verse: number, extra: Partial<FavRow> = {}): FavRow {
  return {
    id,
    verseId: `John_3_${verse}`,
    book: 'John',
    chapter: 3,
    verse,
    text: `Juan 3:${verse}`,
    category: 'other',
    rating: 5,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

type Player = ReturnType<typeof useAudioPlayer>;
const player: {current: Player | null} = {current: null};
function Probe() {
  player.current = useAudioPlayer();
  return null;
}

async function settle(turns = 20) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** Past the handlers' 300 ms double-tap lock. */
const pastTheTapLock = () =>
  act(() => {
    jest.advanceTimersByTime(350);
  });

async function mountExpanded() {
  const screen = render(
    <FavoritesProvider>
      <AudioPlayerProvider>
        <Probe />
        <MiniAudioPlayer />
      </AudioPlayerProvider>
    </FavoritesProvider>,
  );
  await settle();
  await act(async () => {
    player.current!.loadChapter(chapter3);
  });
  await settle();
  const expand = screen.getAllByLabelText(t.audio.a11y.expand);
  fireEvent.press(expand[expand.length - 1]);
  expect(player.current!.state.isExpanded).toBe(true);
  pastTheTapLock();
  return screen;
}

const has = (id: string) => mockFavRows.some(f => f.id === id);

beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  mockFavRows = [];
  mockQueueDelete.mockClear();
  player.current = null;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('R9-661 — the floating player heart does not take a note or collections without asking', () => {
  it('with a note and a collection: it asks, names both, and only «Eliminar» removes', async () => {
    mockFavRows = [
      fav('fav_1', 1, {note: 'mi etiqueta del marcador', tags: ['Promesas']}),
    ];
    const screen = await mountExpanded();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(has('fav_1')).toBe(true);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    const message = screen.getByText(new RegExp(t.favorites.deleteMessage));
    expect(message.props.children).toContain('mi etiqueta del marcador');
    expect(message.props.children).toContain('Promesas');

    fireEvent.press(screen.getByText(t.delete));
    await settle();
    expect(has('fav_1')).toBe(false);
    expect(mockQueueDelete).toHaveBeenCalledTimes(1);
    expect(mockQueueDelete).toHaveBeenCalledWith(
      'favorites',
      'fav_1',
      expect.objectContaining({note: 'mi etiqueta del marcador'}),
    );
    expect(screen.getByLabelText(t.verse.addFavorite)).toBeTruthy();
    screen.unmount();
  });

  it('«Cancelar» keeps it, and so does the back button (the Modal)', async () => {
    mockFavRows = [fav('fav_1', 1, {tags: ['Promesas']})];
    const screen = await mountExpanded();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await settle();
    fireEvent.press(screen.getByText(t.cancel));
    await settle();
    expect(has('fav_1')).toBe(true);
    expect(screen.queryByText(t.delete)).toBeNull();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await settle();
    const open = screen
      .UNSAFE_getAllByType(Modal)
      .filter(m => m.props.visible && m.props.onRequestClose);
    expect(open).toHaveLength(1);
    await act(async () => {
      open[0].props.onRequestClose();
    });
    await settle();
    expect(has('fav_1')).toBe(true);
    expect(mockQueueDelete).not.toHaveBeenCalled();
    expect(screen.queryByText(t.delete)).toBeNull();
    screen.unmount();
  });

  it('the narration moves on under the dialog: «Eliminar» removes the one it named', async () => {
    mockFavRows = [
      fav('fav_1', 1, {note: 'mi etiqueta del marcador'}),
      fav('fav_2', 2),
    ];
    const screen = await mountExpanded();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await settle();
    await act(async () => {
      player.current!.goToVerse(1);
    });
    await settle();
    expect(player.current!.currentVerse?.verse).toBe(2);

    fireEvent.press(screen.getByText(t.delete));
    await settle();
    expect(has('fav_1')).toBe(false);
    expect(has('fav_2')).toBe(true);
    screen.unmount();
  });

  it('with neither (only its category): one tap, as before', async () => {
    mockFavRows = [fav('fav_1', 1, {category: 'promise'})];
    const screen = await mountExpanded();

    fireEvent.press(screen.getByLabelText(t.verse.removeFavorite));
    await settle();
    expect(has('fav_1')).toBe(false);
    expect(mockQueueDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(t.delete)).toBeNull();
    screen.unmount();
  });
});
