/**
 * R9-554 (Maven, S225f) — the rules of `scripts/build-android-licenses.js`,
 * seen from the generator itself: the screen tests only read the committed
 * `src/data/androidLicenses.json`, so a broken rule would pass them until the
 * list is regenerated on a machine with Android.
 *
 * Each case runs the whole generator (`buildAndroidLicenseList`) over
 * fixtures written into a temp dir: a dependencies XML, poms, a Gradle cache
 * with `.aar`/`.jar` files, a `node_modules` with `local-maven-repo`s, a JS
 * list and a manifest folder. The pure functions are tested directly.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

const gen = require('../scripts/build-android-licenses');

type Ref = {file: string; hash: string};
type Pkg = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: Ref[];
  noticeTexts: Ref[];
};
type List = {scope: string; packages: Pkg[]; texts: Record<string, string>};

const REAL_TEXTS = path.join(__dirname, '../scripts/android-license-texts');
const android = require('../src/data/androidLicenses.json') as List;
/** The Apache License 2.0 the committed list copies (rule 3). */
const APACHE: string = android.texts['4bf96504d6e8'];

/** A zip with stored (uncompressed) entries: enough for the generator's reader. */
function storedZip(files: Record<string, string | Buffer>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const n = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content)
      ? content
      : Buffer.from(content, 'utf8');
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

const pom = (license: string | null, parent?: string) => {
  const p = parent ? parent.split(':') : null;
  return (
    '<project>' +
    (p
      ? `<parent><groupId>${p[0]}</groupId><artifactId>${p[1]}</artifactId><version>${p[2]}</version></parent>`
      : '') +
    (license
      ? `<licenses><license><name>${license}</name></license></licenses>`
      : '') +
    '</project>'
  );
};

type Lib = {
  /** `group:artifact:version` */
  coord: string;
  license?: string | null;
  parent?: string;
  /** The files of its `.aar` (none: an `.aar` with only `classes.jar`). */
  files?: Record<string, string | Buffer>;
};
type LocalModule = {
  /** The npm package that ships the `local-maven-repo`. */
  npm: string;
  npmVersion: string;
  coord: string;
  license?: string;
};
type Fixture = {
  libs?: Lib[];
  /** Poms of parents only (`coord` -> pom). */
  poms?: Record<string, string>;
  /** `:@@:` local modules of the dependencies XML (npm names). */
  local?: string[];
  /** Expo modules of a `local-maven-repo` in node_modules. */
  localMaven?: LocalModule[];
  /** The JS list (`thirdPartyLicenses.json`). */
  js?: Array<{name: string; version: string}>;
  /** The manifest folder: the committed one unless a temp one is given. */
  licenseTexts?: string;
};

