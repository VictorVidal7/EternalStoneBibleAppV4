/**
 * D28 (E, S237c) — whether one of the floating player's own windows is open.
 *
 * The player (MiniAudioPlayer, mounted in app/_layout.tsx next to the stack)
 * opens native Modals of its own: the sleep timer, the listening queue, the
 * voices, its guide and the heart's confirm. They cover whatever screen is
 * under them, so the reader holds its achievement notices while one is open,
 * as it does for its own sheets (`readerCovered`): a toast fired then is
 * drawn behind the sheet's veil and its «Ver» cannot be reached.
 *
 * A counter outside React, not a field of AudioPlayerContext: the reader and
 * the player are siblings, and the context's tests mock `useAudioPlayer`
 * whole (a new field there would be missing from every mock).
 */
import {useEffect, useSyncExternalStore} from 'react';

let openWindows = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const isOpen = () => openWindows > 0;
function change(delta: number) {
  openWindows += delta;
  listeners.forEach(l => l());
}

/** A player window reports itself while `visible` (and stops on unmount). */
export function useReportPlayerWindow(visible: boolean): void {
  useEffect(() => {
    if (!visible) return;
    change(1);
    return () => change(-1);
  }, [visible]);
}

/** True while any player window is open. */
export function usePlayerWindowOpen(): boolean {
  return useSyncExternalStore(subscribe, isOpen, isOpen);
}
