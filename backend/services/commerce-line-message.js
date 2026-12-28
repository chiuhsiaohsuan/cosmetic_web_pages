'use strict';
// The LINE message for a commerce notification. The in-app notice stays one short sentence; on LINE the member sees
// only this message, so it carries the order number, goods, amount, deadline or parcel details, read from the database
// when the message is sent. Anything missing falls back to the short sentence: a message is never held up by this.
const P = require('./commerce-policy');

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];
function taipei(iso, withYear = false) {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 8 * 3600000);
  if (!Number.isFinite(d.getTime())) return '';
  const two = (n) => String(n).padStart(2, '0');
  return (withYear ? d.getUTCFullYear() + '/' : '') + `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}（${WEEKDAY[d.getUTCDay()]}）${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}
const money = (n) => 'NT$ ' + Math.round(Number(n) || 0).toLocaleString('en-US');

async function orderFacts(c, orderId) {
  const [[o]] = await c.query('SELECT id,total_amount,payment_method FROM orders WHERE id=?', [orderId]);
  if (!o) return null;
  o.ref = await require('./order-numbers').refOf(c, orderId); // 訂單編號 (#id before 071)
  const [items] = await c.query('SELECT product_name_snapshot AS name,sku_label_snapshot AS label,quantity FROM order_items WHERE order_id=? ORDER BY id', [orderId]);
  const [[terms]] = await c.query("SELECT kind,DATE_FORMAT(payment_due_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS payment_due_at FROM commerce_order_terms WHERE order_id=?", [orderId]);
  const [[ship]] = await c.query('SELECT carrier_name,tracking_number FROM shipments WHERE order_id=? ORDER BY id DESC LIMIT 1', [orderId]);
  let logistics = null;
  try { [[logistics]] = await c.query('SELECT subtype,store_name,store_address FROM order_logistics WHERE order_id=?', [orderId]); } catch { /* before schema 061 */ }
  let group = null;
  try { [[group]] = await c.query('SELECT group_id FROM order_payment_groups WHERE order_id=?', [orderId]); } catch { /* before schema 052 */ }
  return { order: o, items, terms, ship, logistics, group: group || null };
}
function goodsLine(items) {
  const named = items.filter((i) => i.name);
  if (!named.length) return null;
  const one = (i) => i.name + (i.label && i.label !== i.name ? ' ' + i.label : '') + ' × ' + i.quantity;
  return '商品：' + one(named[0]) + (named.length > 1 ? ` 等 ${named.length} 項` : '');
}
function parcelLines(f) {
  const lines = [];
  if (f.ship?.carrier_name) lines.push('配送方式：' + f.ship.carrier_name);
  if (f.logistics?.store_name) lines.push('取件門市：' + f.logistics.store_name + (f.logistics.store_address ? '（' + f.logistics.store_address + '）' : ''));
  if (f.ship?.tracking_number) lines.push('託運單號：' + f.ship.tracking_number);
  return lines;
}

/**
 * {lines, path, linkLabel} for the LINE sender, or null to use the short sentence. `payload` is the notice's stored
 * payload (orderId, startsAt, text).
 */
async function lineMessage(c, event, payload) {
  const orderId = /^[1-9]\d{0,19}$/.test(String(payload?.orderId ?? '')) ? String(payload.orderId) : null;
  const orderPath = orderId ? '/orders?orderId=' + orderId : '/orders';
  const redemptionPath = orderId ? '/member/points/mall/orders/' + orderId : '/member/points/redemptions';
  switch (event.kind) {
    case 'order_created': {
      const f = orderId && await orderFacts(c, orderId); if (!f) return null;
      const lines = ['【訂單成立】', '感謝您的訂購！', '訂單編號：' + f.order.ref];
      const goods = goodsLine(f.items); if (goods) lines.push(goods);
      if (f.order.payment_method === 'cash_on_delivery') {
        lines.push('取件時付款：' + money(f.order.total_amount), '', '付款方式為超商取貨付款：包裹送達門市後會以簡訊通知您，請於取件時在門市付款。');
        return { lines, path: orderPath, linkLabel: '查看訂單' };
      }
      lines.push('應付金額：' + money(f.order.total_amount));
      if (f.terms?.payment_due_at) lines.push('付款期限：' + taipei(P.fromSql(f.terms.payment_due_at)) + ' 前');
      lines.push('', '請於期限內完成匯款，匯款後至訂單頁回報匯款資訊，我們核對入帳後會再通知您。');
      return { lines, path: orderPath, linkLabel: '查看訂單與匯款資訊' };
    }
    case 'payment_due_soon': {
      const f = orderId && await orderFacts(c, orderId); if (!f) return null;
      const due = f.terms?.payment_due_at ? taipei(P.fromSql(f.terms.payment_due_at)) : '';
      const lines = ['【匯款期限提醒】', `訂單 ${f.order.ref} 尚未完成付款${due ? '，匯款期限為 ' + due : ''}。`];
      if (f.group) lines.push('此訂單與其他訂單合併匯款，請依訂單頁顯示的合計金額匯款。');
      else lines.push('應付金額：' + money(f.order.total_amount));
      lines.push('', '請於期限前完成匯款並至訂單頁回報匯款資訊，逾期訂單將自動取消。');
      return { lines, path: orderPath, linkLabel: '查看訂單與匯款資訊' };
    }
    case 'payment_confirmed': {
      const f = orderId && await orderFacts(c, orderId); if (!f) return null;
      if (f.order.payment_method === 'cash_on_delivery') return { lines: ['【已確認收款】', `訂單 ${f.order.ref} 已於門市取件並付款 ${money(f.order.total_amount)}，謝謝您！`], path: orderPath, linkLabel: '查看訂單' };
      const lines = ['【已確認收款】', `訂單 ${f.order.ref} 的款項 ${money(f.order.total_amount)} 已確認入帳，謝謝您！`];
      lines.push(f.terms?.kind === 'service' ? '療程預約進度可至會員中心查看。' : '我們將盡快為您安排出貨，出貨時會再通知您。');
      return { lines, path: orderPath, linkLabel: '查看訂單' };
    }
    case 'shipment_dispatched':
    case 'redemption_dispatched': {
      const f = orderId && await orderFacts(c, orderId); if (!f) return null;
      const redemption = event.kind === 'redemption_dispatched';
      const lines = [redemption ? '【兌換商品已出貨】' : '【訂單已出貨】', (redemption ? `兌換單 ${f.order.ref}` : `訂單 ${f.order.ref}`) + ' 已交寄。', ...parcelLines(f)];
      if (f.logistics?.store_name) lines.push('', '包裹送達門市後，物流業者會以簡訊通知您取件。');
      return { lines, path: redemption ? redemptionPath : orderPath, linkLabel: '查看配送進度' };
    }
    case 'pickup_store_closed':
    case 'redemption_store_closed': {
      const f = orderId && await orderFacts(c, orderId); if (!f) return null;
      const redemption = event.kind === 'redemption_store_closed';
      const store = f.logistics?.store_name ? `原取件門市「${f.logistics.store_name}」` : '原取件門市';
      return { lines: ['【請重新選擇取件門市】', `${redemption ? '兌換單' : '訂單'} ${f.order.ref} 的${store}已暫停營業或關轉，包裹無法送達。`,
        '請點下方連結重新選擇取件門市，我們會改送到新門市。'], path: redemption ? redemptionPath : orderPath, linkLabel: '重新選擇門市' };
    }
    case 'appointment_reminder': {
      const start = typeof payload?.startsAt === 'string' ? payload.startsAt : null;
      if (!start) return null;
      const lines = ['【療程提醒】', '您預約的療程即將開始。'];
      if (orderId) {
        const [items] = await c.query('SELECT product_name_snapshot AS name FROM order_items WHERE order_id=? ORDER BY id LIMIT 1', [orderId]);
        if (items[0]?.name) lines.push('療程：' + items[0].name);
      }
      lines.push('預約時間：' + taipei(start, true), '', '如需更改時間，請透過官方 LINE 與我們聯繫。');
      return { lines, path: '/member/booking', linkLabel: '查看預約' };
    }
    // 問卷 (088): the member's own link, answered without signing in.
    case 'survey_invite': {
      const token = /^[a-f0-9]{32}$/.test(String(payload?.token || '')) ? payload.token : null;
      if (!token || typeof payload.text !== 'string') return null;
      return { lines: ['【問卷邀請】', payload.text], path: '/survey/i/' + token, linkLabel: '填寫問卷' };
    }
    default: return null;
  }
}

/** Never throws: a missing row or a query error gives the short sentence instead. */
async function safeLineMessage(c, event, payload) {
  try { return await lineMessage(c, event, payload); } catch { return null; }
}

module.exports = { lineMessage: safeLineMessage, taipei };
