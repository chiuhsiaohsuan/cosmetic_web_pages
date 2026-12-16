import { MemberPageHeader } from '../member/member-page-header';
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { timeout } from 'rxjs';
import { POINTS_MALL_SHIPPING_UI, PointsMallShippingApi } from '../services/points-mall-shipping';
import { environment } from '../../enviroments/enviroment';
import {
  MallDetail,
  MallItem,
  MallList,
  PointsFailure,
  PointsService,
  pointsFailure,
} from '../services/points';

export const REASON_LABELS: Record<string, string> = {
  LOGIN_REQUIRED: '登入後即可查看兌換資格',
  REDEMPTION_NOT_OPEN: '點數兌換尚未開放',
  POINTS_UNAVAILABLE: '暫時無法確認您的點數',
  SHIPPING_RESTRICTED: '此商品有特殊配送限制，暫不開放兌換',
  OUT_OF_STOCK: '目前缺貨（庫存僅供參考）',
  POINTS_DEBT: '帳戶有待處理的點數負債',
  POINTS_INSUFFICIENT: '可使用點數不足',
};
export const SHIPPING_LABELS: Record<string, string> = {
  free: '免運費',
  fixed: '固定運費',
  free_over_points: '點數達門檻免運',
  restricted: '特殊配送限制',
};
const mallMessage = (why: PointsFailure) =>
  why === 'disabled'
    ? '點數商城尚未開放。'
    : why === 'not_found'
      ? '找不到此兌換商品，可能已下架。'
      : '點數商城暫時無法使用，請稍後再試。';

const STYLES = `
:host{display:block;background:#f7f7f2;color:#38443d;min-height:80vh;font-size:15px;line-height:1.6}
*{box-sizing:border-box}
.mall{max-width:1060px;margin:auto;padding:40px 24px 80px}
h1{font-weight:500;margin:4px 0}
a{color:#496852;text-underline-offset:4px}
a:focus-visible,button:focus-visible{outline:3px solid #75967b;outline-offset:3px}
.standing{background:#eef4ec;border:1px solid #b8cbb9;border-radius:6px;padding:12px 16px;margin:16px 0}
.notice{background:#f5f1e6;padding:12px;border-radius:5px}
.error{color:#9d3039}
.grid{list-style:none;padding:0;margin:20px 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
.card{background:#fff;border:1px solid #d9e0d8;border-radius:8px;overflow:hidden;display:flex;flex-direction:column;height:100%}
.card img,.ph{width:100%;aspect-ratio:4/3;object-fit:cover;background:#e6ece5}
.body{padding:14px;display:grid;gap:6px;flex:1}
.cost{font-size:22px;font-weight:500;color:#3c6047}
.meta{font-size:13px;color:#627267}
.tag{display:inline-block;background:#f0e4d6;border-radius:12px;padding:2px 10px;font-size:12px}
.btn{display:inline-block;min-height:44px;padding:9px 16px;border:1px solid #d9e0d8;background:#fff;color:#496852;border-radius:5px;cursor:pointer;text-decoration:none;font:inherit;text-align:center}
.btn.primary{background:#496852;color:#fff;border-color:#496852}
.btn:disabled{opacity:.5;cursor:default}
.detail{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;background:#fff;border:1px solid #d9e0d8;border-radius:8px;padding:24px;margin-top:20px}
.detail img,.detail .ph{width:100%;border-radius:6px}
.empty{text-align:center;padding:24px;color:#627267}
@media (max-width:768px){.mall{padding:20px 12px 60px}.detail{grid-template-columns:1fr;padding:16px}.btn{width:100%}}
`;

function imageUrl(item: MallItem) {
  if (item.image && /^data:image\/(png|jpeg|webp);base64,/.test(item.image)) return item.image;
  return item.image ? `${environment.imageUrl}/uploads/${item.image}` : null;
}

