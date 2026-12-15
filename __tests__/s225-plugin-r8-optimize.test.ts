/**
 * @jest-environment node
 *
 * S225 — plugins/with-r8-optimize.js: the prebuilt android/app/build.gradle
 * must point R8 at `proguard-android-optimize.txt` (no `-dontoptimize`).
 *
 * Input is Expo's REAL Android template, the one `expo prebuild` uses by
 * default: `node_modules/expo/template.tgz` (expo-template-bare-minimum, see
 * @expo/cli resolveLocalTemplate.js), read straight from the tarball.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const {compileModsAsync} = require('@expo/config-plugins');
const withR8Optimize = require('../plugins/with-r8-optimize');
const {applyR8Optimize} = withR8Optimize;

const TEMPLATE_TGZ = path.join(
  __dirname,
  '..',
  'node_modules',
  'expo',
  'template.tgz',
);

/** Every regular file of a .tgz, by path (minimal ustar reader). */
function readTgz(file: string): Map<string, Buffer> {
  const tar = zlib.gunzipSync(fs.readFileSync(file));
  const out = new Map<string, Buffer>();
  let off = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every(b => b === 0)) break;
    const str = (a: number, b: number) =>
      header.subarray(a, b).toString('utf8').replace(/\0.*$/s, '');
    const prefix = str(345, 500);
    const name = (prefix ? prefix + '/' : '') + str(0, 100);
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const body = tar.subarray(off + 512, off + 512 + size);
    if (type === '0') out.set(name, Buffer.from(body));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const TEMPLATE = readTgz(TEMPLATE_TGZ);
const GRADLE_PATH = 'package/android/app/build.gradle';
const GRADLE = TEMPLATE.get(GRADLE_PATH)!.toString('utf8');
const PLAIN = 'getDefaultProguardFile("proguard-android.txt")';
const OPTIMIZE = 'getDefaultProguardFile("proguard-android-optimize.txt")';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, {recursive: true, force: true});
});

/** Extracts the template's android/ tree into a fresh temp project. */
function makeProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's225-r8-'));
  roots.push(root);
  for (const [name, body] of TEMPLATE) {
    if (!name.startsWith('package/android/')) continue;
    const dest = path.join(root, name.slice('package/'.length));
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, body);
  }
  return root;
}

/** Runs ONLY this plugin through Expo's real mod compiler (prebuild's path). */
async function prebuildWithPlugin(projectRoot: string) {
  const config = withR8Optimize({
    name: 'S225',
    slug: 's225',
    android: {package: 'com.eternalstonebible.app'},
  });
  await compileModsAsync(config, {
    projectRoot,
    platforms: ['android'],
    assertMissingModProviders: false,
  });
  return fs.readFileSync(
    path.join(projectRoot, 'android', 'app', 'build.gradle'),
    'utf8',
  );
}

describe('S225 — with-r8-optimize over the real Expo template', () => {
  it('the template still ships the unoptimized default (once)', () => {
    expect(GRADLE.split(PLAIN)).toHaveLength(2);
    expect(GRADLE).not.toContain(OPTIMIZE);
  });

  it('prebuild swaps it for proguard-android-optimize.txt and touches nothing else', async () => {
    const out = await prebuildWithPlugin(makeProject());
    expect(out).toContain(`proguardFiles ${OPTIMIZE}, "proguard-rules.pro"`);
    expect(out).not.toContain(PLAIN);
    // Everything before and after the one call is byte-for-byte the template.
    const at = GRADLE.indexOf(PLAIN);
    expect(out.slice(0, at)).toBe(GRADLE.slice(0, at));
    expect(out.slice(at + OPTIMIZE.length)).toBe(
      GRADLE.slice(at + PLAIN.length),
    );
    expect(out.length - GRADLE.length).toBe(OPTIMIZE.length - PLAIN.length);
  });

  it('is idempotent: a second prebuild over its own output changes nothing', async () => {
    const root = makeProject();
    const once = await prebuildWithPlugin(root);
    const twice = await prebuildWithPlugin(root);
    expect(twice).toBe(once);
    expect(applyR8Optimize(once)).toBe(once);
  });

  it('fails loudly when the template names neither file', async () => {
    const root = makeProject();
    const gradle = path.join(root, 'android', 'app', 'build.gradle');
    const reworded = GRADLE.replace(
      PLAIN,
      'getDefaultProguardFile("proguard-android-something-new.txt")',
    );
    fs.writeFileSync(gradle, reworded);
    await expect(prebuildWithPlugin(root)).rejects.toThrow(
      /with-r8-optimize: android\/app\/build\.gradle names neither/,
    );
    expect(() => applyR8Optimize(reworded)).toThrow(/with-r8-optimize/);
    // And the file on disk stays as it was.
    expect(fs.readFileSync(gradle, 'utf8')).toBe(reworded);
  });

  it('is registered in app.json, after expo-build-properties', () => {
    const appJson = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'app.json'), 'utf8'),
    );
    const names = appJson.expo.plugins.map((p: string | [string, unknown]) =>
      Array.isArray(p) ? p[0] : p,
    );
    const mine = names.indexOf('./plugins/with-r8-optimize');
    expect(mine).toBeGreaterThan(-1);
    expect(mine).toBeGreaterThan(names.indexOf('expo-build-properties'));
    expect(names.indexOf('expo-build-properties')).toBeGreaterThan(-1);
  });
});
