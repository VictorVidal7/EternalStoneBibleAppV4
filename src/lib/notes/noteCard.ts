/**
 * 🖼️ noteCard — PURE model for the shareable "verse note" image (Sprint 70).
 *
 * The reader could write a personal note on a verse, but there was no way to
 * SHARE that reflection. This builds the render-ready model for a single
 * designer card — the verse reference, the verse text, and the user's note —
 * captured by `NoteImageModal` with the Sprint 56 view-shot pipeline
 * (`captureRef` → `expo-sharing`) over an `imageTemplates` gradient.
 *
 * Kept pure (no React / storage) so the text normalization is unit-tested in
 * isolation, mirroring `collectionCard.ts` / `comparisonCard.ts`. The verse text
 * collapses its whitespace (source verses carry no meaningful line breaks), but
 * the NOTE preserves the user's own line breaks — only the surrounding
 * whitespace is trimmed — so a multi-paragraph reflection renders verbatim.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

/** The render-ready note card model. */
export interface NoteCardModel {
  /** e.g. "John 3:16" — composed + localized by the caller. */
  reference: string;
  /** The verse text, whitespace-collapsed (no ragged source line breaks). */
  verseText: string;
  /** The user's note, trimmed but with its own line breaks preserved. */
  note: string;
  /** Whether there is any note content to draw (false ⇒ nothing to share). */
  hasNote: boolean;
}

/**
 * Build the card model. `reference` and `verseText` are trimmed and the verse's
 * internal whitespace runs are collapsed to single spaces; the `note` is trimmed
 * at its edges but keeps its internal newlines so the writer's formatting shows.
 */
export function buildNoteCard(
  reference: string,
  verseText: string,
  note: string,
): NoteCardModel {
  const cleanNote = note.trim();
  return {
    reference: reference.trim(),
    verseText: verseText.trim().replace(/\s+/g, ' '),
    note: cleanNote,
    hasNote: cleanNote.length > 0,
  };
}

/**
 * R9-712 — the verses a note's quote holds, read from the quote itself.
 *
 * A note on a selection stores, as its quote, one line per verse with the
 * verse's number before it (`16. …\n18. …`: the reader's `handleNoteSelected`,
 * the same since 2025), keyed on the first verse. Where the quote ends is
 * stored apart (`verseEnd`) only for a run with no gap (R9-56): a selection of
 * 16 and 18 keeps `verseEnd` null, and its «18» lives only in the quote.
 *
 * Returns the numbers only when they are certain and agree with what the row
 * says: every line carries a `N. ` prefix, the numbers go up, the first is
 * `verse`; with a `verseEnd`, they are exactly `verse..verseEnd`; without
 * one, either `verse` alone or a list with a gap (a run with no `verseEnd` is
 * a note written before R9-56: shown as before). Anything else — a quote with
 * no prefixes (lectio, the reader of old), an empty or null quote, a stray
 * line — gives `null`, and the caller shows what the row's fields say.
 */
export function quotedVerseNumbers(
  quote: string | null | undefined,
  verse: number,
  verseEnd?: number | null,
): number[] | null {
  if (!quote) return null;
  const nums: number[] = [];
  for (const line of quote.split('\n')) {
    const prefix = /^(\d+)\. /.exec(line);
    if (!prefix) return null;
    const num = Number(prefix[1]);
    if (nums.length > 0 && num <= nums[nums.length - 1]) return null;
    nums.push(num);
  }
  if (nums[0] !== verse) return null;
  const last = nums[nums.length - 1];
  const isRun = last - verse === nums.length - 1;
  if (typeof verseEnd === 'number' && verseEnd > verse) {
    return isRun && last === verseEnd ? nums : null;
  }
  return nums.length === 1 || !isRun ? nums : null;
}
