/**
 * Sprint 43 — pending conflicts screen.
 *
 * Lists ConflictRecords detected by SyncEngine. For each conflict the
 * user sees the local vs remote values side-by-side and picks one of:
 *  - Keep mine: re-stamps local with now and pushes to Firestore.
 *  - Keep theirs: applies remote locally.
 *  - Merge: opens a modal with editable fields for the differing keys.
 *
 * The screen has no entry in the bottom tab bar — it's pushed from the
 * Settings → Cuenta badge when conflicts > 0.
 *
 * R9-36 — "mine" is the local copy as it is NOW, read on every focus, not
 * `ConflictRecord.localVersion`: that is a snapshot taken when the conflict
 * was detected, and the user may have kept editing the doc since. The merge
 * is seeded from, and built on top of, that same current copy. This screen
 * is a hidden tab, so it stays mounted while the user is away editing.
 *
 * R9-160 — "theirs" is the other device's LATEST copy (the engine refreshes
 * it while the conflict waits), and it can be a delete: then that column says
 * so instead of showing the fields the tombstone happens to carry.
 */

import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ScrollView,
  Modal,
  TextInput,
} from 'react-native';
import {useCallback, useEffect, useMemo, useState} from 'react';
import {useFocusEffect, useRouter} from 'expo-router';
import {Ionicons} from '@expo/vector-icons';
import {LinearGradient} from 'expo-linear-gradient';
import {useTheme} from '@hooks/useTheme';
import {centeredMaxWidth} from '@/styles/responsive';
import {useLanguage} from '@hooks/useLanguage';
import {focusTrapProps} from '@lib/a11y/focusTrap';
import {useToast} from '@context/ToastContext';
import {ToastHost} from '@context/ToastLayer';
import {useSyncEngineOptional, useConflicts} from '@context/SyncEngineContext';
import type {ConflictChoice, ConflictRecord} from '@lib/sync';
import {logger} from '@lib/utils/logger';
import {staticColors} from '@/styles/designTokens';
import {getBookByName} from '@/constants/bible';
import {HighlightCategory, HighlightColor} from '@lib/highlights';
import type {FavoriteCategory} from '@context/FavoritesContext';
import {quoteSignature} from '@lib/sync/adapters/notes';
import {quotedVerseNumbers} from '@lib/notes/noteCard';
import {buildPassageReference} from '@lib/reading/passageReference';
import type {TranslationKeys} from '@/i18n/translations';

function formatValue(value: unknown): string {
  if (value == null) return '—';
  if (Array.isArray(value)) return value.length === 0 ? '[]' : value.join(', ');
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

type Fields = Record<string, unknown>;

/**
 * R9-469 — what each editable field of the merge box holds, by collection
 * and field (the shapes `favoriteToRemote`, `highlightToRemote` and
 * `noteToRemote` push). The draft is parsed back by the FIELD's kind, not by
 * the value this phone happens to have: a `null` note used to come back as
 * the text «—», a `null` rating as a string.
 *  - `optionalText`: an emptied box is `null` (no note, no category).
 *  - `list`: one item per line, so a collection named «Fe, esperanza» stays
 *    one collection (R9-546).
 *  - `rating`: an integer 1–5; anything else is refused (the favorites table
 *    has `CHECK (rating >= 1 AND rating <= 5)`).
 */
type FieldKind = 'text' | 'optionalText' | 'list' | 'rating' | 'number';
const FIELD_KINDS: Record<string, Record<string, FieldKind>> = {
  favorites: {
    note: 'optionalText',
    category: 'text',
    rating: 'rating',
    tags: 'list',
  },
  highlights: {color: 'text', category: 'optionalText', note: 'optionalText'},
  notes: {note: 'text', text: 'text'},
};

function fieldKind(
  collection: string,
  field: string,
  hint: unknown,
): FieldKind {
  const known = FIELD_KINDS[collection]?.[field];
  if (known) return known;
  if (Array.isArray(hint)) return 'list';
  if (typeof hint === 'number') return 'number';
  return 'optionalText';
}

/**
 * R9-727 — the fields that hold one of a closed set of keys, and the set:
 * the colors the reader's picker offers (`HighlightColor`), the categories of
 * the highlights editor (`HighlightCategory`) and the favorite categories
 * (`FavoriteCategory`). «Combinar» offers them to pick from, not as free
 * text: a key the app does not know could be saved before.
 */
const FAVORITE_CATEGORIES: readonly FavoriteCategory[] = [
  'promise',
  'prayer',
  'wisdom',
  'encouragement',
  'worship',
  'other',
];
const FIELD_CHOICES: Record<string, Record<string, readonly string[]>> = {
  favorites: {category: FAVORITE_CATEGORIES},
  highlights: {
    color: Object.values(HighlightColor),
    category: Object.values(HighlightCategory),
  },
};

function fieldChoices(
  collection: string,
  field: string,
): readonly string[] | null {
  return FIELD_CHOICES[collection]?.[field] ?? null;
}

/** A stored key and an option are the same choice (a hex in either case). */
function sameChoice(stored: string, option: string): boolean {
  return stored.toLowerCase() === option.toLowerCase();
}

/** R9-469 — the REAL value as editable text: empty when there is none. */
function draftText(value: unknown): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.join('\n');
  if (typeof value === 'object') return formatValue(value);
  return String(value);
}

