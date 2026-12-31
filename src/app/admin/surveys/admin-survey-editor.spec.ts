import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { AdminSurveyEditor } from './admin-survey-editor';
import { AdminSurveys } from './admin-surveys';

const survey = (over = {}) => ({ id: '5', builtIn: false, title: '講座回饋', intro: null, thanks: null, status: 'draft', audience: 'anyone', publicCode: 'Abc123Def456',
  triggerKind: 'none', triggerScope: 'all', delayHours: 3, openDays: 30, linePush: false, rewardCouponId: null, onePerMember: true, version: '2', triggerProducts: [],
  responses: 0, questions: [
    { id: '4', type: 'single', title: '從哪裡得知', help: null, required: true, hidden: false, config: { options: [{ id: 'o1', label: '親友' }, { id: 'o2', label: 'IG' }], allowOther: false } },
    { id: '6', type: 'rating', title: '整體滿意度', help: null, required: true, hidden: false, config: { low: null, high: null } },
    { id: '9', type: 'text', title: '舊題目', help: null, required: false, hidden: true, config: { format: 'plain' } },
  ], ...over });
const options = { treatments: [{ id: '3', name: '水光', active: true }], goods: [{ id: '8', name: '保濕精華', active: true }], coupons: [{ id: '7', name: '感謝券', validDays: 30 }] };

describe('AdminSurveyEditor (088)', () => {
  function setup(tab?: string) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: '5' }), queryParamMap: convertToParamMap(tab ? { tab } : {}) } } }] });
    const f = TestBed.createComponent(AdminSurveyEditor);
    return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController), el: f.nativeElement as HTMLElement };
  }
  afterEach(() => vi.restoreAllMocks());

  it('adds questions from the panel after the selected one, edits options and saves everything with the version', () => {
    const { f, c, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey(), options });
    f.detectChanges();
    expect(el.querySelectorAll('.q-card').length).toBe(2);
    expect(el.querySelector('.hidden-list summary')!.textContent).toContain('已停用的題目（1）');
    expect(Array.from(el.querySelectorAll('.palette button.type')).map((b) => b.textContent!.trim().slice(1))).toContain('星級評分');
    c.selected.set(c.questions()[0].key);
    c.add('multi');
    expect(c.questions().map((q) => q.type)).toEqual(['single', 'multi', 'rating']);
    expect(c.dirty()).toBe(true);
    const multi = c.questions()[1];
    multi.title = '有興趣的主題';
    c.addOption(multi);
    c.removeOption(multi, 0); // a new option: really removed
    c.move(c.questions()[2], -1);
    c.save();
    const put = http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/surveys/5'));
    expect(put.request.body.expectedVersion).toBe('2');
    expect(put.request.body.questions.map((q: { id: string | null; type: string }) => [q.id, q.type])).toEqual([['4', 'single'], ['6', 'rating'], [null, 'multi']]);
    expect(put.request.body.questions[2]).toEqual({ id: null, type: 'multi', title: '有興趣的主題', help: null, required: false,
      config: { options: [{ label: '選項 2' }, { label: '選項 3' }], allowOther: false } });
    put.flush({ survey: survey({ version: '3' }), options });
    expect(c.dirty()).toBe(false);
    expect(c.message()).toBe('已儲存問卷');
  });

  it('with answers in: the type is locked, a removed option is kept hidden, a removed question asks first', () => {
    const { f, c, http } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey({ responses: 4, status: 'open' }), options });
    f.detectChanges();
    const single = c.questions()[0];
    expect(c.typeLocked(single)).toBe(true);
    c.removeOption(single, 1);
    expect(single.config!.options![1]).toEqual({ id: 'o2', label: 'IG', hidden: true });
    expect(c.visibleOptions(single)).toBe(1);
    c.restoreOption(single, 1);
    expect(single.config!.options![1].hidden).toBe(false);
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    c.remove(single);
    expect(ask.mock.calls[0][0]).toContain('改為「已停用」');
    expect(c.questions().length).toBe(2);
    c.restoreQuestion(c.hiddenQuestions()[0]);
    expect(c.questions().map((q) => q.id)).toEqual(['4', '6', '9']);
  });

  it('設定與發送: 自動發送 for chosen treatments, the reward coupon, the public link; counting and sending to members', () => {
    const { f, c, http, el } = setup('send');
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey({ status: 'open', linePush: true }), options });
    f.detectChanges();
    expect((el.querySelector('.link-row input') as HTMLInputElement).value).toBe(location.origin + '/survey/Abc123Def456');
    expect((el.querySelector('img.qr') as HTMLImageElement).src).toMatch(/^data:image\/svg\+xml/);
    c.draft.triggerKind = 'service_session'; c.triggerChanged();
    c.draft.triggerScope = 'products';
    expect(c.products().map((p) => p.name)).toEqual(['水光']);
    c.pickProduct('3', true);
    c.draft.rewardCouponId = '7';
    c.draft.delayHours = '2';
    c.save();
    const put = http.expectOne((r) => r.method === 'PUT');
    expect(put.request.body).toEqual(expect.objectContaining({ triggerKind: 'service_session', triggerScope: 'products', triggerProducts: ['3'], rewardCouponId: '7', delayHours: 2, linePush: true }));
    put.flush({ survey: survey({ status: 'open', linePush: true, version: '3' }), options });

    c.audience.tier = 'blue'; c.audience.lineOnly = true;
    c.countAudience();
    const pre = http.expectOne((r) => r.url.endsWith('/surveys/5/send-preview'));
    expect(pre.request.params.get('tier')).toBe('blue');
    expect(pre.request.params.get('lineOnly')).toBe('true');
    pre.flush({ members: 12, already: 2, toSend: 10, line: 9, max: 5000 });
    f.detectChanges();
    expect(el.querySelector('.count')!.textContent).toContain('將發送 10 位');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    c.send();
    expect(ask.mock.calls[0][0]).toContain('約 9 位會同時收到 LINE');
    const post = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/surveys/5/send'));
    expect(post.request.body).toEqual({ buyers: 'all', tier: 'blue', lineOnly: true });
    post.flush({ sent: 10, skipped: 0 });
    expect(c.message()).toBe('已發送給 10 位會員');
  });

  it('發布 saves unsaved changes first, then opens the survey', () => {
    const { f, c, http } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey(), options });
    f.detectChanges();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    c.draft.title = '講座回饋 2027'; c.touch();
    c.setStatus('open');
    http.expectOne((r) => r.method === 'PUT' && r.url.endsWith('/surveys/5')).flush({ survey: survey({ title: '講座回饋 2027', version: '3' }), options });
    const st = http.expectOne((r) => r.url.endsWith('/surveys/5/status'));
    expect(st.request.body).toEqual({ status: 'open', expectedVersion: '3' });
    st.flush({ survey: survey({ status: 'open', version: '4' }), options });
    expect(c.survey()!.status).toBe('open');
  });

  it('「＋ 在此新增題目」 between questions opens the types and inserts the new question right there', () => {
    const { f, c, http, el } = setup();
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey(), options });
    f.detectChanges();
    const inserts = el.querySelectorAll('.insert-btn');
    expect(inserts.length).toBe(3); // before each question and after the last
    (inserts[1] as HTMLButtonElement).click();
    f.detectChanges();
    expect(c.insertAt()).toBe(1);
    const menu = el.querySelector('.insert-menu')!;
    const date = Array.from(menu.querySelectorAll('button.type')).find((b) => b.textContent!.includes('日期')) as HTMLButtonElement;
    date.click();
    f.detectChanges();
    expect(c.questions().map((q) => q.type)).toEqual(['single', 'date', 'rating']);
    expect(c.insertAt()).toBeNull();
    expect(el.querySelector('.insert-menu')).toBeNull();
    expect(c.selected()).toBe(c.questions()[1].key);
  });

  it('填寫獎勵: a 活動獎勵 點數活動 next to the coupon once 094 is in; an ended choice stays visible; before 094 no points field', () => {
    const { f, c, http, el } = setup('send');
    const campaigns = [{ id: '3', name: '問卷送點', points: 1200, endsAt: '2027-03-31T15:59:59.000Z' }];
    http.expectOne((r) => r.url.endsWith('/surveys/5')).flush({ survey: survey({ rewardPointCampaignId: '3' }), options: { ...options, pointCampaigns: campaigns } });
    f.detectChanges();
    expect(c.draft.rewardPointCampaignId).toBe('3');
    const select = el.querySelector('select[name=rewardPointCampaign]') as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent!.trim())).toEqual(['不送點數', '問卷送點（1,200 點）']);
    c.draft.rewardCouponId = '7'; c.touch();
    c.save();
    let put = http.expectOne((r) => r.method === 'PUT');
    expect(put.request.body).toEqual(expect.objectContaining({ rewardCouponId: '7', rewardPointCampaignId: '3' }));
    put.flush({ survey: survey({ rewardCouponId: '7', rewardPointCampaignId: '9', version: '3' }), options: { ...options, pointCampaigns: campaigns } });
    f.detectChanges();
    expect(Array.from((el.querySelector('select[name=rewardPointCampaign]') as HTMLSelectElement).options).map((o) => o.textContent!.trim())).toContain('目前選擇的活動（已結束或停用，請改選）');
    c.draft.rewardPointCampaignId = ''; c.touch();
    c.save();
    put = http.expectOne((r) => r.method === 'PUT');
    expect(put.request.body.rewardPointCampaignId).toBeNull();
    put.flush({ survey: survey({ version: '4' }), options: { ...options, pointCampaigns: null } });
    f.detectChanges();
    expect(el.querySelector('select[name=rewardPointCampaign]')).toBeNull();
    c.touch(); c.save();
    expect('rewardPointCampaignId' in http.expectOne((r) => r.method === 'PUT').request.body).toBe(false);
  });
});

