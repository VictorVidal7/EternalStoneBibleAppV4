import {useEffect, useState, useCallback, useMemo, useRef} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
} from 'react-native';
import {useRouter, useLocalSearchParams, Stack} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';

import bibleDB from '@lib/database';
import {BibleVerse} from '@/types/bible';
import {getBookByName} from '@/constants/bible';
import {useTheme} from '@hooks/useTheme';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {useLanguage} from '@hooks/useLanguage';
import {useReaderPreferences} from '@context/ReaderPreferencesContext';
import {
  READER_FONT_SIZE_MIN,
  READER_FONT_SIZE_MAX,
  READER_FONT_SIZE_STEP,
} from '@context/ReaderPreferencesContext';
import {
  ReaderPreferencesSheet,
  resolveFontFamily,
  resolveFontFamilyBold,
} from '@components/reading/ReaderPreferencesSheet';
import {centeredMaxWidth, READER_MAX_WIDTH} from '@/styles/responsive';
import {spacing, fontSize as tokenFontSize} from '@/styles/designTokens';
import {readableAccentInk} from '@/styles/readableInk';
import {
  LEGACY_RED_LETTER_LIGHT,
  LEGACY_RED_LETTER_DARK,
} from '@/styles/readerThemes';
// Explicit .web specifier (not the bare '@lib/reading/redLetterText'):
// loadRedLetterSpans is web-only and does not exist in redLetterText.ts
// (native) — tsc has no platform awareness and resolves a bare specifier to
// the native file regardless of this file's own .web.tsx name, so importing
// it unsuffixed would fail type-checking.
import {
  getRedLetterSpans,
  mergeRedLetterSpans,
  loadRedLetterSpans,
  hasRedLetterData,
} from '@lib/reading/redLetterText.web';

/**
 * Web Bible reader (T21) — a dedicated, from-scratch screen, NOT a
 * Platform.OS-branched version of app/(tabs)/verse/[book]/[chapter].tsx.
 *
 * The native reader is deeply entangled with everything Victor's confirmed
 * v1 scope excludes (audio/immersive, favorites, notes, highlights, sync,
 * premium, cross-references, original languages, collections — ~20 contexts
 * and components). Retrofitting that file with conditionals would mean
 * either mounting all of those on web (defeating the point of the trimmed
 * provider tree in _layout.web.tsx) or leaving dead/hidden UI affordances
 * for features that Victor was explicit "no existen" on web. A dedicated
 * file only touches theme/i18n/bibleVersion/readerPrefs + bibleDB reads —
 * exactly what v1 needs: book/chapter navigation, verse text, theme, font
 * size, and a shareable per-chapter URL (Expo Router web gives the last one
 * for free from the route itself).
 */