/** R9-469 — the draft back to a value of the field's kind; `invalid` when
 *  the screen must not send it. */
function parseDraft(
  kind: FieldKind,
  draft: string,
  current: unknown,
): {ok: true; value: unknown} | {ok: false} {
  const trimmed = draft.trim();
  switch (kind) {
    case 'list':
      return {
        ok: true,
        value: draft
          .split('\n')
          .map(s => s.trim())
          .filter(Boolean),
      };
    case 'rating':
      return /^[1-5]$/.test(trimmed)
        ? {ok: true, value: Number(trimmed)}
        : {ok: false};
    case 'number': {
      const n = Number(trimmed);
      return {ok: true, value: trimmed === '' || Number.isNaN(n) ? current : n};
    }
    case 'optionalText':
      return {ok: true, value: trimmed === '' ? null : draft};
    default:
      return {ok: true, value: draft};
  }
}

/**
 * R9-545 — which verse a conflict is about, from the record itself (book,
 * chapter and verse travel in favorites, highlights and notes): the book in
 * the interface language, «Romanos 8:28». `null` when the record carries no
 * verse; the card then falls back to the doc id.
 */
function verseReference(rec: Fields, language: string): string | null {
  const book = rec.book ?? rec.bookId;
  const {chapter, verse, verseEnd} = rec;
  if (
    typeof book !== 'string' ||
    book === '' ||
    typeof chapter !== 'number' ||
    typeof verse !== 'number'
  ) {
    return null;
  }
  const found = getBookByName(book);
  const name = found ? (language === 'en' ? found.nameEn : found.name) : book;
  const vouchedEnd =
    typeof verseEnd === 'number' &&
    Number.isInteger(verseEnd) &&
    verseEnd > verse &&
    quoteVouched(rec)
      ? verseEnd
      : null;
  // R9-727 — the verses the quote itself holds, as the Notes tab reads them
  // (R9-712): a note on 16 and 18 keeps `verseEnd` null, and its «18» lives
  // only in the quote. A range that is not vouched is not passed in.
  const quoted =
    typeof rec.text === 'string'
      ? quotedVerseNumbers(rec.text, verse, vouchedEnd)
      : null;
  if (quoted) return buildPassageReference(name, chapter, quoted);
  const end = vouchedEnd !== null ? `-${vouchedEnd}` : '';
  return `${name} ${chapter}:${verse}${end}`;
}

/**
 * R9-545 — whether a record vouches for its `verseEnd`, by the notes
 * adapter's own rule (`remoteQuote`): a version, and a `quoteSig` that is the
 * signature of THIS `text`. A client from before S193 that rewrote the note
 * with another quote (`merge: true`) leaves the old range beside the new
 * text, and a doc from before the signature carries none: either way the
 * range is not stated, and the card says the verse alone, as the note will.
 */
function quoteVouched(rec: Fields): boolean {
  const {version, quoteSig, text} = rec;
  return (
    typeof version === 'string' &&
    version !== '' &&
    typeof text === 'string' &&
    quoteSig === quoteSignature(text)
  );
}

