/**
 * 🗓️ Devotional builder — bake a verse-a-day calendar to share (Sprint 110).
 *
 * The creator side of the last "juntos sin servidor" capability. Pick a verse
 * (plus an optional short note) for each of N consecutive days, set a start
 * date, and share ONE link: everyone who opens it sees the SAME verse for the
 * SAME calendar day, 100% offline, zero backend/cost. The whole calendar rides
 * in the link (see src/lib/together `makeCalBundle` / `encodeHttpsLink`); only
 * the verse REFERENCE travels, so each recipient reads it in their own version.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import {useEffect, useState} from 'react';
import {
  FlatList,
  Modal,
  ScrollView,
  Share,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {Stack, useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useDebouncedCallback} from 'use-debounce';

import {AppText as Text} from '@components/ui/AppText';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {useBibleVersion} from '@hooks/useBibleVersion';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {haptics} from '@lib/haptics';
import {centeredMaxWidth} from '@/styles/responsive';
import {focusTrapProps} from '@lib/a11y/focusTrap';
import bibleDB from '@lib/database';
import {logger} from '@lib/utils/logger';
import {
  subscribeBackupRestored,
  subscribeBackupRestoring,
} from '@lib/backup/restoreSignal';
import {BIBLE_BOOKS, getBookById} from '@/constants/bible';
import {
  addDaysISO,
  addSavedDevotional,
  CAL_NOTE_MAX,
  CAL_NOTES_TOTAL_MAX,
  calNotesDropped,
  DEVOTIONAL_DRAFT_KEY,
  DEVOTIONAL_SAVED_KEY,
  encodeHttpsLink,
  isDraftWorthSaving,
  makeCalBundle,
  MAX_CAL_DAYS,
  parseDevotionalDraft,
  parseSavedDevotionals,
  serializeDevotionalDraft,
  serializeSavedDevotionals,
  todayDateISO,
  type CalBundle,
  type DevotionalDraft,
  type SavedDevotional,
} from '@lib/together';
import {FeatureGuideModal} from '@components/FeatureGuideModal';
import {ThemedStatusBar} from '@components/ThemedStatusBar';
import {getFeatureGuideContent} from '@lib/onboarding/featureGuides';

interface DraftDay {
  bookId: number;
  chapter: number;
  verse: number;
  note: string;
}

const VERSE_FALLBACK_MAX = 176; // Psalm 119 — used until the DB count loads.

function formatDate(iso: string, language: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  try {
    return new Date(y, m - 1, d).toLocaleDateString(
      language === 'en' ? 'en-US' : 'es-ES',
      {weekday: 'long', day: 'numeric', month: 'long'},
    );
  } catch {
    return iso;
  }
}

/**
 * R9-284 — from the moment a backup is about to write until the re-read of
 * both keys lands, neither key is written (as the memory deck does,
 * R9-278): a write could run after the backup's `multiSet` and be read back
 * over what was restored, or (the Mesa has the turn) run before it and be
 * erased. A share meanwhile is kept and laid over the re-read list; the
 * draft follows R9-30 (a restored draft replaces the form; a file without
 * one gets what was typed or shared meanwhile). Outside React, so a screen
 * that closes in the window does not take what it held with it, and a
 * screen opened in the window joins the same hold and sees what is held.
 */
const devotionalHold: {
  on: boolean;
  shares: CalBundle[];
  // What the draft key is to get (the last autosave, or the removal after a
  // share), for a file without a draft.
  draft: DevotionalDraft | 'remove' | null;
  release: Promise<DevotionalRelease> | null;
  // Holds ended so far: a read queued across an end read what it replaced.
  ended: number;
} = {on: false, shares: [], draft: null, release: null, ended: 0};

/**
 * What the re-read decided: the list to show, and the draft every mounted
 * screen shows (a restored one, or the form held and written meanwhile).
 */
interface DevotionalRelease {
  saved: SavedDevotional[] | null;
  draft: DevotionalDraft | null;
  // `draft` is the form held, not a restored one.
  held: boolean;
}

