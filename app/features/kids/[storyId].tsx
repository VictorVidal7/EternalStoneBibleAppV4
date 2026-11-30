/**
 * 🧒 KIDS STORY — one Bible story for kids: scenes → a 3-question quiz →
 * "Para enseñar" (Item 4, Tanda 1 of the kids/family mode).
 *
 * A simple state machine (`scenes` → `quiz` → `done`) walks one scene at a
 * time: a $0 SVG+emoji illustration ([[KidsSceneCanvas]]), an adapted
 * paragraph, an optional "Escuchar" read-aloud (expo-speech, mirroring the
 * narrated-walkthrough pattern from journeys/prophecies but for a single
 * scene — no auto-advance chain, since a young reader sets their own pace),
 * and a collapsible "Ver el versículo" that resolves the scene's real verse
 * text from SQLite. After the last scene, [[KidsQuizPanel]] asks 3
 * fact-based questions; on finish, the "done" stage shows the score,
 * unlocks the kids SPECIAL achievements when earned, and offers a
 * collapsible "Para enseñar" panel (context + open discussion questions —
 * no prescribed wording, same theological care as [[scripturePrayers]]).
 *
 * Reached from the kids hub `/features/kids`.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {useEffect, useMemo, useRef, useState} from 'react';
import {
  View,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import {Stack, useRouter, useLocalSearchParams} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {LinearGradient} from 'expo-linear-gradient';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '@hooks/useTheme';
import {centeredMaxWidth} from '@/styles/responsive';
import {useLanguage} from '@hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {useServices} from '@context/ServicesContext';
import {useToast} from '@context/ToastContext';
import {useNarratedWalkthrough} from '@hooks/useNarratedWalkthrough';
import {resolveSpeechLanguage} from '@/lib/speech/narration';
import {haptics} from '@lib/haptics';
import {AppText} from '@components/ui/AppText';
import bibleDB from '@lib/database';
import {getBookByName} from '@/constants/bible';
import {parseChristRef} from '@/features/study/christConnections';
import {KidsSceneCanvas} from '@components/kids/KidsSceneCanvas';
import {KidsQuizPanel} from '@components/kids/KidsQuizPanel';
import {
  KIDS_STORIES,
  KIDS_STORY_PALETTE,
  formatKidsSceneRefLabel,
  getKidsStory,
  kidsRefForVersion,
} from '@/features/kids/kidsStories';
import {
  markKidsSceneSeen,
  recordKidsQuizScore,
  markKidsStoryCompleted,
  hasSeenListenAllHint,
  markListenAllHintSeen,
} from '@/features/kids/kidsProgress';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
} from '@/styles/designTokens';

type Stage = 'scenes' | 'quiz' | 'done';

interface KidsStoryText {
  title: string;
  subtitle: string;
  refLabel: string;
  teachContext: string;
  teachQuestions: string[];
  scenes: Record<string, {text: string}>;
}

/** The verses of a scene as read from the Bible DB, and their reference. */
interface SceneVerses {
  /** e.g. "Mateo 27:59-60" — names only the verses in `verses`. */
  label: string;
  /** `number` is '' for a single verse (the label already says which). */
  verses: {key: string; number: string; text: string}[];
}