@Component({
  selector: 'app-points-mall',
  imports: [DecimalPipe, RouterLink, MemberPageHeader],
  styles: [STYLES],
  host: {class:'member-surface points-storefront'},
  template: `
    <main class="mall">
      <app-member-page-header title="點數商城" description="為日常保養累積的心意，挑選一份專屬於您的禮遇。" eyebrow="POINTS / MEMBER PRIVILEGES"><a class="member-button" routerLink="/member/points">我的點數</a></app-member-page-header>
      @if (list(); as l) {
        @if (l.member.status === 'anonymous') {
          <p class="standing">
            您尚未登入。可先瀏覽商品，兌換需<a routerLink="/login">登入會員</a>。
          </p>
        } @else if (l.member.status === 'ok') {
          <p class="standing" role="status">
            您的可使用點數：<strong>{{ l.member.available | number }}</strong> 點 ·
            <a routerLink="/member/points">查看點數明細</a>
          </p>
        } @else if (l.member.status === 'unavailable') {
          <p class="notice" role="status">暫時無法確認您的點數，不代表點數為 0。</p>
        }
        @if (!l.redemptionOpen) {
          <p class="notice" role="status">點數兌換尚未開放，目前僅供瀏覽。</p>
        }
        @if (!l.items.length) {
          <p class="empty">目前沒有可兌換的商品。</p>
        }
        <ul class="grid">
          @for (item of l.items; track item.productId) {
            <li>
              <article class="card">
                @if (img(item); as src) {
                  <img [src]="src" [alt]="item.name" loading="lazy" />
                } @else {
                  <div class="ph" aria-hidden="true"></div>
                }
                <div class="body">
                  <h2>{{ item.name }}</h2>
                  <span class="cost">{{ item.pointsCost | number }} 點</span>
                  <span class="meta">{{ shipping(item.shipping.mode) }}</span>
                  @if(item.fulfillmentType==='manual_review'){<span class="tag">履約方式待確認，僅供展示</span>}
                  @if (!item.inStock) {
                    <span class="tag">目前缺貨</span>
                  }
                  <a class="btn" [routerLink]="['/points-mall', item.productId]">查看詳情</a>
                </div>
              </article>
            </li>
          }
        </ul>
        @if (l.nextCursor) {
          <button type="button" class="btn" (click)="more()" [disabled]="busy()">
            {{ busy() ? '載入中…' : '載入更多' }}
          </button>
        }
        @if (failed()) {
          <p role="alert" class="error">{{ failed() }}</p>
        }
      } @else if (failed()) {
        <p role="alert" class="error">{{ failed() }}</p>
        <button type="button" class="refresh-btn btn" (click)="load()" aria-label="重新載入" title="重新載入">↻</button>
      } @else {
        <p role="status">正在載入商品…</p>
      }
    </main>
  `,
})
export class PointsMall implements OnInit {
  constructor() { this.api.watchIdentity(() => { this.list.set(null);this.busy.set(false);this.failed.set('登入身分已變更，請重新載入商品與點數。'); }, inject(DestroyRef)); }
  private api = inject(PointsService);
  list = signal<MallList | null>(null);
  failed = signal('');
  busy = signal(false);
  img = imageUrl;
  shipping = (m: string) => SHIPPING_LABELS[m] ?? '配送資訊請見詳情';
  ngOnInit() {
    this.load();
  }
  load() {
    this.failed.set('');
    this.list.set(null);
    this.api.mallItems().subscribe({
      next: (r) => this.list.set(r),
      error: (e) => this.failed.set(mallMessage(pointsFailure(e))),
    });
  }
  more() {
    const cur = this.list();
    if (!cur?.nextCursor || this.busy()) return;
    this.busy.set(true);
    this.failed.set('');
    this.api.mallItems(cur.nextCursor).subscribe({
      next: (r) => {
        const seen = new Set(cur.items.map((i) => i.productId));
        this.list.set({
          ...r,
          items: [...cur.items, ...r.items.filter((i) => !seen.has(i.productId))],
        });
        this.busy.set(false);
      },
      error: () => {
        this.failed.set('無法載入更多商品，請稍後再試。');
        this.busy.set(false);
      },
    });
  }
}

