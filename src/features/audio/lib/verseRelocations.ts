/**
 * Verses that one Bible version places in a different chapter than another
 * (R9-772). Pure data + lookup, mirror of coldStartRestore.ts.
 *
 * Measured over `assets/bible-seed.db` (S200, dV): between RVR1960 and WEB the
 * only RELOCATED passage is the doxology of Romans — 16:25-27 in RVR1960 and
 * 14:24-26 in WEB. The other differences (Luke 17:36, Acts 8:37, 15:34, 24:7)
 * are verses WEB omits, with no counterpart: the next-verse rule of
 * `verseIndexForNumber` (R9-746) already handles them. The downloadable packs
 * (KJV, BSB, RV1909, SSE1569) keep the doxology at 16:25-27, like RVR1960.
 *
 * Each entry is symmetric: a verse in either range maps to the same offset in
 * the other. Callers only consult it when the verse number is MISSING from the
 * chapter they loaded, so no version id is needed.
 */

interface VerseRange {
  chapter: number;
  firstVerse: number;
}

interface VerseRelocation {
  bookId: number;
  a: VerseRange;
  b: VerseRange;
  count: number;
}

const VERSE_RELOCATIONS: readonly VerseRelocation[] = [
  // Romans: the doxology, 16:25-27 (RVR1960, KJV, …) ↔ 14:24-26 (WEB).
  {
    bookId: 45,
    a: {chapter: 16, firstVerse: 25},
    b: {chapter: 14, firstVerse: 24},
    count: 3,
  },
];

function offsetIn(
  range: VerseRange,
  chapter: number,
  verse: number,
  count: number,
) {
  if (chapter !== range.chapter) return -1;
  const offset = verse - range.firstVerse;
  return offset >= 0 && offset < count ? offset : -1;
}

/**
 * Where another version places `bookId chapter:verse`, or null when the verse
 * is not in a relocated passage.
 */
export function relocatedVerse(
  bookId: number,
  chapter: number,
  verse: number,
): {chapter: number; verse: number} | null {
  for (const r of VERSE_RELOCATIONS) {
    if (r.bookId !== bookId) continue;
    const inA = offsetIn(r.a, chapter, verse, r.count);
    if (inA >= 0) return {chapter: r.b.chapter, verse: r.b.firstVerse + inA};
    const inB = offsetIn(r.b, chapter, verse, r.count);
    if (inB >= 0) return {chapter: r.a.chapter, verse: r.a.firstVerse + inB};
  }
  return null;
}
