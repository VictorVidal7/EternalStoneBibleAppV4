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
 *
 * S226n2: every component has a text. A license that lives only in a source
 * header is the exact cut of it (`lines`, `sourceSha256`) at the version;
 * googlesource (base64, stored decoded) and sourceforge are allowed hosts;
 * libyuv is keyed by the LIBYUV_VERSION of the binary (1895) and dav1d by its
 * `dav1d_version()` (1.4.2-15-g2355eeb); cpufeatures of the NDK is added.
 */
import {createHash} from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const {
  buildAndroidLicenseList,
  readNativeComponents,
  manifestLabel,
  nativeFromMissing,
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
type List = {scope: string; packages: Pkg[]; texts: Record<string, string>};

/** The N of «; plus N C/C++ components compiled into the .so» of the scope. */
const nativeInScope = (list: List) => {
  const m =
    / plus (\d+) C\/C\+\+ components compiled into the \.so \(nativeIn, nativeFrom\)$/.exec(
      list.scope,
    );
  expect([list.scope, m !== null]).toEqual([list.scope, true]);
  return Number(m![1]);
};
type File = {
  url: string;
  file: string;
  sha256: string;
  lines?: [number, number];
  sourceSha256?: string;
  note?: string;
};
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

/** A component of the manifest; fails by an assertion, not a TypeError, when it is missing. */
const entry = (k: string): Native => {
  expect([k, MANIFEST[k] !== undefined]).toEqual([k, true]);
  return MANIFEST[k];
};
const names = (k: string) =>
  entry(k).files.map(f => manifestLabel(f.url, f.lines));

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

  it('has every file with the sha256 it lists, from the project at its version, and no file unlisted', () => {
    const listed = new Set<string>();
    for (const [key, e] of Object.entries(MANIFEST)) {
      for (const f of e.files) {
        listed.add(f.file);
        const bytes = fs.readFileSync(path.join(DIR, f.file));
        expect([key, f.file, sha256(bytes)]).toEqual([key, f.file, f.sha256]);
        // Raw GitHub, or (S226n2) googlesource and sourceforge at a ref.
        expect([key, f.url]).toEqual([
          key,
          expect.stringMatching(
            /^https:\/\/(raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/.+|(chromium|android)\.googlesource\.com\/.+\/\+\/[0-9a-f]{40}\/.+\?format=TEXT|sourceforge\.net\/p\/[^/]+\/code\/ci\/[^/]+\/tree\/.+\?format=raw)$/,
          ),
        ]);
        // googlesource answers base64: the file is the DECODED bytes.
        if (f.url.endsWith('?format=TEXT'))
          expect([key, f.note]).toEqual([key, expect.stringMatching(/base64/)]);
        // Never the SPDX template (gap 12 of informe s225d).
        expect(f.url).not.toMatch(/spdx\/license-list-data/);
      }
    }
    const onDisk = fs.readdirSync(DIR).filter(f => f.endsWith('.txt'));
    expect(onDisk.sort()).toEqual([...listed].sort());
  });

  it('keeps the choices of the task: libwebp with PATENTS, zstd under BSD', () => {
    expect(names('libwebp@1.3.2')).toEqual([
      'COPYING (webmproject/libwebp v1.3.2)',
      'PATENTS (webmproject/libwebp v1.3.2)',
    ]);
    expect(entry('zstd@1dbc2e09').license).toBe('BSD-3-Clause');
    expect(names('zstd@1dbc2e09')).toEqual([
      'LICENSE (facebook/zstd 1dbc2e09)',
    ]);
  });

  it('S226n2: every component has a text; the header-only ones, the cut of their notice at the exact version', () => {
    for (const [k, e] of Object.entries(MANIFEST))
      expect([k, e.files.length > 0]).toEqual([k, true]);
    const H = 'facebook/hermes hermes-v250829098.0.16';
    expect(names('dtoa@netlib-2016-01-18')).toEqual([
      `external/dtoa/dtoa.c, líneas 1-18 (${H})`,
      `external/dtoa/g_fmt.c, líneas 1-18 (${H})`,
    ]);
    expect(names('llvh-convertutf@c179d7b0')).toEqual([
      `external/llvh/lib/Support/ConvertUTF.cpp, líneas 9-29 (${H})`,
    ]);
    expect(names('llvh-md5@c179d7b0')).toEqual([
      `external/llvh/lib/Support/MD5.cpp, líneas 1-38 (${H})`,
    ]);
    expect(names('llvh-regex@c179d7b0')).toEqual([
      `external/llvh/lib/Support/regcomp.c, líneas 1-36 (${H})`,
    ]);
    expect(names('llvh-regstrlcpy@c179d7b0')).toEqual([
      `external/llvh/lib/Support/regstrlcpy.c, líneas 1-17 (${H})`,
    ]);
    expect(names('divsufsort@1dbc2e09')).toEqual([
      'lib/dictBuilder/divsufsort.c, líneas 1-25 (facebook/zstd 1dbc2e09)',
    ]);
    expect(names('threadsafequeue@worklets-0.10.1')).toEqual([
      'packages/react-native-worklets/Common/cpp/worklets/Tools/ThreadSafeQueue.h, líneas 10-14 (software-mansion/react-native-reanimated worklets-0.10.1)',
      // S227: the header only names the BSD-2; the full text, of the queue
      // it comes from (same copyright and skeleton, S227-C).
      'Concurrency/Queue/LICENSE.txt (juanchopanza/cppblog dd7cc2ad)',
    ]);
    expect(names('sqlite@3.50.3')).toEqual([
      'src/sqlite.h.in, líneas 1-10 (sqlite/sqlite version-3.50.3)',
    ]);
    expect(entry('sqlite@3.50.3').license).toBe('blessing');
    expect(names('giflib@5.2.1')).toEqual([
      'COPYING (giflib 5.2.1)',
      'openbsd-reallocarray.c, líneas 1-4 (giflib 5.2.1)',
    ]);
    expect(names('lss@ed31caa6')).toEqual([
      'LICENSE (linux-syscall-support ed31caa6)',
    ]);
  });

  it('S226n2: libyuv is the 1895 of the binary, dav1d the 1.4.2-15-g2355eeb of the binary, and cpufeatures is listed', () => {
    expect(MANIFEST['libyuv@464c51a0']).toBeUndefined();
    expect(names('libyuv@1895')).toEqual([
      'LICENSE (libyuv/libyuv 679e851f)',
      'PATENTS (libyuv/libyuv 679e851f)',
    ]);
    expect(MANIFEST['dav1d@1.4.3']).toBeUndefined();
    expect(MANIFEST['dav1d-x86inc@1.4.3']).toBeUndefined();
    const cpu = entry('cpufeatures@ndk-r27');
    // S229 (M2 of Duet P): the only C source of the folder is cpu-features.c
    // (with cpu-features.h); lines 1-27 of both are the same BSD-2 header of
    // AOSP 2010. The folder also has its OWN NOTICE (Apache-2.0, byte for
    // byte the one of the root), which the NDK packages as the module's
    // notice; it is not shown: nothing under Apache is compiled (note of the
    // manifest entry).
    expect(cpu.license).toBe('BSD-2-Clause');
    // Not libstatic-webp.so: its v7a binary carries no cpu-features (S226 ARM agent).
    expect(cpu.in).toEqual(['libavif_android.so']);
    expect(names('cpufeatures@ndk-r27')).toEqual([
      'sources/android/cpufeatures/cpu-features.c, líneas 1-27 (platform/ndk 9652d012)',
    ]);
  });

  it('S226n2: only what the ARM .so carry (the app ships armeabi-v7a and arm64-v8a)', () => {
    // x86inc.asm (ISC) is x86 only: out.
    expect(Object.keys(MANIFEST).filter(k => /x86inc/.test(k))).toEqual([]);
    // dav1d's ARM asm: the BSD-2 of COPYING with other copyright lines; the
    // fewest files whose lines cover the distinct ones of the ARM sources:
    // COPYING and 6 cuts with 11 distinct lines. S227: not mc_dotprod.S (its
    // 4 lines of 2024): all of it is inside #if HAVE_DOTPROD, and the ARM .so
    // have no SDOT/UDOT/USDOT (S227-C).
    const D = '(videolan/dav1d 2355eeb8)';
    expect(names('dav1d@1.4.2-15-g2355eeb')).toEqual([
      `COPYING ${D}`,
      `src/arm/64/util.S, líneas 2-4 ${D}`,
      `src/arm/64/mc.S, líneas 2-4 ${D}`,
      `src/arm/64/itx.S, líneas 2-3 ${D}`,
      `src/arm/32/ipred.S, líneas 2-4 ${D}`,
      `src/arm/64/msac.S, líneas 2-3 ${D}`,
      `src/arm/64/refmvs.S, líneas 2-3 ${D}`,
    ]);
    // libjpeg-turbo: LICENSE.md only links the zlib License of the Neon
    // SIMD; its text comes from the header of a Neon source.
    expect(entry('libjpeg-turbo@2.1.5.1').license).toMatch(/\bZlib\b/);
    expect(names('libjpeg-turbo@2.1.5.1')).toEqual([
      'LICENSE.md (libjpeg-turbo/libjpeg-turbo 2.1.5.1)',
      'README.ijg (libjpeg-turbo/libjpeg-turbo 2.1.5.1)',
      'simd/arm/jccolor-neon.c, líneas 1-22 (libjpeg-turbo/libjpeg-turbo 2.1.5.1)',
    ]);
    // libc++ also linked statically (no NEEDED libc++_shared.so; libc++abi
    // inside; llvm-project d8003a45 in the .comment of each one that has
    // it; libavif_android.so has none: its NDK, below).
    expect(entry('libc++@d8003a45').in).toEqual([
      'libc++_shared.so',
      'libanimation-decoder-gif.so',
      'libgifimage.so',
      'libnative-imagetranscoder.so',
      'libstatic-webp.so',
      'libzstd-kmp.so',
      'libcrashlytics-common.so',
      'libcrashlytics-handler.so',
      'libcrashlytics.so',
      'libavif_android.so',
    ]);
    // libavif_android.so links it statically too (no NEEDED, libc++abi
    // inside). S227-C: its .note.android.ident says NDK r27 (12077973), not
    // r25c, so it is this libc++, not the one of llvm-project 4c603efb.
    // S229 (B6 of Duet P): the libavif .so carries no llvm-project commit of
    // its own; what is measured is its NDK: the libc++_shared.so of NDK
    // 27.0.12077973 (sysroot, aarch64) names llvm-project d8003a45, the same
    // as the 27.1.12297006 of fbjni.
    expect(entry('libc++@d8003a45').from).toContain(
      'org.aomedia.avif.android:avif 1.1.1.14d8e3c4 (static, NDK r27',
    );
    expect(MANIFEST['libc++@4c603efb']).toBeUndefined();
    // Nor cpufeatures (the same libavif_android.so): no from says r25c.
    expect(
      Object.entries(MANIFEST)
        .filter(([, e]) => /r25c/.test(e.from))
        .map(([k, e]) => [k, e.from]),
    ).toEqual([]);
  });

  it('gives the generator one text per file, checked', () => {
    const native = readNativeComponents(DIR) as {
      name: string;
      version: string;
      texts: {file: string; text: string}[];
    }[];
    expect(native.map(c => c.name).sort()).toEqual(
      Object.values(MANIFEST)
        .map(e => e.name)
        .sort(),
    );
    for (const c of native) {
      const e = entry(`${c.name}@${c.version}`);
      expect([c.name, c.texts.map(t => t.file)]).toEqual([
        c.name,
        e.files.map(f => manifestLabel(f.url, f.lines)),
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

  it('S227: fails on an in that is not a .so, and on no license or no from', async () => {
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], in: ['libone.so', 'x.a']}}),
    ).rejects.toThrow('clib@2.1: needs in, a list of .so');
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], license: undefined}}),
    ).rejects.toThrow('clib@2.1: needs license (SPDX)');
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], license: ''}}),
    ).rejects.toThrow('clib@2.1: needs license (SPDX)');
    await expect(
      run({'clib@2.1': {...COMPONENTS['clib@2.1'], from: undefined}}),
    ).rejects.toThrow('clib@2.1: needs from');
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
    expect(nativeInScope(list)).toBe(Object.keys(MANIFEST).length);
  });

  it('S236: says in scope as many C/C++ components as it lists with nativeIn, and none without', async () => {
    // nolib has no text: it is listed, and counted, all the same.
    const list = await run(COMPONENTS);
    expect(nativeInScope(list)).toBe(
      list.packages.filter(p => p.nativeIn !== undefined).length,
    );
    expect(nativeInScope(list)).toBe(Object.keys(COMPONENTS).length);
    expect((await run()).scope).not.toMatch(/C\/C\+\+/);
  });
});

