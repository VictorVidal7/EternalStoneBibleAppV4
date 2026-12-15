/**
 * build-android-licenses — writes `src/data/androidLicenses.json`, the native
 * Android half of the «Licencias de terceros» screen (R9-554).
 *
 * What it lists: the Maven libraries of the PACKAGING classpath of the
 * release build, as Gradle resolved them — the `<package>` block of
 * `android/app/build/intermediates/incremental/lintVitalAnalyzeRelease/
 * release-artifact-dependencies.xml` (written by `assembleRelease`; the
 * `<compile>` block is NOT what goes into the APK). The local native modules
 * (`:@@:<npm-package>`) are the code of npm packages: they are already in
 * `thirdPartyLicenses.json`, and the script fails if one is not. So are the
 * Expo modules that Gradle takes from a `local-maven-repo` inside an npm
 * package (`host.exp.exponent:expo.modules.sqlite` is `expo-sqlite`): they
 * are not listed here, and the script fails unless that package is in
 * `thirdPartyLicenses.json` with the same version as the module.
 *
 * For each library: `group:artifact`, version, and the license NAME(S) its
 * pom declares, copied literally (several are joined with « / »). When the
 * pom has no `<licenses>`, its `<parent>` chain is followed, and
 * `licenseFrom` names the pom that declared it. The pom comes from a cache of
 * poms downloaded from the same repositories Gradle uses (`--fetch`; Gradle
 * itself keeps no pom files in its cache). A pom that can't be found (the
 * library's or a parent's) makes the script fail; so does a `<parent>` cycle
 * or a chain of more than 8 poms. Only a chain that ends with no `<licenses>`
 * gives `license: null` (the screen says «Licencia no declarada»).
 *
 * The TEXTS, only from files, never from memory:
 *  1. the library's own `LICENSE*`/`NOTICE*`/`COPYING*` entries inside its
 *     `.aar`/`.jar` (and the jars nested in an `.aar`). Google's
 *     `third_party_licenses.txt` is split by the offsets of its `.json` into
 *     the licenses of the components the SDK BUNDLES: they go to
 *     `noticeTexts`, one block per distinct text naming its components (they
 *     are not the SDK's own terms, which only the pom names: `licenseUrl`);
 *  2. (none since S225f: the modules of a `local-maven-repo`, which took
 *     their npm package's root license files, are no longer listed);
 *  3. if none, and the declared license is Apache 2.0 and nothing else
 *     (not «BSD / Apache», not «Apache 1.1 / GPL v2»), the Apache License 2.0
 *     text copied from a library of this same graph that ships it, only up to
 *     `END OF TERMS AND CONDITIONS` (the license text is the same for every
 *     project: the file name says where the copy comes from);
 *  4. if none, and its `group:artifact` is in
 *     `scripts/android-license-texts/MANIFEST.json` WITH THE SAME version,
 *     the text downloaded once from the library's own repository at that
 *     version's tag or commit, or from that of the code it repackages at
 *     the version it carries (`url`; a `note` says why), kept byte for byte
 *     in that folder (`file`). Its sha256 is checked first, and a mismatch
 *     is an error. The file name says where it comes from:
 *     `LICENSE (facebook/fresco v3.6.0)`.
 *     An entry may list several files (`files: [{url, file, sha256}, …]`,
 *     S226i), e.g. a LICENSE and its PATENTS: each is checked the same way
 *     and is one more text, in the manifest's order.
 *     A library of the manifest whose version in the graph is another keeps
 *     no text, and the script says so on the console (the manifest is stale);
 *  5. otherwise nothing: the screen says «sin texto en el paquete».
 *
 * The C/C++ of third parties compiled INTO the app's `.so` (S226i): each
 * component of `scripts/native-license-texts/MANIFEST.json` (keyed
 * `<name>@<version>`: `{name, version, license (SPDX), in: [".so", …],
 * from: "<artifact and version that brings the .so>", files: [...]}`) is one
 * more package of the list, with `nativeIn` (the `.so` it is compiled into)
 * and `nativeFrom`, and its texts in the same `texts`. Each text was
 * downloaded once, outside this script, from a repository at a fixed tag
 * or commit (`url`: GitHub, googlesource or sourceforge), and is kept in
 * that folder; the script only checks each `file` by sha256 (and a cut by
 * its line count) with the same function as rule 4. That repository is the component's own, or
 * that of another project that carries the copy that is compiled (hermes,
 * mini_chromium, zstd), or that of the code it is deduced to derive from;
 * its tag or commit is not always the one of the component's `version`. A
 * text may be a cut of a source file's header (`lines`; `sourceSha256` is
 * the sha256 of the whole file). A `note` on a file says what is not a plain
 * copy (googlesource's base64, decoded; a deduced origin). A component with
 * no verified text is listed with its license and no text (`files: []`).
 * The `.so` may come from a Maven artifact or from an npm package
 * (`nativeFrom`: `expo-sqlite 57.0.1`). Code of the artifact itself
 * (fbjni, yoga inside React Native, …) is not repeated: it is already here.
 *
 * Regenerate after a native dependency changes (an `assembleRelease` first):
 *   node scripts/build-android-licenses.js --fetch
 * Options: --deps <xml> --poms <dir> --gradle-cache <dir> --out <file>
 *          --license-texts <dir> --native-texts <dir> --fetch
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const {TextDecoder} = require('util');
const https = require('https');
// Rule 4 is the same function as the npm list's manifest (S225h).
const {
  normalizeText,
  manifestTexts,
  manifestLabel,
  readLicenseManifest,
} = require('./build-third-party-licenses');

const ROOT = path.resolve(__dirname, '..');
const REPOS = [
  'https://dl.google.com/dl/android/maven2/',
  'https://repo1.maven.org/maven2/',
  'https://www.jitpack.io/',
];
const TEXT_RE =
  /(^|\/)((licen[cs]e|notice|copying)([-._][^/]*)?|third_party_licenses(\.[a-z]+)?)$/i;
const NOT_TEXT_RE =
  /\.(class|kotlin_module|xml|so|dex|json|png|jpe?g|webp|gif|bmp|ico|svg|heic|avif|ttf|otf|woff2?|arsc|bin|mp3|ogg|wav|zip)$/i;
const MAX_POM_CHAIN = 8;
// One name of the Apache License 2.0 and nothing else («Apache-2.0», «ASL
// 2.0», «The Apache Software License, Version 2.0»…), after `apache2Words`.
const APACHE2_NAME =
  /^(the )?(apache( software)?( license)?|asl) (version |v)?2(\.0)?$/;
const APACHE2_TEXT =
  /^\s*Apache License\s+Version 2\.0, January 2004[\s\S]*END OF TERMS AND CONDITIONS/;

const END_OF_TERMS = 'END OF TERMS AND CONDITIONS';

/**
 * The Apache License 2.0 of a text that starts with it, up to and including
 * `END OF TERMS AND CONDITIONS` (pure): the appendix, a NOTICE or other
 * licenses pasted after it belong to that library, not to the ones that get
 * the copy. Null when the text is not the Apache License 2.0.
 */
