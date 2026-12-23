import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AdminFamily, SkuAdminApi } from '../../services/sku-admin';
import { parseCsv } from './stocktake';
import { planPrices, priceCsv, priceFileName, readPrices } from './price-sheet';
import { PriceImport } from './price-import';

const sku = (over: object) => ({ skuId: '1', familyId: '1', code: 'P1-1', label: '30mL', options: {}, regularPrice: '880.00', memberPrice: '800.00',
  stock: 14, status: 'active', imageAssetId: null, sortOrder: 0, skuVersion: '1', stockVersion: '7', ...over });
const families = (): AdminFamily[] => [{ familyId: '1', divisionId: '2', categoryId: '3', name: '玫瑰保濕精華液', description: '', mainAssetId: '',
  productKind: 'fixed_physical', status: 'active', version: '5', mediaAssetIds: [],
  skus: [sku({}), sku({ skuId: '2', code: 'P1-2', label: '50mL', regularPrice: '1200.00', memberPrice: null, sortOrder: 1 })] } as AdminFamily];
const ctx = { division: '美妝', categoryName: () => '保養系列 / 精華液' };

/** The exported sheet with 新一般售價 (column I) / 新會員價 (column J) filled in. */
function filled(prices: Record<string, [string, string]>, fams = families()) {
  const rows = parseCsv(priceCsv(fams, ctx));
  for (const r of rows.slice(1)) if (prices[r[4]]) [r[8], r[9]] = prices[r[4]];
  return rows;
}

describe('價格表', () => {
  it('exports one row per option with the current prices and empty new-price columns', () => {
    const rows = parseCsv(priceCsv(families(), ctx));
    expect(rows[0]).toEqual(['事業部', '分類', '商品名稱', '規格', '商品編號', '規格狀態', '目前一般售價', '目前會員價', '新一般售價', '新會員價', '備註']);
    expect(rows[1].slice(2, 10)).toEqual(['玫瑰保濕精華液', '30mL', 'P1-1', '販售中', '880', '800', '', '']);
    expect(rows[2].slice(6, 8)).toEqual(['1200', '']);
    expect(priceFileName('美妝・保養', new Date('2026-12-22T07:30:00Z'))).toBe('價格表_美妝保養_20261222-1530.csv');
  });

  it('plans only the changed prices; blank keeps, 「無」 removes the member price', () => {
    const plan = planPrices(readPrices(filled({ 'P1-1': ['NT$990', '無'], 'P1-2': ['1,200', ''] })), families());
    expect(plan.skipped).toEqual([]);
    expect(plan.unchanged).toBe(1);
    expect(plan.rows).toEqual([expect.objectContaining({ code: 'P1-1', currentRegular: 880, currentMember: 800, regular: 990, member: null, movedSinceExport: false })]);
  });

  it('skips bad numbers, member above regular, unknown and repeated codes, and flags prices changed after export', () => {
    const rows = filled({ 'P1-1': ['700', ''], 'P1-2': ['abc', ''] });
    rows.push(['', '', '', '', 'NOPE', '', '', '', '100', ''], ['', '', '', '', 'P1-1', '', '', '', '690', '']);
    expect(planPrices(readPrices(rows), families()).skipped.map((s) => s.reason)).toEqual([
      '同一商品編號出現多次', '新一般售價「abc」不是 1 以上的整數', '找不到這個商品編號（可能已刪除或不是一般商品）', '同一商品編號出現多次',
    ]);
    const below = planPrices(readPrices(filled({ 'P1-1': ['700', ''] })), families());
    expect(below.skipped[0].reason).toBe('會員價 800 不可高於一般售價 700');
    const now = families(); now[0].skus[0].regularPrice = '900.00';
    expect(planPrices(readPrices(filled({ 'P1-1': ['950', ''] })), now).rows[0].movedSinceExport).toBe(true);
  });

  it('rejects a file that is not a 價格表', () => {
    expect(() => readPrices([['商品編號', '實際盤點數量']])).toThrow(/新一般售價/);
  });
});

describe('匯入價格表', () => {
  it('saves the picked options one by one, chaining the product version, and reports conflicts', async () => {
    const after = (version: string, regular: string) => {
      const f = families(); f[0].version = version; f[0].skus[0].regularPrice = regular; f[0].skus[0].skuVersion = '2'; return f[0];
    };
    const patchSku = vi.fn()
      .mockReturnValueOnce(of(after('6', '990.00')))
      .mockReturnValueOnce(throwError(() => ({ status: 409, error: { code: 'SKU_VERSION_CONFLICT' } })));
    TestBed.configureTestingModule({ providers: [{ provide: SkuAdminApi, useValue: {
      families: () => of({ items: families(), total: 2 }), patchSku } }] });
    const f = TestBed.createComponent(PriceImport), c = f.componentInstance;
    f.detectChanges();
    const dialog = f.nativeElement.querySelector('dialog') as HTMLDialogElement;
    dialog.showModal = vi.fn(); dialog.close = vi.fn();
    const csv = priceCsv(families(), ctx).replace('P1-1,販售中,880,800,,', 'P1-1,販售中,880,800,990,')
      .replace('P1-2,販售中,1200,,,', 'P1-2,販售中,1200,,1100,1000');
    const file = new File([csv], 'p.csv');
    await c.pick({ target: { files: [file], value: '' } } as unknown as Event);
    expect(c.error()).toBe('');
    expect(c.plan()?.rows.map((r) => r.code)).toEqual(['P1-1', 'P1-2']);
    const emitted = vi.fn(); c.changed.subscribe(emitted);
    await c.apply();
    expect(patchSku.mock.calls[0][2]).toEqual(expect.objectContaining({ regularPrice: '990.00', memberPrice: '800.00', expectedFamilyVersion: '5', expectedSkuVersion: '1' }));
    expect(patchSku.mock.calls[1][2]).toEqual(expect.objectContaining({ regularPrice: '1100.00', memberPrice: '1000.00', expectedFamilyVersion: '6' }));
    expect(c.results()).toEqual({ ok: 1, failed: [{ code: 'P1-2', name: '玫瑰保濕精華液 50mL', message: '這項商品在這段時間內被修改過，未變更' }] });
    expect(emitted).toHaveBeenCalledTimes(1);
  });
});
