import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminOrderExport, ordersCsv } from './admin-order-export';
import { OrderExportRow } from '../../services/admin-order';

const row = (over: Partial<OrderExportRow> = {}): OrderExportRow => ({
  orderNo: '261217K7Q4M2', createdAt: '2026-12-17 01:30', orderStatus: '已成立', paymentMethod: '銀行轉帳', paymentStatus: '已付款', paidAt: '',
  shippedAt: '', completedAt: '', buyer: '會員', memberName: '王小美', receiverName: '王小美', receiverPhone: '0912345678', receiverEmail: '',
  delivery: '郵寄', address: '高雄市前鎮區演練路1號', items: '玫瑰保濕精華液（30ml） ×2', quantity: 2, goods: 1580, shippingFee: 80, discount: 100, total: 1560,
  coupon: '', cancelReason: '', ...over,
});

describe('訂單匯出', () => {
  it('CSV: BOM, one line per order, totals last; text Excel would run stays text', () => {
    const csv = ordersCsv([row(), row({ orderNo: '261217NJUHZG', receiverName: '=HYPERLINK("x")', quantity: 1, goods: 880, shippingFee: 0, discount: 0, total: 880 })]);
    expect(csv.startsWith('﻿訂單編號,下單時間,')).toBe(true);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines.length).toBe(4);
    expect(lines[1]).toContain('261217K7Q4M2,2026-12-17 01:30,已成立,銀行轉帳');
    expect(lines[2]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[3].startsWith('合計,2 筆,')).toBe(true);
    expect(lines[3]).toContain(',3,2460,80,100,2440,');
  });

  it('asks for the chosen range and filters, and says when nothing matched', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(AdminOrderExport);
    const c = f.componentInstance;
    c.from = '2026-12-01'; c.to = '2026-12-17'; c.payment = 'online'; c.status = 'paid';
    const done = c.download();
    const req = http.expectOne((r) => r.url.endsWith('/export?from=2026-12-01&to=2026-12-17&payment=online&status=paid'));
    req.flush({ items: [] });
    await done;
    expect(c.message()).toBe('這段期間沒有符合條件的訂單。');
    http.verify();
  });
});
