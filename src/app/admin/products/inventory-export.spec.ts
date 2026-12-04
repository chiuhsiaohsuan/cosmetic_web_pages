import { AdminFamily } from '../../services/sku-admin';
import { csvCell, inventoryCsv, inventoryFileName } from './inventory-export';

const sku = (over: object) => ({ skuId: '1', familyId: '1', code: 'P1-1', label: '30mL', options: {}, regularPrice: '880.00', memberPrice: null,
  stock: 14, status: 'active', imageAssetId: null, sortOrder: 0, skuVersion: '1', stockVersion: '1', ...over });
const family = (over: object): AdminFamily => ({ familyId: '1', divisionId: '2', categoryId: '3', name: '玫瑰保濕精華液', description: '',
  mainAssetId: '', productKind: 'fixed_physical', status: 'active', version: '1', mediaAssetIds: [], skus: [], ...over }) as AdminFamily;
const ctx = { division: '美妝・保養・美容', categoryName: () => '保養系列 / 精華液', statusLabel: () => '販售中' };

describe('庫存盤點表 export', () => {
  it('has one row per option with the system stock, blank count, and a 差異 formula', () => {
    const csv = inventoryCsv([family({ skus: [sku({ label: '50mL', code: 'P1-2', stock: 10, sortOrder: 1, regularPrice: '1280.00' }), sku({})] })], ctx);
    expect(csv.startsWith('﻿')).toBe(true);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('事業部,分類,商品名稱,規格,商品編號,商品狀態,規格狀態,一般售價,系統庫存,實際盤點數量,差異,備註');
    expect(lines[1]).toBe('美妝・保養・美容,保養系列 / 精華液,玫瑰保濕精華液,30mL,P1-1,販售中,販售中,880,14,,"=IF(J2="""","""",J2-I2)",');
    expect(lines[2]).toContain(',50mL,P1-2,販售中,販售中,1280,10,,"=IF(J3="""","""",J3-I3)",');
    expect(lines).toHaveLength(3);
  });

  it('keeps commas, quotes and formula-like text as plain text', () => {
    expect(csvCell('乳霜, 50g')).toBe('"乳霜, 50g"');
    expect(csvCell('說"明"')).toBe('"說""明"""');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('-5')).toBe("'-5");
    expect(csvCell(12)).toBe('12');
  });

  it('names the file after the division and Taipei time', () => {
    expect(inventoryFileName('美妝・保養・美容', new Date('2026-12-04T07:30:00Z'))).toBe('庫存盤點_美妝保養美容_20261204-1530.csv');
  });
});
