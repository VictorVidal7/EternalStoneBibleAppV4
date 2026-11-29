import {Component, ErrorInfo, ReactNode, useEffect} from 'react';
import {router} from 'expo-router';
import {View, Text, StyleSheet, TouchableOpacity} from 'react-native';
import {staticColors} from '@/styles/designTokens';
import {useLanguage} from '@hooks/useLanguage';
import {logger} from '@lib/utils/logger';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches render errors anywhere below it in the tree — without this, a
 * throw in any of the ~60 route screens produced a blank white screen with
 * no recovery path (only the native Crashlytics handler saw it, after the
 * fact). React error boundaries must be class components; the actual
 * fallback UI is a plain function component below so it can use hooks
 * (translated copy, in this case) freely.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = {error: null};

  static getDerivedStateFromError(error: Error): State {
    return {error};
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error('Unhandled render error caught by ErrorBoundary', error, {
      component: 'ErrorBoundary',
      action: 'componentDidCatch',
      componentStack: info.componentStack ?? undefined,
    });
  }

  reset = (): void => {
    this.setState({error: null});
  };

  render() {
    if (this.state.error) {
      return <ErrorFallbackScreen onRetry={this.reset} />;
    }
    return this.props.children;
  }
}

/**
 * R9-412 — the fallback `app/_layout.tsx` exports as its route
 * `ErrorBoundary`: expo-router wraps the root layout in its own `Try` and
 * renders this with `{error, retry}` when something ABOVE the boundary above
 * throws (a provider of the root layout). Without it, that throw closed the
 * app. It renders above every provider, so it only uses `useLanguage`, which
 * falls back to a default context without one.
 *
 * expo-router's `Try` has no `componentDidCatch`, so this is the only place
 * that can record the error (logger.error is what reaches Crashlytics). In an
 * effect keyed on `error`: once per error, not once per render.
 */
export function RootErrorFallback({
  error,
  retry,
}: {
  error: Error;
  retry: () => Promise<void>;
}) {
  useEffect(() => {
    logger.error('Unhandled render error caught by RootErrorFallback', error, {
      component: 'RootErrorFallback',
      action: 'render',
    });
  }, [error]);
  return <ErrorFallbackScreen onRetry={() => void retry()} />;
}

/**
 * R9-412 — «Reintentar» re-renders the same route, so a screen that throws
 * every time is a loop with no way out. Leave the route first, then reset.
 * The root layout's own fallback may have no navigator mounted to replace in;
 * the reset still runs.
 *
 * When the screen that throws IS Home (a saved datum that breaks it, S115),
 * «Volver al inicio» lands on the same throw. Settings is the way out that
 * destroys nothing: it opens without Home (the tabs are lazy; a deep link to
 * it got out on the device in S115) and holds the backup export. No «borrar
 * datos» here: without an account the local data is the only copy.
 */
function leaveThen(href: '/' | '/settings', reset: () => void) {
  try {
    router.replace(href);
  } catch {
    // No navigator to leave from (the root layout itself threw).
  }
  reset();
}

function ErrorFallbackScreen({onRetry}: {onRetry: () => void}) {
  const {t} = useLanguage();
  return (
    <View style={styles.container}>
      <Text style={styles.title}>{t.app.unexpectedErrorTitle}</Text>
      <Text style={styles.message}>{t.app.unexpectedErrorMessage}</Text>
      <TouchableOpacity
        style={styles.retryButton}
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t.app.retry}>
        <Text style={styles.retryButtonText}>{t.app.retry}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.retryButton, styles.homeButton]}
        onPress={() => leaveThen('/', onRetry)}
        accessibilityRole="button"
        accessibilityLabel={t.app.goHome}>
        <Text style={styles.retryButtonText}>{t.app.goHome}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.retryButton, styles.homeButton]}
        onPress={() => leaveThen('/settings', onRetry)}
        accessibilityRole="button"
        accessibilityLabel={t.app.goToSettings}>
        <Text style={styles.retryButtonText}>{t.app.goToSettings}</Text>
      </TouchableOpacity>
      <Text style={styles.hint}>{t.app.errorHint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: staticColors.white,
    padding: 20,
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    color: staticColors.accentRed,
    marginBottom: 16,
    textAlign: 'center',
  },
  message: {
    fontSize: 16,
    color: staticColors.grayDark,
    textAlign: 'center',
    marginBottom: 24,
  },
  retryButton: {
    backgroundColor: staticColors.brandBlue,
    paddingVertical: 12,
    paddingHorizontal: 32,
    borderRadius: 8,
    alignItems: 'center',
  },
  homeButton: {
    marginTop: 12,
  },
  retryButtonText: {
    color: staticColors.white,
    fontSize: 16,
    fontWeight: '700',
  },
  hint: {
    fontSize: 14,
    color: staticColors.grayTertiary,
    textAlign: 'center',
    marginTop: 16,
  },
});
