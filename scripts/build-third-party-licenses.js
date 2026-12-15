/**
 * build-third-party-licenses — writes `src/data/thirdPartyLicenses.json`, the
 * list the «Licencias de terceros» screen shows (R9-554).
 *
 * What it lists: the JavaScript packages of PRODUCTION according to
 * `package-lock.json` (lockfile v3) — every entry under `packages` without
 * `dev` or `devOptional`, i.e. the closure of `dependencies` (and their
 * dependencies, optional dependencies and required peers). Two exclusions,
 * both measured from the lockfile itself:
 *  - entries with an `os` or `cpu` constraint (today only the 11
 *    `lightningcss-<platform>` binaries): native Node binaries for the BUILD
 *    machine, optional, and only one of them is ever installed;
 *  - repeated `name@version` (the same package nested twice) appear once.
 *
 * For each package: name, version, the license DECLARED in the lockfile
 * (`license`; null when the lockfile has none), and the TEXT of its license
 * file(s) (`LICENSE*`, `LICENCE*`, `UNLICENSE*`, `COPYING*`) and `NOTICE*` when they exist
 * in the installed package's root folder. Identical texts are stored once,
 * keyed by a short sha256 of the text, so the JSON doesn't carry 700 copies
 * of the same Apache-2.0. A package with no such file keeps its declared
 * license and an empty `licenseTexts` (the screen says «sin texto en el
 * paquete»), unless the manifest below has it.
 *
 * The manifest (S225h, the same rule as rule 4 of build-android-licenses.js):
 * a package with NO license file of its own takes the text listed for it in
 * `scripts/npm-license-texts/MANIFEST.json` WITH THE SAME version — the
 * repository's LICENSE downloaded once from the commit (`gitHead`) or tag
 * npm records for that version (`url`), kept byte for byte in that folder
 * (`file`). Its sha256 is checked first, and a mismatch is an error. An
 * entry may instead list several files (`files: [{url, file, sha256}, …]`,
 * S226i), e.g. the two texts of `(MIT OR Apache-2.0)`; each one is checked
 * the same way and becomes one more text, in the manifest's order. The
 * file name says where it comes from: `LICENSE (react/metro b71015ef)`. A
 * package of the manifest whose version in the lockfile is another keeps no
 * text, and the script says so on the console (the manifest is stale). The
 * key is the package name; a package the lockfile has in two versions has
 * one key per version, `<name>@<version>`. A package's own file always wins.
 * Nothing is written from memory: what is neither in the package nor
 * downloaded at its version is not in the list.
 *
 * NOT covered here (the screen says so): the native Android libraries
 * (Maven/Gradle), which need a Gradle run to be listed.
 *
 * Regenerate after any change to `package-lock.json` (and an `npm ci`):
 *   node scripts/build-third-party-licenses.js
 * Options: --lock <package-lock.json> --node-modules <dir> --out <file>
 *          --license-texts <dir with MANIFEST.json>
 * The gate test `__tests__/thirdPartyLicensesList.test.ts` fails when the
 * committed list no longer matches the lockfile.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');

const LICENSE_FILE = /^((un)?licen[cs]e|copying)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

/**
 * The production packages of a v3 lockfile, sorted by name and version.
 * Pure (reads only the lockfile object), so the gate test can recompute it
 * without `node_modules`.
 * @returns {{name: string, version: string, license: string|null, lockPath: string}[]}
 */
function listProductionPackages(lock) {
  if (!lock || lock.lockfileVersion < 2 || !lock.packages) {
    throw new Error('package-lock.json v2/v3 with a `packages` map expected');
  }
  const seen = new Map();
  for (const [lockPath, entry] of Object.entries(lock.packages)) {
    if (!lockPath) continue; // the root project itself
    // `dev`: reachable only from devDependencies. `devOptional`: reachable
    // only from devDependencies or through an OPTIONAL peer (which npm never
    // installs on its own) — e.g. `jest`, an optional peer of
    // @testing-library/react-native. Neither is in the closure of
    // `dependencies` (measured: the 805 entries left are exactly that
    // closure, walked edge by edge).
    if (entry.dev || entry.devOptional) continue;
    if (entry.os || entry.cpu) continue;
    if (entry.link) continue;
    const name =
      entry.name || lockPath.slice(lockPath.lastIndexOf('node_modules/') + 13);
    const version = entry.version;
    const key = name + '@' + version;
    if (seen.has(key)) continue;
    seen.set(key, {
      name,
      version,
      license: typeof entry.license === 'string' ? entry.license : null,
      lockPath,
    });
  }
  return [...seen.values()].sort(
    (a, b) =>
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.version < b.version ? -1 : a.version > b.version ? 1 : 0),
  );
}

