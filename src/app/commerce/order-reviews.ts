import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { BODY_MAX, BODY_MIN, MyReview, NAME_MAX, ProductReviewsApi, ReviewableItem, charCount } from '../services/product-reviews';
import { ReviewStars } from '../shared/review-stars';

interface Draft { familyId: string; reviewId: string | null; version: string | null; rating: number; body: string; displayName: string; }

/**
 * 我的訂單 › 商品評論 (schema 062): after an order has shipped, each general product in it can be reviewed once.
 * Stars count at once; a written 使用心得 is optional and is checked before it is shown (評論刊登規範). The member may
 * change the review at any time; changed text is checked again. Shows nothing for orders that cannot be reviewed, or if
 * reviews cannot be read.
 */
@Component({
  selector: 'app-order-reviews',
  imports: [FormsModule, ReviewStars, RouterLink],
  template: `
    @if (items().length) {
      <section class="order-reviews" aria-labelledby="order-reviews-title">
        <h3 class="detail-title" id="order-reviews-title">商品評論</h3>
        <p class="hint">評分送出後立即計入商品分數；心得可選填，依<a routerLink="/review-policy" target="_blank">評論刊登規範</a>審核後顯示在商品頁。請勿填寫療效或醫療相關用語。</p>
        <ul>
          @for (it of items(); track it.familyId) {
            <li>
              <div class="row">
                <a class="product" [routerLink]="['/products/family', it.familyId]">{{ it.name }}</a>
                @if (it.review; as r) {
                  <span class="row-end">
                    <span class="status" [attr.data-status]="r.body ? r.status : 'stars'">{{ statusText(r) }}</span>
                    @if (draft()?.familyId !== it.familyId) {
                      <button type="button" class="edit-icon member-plain" (click)="start(it)" aria-label="修改評論" data-tip="修改評論">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>
                      </button>
                    }
                  </span>
                } @else if (draft()?.familyId !== it.familyId) {
                  <button type="button" class="write" (click)="start(it)">寫評論</button>
                }
              </div>
              @if (it.review; as r) {
                @if (draft()?.familyId !== it.familyId) {
                  <div class="mine">
                    <app-review-stars [rating]="r.rating" />
                    <span class="by">{{ r.displayName || '匿名' }}</span>
                    @if (r.body) { <p>{{ r.body }}</p> }
                    @if (r.reason) { <p class="reason">{{ r.status === 'hidden' ? '隱藏原因' : '未通過原因' }}：{{ r.reason }}</p> }
                    @if (r.reply) { <p class="reply"><strong>品牌回覆</strong>{{ r.reply }}</p> }
                  </div>
                }
              }
              @if (draft(); as d) {
                @if (d.familyId === it.familyId) {
                  <form class="review-form" (ngSubmit)="save()">
                    <fieldset class="rating">
                      <legend>評分<span class="req" aria-hidden="true">*</span></legend>
                      @for (n of [1, 2, 3, 4, 5]; track n) {
                        <label [class.on]="n <= d.rating" [attr.title]="n + ' 顆星'">
                          <input type="radio" name="rating" [value]="n" [(ngModel)]="d.rating" [attr.aria-label]="n + ' 顆星'" />★
                        </label>
                      }
                    </fieldset>
                    <label class="field"><span class="field-label">使用心得（選填）</span>
                      <textarea name="body" rows="4" [(ngModel)]="d.body" [attr.maxlength]="BODY_MAX * 2"
                        placeholder="例如：質地、香味、使用感受"></textarea>
                      <small [class.over]="count(d.body) > BODY_MAX">{{ count(d.body) }} / {{ BODY_MAX }} 字（填寫時至少 {{ BODY_MIN }} 字；留空則只送出評分）</small>
                    </label>
                    <label class="field"><span class="field-label">顯示名稱</span>
                      <input name="displayName" [(ngModel)]="d.displayName" [attr.maxlength]="NAME_MAX" placeholder="留空則顯示「匿名」" />
                    </label>
                    @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
                    <div class="actions">
                      <button type="submit" [disabled]="busy()">{{ busy() ? '送出中…' : '送出評論' }}</button>
                      <button type="button" class="link" (click)="draft.set(null); error.set('')">取消</button>
                    </div>
                  </form>
                }
              }
            </li>
          }
        </ul>
        @if (notice()) { <p class="ok" role="status">{{ notice() }}</p> }
      </section>
    }
  `,
  styleUrl: './order-reviews.css',
})
export class OrderReviews {
  orderId = input.required<string>();
  private api = inject(ProductReviewsApi);
  readonly BODY_MIN = BODY_MIN; readonly BODY_MAX = BODY_MAX; readonly NAME_MAX = NAME_MAX;
  items = signal<ReviewableItem[]>([]);
  draft = signal<Draft | null>(null);
  busy = signal(false);
  error = signal('');
  notice = signal('');
  count = charCount;
  constructor() {
    effect(() => {
      const id = this.orderId();
      untracked(() => {
        this.items.set([]); this.draft.set(null); this.error.set(''); this.notice.set('');
        this.api.mine(id).subscribe({ next: (r) => { if (id === this.orderId()) this.items.set(r.items); }, error: () => this.items.set([]) });
      });
    });
  }
  statusText(r: MyReview) {
    if (!r.body) return '評分已計入';
    return { pending: '心得審核中', approved: '心得已公開', rejected: '心得未通過', hidden: '心得已隱藏' }[r.status];
  }
  start(it: ReviewableItem) {
    const r = it.review;
    this.error.set(''); this.notice.set('');
    this.draft.set({ familyId: it.familyId, reviewId: r?.id ?? null, version: r?.version ?? null, rating: r?.rating ?? 0, body: r?.body ?? '', displayName: r?.displayName ?? '' });
  }
  save() {
    const d = this.draft();
    if (!d || this.busy()) return;
    const n = charCount(d.body);
    if (!d.rating) return this.error.set('請選擇 1 到 5 顆星');
    if (n && n < BODY_MIN) return this.error.set(`使用心得至少 ${BODY_MIN} 個字，或留空只送出評分`);
    if (n > BODY_MAX) return this.error.set(`使用心得最多 ${BODY_MAX} 個字`);
    const v = { rating: Number(d.rating), body: d.body, displayName: d.displayName };
    const req = d.reviewId && d.version ? this.api.edit(d.reviewId, d.version, v) : this.api.submit(this.orderId(), d.familyId, v);
    this.busy.set(true); this.error.set('');
    req.subscribe({
      next: ({ review }) => {
        this.items.set(this.items().map((x) => (x.familyId === d.familyId ? { ...x, review } : x)));
        this.draft.set(null); this.busy.set(false);
        this.notice.set(review.body && review.status === 'pending' ? '評分已計入，心得審核通過後會顯示在商品頁。' : '評分已計入。');
      },
      error: (e) => { this.busy.set(false); this.error.set(e?.error?.message || '評論暫時無法送出，請稍後再試'); },
    });
  }
}