function run(f: Fixture): Promise<List> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's225f-'));
  const pomDir = path.join(dir, 'poms');
  const gradleCache = path.join(dir, 'gradle');
  const nodeModules = path.join(dir, 'node_modules');
  fs.mkdirSync(pomDir);
  fs.mkdirSync(nodeModules);
  const names: string[] = [];
  for (const l of f.libs ?? []) {
    const [g, a, v] = l.coord.split(':');
    fs.writeFileSync(
      path.join(pomDir, l.coord.replace(/:/g, '__') + '.pom'),
      pom(l.license === undefined ? 'MIT License' : l.license, l.parent),
    );
    const d = path.join(gradleCache, g, a, v, 'h');
    fs.mkdirSync(d, {recursive: true});
    fs.writeFileSync(
      path.join(d, `${a}-${v}.aar`),
      storedZip(
        l.files ?? {'classes.jar': storedZip({'a/B.class': 'cafebabe'})},
      ),
    );
    names.push(`${l.coord}@aar`);
  }
  for (const [c, text] of Object.entries(f.poms ?? {})) {
    fs.writeFileSync(path.join(pomDir, c.replace(/:/g, '__') + '.pom'), text);
  }
  for (const m of f.localMaven ?? []) {
    const pkgDir = path.join(nodeModules, ...m.npm.split('/'));
    const [g, a, v] = m.coord.split(':');
    const d = path.join(pkgDir, 'local-maven-repo', ...g.split('.'), a, v);
    fs.mkdirSync(d, {recursive: true});
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({name: m.npm, version: m.npmVersion}),
    );
    fs.writeFileSync(path.join(pkgDir, 'LICENSE'), 'MIT License\n\nExpo');
    fs.writeFileSync(path.join(d, `${a}-${v}.pom`), pom(m.license ?? 'MIT'));
    fs.writeFileSync(
      path.join(d, `${a}-${v}.aar`),
      storedZip({'classes.jar': storedZip({})}),
    );
    names.push(`${m.coord}@aar`);
  }
  for (const n of f.local ?? []) names.push(`:@@:${n}::release`);
  const deps = path.join(dir, 'deps.xml');
  fs.writeFileSync(
    deps,
    `<dependencies><package roots="${names.join(',')}">` +
      names.map(n => `<dependency name="${n}"/>`).join('') +
      '</package><compile roots=""></compile></dependencies>',
  );
  const jsList = path.join(dir, 'js.json');
  fs.writeFileSync(
    jsList,
    JSON.stringify({
      packages: (f.js ?? []).map(p => ({
        ...p,
        license: 'MIT',
        licenseTexts: [],
        noticeTexts: [],
      })),
    }),
  );
  return gen.buildAndroidLicenseList({
    deps,
    pomDir,
    gradleCache,
    nodeModules,
    jsList,
    licenseTexts: f.licenseTexts ?? REAL_TEXTS,
    out: path.join(dir, 'out.json'),
    fetch: false,
  });
}

const pkg = (list: List, name: string) =>
  list.packages.find(p => p.name === name)!;
const texts = (list: List, refs: Ref[]) =>
  refs.map(r => ({file: r.file, text: list.texts[r.hash]}));

/** A library that ships the Apache License 2.0: the source of rule 3's copy. */
const APACHE_SRC: Lib = {
  coord: 'a.src:apache-src:1.0',
  license: 'The Apache Software License, Version 2.0',
  files: {'META-INF/LICENSE.txt': APACHE},
};
const COPY_LABEL =
  'LICENSE.txt (Apache License 2.0, copia de a.src:apache-src:1.0)';

let warn: jest.SpyInstance;
beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('R9-554 (S225f) — H2: the Apache copy only for Apache 2.0 alone', () => {
  it.each([
    ['The Apache Software License, Version 2.0', true],
    ['The Apache License, Version 2.0', true],
    ['Apache License, Version 2.0', true],
    ['Apache License 2.0', true],
    ['Apache 2.0', true],
    ['Apache-2.0', true],
    ['Apache-2', true],
    ['APACHE-2', true],
    ['ASL 2.0', true],
    ['Apache 2.0 / The Apache Software License, Version 2.0', true],
    ['Simplified BSD License / Apache License, Version 2.0', false],
    ['Apache License, Version 1.1 / GNU General Public License v2', false],
    ['Apache License, Version 1.1', false],
    ['GNU General Public License v2', false],
    ['MIT License', false],
    [null, false],
  ])('%s -> %s', (name, want) => {
    expect(gen.isApache2Only(name)).toBe(want);
  });

  it('copies Apache 2.0 to an Apache-2.0 library without text, saying from where', async () => {
    const list = await run({
      libs: [APACHE_SRC, {coord: 'z.dst:plain:1.0', license: 'Apache-2.0'}],
    });
    expect(texts(list, pkg(list, 'z.dst:plain').licenseTexts)).toEqual([
      {file: COPY_LABEL, text: APACHE},
    ]);
  });

  it('gives no copy to «BSD / Apache» nor to «Apache 1.1 / GPL v2»', async () => {
    const list = await run({
      libs: [
        APACHE_SRC,
        {
          coord: 'g.dual:bsd-apache:1.0',
          license: 'Simplified BSD License / Apache License, Version 2.0',
        },
        {
          coord: 'g.old:apache11:1.0',
          license:
            'Apache License, Version 1.1 / GNU General Public License v2',
        },
      ],
    });
    expect(pkg(list, 'g.dual:bsd-apache').licenseTexts).toEqual([]);
    expect(pkg(list, 'g.old:apache11').licenseTexts).toEqual([]);
  });

  it("gives Glide 5.0.5 its own LICENSE (BSD and the rest) from the manifest, not Apache's", async () => {
    const list = await run({
      libs: [
        APACHE_SRC,
        {
          coord: 'com.github.bumptech.glide:glide:5.0.5',
          license: 'Simplified BSD License / Apache License, Version 2.0',
        },
      ],
    });
    const [t, ...rest] = texts(
      list,
      pkg(list, 'com.github.bumptech.glide:glide').licenseTexts,
    );
    expect(rest).toEqual([]);
    expect(t.file).toBe('LICENSE (bumptech/glide v5.0.5)');
    expect(t.text).toMatch(/^License for everything not in third_party/);
    expect(t.text).toContain(
      'Redistribution and use in source and binary forms',
    );
    expect(t.text).toContain('License for third_party/disklrucache');
    expect(warn).not.toHaveBeenCalled();
  });

  it('has the six Glide 5.0.5 artifacts of the list in the manifest', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REAL_TEXTS, 'MANIFEST.json'), 'utf8'),
    );
    const glide = android.packages
      .filter(p => p.name.startsWith('com.github.bumptech.glide:'))
      .map(p => [p.name, p.version]);
    expect(glide).toHaveLength(6);
    for (const [name, version] of glide) {
      expect([name, manifest[name]?.version, manifest[name]?.url]).toEqual([
        name,
        version,
        'https://raw.githubusercontent.com/bumptech/glide/v5.0.5/LICENSE',
      ]);
    }
  });
});

