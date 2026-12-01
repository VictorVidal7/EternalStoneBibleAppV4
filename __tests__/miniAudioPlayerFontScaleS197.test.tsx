/**
 * S197 F1 — the floating player's speed badge («1.5x») and sleep-timer badge
 * («12m») at the system font's maximum.
 *
 * On Android a fixed `lineHeight` does not obey `maxFontSizeMultiplier`
 * (measured in S193 on the offering sheet: a capped letter, but lines from 20
 * to ~34 dp at font scale 2.0). Both badges set `lineHeight: 13` and the
 * compact cap (1.2×): at 2.0 the letter stops at 13.2 dp but the line would
 * be 26 dp, taller than the 24-dp timer pill and the 20-dp speed badge.
 *
 * Jest has no layout engine and measures no height: this pins the sizes the
 * native side will draw, modelling the measured behaviour (a scaled Text
 * multiplies its `lineHeight` by the full font scale; a Text with
 * `allowFontScaling={false}` draws what it is given).
 *
 * The REAL component and the REAL AppText. Mocked: the audio context (a fixed
 * value: playing at 1.5x, a 12-minute timer), the heavy children,
 * theme/language/toast/premium/favorites, expo-router, expo-blur — the same
 * harness as miniAudioPlayerCloseResetsExpand.test.tsx.
 */
import {render, act} from '@testing-library/react-native';
import {Dimensions, StyleSheet} from 'react-native';

jest.mock('../src/features/audio/context/AudioPlayerContext', () => {
  const verses = [1, 2].map(verse => ({
    id: verse,
    book: 'Juan',
    chapter: 3,
    verse,
    text: `Juan 3:${verse}`,
    version: 'RVR1960',
  }));
  const noop = () => {};
  const value = {
    state: {
      isPlaying: true,
      isPaused: false,
      isLoading: false,
      currentVerseIndex: 0,
      totalVerses: 2,
      playbackSpeed: 1.5,
      selectedVoice: null,
      selectedLanguage: 'es-ES',
      contentLanguage: 'es',
      contentVersionId: 'RVR1960',
      isExpanded: false,
      bottomOffset: 0,
      chapterEndCount: 0,
    },
    sleepTimer: {
      isActive: true,
      remainingMinutes: 12,
      endTime: null,
      mode: 'time',
    },
    currentVerse: verses[0],
    verses,
    isVisible: true,
    isSuppressed: false,
    togglePlayPause: noop,
    nextVerse: noop,
    previousVerse: noop,
    goToVerse: noop,
    setPlaybackSpeed: noop,
    expand: noop,
    collapse: noop,
    hidePlayer: async () => {},
    setSleepTimer: noop,
    setSleepTimerEndOfChapter: noop,
    setSleepTimerEndOfBook: noop,
    cancelSleepTimer: noop,
    setVoice: noop,
    clearVoice: noop,
    setLanguage: noop,
    autoAdvanceChapter: true,
    setAutoAdvanceChapter: noop,
    readerFollowsAudio: false,
    setReaderFollowsAudio: noop,
    repeatVerse: false,
    setRepeatVerse: noop,
    queueInfo: {mode: 'chapter', label: null},
    hasSpainVoice: true,
  };
  return {__esModule: true, useAudioPlayer: () => value};
});

jest.mock('../src/hooks/useTheme', () => {
  const colors = new Proxy({}, {get: () => '#123456'});
  const value = {isDark: false, colors};
  return {useTheme: () => value};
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
  const value = {isPremium: true};
  return {usePremium: () => value};
});
jest.mock('../src/context/FavoritesContext', () => {
  const value = {
    favorites: [],
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
    isFavorite: () => false,
  };
  return {useFavorites: () => value};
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

const original = Dimensions.get('window');
const setFontScale = (fontScale: number) =>
  act(() => {
    Dimensions.set({
      window: {...original, fontScale},
      screen: {...original, fontScale},
    });
  });
afterEach(() => setFontScale(original.fontScale));

const drawn = (node: {props: Record<string, unknown>}, os: number) => {
  const flat = StyleSheet.flatten(node.props.style) as {
    fontSize: number;
    lineHeight: number;
  };
  if (node.props.allowFontScaling === false) {
    return {fontSize: flat.fontSize, lineHeight: flat.lineHeight};
  }
  const cap = (node.props.maxFontSizeMultiplier as number) ?? Infinity;
  return {
    fontSize: flat.fontSize * Math.min(os, cap),
    lineHeight: flat.lineHeight * os,
  };
};

describe('S197 F1 — insignias de velocidad y temporizador a 2,0', () => {
  it('a 2,0: letra e interlineado topados a 1,2x (13 → 15,6, no 26)', () => {
    setFontScale(2);
    const screen = render(<MiniAudioPlayer />);
    for (const label of ['1.5x', '12m']) {
      expect(drawn(screen.getByText(label), 2)).toEqual({
        fontSize: 13.2,
        lineHeight: 15.6,
      });
    }
  });

  it('CONTROL a 1,0: los tamaños de siempre', () => {
    setFontScale(1);
    const screen = render(<MiniAudioPlayer />);
    for (const label of ['1.5x', '12m']) {
      expect(drawn(screen.getByText(label), 1)).toEqual({
        fontSize: 11,
        lineHeight: 13,
      });
    }
  });
});
