import { Component, computed, input, output } from '@angular/core';
import { environment } from '../../enviroments/enviroment';

export type ReviewPhotoScope = 'public' | 'member' | 'admin';
/** Where a review picture is read: the storefront sees approved reviews only; the writer and 後台 see their own. */
export function reviewPhotoUrl(scope: ReviewPhotoScope, id: string) {
  const path = scope === 'public' ? 'reviews' : scope === 'member' ? 'member/reviews' : 'admin/reviews';
  return `${environment.apiUrl}/${path}/photos/${id}`;
}

/** 評論照片 (schema 074): a row of square thumbnails; each opens the full picture. The writer may remove one. */
@Component({
  selector: 'app-review-photos',
  template: `
    @if (urls().length) {
      <ul class="review-photos" aria-label="評論照片">
        @for (p of urls(); track p.id; let i = $index) {
          <li>
            <a [href]="p.url" target="_blank" rel="noopener" [attr.aria-label]="'查看照片 ' + (i + 1)">
              <img [src]="p.url" [alt]="'評論照片 ' + (i + 1)" loading="lazy" width="72" height="72" />
            </a>
            @if (removable()) {
              <button type="button" class="remove member-plain" [disabled]="busy()" (click)="remove.emit(p.id)"
                [attr.aria-label]="'移除照片 ' + (i + 1)" title="移除照片">×</button>
            }
          </li>
        }
      </ul>
    }
  `,
  styles: `
    .review-photos { display: flex; flex-wrap: wrap; gap: 8px; list-style: none; margin: 8px 0; padding: 0; }
    li { position: relative; }
    a { display: block; line-height: 0; }
    img { width: 72px; height: 72px; object-fit: cover; border-radius: 6px; border: 1px solid #e5e5e5; background: #fafafa; }
    .remove { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; min-width: 0; padding: 0; border-radius: 50%;
      border: 1px solid #ccc; background: #fff; color: #555; font-size: 14px; line-height: 20px; cursor: pointer; }
    .remove:hover:not(:disabled) { color: #c0392b; border-color: #c0392b; }
  `,
})
export class ReviewPhotos {
  ids = input<string[]>([]);
  scope = input<ReviewPhotoScope>('public');
  removable = input(false);
  busy = input(false);
  remove = output<string>();
  urls = computed(() => (this.ids() || []).map((id) => ({ id, url: reviewPhotoUrl(this.scope(), id) })));
}
