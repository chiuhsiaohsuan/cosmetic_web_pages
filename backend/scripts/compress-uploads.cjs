#!/usr/bin/env node
'use strict';
// 一次壓縮「自動壓縮上線前」已上傳的圖片（原地、檔名不變，資料庫不用改）。
//
//   node scripts/compress-uploads.cjs --root /path/to/uploads            試算：只列出結果，不改檔案
//   node scripts/compress-uploads.cjs --root /path/to/uploads --apply    先備份原檔，再寫入
//   node scripts/compress-uploads.cjs --restore <備份資料夾>                            把備份的原檔全部放回去
//
// 範圍：<root>/{products,articles,product-detail-images,home-banners} 與 <root>.sku-private/products。
// 規則與上傳時相同：寬度超過 1600px（首頁輪播 1920px）縮到該寬度，高度依比例（長的商品詳情圖不會被縮窄），
// 格式不變（JPG／PNG／WebP）。新檔沒有比原檔小 10% 以上就保留原檔。小卡片（storefront）上傳時已裁切縮小，不處理。
// 寫入：先把原檔複製到備份資料夾（保留相對路徑），新檔寫到同目錄的暫存檔再改名取代，權限沿用原檔。
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const DIRS = ['products', 'articles', 'product-detail-images', 'home-banners'];
const MAX_WIDTH = { 'home-banners': 1920 };
const DEFAULT_WIDTH = 1600;
const KEEP_RATIO = 0.9; // the new file must be at most 90% of the old one
const OUTPUT = {
  jpeg: (p) => p.jpeg({ quality: 82, mozjpeg: true }),
  png: (p) => p.png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 }),
  webp: (p) => p.webp({ quality: 82, effort: 5 }),
};

function args(argv) {
  const out = { apply: false, root: process.env.UPLOAD_ROOT || '', restore: '', backup: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (a === '--root') out.root = argv[++i] || '';
    else if (a === '--restore') out.restore = argv[++i] || '';
    else if (a === '--backup') out.backup = argv[++i] || '';
    else throw Error('不認得的參數：' + a);
  }
  return out;
}
const kb = (n) => (n / 1024).toFixed(0) + ' KB';
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

/** Every picture to look at: [absolute path, path under the backup folder, max width]. */
function pictures(root) {
  const list = [];
  const walk = (base, dir, label) => {
    const full = path.join(base, dir);
    if (!fs.existsSync(full)) return;
    for (const name of fs.readdirSync(full)) {
      if (!/\.(jpe?g|png|webp)$/i.test(name) || name.startsWith('.')) continue;
      const file = path.join(full, name);
      if (!fs.statSync(file).isFile()) continue;
      list.push([file, path.join(label, dir, name), MAX_WIDTH[dir] || DEFAULT_WIDTH]);
    }
  };
  for (const dir of DIRS) walk(root, dir, 'uploads');
  walk(root + '.sku-private', 'products', 'sku-private');
  return list;
}

async function shrink(file, maxWidth) {
  const input = fs.readFileSync(file);
  const meta = await sharp(input, { limitInputPixels: 16_000_000 }).metadata();
  if (!OUTPUT[meta.format] || (meta.pages || 1) > 1) return { skip: '不支援的格式或動態圖片' };
  let p = sharp(input, { limitInputPixels: 16_000_000 }).rotate();
  if (meta.width > maxWidth) p = p.resize({ width: maxWidth, withoutEnlargement: true });
  const output = await OUTPUT[meta.format](p).toBuffer();
  const after = await sharp(output).metadata();
  return { before: input.length, after: output.length, output, from: `${meta.width}×${meta.height}`, to: `${after.width}×${after.height}` };
}

function restore(backup) {
  const manifest = path.join(backup, 'manifest.json');
  if (!fs.existsSync(manifest)) throw Error('備份資料夾裡沒有 manifest.json：' + backup);
  const items = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  for (const { file, saved } of items) {
    fs.copyFileSync(path.join(backup, saved), file);
    console.log('已還原', file);
  }
  console.log(`共還原 ${items.length} 個檔案。`);
}

async function main() {
  const o = args(process.argv.slice(2));
  if (o.restore) return restore(path.resolve(o.restore));
  if (!o.root) throw Error('請用 --root 指定上傳目錄（環境檔的 UPLOAD_ROOT），例如 --root /path/to/uploads');
  const root = path.resolve(o.root);
  if (!fs.existsSync(root)) throw Error('找不到上傳目錄：' + root);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.resolve(o.backup || path.join(path.dirname(root), `cosmetic-uploads-backup-${stamp}`));
  const list = pictures(root);
  console.log(`${o.apply ? '寫入' : '試算（不改檔案）'}：${root}，共 ${list.length} 張圖片${o.apply ? `；原檔備份到 ${backup}` : ''}`);
  let total = 0, saved = 0, changed = 0;
  const manifest = [];
  for (const [file, rel, maxWidth] of list) {
    let r;
    try {
      r = await shrink(file, maxWidth);
    } catch (e) {
      console.log('略過（無法讀取）', rel, e.message);
      continue;
    }
    if (r.skip) { console.log('略過', rel, r.skip); continue; }
    total += r.before;
    if (r.after > r.before * KEEP_RATIO) continue; // already small enough
    changed++;
    saved += r.before - r.after;
    console.log(`${rel}  ${r.from} ${kb(r.before)} → ${r.to} ${kb(r.after)}`);
    if (!o.apply) continue;
    const copy = path.join(backup, rel);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    manifest.push({ file, saved: rel });
    fs.writeFileSync(path.join(backup, 'manifest.json'), JSON.stringify(manifest, null, 1));
    const { mode } = fs.statSync(file);
    const tmp = path.join(path.dirname(file), `.compress-${process.pid}-${path.basename(file)}`);
    fs.writeFileSync(tmp, r.output, { mode });
    fs.renameSync(tmp, file);
  }
  console.log(`\n${changed} 張可壓縮，共省下 ${mb(saved)}（全部圖片原本 ${mb(total)}）。`);
  if (!o.apply && changed) console.log('確認後加上 --apply 執行；寫入前會先備份原檔。');
  if (o.apply && changed) console.log(`完成。原檔在 ${backup}；要還原：node scripts/compress-uploads.cjs --restore ${backup}`);
}

main().catch((e) => {
  console.error('錯誤：' + e.message);
  process.exit(1);
});
