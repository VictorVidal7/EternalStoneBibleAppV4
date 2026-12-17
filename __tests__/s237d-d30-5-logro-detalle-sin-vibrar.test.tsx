/**
 * D30-5 (S237d, nit) — «Ver» del aviso de UN logro abre
 * `AchievementUnlockedModal` como DETALLE (28d9faca), y el modal llamaba
 * `haptics.success()` al hacerse visible: una segunda vibración por un
 * desbloqueo que el aviso ya vibró (`AchievementNotifications`, `onShow`).
 *
 * `celebrate={false}` (lo que pasa AchievementsScreen cuando el detalle lo
 * abrió «Ver», d28LogroVerAbreElLogro): no vibra. Sin la prop, la
 * celebración del desbloqueo sigue vibrando una vez.
 */
import {render} from '@testing-library/react-native';
import {AchievementUnlockedModal} from '../src/components/achievements/AchievementUnlockedModal';
import {
  AchievementTier,
  AchievementCategory,
} from '../src/lib/achievements/types';

jest.mock('@lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), press: jest.fn()},
}));
const mockTheme = {
  isDark: true,
  colors: new Proxy({}, {get: () => '#123456'}),
};
jest.mock('../src/hooks/useTheme', () => ({useTheme: () => mockTheme}));
const mockLang = {
  language: 'es',
  t: require('../src/i18n/translations').translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('../src/hooks/useReducedMotion', () => ({
  useReducedMotion: () => true,
}));

const {haptics} = jest.requireMock('@lib/haptics');

const achievement = {
  id: 'first_search',
  name: 'Truth Seeker',
  description: 'Run your first search',
  icon: '🔍',
  category: AchievementCategory.READING,
  requirement: 1,
  currentProgress: 1,
  isUnlocked: true,
  points: 50,
  tier: AchievementTier.GOLD,
};

beforeEach(() => haptics.success.mockClear());

describe('D30-5 — el detalle de un logro ya avisado no vuelve a vibrar', () => {
  it('como detalle (celebrate={false}): no vibra', () => {
    const r = render(
      <AchievementUnlockedModal
        visible
        achievement={achievement}
        onClose={() => undefined}
        celebrate={false}
      />,
    );
    expect(haptics.success).not.toHaveBeenCalled();
    r.unmount();
  });

  it('la celebración del desbloqueo (sin la prop): vibra una vez', () => {
    const r = render(
      <AchievementUnlockedModal
        visible
        achievement={achievement}
        onClose={() => undefined}
      />,
    );
    expect(haptics.success).toHaveBeenCalledTimes(1);
    r.unmount();
  });
});
