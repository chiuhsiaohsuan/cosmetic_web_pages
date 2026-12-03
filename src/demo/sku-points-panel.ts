// POINTS_EXECUTIVE_DEMO_ONLY. Only main.demo.ts imports these route wrappers.
import { Component, OnInit, inject, input, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DecimalPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { environment } from '../enviroments/enviroment';
import { WebsiteDemoStore } from './website-backend';
import { PointsMall } from '../app/points-mall/points-mall';
import { AdminPointsMall } from '../app/admin/points-mall/points-mall';
import {
  SkuPointsApi,
  SkuOffer,
  PointsConfirmation,
  PointsQuote,
} from '../app/catalog/sku-points-api';
@Component({
  selector: 'app-demo-sku-points',
  imports: [FormsModule, DecimalPipe],
  template: ` <main class="sku-points-demo">
    <header>
      <div>
        <p class="eyebrow">D2-E · 模擬資料 / 非真實交易</p>
        <h1>{{ admin() ? '點數商城規格設定' : '點數商城' }}</h1>
      </div>
      <button (click)="load()">重新讀取</button>
    </header>
    <p class="notice">
      {{
        admin()
          ? '僅預覽 Offer 設定，不寫入正式資料。'
          : '同一商品選擇精確容量兌換。免運費，正式兌換尚未開放。'
      }}
    </p>
    @if (loading()) {
      <p role="status">載入中…</p>
    }
    @if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    }
    @if (message()) {
      <p role="status">{{ message() }}</p>
    }
    @if (offers().length) {
      <section class="offer-detail">
        <img [src]="selected()?.imageUrl" alt="合成兌換精華，非真實商品" />
        <div>
          <p class="eyebrow">美妝美容 / 精華保養 · points_only</p>
          <h2>{{ selected()?.name }}</h2>
          <div class="variants" role="group" aria-label="選擇兌換規格">
            @for (o of offers(); track o.skuId) {
              <button [attr.aria-pressed]="o.skuId === skuId" (click)="select(o.skuId)">
                {{ o.label }} · {{ o.pointsEach }} 點{{
                  !o.inStock ? ' · 缺貨' : o.status !== 'active' ? ' · 停用' : ''
                }}
              </button>
            }
          </div>
          <p>
            SKU {{ selected()?.skuId }} · {{ selected()?.code }} · Offer v{{
              selected()?.offerVersion
            }}
          </p>
          @if (admin()) {
            <div class="fields">
              <label>所需點數<input type="number" min="1" [(ngModel)]="cost" /></label
              ><label>每單上限<input type="number" min="1" max="99" [(ngModel)]="limit" /></label
              ><label
                >商城狀態<select [(ngModel)]="status">
                  <option value="draft">草稿</option>
                  <option value="active">上架</option>
                  <option value="paused">停用</option>
                </select></label
              ><label
                >每人限制單位<select aria-label="每人限制單位" [(ngModel)]="memberUnit">
                  <option value="unlimited">不限</option>
                  <option value="requests">兌換次數</option>
                  <option value="units">商品件數</option>
                </select></label
              >
              @if (memberUnit !== 'unlimited') {
                <label>每人上限<input type="number" min="1" [(ngModel)]="memberLimit" /></label>
              }
              <label>開始時間<input type="datetime-local" [(ngModel)]="start" /></label
              ><label>結束時間<input type="datetime-local" [(ngModel)]="end" /></label>
            </div>
            <p>配送：免運 · 限額範圍：本 SKU 累計，不因更新 Offer 歸零。</p>
            <button class="primary" (click)="save()" [disabled]="busy()">模擬儲存 Offer</button>
          } @else {
            <label
              >兌換數量<input
                type="number"
                min="1"
                [max]="selected()?.perOrderLimit || 1"
                [(ngModel)]="quantity"
                (ngModelChange)="invalidate()"
                [disabled]="!!pending() || !!result()"
            /></label>
            <label
              >收件地址<select
                [(ngModel)]="addressId"
                (ngModelChange)="invalidate()"
                [disabled]="!!pending() || !!result()"
              >
                @for (a of w.addresses; track a.id) {
                  <option [value]="'' + a.id">
                    {{ a.recipientName }} · {{ a.county }}{{ a.district }}{{ a.detail }}
                  </option>
                }
              </select></label
            >
            <p>
              每單最多 {{ selected()?.perOrderLimit }} 件 ·
              {{ selected()?.inStock ? '可兌換' : '目前缺貨' }}
            </p>
            @if (!result() && !pending()) {
              <button class="primary" (click)="confirm()" [disabled]="busy()">確認所需點數</button>
            }
            @if (quote(); as q) {
              <div class="quote">
                <p>可用 {{ q.available | number }} 點 · 本次 {{ q.pointsRequired | number }} 點</p>
                <p>兌換後預估 {{ q.estimatedRemaining | number }} 點 · 運費 NT$0</p>
                @for (b of q.blockers; track b) {
                  <p class="error">{{ b }}</p>
                }
                @if (q.confirmationToken && !pending() && !result()) {
                  <button class="primary" (click)="submit()" [disabled]="busy()">
                    模擬確認兌換
                  </button>
                }
              </div>
            }
            @if (pending()) {
              <p role="status">兌換結果不明，保留原請求鍵 {{ key }}。不會自動重送。</p>
              <button (click)="lookup()" [disabled]="busy()">查詢原請求結果</button>
            }
            @if (result(); as r) {
              <article class="snapshot">
                <h3>模擬兌換訂單 #{{ r.orderId }}</h3>
                <p>{{ r.snapshot.name }} · {{ r.snapshot.label }} · SKU {{ r.skuId }}</p>
                <p>
                  Offer v{{ r.offerVersion }} · {{ r.snapshot.quantity }} 件 ·
                  {{ r.pointsSpent }} 點
                </p>
                <p>免運費 · 運費不需付款 · {{ r.paymentStatus }}</p>
                <p>
                  {{ r.snapshot.address.recipientName }} · {{ r.snapshot.address.county
                  }}{{ r.snapshot.address.district }}
                </p>
              </article>
              <button (click)="replay()">重送相同請求（Mock）</button>
            }
          }
        </div>
      </section>
    } @else if (!loading() && !error()) {
      <p>目前沒有可用的兌換規格。</p>
    }
  </main>`,
  styles: [
    `
      :host {
        display: block;
        color: #304c3d;
        background: #f8f7f2;
      }
      * {
        box-sizing: border-box;
      }
      .sku-points-demo {
        max-width: 1200px;
        margin: auto;
        padding: 40px 24px 80px;
      }
      header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 16px;
      }
      h1 {
        font-size: 28px;
        font-weight: 500;
        margin: 8px 0 20px;
      }
      h2 {
        font-size: 23px;
        line-height: 1.5;
      }
      .eyebrow {
        font-size: 13px;
        color: #65766c;
      }
      .notice {
        padding: 14px 18px;
        background: #edf1e7;
        border-radius: 8px;
        line-height: 1.7;
      }
      .offer-detail {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 40px;
        margin-top: 30px;
      }
      .offer-detail img {
        width: 100%;
        aspect-ratio: 1;
        object-fit: contain;
        background: #edf1e8;
      }
      label {
        display: grid;
        gap: 8px;
        margin: 16px 0;
        min-width: 0;
      }
      .offer-detail > div {
        min-width: 0;
      }
      select {
        width: 100%;
        min-width: 0;
      }
      button,
      input,
      select {
        font: inherit;
        min-height: 44px;
        padding: 10px 14px;
        border: 1px solid #d4ddd1;
        border-radius: 6px;
        color: inherit;
        background: #fff;
        max-width: 100%;
      }
      button {
        cursor: pointer;
      }
      button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      button:focus-visible,
      input:focus-visible,
      select:focus-visible {
        outline: 3px solid #8fa88c;
        outline-offset: 2px;
      }
      .variants {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }
      .variants button[aria-pressed='true'],
      .primary {
        background: #345640;
        color: white;
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0 16px;
      }
      .error {
        color: #9a3737;
      }
      .quote,
      .snapshot {
        border-top: 1px solid #d7dfd4;
        padding: 12px 0;
        margin-top: 16px;
      }
      p {
        line-height: 1.75;
        overflow-wrap: anywhere;
      }
      .snapshot h3 {
        font-size: 19px;
      }
      @media (max-width: 768px) {
        .offer-detail {
          grid-template-columns: 1fr;
          gap: 24px;
        }
        .sku-points-demo {
          padding: 24px 16px;
        }
        .offer-detail img {
          max-height: 360px;
        }
        .fields {
          grid-template-columns: 1fr;
        }
        header {
          align-items: flex-start;
        }
        h1 {
          font-size: 24px;
        }
      }
    `,
  ],
})
export class DemoSkuPointsPanel implements OnInit {
  admin = input(false);
  w = inject(WebsiteDemoStore);
  private api = inject(SkuPointsApi);
  private http = inject(HttpClient);
  offers = signal<SkuOffer[]>([]);
  quote = signal<PointsQuote | null>(null);
  result = signal<any>(null);
  pending = signal(false);
  busy = signal(false);
  loading = signal(false);
  error = signal('');
  message = signal('');
  skuId = '1901';
  quantity = 1;
  addressId = '1';
  key: string = crypto.randomUUID();
  payload: PointsConfirmation | null = null;
  cost = 40;
  limit = 2;
  status = 'active';
  memberUnit = 'unlimited';
  memberLimit = 1;
  start = '';
  end = '';
  private identity = this.w.role() + ':' + this.w.user.id;
  constructor() {
    effect(() => {
      const id = this.w.role() + ':' + this.w.user.id;
      if (id !== this.identity) {
        this.identity = id;
        this.invalidate();
        this.result.set(null);
        this.pending.set(false);
        this.key = crypto.randomUUID();
      }
    });
  }
  ngOnInit() {
    const pending = this.w.skuPoints.pending.get(String(this.w.user.id));
    if (pending && !this.admin()) {
      this.pending.set(true);
      this.key = pending.key;
      this.payload = pending.body;
      this.skuId = pending.body.skuId;
      this.quantity = pending.body.quantity;
      this.addressId = pending.body.addressId;
    }
    this.load();
  }
  selected() {
    return this.offers().find((o) => o.skuId === this.skuId);
  }
  load(clearError = true) {
    this.loading.set(true);
    if (clearError) this.error.set('');
    this.api.list(this.admin()).subscribe({
      next: (r) => {
        this.offers.set(r.items.flatMap((f) => f.skus));
        if (!this.selected()) this.skuId = this.offers()[0]?.skuId || '';
        this.fill();
        this.loading.set(false);
      },
      error: (e) => {
        this.error.set(e.error?.message || '讀取失敗');
        this.loading.set(false);
      },
    });
  }
  fill() {
    const o = this.selected();
    if (o) {
      this.cost = o.pointsEach || 1;
      this.limit = o.perOrderLimit || 1;
      this.status = o.status;
      this.memberUnit = o.memberLimitUnit || 'unlimited';
      this.memberLimit = o.perMemberLimit || 1;
      this.start = o.startsAt ? o.startsAt.slice(0, 16) : '';
      this.end = o.endsAt ? o.endsAt.slice(0, 16) : '';
    }
  }
  select(id: string) {
    if (this.pending() || this.result()) return;
    this.skuId = id;
    this.quantity = 1;
    this.invalidate();
    this.fill();
  }
  invalidate() {
    this.quote.set(null);
    this.error.set('');
    this.message.set('');
  }
  body(): PointsConfirmation {
    const a = this.w.addresses.find((a) => String(a.id) === this.addressId);
    return {
      skuId: this.skuId,
      quantity: this.quantity,
      addressId: this.addressId,
      addressVersion: String(a?.version || ''),
      expectedOfferVersion: this.selected()?.offerVersion || '',
    };
  }
  confirm() {
    this.error.set('');
    this.busy.set(true);
    this.api.preview(this.body()).subscribe({
      next: (q) => {
        this.quote.set(q);
        this.busy.set(false);
      },
      error: (e) => {
        this.error.set(e.error?.message || '請重新確認');
        this.quote.set(null);
        this.busy.set(false);
        this.load(false);
      },
    });
  }
  submit() {
    if (this.pending() || this.result() || !this.quote()?.confirmationToken) return;
    this.payload = { ...this.body(), confirmationToken: this.quote()!.confirmationToken! };
    this.execute();
  }
  private execute() {
    if (!this.payload) return;
    this.busy.set(true);
    this.http
      .post<any>(environment.apiUrl + '/v2/demo/sku-redemptions', this.payload, {
        headers: { 'Idempotency-Key': this.key },
      })
      .subscribe({
        next: (r) => {
          this.busy.set(false);
          if (r.unknown) {
            this.pending.set(true);
            this.result.set(null);
          } else {
            this.result.set(r.result);
            this.pending.set(false);
            this.message.set(
              r.replayed ? '已返回原結果，沒有再次扣點。' : '本分頁模擬完成，非真實交易。',
            );
          }
        },
        error: (e) => {
          this.busy.set(false);
          this.quote.set(null);
          this.error.set(e.error?.message || '請重新確認');
          this.load(false);
        },
      });
  }
  replay() {
    if (!this.pending()) this.execute();
  }
  lookup() {
    this.busy.set(true);
    this.api.lookup(this.key).subscribe({
      next: (r) => {
        this.busy.set(false);
        if (r.status === 'committed') {
          this.result.set(r.result);
          this.pending.set(false);
        } else this.message.set('尚無可確認結果，保持未知，不可重送。');
      },
      error: () => {
        this.busy.set(false);
        this.message.set('查詢失敗，保留原請求鍵。');
      },
    });
  }
  save() {
    const o = this.selected();
    if (!o) return;
    this.busy.set(true);
    const b = {
      expectedOfferVersion: o.offerVersion,
      pointsCost: this.cost,
      perOrderLimit: this.limit,
      status: this.status,
      shippingMode: 'free',
      shippingFee: null,
      freeShippingMinPoints: null,
      memberLimitUnit: this.memberUnit,
      perMemberLimit: this.memberUnit === 'unlimited' ? null : this.memberLimit,
      memberLimitScope: 'sku_lifetime',
      startsAt: this.start ? new Date(this.start).toISOString() : null,
      endsAt: this.end ? new Date(this.end).toISOString() : null,
    };
    this.http
      .put(environment.apiUrl + '/v2/admin/points/sku-offers/' + o.skuId, b, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
      })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.load();
          this.message.set('僅 Mock 設定已更新，未修改正式政策。');
        },
        error: (e) => {
          this.busy.set(false);
          this.error.set(e.error?.message || '儲存失敗');
        },
      });
  }
}
@Component({
  imports: [DemoSkuPointsPanel, PointsMall],
  template: `@if (w.pointsV2()) {
      <app-demo-sku-points />
    } @else {
      <app-points-mall />
    }`,
})
export class DemoPointsMallRoute {
  w = inject(WebsiteDemoStore);
}
@Component({
  imports: [DemoSkuPointsPanel, AdminPointsMall],
  template: `@if (w.pointsV2()) {
      <app-demo-sku-points [admin]="true" />
    } @else {
      <app-admin-points-mall />
    }`,
})
export class DemoAdminPointsMallRoute {
  w = inject(WebsiteDemoStore);
}