describe('R9-554 (S225f) — H3: the Apache copy ends at END OF TERMS AND CONDITIONS', () => {
  const tail =
    '\n\nAPPENDIX: How to apply the Apache License to your work.\n\n' +
    '----\nNOTICE: This product includes software from Example Corp (MIT).';

  it('cuts what comes after END OF TERMS AND CONDITIONS (pure)', () => {
    expect(gen.apache2LicenseOnly(APACHE + tail)).toBe(APACHE);
    expect(gen.apache2LicenseOnly(APACHE)).toBe(APACHE);
    expect(gen.apache2LicenseOnly('MIT License\n\nCopyright')).toBeNull();
  });

  it('copies only the license, not the appendix or NOTICE of the source library', async () => {
    const list = await run({
      libs: [
        {
          coord: 'a.src:apache-src:1.0',
          license: 'Apache-2.0',
          files: {'META-INF/LICENSE.txt': APACHE + tail},
        },
        {coord: 'z.dst:plain:1.0', license: 'Apache-2.0'},
      ],
    });
    const [copy] = texts(list, pkg(list, 'z.dst:plain').licenseTexts);
    expect(copy.text).toBe(APACHE);
    expect(copy.text.endsWith('END OF TERMS AND CONDITIONS')).toBe(true);
    // The source library keeps its own file whole.
    const [own] = texts(list, pkg(list, 'a.src:apache-src').licenseTexts);
    expect(own.text).toContain('Example Corp');
  });

  it('keeps the committed copy as it is (its source ends at END OF TERMS)', () => {
    expect(gen.apache2LicenseOnly(APACHE)).toBe(APACHE);
  });
});

