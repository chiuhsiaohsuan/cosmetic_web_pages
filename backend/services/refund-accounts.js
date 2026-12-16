'use strict';
/**
 * 退款帳戶 (schema 070 commerce_refund_accounts): the bank account a member gives with a 退款 request for an order not
 * paid by card (bank transfer, ATM, 超商代碼, 超商取貨付款), so the admin can send the money back without asking.
 * Shown to the admin only. Before 070 the account is not kept (the admin asks the member as before).
 */
const P = require('./commerce-policy');
const S = require('./commerce-store');

const missingTable = (e) => e?.code === 'ER_NO_SUCH_TABLE' || e?.errno === 1146;
const bad = (message) => P.fail('REFUND_ACCOUNT_INVALID', message);

/** null when not given; otherwise the checked account, or a 400 saying which part is wrong. */
function parse(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((k) => !['bankCode', 'branch', 'accountNo', 'accountName'].includes(k))) bad('退款帳戶資料不正確');
  const text = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : null);
  const bankCode = text(value.bankCode), branch = text(value.branch), name = text(value.accountName);
  const accountNo = typeof value.accountNo === 'string' ? value.accountNo.replace(/[\s-]/g, '') : null;
  if (!bankCode || !/^\d{3}$/.test(bankCode)) bad('銀行代碼為 3 位數字');
  if (!accountNo || !/^\d{6,16}$/.test(accountNo)) bad('帳號為 6～16 位數字');
  if (!name || name.length > 50) bad('請填寫戶名（50 字以內）');
  if (branch === null || branch.length > 30) bad('分行名稱請在 30 字以內');
  return { bankCode, branch: branch || null, accountNo, accountName: name };
}

async function save(c, refundId, account, now = new Date()) {
  if (!account) return false;
  try {
    await c.query('INSERT INTO commerce_refund_accounts(refund_id,bank_code,branch,account_no,account_name,created_at) VALUES(?,?,?,?,?,?)',
      [String(refundId), account.bankCode, account.branch, account.accountNo, account.accountName, P.sqlDate(now)]);
    return true;
  } catch (e) { if (missingTable(e)) return false; throw e; }
}

/** 退款審核: each refund's account by refund id. */
async function forRefunds(c, refundIds) {
  const out = new Map();
  if (!refundIds.length) return out;
  try {
    const [rows] = await c.query(`SELECT CAST(refund_id AS CHAR) AS refund_id,bank_code,branch,account_no,account_name${S.dateColumns('a', ['created_at'])}
      FROM commerce_refund_accounts a WHERE refund_id IN (?)`, [refundIds]);
    for (const r of rows) out.set(r.refund_id, { bankCode: r.bank_code, branch: r.branch || null, accountNo: r.account_no, accountName: r.account_name });
  } catch (e) { if (!missingTable(e)) throw e; }
  return out;
}

module.exports = { parse, save, forRefunds };
