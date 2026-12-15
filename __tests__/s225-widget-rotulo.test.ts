/**
 * @jest-environment node
 *
 * S225 — the home-screen widget's two resource strings follow the PHONE's
 * language, like the verse does (R9-451, VerseWidgetProvider.kt): English by
 * default (values/strings.xml), Spanish in values-es/strings.xml. Before,
 * both were fixed in Spanish, so a phone in English showed «VERSO DEL DÍA»
 * over a WEB verse.
 *
 * plugins/with-verse-widget.js runs through Expo's real mod compiler over
 * the real Android template (node_modules/expo/template.tgz, the one
 * `expo prebuild` uses by default).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const {compileModsAsync, XML} = require('@expo/config-plugins');
const withVerseWidget = require('../plugins/with-verse-widget');

const LABEL_EN = 'VERSE OF THE DAY';
const DESCRIPTION_EN =
  'Curated Bible verse, a different rotation each day. Tap the widget to open that passage in the app.';
const LABEL_ES = 'VERSO DEL DÍA';
const DESCRIPTION_ES =
  'Versículo bíblico curado, una rotación distinta cada día. Toca el widget para abrir ese pasaje en la app.';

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
    if (type === '0')
      out.set(name, Buffer.from(tar.subarray(off + 512, off + 512 + size)));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

const TEMPLATE = readTgz(
  path.join(__dirname, '..', 'node_modules', 'expo', 'template.tgz'),
);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, {recursive: true, force: true});
});

/** Extracts the template's android/ tree into a fresh temp project. */
function makeProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's225-widget-'));
  roots.push(root);
  for (const [name, body] of TEMPLATE) {
    if (!name.startsWith('package/android/')) continue;
    const dest = path.join(root, name.slice('package/'.length));
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, body);
  }
  return root;
}

const res = (root: string, dir: string) =>
  path.join(root, 'android', 'app', 'src', 'main', 'res', dir, 'strings.xml');

async function prebuildWithPlugin(projectRoot: string) {
  const config = withVerseWidget({
    name: 'S225',
    slug: 's225',
    android: {package: 'com.eternalstonebible.app'},
  });
  await compileModsAsync(config, {
    projectRoot,
    platforms: ['android'],
    assertMissingModProviders: false,
  });
}

/** name → value of every <string> in a strings.xml, as Android reads it. */
async function stringsOf(file: string): Promise<Record<string, string>> {
  const xml = await XML.readXMLAsync({path: file});
  const out: Record<string, string> = {};
  for (const s of xml.resources.string ?? []) out[s.$.name] = s._;
  return out;
}

describe('S225 — the widget label and description follow the phone language', () => {
  it('values/ (default) gets English; the template app_name stays', async () => {
    const root = makeProject();
    await prebuildWithPlugin(root);
    const en = await stringsOf(res(root, 'values'));
    expect(en.verse_widget_label).toBe(LABEL_EN);
    expect(en.verse_widget_description).toBe(DESCRIPTION_EN);
    expect(en.app_name).toBe('Hello App Display Name');
  });

  it('values-es/ gets the Spanish label and description', async () => {
    const root = makeProject();
    expect(fs.existsSync(res(root, 'values-es'))).toBe(false);
    await prebuildWithPlugin(root);
    const es = await stringsOf(res(root, 'values-es'));
    expect(es).toEqual({
      verse_widget_label: LABEL_ES,
      verse_widget_description: DESCRIPTION_ES,
    });
  });

  it('the widget XML still points at those two resources', () => {
    const files = path.join(__dirname, '..', 'plugins', 'widget-files');
    expect(
      fs.readFileSync(path.join(files, 'verse_widget.xml'), 'utf8'),
    ).toContain('android:text="@string/verse_widget_label"');
    expect(
      fs.readFileSync(path.join(files, 'verse_widget_info.xml'), 'utf8'),
    ).toContain('android:description="@string/verse_widget_description"');
  });

  it('a second prebuild changes nothing, and other values-es strings survive', async () => {
    const root = makeProject();
    fs.mkdirSync(path.dirname(res(root, 'values-es')), {recursive: true});
    fs.writeFileSync(
      res(root, 'values-es'),
      '<resources>\n  <string name="app_name">Biblia</string>\n</resources>\n',
    );
    await prebuildWithPlugin(root);
    const once = {
      values: fs.readFileSync(res(root, 'values'), 'utf8'),
      es: fs.readFileSync(res(root, 'values-es'), 'utf8'),
    };
    await prebuildWithPlugin(root);
    expect(fs.readFileSync(res(root, 'values'), 'utf8')).toBe(once.values);
    expect(fs.readFileSync(res(root, 'values-es'), 'utf8')).toBe(once.es);
    expect(await stringsOf(res(root, 'values-es'))).toEqual({
      app_name: 'Biblia',
      verse_widget_label: LABEL_ES,
      verse_widget_description: DESCRIPTION_ES,
    });
  });
});
