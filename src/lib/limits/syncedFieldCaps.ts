/**
 * The caps the new Firestore rules (`firestore.rules.draft`, not published
 * yet) put on two fields the user writes, mirrored in the interface with the
 * SAME numbers (R9-945, S232). A write the rules refuse is retried by the
 * sync queue and dropped after 8 tries (R9-33): the user's text would be
 * lost, with only a "change lost" notice after the fact. So the interface
 * stops at the cap first, and says so.
 *
 * `__tests__/syncedFieldCapsRules.test.ts` reads the rules draft and fails
 * when its numbers stop matching these.
 *
 * Kept pure (no React, no storage): the screens and the collection helpers
 * read it.
 */

/**
 * `strOk(d, 'note', 200000, top)` in `entityOk`: the user's note on any
 * synced entity, in UTF-16 units (JS `.length`, like the rules' `size()`).
 */
export const NOTE_MAX_CHARS = 200_000;

/**
 * `d.tags.size() <= 200` in `tagsOk`: the collections (tags) of one
 * favorite. The rules also cap the joined characters at 40 000, but each
 * name the sheet creates has `maxLength={40}` (200 × 40 = 8 000), so the
 * count is the cap the interface can hit.
 */
export const COLLECTIONS_PER_FAVORITE_MAX = 200;

/**
 * Whether a note may be saved, the way `strOk` judges it: up to the cap; or
 * unchanged from the stored note; or, for a stored note already over the cap
 * (written before the rules, or on another device), any note SHORTER than
 * it, even if still over. The rules let a note over the cap be shortened, so
 * the interface must not be harder than them.
 *
 * `stored` is the note as the app holds it now (null/undefined: a new note).
 */
export function noteFitsCap(next: string, stored?: string | null): boolean {
  if (next.length <= NOTE_MAX_CHARS) return true;
  if (stored == null) return false;
  return next === stored || next.length < stored.length;
}

/**
 * Where a draft stands against the cap, for the notice under an editor:
 * - `ok`: within the cap, no notice.
 * - `over`: over the cap and not saveable (save is held, the notice says
 *   the cap and how long the note is).
 * - `shortened`: over the cap but saveable, because it is shorter than (or
 *   the same as) the stored note that was already over.
 */
export type NoteCapState = 'ok' | 'over' | 'shortened';

export function noteCapState(
  next: string,
  stored?: string | null,
): NoteCapState {
  if (next.length <= NOTE_MAX_CHARS) return 'ok';
  return noteFitsCap(next, stored) ? 'shortened' : 'over';
}

/**
 * A count for a notice: «200 000» in Spanish (a non-breaking space, so it
 * does not wrap), «200,000» in English.
 */
export function formatCapCount(n: number, language: string): string {
  const sep = language === 'en' ? ',' : ' ';
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/**
 * S236 — how long a cap notice stays on screen. Those notices (5 lines in
 * Spanish, with the number to shorten to at the end) stayed 3 s in the AVD:
 * too short to read (~25 words). As long as the other multi-line notices
 * (6 s, 4 lines). Here and not in the route file (`app/features/lectio.tsx`),
 * where a non-component export breaks Fast Refresh (D24-E).
 */
export const CAP_NOTICE_MS = 7000;

/**
 * Fills `{{count}}`, `{{max}}` and `{{room}}` in a notice from
 * `translations.ts` (the app's `.replace('{{…}}', …)` convention), with the
 * counts formatted.
 */
export function capNotice(
  template: string,
  values: {count?: number; max: number; room?: number},
  language: string,
): string {
  let out = template.replace('{{max}}', formatCapCount(values.max, language));
  if (values.count !== undefined) {
    out = out.replace('{{count}}', formatCapCount(values.count, language));
  }
  if (values.room !== undefined) {
    out = out.replace('{{room}}', formatCapCount(values.room, language));
  }
  return out;
}
