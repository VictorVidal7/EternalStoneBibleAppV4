/**
 * 📂 AddToCollectionSheet — manage a favorite's collections (Sprint 67)
 *
 * A bottom sheet that toggles which collections a favorite belongs to and lets
 * the user create a new one inline. A "collection" is a favorite tag, so this
 * is pure tag-array math (see [[collections]]) committed through the existing
 * `updateFavorite` — no new storage. Reads the LIVE favorite by id so the
 * chips reflect each toggle immediately.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

import React, {useEffect, useRef, useState} from 'react';
import {
  Modal,
  View,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  Pressable,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  ScrollView,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useTheme} from '@hooks/useTheme';
import {useLanguage} from '@hooks/useLanguage';
import {haptics} from '@lib/haptics';
import {AppText} from '@components/ui/AppText';
import {useFavorites} from '@context/FavoritesContext';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {focusTrapProps, a11yHiddenProps} from '@lib/a11y/focusTrap';
import {
  collectionNames,
  addToCollection,
  removeFromCollection,
  isInCollection,
  normalizeCollectionName,
  collectionsFull,
} from './collections';
import {
  COLLECTIONS_PER_FAVORITE_MAX,
  capNotice,
} from '@lib/limits/syncedFieldCaps';
import {
  borderRadius,
  fontSize as fontSizes,
  spacing,
  staticColors,
} from '@/styles/designTokens';

interface Props {
  /** The favorite being edited, or null to keep the sheet closed. */
  favoriteId: string | null;
  onClose: () => void;
}

