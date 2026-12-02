/**
 * R9-743 — the voice never plays with the player hidden.
 *
 * The player's X hides it and keeps the verses (`hidePlayer`). Only
 * `loadChapter` used to show it, so any play() that did not load first spoke
 * with no control on screen: (1) premium, listen, X, open the immersive on the
 * SAME chapter and tap Listen — `startListening` skips the load because the
 * chapter is already there; once the immersive closes nothing can stop the
 * voice. The fix: `play()` itself shows the player.
 * (2) The X inside the 100-150 ms window between a caller's `loadChapter` and
 * its delayed `play()` (the reader, favorites, plans…): since R9-757 (S199)
 * that play() stays silent — the X wins, as in R9-426.
 *
 * Real AudioPlayerProvider, PremiumProvider and ImmersiveReader (the S197 W4
 * probe's harness); only expo-speech and the native leaves are mocked.
 */
import {useEffect} from 'react';
import {act, fireEvent, render, waitFor} from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import Purchases from 'react-native-purchases';
import * as SecureStore from 'expo-secure-store';
import {ImmersiveReader} from '../src/components/reading/ImmersiveReader';
import {
  AudioPlayerProvider,
  useAudioPlayer,
} from '../src/features/audio/context/AudioPlayerContext';
import {PremiumProvider} from '../src/context/PremiumContext';
import {ENTITLEMENT_CACHE_KEY} from '../src/lib/offering/entitlementCache';
import {
  ENTITLEMENT_ID,
  __resetForTests,
  __setApiKeyForTests,
  initialize,
} from '../src/lib/offering/offeringService';
import {translations} from '../src/i18n/translations';
import type {AudioVerse} from '../src/features/audio/types/audio';
import type {BibleVerse} from '../src/types/bible';

const mockPurchases = Purchases as unknown as {
  __setCustomerInfo: (info: unknown) => void;
  __reset: () => void;
};

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(() => Promise.resolve()),
  getAvailableVoicesAsync: jest.fn(() => Promise.resolve([])),
}));

jest.mock('expo-haptics', () => ({
  ImpactFeedbackStyle: {Light: 'light', Medium: 'medium', Heavy: 'heavy'},
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock('expo-linear-gradient', () => {
  const {View} = require('react-native');
  return {LinearGradient: View};
});

// Same swap as immersiveReaderFreeFollow.test.tsx: TouchableOpacity's press
// animation is irrelevant here; the test only needs label queries and press.
jest.mock(
  'react-native/Libraries/Components/Touchable/TouchableOpacity',
  () => {
    const {View} = require('react-native');
    return {__esModule: true, default: View};
  },
);

jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));

jest.mock('@hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {background: '#000000', primary: '#6366f1'},
    isDark: true,
    gradient: undefined,
  }),
}));

jest.mock('@hooks/useLanguage', () => ({
  useLanguage: () => ({
    language: 'es',
    t: require('../src/i18n/translations').translations.es,
  }),
}));

jest.mock('@hooks/useBibleVersion', () => ({
  useBibleVersion: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
  useBibleVersionOptional: () => ({
    selectedVersion: {id: 'RVR1960', language: 'es', abbreviation: 'RVR1960'},
  }),
}));

jest.mock('@context/ReaderPreferencesContext', () => ({
  useReaderPreferences: () => ({
    preferences: {theme: 'system', fontFamily: 'sans'},
  }),
}));

const t = translations.es;
const mockSpeak = Speech.speak as jest.Mock;

const bibleVerses: BibleVerse[] = [1, 2, 3, 4, 5].map(v => ({
  id: v,
  book: 'Génesis',
  bookNumber: 1,
  chapter: 1,
  verse: v,
  text: `Verso ${v}`,
  version: 'RVR1960',
}));

const audioVerses: AudioVerse[] = bibleVerses.map(v => ({
  book: v.book,
  chapter: v.chapter,
  verse: v.verse,
  text: v.text,
}));

// eslint-disable-next-line no-var
var probe: ReturnType<typeof useAudioPlayer> | null = null;

function Harness() {
  const audio = useAudioPlayer();
  probe = audio;
  // The reader's "Listen": this chapter is loaded into the engine.
  useEffect(() => {
    audio.loadChapter(audioVerses);
  }, []);
  return null;
}

