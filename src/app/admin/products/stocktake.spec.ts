import { AdminFamily } from '../../services/sku-admin';
import { inventoryCsv } from './inventory-export';
import { adjustmentReason, decodeCsv, parseCsv, planStocktake, readCounts } from './stocktake';

const sku = (over: object) => ({ skuId: '1', familyId: '1', code: 'P1-1', label: '30mL', options: {}, regularPrice: '880.00', memberPrice: null,
  stock: 14, status: 'active', imageAssetId: null, sortOrder: 0, skuVersion: '1', stockVersion: '7', ...over });
const families = (): AdminFamily[] => [{ familyId: '1', divisionId: '2', categoryId: '3', name: '玫瑰保濕精華液', description: '', mainAssetId: '',
  productKind: 'fixed_physical', status: 'active', version: '1', mediaAssetIds: [],
  skus: [sku({}), sku({ skuId: '2', code: 'P1-2', label: '50mL', stock: 10, sortOrder: 1 })] } as AdminFamily];
const ctx = { division: '美妝', categoryName: () => '保養系列 / 精華液', statusLabel: () => '販售中' };

/** The exported sheet with 實際盤點數量 (column J) and 備註 (column L) filled in for some lines. */
function filled(counts: Record<string, [string, string?]>, fams = families()) {
  const rows = parseCsv(inventoryCsv(fams, ctx));
  for (const r of rows.slice(1)) if (counts[r[4]]) { r[9] = counts[r[4]][0]; r[11] = counts[r[4]][1] ?? ''; }
  return rows;
}

describe('盤點結果匯入', () => {
  it('reads back the exported sheet, including quoted cells and the 差異 formula', () => {
    const rows = parseCsv(inventoryCsv(families(), ctx));
    expect(rows[0][4]).toBe('商品編號');
    expect(rows[1].slice(2, 5)).toEqual(['玫瑰保濕精華液', '30mL', 'P1-1']);
    expect(rows[1][10]).toBe('=IF(J2="","",J2-I2)');
    expect(parseCsv('a,"b, ""c"""\r\n\r\nd,e')).toEqual([['a', 'b, "c"'], ['d', 'e']]);
  });

  it('works out 實盤 − 目前庫存 per option and ignores lines without a count', () => {
    const plan = planStocktake(readCounts(filled({ 'P1-1': ['12', '瓶身破損 2 瓶'] })), families());
    expect(plan.skipped).toEqual([]);
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toEqual(expect.objectContaining({ code: 'P1-1', skuId: '1', stockVersion: '7', current: 14, counted: 12, delta: -2, note: '瓶身破損 2 瓶', movedSinceExport: false }));
  });

  it('flags an option whose system stock moved after export, and skips bad, unknown or repeated lines', () => {
    const rows = filled({ 'P1-1': ['15'], 'P1-2': ['十'] });
    rows.push(['', '', '', '', 'NOPE-1', '', '', '', '3', '5'], ['', '', '', '', 'P1-1', '', '', '', '14', '16']);
    const now = families(); now[0].skus[0].stock = 13; // an order took one after the export
    const plan = planStocktake(readCounts(rows), now);
    expect(plan.rows).toEqual([]);
    expect(plan.skipped.map((s) => s.reason)).toEqual([
      '同一商品編號出現多次', expect.stringContaining('不是 0 以上的整數'), expect.stringContaining('找不到'), '同一商品編號出現多次',
    ]);
    const single = planStocktake(readCounts(filled({ 'P1-1': ['15'] })), now);
    expect(single.rows[0]).toEqual(expect.objectContaining({ exported: 14, current: 13, delta: 2, movedSinceExport: true }));
  });

  it('refuses a file that is not a 盤點表', () => {
    expect(() => readCounts(parseCsv('名稱,數量\nA,1'))).toThrow(/商品編號/);
  });

  it('decodes a sheet Excel saved as Big5 as well as UTF-8', () => {
    const big5 = new Uint8Array([0xb0, 0xd3, 0xab, 0x7e]); // 「商品」 in Big5
    expect(decodeCsv(big5.buffer)).toBe('商品');
    expect(decodeCsv(new TextEncoder().encode('﻿商品').buffer)).toBe('商品'); // the BOM is dropped
  });

  it('records the batch reason with the line note, within 200 characters', () => {
    expect(adjustmentReason('庫存盤點 2026-12-04', '破損')).toBe('庫存盤點 2026-12-04：破損');
    expect(adjustmentReason('庫存盤點', '字'.repeat(300))).toHaveLength(200);
  });
});
