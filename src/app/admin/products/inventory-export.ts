import { AdminFamily } from '../../services/sku-admin';

/**
 * 庫存盤點表: one row per product option with the system stock, and empty 實際盤點數量 / 備註 columns to fill in
 * while counting. 差異 is an Excel formula (實盤 − 系統), blank until a count is entered.
 * CSV in UTF-8 with BOM and CRLF, so Excel opens Chinese text correctly.
 */
export interface InventoryContext {
  division: string;
  categoryName: (f: AdminFamily) => string;
  statusLabel: (f: AdminFamily) => string;
}

const HEADERS = ['事業部', '分類', '商品名稱', '規格', '商品編號', '商品狀態', '規格狀態', '一般售價', '系統庫存', '實際盤點數量', '差異', '備註'];
const STOCK_COL = 'I', COUNT_COL = 'J';

/** Quotes a cell; text that Excel would run as a formula (= + - @, tab, CR) is prefixed with ' so it stays text. */
export function csvCell(value: string | number): string {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function inventoryCsv(families: AdminFamily[], ctx: InventoryContext): string {
  const lines = [HEADERS.map(csvCell).join(',')];
  let row = 1;
  for (const f of families) {
    for (const s of [...f.skus].sort((a, b) => a.sortOrder - b.sortOrder)) {
      row++;
      const cells = [
        ctx.division, ctx.categoryName(f), f.name, s.label, s.code, ctx.statusLabel(f),
        s.status === 'active' ? '販售中' : '停售', Number(s.regularPrice), Number(s.stock), '',
      ].map(csvCell);
      // Our own formula, added after csvCell so it is not escaped.
      cells.push(`"=IF(${COUNT_COL}${row}="""","""",${COUNT_COL}${row}-${STOCK_COL}${row})"`, '');
      lines.push(cells.join(','));
    }
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** 庫存盤點_美妝保養美容_20261204-1530.csv (Taipei time). */
export function inventoryFileName(division: string, at = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at).map((x) => [x.type, x.value]),
  );
  const name = division.replace(/[\\/:*?"<>|・\s]+/g, '') || '商品';
  return `庫存盤點_${name}_${p['year']}${p['month']}${p['day']}-${p['hour']}${p['minute']}.csv`;
}

export function downloadText(text: string, fileName: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