function normalizeText(raw) {
  return raw
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function hashText(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/**
 * `LICENSE (owner/repo ref)` for a raw.githubusercontent.com URL (a commit is
 * shortened to 8 characters); `LICENSE (repo/path ref)` for a googlesource
 * `+/<ref>/<file>` URL and `COPYING (project ref)` for a sourceforge
 * `p/<project>/code/ci/<ref>/tree/<file>` one (S226n2); else the URL's last
 * path segment and host. With `lines` (`[first, last]`, a cut of the file,
 * S226n2) the file name is followed by `, líneas first-last`:
 * `external/dtoa/dtoa.c, líneas 1-18 (facebook/hermes hermes-v250829098.0.16)`.
 * A file below the repo root keeps its path (S226n2: icu's
 * `base/third_party/icu/LICENSE` and mini_chromium's `LICENSE` would
 * otherwise read the same, and the screen keys the texts by this label).
 */
function manifestLabel(url, lines) {
  const short = ref => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 8) : ref);
  const u = new URL(url);
  let file = u.pathname.split('/').pop();
  let where = u.host;
  const gh = url.match(
    /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/,
  );
  const gs = u.host.endsWith('.googlesource.com')
    ? u.pathname.match(/^\/(.+)\/\+\/([^/]+)\/(.+)$/)
    : null;
  const sf =
    u.host === 'sourceforge.net'
      ? u.pathname.match(/^\/p\/([^/]+)\/code\/ci\/([^/]+)\/tree\/(.+)$/)
      : null;
  if (gh) {
    file = gh[4];
    where = `${gh[1]}/${gh[2]} ${short(gh[3])}`;
  } else if (gs) {
    file = gs[3];
    where = `${gs[1]} ${short(gs[2])}`;
  } else if (sf) {
    file = sf[3];
    where = `${sf[1]} ${short(sf[2])}`;
  }
  const cut = lines ? `, líneas ${lines[0]}-${lines[1]}` : '';
  return `${file}${cut} (${where})`;
}

/** The manifest of downloaded texts (`{}` when the folder has none). */
function readLicenseManifest(dir) {
  const f = path.join(dir, 'MANIFEST.json');
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
}

/**
 * The files of a manifest entry, in order: its `files` list
 * (`[{url, file, sha256}, …]`, S226i), or the one `{url, file, sha256}` of the
 * older format. An entry with both, or a file without its three strings, is
 * an error.
 *
 * A file may be an exact CUT of the downloaded source (S226n2: a license
 * that lives only in the header of a source file): `lines: [first, last]`
 * (1-based, inclusive) and `sourceSha256`, the sha256 of the whole download,
 * so the cut can be checked again with curl. `file` then holds exactly those
 * lines, each with its `\n`, and `sha256` is the cut's. Both keys or neither;
 * `lines` two integers 1 <= first <= last; `sourceSha256` 64 hex digits.
 */
function manifestFiles(name, m) {
  const single = ['url', 'file', 'sha256'].some(k => k in m);
  if ('files' in m && single) {
    throw new Error(
      `${name}: the manifest entry has both files and url/file/sha256`,
    );
  }
  if ('files' in m && !Array.isArray(m.files)) {
    throw new Error(`${name}: the manifest entry's files is not a list`);
  }
  const files = 'files' in m ? m.files : [m];
  for (const f of files) {
    if (!f || ['url', 'file', 'sha256'].some(k => typeof f[k] !== 'string')) {
      throw new Error(`${name}: a manifest file needs url, file and sha256`);
    }
    if ('lines' in f !== 'sourceSha256' in f) {
      throw new Error(
        `${name}: ${f.file}: a cut needs both lines and sourceSha256`,
      );
    }
    if ('lines' in f) {
      const l = f.lines;
      if (
        !Array.isArray(l) ||
        l.length !== 2 ||
        !l.every(Number.isInteger) ||
        l[0] < 1 ||
        l[0] > l[1]
      ) {
        throw new Error(
          `${name}: ${f.file}: lines must be [first, last], 1 <= first <= last`,
        );
      }
      if (
        typeof f.sourceSha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(f.sourceSha256)
      ) {
        throw new Error(
          `${name}: ${f.file}: sourceSha256 must be 64 hex digits`,
        );
      }
    }
  }
  return files;
}

/**
 * The downloaded texts of `name` at `version`, or null. The entry is
 * `<name>@<version>` when the manifest has that key (a package present in two
 * versions), else `<name>`. An entry has one file (`url`, `file`, `sha256`)
 * or several (`files: [{url, file, sha256}, …]`, S226i: a dual license with
 * one text per license, or a LICENSE with its PATENTS); the result is one
 * text per file, in the manifest's order, each labelled with its own URL
 * (`manifestLabel`). `readFile(file)` returns the file's bytes (injected).
 * Throws when any file's bytes don't have its sha256; returns {stale} when
 * the manifest has the package at another version. Shared with
 * build-android-licenses.js (its rule 4 and its native manifest).
 */
