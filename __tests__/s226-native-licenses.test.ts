/**
 * R9-554 (S226i) — the C/C++ of third parties compiled INTO the app's `.so`:
 * `scripts/native-license-texts/MANIFEST.json` (keyed `<name>@<version>`,
 * from the table and annexes A, B and C of informe s225d) and the Android
 * generator, which adds each component to `packages` with `nativeIn` (the
 * `.so`) and `nativeFrom` (the artifact that brings it), its texts in the same
 * `texts`.
 *
 * The first block checks the committed manifest: every file exists with its
 * sha256, comes from raw.githubusercontent.com, and nothing on disk is
 * unlisted. The second runs the generator whole over fixtures (the real list
 * needs `android/` and Gradle, which are not in git).
 */
import {createHash} from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const {
  buildAndroidLicenseList,
  readNativeComponents,
  manifestLabel,
} = require('../scripts/build-android-licenses');

type Ref = {file: string; hash: string};
type Pkg = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: Ref[];
  noticeTexts: Ref[];
  nativeIn?: string[];
  nativeFrom?: string;
};
type List = {packages: Pkg[]; texts: Record<string, string>};
type File = {url: string; file: string; sha256: string};
type Native = {
  name: string;
  version: string;
  license: string;
  in: string[];
  from: string;
  files: File[];
};

const sha256 = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');

const DIR = path.join(__dirname, '../scripts/native-license-texts');
const MANIFEST = JSON.parse(
  fs.readFileSync(path.join(DIR, 'MANIFEST.json'), 'utf8'),
) as Record<string, Native>;

describe('R9-554 (S226i) — the committed native manifest', () => {
  it('keys each component <name>@<version>, with its license, its .so and where they come from', () => {
    expect(Object.keys(MANIFEST).length).toBeGreaterThan(0);
    for (const [key, e] of Object.entries(MANIFEST)) {
      expect(key).toBe(`${e.name}@${e.version}`);
      expect(typeof e.license).toBe('string');
      expect(e.license.length).toBeGreaterThan(0);
      expect(typeof e.from).toBe('string');
      expect(e.in.length).toBeGreaterThan(0);
      for (const so of e.in)
        expect([key, so]).toEqual([key, expect.stringMatching(/^lib.+\.so$/)]);
      expect(Array.isArray(e.files)).toBe(true);
    }
  });

  it('has every file with the sha256 it lists, only raw GitHub URLs, and no file unlisted', () => {
    const listed = new Set<string>();
    for (const [key, e] of Object.entries(MANIFEST)) {
      for (const f of e.files) {
        listed.add(f.file);
        const bytes = fs.readFileSync(path.join(DIR, f.file));
        expect([key, f.file, sha256(bytes)]).toEqual([key, f.file, f.sha256]);
        expect(f.url).toMatch(
          /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/.+/,
        );
        // Never the SPDX template (gap 12 of informe s225d).
        expect(f.url).not.toMatch(/spdx\/license-list-data/);
      }
    }
    const onDisk = fs.readdirSync(DIR).filter(f => f.endsWith('.txt'));
    expect(onDisk.sort()).toEqual([...listed].sort());
  });

  it('keeps the choices of the task: libwebp with PATENTS, zstd under BSD, SQLite and the blocked hosts without text', () => {
    const names = (k: string) =>
      MANIFEST[k].files.map(f => manifestLabel(f.url));
    expect(names('libwebp@1.3.2')).toEqual([
      'COPYING (webmproject/libwebp v1.3.2)',
      'PATENTS (webmproject/libwebp v1.3.2)',
    ]);
    expect(MANIFEST['zstd@1dbc2e09'].license).toBe('BSD-3-Clause');
    expect(names('zstd@1dbc2e09')).toEqual([
      'LICENSE (facebook/zstd 1dbc2e09)',
    ]);
    expect(MANIFEST['sqlite@3.50.3'].license).toBe('blessing');
    for (const k of ['sqlite@3.50.3', 'libyuv@464c51a0', 'lss@ed31caa6']) {
      expect([k, MANIFEST[k].files]).toEqual([k, []]);
    }
  });

  it('gives the generator one text per file, checked', () => {
    const native = readNativeComponents(DIR) as {
      name: string;
      texts: {file: string; text: string}[];
    }[];
    expect(native.map(c => c.name).sort()).toEqual(
      Object.values(MANIFEST)
        .map(e => e.name)
        .sort(),
    );
    for (const c of native) {
      const e = Object.values(MANIFEST).find(x => x.name === c.name)!;
      expect([c.name, c.texts.map(t => t.file)]).toEqual([
        c.name,
        e.files.map(f => manifestLabel(f.url)),
      ]);
    }
  });
});

/** A zip with stored (uncompressed) entries: enough for the generator's reader. */
function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const TEXT = 'BSD License\r\n\r\nCopyright (c) Native fixture.  \r\n';

/**
 * A whole generator run: one Maven library (with its own LICENSE) and a
 * native manifest folder (`native`, or the folder `nativeDir`), or none.
 */