function apache2LicenseOnly(text) {
  if (!APACHE2_TEXT.test(text)) return null;
  return text.slice(0, text.indexOf(END_OF_TERMS) + END_OF_TERMS.length);
}

const apache2Words = name =>
  name
    .toLowerCase()
    .replace(/[,()\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Whether a declared license is the Apache License 2.0 alone (pure). Several
 * names joined with « / » count only if every one is Apache 2.0: «Simplified
 * BSD License / Apache License, Version 2.0» or «Apache License, Version 1.1 /
 * GNU General Public License v2» are not.
 */
function isApache2Only(license) {
  if (!license) return false;
  return license.split(' / ').every(n => APACHE2_NAME.test(apache2Words(n)));
}

/** The packaging classpath: Maven coordinates and local modules (pure). */
function parseDependencies(xml) {
  const start = xml.indexOf('<package');
  if (start < 0) throw new Error('no <package> block in the dependencies XML');
  const block = xml.slice(start, xml.indexOf('</package>', start));
  const names = new Set();
  const roots = block.match(/roots="([^"]*)"/);
  if (roots) roots[1].split(',').forEach(n => n && names.add(n));
  for (const m of block.matchAll(/\sname="([^"]*)"/g)) names.add(m[1]);
  const maven = new Set();
  const local = new Set();
  for (const n of names) {
    if (n.startsWith(':@@:')) local.add(n.slice(4).replace(/::release$/, ''));
    else maven.add(n.replace(/@(aar|jar)$/, '').replace(/:release$/, ''));
  }
  const sort = s => [...s].sort();
  return {maven: sort(maven), local: sort(local)};
}

/**
 * The npm package of a local module's Gradle project name, among `npmNames`.
 * React Native's autolinking names `@scope/pkg` as `scope_pkg`
 * (`react-native-firebase_app`); Expo's, as `scope-pkg` (`expo-log-box` is
 * `@expo/log-box`). Null when no package matches.
 */
function localModuleToNpm(name, npmNames) {
  const candidates = [name];
  const i = name.indexOf('_');
  if (i >= 0) candidates.push('@' + name.slice(0, i) + '/' + name.slice(i + 1));
  const direct = candidates.find(c => npmNames.has(c));
  if (direct) return direct;
  for (const n of npmNames) {
    if (n.startsWith('@') && n.slice(1).replace('/', '-') === name) return n;
  }
  return null;
}

const tag = (x, t) => {
  const m = x.match(new RegExp('<' + t + '>\\s*([\\s\\S]*?)\\s*</' + t + '>'));
  return m ? m[1].trim() : null;
};

/** The `<license>`s of a pom, `{name, url}` (pure). */
function pomLicenses(pom) {
  const noComments = pom.replace(/<!--[\s\S]*?-->/g, '');
  const block = noComments.match(/<licenses>([\s\S]*?)<\/licenses>/);
  if (!block) return [];
  return [...block[1].matchAll(/<license>([\s\S]*?)<\/license>/g)]
    .map(m => ({name: tag(m[1], 'name'), url: tag(m[1], 'url')}))
    .filter(l => l.name);
}

function pomParent(pom) {
  const p = pom
    .replace(/<!--[\s\S]*?-->/g, '')
    .match(/<parent>([\s\S]*?)<\/parent>/);
  if (!p) return null;
  const g = tag(p[1], 'groupId');
  const a = tag(p[1], 'artifactId');
  const v = tag(p[1], 'version');
  return g && a && v ? `${g}:${a}:${v}` : null;
}

/**
 * The license of `coord`, following the parent chain (pure: `readPom` is
 * injected). Returns {license, licenseFrom} — licenseFrom is null when the
 * library's own pom declares it — or {missing} when a pom can't be found.
 * Throws on a `<parent>` cycle or a chain of more than 8 poms.
 */
function resolveLicense(coord, readPom) {
  let current = coord;
  const seen = [];
  for (let depth = 0; current; depth++) {
    if (seen.includes(current)) {
      throw new Error(
        `${coord}: <parent> cycle (${[...seen, current].join(' -> ')})`,
      );
    }
    if (depth === MAX_POM_CHAIN) {
      throw new Error(
        `${coord}: more than ${MAX_POM_CHAIN} poms in its <parent> chain (${seen.join(' -> ')} -> ${current})`,
      );
    }
    seen.push(current);
    const pom = readPom(current);
    if (pom == null)
      return {license: null, licenseFrom: null, missing: current};
    const lics = pomLicenses(pom);
    if (lics.length > 0) {
      const urls = lics.map(l => l.url).filter(Boolean);
      return {
        license: lics.map(l => l.name).join(' / '),
        licenseUrl: urls.length > 0 ? urls.join(' ') : null,
        licenseFrom: depth === 0 ? null : current,
      };
    }
    current = pomParent(pom);
  }
  return {license: null, licenseFrom: null};
}

// --- a minimal zip reader (central directory), enough for .aar/.jar ---
function zipEntries(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(e + 10);
  let off = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const xlen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    off += 46 + nlen + xlen + clen;
    out.push({
      name,
      read() {
        const ln = buf.readUInt16LE(lho + 26);
        const lx = buf.readUInt16LE(lho + 28);
        const data = buf.subarray(
          lho + 30 + ln + lx,
          lho + 30 + ln + lx + csize,
        );
        return method === 0 ? data : zlib.inflateRawSync(data);
      },
    });
  }
  return out;
}

