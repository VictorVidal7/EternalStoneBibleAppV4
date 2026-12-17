import {useCallback, useState} from 'react';
import {useFocusEffect} from 'expo-router';

/**
 * R9-959 — `true` while the screen that renders the caller is focused.
 *
 * For a component that runs an endless animation: it stops when its screen
 * stops being seen (another tab, a screen on top) and starts again on the
 * way back. Home is the first tab and stays mounted under everything, so an
 * endless loop of its own ran all the time: the glow of each `ShimmerCard`
 * committed a Fabric update on every frame (~59/s, main thread at 16-21 %),
 * and that commit is what a keystroke in a very long note lost against 1 024
 * times in a row (R9-954, SIGABRT `attempts < 1024`).
 *
 * `false` until the first focus effect runs: a loop only starts on a screen
 * that is known to be seen. The same focus rule as `ThemedStatusBar` (the
 * effect runs on focus, its cleanup on blur), read here instead of in the
 * screen so the screen does not re-render on every focus change: only the
 * components that call this do.
 *
 * Must be called under a navigator screen (`useFocusEffect` needs one).
 */
export function useScreenFocused(): boolean {
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return focused;
}

export default useScreenFocused;
