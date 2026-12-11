#!/usr/bin/env node
'use strict';
/**
 * 演練站專用：分區搭配的結帳與退款驗證，可重複執行（部署前跑一次，確認金額計算沒有被改壞）。
 * 只連到演練站（預設 http://localhost:4300 與資料庫容器 cosmetic-rh-db），不會連到正式環境。
 *
 * 流程：上架測試商品（seed-goods）→ 暫停會影響價格的進行中活動 → 建立測試用分區搭配（A 區 1 件 + B 區 1 件）
 * → 會員加入購物車（A 區 2 件、B 區 2 件，應湊成 2 組）→ 報價 → 下單 → 回報付款 → 後台確認收款
 * → 退一件 B 區商品 → 後台核准 → 核對每一步的金額。結束時（無論成功失敗）都會刪除測試活動、恢復暫停的活動、
 * 還原上架的商品；訂單與退款保留在演練站作為紀錄。
 *
 *   RH_ADMIN_EMAIL=… RH_ADMIN_PASSWORD=… RH_MEMBER_EMAIL=… RH_MEMBER_PASSWORD=… node tools/rehearsal/check-zoned-checkout.cjs
 *
 * 帳號與密碼只從環境變數讀取（不寫進 repo）。全部核對通過時結束代碼為 0，否則為 1。
 */
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SITE = (process.env.RH_SITE || 'http://localhost:4300').replace(/\/$/, '');
const DB = 'cosmetic-rh-db';
const SEED_STATE = path.join(os.tmpdir(), 'cosmetic-rh-seed-goods.json');
// seed-goods 預設上架的商品：A 區 = 保濕露（14），B 區 = 純原水肌精（21）與輕透無痕光采霜（20）。
const ZONE_A = ['14'], ZONE_B = ['21', '20'];
const RECIPIENT = { name: '演練收件人', phone: '0912345678', city: '高雄市', district: '前鎮區', postalCode: '806', address: '演練路1號' };