/**
 * Splits Google's `third_party_licenses.txt` by the byte offsets of its
 * `third_party_licenses.json` ({"<component>": {start, length}}), pure.
 * Each piece is the license of a component bundled INSIDE that SDK. Offsets
 * that can't be right (missing, negative, not whole numbers, past the end of
 * the file, or cutting a UTF-8 character) are an error.
 */
function splitThirdPartyLicenses(txtBuf, index) {
  const utf8 = new TextDecoder('utf-8', {fatal: true});
  return Object.entries(index)
    .map(([component, offsets]) => {
      const {start, length} = offsets || {};
      const where = `third_party_licenses.json: «${component}» (start ${start}, length ${length}) in a ${txtBuf.length}-byte third_party_licenses.txt`;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(length) ||
        start < 0 ||
        length < 0 ||
        start + length > txtBuf.length
      ) {
        throw new Error(`impossible offsets: ${where}`);
      }
      let raw;
      try {
        raw = utf8.decode(txtBuf.subarray(start, start + length));
      } catch {
        throw new Error(`offsets that cut a UTF-8 character: ${where}`);
      }
      return {component, text: normalizeText(raw)};
    })
    .filter(x => x.text);
}

/**
 * License/notice texts inside an archive, nested jars included. Entries with
 * `component` are the pieces of a `third_party_licenses.txt` (notices of
 * what the SDK bundles); a `LICENSE` byte-identical to that `.txt` is the
 * same file twice and is dropped.
 */
