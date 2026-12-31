import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Location } from '@angular/common';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { SurveyFill } from './survey-fill';
import { answersPayload, blankAnswers, missingRequired } from './survey-types';

const questions = [
  { id: '1', type: 'section', title: '個人資料' },
  { id: '2', type: 'text', title: '姓名', required: true, config: { format: 'plain' } },
  { id: '4', type: 'single', title: '從哪裡得知', required: true, config: { options: [{ id: 'o1', label: '親友' }, { id: 'o3', label: 'IG' }], allowOther: true } },
  { id: '5', type: 'multi', title: '有興趣的主題', config: { options: [{ id: 'o1', label: '保濕' }, { id: 'o2', label: '美白' }], allowOther: false } },
  { id: '6', type: 'rating', title: '整體滿意度', required: true, config: { low: '不滿意', high: '滿意' } },
  { id: '7', type: 'nps', title: '推薦意願', config: {} },
] as const;
const form = (over = {}) => ({ state: 'open', title: '講座回饋', intro: '謝謝參加', thanks: '謝謝您！', audience: 'anyone', about: null, expiresAt: null,
  reward: { name: '感謝券', needsLogin: true }, questions, ...over });

describe('SurveyFill (088)', () => {
  function setup(params: Record<string, string>) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap(params) } } }] });
    const f = TestBed.createComponent(SurveyFill);
    return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement };
  }
  it('answers helpers: blanks, payload without empty answers, the first required one missing', () => {
    const qs = questions as unknown as Parameters<typeof blankAnswers>[0];
    const a = blankAnswers(qs);
    expect(a).toEqual({ '2': '', '4': { choice: null, other: '' }, '5': { choices: [], other: '' }, '6': null, '7': null });
    expect(missingRequired(qs, a)!.title).toBe('姓名');
    a['2'] = ' 小美 '; a['4'] = { choice: 'other', other: ' 路過 ' }; a['6'] = 4;
    expect(missingRequired(qs, a)).toBeNull();
    expect(answersPayload(qs, a)).toEqual({ '2': '小美', '4': { choice: 'other', other: '路過' }, '6': 4 });
  });
  it('公開連結: shows every question, asks for the required ones, sends once and thanks', () => {
    const { f, c, http, el } = setup({ code: 'Abc123Def456' });
    http.expectOne((r) => r.url.endsWith('/surveys/p/Abc123Def456')).flush(form());
    f.detectChanges();
    expect(el.querySelector('h1')!.textContent).toBe('講座回饋');
    expect(el.querySelector('.reward')!.textContent).toContain('登入會員後填寫，完成可獲得「感謝券」');
    expect(el.querySelectorAll('fieldset.q').length).toBe(5);
    expect(el.querySelectorAll('.star').length).toBe(5);
    expect(el.querySelectorAll('.pill').length).toBe(11);
    c.send();
    f.detectChanges();
    http.expectNone((r) => r.method === 'POST');
    expect(c.error()).toBe('請回答「姓名」');
    expect(el.querySelector('#q-2')!.classList).toContain('invalid');
    // The site-wide form guard blocks forms holding aria-invalid fields; this form shows its own messages, so it opts out
    // (otherwise a second 送出 after fixing the answer would never fire).
    expect(el.querySelector<HTMLFormElement>('form')!.dataset['formGuard']).toBe('custom');
    c.answers['2'] = '小美'; c.answers['4'] = { choice: 'o3' }; c.answers['6'] = 5; c.answers['7'] = 9;
    c.send();
    const post = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/surveys/p/Abc123Def456'));
    expect(post.request.body).toEqual({ answers: { '2': '小美', '4': { choice: 'o3' }, '6': 5, '7': 9 } });
    post.flush({ submitted: true, thanks: '謝謝您！', reward: null });
    f.detectChanges();
    expect(el.querySelector('.thanks')!.textContent).toContain('謝謝您！');
    expect(el.querySelector('form')).toBeNull();
  });
  it('邀請連結: the server\'s question error is shown on that question; answered / login states', () => {
    const { f, c, http, el } = setup({ token: 'a'.repeat(32) });
    http.expectOne((r) => r.url.endsWith('/surveys/i/' + 'a'.repeat(32))).flush(form({ about: { productName: '水光', sessionNo: 2, sessionsTotal: 6 }, reward: { name: '感謝券', needsLogin: false } }));
    f.detectChanges();
    expect(el.querySelector('.about')!.textContent).toContain('水光・第 2 / 6 堂');
    expect(el.querySelector('.reward')!.textContent).toContain('填寫完成可獲得「感謝券」');
    c.answers['2'] = '小美'; c.answers['4'] = { choice: 'o1' }; c.answers['6'] = 5;
    c.send();
    http.expectOne((r) => r.method === 'POST').flush({ code: 'SURVEY_ANSWER_INVALID', message: '「姓名」最多 200 字', questionId: '2' }, { status: 400, statusText: 'Bad Request' });
    f.detectChanges();
    expect(el.querySelector('#q-2 .q-error')!.textContent).toContain('最多 200 字');
    c.send();
    http.expectOne((r) => r.method === 'POST').flush({ code: 'SURVEY_ALREADY_SUBMITTED', message: '已填寫' }, { status: 409, statusText: 'Conflict' });
    f.detectChanges();
    expect(el.textContent).toContain('這份問卷已經填寫過了');
  });
  it('members-only link without signing in asks to log in; an unknown link says so', () => {
    const a = setup({ code: 'Abc123Def456' });
    a.http.expectOne(() => true).flush(form({ state: 'login', questions: [] }));
    a.f.detectChanges();
    expect(a.el.querySelector('a.button')!.getAttribute('href')).toContain('/login');
    TestBed.resetTestingModule();
    const b = setup({ code: 'nope' });
    b.http.expectOne(() => true).flush({ message: 'x' }, { status: 404, statusText: 'Not Found' });
    b.f.detectChanges();
    expect(b.el.textContent).toContain('找不到這份問卷');
  });

  it('‹ 返回 goes back to the previous page, or home when opened directly; points rewards are told on the page and after sending', () => {
    const { f, c, http, el } = setup({ code: 'Abc123Def456' });
    http.expectOne(() => true).flush(form({ reward: { name: '感謝券', points: 1200, needsLogin: false } }));
    f.detectChanges();
    expect(el.querySelector('.reward')!.textContent).toContain('填寫完成可獲得「感謝券」與 1,200 點');
    const loc = TestBed.inject(Location), router = TestBed.inject(Router);
    const back = vi.spyOn(loc, 'back').mockImplementation(() => undefined), go = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    vi.spyOn(history, 'state', 'get').mockReturnValue({ navigationId: 3 });
    (el.querySelector('button.back') as HTMLButtonElement).click();
    expect(back).toHaveBeenCalled();
    vi.spyOn(history, 'state', 'get').mockReturnValue(null);
    c.back();
    expect(go).toHaveBeenCalledWith('/');
    c.answers['2'] = '小美'; c.answers['4'] = { choice: 'o3' }; c.answers['6'] = 5; c.answers['7'] = 9;
    c.send();
    http.expectOne((r) => r.method === 'POST').flush({ submitted: true, thanks: null, reward: { name: null, points: 1200 } });
    f.detectChanges();
    expect(el.querySelector('.thanks')!.textContent).toContain('已送出 1,200 點到您的會員帳號');
    expect(el.querySelector('.thanks')!.textContent).not.toContain('我的優惠券');
    vi.restoreAllMocks();
  });
});