// The draft key as this app last read (outside a hold) or wrote it: a
// re-read that finds it is not a restored draft (the file brought none).
// Not moved while a hold is on: a read then may already see the backup's.
let knownDraftRaw: string | null | undefined;

/** The draft key gets the form, or loses it if there is nothing to keep. */
function writeDraft(draft: DevotionalDraft): void {
  if (isDraftWorthSaving(draft)) {
    const raw = serializeDevotionalDraft(draft);
    knownDraftRaw = raw;
    AsyncStorage.setItem(DEVOTIONAL_DRAFT_KEY, raw).catch(() => undefined);
  } else {
    knownDraftRaw = null;
    AsyncStorage.removeItem(DEVOTIONAL_DRAFT_KEY).catch(() => undefined);
  }
}

/**
 * A mounted screen's `subscribeBackupRestoring` listener. One one-shot per
 * start notice ends the hold even if no screen is mounted at the end.
 */
function holdDevotional(): void {
  if (devotionalHold.on) return;
  devotionalHold.on = true;
  const off = subscribeBackupRestored(() => {
    off();
    void releaseDevotional();
  });
}

/**
 * R9-30 — a restore rewrote both keys behind the screen: re-read them. With
 * a hold on, lay what was held over what was read and write it. Every
 * restored listener calls it; the first call does the work and the others
 * share it. An unread key is not written over (what was held for it is
 * dropped).
 */
function releaseDevotional(): Promise<DevotionalRelease> {
  if (!devotionalHold.release) {
    devotionalHold.release = (async () => {
      const read = (key: string) =>
        AsyncStorage.getItem(key).then(
          raw => ({ok: true as const, raw}),
          () => ({ok: false as const, raw: null}),
        );
      const [saved, draftRead] = await Promise.all([
        read(DEVOTIONAL_SAVED_KEY),
        read(DEVOTIONAL_DRAFT_KEY),
      ]);
      const holding = devotionalHold.on;
      const shares = holding ? devotionalHold.shares : [];
      const skipped = holding ? devotionalHold.draft : null;
      devotionalHold.on = false;
      devotionalHold.shares = [];
      devotionalHold.draft = null;
      devotionalHold.release = null;
      if (holding) devotionalHold.ended += 1;
      const result: DevotionalRelease = {
        saved: null,
        draft: null,
        held: false,
      };
      if (saved.ok) {
        result.saved = shares.reduce(
          (list, bundle) => addSavedDevotional(list, bundle),
          parseSavedDevotionals(saved.raw),
        );
        if (shares.length > 0) {
          AsyncStorage.setItem(
            DEVOTIONAL_SAVED_KEY,
            serializeSavedDevotionals(result.saved),
          ).catch(() => undefined);
        }
      }
      if (draftRead.ok) {
        const raw = draftRead.raw;
        const restored =
          raw === knownDraftRaw ? null : parseDevotionalDraft(raw);
        if (restored) {
          knownDraftRaw = raw;
          result.draft = restored;
        } else if (skipped === 'remove') {
          knownDraftRaw = null;
          AsyncStorage.removeItem(DEVOTIONAL_DRAFT_KEY).catch(() => undefined);
        } else if (skipped) {
          writeDraft(skipped);
          // Two screens open (stacked): the other one shows it too, or its
          // next autosave writes its own form over what was typed here.
          if (isDraftWorthSaving(skipped)) {
            result.draft = skipped;
            result.held = true;
          }
        }
      }
      return result;
    })();
  }
  return devotionalHold.release;
}