function archiveTexts(buf, prefix = '') {
  const found = [];
  const entries = zipEntries(buf).filter(en => !en.name.endsWith('/'));
  const byName = new Map(entries.map(en => [en.name, en]));
  const handled = new Set();
  for (const en of entries) {
    const m = en.name.match(/^(.*?)third_party_licenses\.txt$/);
    const json = m && byName.get(m[1] + 'third_party_licenses.json');
    if (!json) continue;
    const raw = en.read();
    handled.add(en.name);
    for (const other of entries) {
      if (
        /(^|\/)licen[cs]e(\.txt)?$/i.test(other.name) &&
        other.read().equals(raw)
      ) {
        handled.add(other.name);
      }
    }
    for (const piece of splitThirdPartyLicenses(
      raw,
      JSON.parse(json.read().toString('utf8')),
    )) {
      found.push({file: prefix + en.name, ...piece});
    }
  }
  for (const en of entries) {
    if (handled.has(en.name)) continue;
    if (/\.jar$/i.test(en.name)) {
      found.push(...archiveTexts(en.read(), prefix + en.name + '!/'));
    } else if (TEXT_RE.test(en.name) && !NOT_TEXT_RE.test(en.name)) {
      const raw = en.read();
      if (raw.includes(0)) {
        throw new Error(
          `${prefix + en.name}: named like a license text, but binary (NUL bytes)`,
        );
      }
      const text = normalizeText(raw.toString('utf8'));
      if (text) found.push({file: prefix + en.name, text});
    }
  }
  return found.sort(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      ((a.component || '') < (b.component || '') ? -1 : 1),
  );
}

