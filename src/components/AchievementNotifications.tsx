/**
 * Componente Global de Notificaciones de Logros
 *
 * D28 (S237, decisión de Victor: C + D) — avisa los logros nuevos con un
 * aviso chico (el toast global), no con un cuadro. El cuadro era un `Modal`:
 * en Android, una ventana nueva que tapaba la hoja abierta (la de nota, con
 * el teclado arriba) y se comía el primer toque. El toast es una vista
 * `box-none`: no tapa ni se come toques fuera de sí mismo, y dentro de una
 * hoja con `<ToastHost />` se dibuja en la hoja (R9-560).
 *
 * - Varios logros juntos (una misma tanda, o tandas que llegan mientras el
 *   aviso espera su turno) salen en UN solo aviso, con una sola vibración.
 * - Prioridad baja: nunca corta otro toast que esté en pantalla («Oración
 *   guardada», el aviso de lectio del lector); espera a que se vaya.
 * - «Ver» lleva a la pestaña Logros, igual que «Ver todos los logros» de la
 *   colección de insignias (R9-848: `dismissTo` desde la pila raíz, sin
 *   apilar otro `(tabs)`; desde una pestaña, `navigate`). Con un solo logro
 *   en el aviso, además abre su detalle (`?logro=<id>`).
 *
 * No dibuja nada: todo lo pinta el `ToastProvider`, así que tiene que estar
 * montado DENTRO de él (app/_layout.tsx lo monta en AppContent, que está
 * dentro de <ToastProvider>).
 */

import React, {useEffect, useRef} from 'react';
import {useWindowDimensions} from 'react-native';
import {router} from 'expo-router';
import {useServices} from '../context/ServicesContext';
import {useToast} from '../context/ToastContext';
import {useLanguage} from '../hooks/useLanguage';
import {haptics} from '../lib/haptics';
import {Achievement} from '../lib/achievements/types';
import {getLocalizedAchievement} from '../lib/achievements/definitions';

/** S237e (Victor) — desde esta letra, el aviso de varios logros sin nombres. */
export const COUNT_ONLY_FONT_SCALE = 1.5;

/**
 * Lo que dice el aviso: uno, con sus puntos; varios, la cuenta y los nombres
 * (de 3 en adelante, los dos primeros y «y N más»; a letra grande, solo la
 * cuenta).
 */
export function achievementToastMessage(
  achievements: Achievement[],
  t: ReturnType<typeof useLanguage>['t'],
  fontScale = 1,
): string {
  const names = achievements.map(a => getLocalizedAchievement(a, t).name);
  if (achievements.length === 1) {
    return t.achievements.unlockedToastOne
      .replace('{{name}}', names[0])
      .replace('{{points}}', String(achievements[0].points));
  }
  // S237e (Victor): a letra grande, solo la cuenta (a 2,0 en 360 dp los
  // nombres salían partidos; «Ver» lleva a la pestaña).
  if (fontScale >= COUNT_ONLY_FONT_SCALE) {
    return t.achievements.unlockedToastCount.replace(
      '{{count}}',
      String(achievements.length),
    );
  }
  // S237e (Victor): con 3 o más, dos nombres y «y N más»; con 2, los dos
  // nombres como antes.
  const shown =
    names.length > 2
      ? t.achievements.unlockedToastNamesMore
          .replace('{{first}}', names[0])
          .replace('{{second}}', names[1])
          .replace('{{rest}}', String(names.length - 2))
      : names.join(', ');
  return t.achievements.unlockedToastMany
    .replace('{{count}}', String(achievements.length))
    .replace('{{names}}', shown);
}

const ACHIEVEMENT_TOAST_MS = 6000;

export const AchievementNotifications: React.FC = () => {
  const {newAchievements, clearNewAchievements} = useServices();
  const toast = useToast();
  const {t} = useLanguage();
  const {fontScale} = useWindowDimensions();
  // Los logros del aviso que todavía espera su turno (vacío cuando ya salió).
  const waitingRef = useRef<Achievement[]>([]);

  useEffect(() => {
    if (newAchievements.length === 0) return;
    clearNewAchievements();
    const merged = [...waitingRef.current];
    for (const a of newAchievements) {
      if (!merged.some(m => m.id === a.id)) merged.push(a);
    }
    waitingRef.current = merged;
    // Un solo logro: «Ver» abre ESE logro (`?logro=<id>`, lo lee
    // AchievementsScreen). Varios: solo la pestaña.
    const target =
      merged.length === 1
        ? {
            pathname: '/(tabs)/achievements' as const,
            params: {logro: merged[0].id},
          }
        : '/(tabs)/achievements';
    toast.show({
      message: achievementToastMessage(merged, t, fontScale),
      variant: 'success',
      duration: ACHIEVEMENT_TOAST_MS,
      priority: 'low',
      // Si el aviso anterior sigue esperando, este lo reemplaza: ya lleva
      // sus logros y los nuevos (D).
      waitKey: 'achievements',
      action: {
        label: t.achievements.unlockedToastAction,
        // Desde una pantalla de la pila raíz (Lectio, rutas, niños,
        // profecías) `dismissTo` la cierra y cae en Logros del (tabs) de
        // abajo (R9-848). Desde una pestaña (el lector y la búsqueda lo son)
        // el `POP_TO` le llega al navegador de pestañas, que no lo conoce, y
        // no pasa nada: ahí, `navigate` (un salto de pestaña).
        onPress: () =>
          router.canDismiss()
            ? router.dismissTo(target)
            : router.navigate(target),
      },
      onShow: () => {
        waitingRef.current = [];
        // Una vibración por aviso, no por logro.
        haptics.success();
      },
    });
  }, [newAchievements, clearNewAchievements, toast, t, fontScale]);

  return null;
};
