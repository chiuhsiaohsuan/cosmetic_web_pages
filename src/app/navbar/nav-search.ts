import { Component, ElementRef, HostListener, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

/** 全站搜尋 (2026-12-18): the magnifier in the header opens a search box; Enter shows the matches on 商品與服務. */
@Component({
  selector: 'app-nav-search',
  imports: [FormsModule],
  template: `<button type="button" class="search-toggle" aria-label="搜尋商品" title="搜尋商品" [attr.aria-expanded]="open()" aria-controls="nav-search-box" (click)="toggle()">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
    </button>
    @if (open()) {
      <form id="nav-search-box" class="search-box" role="search" (ngSubmit)="go()">
        <input #box type="search" name="q" [(ngModel)]="q" placeholder="搜尋商品名稱或編號" aria-label="搜尋商品名稱或編號" maxlength="100" enterkeyhint="search" />
        <button type="submit" class="go" [disabled]="!q.trim()">搜尋</button>
      </form>
    }`,
  styles: `
    :host { position: relative; display: inline-flex; }
    .search-toggle { display: inline-flex; align-items: center; justify-content: center; width: var(--nav-control-size, 44px); height: var(--nav-control-size, 44px); padding: 0; border: 0; background: transparent; color: var(--text-color, #3f463f); cursor: pointer; }
    .search-toggle svg { width: var(--nav-icon-size, 22px); height: var(--nav-icon-size, 22px); fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
    .search-toggle:hover { opacity: .55; }
    .search-box { position: absolute; top: calc(100% + 6px); right: -60px; z-index: 30; display: flex; gap: 8px; width: min(360px, calc(100vw - 24px)); padding: 10px; border: 1px solid #e3e6df; border-radius: 10px; background: #fff; box-shadow: 0 10px 30px rgba(0,0,0,.12); }
    .search-box input { flex: 1; min-width: 0; min-height: 40px; padding: 8px 12px; border: 1px solid #b5c0b1; border-radius: 7px; font: inherit; font-size: 14px; }
    .go { min-height: 40px; padding: 0 16px; border: 0; border-radius: 7px; background: #34563f; color: #fff; font: inherit; font-size: 14px; cursor: pointer; }
    .go:disabled { opacity: .5; cursor: not-allowed; }
    button:focus-visible, input:focus-visible { outline: 2px solid #456a4f; outline-offset: 2px; }
    @media (max-width: 600px) { .search-box { position: fixed; top: 64px; left: 12px; right: 12px; width: auto; } }
  `,
})
export class NavSearch {
  private router = inject(Router);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');
  readonly open = signal(false);
  q = '';
  toggle() {
    this.open.update((v) => !v);
    if (this.open()) setTimeout(() => this.box()?.nativeElement.focus());
  }
  go() {
    const q = this.q.trim();
    if (!q) return;
    this.open.set(false);
    void this.router.navigate(['/products'], { queryParams: { search: q } });
  }
  @HostListener('document:keydown.escape') escape() { this.open.set(false); }
  @HostListener('document:click', ['$event']) outside(e: MouseEvent) {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.open.set(false);
  }
}
