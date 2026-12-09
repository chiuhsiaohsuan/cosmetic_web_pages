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
      <a class="icon line" [href]="lineUrl()" target="_blank" rel="noopener" aria-label="分享到 LINE" title="分享到 LINE">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M12 4.2c-4.8 0-8.7 3.1-8.7 7 0 3.5 3.1 6.4 7.3 6.9.3.1.7.2.8.4.1.2.1.5 0 .7l-.1.8c0 .2-.2.9.8.5 1-.4 5.2-3.1 7.1-5.2 1.3-1.4 1.9-2.9 1.9-4.4C21 7.3 16.8 4.2 12 4.2z"/><text x="12" y="12.6" text-anchor="middle">LINE</text></svg>
      </a>
      <a class="icon fb" [href]="facebookUrl()" target="_blank" rel="noopener" aria-label="分享到 Facebook" title="分享到 Facebook">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path class="fill" d="M13.4 21v-7.6H16l.4-3h-3V8.5c0-.9.3-1.5 1.5-1.5h1.6V4.3c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.3H7.8v3h2.6V21z"/></svg>
      </a>
      <button type="button" class="icon copy" (click)="copy()" [attr.aria-label]="copied() ? '已複製連結' : '複製連結'" [title]="copied() ? '已複製' : '複製連結'">
        @if (copied()) {
          <svg viewBox="0 0 24 24" aria-hidden="true"><path class="stroke" d="M5 12.5l4.5 4.5L19 7.5"/></svg>
        } @else {
          <svg viewBox="0 0 24 24" aria-hidden="true"><path class="stroke" d="M10 13.5a4.5 4.5 0 0 0 6.4 0l2.8-2.8a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path class="stroke" d="M14 10.5a4.5 4.5 0 0 0-6.4 0l-2.8 2.8a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>
        }
      </button>
      @if (copied()) { <span class="copied" role="status">已複製</span> }
    </div>
  `,
  styles: `
    .share { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin: 14px 0 0; font-size: 13px; }
    :host(.center) .share { justify-content: center; }
    .label { color: #6f7a6b; margin-right: 2px; }
    .icon { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%;
      font: inherit; text-decoration: none; cursor: pointer; transition: transform .15s, box-shadow .15s; }
    .icon:hover { transform: translateY(-1px); box-shadow: 0 3px 8px rgba(0, 0, 0, .12); }
    .icon:focus-visible { outline: 2px solid #2f4b3c; outline-offset: 2px; }
    .icon svg { width: 22px; height: 22px; }
    .fill { fill: #fff; }
    .stroke { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .line { background: #06c755; }
    .line svg { width: 26px; height: 26px; }
    .line text { font: 700 3.6px/1 Arial, sans-serif; fill: #06c755; }
    .fb { background: #1877f2; }
    .copy { background: #fff; color: #33453a; border: 1px solid #cfd8cf; }
    .copy:hover { color: #2f4b3c; border-color: #2f4b3c; }
    .copied { color: #2f6b43; font-size: 12px; }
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
