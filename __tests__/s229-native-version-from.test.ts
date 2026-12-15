/**
 * R9-554 (S229, M1 of Duet P) — a native component taken from the NDK is
 * keyed by the NDK release that its `from` names, and its texts come from the
 * commit of THAT release's tag in platform/ndk.
 *
 * The 227 fixed the `from` of cpufeatures (avif is built with NDK r27 =
 * 27.0.12077973) but left the version `ndk-r27b` and the texts of r27b's
 * commit. `r27` is a prefix of `r27b`: the release is compared as a whole
 * token, not as a substring.
 */
import fs from 'fs';
import path from 'path';

type File = {url: string; file: string};
type Native = {name: string; version: string; from: string; files: File[]};

const MANIFEST = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../scripts/native-license-texts/MANIFEST.json'),
    'utf8',
  ),
) as Record<string, Native>;

/**
 * The peeled commit of each tag, measured with
 * `git ls-remote https://android.googlesource.com/platform/ndk` (S229).
 */
const NDK_TAG_COMMIT: Record<string, string> = {
  'ndk-r27': '9652d012f6d8cc9b4c2b2e01c2a105aeb059229a',
  'ndk-r27b': '0bc34bb24c55108cb127dd2a3cafc59cfbc524b9',
};

/**
 * The build number of each release (`Pkg.Revision` of `source.properties` of
 * the NDK installed under the Android SDK, S229). Duet R B1: a from saying
 * «NDK r27b = 27.0.12077973» is coherent with the version r27b and false.
 */
const NDK_BUILD: Record<string, string> = {
  'ndk-r27': '27.0.12077973',
  'ndk-r27b': '27.1.12297006',
};

const fromNdk = Object.entries(MANIFEST).filter(([, e]) =>
  /^ndk-r\d+[a-z]?$/.test(e.version),
);

describe('R9-554 (S229) — an NDK component matches the NDK of its from', () => {
  it('has at least one component versioned by an NDK release', () => {
    expect(fromNdk.map(([k]) => k).length).toBeGreaterThan(0);
  });

  it('names in its from the same release as its version (whole token)', () => {
    const wrong = fromNdk
      .map(([k, e]) => {
        const said = [...e.from.matchAll(/NDK (r\d+[a-z]?)(?![a-z0-9])/g)].map(
          m => m[1],
        );
        return {k, version: e.version.replace(/^ndk-/, ''), said};
      })
      .filter(({version, said}) => said.length !== 1 || said[0] !== version);
    expect(wrong).toEqual([]);
  });

  it('gives in its from, if any, the build number of that release', () => {
    const wrong = fromNdk
      .map(([k, e]) => ({
        k,
        build: NDK_BUILD[e.version],
        said: [...e.from.matchAll(/\b(\d+\.\d+\.\d{7,})\b/g)].map(m => m[1]),
      }))
      .filter(({build, said}) => !build || said.some(b => b !== build));
    expect(wrong).toEqual([]);
  });

  it('takes its platform/ndk texts from the commit of that release', () => {
    const wrong: string[] = [];
    for (const [k, e] of fromNdk) {
      const commit = NDK_TAG_COMMIT[e.version];
      expect([k, commit !== undefined]).toEqual([k, true]);
      for (const f of e.files) {
        const m = /platform\/ndk\/\+\/([0-9a-f]{40})\//.exec(f.url);
        if (m && m[1] !== commit) wrong.push(`${k}: ${f.url}`);
        if (m && !f.file.includes(commit.slice(0, 8))) {
          wrong.push(`${k}: ${f.file}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
