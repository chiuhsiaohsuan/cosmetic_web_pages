import { AdminFamily, AdminSku } from '../../services/sku-admin';

/**
 * 盤點結果匯入: reads the 庫存盤點表 (see inventory-export.ts) after 實際盤點數量 has been filled in, and works out
 * the stock adjustment for each option. Pure functions; the component applies the adjustments one by one.
 */

/** CSV text → rows (RFC 4180: quoted fields, "" inside quotes, CRLF or LF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** Excel saves 「CSV UTF-8」 as UTF-8 and plain 「CSV」 in the Windows code page (Big5 on Traditional Chinese). */
export function decodeCsv(bytes: ArrayBuffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('big5').decode(bytes); }
}

export interface CountLine { line: number; code: string; exported: number | null; counted: number | null; note: string; error?: string }

const COLUMN = { code: '商品編號', exported: '系統庫存', counted: '實際盤點數量', note: '備註' };

/** The filled-in lines; lines without a count are left out. Throws when the file is not a 盤點表. */
export function readCounts(rows: string[][]): CountLine[] {
  const head = (rows[0] ?? []).map((h) => h.trim());
  const at = (name: string) => head.indexOf(name);
  if (at(COLUMN.code) < 0 || at(COLUMN.counted) < 0)
    throw Error('找不到「商品編號」或「實際盤點數量」欄位，請使用「匯出盤點表」下載的檔案。');
  const out: CountLine[] = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (name: string) => (at(name) >= 0 ? (r[at(name)] ?? '').trim() : '');
    const rawCount = cell(COLUMN.counted).replace(/,/g, '');
    if (!rawCount) return;
    const code = cell(COLUMN.code).replace(/^'/, ''), exportedRaw = cell(COLUMN.exported).replace(/,/g, '');
    const line: CountLine = { line: i + 2, code, note: cell(COLUMN.note), counted: null,
      exported: /^\d+$/.test(exportedRaw) ? Number(exportedRaw) : null };
    if (!code) line.error = '沒有商品編號';
    else if (!/^\d+$/.test(rawCount) || Number(rawCount) > 2147483647) line.error = `實際盤點數量「${rawCount}」不是 0 以上的整數`;
    else line.counted = Number(rawCount);
    out.push(line);
  });
  return out;
}

export interface StocktakeRow {
  line: number;
  code: string;
  name: string;
  label: string;
  skuId: string;
  stockVersion: string;
  exported: number | null;
  current: number;
  counted: number;
  delta: number;
  note: string;
  /** System stock moved after the sheet was exported (e.g. an order); needs a second look. */
  movedSinceExport: boolean;
}
export interface StocktakePlan { rows: StocktakeRow[]; skipped: { line: number; code: string; reason: string }[] }

/** Matches the counts to the current options by 商品編號 and works out 實盤 − 目前庫存. */
export function planStocktake(lines: CountLine[], families: AdminFamily[]): StocktakePlan {
  const byCode = new Map<string, { f: AdminFamily; s: AdminSku }>();
  for (const f of families) for (const s of f.skus) byCode.set(s.code, { f, s });
  const seen = new Map<string, number>();
  for (const l of lines) if (!l.error) seen.set(l.code, (seen.get(l.code) ?? 0) + 1);
  const plan: StocktakePlan = { rows: [], skipped: [] };
  for (const l of lines) {
    const hit = byCode.get(l.code);
    const reason = l.error ?? ((seen.get(l.code) ?? 0) > 1 ? '同一商品編號出現多次' : !hit ? '找不到這個商品編號（可能已刪除或不是一般商品）' : '');
    if (reason || !hit || l.counted === null) { plan.skipped.push({ line: l.line, code: l.code, reason: reason || '無法讀取' }); continue; }
    const current = Number(hit.s.stock);
    plan.rows.push({
      line: l.line, code: l.code, name: hit.f.name, label: hit.s.label, skuId: hit.s.skuId, stockVersion: hit.s.stockVersion,
      exported: l.exported, current, counted: l.counted, delta: l.counted - current, note: l.note,
      movedSinceExport: l.exported !== null && l.exported !== current,
    });
  }
  return plan;
}

/** The reason stored with each movement: the batch reason plus the line's 備註 (200 characters at most). */
export function adjustmentReason(base: string, note: string): string {
  const text = note ? `${base}：${note}` : base;
  return [...text].slice(0, 200).join('');
}
