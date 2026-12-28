import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminMemberAnalysis } from './member-analysis';

describe('AdminMemberAnalysis', () => {
  it('shows the totals and each distribution; parts before their schema say so', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(AdminMemberAnalysis);
    TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/admin/member-analysis')).flush({
      asOf: '2026-12-28T04:00:00.000Z',
      totals: { members: 10, active: 9, buyers: 3, buyerRate: 30, newThisMonth: 3, lineBound: 4, lineReachable: 3 },
      registrations: { months: [{ month: '2026-11', count: 1 }, { month: '2026-12', count: 3 }], before: 6 },
      tiers: [{ key: 'white', label: '白鑽', count: 7, share: 70 }], sources: null, occupations: null,
      ages: [{ label: '20–29 歲', count: 3 }], birthMonths: [{ month: 1, count: 2 }],
      counties: { top: [{ label: '臺北市', count: 3 }], unknown: 7 },
      recency: [{ label: '30 天內', count: 1 }, { label: '尚未消費', count: 7 }], bySource: [],
    });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(Array.from(el.querySelectorAll('.tile strong')).map((t) => t.textContent!.trim())).toEqual(['10', '3', '3', '4']);
    expect(el.textContent).toContain('停權 1 位');
    expect(el.textContent).toContain('2026/12');
    expect(el.textContent).toContain('尚未套用 086');
    expect(el.textContent).toContain('7 位會員沒有儲存地址');
  });
});