let failures = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? '✓' : '✗'} ${label}${detail ? '：' + detail : ''}`); if (!ok) failures += 1; };
const cents = (money) => Math.round(Number(money) * 100);
const nt = (c) => 'NT$ ' + (c / 100).toLocaleString('en-US');
const key = () => 'rh-check-' + crypto.randomUUID();
function env(name) { const v = process.env[name]; if (!v) throw Error(`請設定環境變數 ${name}`); return v; }

function sql(query) {
  const r = spawnSync('docker', ['exec', '-i', DB, 'mysql', '--default-character-set=utf8mb4', '-N', '-B', 'cosmetic_v2'], { input: query, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error((r.stderr || r.stdout).trim());
  return r.stdout.trim().split('\n').filter(Boolean).map((line) => line.split('\t'));
}
function seedGoods(args) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'seed-goods.cjs'), ...args], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw Error((r.stderr || r.stdout).trim());
  console.log('  ' + r.stdout.trim().split('\n').pop());
}

/** One signed-in browser: cookies and the CSRF header, as the storefront sends them. */
class Session {
  constructor(label) { this.label = label; this.cookies = new Map(); }
  async call(method, url, body, idempotent = false) {
    if (method !== 'GET' && !this.csrf) this.csrf = (await this.call('GET', '/api/csrf-token')).token;
    const headers = { Accept: 'application/json', Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = this.csrf;
      headers['Content-Type'] = 'application/json';
      if (idempotent) headers['Idempotency-Key'] = key();
    }
    const res = await fetch(SITE + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1)); }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    if (!res.ok) throw Object.assign(Error(`${this.label} ${method} ${url} → ${res.status} ${typeof json === 'object' ? json.message || JSON.stringify(json) : String(json).slice(0, 200)}`), { status: res.status, body: json });
    return json;
  }
  async login(email, password) { await this.call('POST', '/api/login', { email, password }); }
}

async function main() {
  const r = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', DB], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || r.stdout.trim() !== 'true') throw Error(`找不到執行中的演練站資料庫容器 ${DB}，請先建立演練站。`);
  const admin = new Session('後台'), member = new Session('會員');
  const memberEmail = env('RH_MEMBER_EMAIL');
  await admin.login(env('RH_ADMIN_EMAIL'), env('RH_ADMIN_PASSWORD'));
  await member.login(memberEmail, env('RH_MEMBER_PASSWORD'));

  const seededHere = !fs.existsSync(SEED_STATE);
  const paused = [];
  let testPromo = null;
  try {
    console.log('1. 準備');
    if (seededHere) seedGoods([[...ZONE_A, ...ZONE_B].join(',')]);
    else console.log('  已有 seed-goods 上架紀錄，沿用（結束時不還原）。');
    const skus = sql(`SELECT CAST(p.family_id AS CHAR),CAST(MIN(p.id) AS CHAR) FROM products p WHERE p.family_id IN (${[...ZONE_A, ...ZONE_B].join(',')}) AND p.status='active' GROUP BY p.family_id`);
    const skuOf = new Map(skus.map(([f, s]) => [f, s]));
    for (const f of [...ZONE_A, ...ZONE_B]) if (!skuOf.has(f)) throw Error(`商品主檔 ${f} 沒有上架中的規格`);

    // 打折 / 特價 / 其他組合 / 滿額 change what the test expects: paused while it runs, restored afterwards.
    for (const p of (await admin.call('GET', '/api/admin/promotions')).items)
      if (p.enabled && ['active', 'scheduled'].includes(p.status) && ['percent_off', 'sale_price', 'mix_match', 'bundle', 'threshold'].includes(p.kind)) {
        await admin.call('PATCH', `/api/admin/promotions/${p.id}/enabled`, { enabled: false, expectedVersion: p.version });
        paused.push(p.id);
      }
    console.log(`  暫停 ${paused.length} 個進行中的活動${paused.length ? '（' + paused.join('、') + '）' : ''}`);

    // ---------- cart and the prices the buyer sees ----------
    let cart = await member.call('GET', '/api/v2/cart');
    for (const line of cart.items) cart = await member.call('PUT', '/api/v2/cart/items/' + line.skuId, { quantity: 0, expectedRevision: cart.revision }, true);
    for (const [family, quantity] of [[ZONE_A[0], 2], [ZONE_B[0], 1], [ZONE_B[1], 1]])
      cart = await member.call('PUT', '/api/v2/cart/items/' + skuOf.get(family), { quantity, expectedRevision: cart.revision }, true);
    const unit = new Map(cart.items.map((l) => [l.skuId, cents(l.unitPrice)]));
    const a = [unit.get(skuOf.get(ZONE_A[0]))], b = ZONE_B.map((f) => unit.get(skuOf.get(f)));
    // A set price below every A + B pair, so each set saves something.
    const setPrice = Math.floor(((Math.min(...a) + Math.min(...b)) * 0.7) / 100);
    const goods = cart.items.reduce((n, l) => n + cents(l.unitPrice) * l.quantity, 0);
    const expectedDiscount = goods - 2 * setPrice * 100;
    console.log(`  購物車：A 區 2 件、B 區 2 件，商品 ${nt(goods)}；測試組合價每組 ${nt(setPrice * 100)}，預期 2 組、折 ${nt(expectedDiscount)}`);

    const now = Date.now();
    testPromo = (await admin.call('POST', '/api/admin/promotions', {
      name: '演練驗證 分區搭配（自動刪除）', kind: 'mix_match', scope: 'targets', audience: 'all', targets: [], minQuantity: 2,
      percentOffBps: null, discountAmount: null, setPrice, startsAt: new Date(now - 60_000).toISOString(), endsAt: new Date(now + 86_400_000).toISOString(), enabled: true,
      zones: [{ quantity: 1, targets: ZONE_A.map((id) => ({ type: 'family', id })) }, { quantity: 1, targets: ZONE_B.map((id) => ({ type: 'family', id })) }],
    })).item;
    console.log(`  建立測試活動 #${testPromo.id}`);

    // ---------- quote ----------
    console.log('2. 報價');
    const caps = await member.call('GET', '/api/v2/cart/capabilities');
    const methods = caps.deliveryMode === 'methods';
    const quote = await member.call('POST', '/api/v2/checkout/quote', { recipient: RECIPIENT, ...(methods ? { deliveryCode: 'post' } : {}) });
    const applied = (quote.combos || []).find((x) => String(x.promotionId) === String(testPromo.id));
    check(!!applied, '報價套用測試活動', (quote.combos || []).map((x) => x.name).join('、') || '沒有套用任何組合');
    check(applied?.sets === 2, '湊成 2 組', String(applied?.sets));
    check(applied && cents(applied.discount) === expectedDiscount, '組合折扣', `${applied ? nt(cents(applied.discount)) : '—'}，預期 ${nt(expectedDiscount)}`);
    const comboLines = (quote.comboLines || []).map(cents);
    check(comboLines.reduce((n, x) => n + x, 0) === expectedDiscount, '各品項分攤加總等於組合折扣', comboLines.map(nt).join(' + '));
    check(cents(quote.subtotal) === goods - expectedDiscount, '商品小計', `${nt(cents(quote.subtotal))}，預期 ${nt(goods - expectedDiscount)}`);
    check(cents(quote.total) === cents(quote.subtotal) + cents(quote.shippingFee), '合計 = 小計 + 運費', `${nt(cents(quote.total))}`);
    check(!quote.blockers?.length && !!quote.quoteToken, '可以下單', quote.blockers?.map((x) => x.code).join('、'));

    // ---------- order, payment ----------
    console.log('3. 下單與付款');
    const created = await member.call('POST', '/api/v2/orders', {
      items: quote.lines.map((l) => ({ skuId: l.skuId, quantity: l.quantity })), quoteToken: quote.quoteToken, recipient: RECIPIENT,
      ...(methods ? { deliveryCode: 'post' } : {}), paymentMethod: 'bank_transfer', receiverEmail: memberEmail,
    }, true);
    const orderId = String(created.orderId ?? created.order?.id ?? created.id);
    let o = await member.call('GET', '/api/commerce/orders/' + orderId);
    check(cents(o.order.total_amount) === cents(quote.total), `訂單 #${orderId} 金額等於報價`, nt(cents(o.order.total_amount)));
    const paid = o.items.map((i) => cents(i.goods_paid_snapshot));
    check(paid.reduce((n, x) => n + x, 0) === cents(quote.subtotal), '各品項實付加總等於商品小計', paid.map(nt).join(' + '));
    check(o.items.every((i) => cents(i.goods_paid_snapshot) <= cents(i.price) * i.quantity), '每個品項實付不超過原價');
    await member.call('POST', `/api/commerce/orders/${orderId}/payment`, { amount: o.order.total_amount, payerName: RECIPIENT.name, accountLast5: '12345' }, true);
    await admin.call('POST', `/api/commerce/admin/orders/${orderId}/confirm-payment`, { bankReceivedAt: new Date().toISOString() }, true);
    console.log('  已回報付款並確認收款');

    // ---------- partial refund ----------
    console.log('4. 部分退款');
    const line = o.items.find((i) => String(i.sku_id ?? i.skuId) === skuOf.get(ZONE_B[0])) || o.items.find((i) => i.quantity === 1);
    await member.call('POST', `/api/commerce/orders/${orderId}/refunds`, { items: [{ orderItemId: line.id, quantity: 1 }], shippingAmount: 0, reason: '演練：分區搭配部分退款' }, true);
    o = await member.call('GET', '/api/commerce/orders/' + orderId);
    const refund = o.refunds[o.refunds.length - 1];
    check(cents(refund.goods_amount) === cents(line.goods_paid_snapshot), '退款申請金額等於該品項實付', `${nt(cents(refund.goods_amount))}，實付 ${nt(cents(line.goods_paid_snapshot))}`);
    await admin.call('POST', `/api/commerce/admin/refunds/${refund.id}/decision`, { approved: true, refundReference: 'RH-CHECK-' + orderId }, true);
    o = await member.call('GET', '/api/commerce/orders/' + orderId);
    const done = o.refunds.find((x) => String(x.id) === String(refund.id));
    check(!!done && cents(done.goods_amount) === cents(line.goods_paid_snapshot), '核准後退款金額不變', done ? `${done.status} ${nt(cents(done.goods_amount))}` : '找不到退款');
    console.log(`  訂單 #${orderId} 與退款 #${refund.id} 保留在演練站。`);
  } finally {
    console.log('5. 還原');
    const list = (await admin.call('GET', '/api/admin/promotions').catch(() => ({ items: [] }))).items;
    if (testPromo) {
      const t = list.find((p) => p.id === testPromo.id);
      try {
        let version = t ? t.version : testPromo.version;
        if (!t || t.enabled) version = (await admin.call('PATCH', `/api/admin/promotions/${testPromo.id}/enabled`, { enabled: false, expectedVersion: version })).item.version;
        await admin.call('DELETE', `/api/admin/promotions/${testPromo.id}?version=${version}`);
        console.log(`  已刪除測試活動 #${testPromo.id}`);
      } catch (e) { failures += 1; console.log(`✗ 刪除測試活動 #${testPromo.id} 失敗，請到後台手動停用並刪除：${e.message}`); }
    }
    for (const id of paused) {
      const p = list.find((x) => x.id === id);
      try {
        if (p && !p.enabled) await admin.call('PATCH', `/api/admin/promotions/${id}/enabled`, { enabled: true, expectedVersion: p.version });
      } catch (e) { failures += 1; console.log(`✗ 恢復活動 #${id} 失敗，請到後台手動啟用：${e.message}`); }
    }
    if (paused.length) console.log(`  已恢復 ${paused.length} 個活動`);
    if (seededHere && fs.existsSync(SEED_STATE)) seedGoods(['--undo']);
  }
}

main().then(() => {
  console.log(failures ? `\n有 ${failures} 項核對未通過。` : '\n全部核對通過。');
  process.exitCode = failures ? 1 : 0;
}, (e) => { console.error('\n中止：' + e.message); process.exitCode = 1; });