describe('R9-554 (S225f) — H7: the Expo modules of a local-maven-repo are not listed twice', () => {
  const sqlite: LocalModule = {
    npm: 'expo-sqlite',
    npmVersion: '57.0.1',
    coord: 'host.exp.exponent:expo.modules.sqlite:57.0.1',
  };
  const webview: LocalModule = {
    npm: '@expo/dom-webview',
    npmVersion: '57.0.1',
    coord: 'expo.modules.webview:expo.modules.webview:57.0.1',
  };

  it('leaves them out when their npm package is in the JS list with the same version, and the scope says so', async () => {
    const list = await run({
      libs: [APACHE_SRC],
      localMaven: [sqlite, webview],
      js: [
        {name: 'expo-sqlite', version: '57.0.1'},
        {name: '@expo/dom-webview', version: '57.0.1'},
      ],
    });
    expect(list.packages.map(p => p.name)).toEqual(['a.src:apache-src']);
    expect(list.scope).toBe(
      'Maven libraries of the release packaging classpath; local native modules (0) and Expo modules of a local-maven-repo (2) are npm packages already in thirdPartyLicenses.json with the same version, not listed here',
    );
  });

  it('fails when the npm package is not in the JS list', async () => {
    await expect(
      run({libs: [APACHE_SRC], localMaven: [sqlite], js: []}),
    ).rejects.toThrow(
      'local-maven-repo modules whose npm package is not in thirdPartyLicenses.json with the same version: host.exp.exponent:expo.modules.sqlite:57.0.1 (npm expo-sqlite@57.0.1)',
    );
  });

  it('fails when the JS list has the npm package at another version', async () => {
    await expect(
      run({
        libs: [APACHE_SRC],
        localMaven: [sqlite],
        js: [{name: 'expo-sqlite', version: '57.0.0'}],
      }),
    ).rejects.toThrow(
      /expo\.modules\.sqlite:57\.0\.1 \(npm expo-sqlite@57\.0\.1\)/,
    );
  });

  it('fails when the module and its npm package have different versions', async () => {
    await expect(
      run({
        libs: [APACHE_SRC],
        localMaven: [{...sqlite, npmVersion: '57.0.2'}],
        js: [{name: 'expo-sqlite', version: '57.0.2'}],
      }),
    ).rejects.toThrow(
      /expo\.modules\.sqlite:57\.0\.1 \(npm expo-sqlite@57\.0\.2\)/,
    );
  });

  it('has none of the 25 in the manifest of downloaded texts', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REAL_TEXTS, 'MANIFEST.json'), 'utf8'),
    );
    expect(
      Object.keys(manifest).filter(n =>
        /^(host\.exp\.exponent|expo\.modules\.)/.test(n),
      ),
    ).toEqual([]);
  });
});

describe('R9-554 (S225f) — H9: a <parent> cycle or a chain of more than 8 poms is an error', () => {
  /** `n` poms g:p0:1 -> g:p1:1 -> …, the last one with `lastLicense`. */
  const chain = (n: number, lastLicense: string | null) => {
    const poms: Record<string, string> = {};
    for (let i = 0; i < n; i++) {
      poms[`g:p${i}:1`] = pom(
        i === n - 1 ? lastLicense : null,
        i === n - 1 ? undefined : `g:p${i + 1}:1`,
      );
    }
    return poms;
  };
  const resolve = (poms: Record<string, string>) =>
    gen.resolveLicense('g:p0:1', (c: string) => poms[c] ?? null);

  it('follows a chain of 8 poms (pure)', () => {
    expect(resolve(chain(8, 'MIT'))).toEqual({
      license: 'MIT',
      licenseUrl: null,
      licenseFrom: 'g:p7:1',
    });
  });

  it('fails on a chain of more than 8 poms, even if the 9th declares a license (pure)', () => {
    expect(() => resolve(chain(9, 'MIT'))).toThrow(
      'g:p0:1: more than 8 poms in its <parent> chain (g:p0:1 -> g:p1:1 -> g:p2:1 -> g:p3:1 -> g:p4:1 -> g:p5:1 -> g:p6:1 -> g:p7:1 -> g:p8:1)',
    );
  });

  it('fails on a <parent> cycle (pure)', () => {
    const poms = {'g:p0:1': pom(null, 'g:p1:1'), 'g:p1:1': pom(null, 'g:p0:1')};
    expect(() => resolve(poms)).toThrow(
      'g:p0:1: <parent> cycle (g:p0:1 -> g:p1:1 -> g:p0:1)',
    );
  });

  it('keeps license null only for a chain that ends with no <licenses> (pure)', () => {
    expect(resolve(chain(3, null))).toEqual({license: null, licenseFrom: null});
  });

  it('makes the generator fail on a cycle instead of listing «Licencia no declarada»', async () => {
    await expect(
      run({
        libs: [
          {
            coord: 'c.loop:child:1.0',
            license: null,
            parent: 'c.loop:parent:1.0',
          },
        ],
        poms: {'c.loop:parent:1.0': pom(null, 'c.loop:child:1.0')},
      }),
    ).rejects.toThrow('c.loop:child:1.0: <parent> cycle');
  });

  it('says in the header that an unreadable pom fails and only an undeclared chain gives null', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../scripts/build-android-licenses.js'),
      'utf8',
    );
    const header = src.slice(0, src.indexOf('*/'));
    expect(header).not.toMatch(
      /whose pom can't be read\s+\*\s+gets `license: null`/,
    );
    expect(header).toMatch(
      /A pom that can't be found[\s\S]*makes the script fail/,
    );
  });
});

