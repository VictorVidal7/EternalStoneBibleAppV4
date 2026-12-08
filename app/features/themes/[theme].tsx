/**
 * 🗂️ THEME DETAIL — the passages for one topical theme (Sprint 63)
 *
 * Resolves a theme's curated refs ([[themes]]) to verse text from the SQLite
 * Bible DB and lists them, each tappable to jump straight into the reader. The
 * header takes the theme's accent colour so each topic has its own identity.
 *
 * Reached from the browse screen and the deep link
 * eternalbible://features/themes/peace. 100% JS: the taxonomy is the pure
 * src/features/study/themes.ts; verse text is fetched from SQLite; zero new
 * native, zero Firestore.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import {Stack, useLocalSearchParams, useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {LinearGradient} from 'expo-linear-gradient';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '@hooks/useTheme';
import {centeredMaxWidth} from '@/styles/responsive';
import {useLanguage} from '@hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {haptics} from '@lib/haptics';
import {AppText} from '@components/ui/AppText';
import bibleDB from '@lib/database';
import {getBookByName} from '@/constants/bible';
import {christLangForVersion} from '@/features/study/christConnections';
import {getTheme, parseThemeRef} from '@/features/study/themes';
import type {ThemeRefKey} from '@/features/study/themes';
import {buildVersePlaylist, useAudioPlayer} from '@/features/audio';
import {useAppBackgroundCount} from '@/features/audio/hooks/useAppBackgroundCount';
import {useToast} from '@context/ToastContext';
import {logger} from '@lib/utils/logger';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
  verseTextRightSlack,
} from '@/styles/designTokens';

type LoadStatus = 'loading' | 'ready' | 'error' | 'unknown';

/** A resolved verse row (canonical key + display name + fetched text). */
interface ThemeVerseRow {
  key: string;
  bookId: number | null;
  bookDisplay: string;
  chapter: number;
  verse: number;
  text: string | null;
}

/**
 * Resolve a canonical "EnglishBook/Chapter/Verse" key to a display row.
 *
 * Every branch that ends up with `text: null` (and thus renders the
 * `missingText` placeholder) logs WHY — a malformed ref, an unknown book, a
 * query that threw, or a query that simply found no row — plus the ref and
 * the active `version`. Mirrors the same fix in the sibling share-faith
 * detail screens (`/features/share-faith/methods/[id]`,
 * `/features/share-faith/objections/[id]`, which reuse this exact pattern):
 * a bare `catch {}` plus `row?.text ?? null` used to collapse all four
 * cases into one indistinguishable placeholder, which is exactly why a real
 * report of it appearing was undiagnosable from the code alone.
 */
