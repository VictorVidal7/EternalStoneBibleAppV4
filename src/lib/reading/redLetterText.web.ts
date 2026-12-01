/**
 * 🔴 redLetterText.web — web variant of redLetterText.ts (Phase 3).
 *
 * Native statically imports both red-letter arrays (src/lib/database/
 * bible-data-web-redletter.ts and bible-data-rvr1960-redletter.ts, ~163KB
 * each) — fine to bundle natively, since native already embeds the whole
 * Bible text too. The web build deliberately does NOT bundle Bible text data
 * into the JS (see data-loader.web.ts's header comment for the established
 * precedent): web instead fetches small data files at runtime from
 * https://eternalstonebible.github.io/packs/. This file mirrors that pattern
 * for red-letter data — it fetches one JSON pack PER VERSION (built by
 * scripts/build-web-packs.js directly from those same arrays) instead of
 * importing them, so Metro never bundles either array into the web build.
 *
 * Both versions, not just WEB, as of 2026-09-15. Until then this file knew
 * only about web-red-letter.json, so "Words of Christ" silently did nothing
 * for anyone reading in Spanish on the web — the native build has had
 * RVR1960 red-letter since 2026-08-18. RED_LETTER_PACKS below must stay in
 * sync with redLetterByVersion in redLetterText.ts (native) and with
 * RED_LETTER_SPECS in scripts/build-web-packs.js; a version in the native map
 * with no pack here reads red-letter-free on web while the UI says otherwise,
 * which is exactly the bug that was fixed.
 *
 * R9-78: that used to be the whole of it - three files each carrying a comment
 * asking the next person to remember, and nothing that DETECTED the day one of
 * them forgot. R9-13 IS that day. __tests__/redLetterPackParity.test.ts now
 * compares the three lists by value, ids and filenames both.
 *
 * `mergeRedLetterSpans` below is copied VERBATIM from redLetterText.ts — it
 * is a pure algorithm with no data dependency, so it needs no changes here.
 *
 * Para la gloria de Dios Todopoderoso ✨
 */
import type {LinkifiedSegment} from '@lib/references/parseReference';
// Type-only import: erased entirely at compile time (zero runtime code), so
// this does NOT bundle the underlying 163KB WEB_RED_LETTER array — it only
// reuses the row shape so this file doesn't have to redeclare it.
import type {RedLetterVerse} from '@lib/database/bible-data-web-redletter';

/**
 * R9-70: imported from the native sibling rather than redeclared, so the two
 * cannot drift. `mergeRedLetterSpans` below is a verbatim copy of native's and
 * returns this shape; a local duplicate would let a field added natively go
 * missing here with `tsc` green, since it resolves the bare specifier to the
 * native file. Type-only, so it is erased at compile time.
 */
import type {RedLetterRun} from './redLetterText';
import {withTimeout} from '@lib/utils/withTimeout';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {packVersionKey} from '@lib/database/pack-import';
import {sha256Hex} from '@lib/database/sha256';

export type {RedLetterRun};

/** R9-620 — the red-letter pack's deadline, headers and body (see below). */
export const RED_LETTER_TIMEOUT_MS = 30_000;

/**
 * Base URL for the web-only bootstrap packs. Duplicated from
 * data-loader.web.ts (not imported from it) — a parallel Phase 3 agent is
 * independently editing that file, and this module must not depend on it to
 * keep its own gate self-contained. Keep this definition in sync with
 * data-loader.web.ts's WEB_PACKS_BASE_URL if that ever changes.
 */
const WEB_PACKS_BASE_URL =
  process.env.EXPO_PUBLIC_WEB_PACKS_BASE_URL ??
  'https://eternalstonebible.github.io/packs/';

/**
 * Which reading versions have a red-letter pack on web, and what each pack
 * is called. The web counterpart of redLetterByVersion in redLetterText.ts:
 * same two version ids, so `hasRedLetterData` now answers identically on
 * both platforms. Filenames must match redLetterSpecs in
 * scripts/build-web-packs.js.
 */
