import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { ProductLd } from './product-ld';
import { RouterLink } from '@angular/router';
import { ProductReviewsApi, PublicReview, ReviewSummary } from '../services/product-reviews';
import { ReviewStars } from '../shared/review-stars';
import { ReviewPhotos } from '../shared/review-photos';
import { ReviewRules } from '../shared/review-rules';

/**
 * 商品頁 › 顧客評論 (schema 062): the score of every review's stars (sent stars count at once) and the written reviews
 * whose text was approved. Nothing is shown until there is at least one rating (or if reviews cannot be read). Adds the product's rating to the page for
 * search engines (schema.org AggregateRating) while it is shown.
 */
@Component({
  selector: 'app-product-reviews',
  imports: [ReviewStars, DatePipe, RouterLink, ReviewPhotos, ReviewRules],
  template: `
    @if (summary(); as s) {
      @if (s.count) {
        <section class="reviews" aria-labelledby="reviews-title">
          <div class="head">
            <h2 id="reviews-title">顧客評論</h2>
            <app-review-rules />
            @if (s.texts > 1) {
            <label class="sort">排序
              <select [value]="sort()" (change)="resort($any($event.target).value)">
                <option value="new">最新</option><option value="high">評分高到低</option><option value="low">評分低到高</option>
              </select>
            </label>
            }
          </div>
          <div class="overview">
            <div class="score">
              <strong>{{ s.average?.toFixed(1) }}</strong>
              <app-review-stars [rating]="s.average ?? 0" />
              <span>{{ s.count }} 則評分・{{ s.texts }} 則心得</span>
            </div>
            <ul class="bars" aria-label="各星等評論數">
              @for (n of [5, 4, 3, 2, 1]; track n) {
                <li><span>{{ n }} 星</span><span class="bar"><span [style.width.%]="s.stars[n - 1] / s.count * 100"></span></span><span>{{ s.stars[n - 1] }}</span></li>
              }
            </ul>
          </div>
          @if (!s.texts) { <p class="no-text">目前還沒有文字心得。</p> }
          <ol class="list">
            @for (r of items(); track r.id) {
              <li>
                <div class="meta">
                  <app-review-stars [rating]="r.rating" />
                  <span class="name">{{ r.name }}</span>
                  @if (r.verified) { <span class="verified">已購買</span> }
                  <time [attr.datetime]="r.createdAt">{{ r.createdAt | date: 'yyyy/MM/dd' : 'Asia/Taipei' }}</time>
                </div>
                <p class="body">{{ r.body }}</p>
                <app-review-photos [ids]="r.photos || []" />
                @if (r.reply) { <div class="reply"><strong>品牌回覆</strong><p>{{ r.reply }}</p></div> }
              </li>
            }
          </ol>
          @if (page() < pages()) {
            <button type="button" class="more" (click)="more()" [disabled]="loading()">{{ loading() ? '載入中…' : '看更多評論' }}</button>
          }
          <p class="note">評分與心得都來自已購買的會員。評分送出即計入，心得依<a routerLink="/review-policy" target="_blank">評論刊登規範</a>審核後刊登。內容為個人使用心得，效果因人而異。</p>
        </section>
      } @else {
        <section class="reviews empty" aria-labelledby="reviews-title">
          <div class="head"><h2 id="reviews-title">顧客評論</h2><app-review-rules /></div>
          <p class="no-text">目前還沒有評論。購買並收到商品後，可到會員中心的訂單明細撰寫評論。</p>
        </section>
      }
    }
  `,
  styleUrl: './product-reviews.css',
})
export class ProductReviews {
  familyId = input.required<string>();
  name = input('');
  private api = inject(ProductReviewsApi);
  private ld = inject(ProductLd);
  summary = signal<ReviewSummary | null>(null);
  items = signal<PublicReview[]>([]);
  sort = signal('new');
  page = signal(1);
  pages = signal(1);
  loading = signal(false);
  constructor() {
    effect(() => {
      const id = this.familyId();
      untracked(() => { this.ld.setRating('', null); this.sort.set('new'); this.load(id, 1, false); });
    });
    inject(DestroyRef).onDestroy(() => this.ld.setRating('', null));
  }
  resort(sort: string) { this.sort.set(sort); this.load(this.familyId(), 1, false); }
  more() { this.load(this.familyId(), this.page() + 1, true); }
  private load(id: string, page: number, append: boolean) {
    this.loading.set(true);
    this.api.list(id, this.sort(), page).subscribe({
      next: (r) => {
        if (id !== this.familyId()) return;
        this.summary.set(r.summary);
        this.items.set(append ? [...this.items(), ...r.items] : r.items);
        this.page.set(r.page);
        this.pages.set(r.pages);
        this.loading.set(false);
        this.structuredData(r.summary);
      },
      error: () => { this.loading.set(false); if (!append) this.summary.set(null); },
    });
  }
  private structuredData(s: ReviewSummary) { this.ld.setRating(this.name(), s.count && s.average != null ? { average: s.average, count: s.count } : null); }

}
