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
    (rows[0].querySelectorAll('button')[1] as HTMLButtonElement).click();
    const put = http.expectOne((r) => r.url.endsWith('/surveys/responses/9/follow-up'));
    expect(put.request.body).toEqual({ done: true });
    put.flush({ id: '9', followedUpAt: '2026-12-30T03:00:00.000Z' });
    f.detectChanges();
    expect(el.querySelectorAll('.low-table tbody tr').length).toBe(1);
    expect(el.querySelector('.low-count')!.textContent).toBe('1');
    expect(refresh).toHaveBeenCalledWith(true);
  });

  it('shows no panel when nothing is waiting or 089 is not applied', () => {
    const { f, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys')).flush({ items: [] });
    http.expectOne((r) => r.url.endsWith('/surveys/low-scores')).flush({ available: false, count: 0, items: [] });
    f.detectChanges();
    expect(el.querySelector('.low-panel')).toBeNull();
  });
});
