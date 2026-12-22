'use strict';
// 線上客服 guest reply e-mail (schema 078). A guest is known only by the token in one browser, so an answer they do not
// see in the window would be lost once that browser forgets it. The API e-mails the guest the answers that have stayed
// unread for WAIT_MINUTES (a guest chatting with the window open reads them within seconds and gets no e-mail).
// One e-mail per unread run: more answers before the guest reads them add none. The mail carries the answers' text
// but no link into the thread, so the mail alone never opens the conversation. Members are not e-mailed here (they get
// the in-app 客服已回覆 notice).
const WAIT_MINUTES = 3;
const MAX_MESSAGES = 10;
const BATCH = 20;

const T = (d) => d.toISOString().slice(0, 23).replace('T', ' ');
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const unready = (e) => e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR');
function taipei(value) {
  const d = new Date(new Date(value).getTime() + 8 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** Subject, HTML and plain text of the e-mail. messages: [{ body, at }] oldest first. */
function guestReplyMail({ name, messages, siteUrl }) {
  const site = String(siteUrl || '').replace(/\/+$/, '');
  const html = `<p>${escapeHtml(name)} 您好：</p>
<p>感謝您透過線上客服與我們聯繫，以下是客服的回覆：</p>
${messages.map((m) => `<div style="margin:12px 0;padding:12px 14px;background:#f4f6f1;border-radius:8px">
<div style="white-space:pre-line">${escapeHtml(m.body)}</div>
<div style="margin-top:6px;color:#888;font-size:12px">${escapeHtml(taipei(m.at))}</div>
</div>`).join('\n')}
<p>如需繼續詢問，請回到${site ? `<a href="${escapeHtml(site)}">網站</a>` : '網站'}右下角的「客服」按鈕留言。使用原本留言的瀏覽器可看到先前的對話；加入會員並登入後留言，記錄會保留。</p>
<p style="color:#666;font-size:13px">此信由系統自動寄出，請勿直接回覆。若您沒有在本站留言，請忽略此信。</p>`;
  const text = `${name} 您好：\n\n感謝您透過線上客服與我們聯繫，以下是客服的回覆：\n\n`
    + messages.map((m) => `${m.body}\n（${taipei(m.at)}）`).join('\n\n')
    + `\n\n如需繼續詢問，請回到網站${site ? `（${site}）` : ''}右下角的「客服」按鈕留言。使用原本留言的瀏覽器可看到先前的對話；加入會員並登入後留言，記錄會保留。`
    + '\n\n此信由系統自動寄出，請勿直接回覆。若您沒有在本站留言，請忽略此信。';
  return { subject: '客服已回覆您的留言', html, text };
}

/** E-mails the guests whose answers have waited WAIT_MINUTES unread. Returns how many were sent. */
async function sweep(pool, mailer, { env = {}, now = new Date(), log = console.error } = {}) {
  let rows;
  try {
    [rows] = await pool.query(
      `SELECT id, guest_name, guest_email, unread_customer FROM chat_conversations
       WHERE user_id IS NULL AND guest_mailed_at IS NULL AND unread_customer > 0 AND last_sender='admin'
         AND last_message_at <= ? ORDER BY last_message_at LIMIT ${BATCH}`, [T(new Date(now.getTime() - WAIT_MINUTES * 60000))]);
  } catch (e) { if (unready(e)) return 0; throw e; }
  let sent = 0;
  for (const c of rows) {
    const stamp = T(now);
    // Claim first, so a second sweep never mails the same run twice.
    const [claim] = await pool.query(
      `UPDATE chat_conversations SET guest_mailed_at=? WHERE id=? AND guest_mailed_at IS NULL AND unread_customer > 0 AND user_id IS NULL`, [stamp, c.id]);
    if (!claim.affectedRows) continue;
    const n = Math.min(Number(c.unread_customer) || 1, MAX_MESSAGES);
    const [msgs] = await pool.query(
      `SELECT body, DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS at FROM chat_messages
       WHERE conversation_id=? AND sender='admin' ORDER BY id DESC LIMIT ${n}`, [c.id]);
    if (!msgs.length) continue;
    const mail = guestReplyMail({ name: c.guest_name, messages: msgs.reverse(), siteUrl: env.FRONTEND_URL });
    try {
      await mailer.sendMail({ from: env.MAIL_FROM_NAME ? { name: env.MAIL_FROM_NAME, address: env.MAIL_FROM } : env.MAIL_FROM,
        to: c.guest_email, subject: mail.subject, html: mail.html, text: mail.text });
      sent++;
    } catch (e) {
      // Let the next sweep try again.
      await pool.query('UPDATE chat_conversations SET guest_mailed_at=NULL WHERE id=? AND guest_mailed_at=?', [c.id, stamp]).catch(() => {});
      log(JSON.stringify({ kind: 'chat_guest_mail', status: 'failed', conversation: String(c.id), code: e?.code || 'UNKNOWN' }));
    }
  }
  return sent;
}

/** Runs sweep every minute in the API process. */
function start(pool, mailer, { env = process.env, intervalMs = 60000, log = console.error } = {}) {
  if (!mailer || env.MAIL_DISABLED === 'true') return null;
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    sweep(pool, mailer, { env, now: new Date(), log })
      .catch((e) => log(JSON.stringify({ kind: 'chat_guest_mail', status: 'sweep_failed', code: e?.code || 'UNKNOWN' })))
      .finally(() => { busy = false; });
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { sweep, start, guestReplyMail, WAIT_MINUTES, MAX_MESSAGES };