@Component({
  selector: 'app-points-mall-detail',
  imports: [DecimalPipe, RouterLink],
  styles: [STYLES],
  host: {class:'member-surface points-storefront'},
  template: `
    <main class="mall">
      <p><a routerLink="/points-mall">← 回點數商城</a></p>
      @if (detail(); as d) {
        <article class="detail">
          @if (img(d.item); as src) {
            <img [src]="src" [alt]="d.item.name" />
          } @else {
            <div class="ph" aria-hidden="true"></div>
          }
          <div>
            <h1>{{ d.item.name }}</h1>
            <p class="cost">{{ d.item.pointsCost | number }} 點</p>
            <p class="meta">每筆訂單最多兌換 {{ d.item.perOrderLimit }} 件</p>
            @if(d.item.fulfillmentType==='manual_review'){<p class="notice">折價券或體驗的提供方式尚待確認，目前只展示內容，不會發券、預約或建立真實交易。</p>}
            @if (shippingReady()) {
              <p class="notice">商品全額以點數兌換；運費另行銀行匯款。宅配通 125 元、郵局 80 元、7-11 / 全家 60 元。商品及運費均不累點。</p>
              <p class="meta">取消將退回原點數批次；已過期點數不延長期限，也不提供寬限期。已付運費需由客服另行核對退款。</p>
            } @else {<p>
              配送：{{ shipping(d.item.shipping.mode) }}
              @if (d.item.shipping.mode === 'fixed' && d.item.shipping.fee !== null) {
                （舊版商品配送設定 NT$ {{ d.item.shipping.fee | number }}；實際運費以新版配送確認為準）
              }
              @if (
                d.item.shipping.mode === 'free_over_points' &&
                d.item.shipping.freeShippingMinPoints !== null
              ) {
                （舊版門檻 {{ d.item.shipping.freeShippingMinPoints | number }} 點；新版運費另行匯款）
              }
            </p>
            <p class="notice" role="status">配送確認功能尚未開放，目前僅供瀏覽。</p>}
            <p class="meta">庫存顯示僅供參考，實際以兌換當下確認為準。</p>
            @if (d.member.status === 'ok') {
              <p class="standing" role="status">您的可使用點數：{{ d.member.available | number }} 點</p>
            }
            @if (d.item.eligibility.reason; as reason) {
              <p class="notice" role="status">{{ reasonText(reason) }}</p>
            }
            @if (d.member.status === 'anonymous') {
              <a class="btn primary" routerLink="/login" [queryParams]="{returnUrl: '/points-mall/' + d.item.productId + '/confirm'}">登入查看確認流程</a>
            } @else {
              <a class="btn" [routerLink]="['/points-mall', d.item.productId, 'confirm']">{{shippingReady() ? '選擇配送並確認點數' : '查看兌換確認流程'}}</a>
              @if (!shippingReady()) {
              <button type="button" class="btn primary" disabled>
                {{ d.item.eligibility.reason === 'REDEMPTION_NOT_OPEN' ? '兌換尚未開放' : '兌換功能即將開放' }}
              </button>
              }
            }
          </div>
        </article>
      } @else if (failed()) {
        <p role="alert" class="error">{{ failed() }}</p>
      } @else {
        <p role="status">正在載入商品…</p>
      }
    </main>
  `,
})
export class PointsMallDetail implements OnInit {
  constructor() { this.api.watchIdentity(() => { this.detail.set(null);this.shippingReady.set(false);this.failed.set('登入身分已變更，請返回商城重新載入。'); }, inject(DestroyRef)); }
  private api = inject(PointsService);
  private route = inject(ActivatedRoute);
  private shippingApi = inject(PointsMallShippingApi);
  private shippingUI = inject(POINTS_MALL_SHIPPING_UI);
  private destroy = inject(DestroyRef);
  shippingReady = signal(false);
  detail = signal<MallDetail | null>(null);
  failed = signal('');
  img = imageUrl;
  shipping = (m: string) => SHIPPING_LABELS[m] ?? '配送資訊請洽客服';
  reasonText = (r: string) => REASON_LABELS[r] ?? '目前無法兌換';
  ngOnInit() {
    if(this.shippingUI)this.shippingApi.capabilities().pipe(timeout(15000),takeUntilDestroyed(this.destroy)).subscribe({
      next:cap=>this.shippingReady.set(cap.readEnabled),error:()=>this.shippingReady.set(false),
    });
    const id = this.route.snapshot.paramMap.get('productId') ?? '';
    if (!/^[1-9][0-9]{0,19}$/.test(id)) {
      this.failed.set(mallMessage('not_found'));
      return;
    }
    this.api.mallItem(id).subscribe({
      next: (r) => this.detail.set(r),
      error: (e) => this.failed.set(mallMessage(pointsFailure(e))),
    });
  }
}
