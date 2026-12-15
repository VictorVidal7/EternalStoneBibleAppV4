/**
 * R9-554 (Maven, S225) — rule 4 of `scripts/build-android-licenses.js`: a
 * library with no license text of its own (rules 1 to 3) takes the text
 * downloaded from its repository at its version's tag or commit, listed in
 * `scripts/android-license-texts/MANIFEST.json` and kept there byte for byte.
 *
 * The generator runs whole over fixtures (a dependencies XML, poms, a Gradle
 * cache with `.jar` files and a manifest folder written into a temp dir): the
 * real list needs `android/` and Gradle, which are not in git. The second
 * block checks the committed manifest against its files and against the
 * versions of `src/data/androidLicenses.json`.
 *
 * S226i: an entry may list several files (`files: [{url, file, sha256}, …]`),
 * one text each, in order: Bolts 1.4.0 has its LICENSE and its PATENTS.
 */
import {createHash} from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const {
  buildAndroidLicenseList,
  manifestTexts,
  manifestLabel,
} = require('../scripts/build-android-licenses');

type Ref = {file: string; hash: string};
type Pkg = {
  name: string;
  version: string;
  license: string | null;
  licenseTexts: Ref[];
  noticeTexts: Ref[];
};
type List = {packages: Pkg[]; texts: Record<string, string>};
type File = {url: string; file: string; sha256: string};
/** One file (`url`, `file`, `sha256`) or several (`files`, S226i). */
type Entry = {version: string} & (File | {files: File[]});
const filesOf = (e: Entry): File[] => ('files' in e ? e.files : [e]);

const sha256 = (b: Buffer | string) =>
  createHash('sha256').update(b).digest('hex');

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

const DOWNLOADED = 'MIT License\r\n\r\nCopyright (c) Fixture.  \r\n';
const OWN = 'Own LICENSE inside the jar';
const PATENTS = 'Additional Grant of Patent Rights\r\n';

/**
 * A whole generator run over fixtures. `libs` are `group:artifact:version`
 * with the files of their jar; `manifest` is written next to the downloaded
 * text (`fixture-LICENSE.txt`).
 */
function run(
  libs: Record<string, Record<string, string>>,
  manifest: Record<string, Record<string, unknown>>,
): Promise<List> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's225-'));
  const deps = path.join(dir, 'deps.xml');
  const coords = Object.keys(libs);
  fs.writeFileSync(
    deps,
    `<dependencies><package roots="${coords[0]}@jar">` +
      coords.map(c => `<dependency name="${c}@jar"/>`).join('') +
      '</package></dependencies>',
  );
  const pomDir = path.join(dir, 'poms');
  const gradleCache = path.join(dir, 'gradle');
  fs.mkdirSync(pomDir);
  for (const [coord, files] of Object.entries(libs)) {
    const [g, a, v] = coord.split(':');
    fs.writeFileSync(
      path.join(pomDir, coord.replace(/:/g, '__') + '.pom'),
      '<project><licenses><license><name>MIT License</name></license></licenses></project>',
    );
    const jarDir = path.join(gradleCache, g, a, v, 'h');
    fs.mkdirSync(jarDir, {recursive: true});
    fs.writeFileSync(
      path.join(jarDir, `${a}-${v}.jar`),
      storedZip({'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n', ...files}),
    );
  }
  const nodeModules = path.join(dir, 'node_modules');
  fs.mkdirSync(nodeModules);
  const jsList = path.join(dir, 'js.json');
  fs.writeFileSync(jsList, JSON.stringify({packages: []}));
  const licenseTexts = path.join(dir, 'texts');
  fs.mkdirSync(licenseTexts);
  fs.writeFileSync(path.join(licenseTexts, 'fixture-LICENSE.txt'), DOWNLOADED);
  fs.writeFileSync(path.join(licenseTexts, 'fixture-PATENTS.txt'), PATENTS);
  const full: Record<string, unknown> = {};
  for (const [name, e] of Object.entries(manifest)) {
    full[name] =
      'files' in e
        ? {version: '1.0', ...e}
        : {
            version: '1.0',
            url: 'https://raw.githubusercontent.com/owner/repo/v1.0/LICENSE',
            file: 'fixture-LICENSE.txt',
            sha256: sha256(Buffer.from(DOWNLOADED, 'utf8')),
            ...e,
          };
  }
  fs.writeFileSync(
    path.join(licenseTexts, 'MANIFEST.json'),
    JSON.stringify(full, null, 2),
  );
  return buildAndroidLicenseList({
    deps,
    pomDir,
    gradleCache,
    nodeModules,
    jsList,
    licenseTexts,
    out: path.join(dir, 'out.json'),
    fetch: false,
  });
}

