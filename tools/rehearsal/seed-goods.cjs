#!/usr/bin/env node
'use strict';
/**
 * 演練站專用：把幾個草稿商品上架（含庫存與配送核准），方便實際下單驗收優惠組合、分區搭配與退款。
 * 只動演練站資料庫容器（cosmetic-rh-db），不會連到正式環境。
 *
 *   node tools/rehearsal/seed-goods.cjs            上架預設的 14,20,21,22（保濕露、輕透無痕光采霜、純原水肌精、時間賽道-3D）
 *   node tools/rehearsal/seed-goods.cjs 14,21      上架指定的商品主檔 ID
 *   node tools/rehearsal/seed-goods.cjs --undo     還原成上架前的狀態（狀態、庫存、配送設定）
 *
 * 上架前的狀態存在系統暫存資料夾（cosmetic-rh-seed-goods.json），--undo 依此還原；重建演練站後不需要還原。
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB = 'cosmetic-rh-db';
const STATE = path.join(os.tmpdir(), 'cosmetic-rh-seed-goods.json');
const DEFAULT_IDS = ['14', '20', '21', '22'];
const STOCK = 30;
const PROFILE = '{"kind": "shipping", "temperature": "ambient", "policyVersion": "rehearsal-v1"}';

function sql(query) {
  const r = spawnSync('docker', ['exec', '-i', DB, 'mysql', '--default-character-set=utf8mb4', '-N', '-B', 'cosmetic_v2'], { input: query, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error((r.stderr || r.stdout).trim());
  return r.stdout.trim().split('\n').filter(Boolean).map((line) => line.split('\t'));
}
const q = (v) => (v === null || v === 'NULL' ? 'NULL' : `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);

function ensureRehearsal() {
  const r = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', DB], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || r.stdout.trim() !== 'true') throw Error(`找不到執行中的演練站資料庫容器 ${DB}，請先建立演練站。`);
}

function seed(ids) {
  if (!ids.every((id) => /^[1-9]\d{0,9}$/.test(id))) throw Error('商品主檔 ID 格式不正確');
  if (fs.existsSync(STATE)) throw Error(`已有上架紀錄（${STATE}），請先執行 --undo 再重新上架。`);
  const list = ids.join(',');
  const families = sql(`SELECT id,status,IFNULL(fulfillment_profile,'NULL') FROM product_families WHERE id IN (${list}) AND product_kind='fixed_physical'`);
  if (families.length !== ids.length) throw Error('有商品主檔不存在或不是一般商品');
  const skus = sql(`SELECT id,status,stock FROM products WHERE family_id IN (${list}) AND catalog_visibility='public' AND fulfillment_type='physical'`);
  fs.writeFileSync(STATE, JSON.stringify({ families, skus }, null, 2));
  sql(`START TRANSACTION;
UPDATE product_families SET status='active',fulfillment_profile=${q(PROFILE)} WHERE id IN (${list});
UPDATE products SET status='active',stock=GREATEST(stock,${STOCK}) WHERE family_id IN (${list}) AND catalog_visibility='public' AND fulfillment_type='physical';
COMMIT;`);
  for (const [id, name, cat, price, stock] of sql(`SELECT f.id,f.name,f.category_id,MIN(p.price),MIN(p.stock) FROM product_families f JOIN products p ON p.family_id=f.id
WHERE f.id IN (${list}) AND p.status='active' GROUP BY f.id,f.name,f.category_id ORDER BY f.id`))
    console.log(`上架 #${id} ${name}（分類 ${cat}，NT$ ${price} 起，庫存 ${stock}）`);
  console.log(`還原：node tools/rehearsal/seed-goods.cjs --undo`);
}

function undo() {
  if (!fs.existsSync(STATE)) { console.log('沒有上架紀錄，不需要還原。'); return; }
  const { families, skus } = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  sql(['START TRANSACTION;',
    ...families.map(([id, status, profile]) => `UPDATE product_families SET status=${q(status)},fulfillment_profile=${profile === 'NULL' ? 'NULL' : q(profile)} WHERE id=${Number(id)};`),
    ...skus.map(([id, status, stock]) => `UPDATE products SET status=${q(status)},stock=${Number(stock)} WHERE id=${Number(id)};`),
    'COMMIT;'].join('\n'));
  fs.unlinkSync(STATE);
  console.log(`已還原 ${families.length} 個商品主檔、${skus.length} 個規格（已售出的庫存以上架前的數量為準）。`);
}

try {
  ensureRehearsal();
  const arg = process.argv[2];
  if (arg === '--undo') undo();
  else seed(arg ? arg.split(',').map((x) => x.trim()) : DEFAULT_IDS);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
