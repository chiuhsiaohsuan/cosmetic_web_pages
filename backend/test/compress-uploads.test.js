'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');

const script = path.join(__dirname, '../scripts/compress-uploads.cjs');
const run = (...a) => execFileSync(process.execPath, [script, ...a], { encoding: 'utf8' });
// A noisy photo-like picture, so the encoder cannot shrink it to nothing.
const photo = (w, h, format) => {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) { const p = (i / 3) | 0, x = p % w, y = (p / w) | 0; raw[i] = ((x >> 2) + (y >> 3) * (i % 3 + 1) + ((i * 7919) % 13)) % 256; }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).toFormat(format, format === 'jpeg' ? { quality: 100 } : {}).toBuffer();
};

test('試算 changes nothing; --apply backs up, shrinks in place with the same name and format; --restore puts them back', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'compress-uploads-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'cosmetic-uploads');
  for (const d of ['products', 'product-detail-images', 'home-banners']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(root + '.sku-private', 'products'), { recursive: true });
  const files = {
    wide: path.join(root, 'products', 'wide.jpg'),
    long: path.join(root, 'product-detail-images', 'long.png'),
    banner: path.join(root, 'home-banners', 'banner.png'),
    sku: path.join(root + '.sku-private', 'products', 'sku.jpg'),
    small: path.join(root, 'products', 'small.jpg'),
  };
  fs.writeFileSync(files.wide, await photo(3200, 2400, 'jpeg'));
  fs.writeFileSync(files.long, await photo(800, 4000, 'png'));
  fs.writeFileSync(files.banner, await photo(2400, 1600, 'png'));
  fs.writeFileSync(files.sku, await photo(2000, 2000, 'jpeg'));
  const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#abc' } }).jpeg({ quality: 82, mozjpeg: true }).toBuffer(); // already compressed
  fs.writeFileSync(files.small, small);
  const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f)]));

  const dry = run('--root', root);
  assert.match(dry, /試算/);
  for (const [k, f] of Object.entries(files)) assert.ok(fs.readFileSync(f).equals(before[k]), `試算 left ${k} alone`);

  const backup = path.join(base, 'backup');
  const out = run('--root', root, '--apply', '--backup', backup);
  assert.match(out, /完成/);
  const meta = async (f) => { const m = await sharp(fs.readFileSync(f)).metadata(); return [m.width, m.height, m.format]; };
  assert.deepEqual(await meta(files.wide), [1600, 1200, 'jpeg']);
  assert.deepEqual(await meta(files.long), [800, 4000, 'png'], 'long 詳情 picture keeps its size');
  assert.deepEqual(await meta(files.banner), [1920, 1280, 'png'], '首頁輪播 up to 1920');
  assert.deepEqual(await meta(files.sku), [1600, 1600, 'jpeg']);
  assert.ok(fs.readFileSync(files.wide).length < before.wide.length);
  assert.ok(fs.readFileSync(files.small).equals(before.small), 'a picture that would not shrink by 10% is kept');
  assert.ok(fs.readFileSync(path.join(backup, 'uploads', 'products', 'wide.jpg')).equals(before.wide), 'original backed up');
  assert.ok(fs.readFileSync(path.join(backup, 'sku-private', 'products', 'sku.jpg')).equals(before.sku));
  assert.deepEqual(fs.readdirSync(path.join(root, 'products')).filter((n) => n.startsWith('.')), [], 'no temp files left');

  run('--restore', backup);
  for (const [k, f] of Object.entries(files)) assert.ok(fs.readFileSync(f).equals(before[k]), `restored ${k}`);
});