const textsOf = (list: List, name: string) => {
  const p = list.packages.find(x => x.name === name)!;
  return p.licenseTexts.map(r => ({file: r.file, text: list.texts[r.hash]}));
};

describe('R9-554 (S225) — rule 4: the downloaded text of the manifest', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('gives a library without its own text the manifest text, saying where it comes from', async () => {
    const list = await run({'a.b:lib:1.0': {}}, {'a.b:lib': {}});
    expect(textsOf(list, 'a.b:lib')).toEqual([
      {
        file: 'LICENSE (owner/repo v1.0)',
        text: 'MIT License\n\nCopyright (c) Fixture.',
      },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not use it when the graph has another version, and says so', async () => {
    const list = await run(
      {'a.b:lib:2.0': {}, 'a.b:other:1.0': {}},
      {'a.b:lib': {}, 'a.b:other': {}},
    );
    expect(textsOf(list, 'a.b:lib')).toEqual([]);
    expect(textsOf(list, 'a.b:other')).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('a.b:lib:2.0 (manifest: 1.0)');
    expect(warn.mock.calls[0][0]).not.toContain('a.b:other');
  });

  it('fails when the file does not have the sha256 of the manifest', async () => {
    await expect(
      run({'a.b:lib:1.0': {}}, {'a.b:lib': {sha256: '0'.repeat(64)}}),
    ).rejects.toThrow(
      `a.b:lib: fixture-LICENSE.txt has sha256 ${sha256(
        Buffer.from(DOWNLOADED, 'utf8'),
      )}, the manifest says ${'0'.repeat(64)}`,
    );
  });

  it("never replaces the library's own text (rule 1)", async () => {
    const list = await run(
      {'a.b:lib:1.0': {'META-INF/LICENSE': OWN}},
      {'a.b:lib': {sha256: '0'.repeat(64)}},
    );
    expect(textsOf(list, 'a.b:lib')).toEqual([
      {file: 'META-INF/LICENSE', text: OWN},
    ]);
  });

  it('names a commit by its first 8 characters', () => {
    expect(
      manifestLabel(
        'https://raw.githubusercontent.com/expo/expo/9a08ef16f8abc1788dec0014612be5eeb5dc03af/LICENSE',
      ),
    ).toBe('LICENSE (expo/expo 9a08ef16)');
    expect(
      manifestLabel(
        'https://raw.githubusercontent.com/lukmccall/pika/v0.3.2/LICENSE.txt',
      ),
    ).toBe('LICENSE.txt (lukmccall/pika v0.3.2)');
  });

  it('ignores names inherited from Object.prototype', () => {
    expect(manifestTexts('constructor', '1.0', {}, () => null)).toBeNull();
  });

  it('gives one text per file of an entry with files (S226i), each checked', async () => {
    const shaOf = (t: string) => sha256(Buffer.from(t, 'utf8'));
    const lic = {
      url: 'https://raw.githubusercontent.com/owner/repo/v1.0/LICENSE',
      file: 'fixture-LICENSE.txt',
      sha256: shaOf(DOWNLOADED),
    };
    const pat = {
      url: 'https://raw.githubusercontent.com/owner/repo/v1.0/PATENTS',
      file: 'fixture-PATENTS.txt',
      sha256: shaOf(PATENTS),
    };
    const list = await run(
      {'a.b:lib:1.0': {}},
      {'a.b:lib': {files: [lic, pat]}},
    );
    expect(textsOf(list, 'a.b:lib')).toEqual([
      {
        file: 'LICENSE (owner/repo v1.0)',
        text: 'MIT License\n\nCopyright (c) Fixture.',
      },
      {
        file: 'PATENTS (owner/repo v1.0)',
        text: 'Additional Grant of Patent Rights',
      },
    ]);
    await expect(
      run(
        {'a.b:lib:1.0': {}},
        {'a.b:lib': {files: [lic, {...pat, sha256: '0'.repeat(64)}]}},
      ),
    ).rejects.toThrow('a.b:lib: fixture-PATENTS.txt has sha256');
  });
});

describe('R9-554 (S225) — the committed manifest', () => {
  const dir = path.join(__dirname, '../scripts/android-license-texts');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8'),
  ) as Record<string, Entry>;
  const android = require('../src/data/androidLicenses.json') as List;

  it('has every file with the sha256 it lists, and no file unlisted', () => {
    const listed = new Set(
      Object.values(manifest).flatMap(e => filesOf(e).map(f => f.file)),
    );
    for (const [name, e] of Object.entries(manifest)) {
      for (const f of filesOf(e)) {
        const bytes = fs.readFileSync(path.join(dir, f.file));
        expect([name, f.file, sha256(bytes)]).toEqual([name, f.file, f.sha256]);
        expect(f.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
      }
    }
    const onDisk = fs.readdirSync(dir).filter(f => f.endsWith('.txt'));
    expect(onDisk.sort()).toEqual([...listed].sort());
  });

  it('gives Bolts 1.4.0 its LICENSE and, second, its PATENTS, both at tag 1.4.0 (S226i)', () => {
    const e = manifest['com.parse.bolts:bolts-tasks'];
    expect(e.version).toBe('1.4.0');
    expect(filesOf(e).map(f => [manifestLabel(f.url), f.sha256])).toEqual([
      [
        'LICENSE (BoltsFramework/Bolts-Android 1.4.0)',
        '9e69750c616877af2dec86f961a53e39324c3655e25b1d6ceed06e9661ec072b',
      ],
      [
        'PATENTS (BoltsFramework/Bolts-Android 1.4.0)',
        '3771c3a91bc856f48304c6ac6be2bc07fc6c4826c2f6cdf9a5acc63e7982dcbe',
      ],
    ]);
  });

  it('S227: gives the protobuf repackaged by datastore and brotli dec their LICENSE, at the commit of their code', () => {
    const labels = (name: string, version: string) => {
      const e = manifest[name];
      expect([name, e?.version]).toEqual([name, version]);
      return filesOf(e).map(f => [manifestLabel(f.url), f.sha256]);
    };
    // protobuf-javalite 4.28.2 inside it: tag v28.2.
    expect(
      labels(
        'androidx.datastore:datastore-preferences-external-protobuf',
        '1.1.7',
      ),
    ).toEqual([
      [
        'LICENSE (protocolbuffers/protobuf 9fff46d7)',
        '6e5e117324afd944dcf67f36cf329843bc1a92229a8cd9bb573d7a83130fea7d',
      ],
    ]);
    // No tag 0.1.2: the commit whose 15 .java are those of the -sources.jar.
    expect(labels('org.brotli:dec', '0.1.2')).toEqual([
      [
        'LICENSE (google/brotli 4363f2d7)',
        '3d180008e36922a4e8daec11c34c7af264fed5962d07924aea928c38e8663c94',
      ],
    ]);
  });

  it('pins the version each library has in the committed list', () => {
    const versions = new Map(
      android.packages.map(p => [p.name, p.version] as const),
    );
    for (const [name, e] of Object.entries(manifest)) {
      expect([name, versions.get(name)]).toEqual([name, e.version]);
    }
  });
});
