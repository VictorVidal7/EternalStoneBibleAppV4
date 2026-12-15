/**
 * @jest-environment node
 *
 * S226 — R8 with optimization (plugins/with-r8-optimize.js) removes members
 * that C++ reaches by name. app.json's expo-build-properties must carry the
 * -keep rules for them (and shrinkResources), and prebuild must write them
 * into android/app/proguard-rules.pro and gradle.properties.
 *
 * - WorkletNativeRuntime.mHybridData: fbjni HybridClass, read by name from
 *   C++ (Duet D, R1: removed by the optimized build; the unoptimized one
 *   already renamed it, S226 binary sweep).
 * - JavaScriptEvaluateException(String,String) and
 *   InvalidConvertibleException(String): constructed from C++ with
 *   newInstance (S225 R8 agent; removed by R8).
 * - JavascriptException(String) and InvalidArgsNumberException(int,int,int):
 *   also built from C++; the optimized build inlines them away (S226 binary
 *   sweep: no <init> left in mapping.txt).
 * - UnexpectedException(String) and SQLiteErrorException(String): built from
 *   C++ too; they survive today only because Kotlin also calls them (S226
 *   reviewer), so they are kept on purpose.
 *
 * Input is Expo's REAL Android template (node_modules/expo/template.tgz) and
 * the REAL expo-build-properties plugin with app.json's own props.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const {compileModsAsync} = require('@expo/config-plugins');
// The package's app.plugin.js re-exports this file (not reachable via exports).
const {
  withBuildProperties,
} = require('../node_modules/expo-build-properties/build/withBuildProperties');

const ROOT = path.join(__dirname, '..');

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
    if (type === '0')
      out.set(name, Buffer.from(tar.subarray(off + 512, off + 512 + size)));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const TEMPLATE = readTgz(
  path.join(ROOT, 'node_modules', 'expo', 'template.tgz'),
);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, {recursive: true, force: true});
});

function makeProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's226-keep-'));
  roots.push(root);
  for (const [name, body] of TEMPLATE) {
    if (!name.startsWith('package/android/')) continue;
    const dest = path.join(root, name.slice('package/'.length));
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, body);
  }
  return root;
}

function appJsonBuildProps() {
  const appJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'),
  );
  const entry = appJson.expo.plugins.find(
    (p: string | [string, unknown]) =>
      Array.isArray(p) && p[0] === 'expo-build-properties',
  );
  expect(entry).toBeDefined();
  return entry[1];
}

/** prebuild's path: expo-build-properties with app.json's props, real mods. */
async function prebuild() {
  const root = makeProject();
  const config = withBuildProperties(
    {
      name: 'S226',
      slug: 's226',
      android: {package: 'com.eternalstonebible.app'},
    },
    appJsonBuildProps(),
  );
  await compileModsAsync(config, {
    projectRoot: root,
    platforms: ['android'],
    assertMissingModProviders: false,
  });
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  return {
    rules: read('android/app/proguard-rules.pro'),
    props: read('android/gradle.properties'),
  };
}

const KEEPS = [
  '-keepclassmembers class expo.modules.kotlin.jni.worklets.WorkletNativeRuntime { com.facebook.jni.HybridData mHybridData; }',
  '-keep class expo.modules.kotlin.exception.JavaScriptEvaluateException { <init>(java.lang.String,java.lang.String); }',
  '-keep class expo.modules.sqlite.InvalidConvertibleException { <init>(java.lang.String); }',
  '-keepclassmembers class com.facebook.react.common.JavascriptException { <init>(java.lang.String); }',
  '-keepclassmembers class expo.modules.kotlin.exception.InvalidArgsNumberException { <init>(int,int,int); }',
  '-keepclassmembers class expo.modules.kotlin.exception.UnexpectedException { <init>(java.lang.String); }',
  '-keepclassmembers class expo.modules.sqlite.SQLiteErrorException { <init>(java.lang.String); }',
];

describe('S226 — app.json keeps what C++ reads by name under R8 optimize', () => {
  it('prebuild writes the seven -keep rules into proguard-rules.pro', async () => {
    const {rules} = await prebuild();
    const lines = rules.split('\n').map(l => l.trim());
    for (const keep of KEEPS) expect(lines).toContain(keep);
  });

  it('prebuild turns on minify and shrinkResources for release', async () => {
    const {props} = await prebuild();
    expect(props).toMatch(/^android\.enableMinifyInReleaseBuilds=true$/m);
    expect(props).toMatch(
      /^android\.enableShrinkResourcesInReleaseBuilds=true$/m,
    );
  });
});
