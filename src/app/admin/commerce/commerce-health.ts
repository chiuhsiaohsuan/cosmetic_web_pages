import { CommerceHealth } from './commerce-admin-api';

const WORKER: Record<string, string> = {
  stale: '背景排程超過 10 分鐘沒有運作：逾期未付款取消、點數生效、LINE 推播都已暫停。',
  halted: '背景排程已停止：有一筆作業無法確認結果，需要人工確認後再啟動。',
  stopped: '背景排程已停止：逾期未付款取消、點數生效、LINE 推播都已暫停。',
  config_error: '背景排程設定錯誤，無法啟動。',
  missing: '背景排程沒有回報狀態，可能沒有在執行。',
};

/** "已用 X / Y 則" for the LINE quota, or '' when unknown. */
export function lineQuotaText(line: CommerceHealth['line']): string {
  if (!line.enabled || line.error || line.used === undefined) return '';
  return line.limit ? `本月已用 ${line.used} / ${line.limit} 則` : `本月已用 ${line.used} 則`;
}

/** Same wording as the alert e-mail (paymentText in backend/services/commerce-health.js); '' below 3 refused notices. */
export function paymentProblem(p: CommerceHealth['payments']): string {
  if (!p || p.mac + p.apply < 3) return '';
  const parts: string[] = [];
  if (p.apply) parts.push(`${p.apply} 次無法寫入訂單（綠界會再重送幾次）`);
  if (p.mac) parts.push(`${p.mac} 次驗證失敗（可能是綠界金鑰設定錯誤，或有人偽造付款通知）`);
  return `最近 30 分鐘有 ${p.mac + p.apply} 則綠界付款通知沒有成功處理：${parts.join('、')}。付款結果可能沒有更新到訂單，請到後台「付款核對」或綠界廠商後台核對。`;
}

/** Problems for 工作總覽, most urgent first. Empty when everything is fine. */
export function healthProblems(h: CommerceHealth): string[] {
  const list: string[] = [];
  if (h.worker.state !== 'ok') list.push(WORKER[h.worker.state] ?? '背景排程狀態不明。');
  const payment = paymentProblem(h.payments);
  if (payment) list.push(payment);
  // Same wording as the alert e-mail (WATCHDOG_TEXT in backend/services/commerce-health.js).
  if (h.watchdog?.state === 'stale') list.push('網站監控程式超過 20 分鐘沒有執行：網站或資料庫停止時將無法寄出警示。請在主機執行 tail /home/chengyi/cosmetic-v2-watchdog.log 查看原因。');
  if (h.line.enabled && h.line.error) list.push('無法讀取 LINE 訊息額度。');
  else if (h.line.limit && (h.line.used ?? 0) >= h.line.limit * 0.8)
    list.push(`LINE ${lineQuotaText(h.line)}，` + ((h.line.used ?? 0) >= h.line.limit ? '額度已用完，之後的通知只會留在站內通知。' : '即將用完。'));
  return list;
}
