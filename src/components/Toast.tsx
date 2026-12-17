/**
 * 🍞 TOAST / SNACKBAR COMPONENT
 *
 * Notificaciones toast elegantes con animaciones suaves,
 * múltiples variantes y auto-dismiss.
 */

import React, {createContext, useContext, useEffect, useRef} from 'react';
import {
  View,
  Text,
  StyleSheet,
  Animated,
  TouchableOpacity,
  Platform,
  AccessibilityInfo,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BlurView} from 'expo-blur';
import * as SafeArea from 'react-native-safe-area-context';
import {
  spacing,
  borderRadius,
  shadows,
  fontSize,
  staticColors,
} from '../styles/designTokens';
import {useTheme} from '../hooks/useTheme';
import {contrastRatio} from '../lib/a11y/contrast';

// The inset context, or an empty one where a test mock of the library leaves
// it out (decided once, at load: the hook order never changes).
const InsetsContext: React.Context<SafeArea.EdgeInsets | null> =
  SafeArea.SafeAreaInsetsContext ??
  createContext<SafeArea.EdgeInsets | null>(null);

type ToastVariant = 'success' | 'error' | 'warning' | 'info' | 'default';
type ToastPosition = 'top' | 'bottom';

interface ToastProps {
  visible: boolean;
  message: string;
  variant?: ToastVariant;
  position?: ToastPosition;
  duration?: number;
  onDismiss?: () => void;
  action?: {
    label: string;
    onPress: () => void;
  };
  icon?: keyof typeof Ionicons.glyphMap;
  useBlur?: boolean;
  /** Line cap for `message`. Defaults to `DEFAULT_MESSAGE_LINES`; a caller
   * can set its own. */
  numberOfLines?: number;
}

/** R9-638 — the default cap was 2, and every toast that needed more lost its
 * end: the backup notice lost where the copy went, at font scale 1.0. A
 * short message still takes the lines it needs; only a long one grows,
 * downward from the same top offset. 6 is the cap the longest toast already
 * used (the Spanish-voice prompt). */
export const DEFAULT_MESSAGE_LINES = 6;

const ICONS: Record<ToastVariant, keyof typeof Ionicons.glyphMap> = {
  success: 'checkmark-circle',
  error: 'close-circle',
  warning: 'warning',
  info: 'information-circle',
  default: 'notifications',
};

/** The one of two inks with the higher contrast on `fill` (R9-454). A color
 * the WCAG math cannot parse (a test mock, an rgba) falls back to `a`. */
function inkOn(fill: string, a: string, b: string): string {
  try {
    return contrastRatio(a, fill) >= contrastRatio(b, fill) ? a : b;
  } catch {
    return a;
  }
}