export default function KidsStoryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const {colors, gradient, highContrast} = useTheme();
  const {t, language} = useLanguage();
  const {selectedVersion} = useBibleVersion();
  const {achievementService, notifyAchievements} = useServices();
  const toast = useToast();
  const tk = t.kids;

  const params = useLocalSearchParams<{storyId?: string}>();
  const story = getKidsStory(params.storyId ?? '') ?? KIDS_STORIES[0];
  const storyId = story.id;
  const accent = KIDS_STORY_PALETTE[storyId].accent;
  const storyText = (tk.stories as Record<string, KidsStoryText>)[storyId];

  const [stage, setStage] = useState<Stage>('scenes');
  const [sceneIndex, setSceneIndex] = useState(0);
  const [showVerse, setShowVerse] = useState(false);
  // R9-489 — what «Ver el versículo» shows: every verse the scene anchors
  // (not just the first), with its reference. `undefined` = not looked up
  // yet, `null` = nothing found.
  const [sceneVerses, setSceneVerses] = useState<
    SceneVerses | null | undefined
  >(undefined);
  const [quizScore, setQuizScore] = useState(0);
  const [teachOpen, setTeachOpen] = useState(false);

  const scene = story.scenes[sceneIndex];
  const sceneText = storyText?.scenes?.[scene.id]?.text ?? '';
  const isLastScene = sceneIndex === story.scenes.length - 1;

  useEffect(() => {
    void markKidsSceneSeen(storyId, sceneIndex);
  }, [storyId, sceneIndex]);

  // R9-493 — the verse lookup of a scene can land after «Siguiente»: each
  // lookup has its run id, and changing scene disowns the one in flight.
  const verseRunRef = useRef(0);
  useEffect(() => {
    verseRunRef.current++;
    setShowVerse(false);
    setSceneVerses(undefined);
  }, [sceneIndex, storyId]);

  // One-time, discreet hint explaining "Escuchar todo" — shown once ever
  // (device-wide flag, not per-story), a moment after the screen settles so
  // it doesn't compete with the initial scene render.
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void hasSeenListenAllHint().then(seen => {
      if (seen || !active) return;
      void markListenAllHintSeen();
      timer = setTimeout(() => {
        // This hint's copy runs long (~85 chars in Spanish) — the toast's
        // default 2-line cap silently truncated it (Victor caught this on a
        // real device). 4 lines + a longer duration so it's fully readable.
        if (active) toast.info(tk.listenAllHint, 6000, 4);
      }, 900);
    });
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  // "Escuchar" (single scene) + "Escuchar todo" (auto-advancing tour) — both
  // powered by the shared narration engine ([[useNarratedWalkthrough]],
  // Tanda 3). Scene text is already in memory (no DB fetch), so `segments`
  // is always ready. Reaching the last scene stops the tour without opening
  // the quiz automatically — "Comenzar el reto" stays a deliberate tap.
  const segments = useMemo(() => (sceneText ? [sceneText] : []), [sceneText]);
  const {
    speaking,
    walkthroughActive,
    toggle: toggleListenAllTour,
    speakOnce,
    stop: stopReadAloud,
  } = useNarratedWalkthrough({
    total: story.scenes.length,
    index: sceneIndex,
    setIndex: setSceneIndex,
    segments,
    getLanguage: () => resolveSpeechLanguage(language),
    rate: 0.9,
  });
  // `speaking` is shared by both segments (it's also true while the "Escuchar
  // todo" tour narrates a scene) — only treat the "Escuchar" segment as
  // active for a standalone, non-tour narration, since the tour's own
  // segment already owns the "Detener" affordance while it runs.
  const listenActive = speaking && !walkthroughActive;

  const canvasW = Math.min(width - spacing.lg * 2, 480);
  const headerGradient: readonly [string, string, ...string[]] = highContrast
    ? (gradient.headerColors as readonly [string, string, ...string[]])
    : [accent, colors.primaryDark];

  // A deep link straight into this screen leaves no back-stack entry, so
  // router.back() would throw a "GO_BACK not handled" navigation error.
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/features/kids' as never);
  };

  const toggleListen = () => {
    haptics.tap();
    speakOnce();
  };

  const toggleListenAll = () => {
    haptics.tap();
    toggleListenAllTour();
  };

  const toggleVerse = () => {
    haptics.tap();
    if (showVerse) {
      setShowVerse(false);
      return;
    }
    setShowVerse(true);
    if (sceneVerses !== undefined) return;
    const versionId = selectedVersion.id;
    // R9-489 — the whole scene, not `refs[0]`: a first verse alone often
    // stops mid-sentence, and what the scene tells may be in the next one.
    const wanted = scene.refs.flatMap(sceneRef => {
      // R9-503 — the number this version gives that verse (RV1909, Jonah).
      const ref = kidsRefForVersion(sceneRef, versionId);
      const parsed = parseChristRef(ref);
      const book = parsed ? getBookByName(parsed.book) : null;
      return parsed && book ? [{ref, parsed, book}] : [];
    });
    if (wanted.length === 0) {
      setSceneVerses(null);
      return;
    }
    // The reference is written in the language of the text it labels.
    const textLang = selectedVersion.language === 'es' ? 'es' : 'en';
    const runId = ++verseRunRef.current;
    const isStale = () => verseRunRef.current !== runId;
    void (async () => {
      try {
        await bibleDB.initialize();
        const rows = await Promise.all(
          wanted.map(({parsed, book}) =>
            bibleDB
              .getVerse(book.id, parsed.chapter, parsed.verse, versionId)
              .catch(() => null),
          ),
        );
        if (isStale()) return;
        // Only what the version has: the label names these and no other.
        const found = wanted.flatMap((w, i) => {
          const text = rows[i]?.text;
          return text ? [{...w, text}] : [];
        });
        if (found.length === 0) {
          setSceneVerses(null);
          return;
        }
        const oneChapter = found.every(
          f => f.parsed.chapter === found[0].parsed.chapter,
        );
        setSceneVerses({
          label: formatKidsSceneRefLabel(
            found.map(f => f.ref),
            textLang,
          ),
          verses: found.map(f => ({
            key: f.ref,
            number:
              found.length === 1
                ? ''
                : oneChapter
                  ? `${f.parsed.verse}`
                  : `${f.parsed.chapter}:${f.parsed.verse}`,
            text: f.text,
          })),
        });
      } catch {
        if (isStale()) return;
        setSceneVerses(null);
      }
    })();
  };

  const nextScene = () => {
    haptics.tap();
    if (isLastScene) {
      // sceneIndex doesn't change here, so the hook's own manual-nav effect
      // won't fire to stop an in-progress tour/one-shot narration — stop
      // explicitly before leaving the scenes stage.
      stopReadAloud();
      setStage('quiz');
      return;
    }
    setSceneIndex(i => i + 1);
  };

  const prevScene = () => {
    haptics.tap();
    setSceneIndex(i => Math.max(0, i - 1));
  };

  const handleQuizFinish = (correct: number) => {
    setQuizScore(correct);
    void (async () => {
      await recordKidsQuizScore(storyId, correct);
      const progress = await markKidsStoryCompleted(storyId);
      setStage('done');
      if (!achievementService) return;
      const unlocked = [];
      if (progress.storiesCompleted.length === 1) {
        unlocked.push(
          ...(await achievementService.trackKidsFirstStoryComplete()),
        );
      }
      if (progress.storiesCompleted.length === KIDS_STORIES.length) {
        unlocked.push(
          ...(await achievementService.trackKidsAllStoriesComplete()),
        );
      }
      if (unlocked.length > 0) notifyAchievements(unlocked);
    })();
  };

  const openInReader = () => {
    haptics.tap();
    const parsed = parseChristRef(story.scenes[0].refs[0]);
    const book = parsed ? getBookByName(parsed.book) : null;
    if (!parsed || !book) return;
    const display = selectedVersion.language === 'es' ? book.name : book.nameEn;
    router.push(
      `/verse/${display}/${parsed.chapter}?verse=${parsed.verse}` as never,
    );
  };

  if (!storyText) return null;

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
            onPress={goBack}
            accessibilityRole="button"
            accessibilityLabel={t.bible.back}>
            <Ionicons name="arrow-back" size={24} color={staticColors.white} />
          </TouchableOpacity>
          <AppText scaleRole="compact" style={styles.headerLabel}>
            {storyText.subtitle}
          </AppText>
          <AppText scaleRole="display" style={styles.headerTitle}>
            {storyText.title}
          </AppText>
          {stage === 'scenes' && (
            <AppText scaleRole="compact" style={styles.headerProgress}>
              {tk.sceneOf
                .replace('{{n}}', String(sceneIndex + 1))
                .replace('{{total}}', String(story.scenes.length))}
            </AppText>
          )}
        </LinearGradient>

        <ScrollView
          contentContainerStyle={[
            styles.content,
            {paddingBottom: insets.bottom + spacing['2xl']},
            centeredMaxWidth(),
          ]}
          showsVerticalScrollIndicator={false}>
          {stage === 'scenes' && (
            <>
              <KidsSceneCanvas
                art={scene.art}
                width={canvasW}
                accessibilityLabel={sceneText}
              />
              <AppText style={[styles.sceneText, {color: colors.text}]}>
                {sceneText}
              </AppText>

              <View style={styles.listenRow}>
                <View
                  style={[
                    styles.segmentedControl,
                    {borderColor: accent + '55'},
                  ]}>
                  <TouchableOpacity
                    style={[
                      styles.segment,
                      listenActive && {backgroundColor: accent},
                    ]}
                    onPress={toggleListen}
                    disabled={walkthroughActive}
                    accessibilityRole="button"
                    accessibilityState={{disabled: walkthroughActive}}
                    accessibilityLabel={
                      listenActive ? tk.stopListening : tk.listen
                    }>
                    <Ionicons
                      name={listenActive ? 'stop-circle' : 'volume-high'}
                      size={18}
                      color={
                        listenActive
                          ? staticColors.white
                          : walkthroughActive
                            ? colors.textTertiary
                            : accent
                      }
                    />
                    <AppText
                      scaleRole="compact"
                      style={[
                        styles.segmentText,
                        {
                          color: listenActive
                            ? staticColors.white
                            : walkthroughActive
                              ? colors.textTertiary
                              : accent,
                        },
                      ]}>
                      {listenActive ? tk.stopListening : tk.listen}
                    </AppText>
                  </TouchableOpacity>
                  <View
                    style={[
                      styles.segmentDivider,
                      {backgroundColor: accent + '33'},
                    ]}
                  />
                  <TouchableOpacity
                    style={[
                      styles.segment,
                      walkthroughActive && {backgroundColor: accent},
                    ]}
                    onPress={toggleListenAll}
                    accessibilityRole="button"
                    accessibilityLabel={
                      walkthroughActive ? tk.stopListening : tk.listenAll
                    }>
                    <Ionicons
                      name={walkthroughActive ? 'stop-circle' : 'play-circle'}
                      size={18}
                      color={walkthroughActive ? staticColors.white : accent}
                    />
                    <AppText
                      scaleRole="compact"
                      style={[
                        styles.segmentText,
                        {
                          color: walkthroughActive
                            ? staticColors.white
                            : accent,
                        },
                      ]}>
                      {walkthroughActive ? tk.stopListening : tk.listenAll}
                    </AppText>
                  </TouchableOpacity>
                </View>
              </View>

              <TouchableOpacity
                style={[styles.actionBtn, {borderColor: accent + '55'}]}
                onPress={toggleVerse}
                accessibilityRole="button"
                accessibilityLabel={showVerse ? tk.hideVerse : tk.showVerse}>
                <Ionicons name="book-outline" size={18} color={accent} />
                <AppText
                  scaleRole="compact"
                  style={[styles.actionText, {color: accent}]}>
                  {showVerse ? tk.hideVerse : tk.showVerse}
                </AppText>
              </TouchableOpacity>

              {showVerse && (
                <View style={[styles.verseBox, {borderColor: colors.border}]}>
                  {sceneVerses === undefined ? (
                    <ActivityIndicator color={accent} />
                  ) : sceneVerses === null ? (
                    <AppText style={[styles.verseText, {color: colors.text}]}>
                      {tk.missingVerse}
                    </AppText>
                  ) : (
                    <>
                      <AppText
                        scaleRole="compact"
                        style={[
                          styles.verseRef,
                          {color: colors.textSecondary},
                        ]}>
                        {sceneVerses.label}
                      </AppText>
                      {sceneVerses.verses.map(v => (
                        <View key={v.key} style={styles.verseRow}>
                          {v.number !== '' && (
                            <AppText
                              scaleRole="compact"
                              style={[
                                styles.verseNumber,
                                {color: colors.textSecondary},
                              ]}>
                              {v.number}
                            </AppText>
                          )}
                          <AppText
                            style={[
                              styles.verseText,
                              styles.verseRowText,
                              {color: colors.text},
                            ]}>
                            {v.text}
                          </AppText>
                        </View>
                      ))}
                    </>
                  )}
                </View>
              )}

              <View style={styles.navRow}>
                <TouchableOpacity
                  style={[
                    styles.navBtn,
                    {borderColor: colors.border},
                    sceneIndex === 0 && styles.navBtnDisabled,
                  ]}
                  onPress={prevScene}
                  disabled={sceneIndex === 0}
                  accessibilityRole="button"
                  accessibilityState={{disabled: sceneIndex === 0}}
                  accessibilityLabel={tk.previous}>
                  <AppText
                    style={[
                      styles.navBtnText,
                      {
                        color:
                          sceneIndex === 0 ? colors.textTertiary : colors.text,
                      },
                    ]}>
                    {tk.previous}
                  </AppText>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.navBtn,
                    styles.navBtnPrimary,
                    {backgroundColor: accent},
                  ]}
                  onPress={nextScene}
                  accessibilityRole="button"
                  accessibilityLabel={isLastScene ? tk.quiz.start : tk.next}>
                  <AppText
                    style={[styles.navBtnText, {color: staticColors.white}]}>
                    {isLastScene ? tk.quiz.start : tk.next}
                  </AppText>
                </TouchableOpacity>
              </View>
            </>
          )}

          {stage === 'quiz' && (
            <KidsQuizPanel story={story} onFinish={handleQuizFinish} />
          )}

          {stage === 'done' && (
            <View style={styles.doneWrap}>
              <AppText style={[styles.doneStars, {color: accent}]}>
                {'🏅'.repeat(quizScore) || '·'}
              </AppText>
              <AppText style={[styles.doneScore, {color: colors.text}]}>
                {tk.quiz.score
                  .replace('{{n}}', String(quizScore))
                  .replace('{{total}}', String(story.quiz.length))}
              </AppText>

              <TouchableOpacity
                style={[styles.teachToggle, {borderColor: accent + '55'}]}
                onPress={() => {
                  haptics.tap();
                  setTeachOpen(o => !o);
                }}
                accessibilityRole="button"
                accessibilityState={{expanded: teachOpen}}
                accessibilityLabel={tk.teach.title}>
                <Ionicons name="school-outline" size={18} color={accent} />
                <AppText style={[styles.teachToggleText, {color: accent}]}>
                  {tk.teach.title}
                </AppText>
                <Ionicons
                  name={teachOpen ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={accent}
                />
              </TouchableOpacity>

              {teachOpen && (
                <View style={[styles.teachBox, {borderColor: colors.border}]}>
                  <AppText
                    style={[styles.teachSectionTitle, {color: colors.text}]}>
                    {tk.teach.contextTitle}
                  </AppText>
                  <AppText
                    style={[styles.teachBody, {color: colors.textSecondary}]}>
                    {storyText.teachContext}
                  </AppText>

                  <AppText
                    style={[styles.teachSectionTitle, {color: colors.text}]}>
                    {tk.teach.talkTitle}
                  </AppText>
                  {storyText.teachQuestions.map((q, i) => (
                    <AppText
                      key={i}
                      style={[
                        styles.teachQuestion,
                        {color: colors.textSecondary},
                      ]}>
                      {`•  ${q}`}
                    </AppText>
                  ))}

                  <TouchableOpacity
                    style={[styles.readerChip, {borderColor: accent + '55'}]}
                    onPress={openInReader}
                    accessibilityRole="button"
                    accessibilityLabel={`${tk.teach.openInReader}: ${storyText.refLabel}`}>
                    <Ionicons name="book-outline" size={14} color={accent} />
                    <AppText
                      scaleRole="compact"
                      style={[styles.readerChipText, {color: accent}]}>
                      {tk.teach.openInReader} — {storyText.refLabel}
                    </AppText>
                  </TouchableOpacity>
                </View>
              )}

              <TouchableOpacity
                style={[
                  styles.navBtn,
                  styles.navBtnPrimary,
                  {backgroundColor: accent},
                ]}
                onPress={goBack}
                accessibilityRole="button"
                accessibilityLabel={tk.title}>
                <AppText
                  style={[styles.navBtnText, {color: staticColors.white}]}>
                  {tk.title}
                </AppText>
              </TouchableOpacity>
            </View>
          )}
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
  backButton: {width: 40, height: 40, justifyContent: 'center'},
  headerLabel: {
    color: staticColors.glassWhite95,
    fontSize: fontSizes.sm,
    fontWeight: '600',
    marginTop: spacing.xs,
  },
  headerTitle: {
    color: staticColors.white,
    fontSize: fontSizes['2xl'],
    fontWeight: '800',
  },
  headerProgress: {
    color: staticColors.glassWhite90,
    fontSize: fontSizes.sm,
    fontWeight: '700',
    marginTop: spacing.sm,
  },
  content: {padding: spacing.lg, gap: spacing.md, alignItems: 'center'},
  sceneText: {
    fontSize: fontSizes.md,
    lineHeight: fontSizes.md * 1.6,
    textAlign: 'center',
  },
  listenRow: {flexDirection: 'row', justifyContent: 'center'},
  segmentedControl: {
    flexDirection: 'row',
    borderRadius: borderRadius.full,
    borderWidth: 1,
    overflow: 'hidden',
  },
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.base,
    paddingVertical: spacing.sm,
    minHeight: 44,
  },
  segmentDivider: {width: StyleSheet.hairlineWidth},
  segmentText: {fontSize: fontSizes.sm, fontWeight: '700'},
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.base,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    minHeight: 44,
  },
  actionText: {fontSize: fontSizes.sm, fontWeight: '700'},
  verseBox: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    padding: spacing.base,
    gap: spacing.xs,
  },
  verseRef: {fontSize: fontSizes.sm, fontWeight: '700'},
  verseRow: {flexDirection: 'row', gap: spacing.sm},
  verseNumber: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
    lineHeight: fontSizes.md * 1.5,
  },
  verseRowText: {flex: 1},
  verseText: {fontSize: fontSizes.md, lineHeight: fontSizes.md * 1.5},
  navRow: {
    flexDirection: 'row',
    alignSelf: 'stretch',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  navBtn: {
    flex: 1,
    minHeight: 52,
    borderRadius: borderRadius.full,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
  },
  navBtnPrimary: {borderWidth: 0},
  navBtnDisabled: {opacity: 0.4},
  navBtnText: {fontSize: fontSizes.md, fontWeight: '800'},
  doneWrap: {alignSelf: 'stretch', alignItems: 'center', gap: spacing.md},
  doneStars: {fontSize: fontSizes['3xl']},
  doneScore: {fontSize: fontSizes.lg, fontWeight: '800'},
  teachToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.base,
    borderRadius: borderRadius.full,
    borderWidth: 1,
  },
  teachToggleText: {fontSize: fontSizes.md, fontWeight: '700'},
  teachBox: {
    alignSelf: 'stretch',
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    padding: spacing.base,
    gap: spacing.sm,
  },
  teachSectionTitle: {
    fontSize: fontSizes.sm,
    fontWeight: '800',
    marginTop: spacing.xs,
  },
  teachBody: {fontSize: fontSizes.sm, lineHeight: fontSizes.sm * 1.5},
  teachQuestion: {fontSize: fontSizes.sm, lineHeight: fontSizes.sm * 1.5},
  readerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    marginTop: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: borderRadius.full,
    borderWidth: 1,
  },
  readerChipText: {fontSize: fontSizes.xs, fontWeight: '700'},
});
