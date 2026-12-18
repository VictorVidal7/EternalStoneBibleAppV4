/**
 * S237e (Victor, 2026-12-17) — el detalle de un logro BLOQUEADO no dice que
 * se desbloqueó. Visto en el AVD (S237e, `a4-bloqueada-*`): tocar la tarjeta
 * de «Lector Devoto» al 7 % abría «¡Logro Desbloqueado!», «Has ganado +50
 * puntos» y «¡Genial!». Solo el texto: «Logro bloqueado», «Vale +N puntos»,
 * «Cerrar». El desbloqueado, como antes.
 */
import {render} from '@testing-library/react-native';
import {AchievementUnlockedModal} from '../src/components/achievements/AchievementUnlockedModal';
import {
  AchievementTier,
  AchievementCategory,
} from '../src/lib/achievements/types';
import {translations} from '../src/i18n/translations';

const mockLang: {language: string; t: unknown} = {
  language: 'es',
  t: translations.es,
};
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => mockLang}));
jest.mock('../src/hooks/useTheme', () => ({
  useTheme: () => ({
    isDark: true,
    colors: new Proxy({}, {get: () => '#123456'}),
  }),
}));
jest.mock('../src/hooks/useReducedMotion', () => ({
  useReducedMotion: () => true,
}));
jest.mock('../src/lib/haptics', () => ({
  haptics: {tap: jest.fn(), success: jest.fn(), press: jest.fn()},
}));

const base = {
  id: 'verses_100',
  name: 'x',
  description: 'y',
  icon: '📖',
  category: AchievementCategory.READING,
  requirement: 100,
  points: 50,
  tier: AchievementTier.GOLD,
};
const locked = {...base, currentProgress: 7, isUnlocked: false};
const unlocked = {...base, currentProgress: 100, isUnlocked: true};

describe.each(['es', 'en'] as const)(
  'S237e — el detalle de un logro (%s)',
  lang => {
    const t = translations[lang].achievements;
    beforeEach(() => {
      mockLang.language = lang;
      mockLang.t = translations[lang];
    });

    test('bloqueado: «bloqueado», «vale», «cerrar»; nada de desbloqueado ni ganado', () => {
      const r = render(
        <AchievementUnlockedModal
          visible
          achievement={locked}
          onClose={() => {}}
          celebrate={false}
        />,
      );
      expect(r.getByText(t.lockedTitle)).toBeTruthy();
      expect(r.getByText(t.pointsWorth)).toBeTruthy();
      expect(r.getByText(t.lockedClose)).toBeTruthy();
      expect(r.queryByText(t.unlockTitle)).toBeNull();
      expect(r.queryByText(t.pointsEarned)).toBeNull();
      expect(r.queryByText(t.awesome)).toBeNull();
    });

    test('desbloqueado: como antes', () => {
      const r = render(
        <AchievementUnlockedModal
          visible
          achievement={unlocked}
          onClose={() => {}}
          celebrate={false}
        />,
      );
      expect(r.getByText(t.unlockTitle)).toBeTruthy();
      expect(r.getByText(t.pointsEarned)).toBeTruthy();
      expect(r.getByText(t.awesome)).toBeTruthy();
      expect(r.queryByText(t.lockedTitle)).toBeNull();
    });
  },
);
