import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MemberTierPage } from './tier-page';
import { mayGet, tierOf } from '../shared/member-tier';
import { thresholdProgress } from '../shared/promotion-announcements';

const summary = {
  available: true, tier: 'blue', name: '藍鑽會員', since: '2026-06-01T00:00:00.000Z', until: '2027-06-01T00:00:00.000Z', spend: 18000,
  next: { tier: 'red', name: '紅鑽會員', minSpend: 30000, missing: 12000 },
  tiers: [
    { tier: 'white', name: '白鑽會員', minSpend: 0, freeShippingMin: null },
    { tier: 'blue', name: '藍鑽會員', minSpend: 10000, freeShippingMin: 800 },
    { tier: 'red', name: '紅鑽會員', minSpend: 30000, freeShippingMin: 0 },
  ],
  history: [{ from: 'white', to: 'blue', reason: 'upgrade', at: '2026-06-01T00:00:00.000Z' }],
};

describe('MemberTierPage (084)', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] }));

  it('shows the tier, the review date, progress to the next tier and each tier\'s free shipping', () => {
    const f = TestBed.createComponent(MemberTierPage);
    TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/member/tier')).flush(summary);
    f.detectChanges();
    const text = (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('藍鑽會員');
    expect(text).toContain('等級保留至 2027/06/01');
    expect(text).toContain('近 12 個月消費 NT$ 18,000');
    expect(text).toContain('再消費 NT$ 12,000 即可升級為紅鑽會員');
    expect(f.componentInstance.percent()).toBe(60);
    expect(text).toContain('滿 NT$ 800 免運');
    expect(text).toContain('全館免運');
    expect(text).toContain('升級：白鑽會員 → 藍鑽會員');
  });

  it('says the tiers are coming before 084', () => {
    const f = TestBed.createComponent(MemberTierPage);
    TestBed.inject(HttpTestingController).expectOne((r) => r.url.endsWith('/member/tier')).flush({ available: false });
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).textContent).toContain('會員等級即將推出');
  });
});

describe('tier-limited offers (display only)', () => {
  it('a tier limit needs a member of that tier or higher', () => {
    expect(mayGet({ membersOnly: true, tier: 'blue' }, true, 'white')).toBe(false);
    expect(mayGet({ membersOnly: true, tier: 'blue' }, true, 'red')).toBe(true);
    expect(mayGet({ membersOnly: true, tier: 'red' }, true, 'blue')).toBe(false);
    expect(mayGet({ membersOnly: true, tier: 'blue' }, false, 'red')).toBe(false);
    expect(mayGet({ membersOnly: false }, false)).toBe(true);
    expect(tierOf({ role: 'member', tier: 'red' })).toBe('red');
    expect(tierOf({ role: 'guest', tier: 'red' })).toBe('white');
  });
  it('the cart\'s 滿額 hint leaves out tier-only thresholds the buyer cannot get', () => {
    const a = (id: string, minAmount: number, tier: 'blue' | null) => ({ id, name: 'P' + id, kind: 'threshold', membersOnly: !!tier, tier, bannerText: '', sideTitle: '', sideText: '', endsAt: '',
      threshold: { minAmount, discountAmount: 100, freeShipping: false } });
    const list = [a('1', 2000, null), a('2', 1000, 'blue')];
    expect(thresholdProgress(list, 500, true, 'white')!.next!.name).toBe('P1');
    expect(thresholdProgress(list, 500, true, 'blue')!.next!.name).toBe('P2');
  });
});