const tree = (withImmersive: boolean) => (
  <PremiumProvider>
    <AudioPlayerProvider>
      <Harness />
      {withImmersive ? (
        <ImmersiveReader
          verses={bibleVerses}
          onClose={jest.fn()}
          startIndex={0}
        />
      ) : null}
    </AudioPlayerProvider>
  </PremiumProvider>
);

// The engine reports the utterance actually started (expo-speech's onStart).
function startLastUtterance() {
  const call = mockSpeak.mock.calls.at(-1);
  act(() => call?.[1]?.onStart?.());
}

describe('R9-743 — play() never speaks with the player hidden', () => {
  beforeEach(async () => {
    probe = null;
    mockSpeak.mockClear();
    __resetForTests();
    mockPurchases.__reset();
    await SecureStore.deleteItemAsync(ENTITLEMENT_CACHE_KEY);
  });

  it('premium: X, then Listen in the immersive on the same chapter shows the player', async () => {
    __setApiKeyForTests('test-key');
    await initialize();
    mockPurchases.__setCustomerInfo({
      entitlements: {
        active: {[ENTITLEMENT_ID]: {identifier: ENTITLEMENT_ID}},
        all: {},
      },
    });

    const r = render(tree(false));
    await waitFor(() => expect(probe!.isVisible).toBe(true));
    await act(async () => {
      await probe!.hidePlayer();
    });
    // Control: the X really hid the player and kept the chapter loaded.
    expect(probe!.isVisible).toBe(false);
    expect(probe!.verses).toHaveLength(audioVerses.length);

    r.rerender(tree(true));
    // Still bound to this chapter, so the premium play/pause toggle is shown;
    // it routes to the same startListening as the headset "Escuchar".
    const listen = await r.findByLabelText(t.audio.a11y.play);
    fireEvent.press(listen);
    await act(async () => {
      await new Promise(res => setTimeout(res, 300));
    });
    expect(mockSpeak.mock.calls.map(c => c[0])).toEqual(['Verso 1']);
    startLastUtterance();
    expect(probe!.state.isPlaying).toBe(true);
    expect(probe!.isVisible).toBe(true);

    // Close the immersive: back in the reader the mini player is the only
    // control left, and it must be up while the voice plays.
    r.rerender(tree(false));
    await act(async () => {});
    expect(probe!.state.isPlaying).toBe(true);
    expect(probe!.isVisible).toBe(true);
    r.unmount();
  });

  // R9-757 (S199) inverted this case: it used to expect the delayed play() to
  // speak and bring the player back. The X now wins, as in R9-426: a play()
  // asked for before the X stays silent, and the player stays closed.
  it('R9-757 — the X inside the load-then-play delay: the delayed play() stays silent and the player closed', async () => {
    const r = render(
      <AudioPlayerProvider>
        <Harness />
      </AudioPlayerProvider>,
    );
    await waitFor(() => expect(probe!.isVisible).toBe(true));
    // The callers' idiom: loadChapter, then play() 100-150 ms later.
    const play = probe!.play;
    setTimeout(() => play(), 150);
    await act(async () => {
      await probe!.hidePlayer();
    });
    expect(probe!.isVisible).toBe(false);
    await act(async () => {
      await new Promise(res => setTimeout(res, 250));
    });
    expect(mockSpeak).not.toHaveBeenCalled();
    expect(probe!.state.isPlaying).toBe(false);
    expect(probe!.isVisible).toBe(false);

    // Control: a play asked for after the X (a fresh `play`) still speaks
    // and brings the player back — the R9-743 guarantee is intact.
    await act(async () => {
      probe!.play();
      await new Promise(res => setTimeout(res, 50));
    });
    expect(mockSpeak).toHaveBeenCalledTimes(1);
    startLastUtterance();
    expect(probe!.state.isPlaying).toBe(true);
    expect(probe!.isVisible).toBe(true);
    r.unmount();
  });

  it('play() with nothing loaded stays silent and hidden', async () => {
    const r = render(
      <AudioPlayerProvider>
        <SpyOnly />
      </AudioPlayerProvider>,
    );
    await waitFor(() => expect(probe).not.toBeNull());
    act(() => probe!.play());
    expect(mockSpeak).not.toHaveBeenCalled();
    expect(probe!.isVisible).toBe(false);
    r.unmount();
  });
});

function SpyOnly() {
  probe = useAudioPlayer();
  return null;
}
