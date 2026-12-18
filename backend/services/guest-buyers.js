'use strict';
const { ref } = require('./order-numbers');
// 訪客結帳 (guest checkout). A guest buys general goods without a member account:
//   - each guest checkout creates a "guest buyer" user row (role 'guest') that can never sign in (random e-mail on the
//     reserved .invalid domain, unknown random password). It lets the existing cart / quote / order / payment-report
//     flows run unchanged, priced at the regular price, and keeps guest orders out of member lists and points.
//   - the browser gets an ordinary short session for that row; the order e-mail carries an access link so the guest
//     can come back (new session) to report the transfer or follow the order. The link token is stored hashed in
//     users.reset_token with a 'g1:' prefix, which never matches a password-reset token ('u1:' + hash).
const crypto = require('node:crypto');

const ROLE = 'guest';
const ACCESS_DAYS = 90;
const DOMAIN = 'guest.invalid';

const guestEmail = () => 'guest.' + crypto.randomBytes(12).toString('hex') + '@' + DOMAIN;
const newAccessToken = () => crypto.randomBytes(32).toString('base64url');
const validAccessToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);
const storedAccess = (t) => 'g1:' + crypto.createHash('sha256').update(t).digest('hex');
const isGuestEmail = (e) => typeof e === 'string' && e.toLowerCase().endsWith('@' + DOMAIN);

/** Display name for the guest row (the recipient name is entered again at checkout). */
function guestName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && name.length <= 50 ? name : '訪客';
}

/** Simple per-key fixed-window limiter (in memory; one API process). */
function limiter(max, windowMs, now = () => Date.now()) {
  const hits = new Map();
  return (key) => {
    const t = now();
    const h = hits.get(key);
    if (!h || t - h.start >= windowMs) {
      hits.set(key, { start: t, count: 1 });
      if (hits.size > 5000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
      return true;
    }
    h.count += 1;
    return h.count <= max;
  };
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (v) => 'NT$ ' + Math.round(Number(v) || 0).toLocaleString('en-US');
const taipei = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).replace(/\s/g, ' ');
};

/** The order e-mail for a guest: order number, amount, transfer instructions (or 超商取貨付款) and the access link. */
function orderMail({ order, items, dueAt, instructions, link }) {
  const lines = items.map((i) => `<li>${escapeHtml(i.name)}${i.label ? '（' + escapeHtml(i.label) + '）' : ''} × ${Number(i.quantity)}</li>`).join('');
  if (order.payment_method === 'cash_on_delivery') return {
    subject: `訂單 ${ref(order.order_no, order.id)} 已成立（超商取貨付款）`,
    html: `<h2>感謝您的訂購</h2>
<p>${escapeHtml(order.receiver_name)} 您好，您的訂單已成立：</p>
<p>訂單編號：<strong>${escapeHtml(ref(order.order_no, order.id))}</strong><br>取件時付款：<strong>${money(order.total_amount)}</strong></p>
<ul>${lines}</ul>
<p>付款方式為超商取貨付款：包裹送達門市後，物流業者會以簡訊通知您，請於取件時在門市付款，包裹逾期未取會退回，訂單將自動取消。</p>
<p><a href="${escapeHtml(link)}">查看訂單</a></p>
<p style="color:#666;font-size:13px">此連結 ${ACCESS_DAYS} 天內有效，可隨時查詢訂單狀態，請勿轉寄給他人。若您沒有在本站訂購，請忽略此信。</p>`,
  };
  const bank = instructions
    ? `<p style="white-space:pre-line;padding:12px;background:#f4f6f1;border-radius:8px">${escapeHtml(instructions)}</p>`
    : '<p>匯款資訊請洽客服確認，請勿自行匯款。</p>';
  return {
    subject: `訂單 ${ref(order.order_no, order.id)} 已成立，請於期限內完成匯款`,
    html: `<h2>感謝您的訂購</h2>
<p>${escapeHtml(order.receiver_name)} 您好，您的訂單已成立：</p>
<p>訂單編號：<strong>${escapeHtml(ref(order.order_no, order.id))}</strong><br>應付金額：<strong>${money(order.total_amount)}</strong>${dueAt ? `<br>匯款期限：<strong>${escapeHtml(taipei(dueAt))}</strong>（台北時間）` : ''}</p>
<ul>${lines}</ul>
<h3>匯款資訊</h3>${bank}
<p>完成匯款後，請點下方連結回到訂單頁回報匯款資料（匯款人、帳號末五碼），我們核對後會安排出貨：</p>
<p><a href="${escapeHtml(link)}">查看訂單與回報匯款</a></p>
<p style="color:#666;font-size:13px">此連結 ${ACCESS_DAYS} 天內有效，可隨時查詢訂單狀態，請勿轉寄給他人。若您沒有在本站訂購，請忽略此信。</p>`,
  };
}

module.exports = { ROLE, ACCESS_DAYS, DOMAIN, guestEmail, guestName, newAccessToken, validAccessToken, storedAccess, isGuestEmail, limiter, orderMail };
