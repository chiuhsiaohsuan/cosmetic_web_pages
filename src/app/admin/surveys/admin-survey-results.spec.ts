import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { AdminSurveyResults } from './admin-survey-results';

const report = {
  survey: { id: '1', title: '療程體驗問卷', status: 'open', triggerKind: 'service_session', audience: 'members' },
  totals: { responses: 3, viaInvitation: 2, viaLink: 1, members: 2, invited: 4, invitedAnswered: 2, responseRate: 50, rewarded: 1 },
  scoredQuestions: [{ id: '6', title: '整體滿意度', type: 'rating' }, { id: '7', title: '推薦意願', type: 'nps' }],
  byProduct: [{ id: '3', name: '水光', responses: 2, scores: [{ questionId: '6', average: 4, nps: null, answered: 2 }, { questionId: '7', average: 7.5, nps: 0, answered: 2 }] }],
  byResource: [{ id: '2', name: '小美', responses: 1, scores: [{ questionId: '6', average: 5, nps: null, answered: 1 }, { questionId: '7', average: 10, nps: 100, answered: 1 }] }],
  questions: [
    { id: '4', type: 'single', title: '從哪裡得知', hidden: false, answered: 3, options: [{ id: 'o1', label: '親友', hidden: false, count: 1 }, { id: 'other', label: '其他', hidden: false, count: 1 }],
      others: [{ text: '路過', submittedAt: '2026-12-26T10:00:00.000Z', member: '#7' }] },
    { id: '6', type: 'rating', title: '整體滿意度', hidden: false, answered: 3, average: 4, spread: [1, 2, 3, 4, 5].map((score) => ({ score, count: score >= 3 ? 1 : 0 })) },
    { id: '7', type: 'nps', title: '推薦意願', hidden: false, answered: 2, average: 7.5, nps: 0, promoters: 1, detractors: 1, spread: Array.from({ length: 11 }, (_, score) => ({ score, count: score === 5 || score === 10 ? 1 : 0 })) },
    { id: '8', type: 'textarea', title: '建議', hidden: true, answered: 1, texts: [{ text: '等太久', submittedAt: '2026-12-27T10:00:00.000Z', member: 'CY260006', productName: '水光' }] },
  ],
  filters: { products: [{ id: '3', name: '水光' }], resources: [{ id: '2', name: '小美' }] },
};

describe('AdminSurveyResults (088)', () => {
  it('shows totals, each question, the comparisons and the answers one by one', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(AdminSurveyResults);
    f.componentRef.setInput('surveyId', '1');
    f.detectChanges();
    const http = TestBed.inject(HttpTestingController), el = f.nativeElement as HTMLElement;
    http.expectOne((r) => r.url.endsWith('/surveys/1/report')).flush(report);
    f.detectChanges();
    expect(Array.from(el.querySelectorAll('.tile strong')).map((t) => t.textContent!.trim())).toEqual(['3 份', '50%', '2 份', '1 張']);
    const compare = Array.from(el.querySelectorAll('table.compare'));
    expect(compare.length).toBe(2);
    expect(compare[0].textContent).toContain('水光');
    expect(compare[1].querySelector('tbody tr')!.textContent).toContain('+100');
    expect(el.textContent).toContain('NPS 0');
    expect(el.querySelector('.off')!.textContent).toBe('已停用');
    expect(el.textContent).toContain('等太久');
    const c = f.componentInstance;
    c.productId = '3';
    c.custom();
    expect(http.expectOne((r) => r.url.endsWith('/surveys/1/report')).request.params.get('productId')).toBe('3');
    c.showResponses();
    const page = http.expectOne((r) => r.url.endsWith('/surveys/1/responses'));
    expect(page.request.params.get('page')).toBe('1');
    page.flush({ page: 1, more: false, items: [{ id: '3', via: 'link', member: '未登入', productName: null, resourceName: null, submittedAt: '2026-12-27T10:00:00.000Z', rewarded: false,
      answers: { '4': { choice: 'other', other: '路過' }, '6': 4, '7': 10 } }] });
    f.detectChanges();
    const cells = Array.from(el.querySelectorAll('.responses tbody td')).map((t) => t.textContent!.trim());
    expect(cells).toContain('其他：路過');
    expect(cells).toContain('4 / 5');
    expect(cells).toContain('10 / 10');
  });

  it('marks 低分 answers, filters to them and records 標示已處理 (089)', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(AdminSurveyResults);
    f.componentRef.setInput('surveyId', '1');
    f.detectChanges();
    const http = TestBed.inject(HttpTestingController), el = f.nativeElement as HTMLElement, c = f.componentInstance;
    http.expectOne((r) => r.url.endsWith('/surveys/1/report')).flush(report);
    c.showResponses();
    const row = { id: '9', via: 'invitation', member: 'CY260006', productName: '水光', resourceName: null, submittedAt: '2026-12-29T02:00:00.000Z', rewarded: false,
      answers: { '6': 2, '7': 9 }, lowScore: true, followedUpAt: null };
    http.expectOne((r) => r.url.endsWith('/surveys/1/responses')).flush({ page: 1, more: false, lowReady: true, items: [row] });
    f.detectChanges();
    expect(el.querySelector('.low-badge')!.textContent).toBe('低分');
    expect(Array.from(el.querySelectorAll('td.low-ans')).map((t) => t.textContent!.trim())).toEqual(['2 / 5']);
    (el.querySelector('.only-low input') as HTMLInputElement).click();
    f.detectChanges();
    const filtered = http.expectOne((r) => r.url.endsWith('/surveys/1/responses'));
    expect(filtered.request.params.get('low')).toBe('1');
    filtered.flush({ page: 1, more: false, lowReady: true, items: [row] });
    f.detectChanges();
    (Array.from(el.querySelectorAll('.follow button')).find((b) => b.textContent!.includes('標示已處理')) as HTMLButtonElement).click();
    const put = http.expectOne((r) => r.url.endsWith('/surveys/responses/9/follow-up'));
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual({ done: true });
    put.flush({ id: '9', followedUpAt: '2026-12-30T03:00:00.000Z' });
    f.detectChanges();
    expect(el.querySelector('.follow')!.textContent).toContain('已處理 2026/12/30 11:00');
    expect(el.querySelector('.follow button')!.textContent).toContain('改回待處理');
  });

  it('hides the 低分 column before 089', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const f = TestBed.createComponent(AdminSurveyResults);
    f.componentRef.setInput('surveyId', '1');
    f.detectChanges();
    const http = TestBed.inject(HttpTestingController), el = f.nativeElement as HTMLElement;
    http.expectOne((r) => r.url.endsWith('/surveys/1/report')).flush(report);
    f.componentInstance.showResponses();
    http.expectOne((r) => r.url.endsWith('/surveys/1/responses')).flush({ page: 1, more: false, lowReady: false, items: [] });
    f.detectChanges();
    expect(el.querySelector('.only-low')).toBeNull();
    expect(el.textContent).not.toContain('低分處理');
  });
});