function manifestTexts(name, version, manifest, readFile) {
  const own = k =>
    Object.prototype.hasOwnProperty.call(manifest, k) ? manifest[k] : null;
  const m = own(name + '@' + version) || own(name);
  if (!m) return null;
  if (m.version !== version) return {stale: m.version};
  return manifestFiles(name, m).map(f => {
    const bytes = readFile(f.file);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== f.sha256) {
      throw new Error(
        `${name}: ${f.file} has sha256 ${sha}, the manifest says ${f.sha256}`,
      );
    }
    if (f.lines) {
      // A cut holds exactly last-first+1 lines, each ending in \n.
      const s = bytes.toString('utf8');
      const n = f.lines[1] - f.lines[0] + 1;
      if (!s.endsWith('\n') || s.split('\n').length - 1 !== n) {
        throw new Error(
          `${name}: ${f.file} is not lines ${f.lines[0]}-${f.lines[1]} (${n} lines)`,
        );
      }
    }
    return {
      file: manifestLabel(f.url, f.lines),
      text: normalizeText(bytes.toString('utf8')),
    };
  });
}

/** The license and notice files in a package's root folder, read and normalized. */
function readPackageTexts(pkgDir) {
  let files;
  try {
    files = fs.readdirSync(pkgDir, {withFileTypes: true});
  } catch {
    return null; // not installed
  }
  const pick = re =>
    files
      .filter(f => f.isFile() && re.test(f.name))
      .map(f => f.name)
      .sort()
      .map(file => ({
        file,
        text: normalizeText(fs.readFileSync(path.join(pkgDir, file), 'utf8')),
      }))
      .filter(x => x.text.length > 0);
  let version = null;
  try {
    version = JSON.parse(
      fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
    ).version;
  } catch {
    // no readable package.json: reported as a version mismatch below
  }
  return {version, licenses: pick(LICENSE_FILE), notices: pick(NOTICE_FILE)};
}

function buildLicenseList({lock, nodeModulesParent, licenseTexts}) {
  const manifest = licenseTexts ? readLicenseManifest(licenseTexts) : {};
  const readText = file => fs.readFileSync(path.join(licenseTexts, file));
  const stale = [];
  const texts = {};
  const keep = ({file, text}) => {
    const hash = hashText(text);
    texts[hash] = text;
    return {file, hash};
  };
  const problems = [];
  const packages = listProductionPackages(lock).map(p => {
    const found = readPackageTexts(path.join(nodeModulesParent, p.lockPath));
    if (!found) problems.push(p.lockPath + ': not installed');
    else if (found.version !== p.version)
      problems.push(
        `${p.lockPath}: installed ${found.version}, lockfile ${p.version}`,
      );
    let licenses = found ? found.licenses : [];
    if (found && licenses.length === 0) {
      const t = manifestTexts(p.name, p.version, manifest, readText);
      if (t && t.stale)
        stale.push(`${p.name}@${p.version} (manifest: ${t.stale})`);
      else if (t) licenses = t;
    }
    return {
      name: p.name,
      version: p.version,
      license: p.license,
      licenseTexts: licenses.map(keep),
      noticeTexts: found ? found.notices.map(keep) : [],
    };
  });
  if (problems.length > 0) {
    // Texts from a missing or different version would be a guess: refuse.
    throw new Error(
      'node_modules does not match package-lock.json (run `npm ci`):\n' +
        problems.join('\n'),
    );
  }
  if (stale.length > 0) {
    console.warn(
      'npm-license-texts/MANIFEST.json has another version of (left without text):\n' +
        stale.join('\n'),
    );
  }
  const sortedTexts = {};
  for (const k of Object.keys(texts).sort()) sortedTexts[k] = texts[k];
  return {
    source: 'package-lock.json',
    scope: 'npm production packages (no devDependencies, no os/cpu binaries)',
    packages,
    texts: sortedTexts,
  };
}

function parseArgs(argv) {
  const opts = {
    lock: path.join(ROOT, 'package-lock.json'),
    nodeModulesParent: ROOT,
    out: path.join(ROOT, 'src', 'data', 'thirdPartyLicenses.json'),
    licenseTexts: path.join(ROOT, 'scripts', 'npm-license-texts'),
  };
  for (let i = 0; i < argv.length; i += 2) {
    const v = argv[i + 1];
    if (argv[i] === '--lock') opts.lock = path.resolve(v);
    else if (argv[i] === '--node-modules')
      opts.nodeModulesParent = path.dirname(path.resolve(v));
    else if (argv[i] === '--out') opts.out = path.resolve(v);
    else if (argv[i] === '--license-texts') opts.licenseTexts = path.resolve(v);
    else throw new Error('unknown option ' + argv[i]);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(fs.readFileSync(opts.lock, 'utf8'));
  const list = buildLicenseList({
    lock,
    nodeModulesParent: opts.nodeModulesParent,
    licenseTexts: opts.licenseTexts,
  });
  const json = JSON.stringify(list, null, 2) + '\n';
  fs.writeFileSync(opts.out, json);
  const withText = list.packages.filter(p => p.licenseTexts.length > 0).length;
  console.log(
    `${list.packages.length} packages · ${withText} with license text · ` +
      `${list.packages.length - withText} without · ` +
      `${Object.keys(list.texts).length} distinct texts · ` +
      `${Buffer.byteLength(json)} bytes -> ${path.relative(ROOT, opts.out)}`,
  );
}

module.exports = {
  listProductionPackages,
  buildLicenseList,
  normalizeText,
  manifestTexts,
  manifestFiles,
  manifestLabel,
  readLicenseManifest,
};

if (require.main === module) main();