export default function DevotionalBuilderScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {colors} = useTheme();
  const {t, language} = useLanguage();
  const db = t.devotionalBuilder;
  const toast = useToast();
  const {selectedVersion} = useBibleVersion();
  // Book names follow the READING version's language (RVR1960 → "Juan");
  // `language` is kept only for the date formatting.
  const bookNameLang: 'es' | 'en' =
    selectedVersion.language === 'es' ? 'es' : 'en';

  const today = todayDateISO();
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [days, setDays] = useState<DraftDay[]>([]);

  // Add-day modal state.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickBookId, setPickBookId] = useState<number | null>(null);
  const [chapter, setChapter] = useState(1);
  const [verse, setVerse] = useState(1);
  const [maxVerse, setMaxVerse] = useState(VERSE_FALLBACK_MAX);

  // Local persistence: the in-progress draft (so leaving the screen before
  // sharing doesn't lose it) + the lightweight "my devotionals" list of
  // already-shared calendars (see src/lib/together/devotionalDraft.ts).
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [savedList, setSavedList] = useState<SavedDevotional[]>([]);
  const [guideVisible, setGuideVisible] = useState(false);
  useEffect(() => {
    let alive = true;
    // R9-284 — a read asked for while a hold is on may see the backup's
    // draft: it does not move `knownDraftRaw`. One that a hold's end crossed
    // read what that end's re-read replaces: it reads again, behind it.
    const load = async (): Promise<void> => {
      const heldAtAsk = devotionalHold.on;
      const endedAtAsk = devotionalHold.ended;
      const [draftRaw, savedRaw] = await Promise.all([
        AsyncStorage.getItem(DEVOTIONAL_DRAFT_KEY),
        AsyncStorage.getItem(DEVOTIONAL_SAVED_KEY),
      ]);
      if (!alive) return;
      if (!devotionalHold.on && devotionalHold.ended !== endedAtAsk) {
        return load();
      }
      if (!heldAtAsk) knownDraftRaw = draftRaw;
      // R9-284 — opened in the window: what is held is shown (the form
      // held, unless the disk already has a restored draft), so this
      // screen's own writes keep it.
      const held = devotionalHold.on ? devotionalHold : null;
      const draft =
        held?.draft && draftRaw === knownDraftRaw
          ? held.draft === 'remove'
            ? null
            : held.draft
          : parseDevotionalDraft(draftRaw);
      if (draft) {
        setTitle(draft.title);
        setStartDate(draft.startDate);
        setDays(draft.days);
      }
      const read = parseSavedDevotionals(savedRaw);
      setSavedList(
        held
          ? held.shares.reduce(
              (list, bundle) => addSavedDevotional(list, bundle),
              read,
            )
          : read,
      );
    };
    (async () => {
      try {
        await load();
      } catch {
        logger.warn('Could not load devotional builder data', {
          component: 'DevotionalBuilderScreen',
        });
      } finally {
        if (alive) setDraftLoaded(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // R9-284 — writes are held while a backup writes (see `devotionalHold`).
  // Its own listener per screen: the listener set keeps one shared
  // reference once, and closing one screen would drop it for the other.
  useEffect(() => subscribeBackupRestoring(() => holdDevotional()), []);

  // Autosave the draft shortly after typing/editing stops — the same
  // debounce-then-flush-on-unmount discipline used for prep notes (Sprint
  // 103's autosave). Gated on `draftLoaded` so the just-restored draft isn't
  // immediately overwritten (or, worse, wiped) before the read resolves.
  const debouncedSaveDraft = useDebouncedCallback((draft: DevotionalDraft) => {
    // R9-284 — a backup is writing: the re-read decides.
    if (devotionalHold.on) {
      devotionalHold.draft = draft;
      return;
    }
    writeDraft(draft);
  }, 600);

  useEffect(() => {
    if (!draftLoaded) return;
    debouncedSaveDraft({title, startDate, days});
  }, [draftLoaded, title, startDate, days, debouncedSaveDraft]);

  // R9-30 (S164) — `@devotional_draft` travels in the backup now. A restore
  // that lands with this screen open (an import still running when the user
  // came here) wrote the file's draft to disk, and the autosave above writes
  // the WHOLE form from memory: the next edit put the pre-import draft back.
  // Drop the pending autosave (it belongs to the replaced form) and show the
  // restored draft. A file without one left this device's on disk: the form
  // stays as it is. And the next share writes `addSavedDevotional(savedList,
  // …)`: the list shown is the re-read one.
  // R9-284 — with a hold on, the pending autosave is handed to the hold
  // instead: what was typed is written if the file brought no draft, and
  // every mounted screen shows it.
  useEffect(
    () =>
      subscribeBackupRestored(() => {
        if (devotionalHold.on) debouncedSaveDraft.flush();
        else debouncedSaveDraft.cancel();
        void releaseDevotional().then(({saved, draft, held}) => {
          if (saved) setSavedList(saved);
          if (!draft) return;
          // R9-284 — the form held does not replace an edit made on this
          // screen after the end notice (its autosave is still pending).
          if (held && debouncedSaveDraft.isPending()) return;
          setTitle(draft.title);
          setStartDate(draft.startDate);
          setDays(draft.days);
        });
      }),
    [debouncedSaveDraft],
  );

  useEffect(() => () => debouncedSaveDraft.flush(), [debouncedSaveDraft]);

  const bookName = (id: number) => {
    const b = getBookById(id);
    if (!b) return String(id);
    return bookNameLang === 'en' ? b.nameEn : b.name;
  };

  const pickBook = pickBookId != null ? getBookById(pickBookId) : undefined;
  const maxChapter = pickBook?.chapters ?? 1;

  // Load the verse count for the chosen book+chapter so the verse stepper can't
  // overshoot the chapter. Falls back to a safe max until the count arrives.
  useEffect(() => {
    let alive = true;
    if (pickBookId == null) return;
    (async () => {
      try {
        await bibleDB.initialize();
        const count = await bibleDB.getChapterVerseCount(
          pickBookId,
          chapter,
          selectedVersion.id,
        );
        if (!alive) return;
        const max = count > 0 ? count : VERSE_FALLBACK_MAX;
        setMaxVerse(max);
        setVerse(v => Math.min(v, max));
      } catch {
        if (alive) setMaxVerse(VERSE_FALLBACK_MAX);
      }
    })();
    return () => {
      alive = false;
    };
  }, [pickBookId, chapter, selectedVersion.id]);

  const openPicker = () => {
    haptics.tap();
    setPickBookId(null);
    setChapter(1);
    setVerse(1);
    setMaxVerse(VERSE_FALLBACK_MAX);
    setPickerOpen(true);
  };

  const chooseBook = (id: number) => {
    haptics.tap();
    setPickBookId(id);
    setChapter(1);
    setVerse(1);
  };

  // Android hardware back (and the modal's own "X") should retreat one step
  // — back to the book list — when a book is already chosen, instead of
  // closing the whole modal outright.
  const closeOrStepBack = () => {
    if (pickBookId != null) {
      setPickBookId(null);
    } else {
      setPickerOpen(false);
    }
  };

  const confirmDay = () => {
    if (pickBookId == null) return;
    haptics.tap();
    setDays(prev => [...prev, {bookId: pickBookId, chapter, verse, note: ''}]);
    setPickerOpen(false);
  };

  const removeDay = (index: number) => {
    haptics.tap();
    setDays(prev => prev.filter((_, i) => i !== index));
  };

  const setNote = (index: number, note: string) => {
    setDays(prev => prev.map((d, i) => (i === index ? {...d, note} : d)));
  };

  const startDisabledBack = startDate <= today;

  const shareBundleLink = (bundle: CalBundle) => {
    const link = encodeHttpsLink(bundle);
    const heading = bundle.ti || db.title;
    const message = db.shareMessage
      .replace('{{title}}', heading)
      .replace('{{link}}', link);
    Share.share({message}).catch(() => undefined);
  };

  const persistSavedShare = (bundle: CalBundle) => {
    const next = addSavedDevotional(savedList, bundle);
    setSavedList(next);
    // R9-284 — a backup is writing: laid over its re-read (see there).
    if (devotionalHold.on) {
      devotionalHold.shares.push(bundle);
      return;
    }
    AsyncStorage.setItem(
      DEVOTIONAL_SAVED_KEY,
      serializeSavedDevotionals(next),
    ).catch(() => undefined);
  };

  const onShare = () => {
    const input = days.map(d => ({
      bookId: d.bookId,
      chapter: d.chapter,
      verse: d.verse,
      note: d.note.trim() || undefined,
    }));
    const bundle = makeCalBundle(startDate, title, input);
    if (!bundle) {
      toast.info(db.needOneDay);
      return;
    }
    // R9-511: the bundle caps the notes (280 each, 12 000 in all). If it left
    // any text out, don't share a cut devotional and don't drop the draft —
    // say how much is over so the user can shorten it.
    const dropped = calNotesDropped(input, bundle);
    if (dropped > 0) {
      // Four lines: the default two would cut "your draft is still here".
      toast.show({
        message: db.notesOverLimit.replace('{{n}}', String(dropped)),
        variant: 'error',
        duration: 5000,
        numberOfLines: 4,
      });
      return;
    }
    haptics.success();
    shareBundleLink(bundle);
    persistSavedShare(bundle);
    // Cancel (not flush) any pending autosave so it can't resurrect the draft
    // key right after we remove it below — the in-progress form itself is
    // left untouched, since cancelling the OS share sheet is common and the
    // user may still want to keep editing.
    debouncedSaveDraft.cancel();
    // R9-284 — a backup is writing the draft: its re-read decides.
    if (devotionalHold.on) {
      devotionalHold.draft = 'remove';
      return;
    }
    knownDraftRaw = null;
    AsyncStorage.removeItem(DEVOTIONAL_DRAFT_KEY).catch(() => undefined);
  };

  const onResend = (entry: SavedDevotional) => {
    haptics.tap();
    shareBundleLink(entry.bundle);
    persistSavedShare(entry.bundle);
  };

  const canShare = days.length > 0;
  // R9-511 (complement to the guard in onShare): each note box stops where the
  // total budget ends. Never below the note's own length, so a lower limit
  // can't cut text already in the box.
  const notesTotal = days.reduce((sum, d) => sum + d.note.length, 0);
  const noteMaxLength = (note: string) =>
    Math.max(
      note.length,
      Math.min(CAL_NOTE_MAX, CAL_NOTES_TOTAL_MAX - (notesTotal - note.length)),
    );

  const stepBtn = (
    label: string,
    onPress: () => void,
    disabled: boolean,
    icon: 'remove' | 'add',
  ) => (
    <TouchableOpacity
      style={[
        styles.stepBtn,
        {borderColor: colors.border},
        disabled && styles.disabled,
      ]}
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}>
      <Ionicons name={icon} size={20} color={colors.text} />
    </TouchableOpacity>
  );

  const stepper = (
    value: number,
    dec: () => void,
    inc: () => void,
    min: number,
    max: number,
  ) => (
    <View style={styles.stepperRow}>
      {stepBtn('−1', dec, value <= min, 'remove')}
      <View style={styles.stepValue}>
        <Text style={[styles.stepValueText, {color: colors.text}]}>
          {value}
        </Text>
      </View>
      {stepBtn('+1', inc, value >= max, 'add')}
    </View>
  );

  return (
    <View style={[styles.container, {backgroundColor: colors.background}]}>
      <Stack.Screen options={{headerShown: false}} />
      <ThemedStatusBar />

      <View style={[styles.header, {paddingTop: insets.top + 12}]}>
        <TouchableOpacity
          onPress={() => router.back()}
          style={[styles.backBtn, {borderColor: colors.border}]}
          accessibilityRole="button"
          accessibilityLabel={t.bible.back}
          hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
          <Ionicons name="arrow-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.headerTitle, {color: colors.text}]}>
          {db.title}
        </Text>
        <TouchableOpacity
          onPress={() => {
            haptics.tap();
            setGuideVisible(true);
          }}
          style={[styles.backBtn, {borderColor: colors.border}]}
          accessibilityRole="button"
          accessibilityLabel={db.guide.openLabel}
          hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
          <Ionicons name="help-circle-outline" size={22} color={colors.text} />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={[styles.body, centeredMaxWidth()]}
        keyboardShouldPersistTaps="handled">
        <Text style={[styles.intro, {color: colors.textSecondary}]}>
          {db.intro}
        </Text>

        {/* Already-shared devotionals — reopen to resend the same link. */}
        {savedList.length > 0 ? (
          <View style={styles.savedSection}>
            <Text style={[styles.savedSectionLabel, {color: colors.text}]}>
              {db.savedSectionTitle}
            </Text>
            {savedList.map(entry => (
              <View
                key={entry.id}
                style={[styles.savedRow, {backgroundColor: colors.card}]}>
                <View style={styles.savedRowText}>
                  <Text
                    style={[styles.savedRowTitle, {color: colors.text}]}
                    numberOfLines={1}>
                    {entry.bundle.ti || db.title}
                  </Text>
                  <Text
                    style={[
                      styles.savedRowMeta,
                      {color: colors.textSecondary},
                    ]}>
                    {db.savedMeta
                      .replace('{{n}}', String(entry.bundle.d.length))
                      .replace(
                        '{{date}}',
                        formatDate(entry.bundle.s, language),
                      )}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={() => onResend(entry)}
                  style={[styles.savedResendBtn, {borderColor: colors.primary}]}
                  accessibilityRole="button"
                  accessibilityLabel={db.resend}
                  hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                  <Ionicons
                    name="share-social-outline"
                    size={18}
                    color={colors.primary}
                  />
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ) : null}

        {/* Title */}
        <Text style={[styles.label, {color: colors.text}]}>{db.nameLabel}</Text>
        <TextInput
          style={[
            styles.input,
            {
              color: colors.text,
              borderColor: colors.border,
              backgroundColor: colors.card,
            },
          ]}
          value={title}
          onChangeText={setTitle}
          placeholder={db.namePlaceholder}
          placeholderTextColor={colors.textSecondary}
          maxLength={60}
          returnKeyType="done"
        />

        {/* Start date */}
        <Text style={[styles.label, {color: colors.text}]}>
          {db.startLabel}
        </Text>
        <View style={[styles.startRow, {backgroundColor: colors.card}]}>
          <TouchableOpacity
            style={[
              styles.startStep,
              {borderColor: colors.border},
              startDisabledBack && styles.disabled,
            ]}
            disabled={startDisabledBack}
            onPress={() => {
              haptics.tap();
              setStartDate(d => addDaysISO(d, -1));
            }}
            accessibilityRole="button"
            accessibilityLabel="-1">
            <Ionicons name="remove" size={18} color={colors.text} />
          </TouchableOpacity>
          <View style={styles.startLabelWrap}>
            <Ionicons
              name="calendar-outline"
              size={16}
              color={colors.primary}
            />
            <Text style={[styles.startText, {color: colors.text}]}>
              {startDate === today
                ? db.startToday
                : formatDate(startDate, language)}
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.startStep, {borderColor: colors.border}]}
            onPress={() => {
              haptics.tap();
              setStartDate(d => addDaysISO(d, 1));
            }}
            accessibilityRole="button"
            accessibilityLabel="+1">
            <Ionicons name="add" size={18} color={colors.text} />
          </TouchableOpacity>
        </View>

        {/* Days */}
        <Text style={[styles.label, {color: colors.text}]}>
          {db.daysLabel}
          {days.length > 0 ? ` · ${days.length}` : ''}
        </Text>
        {days.length === 0 ? (
          <Text style={[styles.empty, {color: colors.textSecondary}]}>
            {db.noDays}
          </Text>
        ) : (
          days.map((d, i) => (
            <View
              key={`${d.bookId}-${d.chapter}-${d.verse}-${i}`}
              style={[styles.dayCard, {backgroundColor: colors.card}]}>
              <View style={styles.dayCardHead}>
                <Text style={[styles.dayCardDay, {color: colors.primary}]}>
                  {db.dayN.replace('{{n}}', String(i + 1))}
                </Text>
                <Text style={[styles.dayCardRef, {color: colors.text}]}>
                  {bookName(d.bookId)} {d.chapter}:{d.verse}
                </Text>
                <TouchableOpacity
                  onPress={() => removeDay(i)}
                  accessibilityRole="button"
                  accessibilityLabel={db.removeDay}
                  hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                  <Ionicons
                    name="close-circle"
                    size={20}
                    color={colors.textSecondary}
                  />
                </TouchableOpacity>
              </View>
              <TextInput
                style={[styles.noteInput, {color: colors.text}]}
                value={d.note}
                onChangeText={text => setNote(i, text)}
                placeholder={db.notePlaceholder}
                placeholderTextColor={colors.textSecondary}
                maxLength={noteMaxLength(d.note)}
                multiline
              />
            </View>
          ))
        )}
        <TouchableOpacity
          style={[
            styles.addBtn,
            {borderColor: colors.primary},
            days.length >= MAX_CAL_DAYS && styles.disabled,
          ]}
          disabled={days.length >= MAX_CAL_DAYS}
          onPress={openPicker}
          accessibilityRole="button"
          accessibilityLabel={db.addDay}>
          <Ionicons name="add" size={20} color={colors.primary} />
          <Text style={[styles.addBtnText, {color: colors.primary}]}>
            {db.addDay}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.shareBtn,
            {backgroundColor: colors.primary},
            !canShare && styles.disabled,
          ]}
          disabled={!canShare}
          onPress={onShare}
          accessibilityRole="button"
          accessibilityLabel={db.share}>
          <Ionicons
            name="share-social-outline"
            size={20}
            color={colors.onPrimary}
          />
          <Text style={[styles.shareBtnText, {color: colors.onPrimary}]}>
            {db.share}
          </Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Add-day modal */}
      <Modal
        visible={pickerOpen}
        transparent
        animationType="fade"
        onRequestClose={closeOrStepBack}>
        <View style={[styles.overlay, {backgroundColor: colors.overlay}]}>
          <View
            style={[
              styles.modalCard,
              {backgroundColor: colors.cardSolid, borderColor: colors.border},
            ]}
            {...focusTrapProps()}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, {color: colors.text}]}>
                {pickBook ? bookName(pickBook.id) : db.pickVerse}
              </Text>
              <TouchableOpacity
                onPress={closeOrStepBack}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                hitSlop={{top: 10, bottom: 10, left: 10, right: 10}}>
                <Ionicons name="close" size={24} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            {pickBookId == null ? (
              <FlatList
                data={BIBLE_BOOKS}
                keyExtractor={b => String(b.id)}
                style={styles.bookList}
                keyboardShouldPersistTaps="handled"
                renderItem={({item}) => (
                  <TouchableOpacity
                    style={[styles.bookRow, {borderBottomColor: colors.border}]}
                    onPress={() => chooseBook(item.id)}
                    accessibilityRole="button">
                    <Text style={[styles.bookRowText, {color: colors.text}]}>
                      {bookNameLang === 'en' ? item.nameEn : item.name}
                    </Text>
                    <Text
                      style={[
                        styles.bookRowMeta,
                        {color: colors.textSecondary},
                      ]}>
                      {item.chapters}
                    </Text>
                  </TouchableOpacity>
                )}
              />
            ) : (
              <View style={styles.pickerBody}>
                <Text style={[styles.rangeLabel, {color: colors.text}]}>
                  {db.chapter}
                </Text>
                {stepper(
                  chapter,
                  () => setChapter(v => Math.max(1, v - 1)),
                  () => setChapter(v => Math.min(maxChapter, v + 1)),
                  1,
                  maxChapter,
                )}
                <Text style={[styles.rangeLabel, {color: colors.text}]}>
                  {db.verse}
                </Text>
                {stepper(
                  verse,
                  () => setVerse(v => Math.max(1, v - 1)),
                  () => setVerse(v => Math.min(maxVerse, v + 1)),
                  1,
                  maxVerse,
                )}

                <View style={styles.modalActions}>
                  <TouchableOpacity
                    style={[styles.changeBookBtn, {borderColor: colors.border}]}
                    onPress={() => setPickBookId(null)}
                    accessibilityRole="button"
                    accessibilityLabel={db.changeBook}>
                    <Text style={[styles.changeBookText, {color: colors.text}]}>
                      {db.changeBook}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.confirmBtn,
                      {backgroundColor: colors.primary},
                    ]}
                    onPress={confirmDay}
                    accessibilityRole="button"
                    accessibilityLabel={db.addThisDay}>
                    <Text
                      style={[
                        styles.confirmBtnText,
                        {color: colors.onPrimary},
                      ]}>
                      {db.addThisDay}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>
        </View>
        <ToastHost />
      </Modal>

      <FeatureGuideModal
        visible={guideVisible}
        onClose={() => setGuideVisible(false)}
        {...getFeatureGuideContent('devotionalBuilder', t)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {fontSize: 20, fontWeight: '700', flex: 1},
  body: {padding: 16, paddingBottom: 48},
  intro: {fontSize: 14, lineHeight: 20, marginBottom: 8},
  label: {fontSize: 14, fontWeight: '700', marginTop: 20, marginBottom: 8},
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  startRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    padding: 8,
    gap: 10,
  },
  startStep: {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  startLabelWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  startText: {fontSize: 15, fontWeight: '600', textTransform: 'capitalize'},
  savedSection: {marginBottom: 4},
  savedSectionLabel: {fontSize: 14, fontWeight: '700', marginBottom: 8},
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    gap: 10,
  },
  savedRowText: {flex: 1, gap: 2},
  savedRowTitle: {fontSize: 15, fontWeight: '700'},
  savedRowMeta: {fontSize: 12.5},
  savedResendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: {fontSize: 14, fontStyle: 'italic', marginBottom: 4},
  dayCard: {borderRadius: 12, padding: 14, marginBottom: 8, gap: 8},
  dayCardHead: {flexDirection: 'row', alignItems: 'center', gap: 10},
  dayCardDay: {fontSize: 13, fontWeight: '800'},
  dayCardRef: {flex: 1, fontSize: 15, fontWeight: '600'},
  noteInput: {
    fontSize: 14,
    lineHeight: 20,
    minHeight: 38,
    paddingVertical: 6,
    paddingHorizontal: 8,
    textAlignVertical: 'top',
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 12,
    marginTop: 4,
  },
  addBtnText: {fontSize: 15, fontWeight: '700'},
  shareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 15,
    marginTop: 28,
  },
  shareBtnText: {fontSize: 16, fontWeight: '700'},
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
  },
  stepBtn: {
    width: 48,
    height: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepValue: {flex: 1, alignItems: 'center'},
  stepValueText: {fontSize: 22, fontWeight: '800'},
  disabled: {opacity: 0.4},
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    borderRadius: 20,
    borderWidth: 1,
    maxHeight: '80%',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 10,
  },
  modalTitle: {flex: 1, fontSize: 18, fontWeight: '700'},
  pickerBody: {paddingBottom: 6},
  bookList: {paddingHorizontal: 8},
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bookRowText: {fontSize: 16, fontWeight: '600'},
  bookRowMeta: {fontSize: 13},
  rangeLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 16,
    paddingHorizontal: 18,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 20,
    paddingBottom: 18,
  },
  changeBookBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  changeBookText: {fontSize: 15, fontWeight: '600'},
  confirmBtn: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
  confirmBtnText: {fontSize: 15, fontWeight: '700'},
});