export const RED_LETTER_PACKS: ReadonlyMap<string, string> = new Map([
  ['WEB', 'web-red-letter.json'],
  ['RVR1960', 'rvr1960-red-letter.json'],
]);

type SpanMap = Map<string, ReadonlyArray<[number, number]>>;

/**
 * R9-750 — the parts of web-bootstrap.json (scripts/build-web-packs.js) that
 * tie a red-letter pack to the text it was built against. Parsed JSON: the
 * fields are checked one by one, never trusted.
 */
interface BootstrapManifestPins {
  packs?: unknown;
  redLetter?: unknown;
}

function pinOf(
  entries: unknown,
  idField: 'id' | 'versionId',
  versionId: string,
): string | null {
  if (!Array.isArray(entries)) return null;
  const entry: unknown = entries.find(
    e => (e as Record<string, unknown> | null)?.[idField] === versionId,
  );
  const sha256 = (entry as {sha256?: unknown} | undefined)?.sha256;
  return typeof sha256 === 'string' ? sha256.toLowerCase() : null;
}

/** Loaded packs, keyed by version id. A present entry means "settled". */
const spansByVersion = new Map<string, SpanMap>();
/** In-flight loads, keyed by version id, so two callers share one fetch. */
const loadPromises = new Map<string, Promise<void>>();

/**
 * Whether `versionId` has real red-letter data — the web port of
 * redLetterText.ts's `hasRedLetterData`, and the single source of truth
 * callers should use instead of hardcoding version-id comparisons.
 *
 * R9-13: this export is NOT optional. `ReaderPreferencesSheet.tsx` imports
 * the BARE specifier `@lib/reading/redLetterText`, which Metro resolves to
 * THIS file in a web bundle, and calls it in the component body on every
 * render. While this file did not export it the binding was `undefined` and
 * the call threw `hasRedLetterData is not a function`, which the global
 * ErrorBoundary turned into a whole-app web crash on both screens that
 * render the sheet (the chapter reader and the dictionary entry). Neither
 * gate could see it: `tsc` has no platform awareness and resolves the bare
 * specifier to the native file, and jest runs a native preset.
 *
 * Deliberately synchronous and independent of `loadRedLetterSpans`:
 * availability is a property of the VERSION, not of whether that version's
 * pack has arrived yet. Answering "not available" while the fetch is in
 * flight would make the sheet's red-letter switch flip from disabled to
 * enabled a moment after opening.
 */
export function hasRedLetterData(versionId: string): boolean {
  return RED_LETTER_PACKS.has(versionId);
}

/**
 * The web half of native's `redLetterVersionIds` - see that function for why
 * both sides expose it (R9-78). Exported on BOTH siblings on purpose: the
 * parity gate then requires this one to keep existing, since native ⊆ web.
 */
export function redLetterVersionIds(): string[] {
  return [...RED_LETTER_PACKS.keys()];
}

/**
 * Fetches `versionId`'s red-letter pack and builds its lookup map.
 * Idempotent PER VERSION: a second call once that version is loaded resolves
 * immediately, and a second call while its load is in flight returns the
 * SAME promise rather than firing a second fetch. Two DIFFERENT versions
 * load independently, which matters because switching the UI language
 * switches the reading version (useBibleVersion.tsx) — the reader can ask
 * for RVR1960 while WEB is already cached, and must not get WEB's spans.
 *
 * Fails open: any failure (network error, non-200, bad JSON) is logged via
 * console.warn and leaves that version UNSETTLED rather than throwing — a
 * missing red-letter file must never break chapter reading, it should just
 * render with no red-letter highlighting, consistent with this feature's
 * "silently inert where there is no data" precedent from the native
 * implementation.
 *
 * R9-71: unsettled, not settled-empty, and the distinction is the whole
 * point. A failure used to `spansByVersion.set(versionId, new Map())`, which
 * is indistinguishable from "loaded, and this version has no spans" — so
 * nothing ever retried and red-letter stayed dead for the rest of the page's
 * life, while `hasRedLetterData` kept the preferences switch enabled and the
 * reader kept painting plain text with no explanation. One dropped request on
 * a flaky connection was enough, and it is easier to hit than it looks: a
 * GitHub Pages 404 is served with NO CORS header, so a cross-origin fetch
 * that receives one rejects with `TypeError: Failed to fetch` and lands in
 * this same catch. Now the in-flight entry is dropped instead, so the next
 * caller — the reader's effect on the next mount, version switch or toggle —
 * tries again. Retries are bounded by those call sites, not by a timer.
 *
 * A version with no pack AT ALL still settles for good, without a fetch:
 * that is a fact about the version, not a failure, and retrying it would walk
 * this path on every render.
 */
