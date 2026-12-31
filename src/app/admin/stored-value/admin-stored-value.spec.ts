import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminStoredValue } from './admin-stored-value';
import { dialogs } from '../../shared/dialog';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('後台 › 儲值金 (091)', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(AdminStoredValue);
    return { f, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement };
  }
  const plan = { id: '1', name: '儲值 3,000 送 300', payAmount: 3000, bonusAmount: 300, active: true, sortOrder: 1, version: '2' };
  async function loaded() {
    const s = setup();
    await tick();
    s.http.expectOne((r) => r.url.endsWith('/admin/stored-value/plans')).flush({ available: true, items: [plan] });
    await tick();
    s.http.expectOne((r) => r.url.endsWith('/admin/stored-value/accounts')).flush({ available: true, totals: { principal: 9100, bonus: 1400, members: 1 },
      items: [{ userId: '6', memberNo: 'CY260002', name: '演練會員', principal: 9100, bonus: 1400, total: 10500, updatedAt: '2026-12-30T03:00:00.000Z' }] });
    await tick(); s.f.detectChanges();
    return s;
  }

  it('lists the plans and the members with a balance; a plan is added with whole amounts', async () => {
    const { f, http, el } = await loaded();
    const tables = el.querySelectorAll('.sv-table');
    expect(tables[0].textContent).toContain('儲值 3,000 送 300');
    expect(tables[0].textContent).toContain('NT$ 3,300');
    expect(tables[1].textContent).toContain('CY260002');
    expect(tables[1].textContent).toContain('NT$ 10,500');
    expect(el.textContent).toContain('1 位會員有餘額・本金合計 NT$ 9,100・贈送金合計 NT$ 1,400');
    const c = f.componentInstance;
    c.planForm = { id: null, name: '儲值 10,000 送 1,500', payAmount: '10000', bonusAmount: '20000', sortOrder: '2', active: true, version: '', startDate: '', endDate: '' };
    await c.savePlan();
    expect(c.error()).toBe('加贈金額須為整數，且不可超過儲值金額');
    c.planForm.bonusAmount = '1500';
    void c.savePlan();
    const post = http.expectOne((r) => r.url.endsWith('/admin/stored-value/plans') && r.method === 'POST');
    expect(post.request.body).toEqual({ name: '儲值 10,000 送 1,500', payAmount: 10000, bonusAmount: 1500, sortOrder: 2, active: true, startDate: null, endDate: null });
    post.flush({ id: '2' });
    await tick();
    http.expectOne((r) => r.url.endsWith('/admin/stored-value/plans') && r.method === 'GET').flush({ available: true, items: [plan] });
    await tick();
    expect(c.message()).toBe('已新增方案');
  });

  it('門市儲值 with a plan and 退還儲值金 ask first and send what the admin confirmed', async () => {
    const { f, http, el } = await loaded();
    const confirm = vi.spyOn(dialogs, 'confirm').mockResolvedValue(true);
    f.componentInstance.open('6');
    http.expectOne((r) => r.url.endsWith('/admin/stored-value/accounts/6')).flush({ userId: '6', memberNo: 'CY260002', name: '演練會員', principal: 9100, bonus: 1400, total: 10500, entries: [], topups: [] });
    await tick(); f.detectChanges();
    expect(el.querySelector('.sv-detail')!.textContent).toContain('退還剩餘本金 NT$ 9,100');
    const c = f.componentInstance;
    c.topupPlan = '1'; c.topupNote = '現金';
    void c.shopTopup(c.detail()!);
    await tick();
    expect(confirm.mock.calls[0][0]).toContain('入帳本金 NT$ 3,000、贈送金 NT$ 300');
    const t = http.expectOne((r) => r.url.endsWith('/accounts/6/topup'));
    expect(t.request.body).toEqual({ planId: 1, note: '現金' });
    expect(t.request.headers.get('Idempotency-Key')).toBeTruthy();
    t.flush({ topupId: '9', balance: { principal: 12100, bonus: 1700, total: 13800 } });
    await tick();
    http.expectOne((r) => r.url.endsWith('/admin/stored-value/accounts/6')).flush({ userId: '6', memberNo: 'CY260002', name: '演練會員', principal: 12100, bonus: 1700, total: 13800, entries: [], topups: [] });
    await tick();
    http.expectOne((r) => r.url.endsWith('/admin/stored-value/accounts')).flush({ available: true, items: [] });
    await tick();
    await c.withdraw(c.detail()!);
    expect(c.error()).toBe('請填寫退款方式，例如「已轉帳退還」');
    c.withdrawNote = '已轉帳退還';
    void c.withdraw(c.detail()!);
    await tick();
    expect(confirm.mock.calls[1][0]).toContain('退還本金 NT$ 12,100，贈送金 NT$ 1,700 作廢');
    const w = http.expectOne((r) => r.url.endsWith('/accounts/6/withdraw'));
    expect(w.request.body).toEqual({ note: '已轉帳退還', expectedPrincipal: 12100, expectedBonus: 1700 });
    confirm.mockRestore();
  });

  it('before 091 the page says so', async () => {
    const { f, http, el } = setup();
    await tick();
    http.expectOne((r) => r.url.endsWith('/admin/stored-value/plans')).flush({ available: false, items: [] });
    await tick(); f.detectChanges();
    expect(el.textContent).toContain('資料庫尚未套用 091');
  });
});
