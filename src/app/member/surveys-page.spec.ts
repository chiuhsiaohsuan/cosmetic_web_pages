import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { MemberSurveys } from './surveys-page';

describe('MemberSurveys (088)', () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(MemberSurveys);
    return { f, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement };
  }
  it('lists the open invitations, each opening its own link', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/member/surveys')).flush({ available: true, answered: 1, pending: [
      { token: 'a'.repeat(32), title: '療程體驗問卷', productName: '水光', sessionNo: 2, sessionsTotal: 6, invitedAt: '2026-12-27T13:00:00.000Z', expiresAt: '2027-01-26T13:00:00.000Z', reward: true },
      { token: 'b'.repeat(32), title: '年度滿意度調查', productName: null, sessionNo: null, sessionsTotal: null, invitedAt: null, expiresAt: '2027-01-10T00:00:00.000Z', reward: false },
    ] });
    f.detectChanges();
    const cards = Array.from(el.querySelectorAll('li.card'));
    expect(cards.length).toBe(2);
    expect(cards[0].textContent).toContain('水光・第 2 / 6 堂');
    expect(cards[0].textContent).toContain('2027/01/26 前填寫');
    expect(cards[0].querySelector('.gift')).not.toBeNull();
    expect(cards[1].querySelector('.about')).toBeNull();
    expect(cards[0].querySelector('a')!.getAttribute('href')).toBe('/survey/i/' + 'a'.repeat(32));
  });
  it('nothing to answer, and before 088', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/member/surveys')).flush({ available: true, pending: [], answered: 3 });
    f.detectChanges();
    expect(el.textContent).toContain('您已填寫 3 份問卷');
    TestBed.resetTestingModule();
    const g = setup();
    g.http.expectOne((r) => r.url.endsWith('/member/surveys')).flush({ available: false, pending: [], answered: 0 });
    g.f.detectChanges();
    expect(g.el.textContent).toContain('問卷即將推出');
  });
});
