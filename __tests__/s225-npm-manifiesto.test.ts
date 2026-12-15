/**
 * R9-554 (npm, S225h) — the manifest of `scripts/build-third-party-licenses.js`:
 * a package with no license file of its own takes the text downloaded from
 * its repository at the commit (`gitHead`) or tag of ITS version, listed in
 * `scripts/npm-license-texts/MANIFEST.json` and kept there byte for byte. The
 * same rule as rule 4 of the Android list (same function).
 *
 * The first block runs the generator whole over fixtures (a lockfile, a
 * `node_modules` and a manifest folder written into a temp dir). The second
 * checks the committed manifest against its files and against the committed
 * `src/data/thirdPartyLicenses.json`.
 */
import {createHash} from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const {
  buildLicenseList,
  manifestText,
  manifestLabel,
  normalizeText,
} = require('../scripts/build-third-party-licenses');

type Ref = {file: string; hash: string};
type Pkg = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: Ref[];
  noticeTexts: Ref[];
};
type List = {packages: Pkg[]; texts: Record<string, string>};
type Entry = {version: string; url: string; file: string; sha256: string};

const sha256 = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');

const DOWNLOADED = 'MIT License\r\n\r\nCopyright (c) Fixture.  \r\n';
const OWN = 'Own LICENSE of the package';

/**
 * A whole generator run over fixtures. `pkgs` are `node_modules` paths (as in
 * the lockfile) with their version and files; `manifest` is written next to
 * the downloaded text (`fixture-LICENSE.txt`).
 */
function run(
  pkgs: Record<string, {version: string; files?: Record<string, string>}>,
  manifest: Record<string, Partial<Entry>>,
): List {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's225h-'));
  const lock = {
    lockfileVersion: 3,
    packages: {
      '': {name: 'root'},
      ...Object.fromEntries(
        Object.entries(pkgs).map(([p, {version}]) => [
          p,
          {version, license: 'MIT'},
        ]),
      ),
    },
  };
  for (const [p, {version, files}] of Object.entries(pkgs)) {
    const pkgDir = path.join(dir, p);
    fs.mkdirSync(pkgDir, {recursive: true});
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({version}),
    );
    for (const [f, text] of Object.entries(files ?? {})) {
      fs.writeFileSync(path.join(pkgDir, f), text);
    }
  }
  const licenseTexts = path.join(dir, 'texts');
  fs.mkdirSync(licenseTexts);
  fs.writeFileSync(path.join(licenseTexts, 'fixture-LICENSE.txt'), DOWNLOADED);
  const full: Record<string, Entry> = {};
  for (const [name, e] of Object.entries(manifest)) {
    full[name] = {
      version: '1.0.0',
      url: 'https://raw.githubusercontent.com/owner/repo/0123456789abcdef0123456789abcdef01234567/LICENSE',
      file: 'fixture-LICENSE.txt',
      sha256: sha256(Buffer.from(DOWNLOADED, 'utf8')),
      ...e,
    };
  }
  fs.writeFileSync(
    path.join(licenseTexts, 'MANIFEST.json'),
    JSON.stringify(full, null, 2),
  );
  return buildLicenseList({lock, nodeModulesParent: dir, licenseTexts});
}

const textsOf = (list: List, name: string, version?: string) => {
  const p = list.packages.find(
    x => x.name === name && (!version || x.version === version),
  )!;
  return p.licenseTexts.map(r => ({file: r.file, text: list.texts[r.hash]}));
};