describe('R9-554 (S226n2) — a native component whose from left the build', () => {
  it('finds the artifact and version of each part of from, Maven or npm', () => {
    const maven = new Set(['a.b:lib:1.0', 'c.d:other:2.0']);
    const npm = new Set(['expo-sqlite@57.0.1']);
    expect(nativeFromMissing('a.b:lib 1.0', maven, npm)).toEqual([]);
    expect(
      nativeFromMissing(
        'a.b:lib 1.0 (NDK 27.1.12297006); c.d:other 2.0 (static); expo-sqlite 57.0.1',
        maven,
        npm,
      ),
    ).toEqual([]);
    expect(
      nativeFromMissing(
        'a.b:lib 1.1; c.d:other 2.0 (static); expo-sqlite 58.0.0; nothing',
        maven,
        npm,
      ),
    ).toEqual(['a.b:lib 1.1', 'expo-sqlite 58.0.0', 'nothing']);
  });

  it('the generator warns, and still lists the component', async () => {
    // jest.setup.js already spies console.warn (spyOn returns that spy):
    // count the calls made here, and leave its implementation alone.
    const warn = jest.spyOn(console, 'warn');
    const ours = (from: number) => warn.mock.calls.slice(from).map(c => c[0]);
    let n = warn.mock.calls.length;
    const ok = await run(COMPONENTS);
    expect(ours(n)).toEqual([]);
    n = warn.mock.calls.length;
    const list = await run({
      'clib@2.1': {...COMPONENTS['clib@2.1'], from: 'a.b:lib 0.9 (static)'},
    });
    expect(ours(n)).toEqual([
      'native-license-texts/MANIFEST.json: from (artifact and version) not in this build, the component may be stale:\n' +
        'clib@2.1: a.b:lib 0.9 (static)',
    ]);
    expect(list.packages.map(x => x.name)).toEqual(
      ok.packages.map(x => x.name).filter(x => x !== 'nolib'),
    );
  });

  it('the committed manifest names artifacts of the committed lists', () => {
    // Without the check (before bb1b6007): an assertion, not «not a function».
    expect(typeof nativeFromMissing).toBe('function');
    const read = (f: string) =>
      JSON.parse(
        fs.readFileSync(path.join(__dirname, '../src/data', f), 'utf8'),
      ) as {packages: Pkg[]};
    const maven = new Set(
      read('androidLicenses.json')
        .packages.filter(x => !x.nativeIn)
        .map(x => `${x.name}:${x.version}`),
    );
    const npm = new Set(
      read('thirdPartyLicenses.json').packages.map(
        x => `${x.name}@${x.version}`,
      ),
    );
    for (const [k, e] of Object.entries(MANIFEST))
      expect([k, nativeFromMissing(e.from, maven, npm)]).toEqual([k, []]);
  });
});
