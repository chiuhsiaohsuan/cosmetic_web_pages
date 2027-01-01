import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ProductReviews } from './product-reviews';
import { OrderReviews } from '../commerce/order-reviews';
import { AdminReviews } from '../admin/reviews/admin-reviews';
import { ReviewStars } from '../shared/review-stars';
import { ReviewPolicy } from '../review-policy/review-policy';
import { HELP, HelpTip } from '../shared/help-tip';
import { REASONS, ReviewSummaries } from '../services/product-reviews';
import { environment } from '../../enviroments/enviroment';

const api = environment.apiUrl;
const summary = { count: 3, average: 4.3, stars: [0, 0, 1, 0, 2], texts: 2 };
const review = { id: '9', rating: 5, body: '保濕效果很好，質地清爽', name: '匿名', verified: true, createdAt: '2026-12-10T02:00:00.000Z', reply: '謝謝您的分享', repliedAt: '2026-12-10T03:00:00.000Z' };
const mine = (over = {}) => ({ id: '5', rating: 4, body: '香味很舒服，吸收快速', displayName: '小美', status: 'pending', reason: null, reply: null, createdAt: '2026-12-10T02:00:00.000Z', version: '1', ...over });

describe('商品評論', () => {
  let http: HttpTestingController;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => { http.verify(); document.getElementById('product-ld')?.remove(); });

  it('stars fill to the nearest half and read as text', () => {
    const f = TestBed.createComponent(ReviewStars);
    f.componentRef.setInput('rating', 4.3); f.componentRef.setInput('count', 12); f.detectChanges();
    expect(f.componentInstance.fills()).toEqual([100, 100, 100, 100, 50]);
    expect(f.nativeElement.querySelector('.stars').getAttribute('aria-label')).toBe('4.3 顆星（滿分 5 顆），12 則評論');
  });

  it('商品頁: an empty section before the first rating; then the score of every rating, the written reviews, and a rating for search engines', async () => {
    const f = TestBed.createComponent(ProductReviews);
    f.componentRef.setInput('familyId', '7'); f.componentRef.setInput('name', 'PDRN 精華'); f.detectChanges();
    http.expectOne(`${api}/reviews/family/7?sort=new&page=1`).flush({ summary: { count: 0, average: null, stars: [0, 0, 0, 0, 0], texts: 0 }, page: 1, pages: 1, items: [] });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.reviews.empty')?.textContent).toContain('目前還沒有評論');
    expect(f.nativeElement.querySelector('.overview')).toBeNull();
    expect(document.getElementById('product-ld')).toBeNull();

    f.componentInstance.resort('high');
    http.expectOne(`${api}/reviews/family/7?sort=high&page=1`).flush({ summary, page: 1, pages: 2, items: [review] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('.score strong')!.textContent).toBe('4.3');
    expect(el.querySelector('.score > span')!.textContent).toBe('3 則評分・2 則心得');
    expect([...el.querySelectorAll('.bars li > span:last-child')].map((x) => x.textContent)).toEqual(['2', '0', '1', '0', '0']);
    expect(el.querySelector('.list .name')!.textContent).toBe('匿名');
    expect(el.querySelector('.verified')!.textContent).toBe('已購買');
    expect(el.querySelector('.reply')!.textContent).toContain('謝謝您的分享');
    expect(el.querySelector('.note a')!.getAttribute('href')).toBe('/review-policy');
    const ld = JSON.parse(document.getElementById('product-ld')!.textContent!);
    expect(ld.aggregateRating).toEqual({ '@type': 'AggregateRating', ratingValue: 4.3, reviewCount: 3, bestRating: 5, worstRating: 1 });
    (el.querySelector('.more') as HTMLButtonElement).click();
    http.expectOne(`${api}/reviews/family/7?sort=high&page=2`).flush({ summary, page: 2, pages: 2, items: [{ ...review, id: '10' }] });
    f.detectChanges();
    expect(el.querySelectorAll('.list li').length).toBe(2);
    expect(el.querySelector('.more')).toBeNull();
    f.destroy();
    expect(document.getElementById('product-ld')).toBeNull();
  });

  it('商品頁: ratings without any shown text still show the score', () => {
    const f = TestBed.createComponent(ProductReviews);
    f.componentRef.setInput('familyId', '7'); f.detectChanges();
    http.expectOne(`${api}/reviews/family/7?sort=new&page=1`).flush({ summary: { count: 1, average: 2, stars: [0, 1, 0, 0, 0], texts: 0 }, page: 1, pages: 1, items: [] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('.score strong')!.textContent).toBe('2.0');
    expect(el.querySelector('.no-text')!.textContent).toBe('目前還沒有文字心得。');
    expect(el.querySelector('.sort')).toBeNull();
  });

  it('商品卡片: summaries are asked once per product and kept', () => {
    const s = TestBed.inject(ReviewSummaries);
    s.load(['1', '2', '2']);
    http.expectOne(`${api}/reviews/summary?ids=1,2`).flush({ items: [{ familyId: '2', count: 4, average: 4.5 }] });
    s.load(['1', '2', '3']);
    http.expectOne(`${api}/reviews/summary?ids=3`).flush({ items: [] });
    expect(s.byFamily().get('2')).toEqual({ count: 4, average: 4.5 });
    expect(s.byFamily().has('1')).toBe(false);
  });

  it('我的訂單: stars alone, or stars with 10+ characters; any review can be changed; the reason shows', () => {
    const f = TestBed.createComponent(OrderReviews);
    f.componentRef.setInput('orderId', '30'); f.detectChanges();
    http.expectOne(`${api}/member/reviews/order/30`).flush({ items: [
      { familyId: '7', name: 'PDRN 精華', review: null },
      { familyId: '8', name: '玫瑰精華', review: mine({ status: 'rejected', reason: '含醫療效能或療效用語：請改寫「美白淡斑」' }) },
      { familyId: '9', name: '金盞花化妝水', review: mine({ id: '6', status: 'approved', body: null }) },
    ] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement, c = f.componentInstance;
    expect(el.querySelector('.reason')!.textContent).toBe('未通過原因：含醫療效能或療效用語：請改寫「美白淡斑」');
    expect([...el.querySelectorAll('.status')].map((x) => x.textContent)).toEqual(['心得未通過', '評分已計入']);
    expect(el.querySelectorAll('button.edit-icon[aria-label="修改評論"]').length).toBe(2); // every review can be changed (pencil icon)
    (el.querySelector('.write') as HTMLButtonElement).click(); f.detectChanges();
    const d = c.draft()!;
    c.save();
    expect(c.error()).toBe('請選擇 1 到 5 顆星');
    d.rating = 5; d.body = '很好用';
    c.save();
    expect(c.error()).toBe('使用心得至少 10 個字，或留空只送出評分');
    d.body = ''; d.displayName = '';
    c.save();
    const post = http.expectOne(`${api}/member/reviews`);
    expect(post.request.body).toEqual({ orderId: '30', familyId: '7', rating: 5, body: '', displayName: '' });
    post.flush({ review: mine({ id: '7', rating: 5, body: null, displayName: null, status: 'approved' }) });
    expect(c.notice()).toBe('評分已計入。');
    // The sent-back one is changed and goes back to waiting.
    c.start(c.items()[1]);
    c.draft()!.body = '香味很舒服，吸收快速，不黏膩';
    c.save();
    const put = http.expectOne(`${api}/member/reviews/5`);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body.version).toBe('1');
    put.flush({ review: mine({ version: '2' }) });
    expect(c.items()[1].review!.status).toBe('pending');
    expect(c.notice()).toBe('評分已計入，心得審核通過後會顯示在商品頁。');
  });

  it('我的訂單: an order that cannot be reviewed shows nothing', () => {
    const f = TestBed.createComponent(OrderReviews);
    f.componentRef.setInput('orderId', '31'); f.detectChanges();
    http.expectOne(`${api}/member/reviews/order/31`).flush({ items: [] });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.order-reviews')).toBeNull();
  });

  it('後台: approve; send back or hide only with a published reason (plus an optional note); reply', () => {
    const row = { id: '5', familyId: '7', productName: 'PDRN 精華', slug: 'pdrn', orderId: '30', rating: 1, body: '用了一週沒什麼感覺，香味也太重', displayName: null,
      status: 'pending', reasonCode: null, reasonNote: null, reply: null, createdAt: '2026-12-10T02:00:00.000Z', reviewedAt: null, version: '1' };
    const counts = { pending: 1, approved: 0, rejected: 0, hidden: 0 };
    const f = TestBed.createComponent(AdminReviews);
    f.detectChanges();
    http.expectOne(`${api}/admin/reviews?status=pending&page=1`).flush({ counts, page: 1, pages: 1, items: [row] });
    http.expectOne(`${api}/admin/reviews/terms`).flush({ items: [] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement, c = f.componentInstance;
    expect(el.querySelector('tbody td:nth-child(4)')!.textContent).toBe('匿名');
    c.edit(c.rows()[0], 'reject'); f.detectChanges();
    expect([...el.querySelectorAll('.inline-box option')].map((o) => o.textContent)).toEqual(['請選擇評論刊登規範中的理由', ...Object.values(REASONS)]);
    c.act(c.rows()[0], 'reject');
    expect(c.error()).toContain('評分高低或負面意見不是退回或隱藏的理由');
    c.reasonCode = 'off_topic'; c.text = '配送問題請洽客服';
    c.act(c.rows()[0], 'reject');
    const rej = http.expectOne(`${api}/admin/reviews/5/decision`);
    expect(rej.request.body).toEqual({ version: '1', action: 'reject', reasonCode: 'off_topic', reasonNote: '配送問題請洽客服' });
    rej.flush({ id: '5', status: 'rejected', version: '2' });
    http.expectOne(`${api}/admin/reviews?status=pending&page=1`).flush({ counts: { ...counts, pending: 0, rejected: 1 }, page: 1, pages: 1, items: [] });
    expect(c.message()).toBe('已退回並通知會員。');
    // An approved one: hiding opens the same reason box; a reply is saved in place.
    c.show('approved');
    http.expectOne(`${api}/admin/reviews?status=approved&page=1`).flush({ counts, page: 1, pages: 1, items: [{ ...row, status: 'approved', version: '3' }] });
    c.edit(c.rows()[0], 'hide');
    c.act(c.rows()[0], 'hide');
    http.expectNone(`${api}/admin/reviews/5/decision`);
    c.reasonCode = 'personal_data';
    c.act(c.rows()[0], 'hide');
    const hide = http.expectOne(`${api}/admin/reviews/5/decision`);
    expect(hide.request.body).toEqual({ version: '3', action: 'hide', reasonCode: 'personal_data', reasonNote: undefined });
    hide.flush({ id: '5', status: 'hidden', version: '4' });
    http.expectOne(`${api}/admin/reviews?status=approved&page=1`).flush({ counts, page: 1, pages: 1, items: [{ ...row, status: 'approved', version: '5' }] });
    expect(c.message()).toBe('已隱藏並通知會員；評分仍計入。');
    c.edit(c.rows()[0], 'reply'); c.text = '謝謝您的分享';
    c.saveReply(c.rows()[0]);
    const rep = http.expectOne(`${api}/admin/reviews/5/reply`);
    expect(rep.request.body).toEqual({ version: '5', reply: '謝謝您的分享' });
    rep.flush({ id: '5', reply: '謝謝您的分享', version: '6' });
    expect(c.rows()[0].version).toBe('6');
  });

  it('後台 敏感字遮蔽: list words are added and removed; words picked from one review are saved with its version', () => {
    const row = { id: '5', familyId: '7', productName: 'PDRN 精華', slug: 'pdrn', orderId: '30', rating: 5, body: '用了一週痘痘消炎了，推薦給 LINE 好友', displayName: null,
      status: 'pending', reasonCode: null, reasonNote: null, reply: null, createdAt: '2026-12-10T02:00:00.000Z', reviewedAt: null, version: '1',
      maskTerms: [], shownBody: '用了一週痘痘**了，推薦給 LINE 好友' };
    const counts = { pending: 1, approved: 0, rejected: 0, hidden: 0 };
    const f = TestBed.createComponent(AdminReviews);
    f.detectChanges();
    http.expectOne(`${api}/admin/reviews?status=pending&page=1`).flush({ counts, page: 1, pages: 1, items: [row] });
    http.expectOne(`${api}/admin/reviews/terms`).flush({ items: [{ id: '1', term: '消炎' }] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement, c = f.componentInstance;
    expect(el.querySelector('.shown')!.textContent).toContain('用了一週痘痘**了');
    c.openMask(c.rows()[0]); c.text = 'LINE'; c.addMask(c.rows()[0]);
    const put = http.expectOne(`${api}/admin/reviews/5/mask`);
    expect(put.request.body).toEqual({ version: '1', terms: ['LINE'] });
    put.flush({ id: '5', maskTerms: ['LINE'], shownBody: '用了一週痘痘**了，推薦給 **** 好友', version: '2' });
    expect(c.rows()[0].version).toBe('2');
    c.unmask(c.rows()[0], 'LINE');
    expect(http.expectOne(`${api}/admin/reviews/5/mask`).request.body).toEqual({ version: '2', terms: [] });
    c.newTerm = ' 美白 '; c.addTerm();
    const add = http.expectOne(`${api}/admin/reviews/terms`);
    expect(add.request.body).toEqual({ term: '美白' });
    add.flush({ items: [{ id: '1', term: '消炎' }, { id: '2', term: '美白' }] });
    http.expectOne(`${api}/admin/reviews?status=pending&page=1`).flush({ counts, page: 1, pages: 1, items: [row] });
    c.removeTerm(c.terms()[1]);
    expect(http.expectOne(`${api}/admin/reviews/terms/2`).request.method).toBe('DELETE');
  });
  it('評論刊登規範 lists the five reasons the admin can pick', () => {
    const f = TestBed.createComponent(ReviewPolicy);
    f.detectChanges();
    const items = [...f.nativeElement.querySelectorAll('ol li strong')].map((x: Element) => x.textContent);
    expect(items).toEqual(Object.values(REASONS));
  });

  it('「?」 opens the 評論規則 (reviewers may have been given points) on the product page; it closes again', () => {
    const f = TestBed.createComponent(ProductReviews);
    f.componentRef.setInput('familyId', '7'); f.detectChanges();
    http.expectOne((r) => r.url.endsWith('/reviews/family/7')).flush({ summary, page: 1, pages: 1, items: [review] });
    f.detectChanges();
    const el: HTMLElement = f.nativeElement, ask = el.querySelector('.ask') as HTMLButtonElement;
    expect(ask.getAttribute('aria-label')).toBe('評論規則說明');
    expect(el.querySelector('.rules')).toBeNull();
    ask.click(); f.detectChanges();
    expect(ask.getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelector('.rules')!.textContent).toContain('部分評論者可能獲贈點數');
    expect(el.querySelector('.rules a')!.getAttribute('href')).toBe('/review-policy');
    (el.querySelector('.shut') as HTMLButtonElement).click(); f.detectChanges();
    expect(el.querySelector('.rules')).toBeNull();
    f.destroy();
  });

  it('我的訂單 says how many points a review gives, only while a campaign runs', () => {
    const f = TestBed.createComponent(OrderReviews);
    f.componentRef.setInput('orderId', '30'); f.detectChanges();
    http.expectOne(`${api}/member/reviews/order/30`).flush({ items: [{ familyId: '7', name: 'PDRN 精華', review: null }], rewards: { rating: 50, text: 1000 } });
    f.detectChanges();
    expect(f.nativeElement.querySelector('.reward').textContent).toBe('送出評分可得 50 點，心得或照片審核通過再得 1,000 點（每則評論各一次）。');
    f.componentInstance.rewards.set({ rating: null, text: 100 }); f.detectChanges();
    expect(f.nativeElement.querySelector('.reward').textContent).toBe('心得或照片審核通過可得 100 點（每則評論一次）。');
    f.componentInstance.rewards.set({ rating: null, text: null }); f.detectChanges();
    expect(f.nativeElement.querySelector('.reward')).toBeNull();
  });

  it('the 「?」 is an icon with a name for screen readers; Escape closes its note', () => {
    const f = TestBed.createComponent(HelpTip);
    f.componentRef.setInput('heading', '包堂'); f.componentRef.setInput('lines', HELP.packages); f.detectChanges();
    const el: HTMLElement = f.nativeElement, ask = el.querySelector('.ask') as HTMLButtonElement;
    expect(ask.getAttribute('aria-label')).toBe('包堂說明');
    expect(ask.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    ask.click(); f.detectChanges();
    expect(el.querySelectorAll('.rules li').length).toBe(HELP.packages.length);
    expect(ask.getAttribute('aria-controls')).toBe(el.querySelector('.rules')!.id);
    ask.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); f.detectChanges();
    expect(el.querySelector('.rules')).toBeNull();
  });
});
