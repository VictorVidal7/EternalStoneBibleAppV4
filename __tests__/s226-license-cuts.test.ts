/**
 * R9-554 (S226n2) — a manifest file may be an exact CUT of a downloaded
 * source: `{url, file, sha256, lines: [first, last], sourceSha256}`, for a
 * license that lives only in the header of a source file (dtoa, the regex of
 * Spencer, divsufsort…). `file` holds exactly lines first..last (1-based,
 * inclusive, each with its `\n`) of the download; `sha256` is the cut's and
 * `sourceSha256` the whole download's, so it can be checked again with curl.
 * The label says the lines. Also: labels for googlesource and sourceforge
 * URLs, in the same `name (repo ref)` style as raw GitHub.
 *
 * Shared code: `manifestTexts`/`manifestFiles`/`manifestLabel` of
 * build-third-party-licenses.js, used by both lists.
 */
import {createHash} from 'crypto';

const {
  manifestTexts,
  manifestFiles,
  manifestLabel,
} = require('../scripts/build-third-party-licenses');

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

const SOURCE =
  '/*\n * Copyright (c) 1998 Someone\n *\n * Permission granted.\n */\n\n#include <x.h>\nint main() {}\n';
const CUT = ' * Copyright (c) 1998 Someone\n *\n * Permission granted.\n';
const URL_C =
  'https://raw.githubusercontent.com/owner/clib/0123456789abcdef0123456789abcdef01234567/src/x.c';

const cutEntry = (over: Record<string, unknown> = {}) => ({
  version: '1.0',
  files: [
    {
      url: URL_C,
      file: 'owner-clib-x.c.txt',
      sha256: sha256(CUT),
      lines: [2, 4],
      sourceSha256: sha256(SOURCE),
      ...over,
    },
  ],
});
const read = (files: Record<string, string>) => (f: string) =>
  Buffer.from(files[f], 'utf8');

describe('R9-554 (S226n2) — a manifest file that is a cut of a source', () => {
  it('the cut is lines 2-4 of the source, byte for byte', () => {
    expect(SOURCE.split('\n').slice(1, 4).join('\n') + '\n').toBe(CUT);
  });

  it('gives the cut as the text, labelled with its lines', () => {
    const t = manifestTexts(
      'clib',
      '1.0',
      {clib: cutEntry()},
      read({'owner-clib-x.c.txt': CUT}),
    );
    expect(t).toEqual([
      {
        file: 'src/x.c, líneas 2-4 (owner/clib 01234567)',
        text: '* Copyright (c) 1998 Someone\n *\n * Permission granted.',
      },
    ]);
  });

  it('fails when the file does not have as many lines as the cut says', () => {
    const three = cutEntry({lines: [2, 5]});
    expect(() =>
      manifestTexts(
        'clib',
        '1.0',
        {clib: three},
        read({'owner-clib-x.c.txt': CUT}),
      ),
    ).toThrow('clib: owner-clib-x.c.txt is not lines 2-5 (4 lines)');
    const noEol = CUT.slice(0, -1);
    expect(() =>
      manifestTexts(
        'clib',
        '1.0',
        {clib: cutEntry({sha256: sha256(noEol)})},
        read({'owner-clib-x.c.txt': noEol}),
      ),
    ).toThrow('is not lines 2-4');
  });

  it('wants lines and sourceSha256 together, and well formed', () => {
    const files = (over: Record<string, unknown>) =>
      manifestFiles('clib', cutEntry(over));
    const without = (k: string) => {
      const e = cutEntry();
      delete (e.files[0] as Record<string, unknown>)[k];
      return () => manifestFiles('clib', e);
    };
    expect(without('sourceSha256')).toThrow(
      'a cut needs both lines and sourceSha256',
    );
    expect(without('lines')).toThrow('a cut needs both lines and sourceSha256');
    for (const lines of [[3, 2], [0, 2], [1.5, 2], [1], '1-2', [1, 2, 3]]) {
      expect(() => files({lines})).toThrow(
        'lines must be [first, last], 1 <= first <= last',
      );
    }
    for (const s of ['abc', 'A'.repeat(64), 7]) {
      expect(() => files({sourceSha256: s})).toThrow(
        'sourceSha256 must be 64 hex digits',
      );
    }
    expect(files({lines: [4, 4]})).toHaveLength(1);
  });

  it('keeps a file without lines as before', () => {
    expect(manifestLabel(URL_C)).toBe('src/x.c (owner/clib 01234567)');
  });
});