function run(
  native?: Record<string, unknown>,
  nativeDir?: string,
): Promise<List> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's226i-'));
  const coord = 'a.b:lib:1.0';
  const deps = path.join(dir, 'deps.xml');
  fs.writeFileSync(
    deps,
    `<dependencies><package roots="${coord}@jar"><dependency name="${coord}@jar"/></package></dependencies>`,
  );
  const pomDir = path.join(dir, 'poms');
  fs.mkdirSync(pomDir);
  fs.writeFileSync(
    path.join(pomDir, coord.replace(/:/g, '__') + '.pom'),
    '<project><licenses><license><name>MIT License</name></license></licenses></project>',
  );
  const gradleCache = path.join(dir, 'gradle');
  const jarDir = path.join(gradleCache, 'a.b', 'lib', '1.0', 'h');
  fs.mkdirSync(jarDir, {recursive: true});
  fs.writeFileSync(
    path.join(jarDir, 'lib-1.0.jar'),
    storedZip({'META-INF/LICENSE': 'Own LICENSE inside the jar'}),
  );
  const nodeModules = path.join(dir, 'node_modules');
  fs.mkdirSync(nodeModules);
  const jsList = path.join(dir, 'js.json');
  fs.writeFileSync(jsList, JSON.stringify({packages: []}));
  const licenseTexts = path.join(dir, 'texts');
  fs.mkdirSync(licenseTexts);
  let nativeTexts: string | undefined = nativeDir;
  if (native) {
    nativeTexts = path.join(dir, 'native');
    fs.mkdirSync(nativeTexts);
    fs.writeFileSync(path.join(nativeTexts, 'fixture-COPYING.txt'), TEXT);
    fs.writeFileSync(
      path.join(nativeTexts, 'MANIFEST.json'),
      JSON.stringify(native, null, 2),
    );
  }
  return buildAndroidLicenseList({
    deps,
    pomDir,
    gradleCache,
    nodeModules,
    jsList,
    licenseTexts,
    nativeTexts,
    out: path.join(dir, 'out.json'),
    fetch: false,
  });
}

const COPYING = {
  url: 'https://raw.githubusercontent.com/owner/clib/v2.1/COPYING',
  file: 'fixture-COPYING.txt',
  sha256: sha256(Buffer.from(TEXT, 'utf8')),
};
const COMPONENTS = {
  'clib@2.1': {
    name: 'clib',
    version: '2.1',
    license: 'BSD-3-Clause',
    in: ['libone.so', 'libtwo.so'],
    from: 'a.b:lib 1.0',
    files: [COPYING],
  },
  'nolib@0.9': {
    name: 'nolib',
    version: '0.9',
    license: 'blessing',
    in: ['libone.so'],
    from: 'a.b:lib 1.0',
    files: [],
  },
};

describe('R9-554 (S226i) — the generator adds the C/C++ of the .so', () => {
  it('lists each component with nativeIn, nativeFrom and its texts', async () => {
    const list = await run(COMPONENTS);
    const pkg = (n: string) => list.packages.find(p => p.name === n)!;
    expect(pkg('a.b:lib').nativeIn).toBeUndefined();
    const c = pkg('clib');
    expect(c).toMatchObject({
      version: '2.1',
      license: 'BSD-3-Clause',
      nativeIn: ['libone.so', 'libtwo.so'],
      nativeFrom: 'a.b:lib 1.0',
      noticeTexts: [],
    });
    expect(
      c.licenseTexts.map(r => ({file: r.file, text: list.texts[r.hash]})),
    ).toEqual([
      {
        file: 'COPYING (owner/clib v2.1)',
        text: 'BSD License\n\nCopyright (c) Native fixture.',
      },
    ]);
    expect(pkg('nolib')).toMatchObject({
      license: 'blessing',
      licenseTexts: [],
      nativeIn: ['libone.so'],
    });
  });

  it('adds nothing without a native folder', async () => {
    const list = await run();
    expect(list.packages.map(p => p.name)).toEqual(['a.b:lib']);
  });

  it('fails on a wrong sha256, a key that is not <name>@<version>, or no .so', async () => {
    await expect(
      run({
        'clib@2.1': {
          ...COMPONENTS['clib@2.1'],
          files: [{...COPYING, sha256: '0'.repeat(64)}],
        },
      }),
    ).rejects.toThrow('clib: fixture-COPYING.txt has sha256');
    await expect(run({clib: COMPONENTS['clib@2.1']})).rejects.toThrow(
      'the key is not <name>@<version>',
    );
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], in: []}}),
    ).rejects.toThrow('needs in, a list of .so');
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], files: undefined}}),
    ).rejects.toThrow('needs files');
  });

  it('takes the committed manifest whole: every component, with its .so', async () => {
    const list = await run(undefined, DIR);
    for (const e of Object.values(MANIFEST)) {
      const p = list.packages.find(
        x => x.name === e.name && x.version === e.version,
      );
      expect([
        e.name,
        p?.nativeIn,
        p?.nativeFrom,
        p?.licenseTexts.length,
      ]).toEqual([e.name, e.in, e.from, e.files.length]);
    }
    expect(list.packages).toHaveLength(1 + Object.keys(MANIFEST).length);
  });
});