describe('AdminSurveys (088)', () => {
  it('lists the surveys with how they are sent and the response rate; 新增 makes a draft', () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const f = TestBed.createComponent(AdminSurveys);
    const http = TestBed.inject(HttpTestingController), el = f.nativeElement as HTMLElement;
    http.expectOne((r) => r.url.endsWith('/surveys')).flush({ items: [
      { id: '1', builtIn: true, title: '療程體驗問卷', status: 'open', audience: 'members', triggerKind: 'service_session', triggerScope: 'all', linePush: false, rewardCouponId: null,
        questions: 8, invited: 10, responses: 4, responseRate: 40, lastAnswerAt: '2026-12-27T10:00:00.000Z', updatedAt: null },
      { id: '5', builtIn: false, title: '講座回饋', status: 'draft', audience: 'anyone', triggerKind: 'none', triggerScope: 'all', linePush: true, rewardCouponId: '7',
        questions: 0, invited: 0, responses: 0, responseRate: null, lastAnswerAt: null, updatedAt: null },
    ] });
    f.detectChanges();
    const rows = Array.from(el.querySelectorAll('tbody tr'));
    expect(rows[0].textContent).toContain('每堂療程完成後');
    expect(rows[0].textContent).toContain('40%');
    expect(rows[0].textContent).not.toContain('刪除');
    expect(rows[1].textContent).toContain('非會員也可填寫・LINE 推播・填寫送券');
    expect(rows[1].textContent).toContain('刪除');
    f.componentInstance.create();
    const post = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/surveys'));
    expect(post.request.body).toEqual({ title: '未命名問卷', questions: [] });
  });
});