function localMavenRepos(nodeModules) {
  const out = [];
  for (const a of fs.readdirSync(nodeModules)) {
    const dirs = a.startsWith('@')
      ? fs
          .readdirSync(path.join(nodeModules, a))
          .map(b => path.join(nodeModules, a, b))
      : [path.join(nodeModules, a)];
    for (const d of dirs) {
      const repo = path.join(d, 'local-maven-repo');
      if (fs.existsSync(repo)) out.push({pkgDir: d, repo});
    }
  }
  return out;
}

const mavenRel = (g, a, v) => `${g.replace(/\./g, '/')}/${a}/${v}/`;

function get(url) {
  return new Promise(resolve => {
    https
      .get(url, {headers: {'User-Agent': 'license-list-generator'}}, r => {
        if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location) {
          r.resume();
          resolve(get(new URL(r.headers.location, url).href));
          return;
        }
        if (r.statusCode !== 200) {
          r.resume();
          resolve(null);
          return;
        }
        const chunks = [];
        r.on('data', d => chunks.push(d));
        r.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      })
      .on('error', () => resolve(null));
  });
}

function makePomReader({repos, pomDir}) {
  const cacheFile = coord =>
    path.join(pomDir, coord.replace(/:/g, '__') + '.pom');
  const read = coord => {
    const [g, a, v] = coord.split(':');
    for (const {repo, pkgDir} of repos) {
      const f = path.join(repo, mavenRel(g, a, v), `${a}-${v}.pom`);
      if (fs.existsSync(f)) return {text: fs.readFileSync(f, 'utf8'), pkgDir};
    }
    const f = cacheFile(coord);
    return fs.existsSync(f)
      ? {text: fs.readFileSync(f, 'utf8'), pkgDir: null}
      : null;
  };
  /** Downloads the pom of `coord` and of its parents into `pomDir`. */
  const fetchChain = async coord => {
    let current = coord;
    for (let depth = 0; current && depth < MAX_POM_CHAIN; depth++) {
      let pom = read(current);
      if (!pom) {
        const [g, a, v] = current.split(':');
        for (const base of REPOS) {
          const text = await get(base + mavenRel(g, a, v) + `${a}-${v}.pom`);
          if (text && text.includes('<project')) {
            fs.mkdirSync(pomDir, {recursive: true});
            fs.writeFileSync(cacheFile(current), text);
            pom = {text};
            break;
          }
        }
      }
      if (!pom || pomLicenses(pom.text).length > 0) return;
      current = pomParent(pom.text);
    }
  };
  return {read, fetchChain};
}

/** The .aar/.jar of `coord`: a module's local-maven-repo, else Gradle's cache (release over debug). */
function findArtifact(coord, {repos, gradleCache}) {
  const [g, a, v] = coord.split(':');
  for (const {repo} of repos) {
    for (const ext of ['aar', 'jar']) {
      const f = path.join(repo, mavenRel(g, a, v), `${a}-${v}.${ext}`);
      if (fs.existsSync(f)) return f;
    }
  }
  const dir = path.join(gradleCache, g, a, v);
  if (!fs.existsSync(dir)) return null;
  const files = [];
  for (const h of fs.readdirSync(dir)) {
    for (const f of fs.readdirSync(path.join(dir, h))) {
      if (/\.(aar|jar)$/.test(f) && !/-(sources|javadoc)\.jar$/.test(f)) {
        files.push(path.join(dir, h, f));
      }
    }
  }
  const release = files.filter(f => !/-debug\.aar$/.test(f));
  const pick = release.length > 0 ? release : files;
  if (pick.length > 1)
    throw new Error(`${coord}: more than one artifact (${pick.join(', ')})`);
  return pick[0] || null;
}

