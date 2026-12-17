/**
 * 📝 NOTE EDITOR MODAL
 *
 * Bottom-sheet style modal used by the verse reader to add or edit a
 * note on a single verse. Extracted from `verse/[book]/[chapter].tsx`
 * (Sprint 21 tech debt #13) so the reader file stays under control —
 * the modal owns its own styles + theme glue and exposes a minimal
 * controlled-input surface to the parent.
 *
 * Reference auto-detection (ported from "Notas de sermón" —
 * `src/features/study/sermonNotes.ts`'s `getReferencedVerses`, the SAME
 * `linkifyReferences` recognizer used everywhere else in the app): any
 * Bible reference typed inline in the note (e.g. "como dice Juan 3:16") is
 * recognized live and shown below the input as a tappable chip. A chip that
 * points only inside the verses this note is attached to is excluded —
 * pointing a chip at the very verse you're annotating would be redundant. Tapping a chip saves the
 * in-progress note first (mirrors why sermon-notes' own chips are safe to
 * navigate away from — the draft is never lost), then jumps the reader.
 */
import React, {useCallback, useMemo, useState} from 'react';
import {
  type LayoutChangeEvent,
  View,
  Text,
  Modal,
  TouchableOpacity,
  StyleSheet,
  useWindowDimensions,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
// Deep import, NOT `from '@expensify/react-native-live-markdown'` (the
// package root barrel). That barrel's `src/index.tsx` re-exports
// `parseExpensiMark` alongside `MarkdownTextInput` in the SAME module, and
// ES module evaluation runs a barrel's full static-import graph regardless
// of which named export is actually used — so importing the bare package
// specifier eagerly loads `parseExpensiMark.ts`, which throws in `__DEV__`
// on a real native build unless `html-entities` is workletized via
// patch-package (confirmed via a live-device crash: "Uncaught Error:
// `parseExpensiMark` requires `html-entities` package to be workletized").
// This app never uses the library's own parser (`noteMarkdownRanges.ts`'s
// header comment explains why) and never applied that patch, so it must
// never load that module at all. `MarkdownTextInput.tsx` itself has no
// dependency on `parseExpensiMark` — importing it directly, bypassing the
// barrel, sidesteps the whole problem. Mirrors the same reasoning already
// applied to this file's Jest mock (`jest.setup.js`), which deep-imports
// the same component for the identical reason under Jest.
import MarkdownTextInput from '@expensify/react-native-live-markdown/src/MarkdownTextInput';
import {useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {useTheme} from '../../hooks/useTheme';
import {useLanguage} from '../../hooks/useLanguage';
import {useBibleVersion} from '../../hooks/useBibleVersion';
import {focusTrapProps} from '@lib/a11y/focusTrap';
import {parseReference} from '@lib/references/parseReference';
import {getBookByName} from '@/constants/bible';
import {
  getReferencedVerses,
  formatReferencedVerseLabel,
  type ReferencedVerse,
} from '@/features/study/sermonNotes';
import {parseNoteMarkdownRanges} from '@lib/notes/noteMarkdownRanges';
import {
  NOTE_MAX_CHARS,
  capNotice,
  noteCapState,
} from '@lib/limits/syncedFieldCaps';
import {NoteImageModal} from './NoteImageModal';
import {ConfirmDialog} from '../ui/ConfirmDialog';
import {ToastHost} from '@context/ToastLayer';
import {staticColors} from '../../styles/designTokens';
import {
  borderRadius,
  fontSize as fontSizes,
  shadows,
  spacing,
} from '../../styles/designTokens';

export interface NoteEditorModalProps {
  visible: boolean;
  /** Verse the note is attached to (used for the header + preview snippet). */
  verseReference: string;
  verseText: string;
  /** Current draft value of the note input. */
  value: string;
  onChangeText: (next: string) => void;
  /**
   * May answer, through a promise, whether the note was saved (S233, Duet
   * D9-6): a referenced-verse chip saves first and jumps only when the save
   * did not answer `false` (refused: the cap against the row as it is now,
   * a failed write). A plain `void` jumps at once, as before.
   */
  onSave: () => void | Promise<boolean | void>;
  onClose: () => void;
  /**
   * Called right before a referenced-verse chip navigates away, mirroring
   * `CrossReferencesSheet`'s `onJump` — lets a host that's already showing a
   * reader chapter remember where the jump came from (e.g. push onto its own
   * back-navigation stack) before this modal's own `router.push`.
   */
  onJump?: () => void;
  /**
   * The text the sheet opened with (the stored note, or '' for a new one).
   * Closing with the X or the Android back while the draft differs from it
   * asks before discarding (R9-57): the draft lives only in the parent's state.
   */
  initialValue?: string;
  /**
   * Deletes the stored note (after a confirm). Pass it only when the verse
   * already has a stored note; without it there is no delete action (R9-57).
   */
  onDelete?: () => void;
  /**
   * R9-867 (notas), R9-876 — a save or a delete of this note is still
   * running (a slow disk): the sheet holds «Guardar» and the delete (Victor,
   * S213: «Bloquear + avisar»), and also the field and the chips, which save
   * first (the agent's choice, S213 d3); the save button says this label.
   * The X and the back still close. Unset: the sheet is free.
   */
  busyLabel?: string;
}

export const NoteEditorModal: React.FC<NoteEditorModalProps> = ({
  visible,
  verseReference,
  verseText,
  value,
  onChangeText,
  onSave,
  onClose,
  onJump,
  initialValue = '',
  onDelete,
  busyLabel,
}) => {
  const {colors} = useTheme();
  const {t, language} = useLanguage();
  const router = useRouter();
  const {selectedVersion} = useBibleVersion();
  // Referenced-verse chip labels follow the READING VERSION's language (same
  // convention as `localizedBookName` in the reader screen and sermon-notes'
  // `bookLang`), not the app UI language.
  const bookLang: 'es' | 'en' = selectedVersion.language === 'es' ? 'es' : 'en';
  const {width: screenWidth, height: screenHeight} = useWindowDimensions();
  // R9-953 (F2) — the height the sheet really has: the overlay, which the
  // KeyboardAvoidingView (or the window's own resize) shortens while the
  // keyboard is up. The window's height does not change with the keyboard,
  // so a field capped against it stayed as tall as the whole scrolling body
  // and hid the passage and the chips behind it. Until the first layout,
  // the window's height.
  const [overlayHeight, setOverlayHeight] = useState<number | null>(null);
  const onOverlayLayout = useCallback((e: LayoutChangeEvent) => {
    const {height} = e.nativeEvent.layout;
    if (height > 0) setOverlayHeight(height);
  }, []);
  // R9-953 (S236, D23) — this component stays mounted between openings
  // (the reader keeps it and only flips `visible`), while the Modal drops
  // the overlay when it closes. The height measured in one opening is
  // forgotten when the next one starts, in the same render (no frame is
  // drawn with it): until the new overlay's first layout, the window's
  // height, as on the very first opening.
  const [shownFor, setShownFor] = useState(visible);
  if (shownFor !== visible) {
    setShownFor(visible);
    if (visible) setOverlayHeight(null);
  }
  // The height the sheet has: the overlay, never more than the window.
  const sheetRoom = Math.min(screenHeight, overlayHeight ?? screenHeight);
  // R9-953 (F1) — the sheet's minimum height never beats its own cap, so the
  // sheet never grows past the overlay at the top (with the keyboard up on a
  // short screen it did, and the title and the X went under the status bar,
  // where the X took no taps). On a normal screen the cap is taller than
  // the minimum and nothing changes.
  const sheetMinHeight = Math.min(
    SHEET_MIN_HEIGHT,
    Math.floor((sheetRoom * SHEET_MAX_PERCENT) / 100),
  );
  // R9-953 (S236, D23) — the overlay changes height on the native side
  // first: the keyboard rises (autoFocus, right after the sheet opens) and
  // the Modal's window resizes; this component learns the new height one
  // render later (`onOverlayLayout`), and with a long note that render took
  // ~0,4-0,8 s on the emulator. In between, a minimum in dp measured
  // against the taller overlay beat the sheet's cap (a minHeight beats a
  // maxHeight) and pushed the title and the X above the screen (informe
  // F1-d18 §2.1). So while no keyboard is on the overlay (it is about as
  // tall as the window, or not measured yet), the minimum is written as a
  // share of the overlay: the same dp now, and if the overlay shrinks
  // before the next render, Yoga shrinks the minimum with it, never past
  // the cap. With the keyboard up it stays in dp: the overlay can only
  // grow from there, and a share would make the sheet briefly too tall.
  const noKeyboardOnOverlay =
    overlayHeight === null || overlayHeight >= screenHeight - NO_KEYBOARD_SLACK;
  // The share is of the overlay itself (not of `sheetRoom`, which stops at
  // the window): with an overlay taller than the window it still gives the
  // same dp (revisor D23).
  const sheetMinHeightStyle: number | `${number}%` = noKeyboardOnOverlay
    ? `${(sheetMinHeight / (overlayHeight ?? screenHeight)) * 100}%`
    : sheetMinHeight;
  // What the sheet gives up to fit comes out of the note field, so the strip
  // of the body that the field leaves (to drag to the passage and the chips,
  // F2) stays as it was before the sheet fitted; down to a floor.
  const sheetShortfall = SHEET_MIN_HEIGHT - sheetMinHeight;
  const noteFieldMinHeight = Math.max(
    NOTE_FIELD_MIN_HEIGHT_FLOOR,
    NOTE_FIELD_MIN_HEIGHT - sheetShortfall,
  );
  const noteFieldMaxHeight = Math.max(
    noteFieldMinHeight,
    Math.round(sheetRoom * NOTE_FIELD_MAX_SHARE) - sheetShortfall,
  );
  const trimmed = value.trim();
  const busy = !!busyLabel;
  // R9-945 — the note cap of the Firestore rules, on what «Guardar» would
  // write (the trimmed draft). A draft over it is held (save and the chips,
  // which save first) with a notice that says the cap, instead of a save
  // the sync queue drops later. A stored note already over it (from before
  // the rules, or another device) opens whole and can be shortened or
  // deleted: the rules allow that, so the sheet does too. No `maxLength`:
  // on Android its LengthFilter can cut a longer value as it is shown, and
  // «Guardar» would then write the cut text.
  const capState = noteCapState(trimmed, initialValue);
  const overCap = capState === 'over';
  // Share-as-image (Sprint 70): a designer card of the verse + this note.
  const [shareVisible, setShareVisible] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The X and the Android back (the Modal's onRequestClose wins over the
  // reader's useBackHandlerStep, measured in S138) ask before dropping an
  // edited draft. The chip jump below saves first and closes unguarded.
  const requestClose = () => {
    if (trimmed !== initialValue.trim()) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // Must be a stable reference, not an inline object literal: MarkdownTextInput
  // re-derives its native style (JSON clone + processColor) and re-registers
  // its parser worklet whenever `markdownStyle`/`parser` change identity
  // (`node_modules/@expensify/react-native-live-markdown/src/MarkdownTextInput.tsx`
  // lines 95 & 107) — an inline literal here would re-do that work on every
  // keystroke, the exact hot path this feature exists for.
  const markdownStyle = useMemo(
    () => ({syntax: {color: colors.textTertiary}}),
    [colors.textTertiary],
  );

  // The verses this note's text carries — used only to exclude them from the
  // detected-references chips below. The reader builds `verseReference` with
  // `buildPassageReference`: a `BIBLE_BOOKS` name, the chapter, and a verse
  // list («Juan 3:16», «Juan 3:16-18», or «Juan 3:16,18» with a gap). The list
  // with a gap does not parse with parseReference, so the book and chapter
  // are parsed from the part before the colon («Juan 3») and the list is read
  // here. Anything else (no colon, an unexpected list) excludes nothing.
  const selfPassage = useMemo(() => {
    const colon = verseReference.lastIndexOf(':');
    if (colon < 0) return null;
    const head = parseReference(verseReference.slice(0, colon));
    if (!head || head.verse !== undefined) return null;
    const verses = new Set<number>();
    for (const part of verseReference.slice(colon + 1).split(',')) {
      const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
      if (!m) return null;
      const first = Number(m[1]);
      const last = m[2] ? Number(m[2]) : first;
      for (let v = first; v <= last; v++) verses.add(v);
    }
    return {bookNameEn: head.book.nameEn, chapter: head.chapter, verses};
  }, [verseReference]);

  // R9-691 (revisor A) — a chip whose verses ALL fall inside the note's own
  // verses is not shown: it would jump to what the note already cites. A
  // chapter-only mention, or a range that reaches past the note, still is.
  const referencedVerses = useMemo(() => {
    const all = getReferencedVerses(value);
    if (!selfPassage) return all;
    return all.filter(rv => {
      if (
        rv.verse === undefined ||
        rv.bookNameEn !== selfPassage.bookNameEn ||
        rv.chapter !== selfPassage.chapter
      ) {
        return true;
      }
      for (let v = rv.verse; v <= (rv.verseEnd ?? rv.verse); v++) {
        if (!selfPassage.verses.has(v)) return true;
      }
      return false;
    });
  }, [value, selfPassage]);

  const handleOpenReference = (rv: ReferencedVerse) => {
    // getBookByName matches either language, so the English canonical name
    // resolves correctly regardless of the reading version's language.
    const targetBook = getBookByName(rv.bookNameEn);
    if (!targetBook) return;
    // Save first — `onSave` (the parent's `saveNote`) already taps haptics
    // and early-returns on a blank draft. Without this, navigating away
    // would drop the in-progress note:
    // unlike sermon-notes' autosaving editor, this modal's draft lives only
    // in the parent's state until explicitly saved.
    // R9-564 — only a draft that differs from what the sheet opened with:
    // an unchanged note was rewritten (new updated_at, first in «Recientes»,
    // and with an account a sync write that could beat a real edit made on
    // another device). The parent's `saveNote` is what closed the sheet, so
    // `onClose` below still closes it when nothing is saved.
    const jump = () => {
      onJump?.();
      onClose();
      const base = `/verse/${rv.bookNameEn}/${rv.chapter}`;
      router.push(
        (rv.verse === undefined ? base : `${base}?verse=${rv.verse}`) as never,
      );
    };
    // S233 (Duet D9-6) — the jump waits for the save's answer: a save
    // refused (the parent re-reads the row and judges the cap against it,
    // which can differ from `initialValue` after a pull) closed the sheet
    // and navigated anyway, the notice showing over another chapter and the
    // draft left only in the parent's state. Refused, the sheet stays.
    if (trimmed !== initialValue.trim()) {
      const saved = onSave();
      if (saved && typeof saved.then === 'function') {
        void saved.then(
          ok => {
            if (ok !== false) jump();
          },
          () => undefined,
        );
        return;
      }
    }
    jump();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={requestClose}>
      {/* The input autofocuses, so the keyboard opens with the sheet: without
          this the field and SAVE sit under it (R9-561). Same shape as
          AddToCollectionSheet / RedeemCodeSheet. */}
      <KeyboardAvoidingView
        style={[styles.overlay, {backgroundColor: colors.overlay}]}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        onLayout={onOverlayLayout}>
        <View
          style={[
            styles.content,
            {
              backgroundColor: colors.cardSolid,
              borderTopColor: colors.border,
              minHeight: sheetMinHeightStyle,
            },
          ]}
          {...focusTrapProps()}>
          <View style={styles.header}>
            <Text
              style={[styles.title, {color: colors.text}]}
              numberOfLines={1}>
              {verseReference || t.notes.add}
            </Text>
            <View style={styles.headerActions}>
              {/* Share the verse + this note as a designer image (Sprint 70).
                  Only when there's note content to draw. */}
              {trimmed ? (
                <TouchableOpacity
                  onPress={() => setShareVisible(true)}
                  accessibilityRole="button"
                  accessibilityLabel={t.notes.shareImage}>
                  <Ionicons
                    name="share-outline"
                    size={22}
                    color={colors.primary}
                  />
                </TouchableOpacity>
              ) : null}
              {onDelete ? (
                <TouchableOpacity
                  onPress={() => setConfirmDelete(true)}
                  disabled={busy}
                  style={busy ? styles.held : undefined}
                  accessibilityRole="button"
                  accessibilityLabel={t.notes.deleteNote}
                  accessibilityState={{disabled: busy}}>
                  <Ionicons
                    name="trash-outline"
                    size={22}
                    color={colors.error}
                  />
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={requestClose}
                accessibilityRole="button"
                accessibilityLabel={t.close}>
                <Ionicons name="close" size={24} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          {/* R9-953 — the sheet has a height cap (`content.maxHeight`) and
              ONE box under it gives way: this body, which scrolls. The note
              field has its own cap too and scrolls its text inside it. The
              header (title, X) above and the cap notice + «Guardar» below
              are outside the body, so they stay on screen with the keyboard
              and with any note, passage or number of chips. */}
          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            {verseText ? (
              <Text
                style={[
                  styles.versePreview,
                  {
                    color: colors.textSecondary,
                    backgroundColor: colors.surfaceVariant,
                  },
                ]}>
                "{verseText}"
              </Text>
            ) : null}

            <MarkdownTextInput
              style={[
                styles.input,
                {
                  color: colors.text,
                  borderColor: colors.border,
                  minHeight: noteFieldMinHeight,
                  maxHeight: noteFieldMaxHeight,
                },
              ]}
              placeholder={t.notes.placeholder}
              placeholderTextColor={colors.textTertiary}
              value={value}
              onChangeText={onChangeText}
              editable={!busy}
              multiline
              autoFocus
              textAlignVertical="top"
              parser={parseNoteMarkdownRanges}
              markdownStyle={markdownStyle}
            />

            <Text style={[styles.markdownHint, {color: colors.textTertiary}]}>
              {t.notes.markdownHint}
            </Text>

            {/* Referenced-verse chips (ported from "Notas de sermón"): only
            shown once at least one reference is detected, so an empty draft
            doesn't grow this already-compact bottom sheet. */}
            {referencedVerses.length > 0 ? (
              <View style={styles.chipsSection}>
                <Text
                  style={[styles.chipsTitle, {color: colors.text}]}
                  accessibilityRole="header">
                  {t.notes.referencedVersesTitle}
                </Text>
                <View style={styles.chipsWrap}>
                  {referencedVerses.map(rv => (
                    <TouchableOpacity
                      key={rv.key}
                      style={[
                        styles.chip,
                        busy || overCap ? styles.held : null,
                        {
                          borderColor: colors.primary,
                          backgroundColor: colors.primary + '14',
                        },
                      ]}
                      onPress={() => handleOpenReference(rv)}
                      disabled={busy || overCap}
                      accessibilityState={{disabled: busy || overCap}}
                      accessibilityRole="button"
                      accessibilityLabel={formatReferencedVerseLabel(
                        rv,
                        bookLang,
                      )}
                      accessibilityHint={t.notes.goToVerse}>
                      <Ionicons
                        name="book-outline"
                        size={12}
                        color={colors.primary}
                      />
                      <Text style={[styles.chipText, {color: colors.primary}]}>
                        {formatReferencedVerseLabel(rv, bookLang)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ) : null}
          </ScrollView>

          {/* Next to «Guardar» and outside the body (R9-953): the notice says
              why it is held, and no note can push it off the screen. */}
          {capState !== 'ok' ? (
            <Text
              style={[
                styles.capNotice,
                {color: overCap ? colors.error : colors.textSecondary},
              ]}
              accessibilityLiveRegion="polite">
              {capNotice(
                overCap ? t.notes.tooLong : t.notes.overCapKept,
                {count: trimmed.length, max: NOTE_MAX_CHARS},
                language,
              )}
            </Text>
          ) : null}

          <TouchableOpacity
            style={[
              styles.saveButton,
              {
                backgroundColor:
                  trimmed && !busy && !overCap
                    ? colors.success
                    : colors.textTertiary,
              },
            ]}
            // R9-672 — like the chip (R9-564): an unchanged draft (trimmed,
            // the same «changed» as the X and the back) closes without
            // writing; saving it rewrote the note with a new updatedAt and,
            // with an account, a sync write that could beat a real edit.
            onPress={trimmed !== initialValue.trim() ? onSave : onClose}
            disabled={!trimmed || busy || overCap}
            accessibilityRole="button"
            accessibilityState={{disabled: !trimmed || busy || overCap, busy}}>
            <Text style={[styles.saveButtonText, {color: colors.onPrimary}]}>
              {busyLabel ?? t.notes.saveNote}
            </Text>
          </TouchableOpacity>
        </View>

        <NoteImageModal
          visible={shareVisible}
          reference={verseReference}
          verseText={verseText}
          note={value}
          cardSize={screenWidth - 80}
          onClose={() => setShareVisible(false)}
        />
      </KeyboardAvoidingView>
      {/* Both confirms live INSIDE this Modal, so they present over it, and
        outside the focus-trapped sheet (accessibilityViewIsModal hides its
        siblings from screen readers). */}
      <ConfirmDialog
        visible={confirmDiscard}
        title={t.notes.discardTitle}
        message={t.notes.discardMessage}
        confirmLabel={t.notes.discardConfirm}
        cancelLabel={t.notes.keepEditing}
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscard(false)}
        destructive
        icon="alert-circle-outline"
      />
      <ConfirmDialog
        visible={confirmDelete}
        title={t.notes.deleteTitle}
        message={t.notes.deleteMessage}
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete?.();
        }}
        onCancel={() => setConfirmDelete(false)}
        destructive
      />
      {/* The reader fires its toasts (notes.saveError, notes.deleteError)
          with this sheet open: without a host here they draw behind it, in
          the main window (R9-560, R9-642). */}
      <ToastHost />
    </Modal>
  );
};

// R9-953 — the note field grows with its text up to this share of the
// height the sheet has (the overlay, `onOverlayLayout`; never under the
// field's minHeight), then scrolls its text. A field as tall as the note
// would make the body scroll the whole note instead, away from the field's
// own caret handling. Measured against the overlay, not the window, so with
// the keyboard up the field stays shorter than the body and a strip of the
// body is left to drag to the passage and the chips (on Android a drag that
// starts on a scrollable multiline field never moves its parent).
const NOTE_FIELD_MAX_SHARE = 0.35;
// The note field's minimum height (a short note), as before.
const NOTE_FIELD_MIN_HEIGHT = 160;

// R9-953 (F1) — the sheet's height. It grows with what it holds from
// SHEET_MIN_HEIGHT up to SHEET_MAX_PERCENT of the overlay (the cap keeps a
// long note from pushing the header and «Guardar» off the screen). Under an
// overlay of SHEET_MIN_HEIGHT / SHEET_MAX_PERCENT % (~489 dp: a short screen
// with the keyboard up) the minimum gives way to the cap, so the sheet
// always fits and its top keeps the 8 % of the overlay above it: 35 dp with
// the 435 dp overlay measured at 767 dp (AVD-A), where the title starts
// 32 dp under the sheet's top and so clears the 52 dp status bar. The
// overlay starts under the status bar (the Modal draws edge to edge).
// Chosen as the values the sheet had; to be tuned on the device.
const SHEET_MIN_HEIGHT = 450;
const SHEET_MAX_PERCENT = 92;
// R9-953 (F1 + F2) — the lowest the note field goes when the sheet gives up
// height to fit a short overlay (the field gives up the same dp, so the strip
// of the body it leaves stays the 76 dp measured at 767 dp with the keyboard
// up; there the field is 110 dp, about three lines). 96 dp still keeps two
// lines of the note in view (16 dp text; 24 dp of padding and 1.5 of border
// a side); the floor is reached under an overlay of ~420 dp. Chosen by
// calculation from the AVD-A/AVD-C measures; to be tuned on the device.
const NOTE_FIELD_MIN_HEIGHT_FLOOR = 96;
// R9-953 (S236, D23) — an overlay this close to the window's height has no
// keyboard on it: an on-screen keyboard takes far more (332 dp measured at
// 767 dp, 336 at 952), while what may separate the overlay from the window
// without one (a navigation bar, rounding) is under it. On the emulator the
// overlay without the keyboard measured the window exactly. Chosen; to be
// checked on the device.
const NO_KEYBOARD_SLACK = 100;

const styles = StyleSheet.create({
  // A control held while the note's write runs (R9-867).
  held: {opacity: 0.4},
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  content: {
    borderTopLeftRadius: borderRadius['2xl'],
    borderTopRightRadius: borderRadius['2xl'],
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.xl,
    // R9-953 — a cap, so a long note cannot push the header and «Guardar»
    // off the screen. A percentage of the overlay, which the
    // KeyboardAvoidingView shortens while the keyboard is up. The minimum
    // height goes inline (`sheetMinHeightStyle`): it gives way to this cap.
    maxHeight: `${SHEET_MAX_PERCENT}%`,
    ...shadows['3xl'],
  },
  // The one box that gives way under the cap, and scrolls. flexGrow 0: with
  // a short note it hugs its content, so the sheet looks as before.
  body: {flexGrow: 0, flexShrink: 1},
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.lg,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  title: {
    flex: 1,
    fontSize: fontSizes.xl,
    fontWeight: '800',
    letterSpacing: -0.3,
    marginRight: spacing.md,
  },
  versePreview: {
    fontSize: fontSizes.base,
    lineHeight: fontSizes.base * 1.6,
    fontStyle: 'italic',
    marginBottom: spacing.lg,
    padding: spacing.lg,
    borderRadius: borderRadius.lg,
    opacity: 0.8,
  },
  input: {
    borderWidth: 1.5,
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    fontSize: fontSizes.base,
    minHeight: NOTE_FIELD_MIN_HEIGHT,
    textAlignVertical: 'top',
  },
  markdownHint: {
    fontSize: fontSizes.xs,
    marginTop: spacing.xs,
  },
  capNotice: {
    fontSize: fontSizes.sm,
    fontWeight: '600',
    marginTop: spacing.xs,
  },
  chipsSection: {marginTop: spacing.md, gap: spacing.xs},
  chipsTitle: {fontSize: fontSizes.sm, fontWeight: '700'},
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: borderRadius.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
  },
  chipText: {fontSize: fontSizes.xs, fontWeight: '600'},
  saveButton: {
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    alignItems: 'center',
    marginTop: spacing.lg,
    ...shadows.md,
  },
  saveButtonText: {
    fontSize: fontSizes.base,
    fontWeight: '700',
    color: staticColors.white,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
});