/**
 * R9-545 — a value as the user knows it: a highlight color by its name (one
 * outside the palette by its hex, as the gallery does, R9-566), a category
 * by its label, nothing as «—». Only for showing; the merge box keeps the
 * stored value.
 */
function displayValue(
  t: TranslationKeys,
  collection: string,
  field: string,
  value: unknown,
): string {
  if (value === '' || (Array.isArray(value) && value.length === 0)) {
    return formatValue(null);
  }
  if (typeof value === 'string') {
    if (collection === 'highlights' && field === 'color') {
      const key = (
        Object.keys(HighlightColor) as (keyof typeof HighlightColor)[]
      ).find(k => HighlightColor[k].toLowerCase() === value.toLowerCase());
      const names = t.verse.highlightColorNames as Record<string, string>;
      return (key && names[key.toLowerCase()]) || value;
    }
    if (
      field === 'category' &&
      (collection === 'highlights' || collection === 'favorites')
    ) {
      const own =
        collection === 'favorites'
          ? (t.conflicts.favoriteCategoryLabels as Record<string, string>)
          : {};
      const shared = t.highlights.categories as Record<string, string>;
      return own[value] ?? shared[value] ?? value;
    }
  }
  return formatValue(value);
}

/** R9-160 — the other device deleted the doc while the conflict waited. */
function theirsDeleted(c: ConflictRecord): boolean {
  return c.remoteVersion.deleted === true;
}

/** R9-36 — the last read of a conflict's CURRENT local copy. `value: null`
 *  means the doc no longer exists here. */
type LocalRead = {ok: true; value: Fields | null} | {ok: false};

