import { AdminFamily, AdminSku } from '../../services/sku-admin';
import { csvCell } from './inventory-export';

/**
 * 價格表: one row per product option with its current 一般售價 / 會員價, and empty 新一般售價 / 新會員價 columns.
 * Only the filled-in cells change; 新會員價「無」 removes the member price. Pure functions; the component applies the
 * changes one option at a time through the normal option edit (version check + audit record).
 */
export interface PriceContext {
  division: string;
  categoryName: (f: AdminFamily) => string;
}

const HEADERS = ['事業部', '分類', '商品名稱', '規格', '商品編號', '規格狀態', '目前一般售價', '目前會員價', '新一般售價', '新會員價', '備註'];
const COLUMN = { code: '商品編號', regular: '目前一般售價', member: '目前會員價', newRegular: '新一般售價', newMember: '新會員價' };
const MAX_PRICE = 9_999_999;
const NONE = ['無', '-', '－'];

export function priceCsv(families: AdminFamily[], ctx: PriceContext): string {
  const lines = [HEADERS.map(csvCell).join(',')];
  for (const f of families)
    for (const s of [...f.skus].sort((a, b) => a.sortOrder - b.sortOrder))
      lines.push([
        ctx.division, ctx.categoryName(f), f.name, s.label, s.code, s.status === 'active' ? '販售中' : '停售',
        whole(s.regularPrice), s.memberPrice === null ? '' : whole(s.memberPrice), '', '', '',
      ].map(csvCell).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** 價格表_美妝保養美容_20261222-1530.csv (Taipei time). */
export function priceFileName(division: string, at = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at).map((x) => [x.type, x.value]),
  );
  const name = division.replace(/[\\/:*?"<>|・\s]+/g, '') || '商品';
  return `價格表_${name}_${p['year']}${p['month']}${p['day']}-${p['hour']}${p['minute']}.csv`;
}

export interface PriceLine {
  line: number;
  code: string;
  /** The prices printed on the sheet when it was exported (null = unreadable / none). */
  exportedRegular: number | null;
  exportedMember: number | null;
  /** undefined = leave as is; null (member only) = remove the member price. */
  newRegular?: number;
  newMember?: number | null;
  error?: string;
}

/** The lines with a new price; lines without one are left out. Throws when the file is not a 價格表. */
export function readPrices(rows: string[][]): PriceLine[] {
  const head = (rows[0] ?? []).map((h) => h.trim());
  const at = (name: string) => head.indexOf(name);
  if (at(COLUMN.code) < 0 || at(COLUMN.newRegular) < 0 || at(COLUMN.newMember) < 0)
    throw Error('找不到「商品編號」「新一般售價」「新會員價」欄位，請使用「匯出價格表」下載的檔案。');
  const out: PriceLine[] = [];
  rows.slice(1).forEach((r, i) => {
    const cell = (name: string) => (at(name) >= 0 ? (r[at(name)] ?? '').trim() : '');
    const rawRegular = clean(cell(COLUMN.newRegular)), rawMember = clean(cell(COLUMN.newMember));
    if (!rawRegular && !rawMember) return;
    const line: PriceLine = { line: i + 2, code: cell(COLUMN.code).replace(/^'/, ''),
      exportedRegular: amount(clean(cell(COLUMN.regular))), exportedMember: amount(clean(cell(COLUMN.member))) };
    const regular = rawRegular ? amount(rawRegular) : undefined;
    const member = !rawMember ? undefined : NONE.includes(rawMember) ? null : amount(rawMember);
    if (!line.code) line.error = '沒有商品編號';
    else if (regular === null || (regular !== undefined && regular < 1))
      line.error = `新一般售價「${rawRegular}」不是 1 以上的整數`;
    else if (member === null && !NONE.includes(rawMember))
      line.error = `新會員價「${rawMember}」不是 0 以上的整數（要取消會員價請填「無」）`;
    else {
      if (regular !== undefined) line.newRegular = regular;
      if (member !== undefined) line.newMember = member;
    }
    out.push(line);
  });
  return out;
}

export interface PriceRow {
  line: number;
  code: string;
  name: string;
  label: string;
  familyId: string;
  skuId: string;
  currentRegular: number;
  currentMember: number | null;
  regular: number;
  member: number | null;
  /** The price was changed by someone else after the sheet was exported; needs a second look. */
  movedSinceExport: boolean;
}
export interface PricePlan { rows: PriceRow[]; unchanged: number; skipped: { line: number; code: string; reason: string }[] }

/** Matches the new prices to the current options by 商品編號 and keeps the ones that change something. */
export function planPrices(lines: PriceLine[], families: AdminFamily[]): PricePlan {
  const byCode = new Map<string, { f: AdminFamily; s: AdminSku }>();
  for (const f of families) for (const s of f.skus) byCode.set(s.code, { f, s });
  const seen = new Map<string, number>();
  for (const l of lines) if (!l.error) seen.set(l.code, (seen.get(l.code) ?? 0) + 1);
  const plan: PricePlan = { rows: [], unchanged: 0, skipped: [] };
  for (const l of lines) {
    const hit = byCode.get(l.code);
    let reason = l.error ?? ((seen.get(l.code) ?? 0) > 1 ? '同一商品編號出現多次' : !hit ? '找不到這個商品編號（可能已刪除或不是一般商品）' : '');
    if (reason || !hit) { plan.skipped.push({ line: l.line, code: l.code, reason }); continue; }
    const currentRegular = whole(hit.s.regularPrice), currentMember = hit.s.memberPrice === null ? null : whole(hit.s.memberPrice);
    const regular = l.newRegular ?? currentRegular, member = l.newMember === undefined ? currentMember : l.newMember;
    if (member !== null && member > regular) reason = `會員價 ${member} 不可高於一般售價 ${regular}`;
    else if (regular > MAX_PRICE || (member ?? 0) > MAX_PRICE) reason = '價格超過上限';
    if (reason) { plan.skipped.push({ line: l.line, code: l.code, reason }); continue; }
    if (regular === currentRegular && member === currentMember) { plan.unchanged++; continue; }
    plan.rows.push({
      line: l.line, code: l.code, name: hit.f.name, label: hit.s.label, familyId: hit.f.familyId, skuId: hit.s.skuId,
      currentRegular, currentMember, regular, member,
      movedSinceExport: l.exportedRegular !== currentRegular || l.exportedMember !== currentMember,
    });
  }
  return plan;
}

/** NT$ amounts are whole dollars: "880.00" → 880. */
function whole(money: string): number { return Math.round(Number(money)); }
function clean(s: string): string { return s.replace(/^'/, '').replace(/[,\s]/g, '').replace(/^NT\$/i, '').replace(/^\$/, ''); }
/** "880" or "880.00" → 880; anything else → null. Empty → null too (the caller decides what empty means). */
function amount(s: string): number | null {
  const m = /^(\d{1,9})(?:\.0{1,2})?$/.exec(s);
  return m ? Number(m[1]) : null;
}
export function money(n: number): string { return n.toFixed(2); }