/**
 * The npm package (`{name, version}` of its package.json) whose
 * `local-maven-repo` has the pom of `coord`, or null.
 */
function localMavenOwner(coord, repos) {
  const [g, a, v] = coord.split(':');
  for (const {repo, pkgDir} of repos) {
    if (fs.existsSync(path.join(repo, mavenRel(g, a, v), `${a}-${v}.pom`))) {
      const {name, version} = JSON.parse(
        fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
      );
      return {name, version};
    }
  }
  return null;
}

/**
 * The C/C++ components of the native manifest (S226i), checked: the key is
 * `<name>@<version>`, `license` and `from` are strings, `in` lists `.so`
 * files, and `files` is a list (empty when no text was verified). Each file
 * goes through `manifestTexts` (sha256 or fail).
 */
function readNativeComponents(dir) {
  const manifest = readLicenseManifest(dir);
  const readFile = file => fs.readFileSync(path.join(dir, file));
  const str = x => typeof x === 'string' && x.length > 0;
  return Object.entries(manifest).map(([key, e]) => {
    const bad = why => new Error(`native-license-texts: ${key}: ${why}`);
    if (!e || !str(e.name) || !str(e.version))
      throw bad('needs name and version');
    if (key !== `${e.name}@${e.version}`)
      throw bad('the key is not <name>@<version>');
    if (!str(e.license)) throw bad('needs license (SPDX)');
    if (!str(e.from))
      throw bad('needs from (the artifact that brings the .so)');
    if (
      !Array.isArray(e.in) ||
      e.in.length === 0 ||
      !e.in.every(x => str(x) && x.endsWith('.so'))
    ) {
      throw bad('needs in, a list of .so');
    }
    if (!Array.isArray(e.files))
      throw bad('needs files (an empty list when there is no text)');
    return {
      name: e.name,
      version: e.version,
      license: e.license,
      texts: manifestTexts(e.name, e.version, manifest, readFile),
      in: e.in,
      from: e.from,
    };
  });
}

/**
 * The parts of a native component's `from` that the build no longer has
 * (S226n2). `from` is one or more `<artifact> <version>[ (note)]` joined
 * by `; `; a Maven artifact (`group:name`) must be in `maven` (the
 * `group:name:version` of the resolved graph) and an npm package in
 * `npm` (`name@version` of the JS list). After an upgrade of React Native,
 * Hermes, Fresco… the component's version would be stale: the generator
 * says so, like rule 4 does for its manifest.
 */
function nativeFromMissing(from, maven, npm) {
  return from
    .split('; ')
    .map(part => part.trim())
    .filter(part => {
      const m = part.match(/^(\S+) (\S+)/);
      if (!m) return true;
      return m[1].includes(':')
        ? !maven.has(`${m[1]}:${m[2]}`)
        : !npm.has(`${m[1]}@${m[2]}`);
    });
}