export default function ConflictsScreen() {
  const router = useRouter();
  const {colors, gradient} = useTheme();
  const headerGradient = useMemo(
    () =>
      (gradient?.headerColors
        ? [...gradient.headerColors]
        : ['#dc2626', '#ea580c', '#f59e0b']) as [string, string, string],
    [gradient?.headerColors],
  );
  const {t, language} = useLanguage();
  const toast = useToast();
  const syncCtx = useSyncEngineOptional();
  const conflicts = useConflicts();
  const [mergingId, setMergingId] = useState<string | null>(null);
  const [mergeDraft, setMergeDraft] = useState<Record<string, string>>({});
  const [currentLocal, setCurrentLocal] = useState<Record<string, LocalRead>>(
    {},
  );
  const engine = syncCtx?.engine;

  useFocusEffect(
    useCallback(() => {
      if (!engine) return;
      let active = true;
      for (const c of conflicts) {
        engine.readCurrentLocal(c.id).then(
          value => {
            if (active) {
              setCurrentLocal(prev => ({...prev, [c.id]: {ok: true, value}}));
            }
          },
          () => {
            if (active) {
              setCurrentLocal(prev => ({...prev, [c.id]: {ok: false}}));
            }
          },
        );
      }
      return () => {
        active = false;
      };
    }, [engine, conflicts]),
  );

  /** What the "mine" column shows. The detection snapshot only stands in
   *  while the read is pending or after it failed; the actions below never
   *  rely on it (keepMine re-reads inside the engine, the merge here). */
  function mineOf(c: ConflictRecord): Fields {
    const read = currentLocal[c.id];
    if (read?.ok) return read.value ?? {};
    return c.localVersion;
  }

  // Shared with the insights dashboard so a field/collection reads the
  // same friendly name everywhere it's shown.
  const collectionLabels = t.conflicts.insights.collectionLabels as Record<
    string,
    string
  >;
  const fieldLabels = t.conflicts.insights.fieldLabels as Record<
    string,
    string
  >;
  const collectionLabel = (c: string) => collectionLabels[c] ?? c;
  const fieldLabel = (f: string) => fieldLabels[f] ?? f;
  // R9-545 — the verse the conflict is about, instead of the doc id.
  const referenceOf = (c: ConflictRecord): string =>
    verseReference(mineOf(c), language) ??
    verseReference(c.remoteVersion, language) ??
    verseReference(c.localVersion, language) ??
    c.docId;
  const shown = (c: ConflictRecord, f: string, value: unknown): string =>
    displayValue(t, c.collection, f, value);
  // In the merge hints the stored value goes beside its name: it is what the
  // box above takes («amarillo (#FFF59D)»).
  const hinted = (c: ConflictRecord, f: string, value: unknown): string => {
    const label = shown(c, f, value);
    return typeof value === 'string' && value !== '' && label !== value
      ? `${label} (${value})`
      : label;
  };

  const mergingConflict = useMemo(
    () => conflicts.find(c => c.id === mergingId) ?? null,
    [conflicts, mergingId],
  );

  // R9-547 — the conflict left the list (resolved elsewhere, dropped, or the
  // session stopped under the modal): forget the merge. Kept, the id and the
  // draft reopened the modal by themselves the next time a conflict with the
  // same id came back, even in ANOTHER account, and saving it wrote the old
  // draft there.
  useEffect(() => {
    if (mergingId !== null && mergingConflict === null) {
      setMergingId(null);
      setMergeDraft({});
    }
  }, [mergingId, mergingConflict]);

  /** R9-36 — the current local copy for a merge, or `null` after telling
   *  the user it could not be used. A doc that no longer exists here has
   *  nothing of "mine" to merge. */
  async function readForMerge(c: ConflictRecord): Promise<Fields | null> {
    if (!engine) return null;
    try {
      const current = await engine.readCurrentLocal(c.id);
      setCurrentLocal(prev => ({...prev, [c.id]: {ok: true, value: current}}));
      if (current) return current;
    } catch (err) {
      logger.error(
        'ConflictsScreen: reading the local copy failed',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'ConflictsScreen', conflictId: c.id},
      );
    }
    toast.error(t.conflicts.resolveError);
    return null;
  }

  async function openMerge(c: ConflictRecord): Promise<void> {
    const current = await readForMerge(c);
    if (!current) return;
    const draft: Record<string, string> = {};
    for (const f of c.differingFields) {
      draft[f] = draftText(current[f]);
    }
    setMergeDraft(draft);
    setMergingId(c.id);
  }

  function closeMerge(): void {
    setMergingId(null);
    setMergeDraft({});
  }

  async function applyChoice(
    c: ConflictRecord,
    choice: ConflictChoice,
  ): Promise<void> {
    if (!syncCtx) return;
    try {
      await syncCtx.engine.resolveConflict(c.id, choice);
      toast.success(t.conflicts.resolvedToast);
    } catch (err) {
      logger.error(
        'ConflictsScreen: resolveConflict failed',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'ConflictsScreen', conflictId: c.id, choice},
      );
      toast.error(t.conflicts.resolveError);
    }
  }

  async function applyMerge(): Promise<void> {
    if (!syncCtx || !mergingConflict) return;
    // R9-36 — the fields the user did not edit here come from the local copy
    // as it is NOW. Spreading the snapshot put back, in every one of them,
    // whatever the doc held when the conflict was detected.
    const current = await readForMerge(mergingConflict);
    if (!current) return;
    const merged: Record<string, unknown> = {...current};
    for (const [k, v] of Object.entries(mergeDraft)) {
      // R9-469 — a box that still says what the field holds now keeps the
      // value itself, with its type (a `null`, an empty list, a collection
      // name with a comma).
      if (v === draftText(current[k])) continue;
      const kind = fieldKind(
        mergingConflict.collection,
        k,
        current[k] ?? mergingConflict.localVersion[k],
      );
      const parsed = parseDraft(kind, v, current[k]);
      if (!parsed.ok) {
        toast.error(t.conflicts.mergeInvalidRating);
        return;
      }
      merged[k] = parsed.value;
    }
    try {
      await syncCtx.engine.resolveConflict(
        mergingConflict.id,
        'merge',
        merged as ConflictRecord['localVersion'],
      );
      toast.success(t.conflicts.resolvedToast);
      closeMerge();
    } catch (err) {
      logger.error(
        'ConflictsScreen: merge resolve failed',
        err instanceof Error ? err : new Error(String(err)),
        {component: 'ConflictsScreen', conflictId: mergingConflict.id},
      );
      toast.error(t.conflicts.resolveError);
    }
  }

  /**
   * R9-727 — a closed-set field in «Combinar»: one option per valid key, by
   * its name. A category may be left empty (tap the chosen one again), as in
   * the highlights editor; a color or a favorite category may not. A stored
   * key outside the set is said, and kept only if the user picks nothing.
   */
  function renderChoices(c: ConflictRecord, f: string) {
    const choices = fieldChoices(c.collection, f) ?? [];
    const draft = mergeDraft[f] ?? '';
    const optional = fieldKind(c.collection, f, undefined) === 'optionalText';
    const isColor = c.collection === 'highlights' && f === 'color';
    const known = draft === '' || choices.some(o => sameChoice(draft, o));
    return (
      <>
        <View
          style={styles.choiceGrid}
          accessibilityRole="radiogroup"
          accessibilityLabel={fieldLabel(f)}>
          {choices.map(option => {
            const active = draft !== '' && sameChoice(draft, option);
            return (
              <TouchableOpacity
                key={option}
                onPress={() => {
                  if (active && !optional) return;
                  setMergeDraft(prev => ({
                    ...prev,
                    [f]: active ? '' : option,
                  }));
                }}
                accessibilityRole="radio"
                accessibilityState={{selected: active}}
                style={[
                  styles.choiceOption,
                  {
                    backgroundColor: active
                      ? colors.primary
                      : colors.background,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}>
                {isColor ? (
                  <View
                    style={[
                      styles.choiceSwatch,
                      {backgroundColor: option, borderColor: colors.border},
                    ]}
                  />
                ) : null}
                <Text
                  style={[
                    styles.choiceText,
                    {color: active ? colors.onPrimary : colors.textSecondary},
                  ]}>
                  {shown(c, f, option)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {known ? null : (
          <Text style={[styles.fieldHint, {color: colors.textTertiary}]}>
            {t.conflicts.mergeChoiceInvalid.replace('{{value}}', draft)}
          </Text>
        )}
      </>
    );
  }

  return (
    <View style={[styles.container, {backgroundColor: colors.background}]}>
      <LinearGradient
        colors={headerGradient}
        start={{x: 0, y: 0}}
        end={{x: 0, y: 1}}
        style={styles.header}>
        <TouchableOpacity
          style={styles.headerBackButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t.bible.back}>
          <Ionicons name="arrow-back" size={24} color="#ffffff" />
        </TouchableOpacity>

        <View style={styles.headerContent}>
          <View style={styles.headerIconContainer}>
            <Ionicons name="git-merge" size={28} color="#ffffff" />
          </View>
          <View style={styles.headerTextContainer}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {t.conflicts.title}
            </Text>
            <Text style={styles.headerSubtitle}>
              {conflicts.length === 0
                ? t.conflicts.empty
                : conflicts.length === 1
                  ? t.conflicts.badgeSingular
                  : t.conflicts.badge.replace(
                      '{{count}}',
                      String(conflicts.length),
                    )}
            </Text>
          </View>
        </View>
      </LinearGradient>

      <FlatList
        data={conflicts}
        keyExtractor={c => c.id}
        contentContainerStyle={[styles.listContent, centeredMaxWidth()]}
        renderItem={({item}) => (
          <View
            style={[styles.card, {backgroundColor: colors.surface}]}
            accessibilityRole="summary">
            <View style={styles.cardHeader}>
              <Text
                style={[styles.collection, {color: colors.primary}]}
                numberOfLines={1}>
                {collectionLabel(item.collection)}
              </Text>
              <Text
                style={[styles.docId, {color: colors.textTertiary}]}
                numberOfLines={1}>
                {referenceOf(item)}
              </Text>
            </View>

            <View style={styles.versionsRow}>
              <View
                style={[
                  styles.versionCol,
                  {backgroundColor: colors.background},
                ]}>
                <Text style={[styles.versionLabel, {color: colors.primary}]}>
                  {t.conflicts.mine}
                </Text>
                {item.differingFields.map(f => (
                  <View key={`mine-${f}`} style={styles.fieldRow}>
                    <Text
                      style={[styles.fieldName, {color: colors.textTertiary}]}>
                      {fieldLabel(f)}
                    </Text>
                    <Text
                      style={[styles.fieldValue, {color: colors.text}]}
                      numberOfLines={3}>
                      {shown(item, f, mineOf(item)[f])}
                    </Text>
                  </View>
                ))}
              </View>
              <View
                style={[
                  styles.versionCol,
                  {backgroundColor: colors.background},
                ]}>
                <Text
                  style={[
                    styles.versionLabel,
                    {color: colors.warning ?? colors.error},
                  ]}>
                  {t.conflicts.theirs}
                </Text>
                {theirsDeleted(item) ? (
                  <Text style={[styles.fieldValue, {color: colors.text}]}>
                    {t.conflicts.theirsDeleted}
                  </Text>
                ) : (
                  item.differingFields.map(f => (
                    <View key={`theirs-${f}`} style={styles.fieldRow}>
                      <Text
                        style={[
                          styles.fieldName,
                          {color: colors.textTertiary},
                        ]}>
                        {fieldLabel(f)}
                      </Text>
                      <Text
                        style={[styles.fieldValue, {color: colors.text}]}
                        numberOfLines={3}>
                        {shown(item, f, item.remoteVersion[f])}
                      </Text>
                    </View>
                  ))
                )}
              </View>
            </View>

            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.actionBtn, {borderColor: colors.primary}]}
                onPress={() => applyChoice(item, 'keepMine')}
                accessibilityRole="button"
                accessibilityLabel={t.conflicts.keepMine}>
                <Text style={[styles.actionBtnText, {color: colors.primary}]}>
                  {t.conflicts.keepMine}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.actionBtn,
                  {borderColor: colors.warning ?? colors.error},
                ]}
                onPress={() => applyChoice(item, 'keepTheirs')}
                accessibilityRole="button"
                accessibilityLabel={t.conflicts.keepTheirs}>
                <Text
                  style={[
                    styles.actionBtnText,
                    {color: colors.warning ?? colors.error},
                  ]}>
                  {t.conflicts.keepTheirs}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.actionBtn,
                  {
                    borderColor: colors.text,
                    backgroundColor: colors.primary + '12',
                  },
                ]}
                onPress={() => openMerge(item)}
                accessibilityRole="button"
                accessibilityLabel={t.conflicts.merge}>
                <Text style={[styles.actionBtnText, {color: colors.text}]}>
                  {t.conflicts.merge}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Ionicons
              name="checkmark-circle-outline"
              size={64}
              color={colors.textTertiary}
            />
            <Text style={[styles.emptyTitle, {color: colors.text}]}>
              {t.conflicts.emptyTitle}
            </Text>
            <Text style={[styles.emptyBody, {color: colors.textSecondary}]}>
              {t.conflicts.emptyBody}
            </Text>
          </View>
        }
      />

      <Modal
        visible={mergingConflict !== null}
        transparent
        animationType="fade"
        onRequestClose={closeMerge}>
        <View style={[styles.modalOverlay, {backgroundColor: colors.overlay}]}>
          <View
            style={[
              styles.modalCard,
              {backgroundColor: colors.cardSolid, borderColor: colors.border},
            ]}
            {...focusTrapProps()}>
            <Text style={[styles.modalTitle, {color: colors.text}]}>
              {t.conflicts.mergeTitle}
            </Text>
            {mergingConflict ? (
              <Text
                style={[styles.modalReference, {color: colors.primary}]}
                numberOfLines={1}>
                {collectionLabel(mergingConflict.collection)} ·{' '}
                {referenceOf(mergingConflict)}
              </Text>
            ) : null}
            <Text
              style={[styles.modalBody, {color: colors.textSecondary}]}
              numberOfLines={2}>
              {t.conflicts.mergeBody}
            </Text>
            <ScrollView style={styles.modalScroll}>
              {mergingConflict?.differingFields.map(f => (
                <View key={`merge-${f}`} style={styles.mergeField}>
                  <Text
                    style={[styles.fieldName, {color: colors.textTertiary}]}>
                    {fieldLabel(f)}
                  </Text>
                  {fieldChoices(mergingConflict.collection, f) ? (
                    renderChoices(mergingConflict, f)
                  ) : (
                    <TextInput
                      value={mergeDraft[f] ?? ''}
                      onChangeText={v =>
                        setMergeDraft(prev => ({...prev, [f]: v}))
                      }
                      multiline
                      placeholder={t.conflicts.mergePlaceholder}
                      placeholderTextColor={colors.textTertiary}
                      style={[
                        styles.mergeInput,
                        {
                          color: colors.text,
                          borderColor: colors.border,
                          backgroundColor: colors.background,
                        },
                      ]}
                    />
                  )}
                  {fieldKind(
                    mergingConflict.collection,
                    f,
                    mineOf(mergingConflict)[f],
                  ) === 'list' ? (
                    <Text
                      style={[styles.fieldHint, {color: colors.textTertiary}]}>
                      {t.conflicts.mergeListHint}
                    </Text>
                  ) : null}
                  <Text
                    style={[styles.fieldHint, {color: colors.textTertiary}]}>
                    {t.conflicts.mineHint}:{' '}
                    {hinted(mergingConflict, f, mineOf(mergingConflict)[f])}
                    {'\n'}
                    {t.conflicts.theirsHint}:{' '}
                    {theirsDeleted(mergingConflict)
                      ? t.conflicts.theirsDeleted
                      : hinted(
                          mergingConflict,
                          f,
                          mergingConflict.remoteVersion[f],
                        )}
                  </Text>
                </View>
              ))}
            </ScrollView>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, {borderColor: colors.border}]}
                onPress={closeMerge}
                accessibilityRole="button">
                <Text style={{color: colors.textSecondary}}>{t.cancel}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.modalBtn,
                  {
                    backgroundColor: colors.primary,
                    borderColor: colors.primary,
                  },
                ]}
                onPress={applyMerge}
                accessibilityRole="button">
                <Text
                  style={[styles.mergeButtonText, {color: colors.onPrimary}]}>
                  {t.conflicts.saveMerge}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
        <ToastHost />
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1},
  header: {
    paddingTop: 56,
    paddingHorizontal: 16,
    paddingBottom: 20,
  },
  headerBackButton: {
    position: 'absolute',
    top: 56,
    left: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: staticColors.glassWhite20,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 2,
  },
  headerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 56,
    gap: 12,
  },
  headerIconContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: staticColors.glassWhite18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTextContainer: {flex: 1},
  headerTitle: {
    color: staticColors.white,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  headerSubtitle: {
    color: staticColors.glassWhite85,
    fontSize: 13,
    marginTop: 2,
  },
  listContent: {padding: 16, paddingBottom: 120},
  card: {
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    elevation: 1,
    shadowColor: staticColors.black,
    shadowOpacity: 0.06,
    shadowOffset: {width: 0, height: 2},
    shadowRadius: 4,
  },
  mergeButtonText: {
    fontWeight: '600',
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  collection: {
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  docId: {fontSize: 11, marginLeft: 8, flexShrink: 1},
  versionsRow: {flexDirection: 'row', gap: 8, marginBottom: 12},
  versionCol: {
    flex: 1,
    padding: 10,
    borderRadius: 10,
  },
  versionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  fieldRow: {marginBottom: 6},
  fieldName: {
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  fieldValue: {fontSize: 13, marginTop: 2},
  fieldHint: {fontSize: 11, marginTop: 4, lineHeight: 16},
  actions: {flexDirection: 'row', gap: 8},
  actionBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionBtnText: {fontSize: 12, fontWeight: '600'},
  empty: {alignItems: 'center', paddingTop: 80, paddingHorizontal: 32},
  emptyTitle: {fontSize: 18, fontWeight: '700', marginTop: 16},
  emptyBody: {fontSize: 14, marginTop: 8, textAlign: 'center', lineHeight: 20},
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxHeight: '85%',
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
  },
  modalTitle: {fontSize: 18, fontWeight: '700'},
  modalReference: {fontSize: 13, fontWeight: '600', marginTop: 4},
  modalBody: {fontSize: 13, marginTop: 6, lineHeight: 18},
  modalScroll: {marginTop: 12, maxHeight: 380},
  mergeField: {marginBottom: 14},
  mergeInput: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    fontSize: 14,
    minHeight: 60,
    textAlignVertical: 'top',
    marginTop: 4,
  },
  choiceGrid: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4},
  choiceOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  choiceSwatch: {width: 14, height: 14, borderRadius: 7, borderWidth: 1},
  choiceText: {fontSize: 13},
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 16,
  },
  modalBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
});