describe('R9-554 (S225f) — H10: impossible offsets in third_party_licenses.json are an error', () => {
  const buf = Buffer.from('Año uno\nDos\n', 'utf8'); // 13 bytes; «ñ» is 2

  it('splits by bytes when the offsets are right (control)', () => {
    expect(
      gen.splitThirdPartyLicenses(buf, {
        A: {start: 0, length: 9},
        B: {start: 9, length: 4},
      }),
    ).toEqual([
      {component: 'A', text: 'Año uno'},
      {component: 'B', text: 'Dos'},
    ]);
  });

  it.each([
    ['past the end', {start: 9, length: 999}],
    ['a negative start', {start: -4, length: 4}],
    ['a negative length', {start: 4, length: -1}],
    ['no length', {start: 0}],
    ['no start', {length: 3}],
    ['not whole numbers', {start: 0.5, length: 3}],
    ['strings', {start: '0', length: '3'}],
  ])('fails on %s', (_what, offsets) => {
    expect(() => gen.splitThirdPartyLicenses(buf, {A: offsets})).toThrow(
      /^impossible offsets: third_party_licenses\.json: «A»/,
    );
  });

  it('fails on offsets that cut a UTF-8 character', () => {
    expect(() =>
      gen.splitThirdPartyLicenses(buf, {A: {start: 0, length: 2}}),
    ).toThrow(/^offsets that cut a UTF-8 character: /);
  });

  it('makes the generator fail on a Google SDK with a bad .json', async () => {
    await expect(
      run({
        libs: [
          {
            coord: 'g.sdk:bad:1.0',
            license: 'Android Software Development Kit License',
            files: {
              'third_party_licenses.txt': 'Short',
              'third_party_licenses.json': JSON.stringify({
                X: {start: 0, length: 50},
              }),
            },
          },
        ],
      }),
    ).rejects.toThrow(/impossible offsets: .*«X»/);
  });
});

describe('R9-554 (S225f) — H12: images and binaries are not license texts', () => {
  const PNG = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
  ]);

  it.each([
    'res/drawable/notice_icon.png',
    'res/drawable/license_badge.jpg',
    'res/drawable/license.webp',
    'res/raw/notice.gif',
    'com/x/License.class',
    'jni/arm64-v8a/liblicense.so',
  ])('does not take %s as a text', async name => {
    const list = await run({
      libs: [
        {
          coord: 'b.bin:icons:1.0',
          files: {
            'META-INF/LICENSE': 'MIT License\n\nCopyright (c) B',
            [name]: PNG,
          },
        },
      ],
    });
    const p = pkg(list, 'b.bin:icons');
    expect([...p.licenseTexts, ...p.noticeTexts].map(r => r.file)).toEqual([
      'META-INF/LICENSE',
    ]);
  });

  it('fails on a file named like a license text that is binary', async () => {
    await expect(
      run({
        libs: [{coord: 'b.bin:raw:1.0', files: {'res/raw/notice_data': PNG}}],
      }),
    ).rejects.toThrow(
      'res/raw/notice_data: named like a license text, but binary (NUL bytes)',
    );
  });
});