describe('R9-554 (S226n2) — labels for googlesource and sourceforge', () => {
  it('names the repo path and the short ref, like raw GitHub', () => {
    expect(
      manifestLabel(
        'https://chromium.googlesource.com/libyuv/libyuv/+/679e851f653866a49e21f69fe8380bd20123f0ee/LICENSE?format=TEXT',
      ),
    ).toBe('LICENSE (libyuv/libyuv 679e851f)');
    expect(
      manifestLabel(
        'https://android.googlesource.com/platform/ndk/+/0bc34bb24c55108cb127dd2a3cafc59cfbc524b9/sources/android/cpufeatures/cpu-features.c?format=TEXT',
        [1, 27],
      ),
    ).toBe(
      'sources/android/cpufeatures/cpu-features.c, líneas 1-27 (platform/ndk 0bc34bb2)',
    );
    expect(
      manifestLabel(
        'https://sourceforge.net/p/giflib/code/ci/5.2.1/tree/COPYING?format=raw',
      ),
    ).toBe('COPYING (giflib 5.2.1)');
    expect(manifestLabel('https://www.example.org/a/copyright.html')).toBe(
      'copyright.html (www.example.org)',
    );
  });
});

describe('R9-554 (S226n2) — a label below the repo root keeps its path', () => {
  const DIRS = [
    'native-license-texts',
    'npm-license-texts',
    'android-license-texts',
  ];
  type F = {url: string; lines?: [number, number]};
  const {
    manifestFiles: filesOf,
  } = require('../scripts/build-third-party-licenses');
  const manifest = (d: string) =>
    JSON.parse(
      require('fs').readFileSync(
        require('path').join(__dirname, '../scripts', d, 'MANIFEST.json'),
        'utf8',
      ),
    ) as Record<string, Record<string, unknown>>;

  it('tells icu from mini_chromium, and hermes-regex from llvh', () => {
    expect(
      manifestLabel(
        'https://raw.githubusercontent.com/chromium/mini_chromium/7477036e238e54f220bed206f71036db8064dd34/base/third_party/icu/LICENSE',
      ),
    ).toBe('base/third_party/icu/LICENSE (chromium/mini_chromium 7477036e)');
    const n = manifest('native-license-texts');
    const labels = (k: string) =>
      (filesOf(k, n[k]) as F[]).map(f => manifestLabel(f.url, f.lines));
    expect(labels('icu@60')).not.toEqual(labels('mini_chromium@7477036e'));
    expect(labels('hermes-regex@hermes-v250829098.0.16')).toEqual([
      'include/hermes/Regex/LICENSE.TXT (facebook/hermes hermes-v250829098.0.16)',
    ]);
    expect(labels('llvh@c179d7b0')[1]).toBe(
      'external/llvh/include/llvh/Support/LICENSE.TXT (facebook/hermes hermes-v250829098.0.16)',
    );
  });

  it('gives no entry of any manifest two equal labels, and keeps the root ones as they were', () => {
    const all = new Map<string, string>();
    for (const d of DIRS) {
      for (const [k, e] of Object.entries(manifest(d))) {
        const ls = (filesOf(k, e) as F[]).map(f =>
          manifestLabel(f.url, f.lines),
        );
        expect([d, k, new Set(ls).size]).toEqual([d, k, ls.length]);
        ls.forEach(l => all.set(l, k));
      }
    }
    // A root file: just its name, as before S226n2.
    expect(all.get('LICENSE (facebook/zstd 1dbc2e09)')).toBe('zstd@1dbc2e09');
  });

  it('S227: gives two different sources two different labels, across the entries of all manifests', () => {
    // The bug of S226n2 was BETWEEN entries (icu@60 and mini_chromium, both
    // «LICENSE (chromium/mini_chromium 7477036e)»). Entries may share a
    // label only when they share the source (Fresco's 15 artifacts, one
    // LICENSE at v3.6.0).
    const sources = new Map<string, Set<string>>();
    for (const d of DIRS) {
      for (const [k, e] of Object.entries(manifest(d))) {
        for (const f of filesOf(k, e) as F[]) {
          const l = manifestLabel(f.url, f.lines);
          const s = sources.get(l) ?? new Set<string>();
          s.add(`${f.url} ${f.lines ?? ''}`);
          sources.set(l, s);
        }
      }
    }
    expect(sources.size).toBeGreaterThan(0);
    const shared = [...sources].filter(([, s]) => s.size > 1);
    expect(shared.map(([l, s]) => [l, [...s]])).toEqual([]);
  });
});
