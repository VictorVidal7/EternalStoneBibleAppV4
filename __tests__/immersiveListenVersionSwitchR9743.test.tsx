/**
 * R9-743 vecino — «Escuchar» in the immersive after a hidden version switch
 * speaks the version on screen, on the first tap.
 *
 * Listen in KJV, close the player (✕), switch to WEB (hidden: the reader's
 * version re-sync does not run), open the immersive on the same chapter and
 * tap «Escuchar». `isSameAudioChapter` compared book, chapter and length, not
 * the version: KJV and WEB share all three, so the immersive took the engine's
 * KJV text as «this chapter» and did not reload. `play()` (since R9-743) shows
 * the player; that woke the reader's re-sync with `isPlaying` still false; it
 * reloaded WEB, cut the voice («kjv 1» had just started) and did not resume.
 * The first tap ended silent.
 *
 * Lo REAL: the reader screen and its re-sync effect, AudioPlayerProvider
 * (`loadChapter` tags the live version; `play`; `hidePlayer` = the ✕), and the
 * ImmersiveReader opened from the reader's own button. Lo sustituido:
 * expo-speech, the SQLite layer, premium (on), the reader's sheets and the
 * contexts this behaviour does not read. Scaffold: `readerAudioResyncLatch`.
 */
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';

type Version = {
  id: string;
  language: string;
  name: string;
  abbreviation: string;
};

const KJV: Version = {
  id: 'KJV',
  language: 'en',
  name: 'KJV',
  abbreviation: 'KJV',
};
const WEB: Version = {
  id: 'WEB',
  language: 'en',
  name: 'WEB',
  abbreviation: 'WEB',
};

// eslint-disable-next-line no-var
var mockState: {version: Version; params: {book: string; chapter: string}} = {
  version: KJV,
  params: {book: 'Juan', chapter: '3'},
};

// Two versions of the same language: same book name, same verse count.
const mockGetChapter = jest.fn(
  async (bookId: number, chapter: number, version: string) =>
    [1, 2, 3].map(v => ({
      id: v,
      bookNumber: bookId,
      book: 'John',
      chapter,
      verse: v,
      text: version.toLowerCase() + ' ' + v,
      version,
    })),
);

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const router = {push: jest.fn(), replace: jest.fn(), back: jest.fn()};
  return {
    useLocalSearchParams: () => mockState.params,
    useRouter: () => router,
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
    Stack: {Screen: () => null},
  };
});
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});
jest.mock('react-native-safe-area-context', () => {
  const insets = {top: 0, bottom: 0, left: 0, right: 0};
  return {useSafeAreaInsets: () => insets};
});
jest.mock('react-native-gesture-handler', () => {
  const chain: object = new Proxy({}, {get: () => () => chain});
  return {
    Gesture: {Pan: () => chain, Tap: () => chain},
    GestureDetector: ({children}: {children: unknown}) => children,
  };
});
jest.mock('@hooks/useTheme', () => {
  const value = {
    colors: new Proxy({}, {get: () => '#888888'}),
    isDark: false,
    mode: 'light',
    gradient: undefined,
  };
  return {useTheme: () => value};
});
// The reader, the immersive and the audio provider all read the SAME live
// version (the provider through the optional hook).
jest.mock('@hooks/useBibleVersion', () => {
  let cached: {
    selectedVersion: unknown;
    setVersion: jest.Mock;
    availableVersions: unknown[];
  } | null = null;
  const get = () => {
    if (!cached || cached.selectedVersion !== mockState.version) {
      cached = {
        selectedVersion: mockState.version,
        setVersion: jest.fn(),
        availableVersions: [],
      };
    }
    return cached;
  };
  return {useBibleVersion: get, useBibleVersionOptional: get};
});
jest.mock('@hooks/useLanguage', () => {
  const value = {
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  };
  return {useLanguage: () => value};
});
jest.mock('@hooks/useContextualHint', () => {
  const value = {visible: false, dismiss: jest.fn()};
  return {useContextualHint: () => value};
});
jest.mock('@hooks/useBackHandlerStep', () => ({useBackHandlerStep: () => {}}));
jest.mock('@context/ToastContext', () => {
  const value = {
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
  };
  return {useToast: () => value, ToastHost: () => null};
});
jest.mock('@context/ServicesContext', () => {
  const value = {
    achievementService: null,
    highlightService: null,
    notifyAchievements: jest.fn(),
  };
  return {useServices: () => value};
});
jest.mock('@context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  };
  return {useFavorites: () => value};
});
jest.mock('@context/ReadingPlanProgressContext', () => {
  const value = {
    markChapterRead: jest.fn(async () => []),
    getPlanDuration: jest.fn(),
  };
  return {useReadingPlanProgress: () => value};
});
jest.mock('@context/ReadingProgressContext', () => {
  const value = {progress: {}, updateChapterProgress: jest.fn()};
  return {useReadingProgress: () => value};
});
jest.mock('@context/PremiumContext', () => {
  const value = {isPremium: true};
  return {usePremium: () => value, usePremiumOptional: () => value};
});
jest.mock('@lib/database', () => ({
  __esModule: true,
  default: {
    initialize: jest.fn(async () => {}),
    getChapter: (b: number, c: number, v: string) => mockGetChapter(b, c, v),
    updateReadingProgress: jest.fn(async () => {}),
    getNoteForVerse: jest.fn(async () => null),
    getNotesForChapter: jest.fn(async () => []),
  },
}));
jest.mock('@lib/sync', () => ({getSyncEngine: () => null}));
jest.mock('@components/reading/CrossReferencesSheet', () => ({
  CrossReferencesSheet: () => null,
}));
jest.mock('@components/reading/OriginalLanguagesSheet', () => ({
  OriginalLanguagesSheet: () => null,
}));
jest.mock('@components/reading/ImageShareModal', () => ({
  ImageShareModal: () => null,
}));
jest.mock('@components/reading/NoteEditorModal', () => ({
  NoteEditorModal: () => null,
}));
jest.mock('@components/reading/ReaderPreferencesSheet', () => ({
  ...jest.requireActual('../src/components/reading/ReaderPreferencesSheet'),
  ReaderPreferencesSheet: () => null,
}));
jest.mock('@components/reading/AlsoInVersionsPanel', () => ({
  AlsoInVersionsPanel: () => null,
}));
jest.mock('@components/hints/ContextualHintBanner', () => ({
  ContextualHintBanner: () => null,
}));
jest.mock('@/features/collections/AddToCollectionSheet', () => ({
  AddToCollectionSheet: () => null,
}));

