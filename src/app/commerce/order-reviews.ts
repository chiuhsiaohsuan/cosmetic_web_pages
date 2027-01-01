import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ReviewPhotos } from '../shared/review-photos';
import { ReviewRules } from '../shared/review-rules';
import { BODY_MAX, BODY_MIN, MyReview, NAME_MAX, PHOTO_MAX, ProductReviewsApi, ReviewRewards, ReviewableItem, charCount } from '../services/product-reviews';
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
  imports: [FormsModule, ReviewStars, RouterLink, ReviewPhotos, ReviewRules],
  template: `
    @if (items().length) {
      <section class="order-reviews" aria-labelledby="order-reviews-title">
        <div class="title-row"><h3 class="detail-title" id="order-reviews-title">商品評論</h3><app-review-rules /></div>
        @if (rewardText(); as t) { <p class="reward">{{ t }}</p> }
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
                    @if (r.shownBody && r.status === 'approved') { <p class="masked-note">部分字詞依評論刊登規範在商品頁以 * 顯示：{{ r.shownBody }}</p> }
                    <div class="photo-row">
                    <app-review-photos [ids]="r.photos || []" scope="member" [removable]="true" [busy]="photoBusy() === it.familyId"
                      (remove)="removePhoto(it, $event)" />
                    @if (r.body && (r.photos?.length || 0) < PHOTO_MAX) {
                      <label class="add-photo" [class.busy]="photoBusy() === it.familyId">
                        <input type="file" accept="image/jpeg,image/png,image/webp" [disabled]="!!photoBusy()" (change)="addPhoto(it, $event)" />
                        @if (photoBusy() === it.familyId) { <span>上傳中…</span> } @else { <span class="plus" aria-hidden="true">＋</span><span>新增</span> }
                      </label>
                    }
                    </div>
                    @if (r.body && (r.photos?.length || 0) < PHOTO_MAX) {
                      <small class="photo-hint">最多 {{ PHOTO_MAX }} 張，每張 5 MB 以內；加入照片後心得會重新審核。</small>
                    }
                    @if (photoError() && photoBusy() === null && photoFor() === it.familyId) { <p class="error" role="alert">{{ photoError() }}</p> }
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
  readonly BODY_MIN = BODY_MIN; readonly BODY_MAX = BODY_MAX; readonly NAME_MAX = NAME_MAX; readonly PHOTO_MAX = PHOTO_MAX;
  /** 評論照片: the product whose picture is being sent or removed, and the last picture error (shown under that product). */
  photoBusy = signal<string | null>(null);
  photoFor = signal<string | null>(null);
  photoError = signal('');
  items = signal<ReviewableItem[]>([]);
  rewards = signal<ReviewRewards | null>(null);
  /** 評論送點數: what a review sent now gives; empty when nothing is given. */
  rewardText() {
    const r = this.rewards(), n = (x: number) => x.toLocaleString('en-US');
    if (r?.rating && r.text) return `送出評分可得 ${n(r.rating)} 點，心得或照片審核通過再得 ${n(r.text)} 點（每則評論各一次）。`;
    if (r?.rating) return `送出評分可得 ${n(r.rating)} 點（每則評論一次）。`;
    if (r?.text) return `心得或照片審核通過可得 ${n(r.text)} 點（每則評論一次）。`;
    return '';
  }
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
        this.api.mine(id).subscribe({ next: (r) => { if (id === this.orderId()) { this.items.set(r.items); this.rewards.set(r.rewards ?? null); } }, error: () => this.items.set([]) });
      });
    });
  }
  addPhoto(it: ReviewableItem, event: Event) {
    const el = event.target as HTMLInputElement;
    const file = el.files?.[0];
    el.value = '';
    const r = it.review;
    if (!file || !r || this.photoBusy()) return;
    this.photoFor.set(it.familyId); this.photoError.set(''); this.notice.set('');
    if (file.size > 5 * 1024 * 1024) return this.photoError.set('每張照片不得超過 5 MB');
    this.photoBusy.set(it.familyId);
    this.api.addPhoto(r.id, r.version, file).subscribe({
      next: ({ review }) => { this.replace(it.familyId, review); this.photoBusy.set(null); this.notice.set('照片已加入，心得與照片審核通過後會顯示在商品頁。'); },
      error: (e) => { this.photoBusy.set(null); this.photoError.set(e?.error?.message || '照片暫時無法上傳，請稍後再試'); },
    });
  }
  removePhoto(it: ReviewableItem, photoId: string) {
    const r = it.review;
    if (!r || this.photoBusy()) return;
    this.photoFor.set(it.familyId); this.photoError.set(''); this.notice.set('');
    this.photoBusy.set(it.familyId);
    this.api.removePhoto(r.id, photoId, r.version).subscribe({
      next: ({ review }) => { this.replace(it.familyId, review); this.photoBusy.set(null); },
      error: (e) => { this.photoBusy.set(null); this.photoError.set(e?.error?.message || '照片暫時無法移除，請稍後再試'); },
    });
  }
  private replace(familyId: string, review: MyReview) {
    this.items.set(this.items().map((x) => (x.familyId === familyId ? { ...x, review } : x)));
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
