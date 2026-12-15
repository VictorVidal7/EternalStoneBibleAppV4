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
        file: 'x.c, líneas 2-4 (owner/clib 01234567)',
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
    expect(manifestLabel(URL_C)).toBe('x.c (owner/clib 01234567)');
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
    ).toBe('cpu-features.c, líneas 1-27 (platform/ndk 0bc34bb2)');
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
