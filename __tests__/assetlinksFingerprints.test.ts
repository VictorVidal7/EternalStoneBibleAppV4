/**
 * R9-550 — `web/.well-known/assetlinks.json` (the Digital Asset Links file
 * GitHub Pages serves for the shared-link host) must name the certificates a
 * Play install is actually signed with, and NOT the Expo template's public
 * debug certificate (password "android": anyone has it).
 *
 * The values were measured in S136 (`_scratch/S136-B6-assetlinks.out.txt`:
 * the upload certificate of the vc74 AAB; `S136-B6-sha-list.out.txt`: the
 * Play App Signing SHA-256 registered in Firebase). This pins the repo file;
 * the copy live on Pages is deployed separately.
 */
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
const read = (rel: string) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

// The Expo template's `debug.keystore` (CN=Android Debug).
const DEBUG_SHA256 =
  'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C';
// Upload key (CN=Eternal Bible), from the vc74 AAB.
const UPLOAD_SHA256 =
  'A9:89:EC:46:BA:8A:53:25:45:FC:57:8E:1D:C4:83:CE:62:F1:14:D4:85:CF:D1:0E:55:F0:65:84:E7:39:EE:8D';
// Play App Signing key, as registered in Firebase.
const PLAY_SHA256 =
  '3A:C2:24:03:FC:F8:55:31:1E:E8:CA:AD:F0:B0:27:B3:B7:09:6F:37:82:9C:F7:3E:5D:E0:2C:02:AA:89:29:89';

describe('R9-550 — assetlinks.json declara los certificados de producción', () => {
  const links = read('web/.well-known/assetlinks.json') as Array<{
    relation: string[];
    target: {
      namespace: string;
      package_name: string;
      sha256_cert_fingerprints: string[];
    };
  }>;
  const androidPackage = read('app.json').expo.android.package as string;
  const entries = links.filter(
    l =>
      l.target.namespace === 'android_app' &&
      l.relation.includes('delegate_permission/common.handle_all_urls'),
  );

  it('una sola entrada, la del paquete de app.json', () => {
    expect(entries.map(e => e.target.package_name)).toEqual([androidPackage]);
  });

  it('lleva la huella de Play App Signing y la de subida, y no la de debug pública', () => {
    const prints = entries.flatMap(e => e.target.sha256_cert_fingerprints);
    expect({
      play: prints.includes(PLAY_SHA256),
      subida: prints.includes(UPLOAD_SHA256),
      debug: prints.includes(DEBUG_SHA256),
    }).toEqual({play: true, subida: true, debug: false});
  });

  it('cada huella tiene el formato de Google: 32 pares hex en mayúsculas separados por «:»', () => {
    for (const print of entries.flatMap(
      e => e.target.sha256_cert_fingerprints,
    )) {
      expect(print).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    }
  });
});