async function buildAndroidLicenseList(opts) {
  const deps = parseDependencies(fs.readFileSync(opts.deps, 'utf8'));
  const {local} = deps;
  const jsList = JSON.parse(fs.readFileSync(opts.jsList, 'utf8'));
  const jsNames = new Set(jsList.packages.map(p => p.name));
  const notInJs = local.filter(n => !localModuleToNpm(n, jsNames));
  if (notInJs.length > 0) {
    throw new Error(
      'local native modules missing from thirdPartyLicenses.json: ' +
        notInJs.join(', '),
    );
  }
  const repos = localMavenRepos(opts.nodeModules);
  // The Expo modules of a local-maven-repo: the native half of an npm package
  // that the JS list already has, with the same version.
  const jsListed = new Set(jsList.packages.map(p => `${p.name}@${p.version}`));
  const fromNpm = [];
  const notSameVersion = [];
  for (const c of deps.maven) {
    const owner = localMavenOwner(c, repos);
    if (!owner) continue;
    const v = c.split(':')[2];
    if (owner.version !== v || !jsListed.has(`${owner.name}@${v}`)) {
      notSameVersion.push(`${c} (npm ${owner.name}@${owner.version})`);
    }
    fromNpm.push(c);
  }
  if (notSameVersion.length > 0) {
    throw new Error(
      'local-maven-repo modules whose npm package is not in thirdPartyLicenses.json with the same version: ' +
        notSameVersion.join(', '),
    );
  }
  const maven = deps.maven.filter(c => !fromNpm.includes(c));
  const manifest = readLicenseManifest(opts.licenseTexts);
  const readText = file => fs.readFileSync(path.join(opts.licenseTexts, file));
  const stale = [];
  const poms = makePomReader({repos, pomDir: opts.pomDir});
  if (opts.fetch) for (const c of maven) await poms.fetchChain(c);

  const textsOf = new Map(); // coord -> own archive texts
  const missing = [];
  for (const c of maven) {
    const f = findArtifact(c, {repos, gradleCache: opts.gradleCache});
    if (!f) missing.push(c + ': no .aar/.jar in Gradle cache');
    textsOf.set(c, f ? archiveTexts(fs.readFileSync(f)) : []);
  }
  // The Apache License 2.0 text, from the first library (by name) that ships it.
  let apache = null;
  for (const c of maven) {
    const t = textsOf
      .get(c)
      .find(x => !x.component && APACHE2_TEXT.test(x.text));
    if (t) {
      apache = {
        file: `${t.file.split('/').pop()} (Apache License 2.0, copia de ${c})`,
        text: apache2LicenseOnly(t.text),
      };
      break;
    }
  }

  const texts = {};
  const {createHash} = require('crypto');
  const keep = ({file, text}) => {
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
    texts[hash] = text;
    return {file, hash};
  };
  const packages = maven.map(coord => {
    const [g, a, v] = coord.split(':');
    const res = resolveLicense(coord, c => {
      const p = poms.read(c);
      return p ? p.text : null;
    });
    if (res.missing) missing.push(res.missing + ': no pom (run with --fetch)');
    const own = textsOf.get(coord);
    const isNotice = x => /(^|\/)notice[^/]*$/i.test(x.file);
    let lic = own.filter(x => !x.component && !isNotice(x));
    const notices = own.filter(x => !x.component && isNotice(x));
    // The pieces of third_party_licenses.txt, one block per distinct text,
    // labelled with every component that carries it.
    const groups = new Map();
    for (const x of own.filter(y => y.component)) {
      const g = groups.get(x.text) || {
        file: x.file,
        text: x.text,
        components: [],
      };
      g.components.push(x.component);
      groups.set(x.text, g);
    }
    for (const g of groups.values()) {
      notices.push({
        file: `${g.file.split('/').pop()} · ${g.components.join(', ')}`,
        text: g.text,
      });
    }
    if (lic.length === 0 && apache && isApache2Only(res.license)) {
      lic = [apache];
    }
    if (lic.length === 0) {
      const t = manifestTexts(`${g}:${a}`, v, manifest, readText);
      if (t && t.stale) stale.push(`${coord} (manifest: ${t.stale})`);
      else if (t) lic = t;
    }
    const entry = {
      name: `${g}:${a}`,
      version: v,
      license: res.license,
      licenseTexts: lic.map(keep),
      noticeTexts: notices.map(keep),
    };
    if (res.licenseUrl) entry.licenseUrl = res.licenseUrl;
    if (res.licenseFrom) entry.licenseFrom = res.licenseFrom;
    return entry;
  });
  if (missing.length > 0)
    throw new Error('cannot list:\n' + missing.join('\n'));
  // The C/C++ of third parties inside the .so (S226i).
  const native = opts.nativeTexts ? readNativeComponents(opts.nativeTexts) : [];
  const nativeStale = [];
  for (const c of native) {
    for (const part of nativeFromMissing(
      c.from,
      new Set(deps.maven),
      jsListed,
    )) {
      nativeStale.push(`${c.name}@${c.version}: ${part}`);
    }
    packages.push({
      name: c.name,
      version: c.version,
      license: c.license,
      licenseTexts: c.texts.map(keep),
      noticeTexts: [],
      nativeIn: c.in,
      nativeFrom: c.from,
    });
  }
  if (nativeStale.length > 0) {
    console.warn(
      'native-license-texts/MANIFEST.json: from (artifact and version) not in this build, the component may be stale:\n' +
        nativeStale.join('\n'),
    );
  }
  if (stale.length > 0) {
    console.warn(
      'android-license-texts/MANIFEST.json has another version of (left without text):\n' +
        stale.join('\n'),
    );
  }
  const sortedTexts = {};
  for (const k of Object.keys(texts).sort()) sortedTexts[k] = texts[k];
  return {
    source: 'release-artifact-dependencies.xml (<package>), poms, .aar/.jar',
    scope:
      'Maven libraries of the release packaging classpath; local native modules (' +
      local.length +
      ') and Expo modules of a local-maven-repo (' +
      fromNpm.length +
      ') are npm packages already in thirdPartyLicenses.json with the same version, not listed here' +
      (native.length > 0
        ? '; plus ' +
          native.length +
          ' C/C++ components compiled into the .so (nativeIn, nativeFrom)'
        : ''),
    packages,
    texts: sortedTexts,
  };
}

