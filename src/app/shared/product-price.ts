import { Component, input } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { productPrices } from './product-pricing';
import { CatalogPrice } from './catalog-price';
import { CardPromotion } from './promotion-price';
@Component({
  selector: 'app-product-price',
  imports: [DecimalPipe],
  host: {'[class.is-compact]':'compact()','[class.is-detail]':'detail()'},
  template: `
    @if(promotion(); as p){
      <span class="retail was" aria-label="原價"><s>NT$ {{p.regular|number:'1.0-0'}}</s></span>
      <strong class="promo">{{p.membersOnly?'會員限定價':'活動價'}} NT$ {{p.price|number:'1.0-0'}}@if(p.from){ 起}</strong>
      @if(!p.membersOnly&&summary()?.showMember&&summary()!.memberMin<p.price){<span class="member-line">會員價 NT$ {{summary()!.memberMin|number:'1.0-0'}}@if(summary()!.memberFrom||summary()!.range){ 起}</span>}
    }@else if(catalogMode()&&!summary()) {<span class="retail">價格暫無法顯示</span>}@else if(catalogMode()&&summary()?.available===false){<span class="retail">目前暫無可售規格</span>}@else if(summary();as s){
      <span class="retail" [class.only-price]="!s.showMember" aria-label="一般價格">NT$ {{s.regularMin|number:'1.0-2'}}@if(s.range&&s.regularMin!==s.regularMax){–{{s.regularMax|number:'1.0-2'}}}@else if(s.regularFrom){ 起}</span>
      @if(s.showMember){<strong>會員價 NT$ {{s.memberMin|number:'1.0-2'}}@if(s.range&&s.memberMin!==s.memberMax){–{{s.memberMax|number:'1.0-2'}}}@else if(s.memberFrom){ 起}</strong>}
    }@else{
    <span class="retail" [class.only-price]="prices().member >= prices().regular" [attr.aria-label]="compact() ? '一般價格 NT$ '+prices().regular : null">@if(!compact()){一般售價 }NT$ {{ prices().regular | number: '1.0-2' }}</span>
    @if (prices().member < prices().regular) {
      <strong>會員價 NT$ {{ prices().member | number: '1.0-2' }}</strong>
    }
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        gap: 5px;
        margin-top: 8px;
        font-size: 14px;
        line-height: 1.6;
      }
      .retail {
        color: #637064;
      }
      strong {
        color: #31533c;
        font-weight: 600;
      }
      :host(.is-compact) .retail { color:#776f64;font-size:13px; }
      :host(.is-compact) strong { font-size:16px;line-height:1.5; }
      :host(.is-compact) .only-price { color:#3f4d40;font-size:15px; }
      :host(.is-detail) .retail {font-size:16px;}
      :host(.is-detail) strong {font-size:22px;line-height:1.5;}
      .was s { color:#8a8f86; }
      strong.promo { color:var(--color-brand-strong,#304b3b); }
      .member-line { color:#31533c; font-size:13px; }
    `,
  ],
})
export class ProductPrice {
  product = input<any>();
  compact = input(false);
  detail=input(false);
  summary=input<CatalogPrice|null>(null);
  catalogMode=input(false);
  /** 行銷活動 on this product (cards): strike the regular price and show the promotion price. */
  promotion=input<CardPromotion|null>(null);
  prices = () => productPrices(this.product());
}
