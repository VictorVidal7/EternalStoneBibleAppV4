/**
 * ThemedStatusBar — the status bar of a screen whose background under the
 * bar follows the APP theme (R9-621 in Home, R9-715 everywhere else).
 *
 * Nobody sets the status bar style app-wide (the native theme has no
 * windowLightStatusBar), so the clock and icons are white by default. That is
 * right under the dark gradient headers (dark in both themes), and wrong on a
 * screen whose top is `colors.background`: white on white in the light theme.
 * Such a screen mounts this in EVERY branch of its render (loading, empty,
 * error included): dark icons in the light theme, light icons in the dark one.
 *
 * Mounted only while the screen is focused: the screen on top sets its own
 * (the reader follows the reading theme) or none (the default white icons,
 * which its gradient header wants). No global style in app/_layout.tsx for
 * that same reason. `darkBackground` is for a screen that paints its own
 * dark background whatever the theme (the pulpit's dark stage).
 */
import {useCallback, useState} from 'react';
import {StatusBar} from 'react-native';
import {useFocusEffect} from 'expo-router';
import {useTheme} from '@hooks/useTheme';

interface ThemedStatusBarProps {
  /** The background under the bar is dark in both themes: light icons. */
  darkBackground?: boolean;
}

export function ThemedStatusBar({
  darkBackground = false,
}: ThemedStatusBarProps) {
  const {isDark} = useTheme();
  const [screenFocused, setScreenFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setScreenFocused(true);
      return () => setScreenFocused(false);
    }, []),
  );
  if (!screenFocused) return null;
  return (
    <StatusBar
      barStyle={isDark || darkBackground ? 'light-content' : 'dark-content'}
    />
  );
}