export async function loadRedLetterSpans(versionId: string): Promise<void> {
  if (spansByVersion.has(versionId)) return;
  const inFlight = loadPromises.get(versionId);
  if (inFlight) return inFlight;

  const file = RED_LETTER_PACKS.get(versionId);
  if (!file) {
    spansByVersion.set(versionId, new Map());
    return;
  }

  const promise = (async () => {
    try {
      // R9-620 — a deadline over headers and body. The pack is ~116 KB
      // (web-bootstrap.json), so a fixed 30 s still lets a ~4 KB/s
      // connection through. Timing out lands in the catch below: unsettled,
      // and the next caller retries.
      //
      // R9-750 — a span is a character offset into ONE build of the text.
      // Native bundles text and spans in the same build, so they always
      // match. Web gets them apart: the text is whatever this browser last
      // imported (data-loader.web.ts keeps the OLD text when an update does
      // not arrive or does not verify), the spans are whatever the server has
      // now. Offsets from one build over the text of another cut words in
      // half or paint words that are not Christ's. So the web takes native's
      // criterion — same build — through the manifest that publishes both:
      // the text this browser stored (packVersionKey, written only after a
      // verified import) must be the pack the manifest pins, and the
      // red-letter bytes must hash to the pin the same manifest gives them.
      // Anything else — no manifest, no stored version, a missing pin, either
      // mismatch — paints no red at all: plain text, never moved marks. It
      // stays unsettled like any failure (R9-71), so the next page load, once
      // the text has caught up, paints red again. The manifest goes first so
      // a browser on old text does not download the pack just to discard it.
      const rows = await withTimeout(
        async signal => {
          const manifestRes = await fetch(
            `${WEB_PACKS_BASE_URL}web-bootstrap.json`,
            {signal},
          );
          if (!manifestRes.ok) {
            throw new Error(
              `Red-letter manifest fetch failed: HTTP ${manifestRes.status}`,
            );
          }
          const manifest =
            (await manifestRes.json()) as BootstrapManifestPins | null;
          const textPin = pinOf(manifest?.packs, 'id', versionId);
          const storedText = await AsyncStorage.getItem(
            packVersionKey(versionId),
          );
          if (textPin === null || storedText?.toLowerCase() !== textPin) {
            throw new Error(
              `The ${versionId} text in this browser (version ` +
                `${storedText ?? 'none'}) is not the one the red-letter ` +
                `pack was built for (${textPin ?? 'no pin'}); no red letters.`,
            );
          }
          const redLetterPin = pinOf(
            manifest?.redLetter,
            'versionId',
            versionId,
          );
          if (redLetterPin === null) {
            throw new Error(
              `The manifest pins no red-letter pack for ${versionId}`,
            );
          }

          const res = await fetch(`${WEB_PACKS_BASE_URL}${file}`, {signal});
          if (!res.ok) {
            throw new Error(`Red-letter pack fetch failed: HTTP ${res.status}`);
          }
          const bytes = new Uint8Array(await res.arrayBuffer());
          const actual = sha256Hex(bytes);
          if (actual !== redLetterPin) {
            throw new Error(
              `Red-letter pack ${file} hashes to ${actual}, the manifest ` +
                `pins ${redLetterPin}; no red letters.`,
            );
          }
          return JSON.parse(
            new TextDecoder().decode(bytes),
          ) as RedLetterVerse[];
        },
        RED_LETTER_TIMEOUT_MS,
        `red-letter pack ${file}`,
      );
      const map: SpanMap = new Map();
      for (const entry of rows) {
        map.set(
          `${entry.book_id}|${entry.chapter}:${entry.verse}`,
          entry.spans,
        );
      }
      spansByVersion.set(versionId, map);
    } catch (error) {
      console.warn(
        `⚠️ [web] Red-letter pack load failed for ${versionId} (continuing without red-letter highlighting, will retry on the next request):`,
        error,
      );
      // Deliberately NOT settled into spansByVersion — see R9-71 above.
    }
  })();

  loadPromises.set(versionId, promise);
  // Dropped once settled, either way. On success `spansByVersion.has()`
  // short-circuits before this map is consulted again; on failure this is what
  // lets the next caller retry instead of awaiting a promise that already
  // lost. Registered OUT here rather than in a `finally` inside the closure on
  // purpose: the closure body runs synchronously up to its first `await`, so a
  // `fetch` that threw synchronously would run that `finally` BEFORE the
  // `loadPromises.set` above and leave the entry stuck forever — the exact
  // no-retry bug this is fixing, reintroduced through the back door. A `.then`
  // callback can only ever run in a later microtask, so the set always wins.
  void promise.then(() => loadPromises.delete(versionId));
  return promise;
}

