import { Component, OnDestroy, computed, input, signal } from '@angular/core';
import { environment } from '../../enviroments/enviroment';

/**
 * 分享 buttons (LINE / Facebook / 複製連結). They share the API's share page (backend/routes/share.js) rather than the
 * page address: LINE and Facebook read only the served HTML, and the storefront's HTML is the same for every page.
 * The share page shows this product's or offer's own preview and sends people straight on to the page here.
 */
@Component({
  selector: 'app-share-buttons',
  template: `
    <div class="share" role="group" aria-label="分享">
      <span class="label">分享</span>
      <a class="line" [href]="lineUrl()" target="_blank" rel="noopener" aria-label="分享到 LINE">LINE</a>
      <a class="fb" [href]="facebookUrl()" target="_blank" rel="noopener" aria-label="分享到 Facebook">Facebook</a>
      <button type="button" class="copy" (click)="copy()">{{ copied() ? '已複製' : '複製連結' }}</button>
    </div>
  `,
  styles: `
    .share { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 14px 0 0; font-size: 13px; }
    :host(.center) .share { justify-content: center; }
    .label { color: #6f7a6b; margin-right: 2px; }
    a, button { display: inline-flex; align-items: center; min-height: 32px; padding: 4px 12px; border: 1px solid #cfd8cf; border-radius: 999px;
      background: #fff; color: #33453a; font: inherit; text-decoration: none; cursor: pointer; }
    a:hover, button:hover { border-color: #2f4b3c; color: #2f4b3c; }
    .line { color: #06873a; }
    .fb { color: #1d5fbf; }
  `,
})
export class ShareButtons implements OnDestroy {
  /** Share page path under /api/share, e.g. 'products/12', 'offers' or 'offers/5'. */
  readonly path = input.required<string>();
  readonly copied = signal(false);
  private timer?: ReturnType<typeof setTimeout>;
  readonly url = computed(() => {
    const api = environment.apiUrl.startsWith('http') ? environment.apiUrl : (globalThis.location?.origin ?? '') + environment.apiUrl;
    return `${api}/share/${this.path()}`;
  });
  readonly lineUrl = computed(() => 'https://social-plugins.line.me/lineit/share?url=' + encodeURIComponent(this.url()));
  readonly facebookUrl = computed(() => 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(this.url()));
  async copy() {
    try {
      await navigator.clipboard.writeText(this.url());
    } catch {
      // Older browsers: copy through a hidden text box.
      const box = document.createElement('textarea');
      box.value = this.url(); box.setAttribute('readonly', ''); box.style.position = 'fixed'; box.style.opacity = '0';
      document.body.appendChild(box); box.select();
      try { document.execCommand('copy'); } finally { box.remove(); }
    }
    this.copied.set(true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.copied.set(false), 2000);
  }
  ngOnDestroy() { clearTimeout(this.timer); }
}
