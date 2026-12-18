/**
 * S237e (decisión de Victor en la 237d, CONTINUAR §7) — el aviso de varios
 * logros: la cuenta + 2 nombres + «y N más». Con 2 logros, los dos nombres,
 * igual que antes byte a byte (lo que se vio entrar a letra 2,0).
 */
jest.mock('../src/hooks/useLanguage', () => ({useLanguage: () => ({})}));

import {achievementToastMessage} from '../src/components/AchievementNotifications';
import {
  ACHIEVEMENT_DEFINITIONS,
  getLocalizedAchievement,
} from '../src/lib/achievements/definitions';
import {translations} from '../src/i18n/translations';

const IDS = [
  'verses_10',
  'verses_100',
  'first_chapter',
  'streak_3',
  'streak_7',
];
const ach = (id: string) => {
  const def = ACHIEVEMENT_DEFINITIONS.find(a => a.id === id);
  if (!def) throw new Error(`sin logro ${id}`);
  return {...def, currentProgress: def.requirement, isUnlocked: true};
};
const LANGS = [
  ['es', 'logros desbloqueados', 'y', 'más'],
  ['en', 'achievements unlocked', 'and', 'more'],
] as const;

describe.each(LANGS)(
  'S237e — el aviso de varios logros (%s)',
  (lang, many, and, more) => {
    const t = translations[lang] as Parameters<
      typeof achievementToastMessage
    >[1];
    const name = (id: string) => getLocalizedAchievement(ach(id), t).name;

    test('2 logros: la cuenta y los dos nombres, como antes', () => {
      const msg = achievementToastMessage(IDS.slice(0, 2).map(ach), t);
      expect(msg).toBe(
        t.achievements.unlockedToastMany
          .replace('{{count}}', '2')
          .replace('{{names}}', `${name(IDS[0])}, ${name(IDS[1])}`),
      );
    });

    test('3 logros: la cuenta, 2 nombres y «1 más»; el tercero no se nombra', () => {
      const msg = achievementToastMessage(IDS.slice(0, 3).map(ach), t);
      expect(msg).toContain(`3 ${many}`);
      expect(
        msg.endsWith(`${name(IDS[0])}, ${name(IDS[1])} ${and} 1 ${more}`),
      ).toBe(true);
      expect(msg).not.toContain(name(IDS[2]));
    });

    test('5 logros: «y 3 más»', () => {
      const msg = achievementToastMessage(IDS.map(ach), t);
      expect(msg).toContain(`5 ${many}`);
      expect(
        msg.endsWith(`${name(IDS[0])}, ${name(IDS[1])} ${and} 3 ${more}`),
      ).toBe(true);
      for (const id of IDS.slice(2)) expect(msg).not.toContain(name(id));
    });
  },
);

describe.each(LANGS)(
  'S237e (Victor) — a letra grande, solo la cuenta (%s)',
  (lang, many) => {
    const t = translations[lang] as Parameters<
      typeof achievementToastMessage
    >[1];
    const name = (id: string) => getLocalizedAchievement(ach(id), t).name;

    test.each([1.5, 2])('letra %s: 3 logros, la cuenta sin nombres', scale => {
      const msg = achievementToastMessage(IDS.slice(0, 3).map(ach), t, scale);
      expect(msg).toBe(
        t.achievements.unlockedToastCount.replace('{{count}}', '3'),
      );
      expect(msg).toContain(`3 ${many}`);
      for (const id of IDS.slice(0, 3)) expect(msg).not.toContain(name(id));
    });

    test('letra 2: 2 logros, también solo la cuenta', () => {
      const msg = achievementToastMessage(IDS.slice(0, 2).map(ach), t, 2);
      expect(msg).toBe(
        t.achievements.unlockedToastCount.replace('{{count}}', '2'),
      );
    });

    test('letra 1,3: los nombres, como a letra normal', () => {
      const msg = achievementToastMessage(IDS.slice(0, 3).map(ach), t, 1.3);
      expect(msg).toBe(achievementToastMessage(IDS.slice(0, 3).map(ach), t));
      expect(msg).toContain(name(IDS[0]));
    });

    test('un solo logro a letra 2: su nombre, como antes', () => {
      const msg = achievementToastMessage([ach(IDS[0])], t, 2);
      expect(msg).toContain(name(IDS[0]));
    });
  },
);
