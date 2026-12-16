/**
 * R9-945 (S232) — the interface caps the note and a favorite's collections
 * at the SAME numbers as the Firestore rules draft. This file reads
 * `firestore.rules.draft` and fails when its numbers stop matching the
 * constants of `src/lib/limits/syncedFieldCaps.ts`: whoever changes one has
 * to change the other.
 *
 * It also covers the pure judgement the screens share (`noteFitsCap`,
 * `noteCapState`): the rules' `strOk` lets a note already over the cap be
 * SHORTENED, so the interface must too.
 */
import {readFileSync} from 'fs';
import {join} from 'path';
import {
  COLLECTIONS_PER_FAVORITE_MAX,
  NOTE_MAX_CHARS,
  capNotice,
  formatCapCount,
  noteCapState,
  noteFitsCap,
} from '../src/lib/limits/syncedFieldCaps';
import {translations} from '../src/i18n/translations';

const rules = readFileSync(join(__dirname, '..', 'firestore.rules.draft'), {
  encoding: 'utf8',
});

/** Every number a pattern captures in the draft (one expected). */
function capturedNumbers(re: RegExp): number[] {
  return Array.from(rules.matchAll(re), m => Number(m[1]));
}

describe('the caps match firestore.rules.draft', () => {
  it("note: strOk(d, 'note', N …) in entityOk is NOTE_MAX_CHARS", () => {
    const found = capturedNumbers(/strOk\(\s*d\s*,\s*'note'\s*,\s*(\d+)/g);
    expect(found).toEqual([NOTE_MAX_CHARS]);
  });

  it('tags: d.tags.size() <= N in tagsOk is COLLECTIONS_PER_FAVORITE_MAX', () => {
    const found = capturedNumbers(/d\.tags\.size\(\)\s*<=\s*(\d+)/g);
    expect(found).toEqual([COLLECTIONS_PER_FAVORITE_MAX]);
  });
});

describe('noteFitsCap / noteCapState — the rules’ strOk, in the interface', () => {
  const at = 'a'.repeat(NOTE_MAX_CHARS);
  const over = at + 'b';

  it('up to the cap fits, one more does not (new note)', () => {
    expect(noteFitsCap(at)).toBe(true);
    expect(noteCapState(at)).toBe('ok');
    expect(noteFitsCap(over)).toBe(false);
    expect(noteFitsCap(over, '')).toBe(false);
    expect(noteCapState(over, null)).toBe('over');
  });

  it('counts UTF-16 units, like the rules (an emoji is 2)', () => {
    const emojis = '🙏'.repeat(NOTE_MAX_CHARS / 2);
    expect(noteFitsCap(emojis)).toBe(true);
    expect(noteFitsCap(emojis + 'x')).toBe(false);
  });

  it('a stored note within the cap cannot grow past it', () => {
    expect(noteFitsCap(over, at)).toBe(false);
    expect(noteCapState(over, at)).toBe('over');
  });

  it('a stored note over the cap: unchanged or shorter fits, longer or equal-length other text does not', () => {
    const stored = 'x'.repeat(NOTE_MAX_CHARS + 50);
    expect(noteCapState(stored, stored)).toBe('shortened');
    expect(noteFitsCap(stored.slice(1), stored)).toBe(true);
    expect(noteCapState(stored.slice(1), stored)).toBe('shortened');
    expect(noteFitsCap(stored + 'y', stored)).toBe(false);
    expect(noteFitsCap('y' + stored.slice(1), stored)).toBe(false);
    // Shortened under the cap is simply ok.
    expect(noteCapState('corta', stored)).toBe('ok');
  });
});

describe('the notices say the cap (es and en)', () => {
  it('formats the counts per language', () => {
    expect(formatCapCount(200000, 'es')).toBe('200 000');
    expect(formatCapCount(200000, 'en')).toBe('200,000');
    expect(formatCapCount(200, 'es')).toBe('200');
  });

  it.each(['es', 'en'] as const)('%s: every notice carries {{max}}', lang => {
    const tr = translations[lang];
    for (const tpl of [
      tr.notes.tooLong,
      tr.notes.overCapKept,
      tr.lectio.noteTooLong,
      tr.collections.full,
    ]) {
      expect(tpl).toContain('{{max}}');
    }
    expect(
      capNotice(
        tr.notes.tooLong,
        {count: NOTE_MAX_CHARS + 1, max: NOTE_MAX_CHARS},
        lang,
      ),
    ).toContain(formatCapCount(NOTE_MAX_CHARS, lang));
    expect(
      capNotice(tr.collections.full, {max: COLLECTIONS_PER_FAVORITE_MAX}, lang),
    ).toContain('200');
  });
});
