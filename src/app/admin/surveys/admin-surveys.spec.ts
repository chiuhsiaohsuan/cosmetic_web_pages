import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { AdminSurveys } from './admin-surveys';
import { AdminTodos } from '../admin-todos';

describe('AdminSurveys 低分回覆待處理 (089)', () => {
  function setup() {
    const refresh = vi.fn(() => Promise.resolve());
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: AdminTodos, useValue: { refresh } }] });
    const f = TestBed.createComponent(AdminSurveys);
    return { f, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement, refresh };
  }

  it('lists the 低分 answers not yet followed up and marks one 已處理', () => {
    const { f, http, el, refresh } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys')).flush({ items: [] });
    http.expectOne((r) => r.url.endsWith('/surveys/low-scores')).flush({ available: true, count: 2, items: [
      { id: '9', surveyId: '1', surveyTitle: '療程體驗問卷', member: 'CY260006', productName: '水光', resourceName: '小美', submittedAt: '2026-12-29T02:00:00.000Z', low: ['整體滿意度：2 / 5 顆星'] },
      { id: '8', surveyId: '1', surveyTitle: '療程體驗問卷', member: '未登入', productName: null, resourceName: null, submittedAt: '2026-12-28T02:00:00.000Z', low: ['推薦意願：3 / 10 分'] },
    ] });
    f.detectChanges();
    expect(el.querySelector('.low-count')!.textContent).toBe('2');
    const rows = el.querySelectorAll('.low-table tbody tr');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('2026/12/29 10:00');
    expect(rows[0].textContent).toContain('整體滿意度：2 / 5 顆星');
    expect(rows[1].textContent).toContain('－');
    const nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    (rows[0].querySelectorAll('button')[0] as HTMLButtonElement).click();
    expect(nav).toHaveBeenCalledWith(['/admin/surveys', '1'], { queryParams: { tab: 'results' } });
    const note = rows[0].querySelector('.follow-note') as HTMLInputElement;
    note.value = '  已電話聯繫 '; note.dispatchEvent(new Event('input'));
    (rows[0].querySelectorAll('button')[1] as HTMLButtonElement).click();
    const put = http.expectOne((r) => r.url.endsWith('/surveys/responses/9/follow-up'));
    expect(put.request.body).toEqual({ done: true, note: '已電話聯繫' });
    put.flush({ id: '9', followedUpAt: '2026-12-30T03:00:00.000Z' });
    f.detectChanges();
    expect(el.querySelectorAll('.low-table tbody tr').length).toBe(1);
    expect(el.querySelector('.low-count')!.textContent).toBe('1');
    expect(refresh).toHaveBeenCalledWith(true);
    http.match((r) => r.url.endsWith('/surveys/staff-scores'));
  });

  it('服務人員評分 (近 90 天): one row per 服務人員 with 平均星級, NPS, 低分 and 待處理', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys')).flush({ items: [] });
    http.expectOne((r) => r.url.endsWith('/surveys/low-scores')).flush({ available: true, count: 0, items: [] });
    http.expectOne((r) => r.url.endsWith('/surveys/staff-scores')).flush({ available: true, days: 90, items: [
      { id: '2', name: '小美', responses: 3, rating: 3.67, ratings: 3, nps: 100, npsAnswers: 2, low: 1, open: 1 },
      { id: '3', name: '阿芳', responses: 1, rating: null, ratings: 0, nps: null, npsAnswers: 0, low: 0, open: 0 }] });
    f.detectChanges();
    expect(el.querySelector('#staff-title')!.textContent).toContain('近 90 天');
    const rows = el.querySelectorAll('.staff-table tbody tr');
    expect(Array.from(rows[0].querySelectorAll('td')).map((td) => td.textContent!.trim())).toEqual(['小美', '3', '3.7 / 5', '100', '1', '1']);
    expect(rows[1].textContent).toContain('－');
  });

  it('shows no panel when nothing is waiting or 089 is not applied', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys')).flush({ items: [] });
    http.expectOne((r) => r.url.endsWith('/surveys/low-scores')).flush({ available: false, count: 0, items: [] });
    f.detectChanges();
    expect(el.querySelector('.low-panel')).toBeNull();
  });
});