export default function ChapterReaderWeb() {
  const router = useRouter();
  const {colors, isDark, mode, setThemeMode} = useTheme();
  const {t} = useLanguage();
  const {selectedVersion} = useBibleVersion();
  const {preferences, setFontSize} = useReaderPreferences();
  const params = useLocalSearchParams<{
    book: string;
    chapter: string;
    verse?: string;
  }>();
  const [readerPrefsVisible, setReaderPrefsVisible] = useState(false);
  // Same resolver the native reader uses (app/(tabs)/verse/[book]/[chapter].tsx)
  // — a reader typeface id always maps to a bundled `fontFamily` string, never
  // `undefined`. R9-751: on web only the ACTIVE family is loaded, and nothing
  // waits for it: _layout.web.tsx calls `loadFontFamily` fire-and-forget once
  // the preferences hydrate, and again whenever the family changes. Until
  // the face arrives the browser draws the verses in a fallback face and then
  // swaps it in. The loading lives in the layout, not here.
  const readerFontFamily = useMemo(
    () => resolveFontFamily(preferences.fontFamily),
    [preferences.fontFamily],
  );
  // Bold-weight family for the verse number — the bundled faces are static,
  // so `fontWeight: '700'` alone wouldn't bold them (same reasoning as the
  // native reader).
  const readerFontFamilyBold = useMemo(
    () => resolveFontFamilyBold(preferences.fontFamily),
    [preferences.fontFamily],
  );

  const rawBook = params.book;
  const book = typeof rawBook === 'string' ? rawBook : rawBook?.[0] || '';
  const rawChapter = params.chapter;
  const chapterParam =
    typeof rawChapter === 'string' ? rawChapter : rawChapter?.[0] || '1';
  const chapter = parseInt(chapterParam, 10) || 1;

  // R9-751 — the verse to arrive at (`?verse=16`, pushed by the quick jump in
  // app/(tabs)/bible.tsx). The web reader used to ignore it, so «Juan 3:16»
  // opened the chapter at the top. Like the native reader: once the target
  // verse reports its position, scroll it into view 120 px below the top.
  // Once per chapter load, like native's loadChapter: a later layout (A+/A-,
  // a font swap) never pulls the reader back, but a reload (a version
  // switch, the stored pick hydrating after a cold open) swaps the verses for
  // the loading text, which drops the scroll to the top, so it scrolls again
  // (the load effect below clears the mark).
  const rawVerse = params.verse;
  const verseParam = typeof rawVerse === 'string' ? rawVerse : rawVerse?.[0];
  const parsedVerse = parseInt(verseParam ?? '', 10);
  const targetVerse = parsedVerse >= 1 ? parsedVerse : null;
  const arrivalKey =
    targetVerse !== null ? `${book}|${chapter}|${targetVerse}` : null;
  const scrollViewRef = useRef<ScrollView>(null);
  const scrolledForRef = useRef<string | null>(null);
  const onVerseLayout = useCallback(
    (verse: number, y: number) => {
      if (verse !== targetVerse || arrivalKey === null) return;
      if (scrolledForRef.current === arrivalKey) return;
      scrolledForRef.current = arrivalKey;
      scrollViewRef.current?.scrollTo({
        y: Math.max(y - 120, 0),
        animated: true,
      });
    },
    [targetVerse, arrivalKey],
  );

  const bookInfo = getBookByName(book);
  const bookLang: 'es' | 'en' = selectedVersion.language === 'es' ? 'es' : 'en';
  const bookName = bookInfo
    ? bookLang === 'en'
      ? bookInfo.nameEn
      : bookInfo.name
    : book;

  const [verses, setVerses] = useState<BibleVerse[]>([]);
  // R9-150: which version the `verses` in state came from. Back from B to A
  // with B's pack still in flight, `redLetterLoadedFor` is still A, and the
  // first render (before the effect reloads A's verses) holds B's text.
  const [versesFor, setVersesFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Red-letter (Words of Christ) — gated on the user's toggle and on the
  // active version actually HAVING data, asked of the module rather than
  // hardcoded. This used to read `selectedVersion.id === 'WEB'`, which was
  // correct only while web shipped a single red-letter pack; now that
  // RVR1960 has one too, hardcoding it would keep the feature dead in
  // Spanish. Same source of truth the preferences sheet uses to enable or
  // grey out the switch, so the two can no longer disagree.
  const redLetterActive =
    preferences.redLetterWords && hasRedLetterData(selectedVersion.id);
  // R9-69: WHICH version has loaded, not merely THAT one has. This used to be
  // a boolean reset to false at the top of the effect below, and a reset
  // inside an effect lands one render too late: the effect runs after the
  // render that changed the version (and, in a browser, after that render has
  // painted), so the first render seeing the NEW version id still saw the OLD
  // `true` — and the OLD `verses`, because their reload is async too. Keying
  // `getRedLetterSpans` by version only covered that render while the new
  // version's pack had not been fetched yet; once the reader has switched
  // languages once it HAS been, and the lookup returned real offsets for
  // text from the other translation. Comparing against `selectedVersion.id`
  // is derived during render, so there is no stale window to be one render
  // behind on.
  const [redLetterLoadedFor, setRedLetterLoadedFor] = useState<string | null>(
    null,
  );
  const redLetterReady =
    redLetterActive &&
    redLetterLoadedFor === selectedVersion.id &&
    versesFor === selectedVersion.id;

  useEffect(() => {
    if (!redLetterActive) return;
    let cancelled = false;
    const versionId = selectedVersion.id;
    loadRedLetterSpans(versionId).then(() => {
      if (!cancelled) setRedLetterLoadedFor(versionId);
    });
    return () => {
      cancelled = true;
    };
  }, [redLetterActive, selectedVersion.id]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!bookInfo) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      // R9-751 — this load drops the verses (and the scroll) again.
      scrolledForRef.current = null;
      try {
        await bibleDB.initialize();
        const versionId = selectedVersion.id;
        const result = await bibleDB.getChapter(
          bookInfo.id,
          chapter,
          versionId,
        );
        if (!cancelled) {
          setVerses(result);
          setVersesFor(versionId);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [bookInfo, chapter, selectedVersion.id]);

  const goToChapter = useCallback(
    (target: number) => {
      if (!bookInfo || target < 1 || target > bookInfo.chapters) return;
      router.push(`/verse/${book}/${target}` as never);
    },
    [router, book, bookInfo],
  );

  const toggleDarkMode = useCallback(() => {
    setThemeMode(mode === 'dark' ? 'light' : 'dark');
  }, [mode, setThemeMode]);

  if (!bookInfo) {
    return (
      <View style={[styles.center, {backgroundColor: colors.background}]}>
        <Text style={{color: colors.text}}>
          {t.bible.couldNotFind}: "{book}"
        </Text>
      </View>
    );
  }

  return (
    <>
      <Stack.Screen options={{headerShown: false}} />
      <View style={[styles.container, {backgroundColor: colors.background}]}>
        <View style={[styles.header, {borderBottomColor: colors.glassBorder}]}>
          <TouchableOpacity
            onPress={() => router.push(`/chapter/${book}` as never)}
            accessibilityRole="button"
            accessibilityLabel={t.bible.back}
            style={styles.headerButton}>
            <Ionicons name="arrow-back" size={22} color={colors.text} />
          </TouchableOpacity>

          <Text
            style={[styles.headerTitle, {color: colors.text}]}
            numberOfLines={1}>
            {bookName} {chapter}
          </Text>

          <View style={styles.headerActions}>
            <TouchableOpacity
              onPress={() =>
                setFontSize(
                  Math.max(
                    READER_FONT_SIZE_MIN,
                    preferences.fontSize - READER_FONT_SIZE_STEP,
                  ),
                )
              }
              accessibilityRole="button"
              accessibilityLabel="A-"
              style={styles.headerButton}>
              <Text style={[styles.fontSizeButtonText, {color: colors.text}]}>
                A-
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() =>
                setFontSize(
                  Math.min(
                    READER_FONT_SIZE_MAX,
                    preferences.fontSize + READER_FONT_SIZE_STEP,
                  ),
                )
              }
              accessibilityRole="button"
              accessibilityLabel="A+"
              style={styles.headerButton}>
              <Text style={[styles.fontSizeButtonText, {color: colors.text}]}>
                A+
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setReaderPrefsVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={t.readerPrefs.openLabel}
              style={styles.headerButton}>
              <Ionicons name="text-outline" size={20} color={colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={toggleDarkMode}
              accessibilityRole="button"
              accessibilityLabel={t.settings.theme}
              style={styles.headerButton}>
              <Ionicons
                name={isDark ? 'sunny-outline' : 'moon-outline'}
                size={20}
                color={colors.text}
              />
            </TouchableOpacity>
          </View>
        </View>

        <ScrollView
          ref={scrollViewRef}
          contentContainerStyle={[
            styles.scrollContent,
            centeredMaxWidth(READER_MAX_WIDTH),
          ]}>
          {loading ? (
            <Text style={{color: colors.textSecondary}}>{t.loading}</Text>
          ) : loadError ? (
            <Text style={{color: colors.error ?? '#c0392b'}}>{loadError}</Text>
          ) : verses.length === 0 ? (
            <Text style={{color: colors.textSecondary}}>
              {t.bible.couldNotLoadChapters}
            </Text>
          ) : (
            verses.map(v => {
              // Red-letter (Words of Christ): gated on redLetterReady, which
              // is true only once the pack that finished loading is the one
              // the screen is currently showing. Before then (or when the
              // toggle/version don't qualify) this falls through to the plain
              // {v.text} below, identical to pre-red-letter behavior — which
              // is also what a version switch falls back to for the render or
              // two it takes the new pack and the new verses to land.
              const spans = redLetterReady
                ? getRedLetterSpans(
                    selectedVersion.id,
                    bookInfo.id,
                    chapter,
                    v.verse,
                  )
                : undefined;
              // No reference-linkification on this screen, so the whole
              // verse is one implicit plain (ref-less) segment for
              // mergeRedLetterSpans to split on the red-letter span
              // boundaries — an empty linkSegments array would make it
              // return no runs at all (see redLetterText.ts), erasing the
              // verse text.
              const runs: {text: string; isRedLetter: boolean}[] | null =
                spans && spans.length > 0
                  ? mergeRedLetterSpans(v.text, [{text: v.text}], spans)
                  : null;
              return (
                <Text
                  key={v.verse}
                  testID={`web-verse-text-${v.verse}`}
                  onLayout={e => onVerseLayout(v.verse, e.nativeEvent.layout.y)}
                  style={[
                    styles.verseText,
                    {
                      color: colors.text,
                      fontSize: preferences.fontSize,
                      fontFamily: readerFontFamily,
                      lineHeight:
                        preferences.fontSize * preferences.lineHeightMultiplier,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.verseNumber,
                      {
                        // R9-756 vecino: the native reader's accent ink.
                        color: readableAccentInk(colors, colors.background),
                        fontFamily: readerFontFamilyBold,
                      },
                    ]}>
                    {v.verse}{' '}
                  </Text>
                  {runs
                    ? runs.map((run, i) => (
                        <Text
                          key={i}
                          style={{
                            color: run.isRedLetter
                              ? isDark
                                ? LEGACY_RED_LETTER_DARK
                                : LEGACY_RED_LETTER_LIGHT
                              : colors.text,
                          }}>
                          {run.text}
                        </Text>
                      ))
                    : v.text}
                </Text>
              );
            })
          )}

          <View style={styles.navRow}>
            <TouchableOpacity
              disabled={chapter <= 1}
              onPress={() => goToChapter(chapter - 1)}
              accessibilityRole="button"
              accessibilityLabel={t.previous}
              style={[
                styles.navButton,
                {borderColor: colors.glassBorder},
                chapter <= 1 && styles.navButtonDisabled,
              ]}>
              <Ionicons name="chevron-back" size={18} color={colors.text} />
              <Text style={{color: colors.text}}>{t.previous}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              disabled={chapter >= bookInfo.chapters}
              onPress={() => goToChapter(chapter + 1)}
              accessibilityRole="button"
              accessibilityLabel={t.next}
              style={[
                styles.navButton,
                {borderColor: colors.glassBorder},
                chapter >= bookInfo.chapters && styles.navButtonDisabled,
              ]}>
              <Text style={{color: colors.text}}>{t.next}</Text>
              <Ionicons name="chevron-forward" size={18} color={colors.text} />
            </TouchableOpacity>
          </View>
        </ScrollView>

        {/* `context="reader"` (the default) keeps every section shown here,
            same as before the dictionary entry screen started reusing this
            sheet — explicit for clarity at this call site. */}
        <ReaderPreferencesSheet
          visible={readerPrefsVisible}
          onClose={() => setReaderPrefsVisible(false)}
          context="reader"
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  center: {flex: 1, justifyContent: 'center', alignItems: 'center'},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 20,
    paddingBottom: 14,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerButton: {padding: 8},
  headerTitle: {flex: 1, fontSize: 18, fontWeight: '700'},
  headerActions: {flexDirection: 'row', alignItems: 'center'},
  fontSizeButtonText: {fontSize: tokenFontSize.sm, fontWeight: '700'},
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing['2xl'],
  },
  verseText: {marginBottom: spacing.sm},
  verseNumber: {fontWeight: '700'},
  navRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: spacing.xl,
  },
  navButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
  },
  navButtonDisabled: {opacity: 0.35},
});
