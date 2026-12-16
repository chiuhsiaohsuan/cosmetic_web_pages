import { Component, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CatalogApi } from './catalog-api';
import { Product } from '../product/product';
import { ProductDetail } from '../product-detail/product-detail';
import { FamilyCatalog } from './family-catalog';
import { FamilyDetail } from './family-detail';
@Component({
  selector: 'app-catalog-entry',
  imports: [Product, FamilyCatalog],
  template: `@if (source() === 'v2') {
      <app-family-catalog />
    } @else if (source() === 'legacy') {
      <app-product />
    } @else {
      <div class="catalog-entry-state" [attr.role]="source() === 'error' ? 'alert' : 'status'">
        {{ source() === 'error' ? '商品目錄暫時無法載入' : '正在載入商品目錄…' }}
        @if (source() === 'error') {
          <button (click)="load()" class="refresh-btn" aria-label="重新讀取" title="重新讀取">↻</button>
        }
      </div>
    }`,
  styles: [
    `
      .catalog-entry-state {
        max-width: 1120px;
        margin: 64px auto;
        padding: 24px;
        text-align: center;
      }
      button {
        margin-left: 16px;
        min-height: 44px;
      }
    `,
  ],
})
export class CatalogEntry {
  private api = inject(CatalogApi);
  private destroy = inject(DestroyRef);
  source = signal('loading');
  constructor() {
    this.load();
  }
  load() {
    this.source.set('loading');
    this.api
      .capabilities()
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: (c) => this.source.set(c.source), error: () => this.source.set('error') });
  }
}
@Component({
  selector: 'app-catalog-detail-entry',
  imports: [ProductDetail, FamilyDetail, RouterLink],
  template: `@if (source() === 'v2') {
      <app-family-detail />
    } @else if (source() === 'legacy') {
      <app-product-detail />
    } @else {
      <p role="status" style="padding:48px;text-align:center">
        {{
          source() === 'closed'
            ? '新商品目錄尚未開放'
            : source() === 'error'
              ? '商品目錄暫時無法載入'
              : '正在載入商品…'
        }}
        <a routerLink="/product">返回商品列表</a>
      </p>
    }`,
})
export class CatalogDetailEntry {
  private api = inject(CatalogApi);
  private route = inject(ActivatedRoute);
  source = signal('loading');
  constructor() {
    this.api
      .capabilities()
      .pipe(takeUntilDestroyed())
      .subscribe({
        next: (c) =>
          this.source.set(
            c.source === 'legacy' && this.route.snapshot.paramMap.has('familyId')
              ? 'closed'
              : c.source,
          ),
        error: () => this.source.set('error'),
      });
  }
}
