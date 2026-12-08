/**
 * 🙏 SCRIPTURE PRAYER WALKTHROUGH — one passage, verse by verse.
 *
 * Walks the reader through one passage from [[scripturePrayers]] one verse
 * at a time: the verse text (in the reader's selected Bible version) and an
 * OPTIONAL blank field to write a personal prayer response — nothing
 * suggested, nothing prescribed (see the hub's disclaimer). On finishing, if
 * anything was written, offers to save it as one entry in the prayer
 * journal via [[usePrayerJournal]].
 *
 * Deliberately spare compared to the rest of the app's guided walkthroughs:
 * no progress badges, no favorites, no achievements, no watermark — this is
 * prayer, not a collection to complete.
 *
 * Reached from the hub `/features/prayer/scripture`.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import React, {useMemo, useState} from 'react';
import {
  View,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import {Stack, useRouter, useLocalSearchParams} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {LinearGradient} from 'expo-linear-gradient';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '@hooks/useTheme';
import {ThemedStatusBar} from '@components/ThemedStatusBar';
import {centeredMaxWidth} from '@/styles/responsive';
import {useLanguage} from '@hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {useBackHandlerStep} from '@hooks/useBackHandlerStep';
import {useToast} from '@context/ToastContext';
import {usePrayerJournal} from '@hooks/usePrayerJournal';
import {recordTodayPrayer} from '@/features/prayer/prayerLogStore';
import {getPrayerRequests} from '@/features/prayer/prayerStore';
import {haptics} from '@lib/haptics';
import {AppText} from '@components/ui/AppText';
import {ConfirmDialog} from '@components/ui/ConfirmDialog';
import bibleDB from '@lib/database';
import {getBookByName} from '@/constants/bible';
import {parseChristRef} from '@/features/study/christConnections';
import {
  getScripturePrayerById,
  prayerRefsForVersion,
} from '@/features/prayer/scripturePrayers';
import {
  PRAYER_DETAIL_MAX,
  splitPrayerDetail,
  type PrayerRequest,
} from '@/features/prayer/prayer';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
} from '@/styles/designTokens';

type LoadStatus = 'loading' | 'ready' | 'error';

/** Room left in one journal entry after the longest reference prefix
 *  («1 Tesalonicenses 3:13: »). */
const VERSE_PRAYER_MAX = PRAYER_DETAIL_MAX - 40;

// R9-847 — one walk per passage: if `passageId` changes with the screen
// mounted, the key mounts a fresh walk, so A's prayers, step and journal
// entries never carry over to B (a save in flight lands on the old one).
export default function ScripturePrayerWalkRoute() {
  const {passageId} = useLocalSearchParams<{passageId?: string}>();
  return <ScripturePrayerWalkScreen key={passageId ?? ''} />;
}

function ScripturePrayerWalkScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {colors, gradient, highContrast} = useTheme();
  const {t} = useLanguage();
  const {selectedVersion} = useBibleVersion();
  const toast = useToast();
  const {
    add: addToJournal,
    edit: editJournal,
    remove: removeFromJournal,
  } = usePrayerJournal();
  const ts = t.scripturePrayer;
  const params = useLocalSearchParams<{passageId?: string}>();
  const passage = getScripturePrayerById(params.passageId ?? '');
  const passageMeta = (
    ts.passages as Record<string, {title: string; context: string}>
  )[params.passageId ?? ''];

  const total = passage?.refs.length ?? 0;
  // -1 = intro (context note), 0..total-1 = a verse, total = finished.
  const [phase, setPhase] = useState(-1);
  const [status, setStatus] = useState<LoadStatus>('ready');
  const [verseText, setVerseText] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);
  // R9-501 — what is already in the journal, per verse (trimmed). The save
  // button depends on what is NOT in there yet, so a prayer written after
  // saving can still be saved.
  const [savedNotes, setSavedNotes] = useState<Record<number, string>>({});
  // The journal entries this visit wrote (one per part): saving again updates
  // them instead of adding a duplicate.
  const [savedEntries, setSavedEntries] = useState<PrayerRequest[]>([]);
  // R9-500 — asks before the header arrow drops what is not yet saved.
  const [confirmLeave, setConfirmLeave] = useState(false);

  const localizedRef = useMemo(
    () => (ref: string) => {
      const parsed = parseChristRef(ref);
      if (!parsed) return null;
      const book = getBookByName(parsed.book);
      if (!book) return null;
      const display =
        selectedVersion.language === 'es' ? book.name : book.nameEn;
      return {
        display,
        reference: `${display} ${parsed.chapter}:${parsed.verse}`,
        bookId: book.id,
        chapter: parsed.chapter,
        verse: parsed.verse,
      };
    },
    [selectedVersion.language],
  );

  React.useEffect(() => {
    if (!passage) return;
    // R9-503 — each step asks the selected version for its own number of the
    // verse prayed (RV1909: Jonah's prayer is its 2:2-10).
    const ref =
      phase >= 0 && phase < total
        ? prayerRefsForVersion(passage, selectedVersion.id)[phase]
        : null;
    if (!ref) return;
    let cancelled = false;
    setStatus('loading');
    void (async () => {
      try {
        await bibleDB.initialize();
        const info = localizedRef(ref);
        if (!info) {
          if (!cancelled) {
            setVerseText(null);
            setReference(ref);
            setStatus('ready');
          }
          return;
        }
        const row = await bibleDB
          .getVerse(info.bookId, info.chapter, info.verse, selectedVersion.id)
          .catch(() => null);
        if (cancelled) return;
        setVerseText(row?.text ?? null);
        setReference(info.reference);
        setStatus('ready');
      } catch {
        if (!cancelled) setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, total, passage, selectedVersion.id, localizedRef]);

  // Stamp today's prayer the moment the walk completes (device-local, once).
  React.useEffect(() => {
    if (phase >= total && total > 0) {
      void recordTodayPrayer();
    }
  }, [phase, total]);

  const headerGradient: readonly [string, string, ...string[]] = highContrast
    ? (gradient.headerColors as readonly [string, string, ...string[]])
    : [colors.primary, colors.primaryDark];

  // R9-503 — the refs as the selected version numbers them (same count).
  const refs = passage ? prayerRefsForVersion(passage, selectedVersion.id) : [];
  const writtenNotes = Object.entries(notes)
    .filter(([, text]) => text.trim().length > 0)
    .map(([index, text]) => ({
      index: Number(index),
      ref: refs[Number(index)],
      text: text.trim(),
    }));
  const unsavedNotes = writtenNotes.filter(n => savedNotes[n.index] !== n.text);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/features/prayer/scripture' as never);
  };

  const go = (delta: number) => {
    haptics.tap();
    setPhase(p => Math.max(-1, Math.min(total, p + delta)));
  };

  // Hardware back: retreat one phase (the UI is forward-only, but back
  // should still step, not exit the whole prayer straight to whatever
  // route is behind it).
  // R9-830 — called before the unknown-passage return below, so the hook
  // count does not change if `passageId` changes with the screen mounted.
  // On the blank screen there is no step nor dialog to show: back leaves.
  useBackHandlerStep(() => {
    if (!passage || !passageMeta) return false;
    if (phase > -1) {
      setPhase(p => p - 1);
      return true;
    }
    if (unsavedNotes.length > 0) {
      setConfirmLeave(true);
      return true;
    }
    return false;
  });

  if (!passage || !passageMeta) {
    return (
      <View style={[styles.container, {backgroundColor: colors.background}]}>
        <ThemedStatusBar />
        <Stack.Screen options={{headerShown: false}} />
      </View>
    );
  }

  // R9-500 — the header arrow leaves the walk; with prayers not yet in the
  // journal it asks first (the system back retreats a verse instead).
  const requestExit = () => {
    if (unsavedNotes.length > 0) setConfirmLeave(true);
    else goBack();
  };

  const handleSave = async () => {
    if (saving || unsavedNotes.length === 0) return;
    setSaving(true);
    haptics.tap();
    // R9-498 — the journal keeps a request's detail to PRAYER_DETAIL_MAX
    // (1000) and cut the rest silently while this screen said «Guardado»: a
    // long psalm prayed verse by verse lost its last verses. Psalm 102 has 28
    // verses, so a cap on the boxes would leave ~19 characters a verse.
    // Instead the walk is saved as as many entries as it needs, split between
    // whole verses («Salmo 51 (1/2)», «(2/2)»).
    // B2 (R9-501) — saving again rewrites this visit's entries with every
    // verse saved so far (a verse cleared afterwards keeps its saved text), so
    // a corrected verse replaces the old one instead of adding a duplicate.
    const toSave = {...savedNotes};
    for (const n of writtenNotes) toSave[n.index] = n.text;
    const parts = splitPrayerDetail(
      Object.keys(toSave)
        .map(Number)
        .sort((a, b) => a - b)
        .map(index => {
          const ref = refs[index];
          return `${localizedRef(ref)?.reference ?? ref}: ${toSave[index]}`;
        }),
    );
    // Only an entry this screen wrote and nobody changed since is rewritten:
    // one deleted or edited in the journal meanwhile is left alone and the
    // walk is written anew.
    const inJournal = new Map((await getPrayerRequests()).map(r => [r.id, r]));
    const untouched = (mine?: PrayerRequest) => {
      const now = mine && inJournal.get(mine.id);
      return (
        !!now &&
        now.title === mine.title &&
        now.detail === mine.detail &&
        now.category === mine.category
      );
    };
    const ids: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const fields = {
        title:
          parts.length > 1
            ? `${passageMeta.title} (${i + 1}/${parts.length})`
            : passageMeta.title,
        detail: parts[i],
        category: 'supplication' as const,
      };
      const mine = savedEntries[i];
      if (untouched(mine)) {
        await editJournal(mine.id, fields);
        ids.push(mine.id);
      } else {
        ids.push(await addToJournal(fields));
      }
    }
    // Fewer parts than before: the leftover entries repeat verses now kept above.
    for (const mine of savedEntries.slice(parts.length)) {
      if (untouched(mine)) await removeFromJournal(mine.id);
    }
    // What this screen wrote, as the journal stored it (trimmed and capped).
    const written = new Map((await getPrayerRequests()).map(r => [r.id, r]));
    setSaving(false);
    setSavedEntries(ids.flatMap(id => written.get(id) ?? []));
    setSavedNotes(toSave);
    toast.success(ts.savedToast);
  };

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
            onPress={requestExit}
            accessibilityRole="button"
            accessibilityLabel={t.bible.back}>
            <Ionicons name="arrow-back" size={24} color={staticColors.white} />
          </TouchableOpacity>
          <AppText scaleRole="display" style={styles.headerTitle}>
            {passageMeta.title}
          </AppText>
          {phase >= 0 && phase < total && (
            <AppText scaleRole="compact" style={styles.headerProgress}>
              {ts.verseProgress
                .replace('{{n}}', String(phase + 1))
                .replace('{{total}}', String(total))}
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
          {phase === -1 && (
            <View style={styles.introBlock}>
              <Ionicons name="rose" size={44} color={colors.primary} />
              <AppText
                style={[styles.contextText, {color: colors.textSecondary}]}>
                {passageMeta.context}
              </AppText>
              <TouchableOpacity
                style={[styles.primaryBtn, {backgroundColor: colors.primary}]}
                onPress={() => go(1)}
                accessibilityRole="button"
                accessibilityLabel={ts.begin}>
                <AppText
                  style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                  {ts.begin}
                </AppText>
                <Ionicons
                  name="arrow-forward"
                  size={18}
                  color={colors.onPrimary}
                />
              </TouchableOpacity>
            </View>
          )}

          {phase >= 0 && phase < total && (
            <View style={styles.stepBlock}>
              {status === 'loading' ? (
                <View style={styles.centerState}>
                  <ActivityIndicator size="large" color={colors.primary} />
                </View>
              ) : (
                <>
                  <View
                    style={[
                      styles.verseCard,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.border,
                      },
                    ]}>
                    <AppText
                      scaleRole="compact"
                      style={[styles.verseRef, {color: colors.primary}]}>
                      {reference}
                    </AppText>
                    <AppText style={[styles.verseText, {color: colors.text}]}>
                      {verseText ?? ts.missingText}
                    </AppText>
                  </View>

                  <View>
                    <AppText
                      scaleRole="compact"
                      style={[
                        styles.inputLabel,
                        {color: colors.textSecondary},
                      ]}>
                      {ts.yourPrayerLabel}
                    </AppText>
                    <TextInput
                      value={notes[phase] ?? ''}
                      // One verse's prayer must fit one journal entry
                      // with its reference (R9-498): capped in JS too,
                      // since maxLength is only enforced natively.
                      maxLength={VERSE_PRAYER_MAX}
                      onChangeText={text =>
                        setNotes(prev => ({
                          ...prev,
                          [phase]: text.slice(0, VERSE_PRAYER_MAX),
                        }))
                      }
                      placeholder={ts.yourPrayerPlaceholder}
                      placeholderTextColor={colors.textTertiary}
                      multiline
                      style={[
                        styles.input,
                        {
                          color: colors.text,
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        },
                      ]}
                    />
                  </View>
                </>
              )}

              <View style={styles.navRow}>
                <TouchableOpacity
                  style={[styles.navBtn, {borderColor: colors.border}]}
                  onPress={() => go(-1)}
                  accessibilityRole="button"
                  accessibilityLabel={ts.prev}>
                  <Ionicons
                    name="arrow-back"
                    size={16}
                    color={colors.textSecondary}
                  />
                  <AppText
                    style={[styles.navBtnText, {color: colors.textSecondary}]}>
                    {ts.prev}
                  </AppText>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.navBtn,
                    styles.navBtnPrimary,
                    {backgroundColor: colors.primary},
                  ]}
                  onPress={() => go(1)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    phase === total - 1 ? ts.finish : ts.next
                  }>
                  <AppText
                    style={[styles.navBtnText, {color: colors.onPrimary}]}>
                    {phase === total - 1 ? ts.finish : ts.next}
                  </AppText>
                  <Ionicons
                    name={phase === total - 1 ? 'checkmark' : 'arrow-forward'}
                    size={16}
                    color={colors.onPrimary}
                  />
                </TouchableOpacity>
              </View>
            </View>
          )}

          {phase >= total && (
            <View style={styles.introBlock}>
              <Ionicons
                name="checkmark-circle"
                size={56}
                color={colors.primary}
              />
              <AppText
                scaleRole="display"
                style={[styles.finishedTitle, {color: colors.text}]}>
                {ts.finishedTitle}
              </AppText>
              <AppText
                style={[styles.introText, {color: colors.textSecondary}]}>
                {ts.finishedBody}
              </AppText>

              {unsavedNotes.length > 0 && (
                <>
                  <AppText
                    style={[styles.introText, {color: colors.textSecondary}]}>
                    {ts.saveJournalPrompt}
                  </AppText>
                  <TouchableOpacity
                    style={[
                      styles.primaryBtn,
                      {backgroundColor: colors.primary},
                    ]}
                    onPress={() => void handleSave()}
                    disabled={saving}
                    accessibilityRole="button"
                    accessibilityLabel={ts.saveJournalButton}>
                    {saving ? (
                      <ActivityIndicator color={colors.onPrimary} />
                    ) : (
                      <AppText
                        style={[
                          styles.primaryBtnText,
                          {color: colors.onPrimary},
                        ]}>
                        {ts.saveJournalButton}
                      </AppText>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={goBack}
                    accessibilityRole="button"
                    accessibilityLabel={ts.discardButton}>
                    <AppText
                      style={[
                        styles.discardText,
                        {color: colors.textTertiary},
                      ]}>
                      {ts.discardButton}
                    </AppText>
                  </TouchableOpacity>
                </>
              )}

              {unsavedNotes.length === 0 && (
                <TouchableOpacity
                  style={[styles.primaryBtn, {backgroundColor: colors.primary}]}
                  onPress={goBack}
                  accessibilityRole="button"
                  accessibilityLabel={ts.done}>
                  <AppText
                    style={[styles.primaryBtnText, {color: colors.onPrimary}]}>
                    {ts.done}
                  </AppText>
                </TouchableOpacity>
              )}
            </View>
          )}
        </ScrollView>

        <ConfirmDialog
          visible={confirmLeave}
          title={ts.leaveConfirmTitle}
          message={ts.leaveConfirmBody}
          confirmLabel={ts.leaveConfirmLeave}
          cancelLabel={ts.leaveConfirmStay}
          onConfirm={() => {
            setConfirmLeave(false);
            goBack();
          }}
          onCancel={() => setConfirmLeave(false)}
          destructive
        />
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
  headerTitle: {
    color: staticColors.white,
    fontSize: fontSizes['2xl'],
    fontWeight: '800',
    marginTop: spacing.sm,
  },
  headerProgress: {
    color: staticColors.glassWhite90,
    fontSize: fontSizes.sm,
    fontWeight: '600',
    marginTop: spacing.xs,
  },
  content: {padding: spacing.lg, gap: spacing.lg, alignItems: 'center'},
  introBlock: {
    alignItems: 'center',
    gap: spacing.lg,
    paddingTop: spacing.xl,
    paddingHorizontal: spacing.sm,
  },
  contextText: {
    fontSize: fontSizes.lg,
    lineHeight: fontSizes.lg * 1.5,
    textAlign: 'center',
  },
  introText: {
    fontSize: fontSizes.md,
    lineHeight: fontSizes.md * 1.5,
    textAlign: 'center',
  },
  finishedTitle: {fontSize: fontSizes['2xl'], fontWeight: '800'},
  discardText: {fontSize: fontSizes.sm, fontWeight: '600'},
  centerState: {alignItems: 'center', paddingVertical: spacing['2xl']},
  stepBlock: {alignSelf: 'stretch', gap: spacing.lg},
  verseCard: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  verseRef: {
    fontSize: fontSizes.sm,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  verseText: {fontSize: fontSizes.md, lineHeight: fontSizes.md * 1.55},
  inputLabel: {
    fontSize: fontSizes.sm,
    fontWeight: '700',
    marginBottom: spacing.xs,
  },
  input: {
    borderRadius: borderRadius.lg,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    fontSize: fontSizes.md,
    minHeight: 100,
    textAlignVertical: 'top',
  },
  navRow: {flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs},
  navBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.lg,
    borderWidth: 1,
  },
  navBtnPrimary: {borderWidth: 0},
  navBtnText: {fontSize: fontSizes.md, fontWeight: '700'},
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    borderRadius: borderRadius.lg,
    alignSelf: 'stretch',
  },
  primaryBtnText: {fontSize: fontSizes.md, fontWeight: '700'},
});