/**
 * Signature-identical to redLetterText.ts's `getRedLetterSpans` as of
 * 2026-09-15 — `versionId` first. It used to take only (book, chapter,
 * verse), because this file knew about a single version; that arity
 * mismatch was a landmine, since the bare specifier resolves HERE on web
 * and a 4-argument native call would have silently read `versionId` as a
 * book number and returned undefined for every verse.
 *
 * Returns undefined until that version's pack has loaded, so callers should
 * await `loadRedLetterSpans(versionId)` first.
 */
export function getRedLetterSpans(
  versionId: string,
  bookNumber: number,
  chapter: number,
  verse: number,
): ReadonlyArray<[number, number]> | undefined {
  return spansByVersion
    .get(versionId)
    ?.get(`${bookNumber}|${chapter}:${verse}`);
}

export function mergeRedLetterSpans(
  text: string,
  linkSegments: ReadonlyArray<LinkifiedSegment>,
  spans: ReadonlyArray<[number, number]>,
): RedLetterRun[] {
  if (spans.length === 0) {
    return linkSegments.map(seg => ({
      text: seg.text,
      ref: seg.ref,
      isRedLetter: false,
    }));
  }
  const runs: RedLetterRun[] = [];
  let offset = 0;
  for (const seg of linkSegments) {
    const segStart = offset;
    const segEnd = offset + seg.text.length;
    offset = segEnd;
    if (seg.ref) {
      // A recognized cross-reference always keeps its link color/tap
      // affordance, even if it falls inside a red-letter span — two
      // simultaneous color signals on the same run would be ambiguous, and
      // the link's tappability is the more load-bearing one.
      runs.push({text: seg.text, ref: seg.ref, isRedLetter: false});
      continue;
    }
    // Split this plain (non-link) segment further wherever a red-letter
    // span boundary falls inside it, alternating red/non-red runs.
    let cursor = segStart;
    while (cursor < segEnd) {
      const activeSpan = spans.find(([s, e]) => s <= cursor && cursor < e);
      if (activeSpan) {
        const runEnd = Math.min(activeSpan[1], segEnd);
        runs.push({text: text.slice(cursor, runEnd), isRedLetter: true});
        cursor = runEnd;
      } else {
        const nextStart = spans
          .map(([s]) => s)
          .filter(s => s > cursor && s < segEnd)
          .sort((a, b) => a - b)[0];
        const runEnd = nextStart !== undefined ? nextStart : segEnd;
        runs.push({text: text.slice(cursor, runEnd), isRedLetter: false});
        cursor = runEnd;
      }
    }
  }
  // Drop any zero-length runs (can happen if a span boundary lands exactly
  // on a segment boundary) — they'd render as harmless but pointless empty
  // <Text> nodes.
  return runs.filter(r => r.text.length > 0);
}
