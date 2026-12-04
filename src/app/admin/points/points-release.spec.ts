import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AdminPointsRelease } from './points-release';

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

describe('points page (release)', () => {
  let h: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    h = TestBed.inject(HttpTestingController);
  });
  afterEach(() => h.verify());

  it('explains the fixed earn policy and has no campaign drafts or rule activation', () => {
    const f = TestBed.createComponent(AdminPointsRelease);
    f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('每 NT$1 累積 1 點');
    expect(text).toContain('第 8 天生效');
    expect(text).not.toContain('活動草稿');
    expect(text).not.toContain('準備啟用');
  });

  it('looks a member up by email and shows the points in plain words', async () => {
    const f = TestBed.createComponent(AdminPointsRelease), c = f.componentInstance;
    f.detectChanges();
    c.who = 'Member@Example.test';
    const done = c.lookup();
    h.expectOne((r) => r.url.endsWith('/users')).flush([{ id: 4, name: '王小美', email: 'member@example.test' }]);
    await flush();
    h.expectOne((r) => r.url.endsWith('/admin/points/members/4/reconciliation'))
      .flush({ ok: false, ledger: { pending: 300, available: 1700, debt: 0 }, issues: [{ code: 'LOTS_LEDGER_MISMATCH' }], expiredBacklog: 0 });
    await done; f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('王小美（會員 #4）');
    expect(text).toContain('1,700');
    expect(text).toContain('點數批次與紀錄不一致');
    (f.nativeElement.querySelector('.close-result') as HTMLButtonElement).click();
    f.detectChanges();
    expect(c.result()).toBeNull();
    expect(c.who).toBe('');
    expect(f.nativeElement.querySelector('.metrics')).toBeNull();
  });

  it('says so when no member has that email', async () => {
    const f = TestBed.createComponent(AdminPointsRelease), c = f.componentInstance;
    c.who = 'nobody@example.test';
    const done = c.lookup();
    h.expectOne((r) => r.url.endsWith('/users')).flush([]);
    await done;
    expect(c.error()).toContain('找不到');
  });
});
