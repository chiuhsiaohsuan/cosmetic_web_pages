import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MemberNoShowPanel } from './member-no-show-panel';

describe('MemberNoShowPanel', () => {
  async function render(body: object, status = 200) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(MemberNoShowPanel);
    f.componentRef.setInput('userId', '6');
    f.detectChanges();
    const req = TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/commerce/admin/members/6/no-shows'));
    if (status === 200) req.flush(body); else req.flush(body, { status, statusText: 'x' });
    await f.whenStable();
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  }
  it('shows the count, deducted / not, and the latest date', async () => {
    const el = await render({ summary: { total: 3, deducted: 1, lastAt: '2026-12-30T06:00:00.000Z' } });
    expect(el.textContent).toContain('療程未到');
    expect(el.textContent).toContain('共 3 次');
    expect(el.textContent).toContain('扣堂 1 次 / 未扣堂 2 次');
    expect(el.textContent).toContain('2026/12/30');
  });
  it('says there is none; stays hidden before 093', async () => {
    expect((await render({ summary: { total: 0, deducted: 0, lastAt: null } })).textContent).toContain('沒有未到紀錄');
    TestBed.resetTestingModule();
    expect((await render({ summary: null })).querySelector('.ns-panel')).toBeNull();
  });
});
