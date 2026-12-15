/**
 * @jest-environment node
 *
 * S226 — Android draws a notification's small icon from its ALPHA channel
 * only: an opaque PNG (the full-colour app icon) shows as a filled white
 * square. Seen on the AVD when the «Versículo del día» notification arrived.
 * expo-notifications' icon in app.json must be a PNG with alpha, white on
 * transparent, and not the app icon.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const ROOT = path.join(__dirname, '..');

function notificationIconPath(): string {
  const appJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'),
  );
  const entry = appJson.expo.plugins.find(
    (p: string | [string, unknown]) =>
      Array.isArray(p) && p[0] === 'expo-notifications',
  );
  expect(entry).toBeDefined();
  return path.join(ROOT, entry[1].icon);
}

/** Decodes an 8-bit, non-interlaced PNG into rows of pixels (bytes per pixel `bpp`). */
function decodePng(buf: Buffer) {
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let bitDepth = 0;
  const idat: Buffer[] = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('latin1');
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const channels = {0: 1, 2: 3, 4: 2, 6: 4}[colorType] ?? 0;
  const bpp = channels * (bitDepth / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(
      raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
    );
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let add = 0;
      if (f === 1) add = a;
      else if (f === 2) add = b;
      else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i] + add) & 0xff;
    }
    rows.push(line);
    prev = line;
  }
  return {width, height, colorType, bitDepth, bpp, rows};
}

describe('S226 — the notification small icon is a silhouette', () => {
  it('is not the app icon', () => {
    expect(path.basename(notificationIconPath())).not.toBe('icon.png');
  });

  it('has an alpha channel, some of it transparent, and is white where it is drawn', () => {
    const png = decodePng(fs.readFileSync(notificationIconPath()));
    // 4 = grey + alpha, 6 = RGBA; 2 (RGB) has no alpha. assets/icon.png is
    // RGBA too, but opaque in every pixel (alpha 255): what tells it apart
    // is the transparent share and the white where it is drawn, below.
    expect([4, 6]).toContain(png.colorType);
    expect(png.bitDepth).toBe(8);
    let transparent = 0;
    let opaque = 0;
    for (const row of png.rows) {
      for (let x = 0; x < png.width; x++) {
        const px = row.subarray(x * png.bpp, (x + 1) * png.bpp);
        const alpha = px[png.bpp - 1];
        if (alpha === 0) transparent++;
        if (alpha > 200) {
          opaque++;
          // white (or grey 255): every colour channel at full.
          for (let ch = 0; ch < png.bpp - 1; ch++) expect(px[ch]).toBe(255);
        }
      }
    }
    const total = png.width * png.height;
    expect(transparent / total).toBeGreaterThan(0.4);
    expect(opaque / total).toBeGreaterThan(0.05);
  });
});
