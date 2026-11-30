'use strict';
// Asia/Taipei has no DST (fixed UTC+8), so wall-clock math can use a constant offset.
const OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 86400000;

function toDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new RangeError('無效時間');
  return d;
}
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

// Exclusive expiry instant: Taipei midnight after the anniversary date. A day that does
// not exist in the target month (31st, or 29 Feb in a non-leap year) is clamped first.
function expiresAt(effectiveAt, months = 12) {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new RangeError('無效月數');
  const local = new Date(toDate(effectiveAt).getTime() + OFFSET_MS);
  const index = local.getUTCFullYear() * 12 + local.getUTCMonth() + months;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const day = Math.min(local.getUTCDate(), daysInMonth(year, month));
  return new Date(Date.UTC(year, month, day + 1) - OFFSET_MS);
}

// Last calendar day (Taipei, YYYY-MM-DD) on which the points are still usable.
function lastValidDate(expires) {
  return new Date(toDate(expires).getTime() - 1 + OFFSET_MS).toISOString().slice(0, 10);
}

// Instant from which the "N days before expiry" notice becomes due.
function noticeDueAt(expires, days) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new RangeError('無效提醒天數');
  return new Date(toDate(expires).getTime() - days * DAY_MS);
}
// Tightest notice window that is due now (e.g. 7 once within 7 days). Earlier, missed
// windows are intentionally not back-filled.
function currentNoticeWindow(expires, now, windows = [30, 7]) {
  const t = toDate(now).getTime();
  if (t >= toDate(expires).getTime()) return null;
  const due = windows.filter((d) => t >= noticeDueAt(expires, d).getTime());
  return due.length ? Math.min(...due) : null;
}

module.exports = { expiresAt, lastValidDate, noticeDueAt, currentNoticeWindow };
