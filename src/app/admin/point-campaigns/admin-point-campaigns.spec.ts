import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { AdminPointCampaigns } from './admin-point-campaigns';

const row = (over = {}) => ({ id: '3', name: '年終回饋', campaignTag: '年終', autoIssue: 'none', points: 300, startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2099-01-31T15:59:59.000Z', noEnd: false, isEnabled: true, version: '2', granted: 4, grantedPoints: 1200, ...over });

describe('AdminPointCampaigns (094)', () => {
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  beforeAll(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
  });
  afterAll(() => {
    for (const [name, d] of [['showModal', showModal], ['close', close]] as const) {
      if (d) Object.defineProperty(HTMLDialogElement.prototype, name, d); else delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>)[name];
    }
  });
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(AdminPointCampaigns);
    const http = TestBed.inject(HttpTestingController);
    http.match((r) => r.url.includes('campaign-tags')).forEach((r) => r.flush({ items: [] }));
    return { f, c: f.componentInstance, http, el: f.nativeElement as HTMLElement };
  }
  afterEach(() => vi.restoreAllMocks());

  it('lists campaigns with points, way of giving, period and grants; 發放 only for a running 手動發放', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/admin/point-campaigns')).flush({ ready: true, items: [
      row(), row({ id: '4', name: '推薦送點', autoIssue: 'referral_reward', campaignTag: '', granted: 0, grantedPoints: 0 }),
      row({ id: '5', name: '舊活動', isEnabled: false }),
    ] });
    f.detectChanges();
    const rows = Array.from(el.querySelectorAll('tbody tr'));
    expect(rows[0].textContent).toContain('年終回饋');
    expect(rows[0].textContent).toContain('300 點');
    expect(rows[0].textContent).toContain('手動發放');
    expect(rows[0].textContent).toContain('4 次');
    expect(rows[0].textContent).toContain('共 1,200 點');
    expect(rows[1].textContent).toContain('推薦好友・推薦人');
    const ops = (i: number) => Array.from(rows[i].querySelectorAll('.ops button')).map((b) => b.textContent!.trim());
    expect(ops(0)).toEqual(['編輯', '發放', '紀錄', '停用']);
    expect(ops(1)).toEqual(['編輯', '紀錄', '停用']);
    expect(ops(2)).toEqual(['編輯', '發放', '紀錄', '啟用', '刪除']);
    expect((rows[2].querySelectorAll('.ops button')[1] as HTMLButtonElement).disabled).toBe(true);
  });

  it('creates a campaign with Taipei times; the way of giving explains itself; errors from the server are shown', async () => {
    const { f, c, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/admin/point-campaigns')).flush({ ready: true, items: [] });
    f.detectChanges();
    c.startCreate();
    Object.assign(c.draft, { name: '推薦好友送 300 點', autoIssue: 'referral_reward', points: 300, starts: '2027-01-01T00:00', ends: '2027-12-31T23:59' });
    f.detectChanges();
    expect(el.querySelector('dialog .hint')!.textContent).toContain('第一筆訂單完成後，發給推薦人');
    const saving = c.save();
    const post = http.expectOne((r) => r.method === 'POST');
    expect(post.request.body).toEqual({ name: '推薦好友送 300 點', campaignTag: '', autoIssue: 'referral_reward', points: 300, isEnabled: true,
      startsAt: '2026-12-31T16:00:00.000Z', endsAt: '2027-12-31T15:59:00.000Z' });
    post.flush({ message: '同一期間已有啟用中的推薦好友・推薦人點數活動「舊的」，請先停用或錯開期間' }, { status: 409, statusText: 'Conflict' });
    await saving;
    expect(c.formError()).toContain('同一期間已有');
    c.draft.points = 0;
    await c.save();
    expect(c.formError()).toBe('贈送點數請填 1～100,000 的整數');
  });

  it('發放 by e-mail shows who got it; 紀錄 lists the grants', async () => {
    const { f, c, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/admin/point-campaigns')).flush({ ready: true, items: [row()] });
    f.detectChanges();
    c.startIssue(c.rows()[0]);
    c.emails = 'a@example.test\nnobody@example.test';
    const issuing = c.issue();
    const post = http.expectOne((r) => r.url.endsWith('/admin/point-campaigns/3/issue'));
    expect(post.request.body).toEqual({ emails: 'a@example.test\nnobody@example.test' });
    post.flush({ given: 1, already: 0, notFound: ['nobody@example.test'] });
    await issuing;
    http.expectOne((r) => r.url.endsWith('/admin/point-campaigns')).flush({ ready: true, items: [row()] });
    f.detectChanges();
    expect(el.querySelector('dialog .notice.success')!.textContent).toContain('已發給 1 位會員');
    expect(el.querySelector('dialog .notice.warn')!.textContent).toContain('nobody@example.test');
    c.closeIssue();
    c.showGrants(c.rows()[0]);
    http.expectOne((r) => r.url.includes('/admin/point-campaigns/3/grants')).flush({ page: 1, more: false, granted: 4, grantedPoints: 1200,
      items: [{ source: 'manual', points: 300, createdAt: '2026-12-31T04:00:00.000Z', email: 'a@example.test', name: '小美' }] });
    f.detectChanges();
    expect(el.querySelector('#point-grants-title')!.textContent).toContain('年終回饋');
    expect(el.querySelector('.price-table tbody')!.textContent).toContain('小美');
    expect(el.querySelector('.price-table tbody')!.textContent).toContain('手動發放');
  });

  it('before 094: says the database is old and cannot create', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/admin/point-campaigns')).flush({ ready: false, items: [] });
    f.detectChanges();
    expect(el.querySelector('.notice.warn')!.textContent).toContain('094');
    expect((el.querySelector('.admin-action-create') as HTMLButtonElement).disabled).toBe(true);
  });
});
