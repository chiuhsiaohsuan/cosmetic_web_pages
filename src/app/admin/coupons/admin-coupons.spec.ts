import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { vi } from 'vitest';
import { AdminCoupons } from './admin-coupons';
import { AdminCoupon } from '../../services/coupons';
import { dialogs } from '../../shared/dialog';

const coupon = (over: Partial<AdminCoupon> = {}): AdminCoupon => ({
  id: '1', name: '聖誕折 100', campaignTag: '', kind: 'code', code: 'XMAS2026', autoIssue: 'none', audience: 'all', discountType: 'amount',
  amountOff: 100, percentOff: null, maxDiscount: null, minAmount: null, validDays: null, totalLimit: null, perBuyerLimit: 1,
  startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z', isEnabled: true, version: '4', used: 0, issued: 0,
  orders: 0, discountTotal: 0, salesTotal: 0, ...over,
});

describe('後台 › 優惠券: 活動標籤與刪除', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [AdminCoupons], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  function open(items: AdminCoupon[]) {
    const f = TestBed.createComponent(AdminCoupons);
    http.expectOne((r) => r.method === 'GET' && r.url.endsWith('/admin/coupons')).flush({ items });
    f.detectChanges();
    return f;
  }

  it('rows show their tag and the tag filters the list; the editor sends the tag', async () => {
    const f = open([coupon({ campaignTag: '聖誕優惠' }), coupon({ id: '2', name: '生日禮', kind: 'member', code: null, autoIssue: 'birthday', validDays: 30, campaignTag: '會員禮' }), coupon({ id: '3', code: 'OPEN2026' })]);
    const c = f.componentInstance;
    expect(f.nativeElement.querySelectorAll('.campaign-tag').length).toBe(2);
    // The editor also suggests the tags used on 行銷活動.
    http.expectOne((r) => r.url.endsWith('/admin/promotions/campaign-tags')).flush({ items: ['開幕慶'] });
    expect(c.suggestedTags()).toContain('開幕慶');
    expect(c.suggestedTags()).toContain('會員禮');
    c.tagFilter.set('會員禮'); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.coupon-table tbody tr').length).toBe(1);
    expect(c.count('all')).toBe(1);
    c.startEdit(coupon({ campaignTag: '聖誕優惠' }));
    c.draft.campaignTag = ' 開幕慶 ';
    const saving = c.save();
    const req = http.expectOne((r) => r.method === 'PUT');
    expect(req.request.body.campaignTag).toBe('開幕慶');
    req.flush({ id: '1' });
    await saving;
  });

  it('only a switched-off coupon can be deleted, after asking; a code is never reused', async () => {
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(false);
    const off = coupon({ id: '2', isEnabled: false });
    const f = open([coupon(), off]);
    const rows = f.nativeElement.querySelectorAll('.coupon-table tbody tr');
    expect(rows[0].textContent).not.toContain('刪除');
    expect(rows[1].textContent).toContain('刪除');
    const c = f.componentInstance;
    await c.remove(coupon());
    expect(confirm).not.toHaveBeenCalled();
    await c.remove(off);
    expect(confirm.mock.calls[0][0]).toContain('XMAS2026 也不能再用');
    http.expectNone((r) => r.method === 'DELETE');
    confirm.mockResolvedValue(true);
    const removing = c.remove(off);
    await Promise.resolve();
    const req = http.expectOne((r) => r.method === 'DELETE');
    expect(req.request.url).toMatch(/\/admin\/coupons\/2$/);
    expect(req.request.params.get('version')).toBe('4');
    req.flush({ deleted: true });
    await removing;
    expect(c.message()).toContain('已刪除');
  });
});