describe('R9-554 (S225f) — H8: the rules the screen tests cannot see', () => {
  const SDK = 'Android Software Development Kit License';
  const A = 'Copyright 2020 X and Y\n\nPermission is hereby granted (MIT).';
  const B = 'Component Z, another license. Año 2021.';
  const TXT = Buffer.from(`${A}\n${A}\n${B}\n`, 'utf8');
  const a = Buffer.byteLength(`${A}\n`);
  const INDEX = JSON.stringify({
    X: {start: 0, length: a},
    Y: {start: a, length: a},
    Z: {start: 2 * a, length: Buffer.byteLength(`${B}\n`)},
  });
  const googleSdk = (extra: Record<string, string | Buffer> = {}): Lib => ({
    coord: 'g.sdk:sdk:1.0',
    license: SDK,
    files: {
      'third_party_licenses.txt': TXT,
      'third_party_licenses.json': INDEX,
      ...extra,
    },
  });

  it('fails when a local native module (:@@:) is not in the JS list (M4)', async () => {
    await expect(
      run({libs: [APACHE_SRC], local: ['not-in-npm'], js: []}),
    ).rejects.toThrow(
      'local native modules missing from thirdPartyLicenses.json: not-in-npm',
    );
    const list = await run({
      libs: [APACHE_SRC],
      local: ['in-npm'],
      js: [{name: 'in-npm', version: '1.0.0'}],
    });
    expect(list.scope).toMatch(/local native modules \(1\)/);
  });

  it("groups Google's bundled notices by text, naming every component (M12)", async () => {
    const list = await run({libs: [googleSdk()]});
    expect(texts(list, pkg(list, 'g.sdk:sdk').noticeTexts)).toEqual([
      {file: 'third_party_licenses.txt · X, Y', text: A},
      {file: 'third_party_licenses.txt · Z', text: B},
    ]);
  });

  it("keeps the bundled notices out of the SDK's own license (M16)", async () => {
    const list = await run({libs: [googleSdk()]});
    const p = pkg(list, 'g.sdk:sdk');
    expect(p.license).toBe(SDK);
    expect(p.licenseTexts).toEqual([]);
  });

  it('drops a LICENSE that is the same file as third_party_licenses.txt (M13)', async () => {
    const list = await run({libs: [googleSdk({LICENSE: TXT})]});
    const p = pkg(list, 'g.sdk:sdk');
    expect(p.licenseTexts).toEqual([]);
    expect(p.noticeTexts.map(r => r.file)).toEqual([
      'third_party_licenses.txt · X, Y',
      'third_party_licenses.txt · Z',
    ]);
  });

  it('keeps a LICENSE that differs from third_party_licenses.txt (control)', async () => {
    const list = await run({
      libs: [googleSdk({LICENSE: 'Own terms of the SDK'})],
    });
    expect(
      texts(list, pkg(list, 'g.sdk:sdk').licenseTexts).map(t => t.text),
    ).toEqual(['Own terms of the SDK']);
  });

  it('copies only a real Apache 2.0 text: not a NOTICE nor an Apache 1.1 that comes first (M15)', async () => {
    const list = await run({
      libs: [
        {
          coord: 'a.aaa:apache11:1.0',
          license: 'Apache-2.0',
          files: {
            'META-INF/LICENSE':
              'The Apache Software License, Version 1.1\n\nCopyright (c) 2000',
          },
        },
        {
          coord: 'a.bbb:notice-only:1.0',
          license: 'Apache-2.0',
          files: {'META-INF/NOTICE': 'This product includes software from B.'},
        },
        {...APACHE_SRC, coord: 'a.ccc:real:1.0'},
        {coord: 'z.dst:plain:1.0', license: 'Apache-2.0'},
      ],
    });
    expect(texts(list, pkg(list, 'z.dst:plain').licenseTexts)).toEqual([
      {
        file: 'LICENSE.txt (Apache License 2.0, copia de a.ccc:real:1.0)',
        text: APACHE,
      },
    ]);
  });

  it('gives no copy to a library that declares no license or another one (M14)', async () => {
    const list = await run({
      libs: [
        APACHE_SRC,
        {coord: 'n.none:undeclared:1.0', license: null},
        {coord: 'n.mit:mit:1.0', license: 'MIT License'},
        {coord: 'n.sdk:sdk:1.0', license: SDK},
      ],
    });
    for (const n of ['n.none:undeclared', 'n.mit:mit', 'n.sdk:sdk']) {
      expect([n, pkg(list, n).licenseTexts]).toEqual([n, []]);
    }
  });
});