describe('R9-554 (S225h) — the npm manifest of downloaded texts', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('gives a package without its own file the manifest text, saying where it comes from', () => {
    const list = run({'node_modules/lib': {version: '1.0.0'}}, {lib: {}});
    expect(textsOf(list, 'lib')).toEqual([
      {
        file: 'LICENSE (owner/repo 01234567)',
        text: 'MIT License\n\nCopyright (c) Fixture.',
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not use it when the lockfile has another version, and says so', () => {
    const list = run(
      {
        'node_modules/lib': {version: '2.0.0'},
        'node_modules/other': {version: '1.0.0'},
      },
      {lib: {}, other: {}},
    );
    expect(textsOf(list, 'lib')).toEqual([]);
    expect(textsOf(list, 'other')).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('lib@2.0.0 (manifest: 1.0.0)');
    expect(warn.mock.calls[0][0]).not.toContain('other@');
  });

  it('fails when the file does not have the sha256 of the manifest', () => {
    expect(() =>
      run(
        {'node_modules/lib': {version: '1.0.0'}},
        {lib: {sha256: '0'.repeat(64)}},
      ),
    ).toThrow(
      `lib: fixture-LICENSE.txt has sha256 ${sha256(
        Buffer.from(DOWNLOADED, 'utf8'),
      )}, the manifest says ${'0'.repeat(64)}`,
    );
  });

  it("never replaces the package's own file", () => {
    const list = run(
      {'node_modules/lib': {version: '1.0.0', files: {LICENSE: OWN}}},
      {lib: {sha256: '0'.repeat(64)}},
    );
    expect(textsOf(list, 'lib')).toEqual([{file: 'LICENSE', text: OWN}]);
  });

  it('takes `<name>@<version>` keys for a package present in two versions', () => {
    const list = run(
      {
        'node_modules/lib': {version: '2.0.0'},
        'node_modules/a/node_modules/lib': {version: '1.0.0'},
      },
      {'lib@1.0.0': {}, 'lib@2.0.0': {version: '2.0.0'}},
    );
    expect(textsOf(list, 'lib', '1.0.0')).toHaveLength(1);
    expect(textsOf(list, 'lib', '2.0.0')).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('names a commit by its first 8 characters, and ignores Object.prototype names', () => {
    expect(
      manifestLabel(
        'https://raw.githubusercontent.com/react/metro/b71015ef83904e7086342ddb72205b7242dcd129/LICENSE',
      ),
    ).toBe('LICENSE (react/metro b71015ef)');
    expect(manifestText('constructor', '1.0.0', {}, () => null)).toBeNull();
  });
});

describe('R9-554 (S225h) — the committed npm manifest', () => {
  const dir = path.join(__dirname, '../scripts/npm-license-texts');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8'),
  ) as Record<string, Entry>;
  const list = require('../src/data/thirdPartyLicenses.json') as List;
  const nameOf = (key: string, e: Entry) =>
    key.endsWith('@' + e.version)
      ? key.slice(0, -('@' + e.version).length)
      : key;

  it('has every file with the sha256 it lists, and no file unlisted', () => {
    const listed = new Set(Object.values(manifest).map(e => e.file));
    for (const [key, e] of Object.entries(manifest)) {
      const bytes = fs.readFileSync(path.join(dir, e.file));
      expect([key, sha256(bytes)]).toEqual([key, e.sha256]);
      expect(e.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
    }
    const onDisk = fs.readdirSync(dir).filter(f => f.endsWith('.txt'));
    expect(onDisk.sort()).toEqual([...listed].sort());
  });

  it('is what the committed list carries for each package, at its version', () => {
    for (const [key, e] of Object.entries(manifest)) {
      const name = nameOf(key, e);
      const p = list.packages.find(
        x => x.name === name && x.version === e.version,
      );
      expect([key, p ? p.version : null]).toEqual([key, e.version]);
      const text = normalizeText(
        fs.readFileSync(path.join(dir, e.file), 'utf8'),
      );
      expect([
        key,
        p!.licenseTexts.map(r => ({file: r.file, text: list.texts[r.hash]})),
      ]).toEqual([key, [{file: manifestLabel(e.url), text}]]);
    }
  });

  it('gives expo-router and @expo/ui the LICENSE of expo/expo at their gitHead', () => {
    for (const name of ['expo-router', '@expo/ui']) {
      expect(manifest[name].url).toBe(
        'https://raw.githubusercontent.com/expo/expo/9a08ef16f8abc1788dec0014612be5eeb5dc03af/LICENSE',
      );
      expect(manifest[name].sha256).toBe(
        'fb3ca4a837f5779e83cef89b78253a8949cfb9429c340309f62d0465ec6610b4',
      );
      expect(
        list.packages.find(p => p.name === name)!.licenseTexts,
      ).toHaveLength(1);
    }
  });
});