export const AddToCollectionSheet: React.FC<Props> = ({
  favoriteId,
  onClose,
}) => {
  const {colors} = useTheme();
  const {t, language} = useLanguage();
  const tc = t.collections;
  const {favorites, updateFavorite} = useFavorites();
  const toast = useToast();
  const [draft, setDraft] = useState('');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  // R9-718 — the sheet stays mounted between verses: an unsent name typed
  // for one favorite stayed in the field for the next, and «Crear» saved it
  // there. Empty it when the sheet moves to ANOTHER favorite; closing and
  // reopening the same one keeps it. Adjusted while rendering, so the old
  // name is never painted for the new verse.
  const [draftFor, setDraftFor] = useState(favoriteId);
  if (favoriteId !== null && favoriteId !== draftFor) {
    if (draftFor !== null) setDraft('');
    setDraftFor(favoriteId);
  }

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () =>
      setKeyboardVisible(true),
    );
    const hideSub = Keyboard.addListener('keyboardDidHide', () =>
      setKeyboardVisible(false),
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const handleRequestClose = () => {
    if (keyboardVisible) {
      Keyboard.dismiss();
      return;
    }
    onClose();
  };

  const fav = favorites.find(f => f.id === favoriteId);
  const names = collectionNames(favorites);

  // R9-519 — the last tag list sent, until its write is back and the screen
  // rendered it. `updateFavorite` updates the state only after SQLite
  // answers, so a second quick tap built its list from the `fav.tags` of
  // before the first and overwrote it (the first collection was lost). Each
  // tap now builds on top of what was sent; a failed write is dropped. The
  // list is a head start, not the truth: once the LAST write is back and a
  // render followed, `fav.tags` rules again, with whatever another device
  // changed in the same batch (waiting for the screen to EQUAL the list kept
  // it forever then, and the next tap lost or brought back a collection).
  const lastSent = useRef<{id: string; tags: string[]; back: boolean} | null>(
    null,
  );
  const [, setWriteBack] = useState(0);
  useEffect(() => {
    const sent = lastSent.current;
    // R9-718 (neighbor) — a closed sheet (null) keeps the list: reopened for
    // the same favorite before the write is back, a tap builds on it instead
    // of the old `fav.tags`. `currentTags` never uses it for another id.
    if (
      sent &&
      ((favoriteId !== null && sent.id !== favoriteId) || sent.back)
    ) {
      lastSent.current = null;
    }
  });
  // The favorite the sheet shows now (null when closed). The sheet stays
  // mounted while the screen changes the favorite it receives, so a write
  // that fails late may belong to a verse no longer on screen.
  const shownId = useRef(favoriteId);
  useEffect(() => {
    shownId.current = favoriteId;
  }, [favoriteId]);
  const currentTags = (): string[] =>
    lastSent.current && lastSent.current.id === fav?.id
      ? lastSent.current.tags
      : (fav?.tags ?? []);

  const commit = (tags: string[], onFail?: () => void) => {
    if (!fav) return;
    const sent = {id: fav.id, tags, back: false};
    lastSent.current = sent;
    updateFavorite(fav.id, {tags}).then(
      () => {
        // The provider set its state before resolving: the next render shows
        // this write (and anything batched with it). Ask for that render.
        if (lastSent.current !== sent) return;
        sent.back = true;
        setWriteBack(n => n + 1);
      },
      () => {
        if (lastSent.current === sent) lastSent.current = null;
        // The chip stays as it was: say why, instead of doing nothing.
        toast.error(tc.saveError);
        onFail?.();
      },
    );
  };

  // R9-945 — a favorite already in COLLECTIONS_PER_FAVORITE_MAX collections
  // takes no more: the Firestore rules would refuse the list, and the sync
  // queue drops a refused write. Say so instead (with the cap) and write
  // nothing. Removing is never held, even over the cap.
  const warnFull = () =>
    toast.error(
      capNotice(tc.full, {max: COLLECTIONS_PER_FAVORITE_MAX}, language),
    );

  const toggle = (name: string) => {
    if (!fav) return;
    haptics.tap();
    const tags = currentTags();
    if (isInCollection(tags, name)) {
      commit(removeFromCollection(tags, name));
      return;
    }
    if (collectionsFull(tags)) {
      warnFull();
      return;
    }
    commit(addToCollection(tags, name));
  };

  const create = () => {
    if (!fav) return;
    const name = normalizeCollectionName(draft);
    if (!name) return;
    haptics.tap();
    // Creating a name the favorite already has adds nothing (and writes the
    // same list, as before); a new one over the cap keeps the typed name.
    if (
      !isInCollection(currentTags(), name) &&
      collectionsFull(currentTags())
    ) {
      warnFull();
      return;
    }
    const typed = draft;
    const typedFor = fav.id;
    commit(addToCollection(currentTags(), name), () => {
      // Give the name back to retry, unless the user typed something else,
      // or the sheet was closed or now shows another verse (the name would
      // land on a verse it was never typed for). The notice still shows.
      if (shownId.current !== typedFor) return;
      setDraft(current => (current === '' ? typed : current));
    });
    setDraft('');
  };

  return (
    <Modal
      visible={favoriteId !== null}
      transparent
      animationType="fade"
      onRequestClose={handleRequestClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        {/* Decorative dismiss layer — a sibling (not a parent) of the sheet so
            screen readers can skip it without hiding the sheet's contents. */}
        <Pressable
          style={styles.backdropTouch}
          onPress={onClose}
          {...a11yHiddenProps()}
        />
        <View
          style={[
            styles.sheet,
            {backgroundColor: colors.cardSolid, borderTopColor: colors.border},
          ]}
          {...focusTrapProps()}>
          <View style={styles.handle} />
          <AppText
            scaleRole="display"
            style={[styles.title, {color: colors.text}]}>
            {tc.addTitle}
          </AppText>

          {/* R9-953 — the sheet has a height cap (`sheet.maxHeight`) and only
              the collections give way under it, in their own scroll: the
              title above and the new-name field and «Listo» below stay on
              screen with the keyboard and with any number of collections. */}
          {names.length > 0 ? (
            <ScrollView
              style={styles.chipScroll}
              contentContainerStyle={styles.chipRow}
              keyboardShouldPersistTaps="handled">
              {names.map(name => {
                const active = isInCollection(fav?.tags, name);
                return (
                  <TouchableOpacity
                    key={name}
                    onPress={() => toggle(name)}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    accessibilityLabel={name}
                    style={[
                      styles.chip,
                      {
                        borderColor: active ? colors.primary : colors.border,
                        backgroundColor: active
                          ? colors.primary + '22'
                          : staticColors.transparent,
                      },
                    ]}>
                    {active ? (
                      <Ionicons
                        name="checkmark"
                        size={14}
                        color={colors.primary}
                      />
                    ) : null}
                    <AppText
                      scaleRole="compact"
                      style={[
                        styles.chipText,
                        {color: active ? colors.primary : colors.textSecondary},
                      ]}>
                      {name}
                    </AppText>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          ) : null}

          <View style={[styles.inputRow, {borderColor: colors.border}]}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder={tc.newPlaceholder}
              placeholderTextColor={colors.textTertiary}
              style={[styles.input, {color: colors.text}]}
              returnKeyType="done"
              onSubmitEditing={create}
              maxLength={40}
            />
            <TouchableOpacity
              onPress={create}
              disabled={normalizeCollectionName(draft).length === 0}
              accessibilityRole="button"
              accessibilityLabel={tc.create}
              style={[
                styles.createButton,
                {
                  backgroundColor:
                    normalizeCollectionName(draft).length === 0
                      ? colors.border
                      : colors.primary,
                },
              ]}>
              <Ionicons name="add" size={20} color={colors.onPrimary} />
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={tc.done}
            style={[styles.doneButton, {backgroundColor: colors.primary}]}>
            <AppText
              scaleRole="compact"
              style={[styles.doneText, {color: colors.onPrimary}]}>
              {tc.done}
            </AppText>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
      {/* The save error fires with the sheet open: drawn here, not behind
          it in the main window (R9-560). */}
      <ToastHost />
    </Modal>
  );
};

export default AddToCollectionSheet;

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: staticColors.overlayBlack45,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    ...StyleSheet.absoluteFill,
  },
  sheet: {
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    paddingBottom: spacing['2xl'],
    gap: spacing.md,
    // R9-953 — a cap, so many collections cannot push the title off the
    // top. A percentage of the backdrop, which the KeyboardAvoidingView
    // shortens while the keyboard is up.
    maxHeight: '85%',
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: staticColors.glassWhite25,
  },
  title: {fontSize: fontSizes.lg, fontWeight: '800'},
  // A few collections: the box hugs them (flexGrow 0), as before. Many: it
  // gives way under the sheet's cap and scrolls.
  chipScroll: {flexGrow: 0, flexShrink: 1},
  chipRow: {flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs},
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: borderRadius.full,
    borderWidth: 1,
  },
  chipText: {fontSize: fontSizes.sm, fontWeight: '600'},
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: borderRadius.lg,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs,
  },
  input: {flex: 1, fontSize: fontSizes.base, paddingVertical: spacing.xs},
  createButton: {
    width: 36,
    height: 36,
    borderRadius: borderRadius.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  doneButton: {
    paddingVertical: spacing.md,
    borderRadius: borderRadius.lg,
    alignItems: 'center',
  },
  doneText: {
    fontSize: fontSizes.md,
    fontWeight: '700',
  },
});