export const Toast: React.FC<ToastProps> = ({
  visible,
  message,
  variant = 'default',
  position = 'bottom',
  duration = 3000,
  onDismiss,
  action,
  icon,
  useBlur = Platform.OS === 'ios',
  numberOfLines = DEFAULT_MESSAGE_LINES,
}) => {
  const {colors, isDark} = useTheme();
  // S237e — the real top inset (the SafeAreaProvider expo-router mounts). Read
  // from the context, not `useSafeAreaInsets()`, which throws without a
  // provider (tests that mount the ToastProvider alone).
  const safeTop = useContext(InsetsContext)?.top;
  const translateY = useRef(
    new Animated.Value(position === 'top' ? -100 : 100),
  ).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const timeoutRef = useRef<NodeJS.Timeout | undefined>(undefined);

  // R9-454 — the ink on a status fill comes from the theme: whichever of
  // `text` and `background` (the theme's own light/dark pair) reads better on
  // that fill. A fixed white washed out on the light fills of dark mode and
  // «Alto contraste» (high contrast success 1.74:1).
  const fillColors = (fill: string) => {
    const ink = inkOn(fill, colors.text, colors.background);
    return {backgroundColor: fill, iconColor: ink, textColor: ink};
  };

  const getVariantColors = () => {
    switch (variant) {
      case 'success':
        return fillColors(colors.success);
      case 'error':
        return fillColors(colors.error);
      case 'warning':
        return fillColors(colors.warning);
      case 'info':
        return fillColors(colors.info);
      default:
        return {
          backgroundColor: colors.card,
          iconColor: colors.text,
          textColor: colors.text,
        };
    }
  };

  const show = () => {
    Animated.parallel([
      Animated.spring(translateY, {
        toValue: 0,
        useNativeDriver: true,
        tension: 50,
        friction: 8,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start();

    if (duration > 0) {
      timeoutRef.current = setTimeout(() => {
        hide();
      }, duration);
    }
  };

  const hide = () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    Animated.parallel([
      Animated.timing(translateY, {
        toValue: position === 'top' ? -100 : 100,
        duration: 250,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 250,
        useNativeDriver: true,
      }),
    ]).start(() => {
      onDismiss?.();
    });
  };

  useEffect(() => {
    if (visible) {
      show();
    } else {
      hide();
    }

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [visible]);

  // ♿ Screen-reader announcement (was ZERO wiring before this fix — a toast
  // used to appear/disappear silently for TalkBack/VoiceOver users). Same
  // imperative mechanism the codebase already relies on for other ephemeral,
  // auto-dismissing messages (ImmersiveReader's chapter-transition banner,
  // MiniAudioPlayer's bookmark/swipe cues, AudioQueueSheet) — a single
  // consistent announcement for every variant, rather than a new
  // assertive/polite severity abstraction: RN's `announceForAccessibility`
  // already interrupts on both platforms by default, and Android's
  // `accessibilityLiveRegion` split doesn't apply cleanly to a view that
  // mounts and unmounts with the message already set. Keyed on `message` too
  // (not just `visible`) so a second toast fired while one is still on
  // screen still gets announced.
  useEffect(() => {
    if (visible && message) {
      AccessibilityInfo.announceForAccessibility(message);
    }
  }, [visible, message]);

  if (!visible) return null;

  const variantColors = getVariantColors();
  const toastIcon = icon || ICONS[variant];

  // S237e (Victor) — on Android the window is edge-to-edge
  // (`edgeToEdgeEnabled`), Modal windows too: a fixed `top: 20` sat on the
  // status bar. Below it with the real inset + 8; 20 only with no provider.
  // iOS keeps its 60 (not measured here) and web its 20.
  const androidTop = safeTop !== undefined ? safeTop + 8 : 20;
  const positionStyle =
    position === 'top'
      ? {
          top:
            Platform.OS === 'ios'
              ? 60
              : Platform.OS === 'android'
                ? androidTop
                : 20,
        }
      : {bottom: Platform.OS === 'ios' ? 40 : 20};

  const ToastContent = (
    <View
      style={[
        styles.container,
        {
          backgroundColor:
            variant === 'default' && !useBlur
              ? variantColors.backgroundColor
              : staticColors.transparent,
          ...(variant !== 'default' && {
            backgroundColor: variantColors.backgroundColor,
          }),
          ...shadows.lg,
        },
      ]}>
      {/* Icon */}
      <Ionicons name={toastIcon} size={24} color={variantColors.iconColor} />

      {/* Message */}
      <Text
        style={[styles.message, {color: variantColors.textColor}]}
        numberOfLines={numberOfLines}>
        {message}
      </Text>

      {/* Action Button */}
      {action && (
        <TouchableOpacity
          onPress={() => {
            action.onPress();
            hide();
          }}
          style={styles.actionButton}>
          <Text style={[styles.actionText, {color: variantColors.textColor}]}>
            {action.label}
          </Text>
        </TouchableOpacity>
      )}

      {/* Close Button */}
      <TouchableOpacity onPress={hide} style={styles.closeButton}>
        <Ionicons name="close" size={20} color={variantColors.iconColor} />
      </TouchableOpacity>
    </View>
  );

  return (
    <Animated.View
      style={[
        styles.wrapper,
        positionStyle,
        {
          transform: [{translateY}],
          opacity,
        },
      ]}>
      {useBlur && variant === 'default' ? (
        <BlurView
          intensity={isDark ? 60 : 80}
          tint={isDark ? 'dark' : 'light'}
          style={styles.blurContainer}>
          {ToastContent}
        </BlurView>
      ) : (
        ToastContent
      )}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: spacing.base,
    right: spacing.base,
    zIndex: 9999,
  },
  blurContainer: {
    borderRadius: borderRadius.lg,
    overflow: 'hidden',
  },
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.base,
    borderRadius: borderRadius.lg,
    minHeight: 56,
  },
  message: {
    flex: 1,
    fontSize: fontSize.base,
    marginLeft: spacing.md,
    marginRight: spacing.sm,
  },
  actionButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  actionText: {
    fontSize: fontSize.sm,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  closeButton: {
    padding: spacing.xs,
  },
});

export default Toast;
