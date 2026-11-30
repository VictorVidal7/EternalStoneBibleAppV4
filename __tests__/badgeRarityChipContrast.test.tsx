/**
 * R9-455 — the rarity chips of the badge collection painted fixed white text
 * (8/10/12 px) on the rarity colour: 2.15 to 4.23:1, under 4.5:1 for all five
 * rarities. The real BadgeCollectionScreen renders one badge per rarity; each
 * chip's ink against its own background must reach 4.5:1.
 */
import {render, screen, waitFor, cleanup} from '@testing-library/react-native';
import {StyleSheet} from 'react-native';

jest.mock('expo-router', () => ({
  // R9-715 — ThemedStatusBar's focus hook; the bar is not under test here.
  useFocusEffect: () => undefined,
  router: {back: jest.fn(), push: jest.fn()},
}));
jest.mock('@expo/vector-icons', () => ({Ionicons: () => null}));
jest.mock('expo-linear-gradient', () => {
  const {View: RNView} = require('react-native');
  return {LinearGradient: RNView};
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0}),
}));
jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), error: jest.fn()},
}));
jest.mock('../src/components/ScreenHeaderBack', () => ({
  ScreenHeaderBack: () => null,
}));
jest.mock('../src/components/insights/AchievementImageModal', () => ({
  AchievementImageModal: () => null,
}));
jest.mock('../src/context/ToastLayer', () => ({ToastHost: () => null}));
jest.mock('../src/context/ToastContext', () => ({
  useToast: () => ({success: jest.fn(), error: jest.fn(), info: jest.fn()}),
}));
const mockTheme = {
  colors: {
    background: '#000000',
    card: '#111111',
    surface: '#111111',
    border: '#222222',
    primary: '#6366f1',
    text: '#ffffff',
    textSecondary: '#cccccc',
    textTertiary: '#999999',
    onPrimary: '#ffffff',
  },
  isDark: true,
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'en',
  t: require('../src/i18n/translations').translations.en,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));

const RARITIES = ['common', 'rare', 'epic', 'legendary', 'mythic'] as const;
jest.mock('../src/lib/badges/BadgeSystem', () => {
  const rarities = ['common', 'rare', 'epic', 'legendary', 'mythic'];
  return {
    badgeSystemService: {
      persistNewlyUnlockedBadges: jest.fn(async () => []),
      getAllBadgesProgress: jest.fn(async () =>
        rarities.map(r => ({
          badge: {
            id: 'b-' + r,
            name: 'Badge ' + r,
            description: 'd',
            icon: 'x',
            rarity: r,
            category: 'reading',
            requirement: 'r',
            requirementValue: 1,
            xpReward: 1,
          },
          currentProgress: 0,
          isUnlocked: false,
          percentComplete: 0,
        })),
      ),
      getUserTitles: jest.fn(async () => []),
      getEquippedTitle: jest.fn(async () => null),
    },
  };
});
jest.mock('../src/lib/badges/BadgeTranslationHelper', () => ({
  translateBadge: async (b: unknown) => b,
  translateBadgeProgress: async (b: unknown) => b,
  translateTitles: async (t: unknown) => t,
  translateTitle: async (t: unknown) => t,
}));

import {BadgeCollectionScreen} from '../src/screens/BadgeCollectionScreen';
import {contrastRatio} from '../src/lib/a11y/contrast';
import {getBadgeRarityChip} from '../src/lib/achievements/rarityColors';

afterEach(() => cleanup());

it('every rarity chip label reads at 4.5:1 on its own background', async () => {
  render(<BadgeCollectionScreen userId="u1" />);
  await screen.findByText('Badge common');
  const names = mockLang.t.badgeSystem.rarity;
  for (const r of RARITIES) {
    const label = screen.getByText(names[r]);
    const ink = StyleSheet.flatten(label.props.style).color as string;
    let bg: string | undefined;
    for (let n = label.parent; n && !bg; n = n.parent)
      bg = StyleSheet.flatten(n.props.style)?.backgroundColor as
        string | undefined;
    expect(bg).toBeTruthy();
    expect({r, ratio: contrastRatio(ink, bg as string) >= 4.5}).toEqual({
      r,
      ratio: true,
    });
  }
  await waitFor(() => expect(getBadgeRarityChip('common').ink).toBeTruthy());
});