import {ReaderPreferencesProvider} from '../src/context/ReaderPreferencesContext';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {translations} from '../src/i18n/translations';
import VerseReadingScreen from '../app/(tabs)/verse/[book]/[chapter]';

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;

// eslint-disable-next-line no-var
var engine: ReturnType<typeof useAudioPlayer> | null = null;
function EngineProbe() {
  engine = useAudioPlayer();
  return null;
}

const tree = () => (
  <AudioPlayerProvider>
    <ReaderPreferencesProvider>
      <VerseReadingScreen />
    </ReaderPreferencesProvider>
    <EngineProbe />
  </AudioPlayerProvider>
);

async function settle(r: ReturnType<typeof render>) {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      r.rerender(tree());
      await new Promise(res => setTimeout(res, 0));
    });
  }
}

/** Let the delayed play() (100 ms) run, then deliver each utterance's onStart. */
async function letItSpeak() {
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
  for (const c of mockSpeak.mock.calls) {
    act(() => c[1]?.onStart?.());
  }
  await act(async () => {
    await new Promise(res => setTimeout(res, 150));
  });
}

beforeEach(() => {
  mockState = {version: KJV, params: {book: 'Juan', chapter: '3'}};
  mockGetChapter.mockClear();
  mockSpeak.mockClear();
});

describe('R9-743 vecino — immersive «Escuchar» after a hidden version switch', () => {
  it('speaks WEB on the first tap and keeps playing (no re-sync cuts it)', async () => {
    const r = render(tree());
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'KJV'),
    );
    await settle(r);

    // «Escuchar» in the reader, in KJV.
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    expect(engine!.isVisible).toBe(true);
    expect(engine!.state.contentVersionId).toBe('KJV');
    expect(mockSpeak.mock.calls[0][0]).toBe('kjv 1');

    // The ✕ of the player.
    await act(async () => {
      await engine!.hidePlayer();
    });
    expect(engine!.isVisible).toBe(false);

    // Switch to WEB while hidden: the reader reloads, the engine keeps KJV.
    mockState.version = WEB;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'WEB'),
    );
    await settle(r);
    expect(engine!.state.contentVersionId).toBe('KJV');
    expect(engine!.isVisible).toBe(false);

    // Open the immersive from the reader and tap its listen control. Not bound
    // to the KJV engine, it offers «Escuchar» (bound, it showed play/paused).
    fireEvent.press(r.getByText(t.verse.immersive));
    await settle(r);
    const listen =
      r.queryByLabelText(t.audio.immersive.listen) ??
      r.getByLabelText(t.audio.a11y.play);
    mockSpeak.mockClear();
    fireEvent.press(listen);
    await letItSpeak();
    await settle(r);

    const spoken = mockSpeak.mock.calls.map(c => String(c[0]));
    // The first tap voices the version on screen, never the old one...
    expect(spoken.filter(s => s.startsWith('kjv'))).toEqual([]);
    expect(spoken[0]).toBe('web 1');
    // ...and nothing cut it: still playing, in WEB, with the player shown.
    expect(engine!.state.contentVersionId).toBe('WEB');
    expect(engine!.state.isPlaying).toBe(true);
    expect(engine!.isVisible).toBe(true);
    r.unmount();
  });

  // With the player SHOWN the engine is the truth: the immersive may open on
  // the engine's own verses (another chapter, still in the old version, which
  // the reader's re-sync leaves alone while it is not bound). It must stay
  // bound to that narration, not offer «Escuchar» over a playing voice.
  it('control: a playing, visible engine elsewhere in the old version stays bound', async () => {
    const r = render(tree());
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 3, 'KJV'),
    );
    await settle(r);
    fireEvent.press(r.getByText(t.verse.audio));
    await letItSpeak();
    expect(engine!.state.isPlaying).toBe(true);

    // The reader moves on to John 4, then switches to WEB; John 3 keeps
    // playing in KJV (the reader is not bound to it: no re-sync).
    mockState.params = {book: 'Juan', chapter: '4'};
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 4, 'KJV'),
    );
    mockState.version = WEB;
    await settle(r);
    await waitFor(() =>
      expect(mockGetChapter).toHaveBeenCalledWith(43, 4, 'WEB'),
    );
    await settle(r);
    expect(engine!.state.contentVersionId).toBe('KJV');
    expect(engine!.verses[0].chapter).toBe(3);
    expect(engine!.state.isPlaying).toBe(true);

    fireEvent.press(r.getByText(t.verse.immersive));
    await settle(r);
    // Bound: the combined pause control, no «Escuchar» that would reload.
    expect(r.getByLabelText(t.audio.a11y.pause)).toBeTruthy();
    expect(r.queryByLabelText(t.audio.immersive.listen)).toBeNull();
    r.unmount();
  });
});
