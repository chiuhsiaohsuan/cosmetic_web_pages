import { csvCell } from '../products/inventory-export';
import type { SalesReportData } from './sales-report';

/**
 * 銷售報表 as one CSV file (UTF-8 with BOM, CRLF, so Excel opens it in Chinese): every block of the page, each under
 * its own title row and separated by a blank line, with the same labels and numbers as the screen. Amounts are plain
 * integers (no NT$ or thousands separators) so they can be summed in Excel.
 */
export function salesCsv(d: SalesReportData): string {
  const out: string[] = [];
  const row = (...cells: (string | number | null | undefined)[]) => out.push(cells.map((c) => csvCell(c ?? '')).join(','));
  const block = (title: string) => { if (out.length) out.push(''); row(title); };
  const day = (s: string) => s.replaceAll('-', '/');

  row('銷售報表', `${day(d.from)} – ${day(d.to)}`);
  row('計算已付款且未取消的訂單，以付款日（台灣時間）歸入每一天；點數兌換不列入營業額。退款以核准日計算。');

  block('重點數字');
  row('項目', '金額 / 筆數');
  row('營業額', d.totals.revenue);
  row('訂單數', d.totals.orders);
  row('平均客單價', d.totals.average);
  row('已核准退款', d.totals.refunds);
  row('退款筆數', d.totals.refundCount);
  row('扣除退款後', d.totals.net);

  block(d.unit === 'month' ? '每月營業額' : '每日營業額');
  row(d.unit === 'month' ? '月份' : '日期', '營業額', '訂單數');
  for (const p of d.series) row(p.period.length === 7 ? p.period.replace('-', '/') : day(p.period), p.revenue, p.orders);

  block('付款方式');
  row('付款方式', '營業額', '訂單數');
  for (const m of d.methods) row(m.method, m.revenue, m.orders);

  block('熱銷商品');
  row('排名', '商品', '數量', '銷售額');
  d.top.forEach((t, i) => row(i + 1, t.name, t.quantity, t.revenue));
  row('銷售額為商品原價小計（未扣優惠券與組合折扣）。');

  const c = d.customers;
  if (c) {
    block('會員分析');
    row('類別', '人數', '訂單', '營業額');
    row('新客', c.newCustomers.members, c.newCustomers.orders, c.newCustomers.revenue);
    row('回購客', c.returning.members, c.returning.orders, c.returning.revenue);
    row('訪客結帳', '', c.guestOrders, c.guestRevenue);
    row('下單會員', c.members);
    row('回購率（%）', c.repeatRate);
    row('使用優惠券的訂單', c.coupons.orders, '營業額', c.coupons.revenue, '折抵', c.coupons.discount);
    block('客單價分布');
    row('客單價', '訂單', '營業額');
    for (const b of c.bands) row(b.label, b.orders, b.revenue);
    for (const [title, label, groups] of [['會員等級', '等級', c.byTier], ['得知管道', '得知管道', c.bySource]] as const) {
      if (!groups) continue;
      block(title);
      row(label, '下單會員', '訂單', '營業額', '客單價');
      for (const g of groups) row(g.label, g.members, g.orders, g.revenue, g.average);
    }
  }

  const t = d.treatments;
  if (t) {
    block('療程分析');
    row('項目', '數量 / 金額');
    row('單堂售出（筆）', t.singles);
    row('包堂售出（筆）', t.packages);
    row('療程營業額', t.revenue);
    row('期間完成堂數', t.sessionsDone);
    row('目前尚未使用：付費堂數', t.outstanding.paidSessions);
    row('目前尚未使用：加贈堂數', t.outstanding.bonusSessions);
    row('目前尚未使用：訂單數', t.outstanding.orders);
    row('目前尚未使用：金額（預收款）', t.outstanding.value);
    if (t.trial) { row('使用療程首次體驗券的會員', t.trial.members); row('之後購買包堂', t.trial.converted); row('轉換率（%）', t.trial.rate); }
    out.push('');
    row('療程', '單堂', '包堂', '營業額', '完成堂數', '未使用堂數', '未使用金額');
    for (const r of t.byTreatment) row(r.name, r.singles, r.packages, r.revenue, r.sessionsDone, r.openSessions, r.openValue);
    row('單堂、包堂與營業額依付款日計算；完成堂數依後台按「完成」的日期；未使用堂數與金額是目前的數字（不受期間影響，含加贈堂數，金額只計付費堂數）。');
  }

  const v = d.storedValue;
  if (v) {
    block('儲值金');
    row('項目', '筆數', '本金', '贈送金');
    row('期間儲值', v.topups.count, v.topups.principal, v.topups.bonus);
    row('　其中線上', '', v.topups.online);
    row('　其中門市', '', v.topups.shop);
    row('期間使用', v.used.count, v.used.principal, v.used.bonus);
    row('期間退還', v.withdrawn.count, v.withdrawn.principal, v.withdrawn.bonus);
    row('目前餘額（有餘額的會員數）', v.held.members, v.held.principal, v.held.bonus);
    row('儲值的錢在會員用掉之前不算營業額；會員用儲值金買療程時，療程照常計入上方的營業額。期間使用已扣除取消與退款退回的金額；目前餘額不受期間影響。');
  }
  return '\uFEFF' + out.join('\r\n') + '\r\n';
}

export const salesCsvName = (d: SalesReportData) => `銷售報表_${d.from.replace(/-/g, '')}-${d.to.replace(/-/g, '')}.csv`;