function parseArgs(argv) {
  const opts = {
    deps: path.join(
      ROOT,
      'android/app/build/intermediates/incremental/lintVitalAnalyzeRelease/release-artifact-dependencies.xml',
    ),
    pomDir: path.join(ROOT, 'node_modules/.cache/android-licenses/poms'),
    gradleCache: path.join(os.homedir(), '.gradle/caches/modules-2/files-2.1'),
    nodeModules: path.join(ROOT, 'node_modules'),
    jsList: path.join(ROOT, 'src/data/thirdPartyLicenses.json'),
    licenseTexts: path.join(ROOT, 'scripts/android-license-texts'),
    nativeTexts: path.join(ROOT, 'scripts/native-license-texts'),
    out: path.join(ROOT, 'src/data/androidLicenses.json'),
    fetch: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--fetch') opts.fetch = true;
    else if (k === '--deps') opts.deps = path.resolve(argv[++i]);
    else if (k === '--poms') opts.pomDir = path.resolve(argv[++i]);
    else if (k === '--gradle-cache') opts.gradleCache = path.resolve(argv[++i]);
    else if (k === '--out') opts.out = path.resolve(argv[++i]);
    else if (k === '--license-texts')
      opts.licenseTexts = path.resolve(argv[++i]);
    else if (k === '--native-texts') opts.nativeTexts = path.resolve(argv[++i]);
    else throw new Error('unknown option ' + k);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const list = await buildAndroidLicenseList(opts);
  const json = JSON.stringify(list, null, 2) + '\n';
  fs.writeFileSync(opts.out, json);
  const withText = list.packages.filter(p => p.licenseTexts.length > 0).length;
  console.log(
    `${list.packages.length} libraries · ${withText} with license text · ` +
      `${list.packages.length - withText} without · ` +
      `${Object.keys(list.texts).length} distinct texts · ` +
      `${Buffer.byteLength(json)} bytes -> ${path.relative(ROOT, opts.out)}`,
  );
}

module.exports = {
  parseDependencies,
  localModuleToNpm,
  pomLicenses,
  resolveLicense,
  isApache2Only,
  apache2LicenseOnly,
  archiveTexts,
  splitThirdPartyLicenses,
  manifestTexts,
  manifestLabel,
  readNativeComponents,
  nativeFromMissing,
  buildAndroidLicenseList,
};

if (require.main === module) {
  main().catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
