/**
 * 🔍 highlightMatches — PURE search-term highlighter for result snippets.
 *
 * Sprint 70. Lifted out of the search screen's inline `getHighlightedText`
 * (untested, screen-local) into a pure, unit-tested module — mirroring
 * [[testamentFilter]] which made the same move. It also UPGRADES the matcher to
 * be DIACRITIC-INSENSITIVE: searching "oracion" now highlights "oración",
 * "Espiritu" highlights "Espíritu", etc. — matching how the FTS search itself
 * folds accents — while the returned segments slice the ORIGINAL text so the
 * displayed words keep their accents.
 *
 * The matching runs over a length-PRESERVING fold (each UTF-16 unit folds to
 * exactly one unit: lower-cased + stripped of its combining diacritic), so the
 * match indices stay valid against the original `text` for slicing.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */

/** One run of result text, flagged whether it matched the query. */
export interface HighlightSegment {
  text: string;
  highlight: boolean;
}

/** Fold a single UTF-16 unit: lower-case + drop its combining diacritic. */
function foldChar(ch: string): string {
  const base = ch.toLowerCase().normalize('NFD')[0];
  return base ?? ch.toLowerCase();
}

/** Length-preserving fold (1 unit → 1 unit) so indices map back to `text`. */
function fold(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) out += foldChar(s[i]);
  return out;
}

/**
 * Public, length-preserving diacritic fold (lower-case + strip combining marks)
 * — shared so other search surfaces (e.g. the Notes-tab filter, Sprint 72) match
 * accents identically without re-implementing the fold.
 */
export function foldDiacritics(s: string): string {
  return fold(s);
}

// R9-431 — the highlight follows what the FTS search matched. The search
// (`sanitizeFtsQuery` → FTS5 `unicode61`) cuts text into tokens at anything
// that is not a letter or a number, matches whole tokens (a trailing `*` makes
// a prefix), keeps a quoted or punctuated term as an adjacent-token phrase, and
// reads a bare uppercase OR / AND / NOT between two terms as an operator. The
// old matcher split the query on spaces only and searched each piece as a
// substring: «God's» (straight apostrophe) never met «God’s» (curly), «love*»
// met nothing, and «OR» lit up «or» inside «por», «Lord», «glory».

/** A token run of `text`: its folded value and where it sits in `text`. */
interface TextToken {
  value: string;
  start: number;
  end: number;
}

/** One query term: adjacent folded tokens; the last one may be a prefix. */
interface QueryTerm {
  tokens: string[];
  prefixLast: boolean;
}

// Letters, numbers and combining marks make a token; anything else separates.
// Marks are kept inside a run (a decomposed accent does not split a word) and
// dropped from the compared value, as `unicode61` drops diacritics.
const TOKEN_RE = /[\p{L}\p{N}\p{M}]+/gu;
const BOOLEAN_KEYWORDS = new Set(['OR', 'AND', 'NOT']);
// Same rule as sanitizeFtsQuery: a bare word with a trailing `*`.
const PREFIX_WILDCARD_RE = /^[\p{L}\p{N}]+\*$/u;

function tokenize(foldedText: string): TextToken[] {
  const tokens: TextToken[] = [];
  for (const m of foldedText.matchAll(TOKEN_RE)) {
    const start = m.index ?? 0;
    tokens.push({
      value: m[0].replace(/\p{M}/gu, ''),
      start,
      end: start + m[0].length,
    });
  }
  return tokens;
}

/** Whitespace split that keeps a `"quoted run"` (auto-closed) as one piece —
 *  the same cut sanitizeFtsQuery makes. */
function splitQuery(input: string): string[] {
  const pieces: string[] = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length) break;
    let j = i;
    if (input[i] === '"') {
      j = i + 1;
      while (j < input.length && input[j] !== '"') j++;
      if (j < input.length) j++;
    } else {
      while (j < input.length && !/\s/.test(input[j])) j++;
    }
    pieces.push(input.slice(i, j));
    i = j;
  }
  return pieces;
}

/** The terms the FTS search matched for `query` (operators left out). */
function queryTerms(query: string): QueryTerm[] {
  const pieces = splitQuery(query.trim());
  const terms: QueryTerm[] = [];
  pieces.forEach((piece, index) => {
    if (BOOLEAN_KEYWORDS.has(piece)) {
      const isOperator =
        index > 0 &&
        index < pieces.length - 1 &&
        !BOOLEAN_KEYWORDS.has(pieces[index - 1]) &&
        !BOOLEAN_KEYWORDS.has(pieces[index + 1]);
      if (isOperator) return;
    }
    const prefixLast = PREFIX_WILDCARD_RE.test(piece);
    const tokens = tokenize(fold(piece)).map(t => t.value);
    if (tokens.length > 0) terms.push({tokens, prefixLast});
  });
  return terms;
}

/**
 * Split `text` into highlighted / plain segments for every term the FTS search
 * matched in `query` (whole tokens, `word*` as a prefix, a quoted or punctuated
 * term as one span over its adjacent tokens; diacritic- and case-insensitive).
 * Overlapping matches are merged. Returns a single non-highlighted segment when
 * the query is empty or nothing matches, so the caller can always render the
 * full text.
 */
export function highlightMatches(
  text: string,
  query: string,
): HighlightSegment[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [{text, highlight: false}];

  const textTokens = tokenize(fold(text));
  const matches: {start: number; end: number}[] = [];
  for (const term of terms) {
    const n = term.tokens.length;
    for (let i = 0; i + n <= textTokens.length; i++) {
      let ok = true;
      for (let j = 0; j < n && ok; j++) {
        const value = textTokens[i + j].value;
        const want = term.tokens[j];
        ok =
          value === want ||
          (term.prefixLast && j === n - 1 && value.startsWith(want));
      }
      if (ok) {
        matches.push({
          start: textTokens[i].start,
          end: textTokens[i + n - 1].end,
        });
      }
    }
  }
  if (matches.length === 0) return [{text, highlight: false}];

  // Merge overlapping / adjacent matches so a word found by two query terms is
  // not split into back-to-back highlighted spans.
  matches.sort((a, b) => a.start - b.start);
  const merged: {start: number; end: number}[] = [];
  for (const m of matches) {
    const last = merged[merged.length - 1];
    if (last && m.start <= last.end) {
      last.end = Math.max(last.end, m.end);
    } else {
      merged.push({...m});
    }
  }

  const parts: HighlightSegment[] = [];
  let lastIndex = 0;
  for (const m of merged) {
    if (m.start > lastIndex) {
      parts.push({text: text.slice(lastIndex, m.start), highlight: false});
    }
    parts.push({text: text.slice(m.start, m.end), highlight: true});
    lastIndex = m.end;
  }
  if (lastIndex < text.length) {
    parts.push({text: text.slice(lastIndex), highlight: false});
  }
  return parts;
}
