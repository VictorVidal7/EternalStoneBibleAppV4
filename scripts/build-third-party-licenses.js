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
 * paquete»). Nothing is written from memory: what is not in the package is
 * not in the list.
 *
 * NOT covered here (the screen says so): the native Android libraries
 * (Maven/Gradle), which need a Gradle run to be listed.
 *
 * Regenerate after any change to `package-lock.json` (and an `npm ci`):
 *   node scripts/build-third-party-licenses.js
 * Options: --lock <package-lock.json> --node-modules <dir> --out <file>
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

function buildLicenseList({lock, nodeModulesParent}) {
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
    return {
      name: p.name,
      version: p.version,
      license: p.license,
      licenseTexts: found ? found.licenses.map(keep) : [],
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
  };
  for (let i = 0; i < argv.length; i += 2) {
    const v = argv[i + 1];
    if (argv[i] === '--lock') opts.lock = path.resolve(v);
    else if (argv[i] === '--node-modules')
      opts.nodeModulesParent = path.dirname(path.resolve(v));
    else if (argv[i] === '--out') opts.out = path.resolve(v);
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

module.exports = {listProductionPackages, buildLicenseList, normalizeText};

if (require.main === module) main();
