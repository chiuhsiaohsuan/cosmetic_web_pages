import { describe, expect, it, vi } from 'vitest';
import { codCsv, taipeiDate } from './admin-cod-report';

describe('代收對帳 CSV', () => {
  it('lists each collected order in Taipei time and ends with the total', () => {
    const csv = codCsv({ from: '2026-12-01', to: '2026-12-31', count: 2, total: 1900, items: [
      { orderId: '78', orderNo: '261222K7Q4M2', receiverName: '王小明', amount: 1340, collectedAt: '2026-12-22T02:30:00.000Z', subtype: 'UNIMARTC2C', logisticsId: '3907583', storeName: '測試門市', trackingNumber: 'D88718515521', carrier: '7-ELEVEN 交貨便' },
      { orderId: '80', receiverName: '=李小華', amount: 560, collectedAt: '2026-12-23T17:00:00.000Z', subtype: 'FAMIC2C', logisticsId: '', storeName: '全家, 店', trackingNumber: '', carrier: '全家店到店' },
    ] });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe('取件時間,訂單編號,收件人,物流,門市,託運單號,綠界物流編號,代收金額');
    expect(lines[1]).toBe('2026/12/22 10:30,261222K7Q4M2,王小明,7-ELEVEN 交貨便,測試門市,D88718515521,3907583,1340');
    expect(lines[2]).toBe(`2026/12/24 01:00,#80,'=李小華,全家店到店,"全家, 店",,,560`);
    expect(lines[3]).toBe('合計,2 筆,,,,,,1900');
  });
  it('dates are Taipei days', () => {
    expect(taipeiDate(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01-01');
  });
});

describe('代收對帳 checked against 綠界', () => {
  it('shows per order whether 綠界 paid it out, and flags a different amount', async () => {
    const { TestBed } = await import('@angular/core/testing');
    const { of } = await import('rxjs');
    const { AdminCodReport } = await import('./admin-cod-report');
    const { AdminOrderService } = await import('../../services/admin-order');
    const report = { from: '2026-12-01', to: '2026-12-31', count: 2, total: 1900, items: [
      { orderId: '78', receiverName: '王小明', amount: 1340, collectedAt: '2026-12-22T02:30:00.000Z', subtype: 'UNIMARTC2C', logisticsId: '3907583', storeName: '', trackingNumber: '', carrier: '7-ELEVEN 交貨便' },
      { orderId: '80', receiverName: '李小華', amount: 560, collectedAt: '2026-12-23T05:00:00.000Z', subtype: 'FAMIC2C', logisticsId: '3907590', storeName: '', trackingNumber: '', carrier: '全家店到店' }] };
    const check = { from: '2026-12-01', to: '2026-12-31', checked: 2, skipped: 0, allocated: 1310, fees: 30,
      counts: { allocated: 1, pending: 0, mismatch: 1, missing: 0, error: 0 }, items: [
        { orderId: '78', amount: 1340, collectionAmount: 1340, allocateAmount: 1310, allocateDate: '2026-12-25', chargeFee: 30, state: 'allocated' },
        { orderId: '80', amount: 560, collectionAmount: 500, allocateAmount: 480, allocateDate: '2026-12-25', chargeFee: 20, state: 'mismatch' }] };
    const api = { codCollections: vi.fn(() => of(report)), codReconcile: vi.fn(() => of(check)) };
    TestBed.configureTestingModule({ imports: [AdminCodReport], providers: [{ provide: AdminOrderService, useValue: api }] });
    const f = TestBed.createComponent(AdminCodReport);
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    const button = [...f.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) => b.textContent!.includes('向綠界核對')) as HTMLButtonElement;
    button.click(); await f.whenStable(); f.detectChanges();
    expect(api.codReconcile).toHaveBeenCalledWith('2026-12-01', '2026-12-31');
    const cells = [...f.nativeElement.querySelectorAll('tbody tr')].map((tr: Element) => tr.lastElementChild!.textContent!.trim());
    expect(cells).toEqual(['已撥款 12/25・NT$ 1,310（手續費 NT$ 30）', '金額不符：綠界代收 NT$ 500']);
    expect(f.nativeElement.querySelector('td.bad').textContent).toContain('金額不符');
    expect(f.nativeElement.querySelector('.check-summary').textContent.replace(/\s+/g, '')).toBe('已向綠界核對2筆：已撥款1筆NT$1,310（手續費NT$30）、尚未撥款0筆、金額不符1筆。');
    TestBed.resetTestingModule();
  });
});
