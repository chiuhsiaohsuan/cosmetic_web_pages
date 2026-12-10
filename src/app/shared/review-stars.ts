import { Component, computed, input } from '@angular/core';

/** Five stars filled to a rating (halves round to the nearest half star); read as text by screen readers. */
@Component({
  selector: 'app-review-stars',
  template: `<span class="stars" role="img" [attr.aria-label]="label()"
    >@for (f of fills(); track $index) {<span class="star" [style.--fill]="f + '%'" aria-hidden="true">★</span>}</span
  >@if (showValue()) {<span class="value" aria-hidden="true">{{ rating().toFixed(1) }}</span>}@if (count() != null) {<span class="count" aria-hidden="true">({{ count() }})</span>}`,
  styles: `
    :host { display: inline-flex; align-items: center; gap: 4px; line-height: 1; font-size: var(--star-size, 15px); }
    .stars { display: inline-flex; letter-spacing: 1px; }
    .star { color: transparent; background: linear-gradient(90deg, #c9973a var(--fill), #dcd6cc var(--fill)); -webkit-background-clip: text; background-clip: text; }
    .value { font-weight: 600; color: #3d4a3b; font-size: .9em; }
    .count { color: #7a8478; font-size: .85em; }
  `,
})
export class ReviewStars {
  rating = input.required<number>();
  count = input<number | null>(null);
  showValue = input(false);
  fills = computed(() => {
    const r = Math.round(Math.min(Math.max(this.rating(), 0), 5) * 2) / 2;
    return [0, 1, 2, 3, 4].map((i) => (r >= i + 1 ? 100 : r > i ? 50 : 0));
  });
  label = computed(() => `${this.rating().toFixed(1)} 顆星（滿分 5 顆）` + (this.count() != null ? `，${this.count()} 則評論` : ''));
}