async function resolveRow(
  key: ThemeRefKey,
  version: string,
  language: 'es' | 'en',
): Promise<ThemeVerseRow> {
  const parsed = parseThemeRef(key);
  if (!parsed) {
    logger.warn('Theme verse: unparseable ref', {
      component: 'ThemeDetailScreen',
      action: 'resolveRow',
      ref: key,
      version,
      reason: 'unparseable-ref',
    });
    return {
      key,
      bookId: null,
      bookDisplay: key,
      chapter: 0,
      verse: 0,
      text: null,
    };
  }
  const book = getBookByName(parsed.book);
  const bookDisplay = book
    ? language === 'en'
      ? book.nameEn
      : book.name
    : parsed.book;
  if (!book) {
    logger.warn('Theme verse: unknown book', {
      component: 'ThemeDetailScreen',
      action: 'resolveRow',
      ref: key,
      version,
      reason: 'unknown-book',
    });
    return {
      key,
      bookId: null,
      bookDisplay,
      chapter: parsed.chapter,
      verse: parsed.verse,
      text: null,
    };
  }
  try {
    const row = await bibleDB.getVerse(
      book.id,
      parsed.chapter,
      parsed.verse,
      version,
    );
    if (!row) {
      logger.warn('Theme verse: verse not found for version', {
        component: 'ThemeDetailScreen',
        action: 'resolveRow',
        ref: key,
        version,
        bookId: book.id,
        reason: 'no-row',
      });
    }
    return {
      key,
      bookId: book.id,
      bookDisplay,
      chapter: parsed.chapter,
      verse: parsed.verse,
      text: row?.text ?? null,
    };
  } catch (err) {
    logger.warn('Theme verse: getVerse threw', {
      component: 'ThemeDetailScreen',
      action: 'resolveRow',
      ref: key,
      version,
      bookId: book.id,
      reason: 'query-threw',
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      key,
      bookId: book.id,
      bookDisplay,
      chapter: parsed.chapter,
      verse: parsed.verse,
      text: null,
    };
  }
}

export default function ThemeDetailScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {colors, gradient, highContrast} = useTheme();
  const {t} = useLanguage();
  const tt = t.themes;

  const params = useLocalSearchParams<{theme?: string}>();
  const {loadChapter, play} = useAudioPlayer();
  const backgroundCount = useAppBackgroundCount();
  const toast = useToast();
  const theme = useMemo(() => getTheme(params.theme), [params.theme]);
  const localized = theme
    ? (tt.list as Record<string, {name: string; description: string}>)[theme.id]
    : undefined;
  const name = localized?.name ?? theme?.id ?? '';

  const [status, setStatus] = useState<LoadStatus>('loading');
  const [rows, setRows] = useState<ThemeVerseRow[]>([]);

  // R9-525 (familia de R9-430) — the rows follow the reading version. They
  // used to read `@bible_version` once, in the mount load, with nothing
  // tied to the version: changed in the reader (a verse opens it, this
  // detail stays mounted under it), they kept the old version until
  // reopened. The version is a dependency of the load, and only the newest
  // run may land.
  const {selectedVersion} = useBibleVersion();
  const loadRunRef = useRef(0);
  const load = useCallback(async () => {
    const runId = ++loadRunRef.current;
    const isStale = () => loadRunRef.current !== runId;
    if (!theme) {
      setStatus('unknown');
      return;
    }
    try {
      setStatus('loading');
      const version = selectedVersion.id;
      // Book names follow the reading version's language, not the UI language.
      const bookLang = christLangForVersion(version);
      const resolved = await Promise.all(
        theme.verseRefs.map(k => resolveRow(k, version, bookLang)),
      );
      if (isStale()) return;
      setRows(resolved);
      setStatus('ready');
    } catch (err) {
      if (isStale()) return;
      logger.error('Theme detail load failed', err as Error, {
        component: 'ThemeDetailScreen',
        action: 'load',
      });
      setStatus('error');
    }
  }, [theme, selectedVersion.id]);

  useEffect(() => {
    load();
  }, [load]);

  const handleJump = useCallback(
    (row: ThemeVerseRow) => {
      if (row.bookId == null) return;
      haptics.tap();
      router.push({
        pathname: `/verse/${row.bookDisplay}/${row.chapter}` as never,
        params: {verse: row.verse},
      });
    },
    [router],
  );

  // 🎧 Listen to this theme (Sprint 80): the rows are already resolved
  // against the ACTIVE version, so they queue directly as a labeled verse
  // playlist (canonical order, deduped — the S79 favorites idiom).
  const handleListenAll = useCallback(() => {
    const playlist = buildVersePlaylist(
      rows
        .filter(r => r.bookId != null && r.text)
        .map(r => ({
          book: r.bookDisplay,
          chapter: r.chapter,
          verse: r.verse,
          text: r.text as string,
        })),
    );
    if (playlist.length === 0) return;
    haptics.press();
    logger.info('Theme playlist queued', {
      theme: theme?.id,
      count: playlist.length,
    });
    loadChapter(playlist, {mode: 'playlist', label: name});
    // Let loadChapter's eager refs settle before play (the engine idiom).
    // R9-851 — a 'background' since the tap drops the play.
    const askedAt = backgroundCount.current;
    setTimeout(() => {
      if (backgroundCount.current === askedAt) play();
    }, 150);
    toast.success(
      t.audio.queue.playlistQueued
        .replace('{{label}}', name)
        .replace('{{n}}', String(playlist.length)),
    );
  }, [rows, theme?.id, name, loadChapter, play, toast, t, backgroundCount]);

  const accent = theme?.accent ?? colors.primary;
  const headerGradient: readonly [string, string, ...string[]] = highContrast
    ? (gradient.headerColors as readonly [string, string, ...string[]])
    : [accent, colors.primaryDark];

  return (
    <>
      <Stack.Screen options={{headerShown: false}} />
      <View style={[styles.container, {backgroundColor: colors.background}]}>
        <LinearGradient
          colors={headerGradient}
          start={{x: 0, y: 0}}
          end={{x: 0, y: 1}}
          style={[styles.header, {paddingTop: insets.top + spacing.md}]}>
          <TouchableOpacity
            style={styles.backButton}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t.bible.back}>
            <Ionicons name="arrow-back" size={24} color={staticColors.white} />
          </TouchableOpacity>
          <View style={styles.headerTextRow}>
            <View style={styles.headerIcon}>
              <Ionicons
                name={(theme?.icon ?? 'grid') as keyof typeof Ionicons.glyphMap}
                size={24}
                color={staticColors.white}
              />
            </View>
            <View style={styles.headerInfo}>
              <AppText scaleRole="compact" style={styles.headerLabel}>
                {tt.subtitle}
              </AppText>
              <AppText scaleRole="display" style={styles.headerTitle}>
                {name}
              </AppText>
            </View>
            {/* 🎧 Queue this theme as a verse playlist (Sprint 80). */}
            {status === 'ready' && (
              <TouchableOpacity
                style={styles.listenButton}
                onPress={handleListenAll}
                accessibilityRole="button"
                accessibilityLabel={tt.listenAll}>
                <Ionicons
                  name="headset-outline"
                  size={22}
                  color={staticColors.white}
                />
              </TouchableOpacity>
            )}
          </View>
          {localized?.description ? (
            <AppText scaleRole="compact" style={styles.headerDesc}>
              {localized.description}
            </AppText>
          ) : null}
        </LinearGradient>

        <ScrollView
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}>
          {status === 'loading' && (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={accent} />
            </View>
          )}

          {(status === 'error' || status === 'unknown') && (
            <View style={styles.centerState}>
              <Ionicons
                name="alert-circle-outline"
                size={40}
                color={colors.textTertiary}
              />
              <AppText
                style={[styles.stateText, {color: colors.textSecondary}]}>
                {tt.error}
              </AppText>
            </View>
          )}

          {status === 'ready' &&
            rows.map(row => {
              const ref = `${row.bookDisplay} ${row.chapter}:${row.verse}`;
              return (
                <TouchableOpacity
                  key={row.key}
                  style={[
                    styles.verseCard,
                    {backgroundColor: colors.card, borderColor: colors.border},
                  ]}
                  onPress={() => handleJump(row)}
                  disabled={row.bookId == null}
                  accessibilityRole="button"
                  accessibilityLabel={ref}
                  accessibilityHint={tt.openHint}>
                  <View style={styles.verseHeader}>
                    <AppText
                      scaleRole="compact"
                      style={[styles.verseRef, {color: accent}]}>
                      {ref}
                    </AppText>
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={colors.textTertiary}
                    />
                  </View>
                  <Text
                    style={[styles.verseText, {color: colors.textSecondary}]}
                    numberOfLines={4}>
                    {row.text ?? tt.missingText}
                  </Text>
                </TouchableOpacity>
              );
            })}
        </ScrollView>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  header: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
    borderBottomLeftRadius: borderRadius.xl,
    borderBottomRightRadius: borderRadius.xl,
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
  },
  headerTextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  headerIcon: {
    width: 48,
    height: 48,
    borderRadius: borderRadius.lg,
    backgroundColor: staticColors.glassWhite25,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerInfo: {flex: 1},
  listenButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: staticColors.glassWhite25,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerLabel: {
    color: staticColors.glassWhite95,
    fontSize: fontSizes.sm,
    fontWeight: '600',
  },
  headerTitle: {
    color: staticColors.white,
    fontSize: fontSizes['2xl'],
    fontWeight: '800',
  },
  headerDesc: {
    color: staticColors.glassWhite95,
    fontSize: fontSizes.sm,
    marginTop: spacing.sm,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: spacing['2xl'],
    gap: spacing.md,
    ...centeredMaxWidth(),
  },
  centerState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing['2xl'],
    gap: spacing.sm,
  },
  stateText: {
    fontSize: fontSizes.md,
    fontWeight: '700',
    textAlign: 'center',
  },
  verseCard: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    padding: spacing.md,
    gap: spacing.xs,
  },
  verseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  verseRef: {
    fontSize: fontSizes.md,
    fontWeight: '700',
  },
  verseText: {
    fontSize: fontSizes.md,
    lineHeight: fontSizes.md * 1.5,
    // Right-edge anti-clip slack (Sprint 94).
    paddingRight: verseTextRightSlack(fontSizes.md),
  },
});
